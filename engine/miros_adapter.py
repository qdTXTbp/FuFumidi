"""Isolated loading and finite-batch inference for the optional MIROS runtime."""
from contextlib import contextmanager, nullcontext
from copy import deepcopy
import gc
import json
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace

import engine_memory
from engine_perf import report_execution

# Only architecture metadata used by the pinned MusicFM encoder. Never request
# a model or credentials from Hugging Face during local transcription.
_CONFIG_ID = "facebook/wav2vec2-conformer-rope-large-960h-ft"
_CONFIG = dict(model_type="wav2vec2-conformer", position_embeddings_type="rotary",
               rotary_embedding_base=10000, hidden_size=1024, num_attention_heads=16,
               intermediate_size=4096, num_hidden_layers=24, hidden_act="swish",
               conv_depthwise_kernel_size=31, do_stable_layer_norm=True,
               layer_norm_eps=1e-5, conv_bias=True)


@contextmanager
def offline_config():
    # Both upstream implementations import the config class inside __init__.
    # A temporary relative directory also works with read-only runtime bundles.
    before = os.getcwd()
    with tempfile.TemporaryDirectory(prefix="fu-miros-") as root:
        directory = Path(root) / _CONFIG_ID
        directory.mkdir(parents=True)
        (directory / "config.json").write_text(json.dumps(_CONFIG), encoding="utf-8")
        try:
            os.chdir(root)
            yield
        finally:
            os.chdir(before)


def _allowed():
    import numpy as np
    from utils.task_manager import TaskManager
    from utils.event_codec import FastCodec
    from utils.note_event_dataclasses import EventRange, Event
    from utils.tokenizer import NoteEventTokenizer
    core = np.core
    return [TaskManager, FastCodec, NoteEventTokenizer, EventRange, Event, np.dtype,
            np.ndarray, core.multiarray.scalar, core.multiarray._reconstruct,
            *(type(np.dtype(x)) for x in ("f8", "f4", "i8", "i4", "u1"))]


class _CpuLoader:
    """View private to the upstream entry points. Never replace torch.load."""
    def __init__(self, torch, files):
        self._torch = torch
        self._files = {Path(x).resolve() for x in files}
        self.cuda = SimpleNamespace(is_available=lambda: False)

    def __getattr__(self, key):
        return getattr(self._torch, key)

    def load(self, path, *args, **kwargs):
        if Path(path).resolve() not in self._files:
            raise RuntimeError("MIROS 权重文件与当前运行时不匹配")
        try:
            return self._torch.load(path, map_location="cpu", weights_only=True, mmap=True)
        except RuntimeError as exc:
            # Older, non-zip torch storage cannot be memory-mapped.
            if "mmap" not in str(exc).lower():
                raise
            return self._torch.load(path, map_location="cpu", weights_only=True)


def load_model(mt, args, output, checkpoint, encoder):
    if not hasattr(mt, "initialize_trainer"):
        # Small test doubles and inference-only runtimes.
        return mt.load_model_checkpoint(args)
    import torch
    from config.config import shared_cfg
    from model.musicfm.model import musicfm_25hz as musicfm

    checkpoint, encoder = os.path.abspath(checkpoint), os.path.abspath(encoder)
    loader = _CpuLoader(torch, (checkpoint, encoder))
    previous = mt.initialize_trainer, mt.torch, musicfm.torch
    precision = torch.get_float32_matmul_precision()

    def config(_args, stage):
        return None, None, {"lightning_dir": output, "last_ckpt_path": checkpoint}, deepcopy(shared_cfg)

    try:
        with offline_config(), torch.serialization.safe_globals(_allowed()):
            mt.initialize_trainer = config
            mt.torch = musicfm.torch = loader
            return mt.load_model_checkpoint(args)
    finally:
        mt.initialize_trainer, mt.torch, musicfm.torch = previous
        torch.set_float32_matmul_precision(precision)


def _clear(torch):
    gc.collect()
    try:
        torch.cuda.empty_cache()
    except RuntimeError:
        pass


def _native_bf16(torch):
    try:
        return (torch.cuda.get_device_capability(0)[0] >= 8 and
                torch.cuda.is_bf16_supported(including_emulation=False))
    except (AttributeError, TypeError, RuntimeError):
        return False


def _fault(error):
    from engine_gpu import cuda_error_kind
    return cuda_error_kind(error) or ("cuda_other" if any(
        k in str(error).lower() for k in ("cublas", "cudnn", "bfloat16", "sm capability")) else "")


def _predict(torch, model, chunk, use_bf16):
    # MusicFM uses is_flash to select the encoder at construction, then uses
    # that flag again to cast its STFT input even without AMP. The latter
    # breaks FP32 on CPU and CUDA. Only change the instance during inference.
    encoder = getattr(model, "encoder", None)
    restore = not use_bf16 and getattr(encoder, "is_flash", False)
    if restore:
        encoder.is_flash = False
    try:
        amp = torch.autocast("cuda", dtype=torch.bfloat16) if use_bf16 else nullcontext()
        with torch.inference_mode(), amp:
            pred = model.inference(chunk, None).detach().cpu().numpy()
        if len(pred) != len(chunk):
            raise ValueError("MIROS 返回的分段数量与输入不一致")
        return pred
    finally:
        if restore:
            encoder.is_flash = True


def batches(torch, model, segments, requested, log=None, *, precision="auto", batch_cap=0):
    """Yield (completed, predictions). A failed batch never advances the cursor."""
    budget = engine_memory.current()
    device = engine_memory.safe_device(requested)
    fallback = "memory_budget" if device != requested else None
    batch = max(1, min(8, int(budget.batch)))
    if batch_cap:
        batch = min(batch, max(1, int(batch_cap)))
    if device == "cuda":
        if budget.total:
            weights = sum(p.numel() * p.element_size() for p in model.parameters()) // engine_memory.MIB
            if weights + 400 > budget.cap:
                if engine_memory.managed():
                    raise RuntimeError("GPU_MEMORY: MIROS 权重超过显存预算")
                device, fallback = "cpu", "memory_budget"
        if device == "cuda":
            try:
                model.to(device)
            except RuntimeError as exc:
                fallback = _fault(exc)
                if not fallback:
                    raise
                if engine_memory.managed():
                    raise RuntimeError("GPU_MEMORY" if fallback == "oom" else "GPU_RUNTIME") from exc
                device = "cpu"
            if device == "cpu":
                model.to("cpu")
                _clear(torch)
    if fallback:
        batch = 1
    use_bf16 = device == "cuda" and precision != "fp32" and _native_bf16(torch)
    if log:
        if fallback:
            log("[MIROS] 显存预算或设备限制，使用 CPU 逐段转录")
        log("[MIROS] %s · %s · 每批最多 %d 段" % (device, "BF16" if use_bf16 else "FP32", batch))
    report_execution("miros", device, fallback, requested=requested)
    offset, total = 0, len(segments)
    while offset < total:
        stop = min(total, offset + batch)
        error = ""
        try:
            pred = _predict(torch, model, segments[offset:stop].to(device), use_bf16)
        except RuntimeError as exc:
            error = _fault(exc)
            if device != "cuda" or not error:
                raise
        if error:
            # Clear only outside the exception handler to release traceback references.
            if error == "oom" and stop - offset > 1:
                batch = max(1, (stop - offset) // 2)
                if log:
                    log("[MIROS] 显存不足，减至每批 %d 段，从第 %d 段继续" % (batch, offset + 1))
            elif error == "cuda_other" and use_bf16:
                use_bf16 = False
                if log:
                    log("[MIROS] 当前算子不支持 BF16，切换至 FP32")
            else:
                if engine_memory.managed():
                    _clear(torch)
                    raise RuntimeError("GPU_MEMORY" if error == "oom" else "GPU_RUNTIME")
                batch, device, use_bf16 = 1, "cpu", False
                model.to("cpu")
                report_execution("miros", device, error, requested=requested)
                if log:
                    log("[MIROS] GPU 不可用，使用 CPU 从第 %d 段继续" % (offset + 1))
            _clear(torch)
            continue
        offset = stop
        yield offset, pred
