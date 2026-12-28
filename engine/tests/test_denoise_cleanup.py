"""Temporary strong-denoise files are owned by the job, never inferred from returned paths."""
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

import audio_chain as chain
import engine_msst as msst


@pytest.fixture
def work(tmp_path, monkeypatch):
    temp = tmp_path / 'temp'
    temp.mkdir()
    monkeypatch.setattr(msst.tempfile, 'tempdir', str(temp))
    monkeypatch.setattr(msst, 'find_denoise_model', lambda: ('mock', None, 'UVR-VR'))
    # Keep the fallback independent of signal-processing packages and model weights.
    monkeypatch.setattr(chain, 'denoise_spectral', lambda data, rate: data)
    return temp


@pytest.mark.parametrize('result', ['ok', 'failed', 'empty', 'missing', 'unreadable'])
@pytest.mark.parametrize('array', [False, True])
def test_builtin_reclaims_all_private_stems(work, tmp_path, monkeypatch, result, array):
    sample = np.linspace(-.2, .2, 16000, dtype=np.float32)
    source = tmp_path / 'source.wav'
    sf.write(source, sample, 16000)
    before = source.read_bytes()
    seen = []

    def separate(path, folder, **kwargs):
        folder = Path(folder)
        assert folder.parent == work and folder.name.startswith('fufumidi-denoise-')
        assert Path(path).is_file()
        seen.append(folder)
        noise, clean = folder / 'source_Noise.wav', folder / 'source_No Noise.wav'
        sf.write(noise, sample, 16000)
        if result == 'failed':
            raise OSError('interrupted')
        if result == 'empty':
            return []
        if result == 'missing':
            return [str(clean)]
        if result == 'unreadable':
            clean.write_bytes(b'truncated')
        else:
            sf.write(clean, -sample, 16000)
        return [str(noise), str(clean)]

    monkeypatch.setattr(msst, 'separate', separate)
    out, _, report = chain._apply(sample, 16000, {'denoise_mode': 'strong'}, None,
                                  chain.make_strong_runner(), None if array else str(source))
    assert len(seen) == 1 and not seen[0].exists()
    assert not list(work.iterdir())
    assert source.read_bytes() == before
    assert (out[0] > 0) == (result == 'ok')


def test_external_runner_does_not_donate_its_result_or_parent(work, tmp_path):
    source = tmp_path / 'recording.wav'
    sample = np.linspace(-.2, .2, 16000, dtype=np.float32)
    sf.write(source, sample, 16000)
    original = source.read_bytes()
    chain.process_array_inplace(sample, 16000, {'denoise_mode': 'strong'},
                                strong_runner=lambda _: str(source))
    assert source.read_bytes() == original
    assert not list(work.iterdir())


def test_standalone_failure_never_removes_a_supplied_directory(work, tmp_path, monkeypatch):
    other = tmp_path / 'mine.wav'
    other.write_bytes(b'keep')

    def fail(path, folder, **kwargs):
        (Path(folder) / 'partial.wav').write_bytes(b'partial')
        raise OSError('failed')

    monkeypatch.setattr(msst, 'separate', fail)
    assert msst.denoise_file(str(other)) is None
    assert not list(work.iterdir())
    assert msst.denoise_file(str(other), output_dir=str(tmp_path)) is None
    assert other.read_bytes() == b'keep'
    assert (tmp_path / 'partial.wav').read_bytes() == b'partial'


def test_standalone_success_still_returns_a_readable_path(work, monkeypatch):
    def separate(path, folder, **kwargs):
        out = Path(folder) / 'voice.wav'
        out.write_bytes(b'voice')
        return [str(out)]

    monkeypatch.setattr(msst, 'separate', separate)
    result = chain.make_strong_runner()('sample.wav')
    assert isinstance(result, str) and Path(result).read_bytes() == b'voice'
