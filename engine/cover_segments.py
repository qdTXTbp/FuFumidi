"""Render disjoint parts of a performance, keeping the source clock sample-accurate."""
import json
import math
import os
import tempfile
from contextlib import contextmanager, ExitStack

import numpy as np
import soundfile as sf
from rvc.audio_stream import mono_blocks


def parse_plan(raw):
    rows = json.loads(raw)
    if not isinstance(rows, list) or not 1 <= len(rows) <= 48:
        raise ValueError('翻唱分段数应在 1 到 48 之间')
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError('翻唱分段格式错误')
        start, end = row.get('start'), row.get('end')
        if not all(type(v) in (float, int) and math.isfinite(v) for v in (start, end)):
            raise ValueError('翻唱分段时间无效')
        if not 0 <= start < end <= 86400 or end - start < 0.25 - 1e-8:
            raise ValueError('每段至少 0.25 秒')
        shift = row.get('transpose')
        if type(shift) is not int or abs(shift) > 24:
            raise ValueError('分段变调超出范围')
        for model in (row.get('model'), row.get('harmony') or row.get('model')):
            if (not isinstance(model, str) or not model or len(model) > 100 or
                    model.strip(' .') == '' or any(c in model for c in '/\\:\0')):
                raise ValueError('分段音色无效')
        level = row.get('harmonyDb', 0)
        if type(level) not in (int, float) or not -24 <= level <= 0:
            raise ValueError('合唱电平应在 -24 到 0 dB 之间')
        if row.get('harmony'):
            row['harmonyDb'] = level
        if row.get('harmony') == row.get('model'):
            raise ValueError('合唱需要两种不同的音色')
    rows.sort(key=lambda r: r['start'])
    if any(a['end'] > b['start'] for a, b in zip(rows, rows[1:])):
        raise ValueError('翻唱区间不能重叠')
    return rows


def _check_duration(stream, rate, duration):
    # RVC 已按原时钟裁好，跨采样率换算至多相差一个输出采样。
    if abs(stream.frames * rate - duration * stream.samplerate) > rate:
        raise ValueError('分段变声输出长度异常，请重试该声部')


def validate_render(path, rate, frames):
    """Reject bad takes before they replace a usable voice or enter its cache."""
    with sf.SoundFile(path) as stream:
        _check_duration(stream, rate, frames)
        if stream.subtype in ('FLOAT', 'DOUBLE'):
            for block in stream.blocks(blocksize=65536, dtype='float32'):
                if not np.isfinite(block).all():
                    raise ValueError('分段变声包含无效采样')


def _take_blocks(stream, rate, duration, skip, frames):
    """Read just the active take, keeping the resampler state across blocks."""
    _check_duration(stream, rate, duration)
    rounding = math.ceil(rate / stream.samplerate)
    blocks = iter(mono_blocks(stream, rate))
    rest = np.empty(0, dtype='float32')
    while frames:
        part = np.zeros(min(frames, 65536), dtype='float32')
        written = 0
        while written < len(part):
            if not len(rest):
                rest = next(blocks, None)
                if rest is None:
                    if frames - written > rounding:
                        raise ValueError('分段变声输出读取不完整')
                    rest = np.empty(0, dtype='float32')
                    break
            if skip:
                n = min(len(rest), skip)
                skip -= n
                rest = rest[n:]
                continue
            n = min(len(rest), len(part) - written)
            part[written:written+n] = rest[:n]
            written += n
            rest = rest[n:]
        frames -= len(part)
        yield part


def _blend(audio, output, voices, lo, hi, tail, lead, fade, carry, *, harmony_db=0):
    audio.seek(lo)
    cursor, total = 0, hi - lo + tail
    # Crossfades may straddle an I/O block; use indices on the entire take.
    incoming = np.linspace(0, 1, lead, dtype='float32')
    outgoing = np.linspace(1, 0, fade, dtype='float32')
    pending = np.empty((tail, audio.channels), dtype='float32') if tail else None
    # Mix only after both voices have been loaded. The balance is not a synthesis parameter.
    ratio = 10 ** (harmony_db / 20)
    while cursor < total:
        take = next(voices[0])
        if len(voices) == 2:
            second = next(voices[1])
            if ratio != 1:
                second *= ratio
            take += second
            take *= 1 / (1 + ratio)
        count = len(take)
        dest = audio.read(count, dtype='float32', always_2d=True)
        if len(dest) != count:
            raise ValueError('原始音频读取不完整')
        if carry is not None and not cursor:
            dest[:len(carry)] = carry
        weights = np.ones(count, dtype='float32')
        if lo and cursor < lead:
            n = min(count, lead - cursor)
            weights[:n] = incoming[cursor:cursor+n]
        if fade and cursor + count > total - fade:
            n = min(count, cursor + count - total + fade)
            stop = cursor + count - total + fade
            weights[-n:] = outgoing[stop-n:stop]
        dest += (take[:, None] - dest) * weights[:, None]
        written = min(count, max(0, hi - lo - cursor))
        if written:
            output.write(dest[:written])
        if written < count:
            pos = cursor + written - (hi - lo)
            pending[pos:pos+count-written] = dest[written:]
        cursor += count
    return pending


@contextmanager
def _atomic_audio(target, rate, channels):
    parent = os.path.dirname(target)
    os.makedirs(parent, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=parent) as folder:
        draft = os.path.join(folder, 'segments.wav')
        with sf.SoundFile(draft, mode='w', samplerate=rate, channels=channels, subtype='PCM_24') as stream:
            yield stream
        os.replace(draft, target)


def _copy_frames(src, dst, first, stop):
    src.seek(first)
    while first < stop:
        block = src.read(min(65536, stop-first), dtype='float32', always_2d=True)
        if not len(block):
            raise ValueError('原始音频读取不完整')
        if not np.isfinite(block).all():
            raise ValueError('原始音频包含无效采样')
        dst.write(block)
        first += len(block)


def render_segments(source, outdir, raw, offset, convert, progress):
    """convert(input_wav, model_id, transpose, cache_key) returns a dry WAV and execution report."""
    rows = parse_plan(raw)
    with sf.SoundFile(source) as audio:
        rate = audio.samplerate
        length = audio.frames
        if audio.channels not in (1, 2):
            raise ValueError('分段翻唱需要单声道或双声道音频')
        origin = round((offset or 0) * rate)
        plan = []
        for row in rows:
            lo = round(row['start'] * rate) - origin
            hi = round(row['end'] * rate) - origin
            if offset is None and hi > length + rate // 20:
                raise ValueError('分段超出人声轨长度')
            if hi > 0 and lo < length:
                plan.append((max(0, lo), min(length, hi), row))
        if not plan:
            raise ValueError('试听范围与翻唱分段没有交集')
        target = os.path.join(outdir, 'rvc', 'segments.wav')
        cursor, carry = 0, None
        results = []
        render_count = sum(1 + bool(row.get('harmony')) for _, _, row in plan)
        with _atomic_audio(target, rate, audio.channels) as output:
            for i, (lo, hi, row) in enumerate(plan):
                _copy_frames(audio, output, cursor, lo)
                # 500 ms of context on each side reduces synthesis artefacts at seams.
                left, right = max(0, lo - rate // 2), min(length, hi + rate // 2)
                # At a shared boundary the next clip consumes the previous right handle.
                prior = i > 0 and plan[i-1][1] == lo
                following = i+1 < len(plan) and plan[i+1][0] == hi
                fade = min(round(0.02 * rate), (hi - lo) // 2)
                tail = min(fade, right - hi, (plan[i+1][1] - hi) // 2) if following else 0
                lead = min(fade, (lo - plan[i-1][0]) // 2) if prior else fade
                with tempfile.TemporaryDirectory(dir=outdir) as temp, ExitStack() as stack:
                    path = os.path.join(temp, 'context.wav')
                    with sf.SoundFile(path, mode='w', samplerate=rate, channels=audio.channels,
                                      subtype='FLOAT') as clip:
                        _copy_frames(audio, clip, left, right)
                    voices = []
                    for model in [row['model']] + ([row['harmony']] if row.get('harmony') else []):
                        progress(len(results), render_count)
                        dry, report = convert(path, model, row['transpose'], [left, right, lo, hi, model])
                        stream = stack.enter_context(sf.SoundFile(dry))
                        voices.append(_take_blocks(stream, rate, right-left, lo-left, hi-lo+tail))
                        results.append(report)
                    carry = _blend(audio, output, voices, lo, hi, tail, lead,
                                   fade if hi < length and not following else 0, carry,
                                   harmony_db=row.get('harmonyDb', 0))
                cursor = hi
            _copy_frames(audio, output, cursor, length)
    devices = sorted({str(r['device']) for r in results if r.get('device')})
    return target, {
        'segments': [r for _, _, r in plan],
        'reused': all(r.get('reused') for r in results),
        'cached': sum(bool(r.get('reused')) for r in results),
        'renders': len(results),
        'voice_loads': sum(bool(r.get('voice_loaded')) for r in results),
        'device': ' + '.join(devices),
        'fallback': next((r.get('fallback') for r in results if r.get('fallback')), None),
    }
