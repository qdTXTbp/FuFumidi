# -*- coding: utf-8 -*-
"""翻唱工作流 · 混音与后期（把实测出来的规则固化）。

四条规则都有实测出处：
  1. **音量关系不拍脑袋**：用分离出来的原唱人声轨与伴奏轨量出原曲的「人声/伴奏能量比」，
     把合成人声压到同一比例（轻涟 1.169、下一个远方 0.478）。可选再叠一个清晰度提升。
  2. **配平必须在后期链之后**：EQ 会改响度（实测 +5.5dB 存在感让峰值涨 10dB），
     先配平再 EQ 会让成品人声莫名变响、和伴奏脱节。
  3. **吐字靠辅音区**：实测合成人声在 2.5–6kHz 比真人低 6~7dB（元音重、辅音弱），
     所以默认在 3.5kHz 补 +2.5dB、400Hz 收 -1dB；双延迟加厚默认关闭（会糊辅音），
     混响压到 0.95s / 9%。
  4. 每一级断言峰值合理，出问题在写盘前抛错（自写 peaking EQ 忘 a0 归一化会在静音段炸到 1e7）。
"""
import math
import os
import shutil
import tempfile
from contextlib import ExitStack
from itertools import chain

import numpy as np
import soundfile as sf
from scipy.fft import irfft, next_fast_len, rfft
from scipy.signal import butter, resample_poly, sosfiltfilt
from scipy.signal.windows import hann

SR = 44100

#: 默认人声 EQ（频率, 增益dB, Q）——「吐字优先」预设
DEFAULT_VOCAL_EQ = [(450, -1.0, 1.0), (3500, 2.5, 0.9)]


def biquad_sos(kind, f0, gain_db=0.0, q=1.0, sr=SR):
    """RBJ 双二阶（按 a0 归一化）→ SOS 一行。"""
    A = 10 ** (gain_db / 40.0)
    w0 = 2 * np.pi * f0 / sr
    cw, sw = np.cos(w0), np.sin(w0)
    alpha = sw / (2 * q)
    if kind == 'peak':
        b0, b1, b2 = 1 + alpha * A, -2 * cw, 1 - alpha * A
        a0, a1, a2 = 1 + alpha / A, -2 * cw, 1 - alpha / A
    elif kind == 'highshelf':
        beta = 2 * np.sqrt(A) * alpha
        b0 = A * ((A + 1) + (A - 1) * cw + beta)
        b1 = -2 * A * ((A - 1) + (A + 1) * cw)
        b2 = A * ((A + 1) + (A - 1) * cw - beta)
        a0 = (A + 1) - (A - 1) * cw + beta
        a1 = 2 * ((A - 1) - (A + 1) * cw)
        a2 = (A + 1) - (A - 1) * cw - beta
    else:
        raise ValueError(kind)
    return np.array([[b0 / a0, b1 / a0, b2 / a0, 1.0, a1 / a0, a2 / a0]])


# 每块约 1.5 秒。两端的上下文只参与滤波，不能重复计入响度或混响。
_BLOCK = 65536
_CONTEXT = 12288


def _frames(source, sr=SR):
    return (len(source) * sr + source.samplerate - 1) // source.samplerate


def _voice_frames(voice, reference):
    # RVC rounds UP to its native sample rate. Converting that frame count
    # a second time can lengthen the mix by 1–2 samples. Only undo that exact
    # rounding case. A genuinely longer track or backing must still be heard.
    if len(voice) == _frames(reference, voice.samplerate):
        return _frames(reference)
    return _frames(voice)


def _mono_blocks(source, length, sr=SR):
    """连续重采样，按目标时间轴返回等长块，末尾不足补零。"""
    stream = None
    if source.samplerate != sr:
        import soxr
        stream = soxr.ResampleStream(source.samplerate, sr, 1, dtype='float64', quality='HQ')
    pending = np.empty(0)
    for start in range(0, length, _BLOCK):
        block = np.zeros(min(_BLOCK, length - start))
        pos = 0
        while pos < len(block):
            if not len(pending):
                if source.tell() >= len(source):
                    break
                pending = source.read(_BLOCK, always_2d=True).mean(axis=1)
                if not len(pending) or not np.isfinite(pending).all():
                    raise ValueError('人声音轨不完整或包含无效采样')
                if stream is not None:
                    pending = stream.resample_chunk(pending, last=source.tell() == len(source))
            take = min(len(block) - pos, len(pending))
            block[pos:pos + take] = pending[:take]
            pending = pending[take:]
            pos += take
        yield block


def blend_lead(original, converted, output, amount):
    """Blend on the exact converted clock, leaving the reusable conversion untouched."""
    if not 0 <= amount <= 1:
        raise ValueError('变声比例超出范围')
    with sf.SoundFile(original) as ref, sf.SoundFile(converted) as take:
        if abs(ref.frames / ref.samplerate - take.frames / take.samplerate) > 0.05:
            raise ValueError('原唱与变声时长不一致，请检查来源')
        sr, length = take.samplerate, len(take)
        stereo = max(ref.channels, take.channels) == 2
        stream = _stereo_blocks if stereo else _mono_blocks
        with sf.SoundFile(output, 'w', sr, 2 if stereo else 1, subtype='PCM_24') as out:
            for dry, wet in zip(stream(ref, length, sr), stream(take, length, sr)):
                if not np.isfinite(dry).all() or not np.isfinite(wet).all():
                    raise ValueError('人声音轨不完整或包含无效采样')
                out.write(dry + (wet - dry) * amount)


def _stereo_blocks(source, length, sr=SR):
    """保持原来的多相 FIR。起点对齐到整数相位，前后多读滤波器半宽。"""
    factor = math.gcd(sr, source.samplerate)
    up, down = sr // factor, source.samplerate // factor
    margin = math.ceil(10 * max(up, down) / (up * down)) + 1
    for start in range(0, length, _BLOCK):
        block = np.zeros((min(_BLOCK, length - start), 2))
        if start < _frames(source, sr):
            if up == down:
                samples = source.read(len(block), always_2d=True)
            else:
                first = max(0, start // up - margin)
                stop = (start + len(block) + up - 1) // up + margin
                source.seek(first * down)
                samples = source.read((stop - first) * down, always_2d=True)
                samples = resample_poly(samples, up, down, axis=0)[start - first * up:]
            count = min(len(samples), len(block))
            if count != min(len(block), _frames(source, sr) - start):
                raise ValueError('伴奏音轨读取不完整')
            block[:count] = samples[:count]
        yield block


def _context(blocks):
    current = next(blocks)
    left = current[:0]
    start = 0
    while current is not None:
        following = next(blocks, None)
        right = following[:_CONTEXT] if following is not None else current[:0]
        yield start, np.concatenate((left, current, right)), slice(len(left), len(left) + len(current))
        start += len(current)
        left, current = current[-_CONTEXT:], following


def band_shares(path, sr=SR):
    """保留 2048 点居中 Hann 窗和 512 点步长，只累计各频点的能量。"""
    size, hop = 2048, 512
    window = hann(size, sym=False)
    energy = np.zeros(size // 2 + 1)
    pad = np.zeros(size // 2)
    tail = pad
    with sf.SoundFile(path) as source:
        for block in chain(_mono_blocks(source, _frames(source, sr), sr), (pad,)):
            samples = np.concatenate((tail, block))
            if len(samples) < size:
                tail = samples
                continue
            frames = np.lib.stride_tricks.sliding_window_view(samples, size)[::hop]
            energy += (np.abs(rfft(frames * window, axis=1)) ** 2).sum(axis=0)
            tail = samples[len(frames) * hop:].copy()
    freq = np.fft.rfftfreq(size, 1.0 / sr)

    def band(lo, hi):
        return energy[(freq >= lo) & (freq <= hi)].sum()

    return np.array([band(200, 1000), band(1000, 2500), band(2500, 6000)]) / (band(100, 10000) + 1e-12)


def _smooth(x, width):
    # 与居中 boxcar 卷积同相位，包括偶数长度的窗。
    buf = np.pad(x, (width // 2 + 1, (width - 1) // 2))
    np.cumsum(buf, out=buf)
    return (buf[width:] - buf[:-width]) / width


def _guard(x, stage):
    peak = float(np.max(np.abs(x)))
    if not np.isfinite(peak) or peak > 20:
        raise RuntimeError('后期链在「%s」爆掉（peak=%.3g）' % (stage, peak))
    return x


def _filter(sos, x):
    return sosfiltfilt(sos, x, axis=0, padlen=min(len(x) - 1, 3 * (2 * len(sos) + 1)))


def _process_voice(x, offset, gate, eq, compression, doubling):
    if gate:
        keep = np.zeros(len(x))
        for a, b in gate:
            if a < offset + len(x) and b > offset:
                keep[max(0, a - offset):b - offset] = 1
        x = x * _smooth(keep, int(.02 * SR))
    x = _guard(_filter(eq, _guard(x, '载入')), 'EQ')
    if compression:
        env = np.sqrt(np.maximum(0, _smooth(x ** 2, int(.010 * SR))) + 1e-12)
        thr = 10 ** (-18 / 20)
        g = np.ones_like(env)
        over = env > thr
        g[over] = (thr + (env[over] - thr) / 3.0) / env[over]
        g = _smooth(g, int(.120 * SR))
        x = _guard(x * ((1 - compression) + compression * g * 1.25), '压缩')
    if doubling:
        doubled = x.copy()
        for delay, weight in ((.013, .15), (.027, .1)):
            shift = int(delay * SR)
            doubled[shift:] += weight * x[:-shift]
        x = _guard(doubled, '加厚')
    return x


def _reverb(seconds):
    """重叠相加。尾音跨块延续，整首结束时截到原长度。"""
    size = int(seconds * SR)
    if size <= int(.025 * SR):
        raise ValueError('混响时间过短')
    ir = np.random.default_rng(11).standard_normal(size) * np.exp(-2.6 * (np.arange(size) / SR))
    ir[:int(.025 * SR)] = 0
    ir /= np.sqrt(np.sum(ir ** 2))
    nfft = next_fast_len(_BLOCK + size - 1)
    kernel = rfft(ir, nfft)
    tail = np.zeros(size - 1)

    def apply(block):
        wet = irfft(rfft(block, nfft) * kernel, nfft)
        wet[:len(tail)] += tail
        tail[:] = wet[len(block):len(block) + len(tail)]
        return wet[:len(block)]

    return apply


def _regions(ranges, length):
    return [(max(0, int(a * SR)), int(b * SR)) for a, b in ranges
            if int(b * SR) <= length] or [(0, length)]


def _slices(regions, start, size):
    for a, b in regions:
        lo, hi = max(start, a), min(start + size, b)
        if lo < hi:
            yield slice(lo - start, hi - start)


def _rms(energy, count):
    return math.sqrt(max(energy, 0.) / max(1, count) + 1e-20)


def _dry_blocks(sources, length):
    for first, *others in zip(*(_mono_blocks(src, length) for src in sources)):
        for other in others:
            first += other
        yield first


def _stage_voice(scratch, sources, length, regions, gate, eq, compression, doubling, reverb_sec, wet_ratio, tick):
    apply = _reverb(reverb_sec) if wet_ratio else None
    dry_peak = peak = wet_peak = xx = ww = xw = 0.
    count = 0
    for start, raw, core in _context(_dry_blocks(sources, length)):
        dry = raw[core]
        dry_peak = max(dry_peak, np.max(np.abs(dry)))
        x = _process_voice(raw, start - core.start, gate, eq, compression, doubling)[core]
        wet = apply(x) if apply else np.zeros_like(x)
        peak = max(peak, np.max(np.abs(x)))
        wet_peak = max(wet_peak, np.max(np.abs(wet)))
        for s in _slices(regions, start, len(x)):
            count += len(x[s])
            xx += np.sum(x[s] ** 2)
            if apply:
                ww += np.sum(wet[s] ** 2)
                xw += np.sum(x[s] * wet[s])
        scratch.write(np.column_stack((dry, x, wet)).astype('float32').tobytes())
        tick(0, start + len(x))
    # 湿声按整首峰值配平，用交叉项还原混合能量，避免逐块音量起伏。
    a, b = 1 - wet_ratio, wet_ratio * peak / max(1e-9, wet_peak)
    return dry_peak, a, b, _rms(a*a*xx + b*b*ww + 2*a*b*xw, count)


def _reference_level(source, length, sung_regions):
    size = max(length, _frames(source))
    regions = _regions(sung_regions, size)
    energy = count = 0
    for i, block in enumerate(_mono_blocks(source, size)):
        for s in _slices(regions, i * _BLOCK, len(block)):
            energy += np.sum(block[s] ** 2)
            count += len(block[s])
    if not np.isfinite(energy):
        raise ValueError('原唱中包含无效采样')
    return _rms(energy, count)


def _read_stage(scratch, size):
    return np.frombuffer(scratch.read(size * 12), dtype=np.float32).reshape(size, 3)


def _stage_mix(scratch, source, length, regions, a, b, adj, inst_eq, vocal_pan, backing_db, tick):
    pan = np.array([min(1, 1 - vocal_pan), min(1, 1 + vocal_pan)])
    filters = [biquad_sos('peak', *params) for params in inst_eq]
    peak = energy = inst_energy = count = 0
    for start, raw, core in _context(_stereo_blocks(source, length)):
        inst = raw[core]
        for s in _slices(regions, start, len(inst)):
            inst_energy += np.sum(inst[s] ** 2)
            count += inst[s].size
        for sos in filters:
            raw = _filter(sos, raw)
        scratch.seek(start * 12)
        data = _read_stage(scratch, len(inst))
        x = _guard(a * data[:, 1].astype(float) + b * data[:, 2].astype(float), '混响')
        mix = raw[core] * 10 ** (backing_db / 20) + (x * adj)[:, None] * pan
        if not np.isfinite(mix).all():
            raise ValueError('混音中包含无效采样')
        peak = max(peak, float(np.max(np.abs(mix))))
        energy += np.sum(mix ** 2)
        # 同一临时文件原位复用，第一列保留独立干声。
        scratch.seek(start * 12)
        scratch.write(np.column_stack((data[:, 0], mix)).astype('float32').tobytes())
        tick(1, start + len(inst))
    return peak, math.sqrt(energy / (2 * length)), _rms(inst_energy, count)


def mix_song(dry_paths, inst_path, orig_vocal_path, out_wav, sung_regions,
             vocal_eq=None, inst_eq=None, vocal_boost_db=2.0, doubling=False,
             reverb_sec=0.95, reverb_wet=0.09, log=print, backing_db=0, vocal_pan=0,
             ceiling_db=-1, compression=1, auto_level=True, progress=None):
    """干声（可多段，同一时间轴） + 伴奏 → 成品 WAV。全曲共享增益，临时空间 12 字节/帧。"""
    if not (-12 <= ceiling_db <= -0.5 and 0 <= compression <= 1):
        raise ValueError('混音动态参数超出范围')
    if not dry_paths:
        raise ValueError('缺少干声音轨')
    with ExitStack() as stack:
        inst = stack.enter_context(sf.SoundFile(inst_path))
        if inst.channels not in (1, 2):
            raise ValueError('伴奏必须是单声道或双声道')
        orig = stack.enter_context(sf.SoundFile(orig_vocal_path))
        voices = [stack.enter_context(sf.SoundFile(path)) for path in dry_paths]
        n = max(_frames(inst), *(_voice_frames(src, orig) for src in voices))
        if not n:
            raise ValueError('混音音轨为空')
        last = -1

        def tick(stage, pos):
            nonlocal last
            percent = (stage * n + pos) * 100 // (3 * n)
            if progress and percent > last:
                progress(percent / 100)
                last = percent

        gate = []
        if sung_regions and not (len(sung_regions) == 1 and sung_regions[0][0] <= 0
                                 and sung_regions[0][1] >= _frames(voices[0]) / SR):
            gate = [(int((a - .05) * SR), int((b + .18) * SR)) for a, b in sung_regions]
        regions = _regions(sung_regions, n)
        parts = [butter(2, 85 / (SR / 2), btype='high', output='sos')]
        for params in (DEFAULT_VOCAL_EQ if vocal_eq is None else vocal_eq):
            parts.append(biquad_sos('peak', *params))
        folder = os.path.dirname(os.path.abspath(out_wav))
        # 同时存在的临时文件、PCM24 双声道成品和单声道干声。
        required = n * (12 + 6 + 3) + 8192
        if shutil.disk_usage(folder).free < required:
            raise OSError('混音目录空间不足，至少需要 %d MiB' % math.ceil(required / 1048576))
        scratch = stack.enter_context(tempfile.TemporaryFile(dir=folder))
        dry_peak, a, b, r_now = _stage_voice(scratch, voices, n, regions, gate, np.vstack(parts),
                                              compression, doubling, reverb_sec, reverb_wet, tick)
        r_orig = _reference_level(orig, n, sung_regions)
        boost = 10 ** (float(vocal_boost_db or 0) / 20.0)
        requested = r_orig * boost / max(1e-9, r_now)
        adj = min(requested, 1.0 if r_now < 1e-4 else 10 ** (12 / 20))
        if inst_eq is None:
            inst_eq = [(3200, -1.5, 0.8)]
        peak, rms, r_inst = _stage_mix(scratch, inst, n, regions, a, b, adj, inst_eq, vocal_pan, backing_db, tick)
        ceiling = 10 ** (ceiling_db / 20)
        gain = min(10 ** (12 / 20) if auto_level and peak >= 1e-3 else 1.0, ceiling / max(peak, 1e-12))
        peak *= gain
        rms *= gain
        dry_wav = os.path.splitext(out_wav)[0] + '_干声.wav'
        scratch.seek(0)
        with sf.SoundFile(out_wav, 'w', SR, 2, subtype='PCM_24') as master, \
                sf.SoundFile(dry_wav, 'w', SR, 1, subtype='PCM_24') as stem:
            for start in range(0, n, _BLOCK):
                data = _read_stage(scratch, min(_BLOCK, n - start))
                master.write((data[:, 1:].astype(float) * gain).astype('float32'))
                stem.write((data[:, 0].astype(float) / max(1., dry_peak)).astype('float32'))
                tick(2, start + len(data))

    def dbfs(amplitude):
        return round(20 * np.log10(amplitude), 2) if amplitude > 1e-7 else None

    stats = {'seconds': round(n / SR, 6), 'peak': round(peak, 3),
             'peak_dbfs': dbfs(peak), 'rms_dbfs': dbfs(rms), 'master_gain_db': dbfs(gain),
             'match_limited': bool(requested > adj), 'ceiling_db': ceiling_db,
             'compression': compression, 'auto_level': auto_level,
             'orig_vocal_over_inst': round(r_orig / max(1e-9, r_inst), 3),
             'level_match_db': round(20 * np.log10(adj), 2),
             'clarity_boost_db': round(20 * np.log10(boost), 2),
             'dry': dry_wav}
    log('混音：原曲人声/伴奏 %(orig_vocal_over_inst)s，配平 %(level_match_db)s dB（其中清晰度 %(clarity_boost_db)s dB），'
        '成品 %(seconds)s 秒，峰值 %(peak)s' % stats)
    return stats
