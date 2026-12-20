"""PCM parity, bounded reads and audio-only export using synthetic sources."""
import sys
import wave
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from singing.pcm import write_mono16
from singing.openutau.wave import Wave
from diffsinger.pipeline import write_wav


@pytest.mark.parametrize('dtype', [list, np.float32, np.float64])
def test_pcm16_scalar_parity_and_no_input_mutation(tmp_path, dtype):
    signal = np.random.default_rng(110).uniform(-1.2, 1.2, 131079)
    source = signal.tolist() if dtype is list else signal.astype(dtype)
    before = source.copy()
    expected = np.array([int(max(-1., min(1., x)) * 32767) for x in source], dtype='<i2').tobytes()
    dest = tmp_path / 'output.wav'
    for writer, rate in [(Wave.write_mono16_wav, 44100), (lambda p, x: write_wav(p, x, 32000), 32000)]:
        writer(str(dest), source)
        with wave.open(str(dest), 'rb') as reader:
            assert reader.getframerate() == rate
            assert reader.getnframes() == len(source)
            assert reader.readframes(len(source)) == expected
    np.testing.assert_array_equal(source, before)


def test_sliced_pcm_output_does_not_iterate_whole_input(tmp_path):
    class Signal:
        def __len__(self):
            return 196629

        def __getitem__(self, key):
            assert isinstance(key, slice) and key.stop - key.start <= 65536
            return np.zeros(min(len(self), key.stop) - key.start)

    out = tmp_path / 'test.wav'
    assert write_mono16(out, Signal(), 44100) == 196629
    assert sf.info(out).frames == 196629
    with pytest.raises(ValueError):
        write_mono16(out, [0., float('nan')], 44100)


def test_stem_decoding_keeps_rate_channels_and_protects_destination(tmp_path):
    import audio_probe
    pytest.importorskip('imageio_ffmpeg')
    src, dst = tmp_path / '伴奏.flac', tmp_path / '音频.wav'
    x = np.sin(np.arange(96011) * .03) * .21
    sf.write(src, np.column_stack((x, -x)), 48000, subtype='PCM_24')
    audio_probe.stem_wav(str(src), str(dst))
    got, sr = sf.read(dst)
    assert sr == 48000
    np.testing.assert_allclose(got, sf.read(src)[0], rtol=0, atol=1e-7)
    old = dst.read_bytes()
    with pytest.raises(FileExistsError):
        audio_probe.stem_wav(str(src), str(dst))
    assert dst.read_bytes() == old
