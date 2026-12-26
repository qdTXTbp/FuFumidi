# -*- coding: utf-8 -*-
"""
性能模式：为不同配置的电脑控制引擎计算强度
==========================================
- 最高质量 默认：全部 CPU 核心，识别最完整
- 均衡      ：限制到 ≤4 核，降低内存占用与系统争用
- 低配省资源：限制到 2 核，适合低配 / 老机器（更省内存，不会拖垮整机）
             ★ 名字如实：它在正常机器上**比「最高质量」慢**，不是提速档

实现方式：
- 设置 OpenMP / MKL / NumPy / Numba 线程数环境变量（在引擎导入前生效）
- torch.set_num_threads() 限制 torch 线程
- basic-pitch 的 onnxruntime 会话用自定义 SessionOptions 限制 intra-op 线程
（引擎均为懒加载，转码时才生效，不影响 GUI 启动速度。）

自动性能评估（detect_recommended）：根据 CPU 核数 / 内存 / GPU 自动推荐
档位并给出上限——高配置解锁全部档位，低配置锁定「低配省资源」档防止崩溃。
"""

import os
import sys
from pathlib import Path
from contextvars import ContextVar

# 常驻进程连续处理多个请求，设备信息只属于本次推理。
_execution = ContextVar("execution", default=None)
_evidence = ContextVar("note_evidence", default=None)


def reset_execution():
    _execution.set(None)
    _evidence.set(None)


def report_basic_frames(events):
    """Return observed means of note activations, never velocity or a calibrated probability."""
    import math
    values = []
    for event in events:
        if len(values) >= 20000:
            break
        try:
            seconds, _, midi, activation = event[:4]
            t, pitch, score = float(seconds), int(midi), float(activation)
            if not (math.isfinite(t) and t >= 0 and 0 <= pitch <= 127 and 0 <= score <= 1):
                continue
            values.append([round(t * 1000), pitch, round(score, 5)])
        except (TypeError, ValueError, IndexError, OverflowError):
            continue
    _evidence.set({"source": "basic-frame-mean", "values": values} if values else None)


def report_execution(engine, device, fallback=None, *, requested=None, cached=None):
    name = str(device or "").lower().split(":")[0]
    if name not in ("cpu", "cuda", "xpu", "mps", "directml", "dml", "rocm"):
        return
    if name == "cuda" and os.environ.get("FUFUMIDI_GPU_KINDS") == "rocm":
        name = "rocm"
    result = {"engine": engine, "device": name, "fallback": fallback}
    if requested:
        result["requested"] = requested
    if cached is not None:
        result["cached"] = bool(cached)
    _execution.set(result)


def execution_result():
    info = _execution.get()
    result = {"execution": dict(info)} if info else {}
    evidence = _evidence.get()
    if evidence:
        result["note_evidence"] = evidence
    return result


# 每档限制的线程数；0 表示不限（用全部核心）
PERF_MODES = {"quality": 0, "balanced": 4, "fast": 2}
# ★ 标签必须如实描述代价（2026-10-14 改）：fast 的真实语义是「资源最少」，
#   它在正常机器上**比 quality 慢** —— PERF_MODES 是 quality=0(全核)/fast=2，
#   再叠加 engine_pt._PERF_BATCH 的 quality=32/fast=8。
#   旧标签「高性能」会让用户为了「快」去点最慢的那一档。
PERF_LABELS = {"quality": "最高质量", "balanced": "均衡", "fast": "低配省资源"}

_THREAD_ENV = ("OMP_NUM_THREADS", "MKL_NUM_THREADS", "NUMEXPR_NUM_THREADS",
               "NUMBA_NUM_THREADS", "OPENBLAS_NUM_THREADS")


def resolve_threads(perf):
    """返回该性能模式应使用的线程数；None = 不限制（全部核心）。"""
    n = PERF_MODES.get(perf or "quality", 0)
    if n <= 0:
        return None
    cores = os.cpu_count() or 4
    return max(1, min(int(n), cores))


_thread_defaults = None


def apply_global(perf):
    """Limit worker threads and undo the previous preset when returning to quality."""
    global _thread_defaults
    n = resolve_threads(perf)
    if n is None and _thread_defaults is None:
        return
    try:
        import torch
    except Exception:
        torch = None
    if _thread_defaults is None:
        try:
            original = torch.get_num_threads() if torch else None
        except Exception:
            original = None
        _thread_defaults = ({k: os.environ.get(k) for k in _THREAD_ENV}, original)
    env, original = _thread_defaults
    for var, value in env.items():
        if n is None and value is None:
            os.environ.pop(var, None)
        else:
            os.environ[var] = str(n if n is not None else value)
    try:
        if torch and (n or original):
            torch.set_num_threads(n or original)
    except Exception:
        pass
    if n is None:
        _thread_defaults = None


def _ram_gb():
    """跨平台物理内存（GB）。返回 None 表示探测失败。"""
    try:
        if os.name == "nt":
            import ctypes

            class _MS(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong), ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong), ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong), ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]

            ms = _MS()
            ms.dwLength = ctypes.sizeof(_MS)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(ms)):
                return ms.ullTotalPhys / (1024.0 ** 3)
        elif sys.platform == "darwin":
            import subprocess
            r = subprocess.run(["sysctl", "-n", "hw.memsize"],
                               capture_output=True, text=True, timeout=5)
            return int(r.stdout.strip()) / (1024.0 ** 3)
        else:
            return os.sysconf("SC_PHYS_PAGES") * os.sysconf("SC_PAGE_SIZE") / (1024.0 ** 3)
    except Exception:
        return None


def detect_recommended():
    """根据本机硬件自动评估推荐性能档位（只推荐，不强制）。

    返回 dict:
        recommended  推荐档位（quality / balanced / fast）
        reasons      推荐说明（供 UI 展示）
        hardware     {cpu_cores, ram_gb, gpu}

    用途：启动时随 probe 返回，UI 据此默认选中推荐档位并给出提示；
    用户始终可手动切换任意档位（低配置也允许挑战最高质量）。
    """
    res = {"recommended": "balanced", "reasons": [], "hardware": {}}
    cores = os.cpu_count() or 4
    res["hardware"]["cpu_cores"] = cores
    ram = _ram_gb()
    if ram is not None:
        res["hardware"]["ram_gb"] = round(ram, 1)

    gpu_backend = None
    gpu_avail = False
    try:
        from engine_gpu import detect as _gpu_detect
        _g = _gpu_detect()
        gpu_backend = _g.get("backend")
        gpu_avail = bool(_g.get("available"))
    except Exception:
        pass
    res["hardware"]["gpu"] = gpu_backend
    if gpu_avail:
        res["hardware"]["gpu_available"] = True

    # 简单评分：核数 + 内存 + GPU
    score = 0
    if cores >= 12:
        score += 3
    elif cores >= 8:
        score += 2
    elif cores >= 6:
        score += 1
    if ram is not None:
        if ram >= 32:
            score += 2
        elif ram >= 16:
            score += 1
        elif ram < 6:
            score -= 2
    if gpu_avail:
        score += 2

    if score >= 5:
        # 高配置：以前默认推「均衡」，理由是「GPU 批量推理 2.3× 提速且边界质量损失极小」。
        # 实测推翻了这个前提：批量推理必须关闭 prelude_forcing，而它正是"跨段延续的音符按
        # 原乐器续上"的机制 —— 同一首歌实测（batch=1 vs 4）：相邻 5s 分块换乐器组 1 次 → 16 次、
        # 音符 2531 → 1962（少 22%）、非鼓轨 5 条 → 9 条，听感就是"同一段旋律每隔几秒换音色"。
        # 因此默认改为「最高质量」；批量推理变成转录页上的显式开关，由用户知情后取舍。
        if gpu_backend in ("cuda", "rocm", "xpu", "mps"):
            res["recommended"] = "quality"
            res["reasons"].append(
                "高配置 + GPU：默认「最高质量」（串行推理，跨段音色一致）；"
                "需要更快可在转录页打开「批量推理」（约 2.3× 提速，代价是跨段延续的音符"
                "可能被重新判定乐器）")
        else:
            res["recommended"] = "quality"
            res["reasons"].append(
                "高配置（多核 CPU + 充足内存" + (" + GPU" if gpu_avail else "") +
                "）：默认使用最高质量模式与模型")
    elif score >= 2:
        res["recommended"] = "balanced"
        res["reasons"].append("中配置：推荐「均衡」档，可按需手动选择最高质量")
    else:
        res["recommended"] = "fast"
        res["reasons"].append("低配置：建议使用「低配省资源」档以保持流畅（可手动调整）")
    return res


def _basic_pitch_model_candidates():
    """Returns candidate basic-pitch ONNX model paths in preference order."""
    from basic_pitch import ICASSP_2022_MODEL_PATH
    p = Path(ICASSP_2022_MODEL_PATH)
    cands = []
    models_dir = os.environ.get("FUFUMIDI_MODELS_DIR")
    if models_dir:
        cands.append(Path(models_dir) / "basic_pitch_quant.onnx")
    if p.parent.is_dir():
        cands.append(p.parent / "nmp.quant.onnx")
    if not p.is_file():
        parent = p.parent
        for name in (p.name + ".onnx", "nmp.onnx"):
            cand = parent / name
            if cand.is_file():
                cands.append(cand)
        if parent.is_dir():
            for f in sorted(parent.glob("*.onnx")):
                if f not in cands:
                    cands.append(f)
    if p.is_file():
        cands.append(p)
    out = []
    for c in cands:
        try:
            if c.is_file() and str(c) not in out:
                out.append(str(c))
        except Exception:
            pass
    if not out and p.exists():
        return [str(p)]
    return out


def _resolve_basic_pitch_model():
    """Compatibility wrapper returning the first candidate path."""
    cands = _basic_pitch_model_candidates()
    return cands[0] if cands else ""


_basic_model_cache = {}

def make_basic_model(num_threads, force_cpu=False, model_path=None):
    """Select an ONNX session, retrying the same weights on CPU if needed."""
    candidates = [model_path] if model_path else _basic_pitch_model_candidates()
    try:
        import onnxruntime as ort
        from basic_pitch import inference as inf
        from engine_gpu import detect, onnx_options, onnx_devices
    except ImportError:
        # Older basic-pitch installations may only ship a TensorFlow model.
        return candidates[0] if candidates else ""

    cpu = "CPUExecutionProvider"
    hardware = {} if force_cpu else detect()
    primary = hardware.get("onnx_provider") or cpu
    requested = hardware.get("onnx_requested") or primary

    def fingerprint(file):
        try:
            st = os.stat(file)
            return (file, st.st_ino, st.st_size, st.st_mtime_ns)
        except OSError:
            return (file, None)

    adapter = os.environ.get("FUFUMIDI_DML_DEVICE", "") if primary == "DmlExecutionProvider" else None
    from engine_memory import onnx_limit
    limit = onnx_limit() if primary == "CUDAExecutionProvider" else 0
    key = (int(num_threads or 0), primary, requested, adapter, tuple(map(fingerprint, candidates)), limit)
    for old in list(_basic_model_cache):
        if old[1] == "CUDAExecutionProvider" and old[-1] != limit:
            del _basic_model_cache[old]
    if key in _basic_model_cache:
        model = _basic_model_cache.pop(key)
        _basic_model_cache[key] = model
        model._fu_cached = True
        return model

    failure = None
    tried_onnx = False
    for path in candidates:
        if not str(path).lower().endswith(".onnx"):
            continue
        tried_onnx = True
        for ep in ([primary, cpu] if primary != cpu else [cpu]):
            try:
                so = onnx_options(ort, ep, num_threads)
                # The Basic Pitch filter bank is sensitive to TF32 rounding.
                # Keep FP32 for this model only, without changing global torch
                # precision, other engines, or CPU fallback order.
                target = (ep, {"use_tf32": "0"}) if ep == "CUDAExecutionProvider" else ep
                providers = [cpu] if ep == cpu else [target, cpu]
                session = ort.InferenceSession(path, sess_options=so, providers=onnx_devices(providers))
                active = session.get_providers()
                if not active or active[0] != ep:
                    # ORT may report a successful construction after silently
                    # switching to CPU. Reopen with the intended CPU options.
                    del session
                    continue
                if hasattr(session, "disable_fallback"):
                    session.disable_fallback()
                model = inf.Model.__new__(inf.Model)
                model.model_type = inf.Model.MODEL_TYPES.ONNX
                model.model = session
                model._fu_path = path
                model._fu_cached = False
                model._fu_requested = requested
                model._fu_fallback = None
                if ep != requested:
                    model._fu_fallback = "UNSUPPORTED" if hardware.get("arch_supported") is False else "GPU_INIT"
                    return model  # never cache a CPU session as a working GPU
                while len(_basic_model_cache) >= 2:
                    _basic_model_cache.pop(next(iter(_basic_model_cache)))
                _basic_model_cache[key] = model
                return model
            except Exception as exc:
                failure = str(exc)[:300]
    if tried_onnx or model_path:
        raise RuntimeError("Basic Pitch ONNX 初始化失败：" + (failure or "设备不可用"))
    return candidates[0] if candidates else ""


def discard_basic_model(model):
    """Drop a failed session before asking the CPU for another copy."""
    for key, value in list(_basic_model_cache.items()):
        if value is model:
            del _basic_model_cache[key]
