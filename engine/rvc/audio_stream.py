"""Bounded audio buffers for RVC. Positions are on one continuous 16 kHz clock."""
import math
import os
import tempfile

import numpy as np
import soundfile as sf

RATE = 16000
CONTEXT = RATE // 5
BLEND = RATE // 50


def _low_energy(samples, target, sr):
    radius = min(sr // 2, target // 3)
    span = np.abs(samples[target - radius:target + radius])
    # Only compare complete 10 ms frames: zero padding biases both edges.
    width = max(1, sr // 100)
    energy = np.convolve(span, np.ones(width, dtype='float32'), mode='valid')
    return target - radius + int(energy.argmin()) + width // 2


def split_points(audio, sr, chunk_sec):
    target = int(float(chunk_sec) * sr)
    points = [0]
    if target > 0:
        target = max(target, sr)
        while len(audio) - points[-1] > target * 1.5:
            points.append(points[-1] + _low_energy(audio[points[-1]:], target, sr))
    return points + [len(audio)]


def mono_blocks(source, rate=RATE):
    stream = None
    if source.samplerate != rate:
        from soxr import ResampleStream
        stream = ResampleStream(source.samplerate, rate, 1, dtype='float32', quality='HQ')
    while source.tell() < len(source):
        raw = source.read(65536, dtype='float32', always_2d=True)
        if not len(raw):
            raise ValueError('人声轨读取不完整')
        mono = raw.mean(axis=1)
        if not np.isfinite(mono).all():
            raise ValueError('人声轨含无效采样')
        if stream is not None:
            mono = stream.resample_chunk(mono, last=source.tell() == len(source))
        if len(mono):
            yield mono


def _windows(source, total, chunk_sec, max_window=None):
    # Keep only the current window, left context and at most one I/O block.
    target = int(chunk_sec * RATE)
    target = max(target, RATE) if target > 0 else total
    limit = target * 3 // 2
    if max_window is not None:
        # Keep the vendor from splitting a second time without our crossfade.
        # Reserve left context, hop alignment, encoder padding and detection margin.
        limit = min(limit, max_window - RATE // 2)
        target = min(target, limit - RATE // 2 - CONTEXT)
    buffer = np.empty(min(total, limit + CONTEXT + 160), dtype='float32')
    blocks = iter(mono_blocks(source))
    rest = np.empty(0, dtype='float32')
    start = base = filled = 0
    while start < total:
        need = min(total, start + limit) - base
        while filled < need:
            if not len(rest):
                rest = next(blocks, None)
                if rest is None:
                    # soxr rounds to nearest sample, librosa fixes to ceil.
                    if need - filled == 1 and base + need == total:
                        buffer[filled] = 0
                        filled += 1
                        break
                    raise ValueError('人声轨重采样长度不足')
            size = min(len(rest), need - filled)
            buffer[filled:filled+size] = rest[:size]
            rest = rest[size:]
            filled += size
        stop = total
        if total - start > limit:
            stop = start + _low_energy(buffer[start-base:filled], target, RATE)
        end = min(base + filled, stop + CONTEXT)
        # Align the left edge to the model's 10 ms hop.
        yield buffer[:end-base], base, start, stop
        if stop == total:
            break
        next_base = (stop - CONTEXT) // 160 * 160
        used = next_base - base
        buffer[:filled-used] = buffer[used:filled]
        filled -= used
        base, start = next_base, stop


def _restore_silence(audio, take, first, tick):
    """Preserve digital rests. Never gate quiet but nonzero consonants or breaths."""
    # A generator can hallucinate low noise over silent padding, especially
    # with the loudness slider at 100%. Require ten completely empty 10 ms hops.
    hops = len(audio) // 160
    quiet = ~audio[:hops*160].reshape(hops, 160).any(axis=1)
    if not quiet.any():
        return
    edges = np.flatnonzero(np.diff(quiet, prepend=False, append=False))
    fade = tick(80)  # 5 ms, inside the rest only.
    for left, right in edges.reshape(-1, 2):
        if right - left < 10:
            continue
        tail = right == hops and not audio[hops*160:].any()
        begin = tick(left*160) - first
        end = tick(len(audio) if tail else right*160) - first
        lo = max(0, begin)
        hi = min(len(take), end)
        if hi <= lo:
            continue
        # Clip the ramps on the same clock when a window ends mid-fade.
        if left and lo < begin + fade:
            stop = min(hi, begin + fade)
            take[lo:stop] *= np.linspace(1, 0, fade, dtype='float32')[lo-begin:stop-begin]
            lo = stop
        if not tail and hi > end - fade:
            start = max(lo, end - fade)
            take[start:hi] *= np.linspace(0, 1, fade, dtype='float32')[start-end+fade:hi-end+fade]
            hi = start
        take[lo:hi] = 0


def _tame_sibilants(audio, raw, rate, fidelity):
    """Conservatively follow the input envelope for over-loud unvoiced bursts.

    The upstream RMS control follows a one-second envelope. Short fricatives
    can still jump in level between quiet and loud vowels. Measure the source
    brightness at 16 kHz, then attenuate only excessive output on that clock.
    Never mix the original voice into a fully converted take or boost a rest.
    """
    if not fidelity or len(audio) < 480 or len(raw) < rate * .03:
        return raw
    count = min(len(audio) // 160, len(raw) * 100 // rate)
    x = audio[:count*160].reshape(count, 160)
    power = np.mean(x*x, axis=1)
    slope = np.mean(np.diff(x, axis=1)**2, axis=1)
    # The normalized first-difference energy of a steady 2 kHz tone is
    # ~0.59. Noise concentrated above 4 kHz reaches 2 or more. Skip digital
    # silence and use a soft transition so pitched material is left intact.
    bright = np.clip((slope / np.maximum(power, 1e-10) - 1.) / 1.1, 0., 1.)
    bright[power < 1e-8] = 0.
    if not bright.any():
        return raw
    edges = np.arange(count+1) * rate // 100
    squared = np.square(raw[:edges[-1]], dtype='float64')
    converted = np.add.reduceat(squared, edges[:-1]) / np.diff(edges)
    excess_db = 10 * np.log10((converted + 1e-12) / (power + 1e-12)) - 3.
    reduction = np.clip(excess_db, 0., 9.) * bright * fidelity
    if not reduction.any():
        return raw
    # A 30 ms triangular smoother and linear interpolation avoid step noise.
    curve = np.convolve(np.pad(reduction, 1, mode='edge'), [.25, .5, .25], mode='valid')
    gain = np.interp(np.arange(len(raw)), (edges[1:] + edges[:-1]) * .5, 10 ** (-curve / 20))
    return raw * gain.astype('float32')


def stream_convert(in_wav, out_wav, target_rate, chunk_sec, infer, progress, *,
                   max_window=None, envelope_fidelity=0.):
    """Keep the previous output untouched until every prediction has passed."""
    target_rate = int(target_rate)
    parent = os.path.dirname(os.path.abspath(out_wav))
    if os.path.normcase(os.path.realpath(in_wav)) == os.path.normcase(os.path.realpath(out_wav)):
        raise ValueError('输出文件不能覆盖输入人声轨')
    if not math.isfinite(chunk_sec):
        raise ValueError('分块长度无效')
    if not 0 <= envelope_fidelity <= 1:
        raise ValueError('包络比例无效')

    def tick(n):
        return round(n * target_rate / RATE)

    with tempfile.TemporaryDirectory(dir=parent) as folder:
        draft = os.path.join(folder, 'voice.wav')
        with sf.SoundFile(in_wav) as src, sf.SoundFile(
                draft, mode='w', samplerate=target_rate, channels=1, subtype='PCM_16') as dst:
            total = (len(src) * RATE + src.samplerate - 1) // src.samplerate
            # Convert the original clock only once. Rounding through 16 kHz
            # can otherwise add several samples to an exported take.
            frames = (len(src) * target_rate + src.samplerate - 1) // src.samplerate
            if total < RATE // 10:
                raise ValueError('人声轨不足 0.1 秒')
            carry = None
            for count, (audio, base, start, stop) in enumerate(_windows(src, total, chunk_sec, max_window), 1):
                length = tick(base + len(audio)) - tick(base)
                # Pitch estimation has no anchors in all-zero windows.
                raw = np.asarray(infer(audio)) if audio.any() else np.zeros(length, dtype='float32')
                if raw.dtype == np.int16:
                    raw = raw.astype('float32') / 32768.0
                if (raw.ndim != 1 or not len(raw) or not np.isfinite(raw).all()
                        or abs(len(raw) - length) > target_rate * .1):
                    raise RuntimeError('第 %d 段变声结果无效或时长偏差超过 100 ms' % count)
                raw = _tame_sibilants(audio, raw, target_rate, envelope_fidelity)
                first = tick(start) - tick(base)
                size = (frames if stop == total else tick(stop)) - tick(start)
                tail = tick(stop + BLEND) - tick(stop) if stop < total else 0
                take = np.array(raw[first:first+size+tail], dtype='float32', copy=True)
                missing = size + tail - len(take)
                # Ignore short context outside the take. Inside it only a single
                # HuBERT hop (320 samples at 16 kHz) can be lost to rounding.
                if missing > tick(320):
                    raise RuntimeError('第 %d 段变声结果尾部不完整' % count)
                if missing:
                    take = np.pad(take, (0, missing))
                if carry is not None:
                    n = len(carry)
                    fade = np.linspace(0, 1, n, dtype='float32')
                    take[:n] = carry + (take[:n] - carry) * fade
                _restore_silence(audio, take[:size], first, tick)
                dst.write(take[:size])
                carry = take[size:].copy() if tail else None
                del raw, take
                progress(12 + 80 * stop / total, '合成')
            if dst.tell() != frames:
                raise RuntimeError('变声结果时长不匹配')
        progress(94, '写出')
        os.replace(draft, out_wav)
    return count, frames
