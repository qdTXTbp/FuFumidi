# -*- coding: utf-8 -*-
"""
GPU 加速检测与设备选择
======================
懒加载式探测（只在第一次调用时导入 torch / onnxruntime，不拖慢引擎启动）。
全程带超时与异常保护：任何探测失败都只影响 GPU 加速，绝不影响转录功能本身。

后端选择策略（按厂商自动匹配）：
- NVIDIA 显卡 → CUDA（torch.cuda；onnxruntime CUDAExecutionProvider）
- AMD 显卡（较新 Radeon）→ ROCm 优先（torch.version.hip 非空；需 Python 3.12 运行时）
- Intel XPU → torch.xpu。DirectML 增强包用于 ONNX，旧环境可另有 torch-directml。
- 无法识别 / 未安装对应运行时 → CPU（行为与之前完全一致）

注意：ROCm 版 torch 会把 HIP 映射到 `cuda` 命名空间，`torch.cuda.is_available()` 同样为 True。
所以判定 ROCm 的唯一可靠依据是 `torch.version.hip` 非空，必须先于 CUDA 分支检查。

用法:
    from engine_gpu import detect, torch_device, onnx_provider
    info = detect()              # {'available':True,'backend':'cuda'|'rocm'|'directml',...}
    dev   = torch_device()       # 'cuda'（CUDA/ROCm 都是它）/ 'privateuseone:0'(DirectML) / 'mps' / 'cpu'
    prov  = onnx_provider()      # 'CUDAExecutionProvider' / 'DmlExecutionProvider' / 'CPUExecutionProvider'
"""

import os
import subprocess
import sys

from torch_layout import recover as _recover_torch_layout
_recover_torch_layout()

_cache = None


def _gpu_vendor():
    """尽力探测 GPU 厂商：nvidia / amd / intel / None。全程带超时，失败返回 None。"""
    names = []
    try:
        if os.name == "nt":
            # 优先 wmic（老版本 Windows）；Win11 24H2+ 已移除 wmic → 回退 PowerShell
            try:
                r = subprocess.run(
                    ["wmic", "path", "win32_VideoController", "get", "name"],
                    capture_output=True, text=True, timeout=3,
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
                names = [l.strip() for l in r.stdout.splitlines()
                         if l.strip() and "Name" not in l]
            except Exception:
                pass
            if not names:
                r = subprocess.run(
                    ["powershell", "-NoProfile", "-Command",
                     "(Get-CimInstance win32_VideoController).Name"],
                    capture_output=True, text=True, timeout=6,
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
                names = [l.strip() for l in r.stdout.splitlines() if l.strip()]
        elif sys.platform == "darwin":
            r = subprocess.run(["system_profiler", "SPDisplaysDataType"],
                               capture_output=True, text=True, timeout=5)
            names = [l.split(":", 1)[1].strip() for l in r.stdout.splitlines()
                     if "Chipset" in l and ":" in l]
        else:
            if os.path.isdir("/proc/driver/nvidia/gpus"):
                names = ["NVIDIA"]
            if not names:
                r = subprocess.run(["lspci"], capture_output=True, text=True, timeout=3)
                names = [l for l in r.stdout.splitlines() if "VGA" in l or "3D" in l]
    except Exception:
        return None
    blob = " ".join(names).lower()
    if any(k in blob for k in ("nvidia", "geforce", "quadro", "rtx", "gtx", "tesla")):
        return "nvidia"
    if "amd" in blob or "radeon" in blob or " ati " in " " + blob + " ":
        return "amd"
    if any(k in blob for k in ("intel", "arc", "iris", "uhd graphics", "hd graphics")):
        return "intel"
    return None


def _torch_is_cu128():
    """当前 torch 是否 CUDA 12.8（cu128）构建——Blackwell（sm_120）需要。"""
    try:
        import torch
        c = getattr(torch.version, "cuda", None)
        return bool(c) and float(c) >= 12.8
    except Exception:
        return False


# ---------------------------------------------------------------- 算力 vs 构建
# issue #20：`CUDA error: no kernel image is available for execution on the device`；
# torch 轮子里只有**编译时列进去的算力**（cu126 覆盖 sm_50/60/61/70，cu128 负责新架构），
# 显卡比它老（Kepler / Maxwell / Pascal，即 GTX 10 系及更早）时：
#   * 驱动层能认出卡 → `torch.cuda.is_available()` 仍为 True（装完的自检照样通过）
#   * 一到真正跑 kernel 就炸，而且是在推理中途异步报出来，用户只看到一句 CUDA 报错
# 所以**必须**在选设备之前把两者比一遍。

def _parse_arch(entry):
    """'sm_86' / 'compute_90' → ('sm'|'compute', 8, 6)；解析不了返回 None。"""
    try:
        kind, num = str(entry).split('_', 1)
        if kind not in ('sm', 'compute') or not num.isdigit() or len(num) < 2:
            return None
        return kind, int(num[:-1]), int(num[-1])
    except Exception:
        return None


def arch_supported(capability, arch_list):
    """设备算力是否落在 torch 构建的 arch 列表里。

    CUDA 的兼容规则（这段逻辑的依据）：
      * `sm_XY` 是**已编译的 cubin**：只能在**同一大版本**、且设备小版本 >= X.Y 上运行
        （sm_86 的 cubin 能在 sm_89 上跑，但跑不了 sm_75 / sm_120）；
      * `compute_XY` 是 PTX：目标算力 >= X.Y 时可即时编译（含跨大版本）。
    两者都不命中 → 运行期才会炸 no kernel image，也就是 issue #20。
    信息不足（拿不到算力或列表为空）时返回 None：调用方按“未知”处理，不下结论。
    """
    if not capability or not arch_list:
        return None
    try:
        maj, mnr = int(capability[0]), int(capability[1])
    except Exception:
        return None
    for entry in arch_list:
        p = _parse_arch(entry)
        if not p:
            continue
        kind, amaj, amnr = p
        if kind == 'sm' and maj == amaj and mnr >= amnr:
            return True
        if kind == 'compute' and (maj, mnr) >= (amaj, amnr):
            return True
    return False


def min_supported_arch(arch_list):
    """arch 列表里最低的 sm 版本 → (major, minor)；没有可解析项时返回 None。"""
    got = []
    for entry in arch_list or []:
        p = _parse_arch(entry)
        if p and p[0] == 'sm':
            got.append((p[1], p[2]))
    return min(got) if got else None


def cuda_error_kind(exc):
    """把 CUDA 运行期报错归类，供「自动改用 CPU」与给用户看的说明使用。"""
    s = str(exc).lower()
    if 'no kernel image' in s or 'no_kernel_image' in s:
        return 'no_kernel_image'
    if 'device-side assert' in s:
        return 'device_assert'
    if 'illegal memory access' in s:
        return 'illegal_memory'
    if 'out of memory' in s:
        return 'oom'
    if 'cuda' in s and ('error' in s or 'failed' in s or 'unsupported' in s):
        return 'cuda_other'
    return ''


def cuda_error_hint(kind):
    """按错误类型给一句可操作的话（界面/日志共用）。"""
    return {
        'no_kernel_image': '显卡算力不在当前 CUDA 推理包支持范围内（已自动改用 CPU）。',
        'device_assert': 'GPU 推理触发设备断言（多为驱动/显存问题），已自动改用 CPU 重跑一次。',
        'illegal_memory': 'GPU 推理出现非法访存（多为驱动问题），已自动改用 CPU 重跑一次。',
        'cuda_other': 'GPU 推理出错，已自动改用 CPU 重跑一次。',
        'oom': '显存不足。',
    }.get(kind, '')



def _driver_tuple(ver):
    """'617.14' → (617, 14)。便于按驱动版本判断 Sysmem Fallback 支持。"""
    parts = []
    for x in str(ver or "").replace(",", ".").split("."):
        try:
            parts.append(int(x.strip()))
        except ValueError:
            break
    return tuple(parts[:2]) if parts else (0, 0)


def _smi_path():
    if os.name == "nt":
        # Never resolve a device helper from a song directory on Windows.
        for root, suffix in (("SystemRoot", ("System32",)),
                             ("ProgramFiles", ("NVIDIA Corporation", "NVSMI"))):
            folder = os.environ.get(root)
            if folder and os.path.isabs(folder):
                exe = os.path.join(folder, *suffix, "nvidia-smi.exe")
                if os.path.isfile(exe):
                    return exe
        return None
    import shutil
    return shutil.which("nvidia-smi")


def _adapter_free(info, total, rows):
    """Match the logical CUDA device, even when CUDA_VISIBLE_DEVICES reorders it."""
    import csv
    from uuid import UUID

    def key(value):
        try:
            return UUID(str(value).strip().lower().removeprefix("gpu-")).hex
        except (TypeError, ValueError):
            return None

    wanted = key(getattr(info, "uuid", None))
    adapters = [row for row in csv.reader(rows.splitlines(), skipinitialspace=True) if row]
    for row in adapters:
        if len(row) != 4:
            continue
        uid, name, size, free = (x.strip() for x in row)
        if wanted:
            if wanted != key(uid):
                continue
        elif len(adapters) != 1 or name.casefold() != str(getattr(info, "name", "")).casefold():
            continue
        try:
            size, free = int(size), int(free)
        except ValueError:
            continue
        # WDDM and the CUDA runtime account for driver memory differently.
        if 0 <= free <= size and abs(size - total) <= max(256, total // 16):
            return min(total, free)
    return None


def desktop_free_mib(api, total, free):
    """Take one bounded reading at job admission. Never poll inside inference."""
    if os.name != "nt" or total <= 0:
        return free
    try:
        info = api.get_device_properties(0)
        exe = _smi_path()
        if exe:
            result = subprocess.run(
                [exe, "--query-gpu=uuid,name,memory.total,memory.free", "--format=csv,noheader,nounits"],
                capture_output=True, text=True, timeout=1, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            if result.returncode == 0:
                idle = _adapter_free(info, total, result.stdout)
                if idle is not None:
                    return min(free, idle)
    except (AttributeError, OSError, RuntimeError, TypeError, ValueError, subprocess.SubprocessError):
        pass
    return free


def _nvidia_smi_info():
    """用 nvidia-smi 查询驱动/显存（不依赖 CUDA torch，GPU 增强包未装时也能显示硬件）。

    返回 dict：driver_version / name / vram_total_mb / vram_free_mb；查询失败返回空 dict。
    """
    exe = _smi_path()
    if not exe:
        return {}
    try:
        # Capability is available before installing torch, including CPU-only
        # bundles. Older drivers can reject the compute_cap field.
        for query in ("driver_version,name,memory.total,memory.free,compute_cap",
                      "driver_version,name,memory.total,memory.free"):
            r = subprocess.run(
                [exe, "--query-gpu=" + query, "--format=csv,noheader,nounits"],
                capture_output=True, text=True, timeout=4,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            if r.returncode == 0 and (r.stdout or "").strip():
                break
        else:
            return {}
        line = (r.stdout or "").strip().splitlines()[0]
        parts = [x.strip() for x in line.split(",")]
        out = {}
        if len(parts) >= 1 and parts[0]:
            out["driver_version"] = parts[0]
        if len(parts) >= 2 and parts[1]:
            out["name"] = parts[1]
        if len(parts) >= 3:
            try:
                out["vram_total_mb"] = int(float(parts[2]))
            except ValueError:
                pass
        if len(parts) >= 4:
            try:
                out["vram_free_mb"] = int(float(parts[3]))
            except ValueError:
                pass
        if len(parts) >= 5 and parts[4].replace(".", "", 1).isdecimal():
            out["capability"] = parts[4]
        return out
    except Exception:
        return {}


def cuda_track(capability):
    """A candidate wheel family. Actual compute probes remain authoritative."""
    try:
        major, minor = map(int, str(capability).split("."))
    except (ValueError, TypeError):
        return None
    if major < 5:
        return "cpu"
    return "cu126" if (major, minor) < (7, 5) else "cu128"


def sysmem_fallback_status(driver_version):
    """Windows + NVIDIA 驱动 ≥ 536.40 才有「共享显存回退」；546.01 起可控制面板按应用关闭。

    返回 {supported, controllable, note}；非 Windows/非 NVIDIA 返回空 dict。
    """
    import sys
    if not sys.platform.startswith("win"):
        return {}
    d = _driver_tuple(driver_version)
    if not d[0]:
        return {}
    supported = d >= (536, 40)
    controllable = d >= (546, 1)
    note = ""
    if supported:
        note = "Windows/NVIDIA 驱动在显存不足时会借用系统内存（共享 GPU 内存），可能慢 5–10 倍"
        note += ("；驱动 ≥546.01 可在 NVIDIA 控制面板 → 管理 3D 设置 → CUDA – Sysmem Fallback Policy 按应用关闭"
                 if controllable else "；升级到 546.01+ 可手动关闭该行为")
    else:
        note = "驱动较旧，未启用 NVIDIA 共享显存回退（显存不足会直接报 OOM）"
    return {"supported": bool(supported), "controllable": bool(controllable), "note": note}


def _probe():
    gpu = {"available": False, "backend": None, "device": "cpu", "name": None,
           "vendor": None, "recommended_backend": "cpu",
           "cuda": False, "mps": False, "directml": False, "onnx_gpu": False,
           "onnx_provider": "CPUExecutionProvider",
           "rocm": False, "hip_version": None, "xpu": False}
    # 硬件/驱动信息：nvidia-smi 不依赖 CUDA torch（GPU 增强包没装也能显示）
    _nv = _nvidia_smi_info()
    if _nv:
        gpu.update({k: v for k, v in _nv.items() if k in ("driver_version", "name", "vram_total_mb", "vram_free_mb", "capability")})
        gpu["vram_used_mb"] = max(0, int(gpu.get("vram_total_mb") or 0) - int(gpu.get("vram_free_mb") or 0))
        _fb = sysmem_fallback_status(gpu.get("driver_version"))
        if _fb:
            gpu["sysmem_fallback_supported"] = _fb.get("supported")
            gpu["sysmem_fallback_controllable"] = _fb.get("controllable")
            gpu["sysmem_fallback_note"] = _fb.get("note")
    disabled = os.environ.get("FUFUMIDI_DISABLE_GPU") == "1"
    if disabled:
        gpu["disabled"] = True
        gpu["note"] = "GPU 增强包未安装，已禁用 GPU 加速"
    # 即使未装增强包也检测显卡厂商：用于界面展示与「安装 GPU 加速」推荐
    vendor = "nvidia" if _nv.get("capability") else _gpu_vendor()
    if vendor:
        gpu["vendor"] = vendor
        if vendor == "nvidia":
            gpu["name"] = gpu.get("name") or "NVIDIA GPU"
            gpu["recommended_backend"] = "cuda"
        elif vendor in ("amd", "intel"):
            gpu["name"] = gpu.get("name") or vendor.upper() + " GPU"
            gpu["recommended_backend"] = "rocm" if vendor == "amd" else "xpu"
    if disabled:
        if vendor:
            gpu["note"] = "检测到 " + (gpu["name"] or vendor.upper()) + "，但未安装 GPU 增强包，可在「设置 → GPU」中一键安装"
        return gpu
    # ---- torch 后端（钢琴 / 分离引擎）----
    try:
        import torch
        if torch.cuda.is_available():
            gpu["available"] = True
            gpu["device"] = "cuda"
            # ROCm 版 torch 把 HIP 映射进 cuda 命名空间（is_available() 也为 True），
            # 唯一可靠区分是 torch.version.hip 非空 —— 必须先判它，否则 AMD 会被当成 NVIDIA。
            hip = getattr(torch.version, "hip", None)
            if hip:
                ok, detail = _probe_torch("cuda:0")
                if not ok:
                    gpu.update(available=False, device="cpu", note=detail, compute_error=detail)
                    raise RuntimeError(detail)
                gpu["backend"] = "rocm"
                gpu["rocm"] = True
                gpu["hip_version"] = str(hip)
                gpu["vendor"] = "amd"
                try:
                    gpu["name"] = torch.cuda.get_device_name(0)
                except Exception:
                    gpu["name"] = "AMD ROCm GPU"
                # ROCm 下 get_device_capability() 返回的是 gfx 版本（如 gfx1100 → 11.0），
                # 与 NVIDIA 的 sm 计算能力不是一回事，绝不能套用 Blackwell 判定。
                gpu["capability"] = None
                gpu["blackwell"] = False
                gpu["need_cu128"] = False
            else:
                gpu["backend"] = "cuda"
                gpu["cuda"] = True
                gpu["vendor"] = "nvidia"
                try:
                    gpu["name"] = torch.cuda.get_device_name(0)
                except Exception:
                    gpu["name"] = "NVIDIA GPU"
                # 计算能力 → 判断是否 Blackwell（RTX 50 系 sm_120 需 CUDA 12.8 / cu128 torch）
                try:
                    cap = tuple(torch.cuda.get_device_capability(0))
                    gpu["capability"] = "%d.%d" % cap
                    gpu["blackwell"] = cap[0] >= 10
                    gpu["need_cu128"] = gpu["blackwell"] and not _torch_is_cu128()
                    # ★ 反向不匹配（issue #20）：卡比轮子老 → 有卡也跑不了 kernel。
                    #   必须显式把 device 降到 cpu，否则引擎照样把活派给 GPU。
                    try:
                        _archs = [str(x) for x in torch.cuda.get_arch_list()]
                    except Exception:
                        _archs = []
                    gpu["torch_arch_list"] = _archs
                    _ok = arch_supported(cap, _archs)
                    gpu["arch_supported"] = _ok
                    if _ok is False:
                        gpu["cuda_usable"] = False
                        gpu["available"] = False
                        _low = min_supported_arch(_archs)
                        gpu["arch_reason"] = (
                            "显卡算力 sm_%d%d 不在当前 CUDA 推理包支持范围内（该包最低支持 %s）"
                            % (cap[0], cap[1],
                               ("sm_%d%d" % _low) if _low else "更新的算力"))
                        gpu["device"] = "cpu"
                except Exception:
                    gpu["capability"] = None
                    gpu["blackwell"] = False
                    gpu["need_cu128"] = False
        else:
            # ---- Intel XPU（torch+xpu / oneAPI，Intel Arc 独显与部分核显）----
            # xpu 版 torch 与 CUDA 版是**互斥**的两个构建（xpu 构建不带 CUDA），
            # 所以走到这个 else 里才需要看它。torch.xpu 只有 xpu 构建才有这个属性，
            # 用 hasattr 兜住普通构建，避免 AttributeError。
            try:
                if hasattr(torch, "xpu") and torch.xpu.is_available():
                    gpu["available"] = True
                    ok, detail = _probe_torch("xpu:0")
                    if not ok:
                        gpu.update(available=False, device="cpu", note=detail, compute_error=detail)
                        raise RuntimeError(detail)
                    gpu["backend"] = "xpu"
                    gpu["device"] = "xpu"
                    gpu["xpu"] = True
                    gpu["vendor"] = "intel"
                    try:
                        gpu["name"] = torch.xpu.get_device_name(0)
                    except Exception:
                        gpu["name"] = "Intel XPU"
            except Exception:
                pass
            try:
                if torch.backends.mps.is_available():
                    gpu["available"] = True
                    gpu["backend"] = "mps"
                    gpu["device"] = "mps"
                    gpu["mps"] = True
                    gpu["name"] = "Apple Silicon (Metal)"
            except Exception:
                pass
    except Exception:
        pass
    # ---- 显存信息（转录页显示 + 低显存模式判断）----
    try:
        if gpu.get("cuda"):
            import torch as _torch
            _free, _total = _torch.cuda.mem_get_info(0)
            gpu["vram_total_mb"] = int(_total // (1024 * 1024))
            idle = int(_free // (1024 * 1024))
            if not gpu.get("rocm"):
                idle = desktop_free_mib(_torch.cuda, gpu["vram_total_mb"], idle)
            gpu["vram_free_mb"] = idle
            gpu["vram_used_mb"] = gpu["vram_total_mb"] - idle
    except Exception:
        pass
    # ---- torch-directml：AMD / Intel 显卡用 DirectML 跑 torch 模型 ----
    try:
        import torch_directml  # noqa: F401
        gpu["torch_directml"] = True
        if not gpu["available"] and directml_usable():
            gpu["available"] = True
            gpu["backend"] = "directml"
            gpu["directml"] = True
            gpu["name"] = "DirectML GPU"
            try:
                gpu["device"] = str(torch_directml.device(0))   # 形如 'privateuseone:0'
            except Exception:
                pass
    except Exception:
        pass
    # ---- ONNX Runtime 推理后端（钢琴和音频处理）----
    try:
        import onnxruntime as ort
        providers = ort.get_available_providers()
        if "DmlExecutionProvider" in providers:
            gpu["onnx_requested"] = "DmlExecutionProvider"
            ok, detail = _verify_onnx_provider("DmlExecutionProvider")
            if ok:
                gpu["directml"] = True
                gpu["onnx_gpu"] = True
                gpu["onnx_provider"] = "DmlExecutionProvider"
                if not gpu["available"]:
                    gpu["available"] = True
                    gpu["backend"] = "directml"
                    for adapter in dml_adapters(ort):
                        if str(adapter['id']) == os.environ.get('FUFUMIDI_DML_DEVICE', '0'):
                            gpu['name'] = adapter['name']
                            gpu['adapter'] = adapter['id']
                            name = adapter['name'].lower()
                            gpu['vendor'] = next((brand for brand, tokens in (
                                ('amd', ('amd', 'radeon')), ('intel', ('intel',)),
                                ('nvidia', ('nvidia', 'geforce')), ('qualcomm', ('qualcomm', 'adreno')),
                            ) if any(token in name for token in tokens)), 'other')
                            gpu['vram_total_mb'] = int(adapter['memory'].split()[0]) if adapter['memory'].split(' ')[0].isdigit() else None
                            for stale in ('vram_free_mb', 'vram_used_mb', 'driver_version'):
                                gpu.pop(stale, None)
                            break
                    gpu["device"] = "cpu"        # Only ONNX is accelerated.
            else:
                gpu["onnx_note"] = "ONNX DirectML provider 未生效：" + detail
        elif "CUDAExecutionProvider" in providers:
            gpu["onnx_requested"] = "CUDAExecutionProvider"
            # onnxruntime-gpu 与 torch 一样是「编译期定算力」：算力不匹配时同样会失败，
            # 所以 arch 不匹配就显式退回 CPUExecutionProvider。
            if gpu.get("arch_supported") is False:
                gpu["onnx_provider"] = "CPUExecutionProvider"
                gpu["note"] = gpu.get("arch_reason") or gpu.get("note")
            else:
                onnx_ok, onnx_detail = _verify_onnx_provider("CUDAExecutionProvider")
                if onnx_ok:
                    gpu["onnx_gpu"] = True
                    gpu["onnx_provider"] = "CUDAExecutionProvider"
                    if not gpu["available"]:
                        gpu["available"] = True
                        gpu["backend"] = "onnx-cuda"
                else:
                    # get_available_providers() can advertise CUDA while the DLLs are
                    # missing and every session silently runs on CPU. Report what runs.
                    gpu["onnx_provider"] = "CPUExecutionProvider"
                    gpu["onnx_gpu"] = False
                    gpu["onnx_note"] = "ONNX CUDA provider 未生效：" + onnx_detail
    except Exception:
        pass

    # ---- 厂商识别 → 推荐后端：ROCm > CUDA > DirectML ----
    if gpu.get("vendor") is None and not (gpu.get("cuda") or gpu.get("rocm")):
        gpu["vendor"] = _gpu_vendor()
    if gpu.get("xpu"):
        gpu["recommended_backend"] = "xpu"
    elif gpu.get("rocm"):
        gpu["recommended_backend"] = "rocm"
    elif gpu["cuda"] or gpu.get("backend") == "onnx-cuda":
        gpu["recommended_backend"] = "cuda"
    elif gpu.get("directml") or gpu.get("torch_directml"):
        gpu["recommended_backend"] = "directml"
    else:
        gpu["recommended_backend"] = "cpu"
    if gpu.get("compute_error"):
        gpu["note"] = gpu["compute_error"]
    elif gpu.get("xpu"):
        gpu["note"] = "Intel XPU 计算验证通过"
    elif gpu.get("rocm"):
        gpu["note"] = "已启用 AMD ROCm 加速（HIP " + str(gpu.get("hip_version") or "") + "）"
    elif gpu.get("backend") == "directml":
        gpu["note"] = "ONNX DirectML 计算验证通过"
    elif gpu.get("backend") == "onnx-cuda":
        gpu["note"] = "ONNX CUDA 可用，PyTorch 使用 CPU"
    elif gpu["vendor"] == "nvidia" and not gpu["cuda"]:
        gpu["note"] = "检测到 NVIDIA 显卡，但未安装 CUDA 版 torch；改用 CUDA 运行时可显著加速"
    elif gpu["vendor"] == "amd" and not (gpu.get("directml") or gpu.get("torch_directml")):
        gpu["note"] = "AMD 可使用 ONNX DirectML，兼容的 Radeon 可选 ROCm"
    elif gpu["vendor"] == "intel" and not (gpu.get("directml") or gpu.get("torch_directml")):
        gpu["note"] = "Intel 可使用 XPU 或 ONNX DirectML"
    return gpu


def detect():
    """返回 GPU 信息 dict（惰性探测一次并缓存）。"""
    global _cache
    if _cache is None:
        try:
            _cache = _probe()
        except Exception:
            _cache = {"available": False, "backend": None, "device": "cpu",
                      "name": None, "vendor": None, "recommended_backend": "cpu",
                      "cuda": False, "mps": False, "directml": False,
                      "onnx_gpu": False, "onnx_provider": "CPUExecutionProvider",
                      "rocm": False, "hip_version": None, "xpu": False}
    if _cache.get("vendor") == "nvidia":
        _cache["cuda_track"] = cuda_track(_cache.get("capability"))
    if _cache.get("vram_total_mb"):
        from engine_memory import describe
        _cache["memory_plans"] = describe(_cache["vram_total_mb"], _cache.get("vram_free_mb"))
        _cache["memory_borrow"] = describe(_cache["vram_total_mb"], _cache.get("vram_free_mb"), "allow")
    return _cache


def torch_device():
    """返回适合 torch 的设备字符串：'cuda' / 'privateuseone:0'(DirectML) / 'mps' / 'cpu'。"""
    from engine_memory import safe_device
    return safe_device(detect()["device"])


def directml_usable():
    """DirectML 设备**真跑一次矩阵乘**验证可用（装上了 ≠ 能用；也是"加速到底生不生效"的判据）。"""
    try:
        import torch
        import torch_directml  # noqa: F401
        dev = str(torch_directml.device(0))
        a = torch.ones(64, 64).to(dev)
        c = (a @ a).to("cpu")
        return bool(torch.isfinite(c).all().item()) and abs(float(c[0, 0]) - 64.0) < 1e-3
    except Exception:
        return False


def _probe_torch(dev, n=64):
    """在指定 torch 设备上真跑一次矩阵乘。返回 (ok, 说明)。"""
    try:
        import torch
        a = torch.ones(n, n, device=dev)
        c = (a @ a).to("cpu")
        v = float(c[0, 0])
        if not bool(torch.isfinite(c).all().item()):
            return False, "结果含非有限值"
        if abs(v - n) > 1e-2 * n:
            return False, "结果不符（%g，期望 %g）" % (v, n)
        return True, "真算通过（%d×%d 矩阵乘）" % (n, n)
    except Exception as e:                        # noqa: BLE001
        return False, str(e)[:90]


def _onnx_probe_bytes():
    """ONNX IR 7, opset 13. Add(x, x) -> y, both float[1, 4].

    Use a fixed serialized graph so the probe needs only the runtime. Building
    one with an optional onnx package can emit an IR newer than the GPU pack.
    """
    return bytes.fromhex(
        "08073a410a0e0a01780a01781201792203416464120570726f6265"
        "5a130a0178120e0a0c080112080a0208010a020804"
        "62130a0179120e0a0c080112080a0208010a0208044202100d"
    )


def onnx_options(ort, ep, threads=None):
    so = ort.SessionOptions()
    if threads:
        so.intra_op_num_threads = int(threads)
        so.inter_op_num_threads = 1
    if ep == "DmlExecutionProvider":
        so.enable_mem_pattern = False
        so.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    return so


def dml_adapters(ort):
    """Expose DXGI indices reported by the active ORT package, never WMI order."""
    result = {}
    try:
        for ep in ort.get_ep_devices():
            if ep.ep_name != 'DmlExecutionProvider':
                continue
            meta = ep.device.metadata
            index = int(meta.get('DxgiAdapterNumber', -1))
            if 0 <= index < 64:
                result[index] = {'id': index, 'name': str(meta.get('Description') or ep.device.vendor),
                                 'memory': str(meta.get('DxgiVideoMemory', ''))}
    except (AttributeError, RuntimeError, ValueError, TypeError):
        pass
    return list(result.values())


def onnx_devices(providers):
    from engine_memory import onnx_limit
    index = os.environ.get("FUFUMIDI_DML_DEVICE", "")
    limit = onnx_limit()
    result = []
    for entry in providers:
        ep, opts = entry if isinstance(entry, tuple) else (entry, {})
        if ep == "DmlExecutionProvider" and index.isdecimal() and len(index) <= 2 and int(index) < 64:
            entry = (ep, {**opts, "device_id": int(index)})
        if ep == "CUDAExecutionProvider" and limit:
            entry = (ep, {**opts, "gpu_mem_limit": str(limit),
                          "arena_extend_strategy": "kSameAsRequested", "cudnn_conv_use_max_workspace": "0"})
        result.append(entry)
    return result


def probe_acceleration(ep="CUDAExecutionProvider"):
    """Fresh-process probe. Only fixed capability fields leave the engine."""
    import sys
    from importlib import import_module
    from pathlib import Path
    report = {"python": "%d.%d" % sys.version_info[:2], "ok": False, "provider": ep}
    roots = [Path(root).resolve() for root in os.getenv("PYTHONPATH", "").split(os.pathsep) if root]
    def origin(module):
        source = Path(module.__file__).resolve()
        # engine-view on Windows consists of junctions, not copied wheels.
        return any(source.is_relative_to((base / module.__name__).resolve()) for base in roots)

    try:
        import torch
        report.update(torch=str(torch.__version__), cuda=torch.version.cuda,
                      cudnn=torch.backends.cudnn.version(), torchPack=origin(torch))
    except Exception:
        report["torchPack"] = False
    try:
        import onnxruntime as ort
        report.update(ort=ort.__version__, ortPack=origin(ort))
        try:
            from onnxruntime.capi import version_info
            report["ortCuda"] = getattr(version_info, "cuda_version", None)
            report["ortCudnn"] = getattr(version_info, "cudnn_version", None)
        except (AttributeError, ImportError):
            pass
        if ep not in ort.get_available_providers():
            report["issue"] = "ONNX_PROVIDER"
        else:
            report["ok"], _ = _verify_onnx_provider(ep)
            if not report["ok"]:
                cuda, ort_cuda = report.get("cuda"), report.get("ortCuda")
                mismatch = cuda and ort_cuda and cuda.split(".")[0] != ort_cuda.split(".")[0]
                report["issue"] = "ONNX_CUDA_MISMATCH" if mismatch else "ONNX_COMPUTE"
    except Exception:
        report["issue"] = "ONNX_IMPORT"
    for name in ("torchaudio", "torchvision", "transformers"):
        try:
            module = import_module(name)
            report[name] = str(module.__version__)
            if name != "transformers":
                report[name + "Pack"] = origin(module)
        except Exception:
            report[name] = None
    return report


def _verify_onnx_provider(ep):
    """Run a tiny Add model and require `ep` to be in the session's active providers.

    ONNX Runtime silently falls back to CPU when a provider's native DLLs are missing
    (for example onnxruntime-gpu 1.27+ needing CUDA 13 DLLs next to torch cu128).
    A successful sess.run() alone is therefore not proof of GPU execution."""
    try:
        import numpy as np
        import onnxruntime as ort
        blob = _onnx_probe_bytes()
        so = onnx_options(ort, ep, 1)
        so.log_severity_level = 3
        # The probe has one Add. Its execution on CPU proves nothing about an
        # accelerator, even when both providers appear in get_providers().
        if ep != "CPUExecutionProvider" and hasattr(so, "add_session_config_entry"):
            so.add_session_config_entry("session.disable_cpu_ep_fallback", "1")
        sess = ort.InferenceSession(blob, so, providers=onnx_devices([ep]))
        if hasattr(sess, "disable_fallback"):
            sess.disable_fallback()
        active = list(sess.get_providers()) if hasattr(sess, 'get_providers') else []
        if ep not in active:
            return False, "已回退到 CPU（实际运行：%s）" % (", ".join(active) or '?')
        got = sess.run(None, {"x": np.ones((1, 4), dtype=np.float32)})[0]
        ok = bool(np.allclose(got, 2.0))
        return (ok, "真算通过" if ok else "输出不符（期望全 2.0）")
    except Exception as e:                        # noqa: BLE001
        return False, str(e)[:120]


_EP_LABEL = {
    "CUDAExecutionProvider": "CUDA", "DmlExecutionProvider": "DirectML",
    "ROCMExecutionProvider": "ROCm", "MIGraphXExecutionProvider": "MIGraphX",
    "OpenVINOExecutionProvider": "OpenVINO", "TensorrtExecutionProvider": "TensorRT",
    "CoreMLExecutionProvider": "CoreML", "XnnpackExecutionProvider": "XNNPACK",
    "CPUExecutionProvider": "CPU",
}


def verify_backends():
    """逐个**已装的加速包**真算一遍：装了 ≠ 能用。
    返回 [{k, name, installed, usable, device, detail}]，供体检报告逐条展示。
    覆盖：CUDA / ROCm / XPU / MPS / DirectML / 每个 ONNX ExecutionProvider / 运行时依赖。"""
    res = []

    def add(k, name, installed, usable, device, detail):
        res.append({"k": k, "name": name, "installed": bool(installed), "usable": bool(usable),
                    "device": device, "detail": detail})

    try:
        import torch
    except Exception as e:                        # noqa: BLE001
        add("torch", "PyTorch", False, False, "", str(e)[:90])
        return res

    hip = getattr(torch.version, "hip", None)
    try:
        cuda_avail = bool(torch.cuda.is_available())
    except Exception:                             # noqa: BLE001
        cuda_avail = False
    if hip:
        ok, det = _probe_torch("cuda:0") if cuda_avail else (False, "未检测到可用设备（ROCm 未生效）")
        add("rocm", "ROCm（AMD，torch 走 cuda 命名空间）", True, ok, "cuda:0", det)
    else:
        ok, det = _probe_torch("cuda:0") if cuda_avail else (False, "未检测到 CUDA 设备")
        add("cuda", "CUDA（NVIDIA）", bool(cuda_avail), ok, "cuda:0", det)
    # XPU（Intel）
    try:
        import torch.xpu as xpu
        xpu_avail = bool(xpu.is_available())
        ok, det = _probe_torch("xpu:0") if xpu_avail else (False, "未检测到 XPU 设备")
        add("xpu", "XPU（Intel Arc / 核显）", xpu_avail, ok, "xpu:0", det)
    except Exception as e:                        # noqa: BLE001
        add("xpu", "XPU（Intel Arc / 核显）", False, False, "", "未安装 torch.xpu：%s" % str(e)[:60])
    # MPS（Apple）
    try:
        mps_avail = bool(getattr(torch.backends, "mps", None) and torch.backends.mps.is_available())
        ok, det = _probe_torch("mps") if mps_avail else (False, "未检测到 MPS 设备")
        add("mps", "MPS（Apple 芯片）", mps_avail, ok, "mps", det)
    except Exception as e:                        # noqa: BLE001
        add("mps", "MPS（Apple 芯片）", False, False, "", str(e)[:90])
    # DirectML（AMD / Intel）
    try:
        import torch_directml  # noqa: F401
        dml_installed = True
        dml_dev = str(torch_directml.device(0))
    except Exception as e:                        # noqa: BLE001
        dml_installed, dml_dev = False, ""
        dml_detail = "未安装 torch-directml：%s" % str(e)[:60]
    else:
        ok, det = _probe_torch(dml_dev)
        dml_detail = det
        dml_ok_flag = ok
    if dml_installed:
        add("directml", "DirectML（AMD / Intel）", True, dml_ok_flag, dml_dev, dml_detail)
    else:
        add("directml", "DirectML（AMD / Intel）", False, False, "", dml_detail)
    # ONNX：逐个 provider 真跑一遍（列在 get_available_providers 里 ≠ 真能用）
    try:
        import onnxruntime as ort
        eps = list(ort.get_available_providers())
    except Exception as e:                        # noqa: BLE001
        add("onnx", "ONNX Runtime", False, False, "", "未安装 onnxruntime：%s" % str(e)[:60])
        eps = []
    for ep in eps:
        label = _EP_LABEL.get(ep, ep)
        ok, detail = _verify_onnx_provider(ep)
        add("onnx:" + ep, "ONNX · %s" % label, True, ok, ep, detail)
    # 运行时依赖（它们挂了，模型的加载链路就不通）
    for mod, why in (("torchaudio", "音频读取 / 重采样"), ("transformers", "部分识别模型依赖"),
                     ("librosa", "拍点与特征"), ("soundfile", "音频读写"), ("numpy", "数值")):
        try:
            m = __import__(mod)
            add("dep:" + mod, "%s（%s）" % (mod, why), True, True, "", getattr(m, "__version__", "?"))
        except Exception as e:                    # noqa: BLE001
            # 导入失败 = 没装成/装坏了 —— installed 也要如实为 False（否则显示"已装但不可用"，误导）
            add("dep:" + mod, "%s（%s）" % (mod, why), False, False, "", str(e)[:90])
    return res


#: 每个吃算力的模型/引擎**实际**会用的设备。判据与各自真实的选路代码一致，不是猜的：
#:   · CUDA / ROCm 可用 → torch 系模型全部走 GPU
#:   · DirectML(AMD/Intel) → 逐算子支持的走 GPU；只认 CUDA 的库只能 CPU（原因写在 why 里）
#:   · ONNX 侧看 ExecutionProvider
#: 由 health.gpu_info() 收进体检报告，用户在设置里就能看到"这个模型 GPU 加速到底生不生效"。
_CONSUMERS = (
    ("msst", "分离（MSST / BS-RoFormer 等）", ("cuda", "mps", "xpu", "directml"), ""),
    ("muscriptor", "扒谱（MuScriptor）", ("cuda", "mps", "xpu"), ""),
    ("aria", "扒谱（ARIA-AMT）", ("cuda",), ""),
    ("cover", "翻唱变声（RVC）", ("cuda", "xpu"), ""),
    ("piano_pt", "钢琴专用转录", ("cuda",), "piano_transcription_inference 只支持 CUDA"),
    ("transkun_v2_aug", "转录（TransKun V2 Aug）", ("cuda", "xpu"), "与 TransKun 共用运行时"),
    ("transkun", "转录（transkun）", ("cuda", "xpu"), "transkun CLI 不认 DirectML 设备名"),
)


def consumer_devices():
    """逐模型/引擎的加速状态：{k, name, device, gpu, why}。"""
    g = detect() or {}
    dev = g.get("device") or "cpu"
    backend = g.get("backend") or "cpu"
    kinds = set()
    if dev == "cuda":
        kinds.add("cuda")
    if dev in ("mps", "xpu"):
        kinds.add(dev)
    if str(dev).startswith("privateuseone"):
        kinds.add("directml")
    dml_ok = directml_usable() if "directml" in kinds else False
    onnx = g.get("onnx_provider") or "CPUExecutionProvider"
    out = []
    for key, name, allow, why in _CONSUMERS:
        ok = bool(kinds & set(allow))
        if ok and "directml" in kinds and "cuda" not in kinds and "mps" not in kinds:
            ok = dml_ok                      # DirectML 必须真的能算（否则照样是 CPU 在跑）
        dev_use = ("rocm" if backend == "rocm" else dev) if ok else "cpu"
        reason = why
        if not ok and not why:
            reason = "当前后端 %s 不被该模型支持" % backend
        elif ok and "directml" in kinds and "cuda" not in kinds:
            reason = "DirectML 实测可算（64×64 矩阵乘校验通过）"
        elif ok:
            reason = "%s 可用" % backend
        out.append({"k": key, "name": name, "device": dev_use, "gpu": ok, "why": reason})
    out.append({"k": "diffsinger", "name": "DiffSinger", "device": onnx,
                "gpu": onnx != "CPUExecutionProvider", "why": "ONNX Runtime"})
    out.append({"k": "onnx", "name": "ONNX Runtime", "device": onnx,
                "gpu": onnx != "CPUExecutionProvider",
                "why": g.get("onnx_note") or "onnxruntime ExecutionProvider"})
    return out


def onnx_provider():
    """返回 onnxruntime 应优先使用的 ExecutionProvider。"""
    return detect()["onnx_provider"]
