"""Cover runtime selection, atomic retry and error provenance, without GPU dependencies."""
import sys
from pathlib import Path
from types import SimpleNamespace as Record

import numpy as np
import pytest
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import engine_gpu
from rvc import adapter


@pytest.fixture
def runtime(monkeypatch):
    monkeypatch.delenv('FUFUMIDI_DISABLE_GPU', raising=False)
    monkeypatch.setenv('FUFUMIDI_GPU_KINDS', 'xpu')
    backend = Record(is_available=lambda: True, device_count=lambda: 1,
                     get_device_properties=lambda _: Record(total_memory=8*1024**3))
    torch = Record(xpu=backend, cuda=backend, float32='float', float16='half',
                   version=Record(hip=None), device=lambda dev: Device(dev))
    monkeypatch.setitem(sys.modules, 'torch', torch)
    monkeypatch.setattr(engine_gpu, '_probe_torch', lambda dev: (dev == 'xpu:0', ''))
    return torch


class Device(str):
    @property
    def type(self):
        return self.split(':')[0]


@pytest.mark.parametrize('requested', ['auto', 'cuda', 'xpu'])
def test_intel_runs_fp32_even_for_legacy_gpu_choice(runtime, requested):
    assert adapter.resolve_device(requested) == ('xpu:0', False, 8, requested, None)


@pytest.mark.parametrize('kind,request_name,reason', [
    ('dml', 'auto', None), ('dml', 'cuda', 'UNSUPPORTED'), ('xpu', 'cpu', None),
    ('xpu', 'auto', 'GPU_INIT'), ('xpu', 'cuda', 'GPU_INIT'),
])
def test_no_false_gpu_from_failed_probe_and_onnx(runtime, monkeypatch, kind, request_name, reason):
    monkeypatch.setenv('FUFUMIDI_GPU_KINDS', kind)
    monkeypatch.setattr(engine_gpu, '_probe_torch', lambda _: (False, 'compute failed'))
    assert adapter.resolve_device(request_name) == ('cpu', False, 0, request_name, reason)


def test_disabled_runtime_does_not_probe(runtime, monkeypatch):
    monkeypatch.setenv('FUFUMIDI_DISABLE_GPU', '1')
    monkeypatch.setattr(engine_gpu, '_probe_torch', lambda _: pytest.fail('GPU probed'))
    assert adapter.resolve_device('cuda') == ('cpu', False, 0, 'cuda', 'GPU_INIT')
    assert adapter.resolve_device('auto') == ('cpu', False, 0, 'auto', None)


def fake_voice(session, monkeypatch, failures):
    calls = []

    def prepare(model, device, *args):
        calls.append(str(device))
        session.voice = (None, 16000, 'v1', 1)
        session.pipeline = Record(t_max=8*16000, pipeline=predict)
        return False

    def predict(hubert, net, sid, audio, *args):
        if failures:
            exc = failures.pop(0)
            if exc:
                raise exc
        return np.full(len(audio), .125 if calls[-1] == 'cpu' else .375, dtype=np.float32)

    monkeypatch.setattr(session, 'prepare', prepare)
    return calls


def test_hip_tensor_device_is_reported_as_rocm(runtime, monkeypatch, tmp_path):
    monkeypatch.setenv('FUFUMIDI_GPU_KINDS', 'rocm')
    runtime.version.hip = '7.2'
    src = tmp_path / 'source.wav'
    sf.write(src, np.ones(16000), 16000)
    session = adapter.ConversionSession()
    calls = fake_voice(session, monkeypatch, [])
    report = adapter.convert(src, tmp_path/'out.wav', 'model', session=session, f0_method='pm')
    assert calls == ['cuda:0']
    assert report['device'] == 'rocm:0' and not report['fp16'] and report['fallback'] is None


@pytest.mark.parametrize('error,reason', [
    (RuntimeError('XPU out of memory'), 'GPU_MEMORY'),
    (NotImplementedError('Unsupported STFT'), 'GPU_RUNTIME'),
    (RuntimeError('SYCL exception'), 'GPU_RUNTIME'),
])
def test_retry_whole_stream_once_then_reuse_cpu_for_job(runtime, monkeypatch, tmp_path, error, reason):
    src, dst = tmp_path / 'voice.wav', tmp_path / 'out.wav'
    sf.write(src, np.ones(16000*17), 16000)
    session = adapter.ConversionSession()
    calls = fake_voice(session, monkeypatch, [None, error])
    for index in range(2):
        result = adapter.convert(src, dst, 'voice', device='cuda', session=session,
                                 f0_method='pm', chunk_sec=5)
        assert result['fallback'] == reason
        assert result['device'] == 'cpu' and result['requested_device'] == 'cuda'
        assert result['parts'] > 1
        # The successful first XPU window must not survive the full CPU retry.
        assert np.all(sf.read(dst)[0] == .125)
    assert calls == ['xpu:0', 'cpu', 'cpu']


@pytest.mark.parametrize('failure', [ValueError('bad parameters'), RuntimeError('bad checkpoint'),
                                     FileNotFoundError('voice.pth')])
def test_non_gpu_errors_leave_previous_output(runtime, monkeypatch, tmp_path, failure):
    src, dst = tmp_path / 'voice.wav', tmp_path / 'out.wav'
    sf.write(src, np.ones(16000), 16000)
    dst.write_bytes(b'previous')
    session = adapter.ConversionSession()
    calls = fake_voice(session, monkeypatch, [failure])
    with pytest.raises(type(failure)):
        adapter.convert(src, dst, 'voice', session=session, f0_method='pm')
    assert calls == ['xpu:0'] and dst.read_bytes() == b'previous'


def test_cpu_failure_after_gpu_error_cannot_loop(runtime, monkeypatch, tmp_path):
    src = tmp_path / 'voice.wav'
    sf.write(src, np.ones(16000), 16000)
    session = adapter.ConversionSession()
    calls = fake_voice(session, monkeypatch, [RuntimeError('SYCL'), RuntimeError('CPU out of memory')])
    with pytest.raises(RuntimeError, match='CPU out of memory'):
        adapter.convert(src, tmp_path/'out.wav', 'voice', session=session, f0_method='pm')
    assert calls == ['xpu:0', 'cpu']
