"""Windows enhancement-package routing with synthetic devices and no external models."""
import sys
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import engine_gpu as gpu
import engine_perf as perf


@pytest.fixture(autouse=True)
def isolate(monkeypatch):
    monkeypatch.delenv("FUFUMIDI_DISABLE_GPU", raising=False)
    monkeypatch.delenv("FUFUMIDI_GPU_KINDS", raising=False)
    monkeypatch.setattr(gpu, "_cache", None)
    monkeypatch.setattr(gpu, "_nvidia_smi_info", lambda: {})
    monkeypatch.setattr(gpu, "_gpu_vendor", lambda: None)
    monkeypatch.setitem(sys.modules, "torch_directml", None)
    monkeypatch.setitem(sys.modules, "onnxruntime", None)
    monkeypatch.setitem(sys.modules, "torch", None)
    monkeypatch.setitem(sys.modules, "transcribe_runtime", SimpleNamespace(release_memory=lambda *_: None))
    perf.reset_execution()
    yield
    perf.reset_execution()


@pytest.mark.parametrize("kind,device,vendor", [("xpu", "xpu", "intel"), ("rocm", "cuda", "amd")])
@pytest.mark.parametrize("passed", [True, False])
def test_torch_requires_successful_computation(monkeypatch, kind, device, vendor, passed):
    probes = []

    def probe(name):
        probes.append(name)
        return passed, "verified" if passed else "missing device kernel"

    def backend(name):
        return SimpleNamespace(is_available=lambda: name == kind, get_device_name=lambda _: name)

    torch = SimpleNamespace(xpu=backend("xpu"), cuda=backend("rocm"),
                            version=SimpleNamespace(hip="7.2" if kind == "rocm" else None))
    monkeypatch.setitem(sys.modules, "torch", torch)
    monkeypatch.setattr(gpu, "_probe_torch", probe)
    monkeypatch.setenv("FUFUMIDI_GPU_KINDS", kind)
    info = gpu.detect()
    consumers = {item["k"]: item for item in gpu.consumer_devices()}
    assert probes == [device + ":0"]
    assert info["available"] is passed
    assert gpu.torch_device() == (device if passed else "cpu")
    for app in ("msst", "muscriptor", "transkun", "cover"):
        assert consumers[app]["gpu"] is passed
        assert consumers[app]["device"] == (kind if passed else "cpu")
    if passed:
        assert info["vendor"] == vendor
        assert info["backend"] == info["recommended_backend"] == kind
    else:
        assert not info[kind]
        assert "missing device kernel" in info["note"]


def test_onnx_only_dml_never_claims_torch_acceleration(monkeypatch):
    provider = "DmlExecutionProvider"
    monkeypatch.setitem(sys.modules, "onnxruntime", SimpleNamespace(get_available_providers=lambda: [provider]))
    monkeypatch.setattr(gpu, "_verify_onnx_provider", lambda ep: (ep == provider, "probe"))
    assert gpu.torch_device() == "cpu"
    assert gpu.onnx_provider() == provider
    assert {c["k"] for c in gpu.consumer_devices() if c["gpu"]} == {"onnx", "diffsinger"}


@pytest.mark.parametrize("fail_at,expected", [(None, None), ("load", "GPU_INIT"), ("infer", "GPU_RUNTIME")])
def test_msst_selects_xpu_and_retries_once_on_unsupported_operation(monkeypatch, tmp_path, fail_at, expected):
    import engine_msst as msst
    monkeypatch.setattr(gpu, "torch_device", lambda: "xpu")
    devices, saves = [], []

    class Separator:
        def __init__(self, device, **kwargs):
            devices.append(device)
            if device == "xpu" and fail_at == "load":
                raise ValueError("unsupported device")
            self.device = device
            self.config = SimpleNamespace(training=SimpleNamespace(instruments=["vocals"]))

        def separate(self, mix, **kwargs):
            if self.device == "xpu" and fail_at == "infer":
                raise NotImplementedError("xpu fft")
            return {"vocals": mix}

    audio = SimpleNamespace(load_audio=lambda *a, **kw: (np.zeros((2, 640)), 44100),
                            save_audio=lambda file, *a: saves.append(file))
    monkeypatch.setitem(sys.modules, "pymss", SimpleNamespace())
    monkeypatch.setitem(sys.modules, "pymss.separator", SimpleNamespace(MSSeparator=Separator))
    monkeypatch.setitem(sys.modules, "pymss.audio_io", audio)
    monkeypatch.setattr(msst, "_install_progress", lambda *_: None)
    model = tmp_path / "model.pth"
    model.touch()
    cfg = {"model_path": str(model), "arch": "vr"}
    output = msst.separate(str(tmp_path / "sample.wav"), str(tmp_path), cfg)
    assert len(output) == 1 and output == saves
    assert devices == (["xpu", "cpu"] if expected else ["xpu"])
    assert perf.execution_result()["execution"] == {"engine": "MSST", "device": devices[-1], "fallback": expected}


@pytest.mark.parametrize("kind,device", [("xpu", "xpu"), ("rocm", "cuda"), ("cpu", "cpu")])
def test_transkun_passes_torch_device_and_reports_backend(monkeypatch, tmp_path, kind, device):
    import engine_transkun as transkun
    monkeypatch.setenv("FUFUMIDI_GPU_KINDS", kind)
    monkeypatch.setattr(gpu, "torch_device", lambda: device)
    monkeypatch.setattr(transkun.shutil, "which", lambda _: None)
    monkeypatch.setitem(sys.modules, "audio_io", SimpleNamespace(decode_to_wav=lambda path, _: path,
                                                                remove_temp=lambda _: None))
    args = []
    monkeypatch.setattr(transkun, "_run", lambda cmd, _: args.extend(cmd))
    monkeypatch.setattr(transkun, "_count_notes", lambda _: 1)
    transkun.transcribe_transkun("sample.wav", str(tmp_path / "out.mid"))
    assert args[args.index("--device") + 1] == device
    assert perf.execution_result()["execution"]["device"] == kind


@pytest.mark.parametrize("kind,device,fail", [
    ("xpu", "xpu", None), ("rocm", "cuda", None),
    ("xpu", "xpu", "infer"), ("xpu", "xpu", "load"),
])
def test_muscriptor_automatic_device_and_retry(monkeypatch, tmp_path, kind, device, fail):
    import engine_muscriptor as transcribe
    monkeypatch.setenv("FUFUMIDI_GPU_KINDS", kind)
    monkeypatch.setenv("FUFUMIDI_MS_LEADIN", "0")
    monkeypatch.setattr(gpu, "torch_device", lambda: device)
    calls = []

    def load(size, selected, log):
        calls.append(selected)
        if fail == "load" and selected == "xpu":
            raise NotImplementedError()

        def infer(*args, **kw):
            if fail and selected == "xpu":
                raise NotImplementedError()
            return iter(())

        return SimpleNamespace(_device=SimpleNamespace(type=selected), transcribe=infer,
                               events_to_midi_bytes=lambda *a, **kw: b"synthetic")

    monkeypatch.setitem(sys.modules, "muscriptor", SimpleNamespace(TranscriptionModel=object))
    monkeypatch.setitem(sys.modules, "audio_io", SimpleNamespace(prepare_for_muscriptor=lambda path: (path, False)))
    monkeypatch.setattr(transcribe, "_pause_gate_mod", SimpleNamespace(install=lambda _: None, gate_stream=lambda x: x))
    monkeypatch.setattr(transcribe, "_load_model", load)
    monkeypatch.setattr(transcribe, "_detect_grid", lambda *_: None)
    monkeypatch.setattr(transcribe, "_transcribe_kwargs", lambda *_: {})
    monkeypatch.setattr(transcribe, "_midi_note_count_bytes", lambda _: 1)
    monkeypatch.setattr(transcribe, "_count_notes", lambda _: 1)
    monkeypatch.setattr(transcribe, "_duration_stats", lambda _: None)
    wav = tmp_path / "sample.wav"
    wav.touch()
    transcribe.transcribe_muscriptor(str(wav), str(tmp_path / "sample.mid"))
    assert calls == ([device, "cpu"] if fail else [device])
    execution = perf.execution_result()["execution"]
    assert execution["device"] == ("cpu" if fail else kind)
    assert execution["fallback"] == {"infer": "GPU_RUNTIME", "load": "GPU_INIT"}.get(fail)


def test_dml_probe_and_models_share_dxgi_number_and_serial_options(monkeypatch, tmp_path):
    from diffsinger.session import _make_session_uncached

    dml, cpu = "DmlExecutionProvider", "CPUExecutionProvider"
    calls = []

    def device(index):
        meta = {"DxgiAdapterNumber": str(index), "Description": "Adapter %s" % index, "DxgiVideoMemory": "512 MB"}
        return SimpleNamespace(ep_name=dml, device=SimpleNamespace(metadata=meta))

    def session(path, sess_options, providers):
        calls.append((providers, sess_options.execution_mode, sess_options.enable_mem_pattern))
        return SimpleNamespace(get_providers=lambda: [dml, cpu],
                               run=lambda _, inputs: [2 * inputs["x"]])

    class Model:
        MODEL_TYPES = SimpleNamespace(ONNX="ONNX")

    ort = SimpleNamespace(SessionOptions=SimpleNamespace, ExecutionMode=SimpleNamespace(ORT_SEQUENTIAL=42),
                          InferenceSession=session, get_available_providers=lambda: [dml, cpu],
                          get_ep_devices=lambda: [device(3), device(0), device(3)])
    monkeypatch.setitem(sys.modules, "onnxruntime", ort)
    monkeypatch.setitem(sys.modules, "basic_pitch", SimpleNamespace(inference=SimpleNamespace(Model=Model)))
    monkeypatch.setattr(perf, "_basic_model_cache", {})
    monkeypatch.setenv("FUFUMIDI_DML_DEVICE", "3")
    model = tmp_path / "unit.onnx"
    model.touch()
    info = gpu.detect()
    assert info["name"] == "Adapter 3" and info["adapter"] == 3
    assert sorted(d["id"] for d in gpu.dml_adapters(ort)) == [0, 3]
    perf.make_basic_model(1, model_path=str(model))
    _make_session_uncached(str(model), [dml, cpu])
    selected = (dml, {"device_id": 3})
    assert calls == [([selected], 42, False), ([selected, cpu], 42, False), ([selected, cpu], 42, False)]
    original = perf.make_basic_model(1, model_path=str(model))
    assert len(calls) == 3
    monkeypatch.setenv("FUFUMIDI_DML_DEVICE", "0")
    assert perf.make_basic_model(1, model_path=str(model)) is not original
    assert calls[-1] == ([(dml, {"device_id": 0}), cpu], 42, False)


def test_dml_compatibility_without_new_adapter_api(monkeypatch):
    providers = ["DmlExecutionProvider", "CPUExecutionProvider"]
    assert gpu.dml_adapters(SimpleNamespace()) == []
    for value in ("", "bad", "-1", "64"):
        monkeypatch.setenv("FUFUMIDI_DML_DEVICE", value)
        assert gpu.onnx_devices(providers) == providers


def test_directml_selected_adapter_overrides_primary_vendor(monkeypatch):
    monkeypatch.setenv("FUFUMIDI_GPU_KINDS", "dml")
    monkeypatch.setenv("FUFUMIDI_DML_DEVICE", "1")
    monkeypatch.setattr(gpu, "_gpu_vendor", lambda: "nvidia")
    monkeypatch.setattr(gpu, "_verify_onnx_provider", lambda ep: (True, "verified"))
    ort = SimpleNamespace(get_available_providers=lambda: ["DmlExecutionProvider"])
    monkeypatch.setitem(sys.modules, "onnxruntime", ort)
    monkeypatch.setattr(gpu, "dml_adapters", lambda _: [
        {"id": 0, "name": "NVIDIA", "memory": "8000 MB"},
        {"id": 1, "name": "AMD Radeon", "memory": "2000 MB"},
    ])
    info = gpu.detect()
    assert info["vendor"] == "amd"
    assert info["adapter"] == 1
    assert info["name"] == "AMD Radeon"
    assert info["device"] == "cpu"
    assert info["onnx_gpu"]
