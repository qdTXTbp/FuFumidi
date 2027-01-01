"""Whole-track tempo on the librosa 0.11 beat_track grid without importing Numba.

Only the scalar tempo is used by the MIDI writer. Beat placement happens *after*
that estimate and cannot affect it. Keep the median Mel flux, 8 s normalized
tempogram and 120 BPM log-normal prior, including the original frame alignment.
"""
import os

import numpy as np
from scipy import fft

_NFFT = 2048
_HOP = 512
_BATCH = 512


def _hann(size):
    return np.hanning(size + 1)[:-1]


def _mel_weights(sr):
    """128 area-normalized Slaney triangles, linear below 1 kHz, log above."""
    step = np.log(6.4) / 27
    nyquist = sr / 2
    top = nyquist * .015 if nyquist <= 1000 else 15 + np.log(nyquist / 1000) / step
    scale = np.linspace(0, top, 130)
    edges = np.where(scale < 15, scale / .015, 1000 * np.exp((scale - 15) * step))
    offsets = fft.rfftfreq(_NFFT, 1 / sr) - edges[:, None]
    slopes = np.diff(edges)[:, None]
    triangles = np.minimum(offsets[:-2] / slopes[:-1], -offsets[2:] / slopes[1:])
    weights = np.maximum(triangles, 0).astype(np.float32)
    weights *= 2 / (edges[2:] - edges[:-2])[:, None]
    return weights


def _onsets(read, length, sr, dtype=np.float32):
    """read(start, stop) returns a mono slice. Only the 1-D flux spans the file."""
    count = length // _HOP + 1
    window = _hann(_NFFT)
    complex_dtype = np.result_type(dtype, np.complex64)
    weights = _mel_weights(sr)

    def mel_blocks():
        for first in range(0, count, _BATCH):
            stop = min(first + _BATCH, count)
            left = first * _HOP - _NFFT // 2
            right = (stop - 1) * _HOP + _NFFT // 2
            samples = read(max(left, 0), min(length, right))
            samples = np.pad(samples, (max(-left, 0), max(right - length, 0)))
            frames = np.lib.stride_tricks.sliding_window_view(samples, _NFFT)[::_HOP]
            spectrum = fft.rfft(frames * window).astype(complex_dtype, copy=False)
            power = np.abs(spectrum) ** 2
            mel = power @ weights.T
            yield 10 * np.log10(np.maximum(mel, 1e-10))

    # power_to_db uses a global 80 dB floor. Recompute bounded blocks on long
    # inputs so even a loud final section sets the floor for the whole track.
    blocks = list(mel_blocks()) if count <= _BATCH else None
    floor = max(block.max() for block in (blocks or mel_blocks())) - 80
    flux = np.zeros(count, dtype=dtype)
    previous = None
    pos = 1 + _NFFT // (2 * _HOP)
    for block in blocks or mel_blocks():
        np.maximum(block, floor, out=block)
        if previous is not None:
            block = np.vstack((previous, block))
        previous = block[-1].copy()
        delta = np.maximum(0, np.diff(block, axis=0))
        size = min(len(delta), count - pos)
        if size > 0:
            flux[pos:pos + size] = np.median(delta[:size], axis=1)
            pos += size
    return flux


def _tempo(flux, sr):
    if not flux.any():
        return None
    width = int(8 * sr // _HOP)
    taper = _hann(width)
    padded = np.pad(flux, width // 2, mode="linear_ramp")
    frames = np.lib.stride_tricks.sliding_window_view(padded, width)[:len(flux)]
    n = fft.next_fast_len(2 * width - 1, real=True)
    total = np.zeros(width)
    for i in range(0, len(frames), _BATCH):
        spectrum = fft.rfft(frames[i:i + _BATCH] * taper, n=n)
        corr = fft.irfft(np.abs(spectrum) ** 2, n=n)[:, :width]
        # Zero lag is the maximum. Silent windows contribute zero.
        peak = corr[:, :1]
        corr /= np.where(peak > 0, peak, 1)
        total += corr.sum(axis=0)
    periods = np.arange(1, width)
    bpm = 60 * sr / (_HOP * periods)
    score = np.log1p(1e6 * total[1:] / len(flux)) - .5 * np.log2(bpm / 120) ** 2
    score[bpm >= 320] = -np.inf
    return float(bpm[score.argmax()])


def estimate(source, sr):
    """Accept a mono array or decode a media path with the normal audio pipeline."""
    if isinstance(source, (str, os.PathLike)):
        import soundfile as sf
        from audio_io import decode_to_wav, remove_temp

        path = decode_to_wav(os.fspath(source), sr)
        try:
            with sf.SoundFile(path) as audio:
                def read(start, stop):
                    audio.seek(start)
                    return audio.read(stop - start, dtype="float32")

                flux = _onsets(read, len(audio), sr)
        finally:
            remove_temp(path)
    else:
        data = np.asarray(source)
        if data.ndim != 1 or data.dtype.kind != "f" or not np.isfinite(data).all():
            return None
        flux = _onsets(lambda a, b: data[a:b], len(data), sr, data.dtype)
    return _tempo(flux, sr)
