"""Provider verification, device isolation and same-model CPU recovery."""
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import engine_gpu
import engine_perf


@pytest.fixture
def sessions(monkeypatch, tmp_path):
    inference = pytest.importorskip("basic_pitch.inference")
    ort = pytest.importorskip("onnxruntime")
    model = tmp_path / "fixture.onnx"
    model.write_bytes(b"v1")
    gpu = {"onnx_provider": "CUDAExecutionProvider"}
    monkeypatch.setattr(engine_gpu, "detect", lambda: gpu)
    monkeypatch.setattr(engine_perf, "_basic_pitch_model_candidates", lambda: [str(model)])
    monkeypatch.setattr(engine_perf, "_basic_model_cache", {})
    state = SimpleNamespace(mode="ok", calls=[], gpu=gpu, inference=inference, file=model)

    def make(path, sess_options, providers):
        state.calls.append((path, providers.copy()))
        providers = [p[0] if isinstance(p, tuple) else p for p in providers]
        if providers[0] == "CUDAExecutionProvider":
            if state.mode == "fail":
                raise RuntimeError("missing CUDA DLL")
            if state.mode == "silent":
                providers = ["CPUExecutionProvider"]
        return SimpleNamespace(get_providers=lambda: providers)
    monkeypatch.setattr(ort, "InferenceSession", make)
    engine_perf.reset_execution()
    yield state
    engine_perf.reset_execution()


def test_basic_cuda_precision_does_not_change_cpu_or_other_models(sessions):
    engine_perf.make_basic_model(2)
    engine_perf.make_basic_model(2, force_cpu=True)
    assert sessions.calls[0][1] == [("CUDAExecutionProvider", {"use_tf32": "0"}), "CPUExecutionProvider"]
    assert sessions.calls[1][1] == ["CPUExecutionProvider"]
    assert engine_gpu.onnx_devices(["CUDAExecutionProvider"]) == ["CUDAExecutionProvider"]


def test_probe_works_without_onnx_package(monkeypatch):
    pytest.importorskip("onnxruntime")
    monkeypatch.setitem(sys.modules, "onnx", None)
    ok, detail = engine_gpu._verify_onnx_provider("CPUExecutionProvider")
    assert ok, detail


def test_dml_session_options():
    fake = SimpleNamespace(SessionOptions=SimpleNamespace, ExecutionMode=SimpleNamespace(ORT_SEQUENTIAL=42))
    options = engine_gpu.onnx_options(fake, "DmlExecutionProvider", 2)
    assert options.execution_mode == 42 and not options.enable_mem_pattern
    assert options.intra_op_num_threads == 2


@pytest.mark.parametrize("mode", ["fail", "silent"])
def test_gpu_initialization_failure_does_not_poison_cache(sessions, mode):
    sessions.mode = mode
    first = engine_perf.make_basic_model(2)
    assert first._fu_fallback == "GPU_INIT"
    assert first.model.get_providers() == ["CPUExecutionProvider"]
    assert not engine_perf._basic_model_cache
    sessions.mode = "ok"
    second = engine_perf.make_basic_model(2)
    assert second.model.get_providers()[0] == "CUDAExecutionProvider"
    assert second._fu_fallback is None
    assert not second._fu_cached
    assert engine_perf.make_basic_model(2) is second
    assert second._fu_cached
    sessions.file.write_bytes(b"model v2")
    assert engine_perf.make_basic_model(2) is not second
    assert engine_perf.make_basic_model(2, force_cpu=True).model.get_providers() == ["CPUExecutionProvider"]
    assert len(engine_perf._basic_model_cache) == 2


def test_unavailable_probe_distinguished_from_intentional_cpu(sessions):
    sessions.gpu.update(onnx_provider="CPUExecutionProvider", onnx_requested="CUDAExecutionProvider")
    forced = engine_perf.make_basic_model(1, force_cpu=True)
    auto = engine_perf.make_basic_model(1)
    assert forced._fu_fallback is None
    assert auto._fu_fallback == "GPU_INIT"
    sessions.gpu["arch_supported"] = False
    assert engine_perf.make_basic_model(1)._fu_fallback == "UNSUPPORTED"


def test_quality_restores_original_worker_limits(monkeypatch):
    threads = []
    monkeypatch.setitem(sys.modules, "torch", SimpleNamespace(get_num_threads=lambda: 12, set_num_threads=threads.append))
    monkeypatch.setattr(engine_perf, "_thread_defaults", None)
    monkeypatch.setattr(engine_perf, "_THREAD_ENV", ("OMP_NUM_THREADS", "MKL_NUM_THREADS"))
    monkeypatch.setenv("OMP_NUM_THREADS", "6")
    monkeypatch.delenv("MKL_NUM_THREADS", raising=False)
    for preset in ("fast", "balanced", "quality"):
        engine_perf.apply_global(preset)
    assert threads[-1] == 12
    assert engine_perf.os.environ["OMP_NUM_THREADS"] == "6"
    assert "MKL_NUM_THREADS" not in engine_perf.os.environ


@pytest.mark.parametrize("reason,expected", [
    ("CUDA out of memory", "GPU_MEMORY"),
    ("CUDNN_STATUS_EXECUTION_FAILED", "GPU_RUNTIME"),
    ("Invalid argument in CUDA input", None),
    ("Cancelled", None),
])
def test_inference_retries_only_failed_device_with_same_weights(sessions, tmp_path, monkeypatch, reason, expected):
    import audio_io
    import engine_basic
    import transcribe_runtime
    monkeypatch.setattr(audio_io, "decode_to_wav", lambda *_: "decoded.wav")
    monkeypatch.setattr(audio_io, "remove_temp", lambda *_: None)
    monkeypatch.setattr(transcribe_runtime, "release_memory", lambda *_: engine_perf._basic_model_cache.clear())
    monkeypatch.setitem(sys.modules, "audio_chain", SimpleNamespace(
        process_wav_inplace=lambda *a, **kw: None, make_strong_runner=lambda *a: None))
    monkeypatch.setitem(sys.modules, "midi_post", SimpleNamespace(apply_post=lambda *a, **kw: None))
    calls = []

    def predict(path, model, **params):
        calls.append((path, model._fu_path, params))
        if model.model.get_providers()[0] != "CPUExecutionProvider":
            raise RuntimeError(reason)
        midi = SimpleNamespace(instruments=[], write=lambda p: Path(p).write_bytes(b"MThd"))
        return None, midi, [1]

    monkeypatch.setattr(sessions.inference, "predict", predict)
    target = tmp_path / "result.mid"
    if expected:
        assert engine_basic.transcribe_basic("input", str(target)) == 1
        assert len(calls) == 2 and calls[0] == calls[1]
        assert engine_perf.execution_result()["execution"] == {
            "engine": "Basic Pitch", "device": "cpu", "requested": "cuda",
            "fallback": expected, "cached": False,
        }
    else:
        with pytest.raises(RuntimeError, match=reason):
            engine_basic.transcribe_basic("input", str(target))
        assert len(calls) == 1
        assert not target.exists()
    assert not engine_perf._basic_model_cache


def test_unusable_directml_is_not_reported_as_acceleration(monkeypatch):
    monkeypatch.delenv("FUFUMIDI_DISABLE_GPU", raising=False)
    monkeypatch.setattr(engine_gpu, "_gpu_vendor", lambda: "intel")
    monkeypatch.setattr(engine_gpu, "_nvidia_smi_info", lambda: {})
    monkeypatch.setattr(engine_gpu, "directml_usable", lambda: False)
    monkeypatch.setattr(engine_gpu, "_verify_onnx_provider", lambda ep: (False, "CPU"))
    monkeypatch.setitem(sys.modules, "torch", SimpleNamespace(cuda=SimpleNamespace(is_available=lambda: False)))
    monkeypatch.setitem(sys.modules, "torch_directml", SimpleNamespace(device=lambda _: "privateuseone:0"))
    monkeypatch.setitem(sys.modules, "onnxruntime", SimpleNamespace(
        get_available_providers=lambda: ["DmlExecutionProvider", "CPUExecutionProvider"]))
    gpu = engine_gpu._probe()
    assert not gpu["available"]
    assert gpu["device"] == "cpu"
    assert not gpu["onnx_gpu"]
    assert gpu["onnx_requested"] == "DmlExecutionProvider"
    assert gpu["onnx_provider"] == "CPUExecutionProvider"
