"""Long-form cover mixing, synthetic signals only."""
import sys
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
import soundfile as sf
from scipy.signal import resample_poly

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import cover_mix as mix


def tone(path, rate, length, stereo=False):
    t = np.arange(length) / rate
    x = .23 * np.sin(2*np.pi*241*t) + .041 * np.cos(2*np.pi*3501*t)
    x[::65536] += .45
    x[(t > 1.4) & (t < 1.5)] = 0
    sf.write(path, np.column_stack((x, -x)) if stereo else x, rate, subtype='FLOAT')
    return path


@pytest.mark.parametrize('rate', [32000, 44100, 48000, 96000])
def test_stereo_resampling_same_as_whole_polyphase(tmp_path, rate):
    path = tone(tmp_path / 'back.wav', rate, rate * 4 + 7, True)
    original = sf.read(path)[0]
    expected = resample_poly(original, mix.SR, rate, axis=0)
    with sf.SoundFile(path) as stream:
        actual = np.concatenate(list(mix._stereo_blocks(stream, len(expected) + 81000)))
    np.testing.assert_allclose(actual[:len(expected)], expected, atol=1e-12, rtol=0)
    assert not np.any(actual[len(expected):])


@pytest.mark.parametrize('length', [13, 65536, 65537, 188193])
def test_spectral_overlap_and_final_padding(tmp_path, length):
    import soxr
    path = tone(tmp_path / 'voice.wav', 48000, length)
    x = soxr.resample(sf.read(path)[0], 48000, mix.SR, quality='HQ')
    n = (length * mix.SR + 47999) // 48000
    padded = np.pad(x, (1024, 1024 + n - len(x)))
    frames = np.lib.stride_tricks.sliding_window_view(padded, 2048)[::512]
    energy = np.sum(abs(np.fft.rfft(frames * np.hanning(2049)[:-1])) ** 2, axis=0)
    f = np.fft.rfftfreq(2048, 1/mix.SR)

    def band(a, b):
        return energy[(a <= f) & (f <= b)].sum()

    expected = np.array([band(200, 1000), band(1000, 2500), band(2500, 6000)]) / (band(100, 10000) + 1e-12)
    np.testing.assert_allclose(mix.band_shares(path), expected, atol=1e-10, rtol=0)


@pytest.mark.parametrize('wet', [0, .25])
def test_mix_global_levels_and_boundaries(tmp_path, monkeypatch, wet):
    primary = tone(tmp_path / 'first.wav', 32000, 32000*3)
    second = tone(tmp_path / 'second.wav', 44100, 65536*3 + 1)
    backing = tone(tmp_path / 'music.wav', 48000, 48000*4 + 1, True)
    ref = tone(tmp_path / 'ref.wav', 44100, 44100*5)
    outputs = []
    for block in (300000, 65536, 18533):
        monkeypatch.setattr(mix, '_BLOCK', block)
        progress = []
        path = tmp_path / ('render-%d.wav' % block)
        stats = mix.mix_song([primary, second], backing, ref, path, [(.15, 1.31), (2.99, 4.41)],
                             vocal_pan=-.5, doubling=True, reverb_wet=wet, reverb_sec=1.9,
                             compression=.62, ceiling_db=-4, progress=progress.append)
        assert progress == sorted(set(progress)) and progress[-1] == 1
        dry, rate = sf.read(stats.pop('dry'))
        stereo, _ = sf.read(path)
        assert rate == mix.SR and len(dry) == 65536*3 + 1
        assert abs(stereo).max() <= 10 ** (-4 / 20) + 2e-7
        assert np.std(dry[76000:82000]) > .04  # ungated dry stem
        outputs.append((stats, dry, stereo))
    for stats, dry, stereo in outputs[1:]:
        assert stats == outputs[0][0]
        np.testing.assert_array_equal(dry, outputs[0][1])
        np.testing.assert_allclose(stereo, outputs[0][2], atol=3e-7, rtol=0)


def test_read_sizes_and_interrupted_scratch_cleanup(tmp_path, monkeypatch):
    path = tone(tmp_path / 'input.wav', mix.SR, mix.SR*6)
    original = sf.SoundFile.read
    sizes = []

    def read(stream, frames=-1, **kwargs):
        assert 0 < frames <= mix._BLOCK
        sizes.append(frames)
        return original(stream, frames, **kwargs)

    def stop(ratio):
        if ratio > .5:
            raise RuntimeError('cancel')

    monkeypatch.setattr(sf.SoundFile, 'read', read)
    mix.band_shares(path)
    with pytest.raises(RuntimeError, match='cancel'):
        mix.mix_song([path], path, path, tmp_path / 'out.wav', [], progress=stop)
    assert len(sizes) >= 12
    assert list(tmp_path.iterdir()) == [path]


def test_disk_space_failure_preserves_output(tmp_path, monkeypatch):
    path = tone(tmp_path / 'input.wav', mix.SR, mix.SR)
    out = tmp_path / 'out.wav'
    out.write_bytes(b'keep')
    monkeypatch.setattr(mix.shutil, 'disk_usage', lambda folder: SimpleNamespace(free=1))
    with pytest.raises(OSError, match='MiB'):
        mix.mix_song([path], path, path, out, [])
    assert out.read_bytes() == b'keep'


@pytest.mark.parametrize('rate', [32000, 40000, 48000])
@pytest.mark.parametrize('extra', ['none', 'take', 'backing'])
def test_native_rvc_round_trip_uses_original_clock_without_losing_longer_tails(tmp_path, rate, extra):
    n = 133275  # non-integral at native RVC sample rates
    frames = (n * rate + mix.SR - 1) // mix.SR + (67 if extra == 'take' else 0)
    src = tone(tmp_path / 'source.wav', mix.SR, n)
    lead = tone(tmp_path / 'lead.wav', rate, frames)
    inst = tone(tmp_path / 'back.wav', mix.SR, n + (70 if extra == 'backing' else 0), True)
    out = tmp_path / 'out.wav'
    expected = {'none': n, 'take': (frames * mix.SR + rate - 1) // rate, 'backing': n + 70}[extra]
    stats = mix.mix_song([lead], inst, src, out, [(0, frames / rate)], ceiling_db=-3, backing_db=10)
    assert sf.info(out).frames == sf.info(stats['dry']).frames == expected
    assert np.abs(sf.read(out)[0]).max() <= 10 ** (-3 / 20) + 2e-7


def test_short_audio_and_invalid_samples(tmp_path):
    path = tone(tmp_path / 'input.wav', mix.SR, 3)
    out = tmp_path / 'out.wav'
    mix.mix_song([path], path, path, out, [])
    assert sf.info(out).frames == 3
    sf.write(path, np.array([0, np.nan, 0]), mix.SR, subtype='FLOAT')
    with pytest.raises(ValueError, match='无效采样'):
        mix.mix_song([path], path, path, out, [])
    assert sf.info(out).frames == 3
