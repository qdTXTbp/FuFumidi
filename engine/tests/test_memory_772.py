import os
from contextlib import nullcontext
from types import SimpleNamespace
from pathlib import Path
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import engine_gpu
import engine_memory as mem
import engine_perf
import miros_adapter as adapter


@pytest.mark.parametrize("cap,track", [
    ("6.1", "cu126"), ("7.0", "cu126"), ("7.5", "cu128"), ("12.0", "cu128"),
    ("4.0", "cpu"), (None, None)])
def test_arch_tracks(cap, track):
    assert engine_gpu.cuda_track(cap) == track


def test_plans_and_pressure():
    plans = [mem.plan(12288, 11900, p) for p in ("fast", "balanced", "quality")]
    assert [p.batch for p in plans] == [1, 4, 8]
    assert [p.cap for p in plans] == [4096, 7864, 9340]
    assert mem.plan(12288, 11000, "quality", "low").cap == 4096
    assert mem.plan(4096, 500, "quality").cap == 116
    assert mem.plan(4096, 200, "quality").cap == 0
    assert mem.plan(4096, 1000, "quality", "allow").cap == 808
    assert mem.plan(8192, 0, "balanced", reclaim=4000).cap == 2635


def test_limited_allocator_recovers_after_failure(monkeypatch):
    class Api:
        last = .85
        def get_per_process_memory_fraction(self, key):
            return self.last
        def set_per_process_memory_fraction(self, value, key):
            self.last = value
        def mem_get_info(self, key):
            return 10*1024**3, 12*1024**3
    api = Api()
    monkeypatch.delenv("FUFUMIDI_DISABLE_GPU", raising=False)
    monkeypatch.setattr(engine_gpu, "detect", lambda: {"device": "cuda"})
    monkeypatch.setitem(sys.modules, "torch", SimpleNamespace(cuda=api))
    h = mem.begin("quality", "low")
    try:
        assert api.last == pytest.approx(1/3)
        assert mem.onnx_limit() == int(4096*.85)*mem.MIB
    finally:
        mem.end(h)
    assert api.last == .85 and mem.onnx_limit() == 0


def test_offline_config_restored_even_if_loader_fails():
    prev = os.getcwd()
    with pytest.raises(RuntimeError):
        with adapter.offline_config():
            config = Path.cwd() / adapter._CONFIG_ID / "config.json"
            assert "rotary" in config.read_text()
            raise RuntimeError("simulated")
    assert os.getcwd() == prev and not config.exists()


class Tensor(list):
    def __getitem__(self, key):
        return Tensor(super().__getitem__(key)) if isinstance(key, slice) else super().__getitem__(key)
    def to(self, device):
        self.device = device
        return self
    def detach(self):
        return self
    def cpu(self):
        return self
    def numpy(self):
        return list(self)


class Model:
    def __init__(self):
        self.calls = []
    def to(self, device):
        self.device = device
    def inference(self, chunk, _):
        self.calls.append((self.device, tuple(chunk)))
        if self.device == "cuda" and (len(chunk)>2 or chunk[0]==4):
            raise RuntimeError("CUDA out of memory")
        return chunk


def test_partial_batch_oom_no_duplicate_or_lost_segments(monkeypatch):
    ctx = SimpleNamespace(cuda=SimpleNamespace(empty_cache=lambda: None,
                          get_device_capability=lambda idx: (6, 1)), inference_mode=nullcontext)
    monkeypatch.setattr(adapter, "_clear", lambda _: None)
    model = Model()
    result = list(adapter.batches(ctx, model, Tensor(range(8)), "cuda"))
    assert [x for _, batch in result for x in batch] == list(range(8))
    assert [i for i,batch in result] == [2,4,5,6,7,8]
    assert model.calls[:3] == [("cuda", tuple(range(n))) for n in (8,4,2)]
    assert engine_perf.execution_result()["execution"]["fallback"] == "oom"


def test_cpu_loader_only_local_weights(tmp_path):
    args = []
    file = tmp_path / "test.ckpt"
    def record(path, **kw):
        args.append(kw)
    loader = adapter._CpuLoader(SimpleNamespace(load=record), [file])
    loader.load(file, weights_only=False, map_location="cuda")
    assert args == [dict(weights_only=True, map_location="cpu", mmap=True)]
    with pytest.raises(RuntimeError):
        loader.load(tmp_path / "other.ckpt")


def test_managed_miros_oom_returns_to_queue_without_cpu_replay(monkeypatch):
    ctx = SimpleNamespace(cuda=SimpleNamespace(empty_cache=lambda: None,
                          get_device_capability=lambda idx: (6, 1)), inference_mode=nullcontext)
    monkeypatch.setattr(adapter, "_clear", lambda _: None)
    model = Model()
    try:
        with mem.attempt("compact", {}):
            with pytest.raises(RuntimeError, match="GPU_MEMORY"):
                list(adapter.batches(ctx, model, Tensor(range(8)), "cuda", batch_cap=1))
        assert [device for device, _ in model.calls] == ["cuda"] * 5
        assert not mem.managed()
    finally:
        engine_perf.reset_execution()
