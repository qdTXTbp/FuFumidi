"""Verify cover separation device routing and provenance with synthetic stems."""
import json
import os
import sys
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import engine_cover as cover
import engine_gpu


@pytest.fixture
def pipeline(monkeypatch, tmp_path):
    for name in ('FUFUMIDI_DISABLE_GPU', 'FUFUMIDI_GPU_KINDS', 'CUDA_VISIBLE_DEVICES'):
        monkeypatch.delenv(name, raising=False)
    audio = tmp_path / 'source.wav'
    model = tmp_path / 'model.pth'
    model.write_bytes(b'unit')
    samples = np.linspace(-.2, .2, 1600, dtype='float32')
    sf.write(audio, samples, 16000, subtype='FLOAT')
    state = SimpleNamespace(audio=str(audio), sep_model=str(model), sep_config='', sep_arch='vr',
                            tta=False, device='auto', resume=True, hardware={}, calls=[], replies=[], logs=[])

    def popen(args, env, **kw):
        state.calls.append((env.get('FUFUMIDI_DISABLE_GPU'), env.get('CUDA_VISIBLE_DEVICES')))
        code, result = state.replies.pop(0)
        stem = Path(args[2]).stem
        folder = Path(args[args.index('--output') + 1])
        if code == 0 and result.get('ok'):
            for part in ('Vocals', 'Instrumental'):
                sf.write(folder / (stem + '_' + part + '.wav'), samples, 16000, subtype='FLOAT')
        lines = ['###PROG {"percent": 71}\n', '###RESULT ' + json.dumps(result) + '\n']
        return SimpleNamespace(returncode=code, stdout=lines, wait=lambda: code)

    monkeypatch.setattr(cover, 'subprocess', SimpleNamespace(Popen=popen, PIPE=-1, STDOUT=-2))
    monkeypatch.setattr(cover, 'emit_prog', lambda *_: None)
    monkeypatch.setattr(engine_gpu, 'detect', lambda: state.hardware)
    cuda = SimpleNamespace(is_available=lambda: True, mem_get_info=lambda: (6 * 1024**3, 8 * 1024**3))
    monkeypatch.setitem(sys.modules, 'torch', SimpleNamespace(cuda=cuda))
    state.cuda = cuda
    state.run = lambda: cover.do_separate(state.audio, tmp_path, model=state.sep_model, device=state.device,
                                           log=state.logs.append)[2]
    return state


def result(device, fallback=None):
    return 0, {'ok': True, 'execution': {'engine': 'MSST', 'device': device, 'fallback': fallback}}


@pytest.mark.parametrize('request_device', ['auto', 'cuda'])
@pytest.mark.parametrize('backend,torch_device', [('xpu', 'xpu'), ('rocm', 'cuda'), ('cuda', 'cuda')])
def test_gpu_choice_respects_active_package(pipeline, monkeypatch, request_device, backend, torch_device):
    monkeypatch.setenv('FUFUMIDI_GPU_KINDS', backend)
    pipeline.hardware = dict(device=torch_device, backend=backend)
    pipeline.device = request_device
    pipeline.replies = [result(torch_device)]
    assert pipeline.run() == backend
    assert pipeline.calls == [(None, None)]
    assert backend in pipeline.logs[0]


@pytest.mark.parametrize('reason', ['cpu', 'disabled', 'dml_only', 'arch', 'vram'])
def test_cpu_override_and_rejected_gpu_are_authoritative(pipeline, monkeypatch, reason):
    pipeline.hardware = dict(device='cuda', backend='cuda')
    if reason == 'cpu':
        pipeline.device = 'cpu'
        monkeypatch.setattr(engine_gpu, 'detect', lambda: pytest.fail('CPU choice must bypass GPU probes'))
    elif reason == 'disabled':
        pipeline.device = 'cuda'
        monkeypatch.setenv('FUFUMIDI_DISABLE_GPU', '1')
        monkeypatch.setattr(engine_gpu, 'detect', lambda: pytest.fail('GPU disabled'))
    elif reason == 'dml_only':
        pipeline.hardware = dict(device='cpu', backend='directml', onnx_gpu=True)
    elif reason == 'arch':
        pipeline.hardware = dict(device='cpu', backend='cuda', arch_supported=False)
    else:
        pipeline.cuda.mem_get_info = lambda: (1024**3, 8 * 1024**3)
    pipeline.replies = [result('cpu')]
    assert pipeline.run() == 'cpu'
    assert pipeline.calls == [('1', '')]


def test_xpu_model_falls_back_internally_without_spawning_again(pipeline):
    pipeline.hardware = dict(device='xpu', backend='xpu')
    pipeline.replies = [result('cpu', 'GPU_RUNTIME')]
    assert pipeline.run() == 'cpu'
    assert pipeline.calls == [(None, None)]


def test_hip_without_memory_query_uses_device_then_retries_on_cpu(pipeline):
    pipeline.hardware = dict(device='cuda', backend='rocm')
    del pipeline.cuda.mem_get_info
    pipeline.replies = [(1, {'ok': False, 'error': 'kernel failure'}), result('cpu')]
    assert pipeline.run() == 'cpu'
    assert pipeline.calls == [(None, None), ('1', '')]


def test_explicit_failure_result_cannot_be_treated_as_success(pipeline):
    pipeline.device = 'cpu'
    pipeline.replies = [(0, {'ok': False, 'error': 'broken model'})]
    with pytest.raises(RuntimeError, match='broken model'):
        pipeline.run()
    assert len(pipeline.calls) == 1


def test_missing_device_evidence_never_uses_request(pipeline):
    pipeline.hardware = dict(device='xpu', backend='xpu')
    pipeline.replies = [(0, {'ok': True})]
    assert pipeline.run() == ''


def test_float_stem_cache_reuse_does_not_claim_gpu_execution(pipeline, tmp_path, monkeypatch):
    pipeline.hardware = dict(device='xpu', backend='xpu')
    pipeline.replies = [result('xpu'), result('cpu', 'GPU_RUNTIME')]
    vocals, backing = (tmp_path / 'sep' / name for name in ('voice.wav', 'backing.wav'))

    def render():
        return cover._separate_cached(pipeline, str(tmp_path), str(vocals), str(backing), pipeline.logs.append)

    assert render()[1] == 'xpu'
    assert sf.info(vocals).subtype == 'FLOAT'
    text, device = render()
    assert '复用' in text and device == ''
    assert len(pipeline.calls) == 1
    old = os.stat(vocals)
    data = vocals.read_bytes()
    vocals.write_bytes(data[:-1] + bytes([data[-1] ^ 1]))
    os.utime(vocals, ns=(old.st_atime_ns, old.st_mtime_ns))
    assert render()[1] == 'cpu'
    assert len(pipeline.calls) == 2
    monkeypatch.setenv('FUFUMIDI_GPU_KINDS', 'xpu')
    pipeline.replies = [result('xpu')]
    assert render()[1] == 'xpu'
    assert len(pipeline.calls) == 3
