"""离线对照整曲解码、降噪及分块边界。"""
import numpy as np
import pytest
import soundfile as sf

import audio_chain as chain
import audio_io


@pytest.mark.parametrize("src_rate,dst_rate,n,channels,ext", [
    (48000, 22050, 65536 * 3 + 21, 2, "flac"),
    (44100, 16000, 65536, 1, "wav"),
    (16000, 22050, 65536 + 1, 2, "wav"),
    (22050, 22050, 65536 * 2, 4, "wav"),
    (48000, 22050, 1, 1, "wav"),
])
def test_decode_preserves_grid_and_tail(src_rate, dst_rate, n, channels, ext, tmp_path, monkeypatch):
    import soxr
    source = tmp_path / ("变速曲." + ext)
    signal = np.random.default_rng(71).normal(0, .08, (n, channels))
    signal[-1] = .8
    sf.write(source, signal, src_rate, subtype="PCM_16")
    mono = sf.read(source, dtype="float32", always_2d=True)[0].mean(axis=1)
    frames = (n * dst_rate + src_rate - 1) // src_rate
    if src_rate != dst_rate:
        mono = soxr.resample(mono, src_rate, dst_rate, quality="HQ")
    reference = np.pad(mono, (0, frames - len(mono)))
    monkeypatch.setattr(audio_io, "ffmpeg_to_wav", lambda *a, **kw: pytest.fail("unexpected fallback"))
    read = sf.SoundFile.read
    sizes = []

    def counted(self, frames=-1, **kwargs):
        sizes.append(frames)
        return read(self, frames, **kwargs)
    with monkeypatch.context() as m:
        m.setattr(sf.SoundFile, "read", counted)
        path = audio_io.decode_to_wav(source, dst_rate)
    try:
        data, rate = sf.read(path, dtype="float32")
        assert sizes and all(0 < size <= 65536 for size in sizes)
        assert rate == dst_rate and data.shape == (frames,)
        np.testing.assert_allclose(data, reference, atol=1.1 / 32768, rtol=0)
    finally:
        audio_io.remove_temp(path)


def test_partial_decode_removed_before_retry(tmp_path, monkeypatch):
    src = tmp_path / "input.wav"
    sf.write(src, np.zeros(16), 16000)
    monkeypatch.setattr(audio_io.tempfile, "tempdir", str(tmp_path))

    def broken(audio, dest):
        dest.write(np.ones(4))
        raise RuntimeError("decoder stopped")

    def retry(*args, **kwargs):
        assert list(tmp_path.iterdir()) == [src]
        return "fallback.wav"
    monkeypatch.setattr(audio_io, "_stream_mono", broken)
    monkeypatch.setattr(audio_io, "ffmpeg_to_wav", retry)
    assert audio_io.decode_to_wav(src, 16000) == "fallback.wav"


def test_failed_audio_chain_preserves_input(tmp_path, monkeypatch):
    src = tmp_path / "input.wav"
    sf.write(src, np.zeros(4096), 16000)
    before = src.read_bytes()
    write = sf.write

    def fail(path, data, *args, **kwargs):
        write(path, data[:16], *args, **kwargs)
        raise OSError("disk full")
    monkeypatch.setattr(sf, "write", fail)
    with pytest.raises(OSError, match="disk full"):
        chain.process_wav_inplace(src, 16000)
    assert src.read_bytes() == before
    assert list(tmp_path.iterdir()) == [src]


@pytest.mark.parametrize("frames", [256 * 512, 256 * 512 + 1, 256 * 513 - 1, 256 * 1024 + 77])
def test_spectra_against_whole_track(frames):
    from scipy.signal import stft, istft
    sr = 22050
    t = np.arange(frames) / sr
    samples = np.random.default_rng(11).normal(0, .008, frames)
    samples += .35 * np.sin(2 * np.pi * t * 440) * (t % .6 < .4)
    x = samples.astype("float32")
    x[::65536] = .9
    x[-1] = -.8
    _, _, z = stft(x, fs=sr, nperseg=1024, noverlap=768)
    chunks = [part for _, _, _, part in chain._spectra(x, sr, 1024, 768)]
    assert max(c.shape[1] for c in chunks) <= 512
    np.testing.assert_array_equal(np.concatenate(chunks, axis=1), z)
    mag = np.abs(z)
    energy = (mag ** 2).sum(axis=0)
    noise = mag[:, energy <= np.percentile(energy, 10) * 2].mean(axis=1, keepdims=True)
    gain = np.maximum(1 - 1.5 * noise / (mag + 1e-12), .12)
    _, reference = istft((gain * mag) * np.exp(1j * np.angle(z)), fs=sr,
                         nperseg=1024, noverlap=768)
    filtered = chain.denoise_spectral(x, sr)
    assert filtered is not x
    np.testing.assert_array_equal(filtered, reference[:frames])
    info = chain.measure(x, sr)
    quiet = mag[:, np.argsort(energy)[:int(.2 * len(energy))]]
    assert info["noise_dbfs"] == round(20 * np.log10(float(np.sqrt((quiet ** 2).mean()))), 1)


@pytest.mark.parametrize("width,hop", [(1024, 256), (512, 128), (512, 256)])
def test_noise_estimation_only_transforms_selected_frames(width, hop, monkeypatch):
    from scipy.signal import stft, istft
    # Sparse quiet windows include both padded ends and skip complete batches.
    monkeypatch.setattr(chain, "_SPECTRUM_BATCH", 7)
    x = np.random.default_rng(710).normal(0, .1, 43 * hop + 1).astype("float32")
    overlap = width - hop
    _, _, z = stft(x, fs=22050, nperseg=width, noverlap=overlap)
    selected = np.zeros(z.shape[1], dtype=bool)
    selected[[0, 4, 6, 7, -1]] = True
    parts = [part for _, _, _, part in chain._spectra(x, 22050, width, overlap, selected=selected)]
    assert [part.shape[1] for part in parts] == [3, 1, 1]
    np.testing.assert_array_equal(np.concatenate(parts, axis=1), z[:, selected])
    _, ref = istft(z, fs=22050, nperseg=width, noverlap=overlap)
    np.testing.assert_array_equal(chain._synthesize_block(z, 22050, width, overlap), ref)
