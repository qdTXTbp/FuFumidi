"""Synthetic file I/O with an identity FX plug-in. No VST3 installation required."""
import json
from pathlib import Path
import sys
from types import SimpleNamespace

import numpy as np
import pytest
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import plugin_render as host  # noqa: E402


class IdentityFx:
    name = 'Identity'

    def __init__(self):
        self.calls = []

    def __call__(self, samples, rate, buffer_size):
        self.calls.append((samples.shape, rate, buffer_size))
        return samples


def render(src, dst, rate, monkeypatch, capsys, plugin):
    monkeypatch.setattr(host, 'make_plugin', lambda _: plugin)
    code = host.main(['fx', '--plugin', 'identity', '--in', str(src), '--out', str(dst),
                      '--sample-rate', str(rate)])
    payload = json.loads(capsys.readouterr().out)
    assert code == (0 if payload['ok'] else 1)
    return payload


@pytest.mark.parametrize('src_rate, rate, channels', [
    (44100, 48000, 2), (48000, 44100, 1), (48000, 96000, 2),
    (96000, 192000, 1), (192000, 44100, 2), (32000, 0, 1), (48000, 48000, 2),
])
def test_fx_actual_clock_pitch_and_channel_order(tmp_path, monkeypatch, capsys, src_rate, rate, channels):
    start = tmp_path / 'in.wav'
    dest = tmp_path / 'out.wav'
    tones = (440, 880)[:channels]
    t = np.arange(src_rate) / src_rate
    source = np.stack([0.25 * np.sin(2 * np.pi * hz * t) for hz in tones], axis=1)
    sf.write(start, source, src_rate, subtype='PCM_24')
    original = start.read_bytes()
    plugin = IdentityFx()
    report = render(start, dest, rate, monkeypatch, capsys, plugin)
    assert report['ok'], report
    output, actual = sf.read(dest, always_2d=True)
    assert actual == (rate or src_rate) == report['sampleRate']
    assert output.shape == (actual, channels)
    assert sf.info(dest).subtype == 'PCM_24'
    assert plugin.calls == [((channels, actual), float(actual), 8192)]
    peaks = np.abs(np.fft.rfft(output, axis=0)).argmax(axis=0)
    assert tuple(peaks) == tones
    assert report['seconds'] == 1.0
    assert report['rms'] == pytest.approx(.25 / np.sqrt(2), abs=1e-5)
    assert start.read_bytes() == original


def test_fx_external_host_uses_native_sinc_reader_when_soxr_is_missing(tmp_path, monkeypatch, capsys):
    src, dst = tmp_path / 'in.wav', tmp_path / 'out.wav'
    sf.write(src, np.zeros((44100, 2)), 44100)
    reads = []

    class Reader:
        def __init__(self, path):
            assert path == str(src)

        def resampled_to(self, rate):
            self.rate = rate
            return self

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def read(self, frames):
            reads.append((self.rate, frames))
            return np.zeros((2, frames - 1), dtype=np.float32)

    monkeypatch.setitem(sys.modules, 'soxr', None)
    monkeypatch.setitem(sys.modules, 'pedalboard.io', SimpleNamespace(AudioFile=Reader))
    assert render(src, dst, 48000, monkeypatch, capsys, IdentityFx())['ok']
    assert reads == [(48000, 48000)]
    assert sf.info(dst).frames == 48000


def test_fx_downsampling_rejects_out_of_band_energy(tmp_path, monkeypatch, capsys):
    src, dst = tmp_path / 'in.wav', tmp_path / 'out.wav'
    wave = 0.5 * np.sin(2 * np.pi * 30000 * np.arange(96001) / 96000)
    sf.write(src, wave, 96000, subtype='FLOAT')
    assert render(src, dst, 44100, monkeypatch, capsys, IdentityFx())['ok']
    out, rate = sf.read(dst)
    assert len(out) == round(len(wave) * rate / 96000)
    assert np.max(np.abs(out[300:-300])) < 1e-4


@pytest.mark.parametrize('case', ['negative', 'excessive', 'empty', 'same', 'nan', 'bad_output', 'write_failed'])
def test_fx_failures_do_not_replace_files(tmp_path, monkeypatch, capsys, case):
    src, dst = tmp_path / 'in.wav', tmp_path / 'out.wav'
    data = np.zeros(0 if case == 'empty' else 128, dtype=np.float32)
    if case == 'nan':
        data[0] = np.nan
    sf.write(src, data, 44100, subtype='FLOAT')
    dst.write_bytes(b'previous render')
    before = {p: p.read_bytes() for p in tmp_path.iterdir()}
    plugin = IdentityFx()
    if case == 'bad_output':
        plugin = lambda *args, **kwargs: np.zeros(5)
    if case == 'write_failed':
        def partial(path, *args, **kwargs):
            Path(path).write_bytes(b'incomplete')
            raise OSError('no storage')
        monkeypatch.setattr(sf, 'write', partial)
    rate = {'negative': -1, 'excessive': 999999}.get(case, 44100)
    report = render(src, src if case == 'same' else dst, rate, monkeypatch, capsys, plugin)
    assert not report['ok']
    if case not in ('bad_output', 'write_failed'):
        assert not plugin.calls
    assert {p: p.read_bytes() for p in tmp_path.iterdir()} == before
