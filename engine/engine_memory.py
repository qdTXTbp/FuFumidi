"""Per-job accelerator budgets. Report allocator limits, not the size of a GPU.

PyTorch and ONNX Runtime own separate allocators, and drivers use additional
memory. Resolve free VRAM again before each job in the resident worker. A
limited allocator is released/restored in finally, including failed imports.
"""
from contextvars import ContextVar
from contextlib import contextmanager
from dataclasses import dataclass
import os
import sys

MIB = 1024 ** 2
_PROFILES = {
    # target share, optional ceiling (MiB), upper MIROS micro-batch
    "fast": (.40, 4096, 1),
    "balanced": (.64, 8192, 4),
    "quality": (.86, None, 8),
}


@dataclass(frozen=True)
class Budget:
    mode: str
    total: int
    free: int
    cap: int
    reserve: int
    batch: int
    low: bool

    @property
    def fraction(self):
        return min(1.0, self.cap / self.total) if self.total else 1.0


def plan(total=0, free=None, perf="quality", memory="auto", reclaim=0):
    """Inputs and all returned sizes use MiB. Zero total means unmeasured."""
    total = max(0, int(total or 0))
    free = total if free is None else max(0, min(total, int(free)))
    mode = "fast" if memory == "low" else perf if perf in _PROFILES else "quality"
    share, ceiling, batch = _PROFILES[mode]
    if not total:
        return Budget(mode, 0, 0, 0, 0, batch, mode == "fast")
    available = min(total, free + max(0, int(reclaim or 0)))
    # Preserve VRAM for Electron/DWM and non-PyTorch allocations.
    reserve = min(2560, max(384, total // 12, (total - 4096) // 3)) if memory != "allow" else 192
    limit = min(int(total * share), ceiling or total, max(0, available - reserve))
    if limit < 4400:
        batch = 1
    elif limit < 6100:
        batch = min(batch, 2)
    elif limit < 8500:
        batch = min(batch, 4)
    return Budget(mode, total, free, limit, reserve, batch, mode == "fast" or limit < 4400)


_active = ContextVar("fu_gpu_budget", default=None)


_attempt = ContextVar("fu_gpu_attempt", default=None)


def managed():
    return _attempt.get() in {"first", "compact", "cpu"}


def compact_retry():
    return _attempt.get() == "compact"


@contextmanager
def attempt(kind, params):
    """One retry owner per job. Legacy CLI calls retain their old fallback."""
    if kind not in {"first", "compact", "cpu"}:
        kind = None
    token = _attempt.set(kind)
    try:
        if kind == "compact":
            trim()
            params.update(muscriptor_batch=1, miros_batch=1)
        elif kind == "cpu":
            # Only used in an isolated process. Do not persist this choice in a worker.
            params.update(device="cpu")
        yield
    finally:
        _attempt.reset(token)


def current():
    return _active.get() or plan()


def describe(total, free, memory='auto'):
    return {mode: {"limit_mb": b.cap, "miros_batch": b.batch}
            for mode in _PROFILES for b in [plan(total, free, mode, memory)]}


def begin(perf, memory="auto", log=None, force_cpu=False):
    """The worker serializes inference, since torch limits are process-wide."""
    api, previous = None, None
    budget = plan(perf=perf, memory=memory)
    if not force_cpu and os.environ.get("FUFUMIDI_DISABLE_GPU") != "1":
        try:
            import engine_gpu
            gpu = engine_gpu.detect() or {}
            device = gpu.get("device", "cpu")
            if device in ("cuda", "xpu"):
                import torch
                api = getattr(torch, device)
                free, total = api.mem_get_info(0)
                reserved = getattr(api, "memory_reserved", lambda *_: 0)(0)
                idle = free // MIB
                if device == "cuda" and not gpu.get("rocm"):
                    idle = engine_gpu.desktop_free_mib(api, total // MIB, idle)
                    if log and idle < free // MIB:
                        log("[GPU] CUDA 可用 %d MiB · 整卡空闲 %d MiB，按较小值规划" % (free // MIB, idle))
                budget = plan(total // MIB, idle, perf, memory, reserved // MIB)
                allocator = getattr(api, "memory", api)
                setter = getattr(allocator, "set_per_process_memory_fraction", None)
                getter = getattr(allocator, "get_per_process_memory_fraction", None)
                if setter is not None:
                    previous = float(getter(0)) if getter is not None else 1.0
                    setter(min(previous, max(1, budget.cap) / budget.total), 0)
                else:
                    previous = None
                if hasattr(api, "reset_peak_memory_stats"):
                    api.reset_peak_memory_stats(0)
                if log:
                    log("[GPU] %s · %s · 空闲 %d / 总计 %d MiB · 分配器%s %d MiB" %
                        (device, budget.mode, budget.free, budget.total,
                         "上限" if previous is not None else "目标", budget.cap))
        except Exception as exc:
            # A missing accelerator dependency must never break CPU transcription.
            if log:
                log("[GPU] %s，使用保守批量" % type(exc).__name__)
    token = _active.set(budget)
    return token, api, previous


def end(handle, log=None):
    token, api, previous = handle
    try:
        if api is not None and log:
            try:
                peak = api.max_memory_allocated(0) // MIB
                pool = api.max_memory_reserved(0) // MIB
                log("[GPU] 本进程 PyTorch 分配峰值 %d MiB · 缓存池峰值 %d MiB" % (peak, pool))
            except Exception:
                pass
    finally:
        try:
            if api is not None and previous is not None:
                getattr(api, "memory", api).set_per_process_memory_fraction(previous, 0)
        except Exception:
            if log:
                log("[GPU] 无法恢复分配器设置，请重启引擎")
        finally:
            _active.reset(token)


def available_mib(device):
    """Resample at safe core boundaries, accounting for idle allocator blocks."""
    b = current()
    name = str(device).split(":")[0]
    if not b.total or name not in ("cuda", "xpu"):
        return None
    try:
        api = getattr(sys.modules["torch"], name)
        free, total = api.mem_get_info(0)
        idle = max(0, api.memory_reserved(0)-api.memory_allocated(0))
        # Other apps and CuDNN can allocate after admission. Respect both the
        # live measurement and the per-worker cap established at admission.
        return max(0, min((free+idle)//MIB - b.reserve, b.cap-api.memory_allocated(0)//MIB))
    except (KeyError, AttributeError, RuntimeError, OSError):
        return None


def safe_device(device):
    """Respect the same device choice for models whose upstream default is 'auto'."""
    if str(device).split(":")[0] not in ("cuda", "xpu"):
        return device
    b = current()
    if b.total and b.cap < 384:
        if managed():
            raise RuntimeError("GPU_MEMORY: 显存预算过低")
        return "cpu"
    return device


def onnx_limit():
    b = _active.get()
    if not b:
        return 0
    if b.total:
        # The EP arena does not include allocator overhead or weights allocated
        # outside ORT. Leave margin and grow on request, not in doubling steps.
        return max(32, int(b.cap * .85)) * MIB
    return {"fast": 512, "balanced": 1536}.get(b.mode, 0) * MIB


def oom(exc):
    msg = str(exc).casefold()
    return ("out of memory" in msg or "outofmemory" in type(exc).__name__.casefold()
            or "cublas_status_alloc_failed" in msg or "hiperroroutofmemory" in msg)


def trim():
    """Release cached device blocks on retries without loading new backends."""
    import gc
    gc.collect()
    torch = sys.modules.get("torch")
    for name in ("cuda", "xpu"):
        try:
            backend = getattr(torch, name)
            if backend.is_initialized():
                backend.empty_cache()
        except Exception:
            pass
