"""Bounded, process-local DiffSinger audition cache after whole-track phonemization."""
from collections import OrderedDict
from dataclasses import replace
from hashlib import blake2b
from itertools import accumulate
from threading import Lock

from .utils import HEAD_FRAMES, TAIL_FRAMES, sample_curve

_CACHE_BYTES = 64 * 1024 * 1024
_CACHE_ENTRIES = 96
_MAX_WINDOWS = 128
_RATE = 44100
_lock = Lock()
_cache = OrderedDict()


def clear_preview_cache():
    with _lock:
        _cache.clear()


def _lookup(key):
    with _lock:
        hit = _cache.get(key)
        if hit is not None:
            _cache.move_to_end(key)
        return hit


def _remember(key, samples):
    if samples.nbytes > _CACHE_BYTES // 4:
        return
    with _lock:
        _cache.pop(key, None)
        used = sum(v.nbytes for v in _cache.values())
        while _cache and (len(_cache) >= _CACHE_ENTRIES or used + samples.nbytes > _CACHE_BYTES):
            used -= _cache.popitem(last=False)[1].nbytes
        # Never retain a view into the entire song or a runtime-owned output tensor.
        block = samples.copy()
        block.flags.writeable = False
        _cache[key] = block


def _key(context, phrase, layout, frame_ms):
    import numpy as np

    segments, frames = layout
    h = blake2b(digest_size=24)
    h.update(repr((context, segments, frames)).encode('utf-8'))
    # Use actual samples, including both margins. Tempo ramps, interpolated pitch
    # edits outside the nominal note bounds and vibrato can all affect this window.
    count = sum(frames)
    for attr in ('pitches', 'tone_shift', 'gender', 'breathiness', 'voicing',
                 'tension', 'energy', 'velocity_curve'):
        curve = getattr(phrase, attr)
        h.update(b'1' if curve else b'0')
        if curve:
            values = sample_curve(phrase, curve, 0, frame_ms, count, HEAD_FRAMES, TAIL_FRAMES)
            h.update(np.asarray(values, dtype='<f8').tobytes())
    return h.digest()


def _cuts(phrase, segments, frames, frame_ms):
    # Only synthetic silence between two different notes. Never cut an explicit
    # rest/breath phoneme or split a syllable, even if its duration is long.
    for i in range(1, len(segments) - 1):
        sym, length, index = segments[i]
        if (index != -1 or sym != 'SP' or length < 600 or
                frames[i] < HEAD_FRAMES + TAIL_FRAMES + 4 or frames[i] * frame_ms < 590):
            continue
        left, right = segments[i - 1][2], segments[i + 1][2]
        if left < 0 or right != left + 1:
            continue
        a, b = phrase.phones[left], phrase.phones[right]
        if (0 <= a._app_index < b._app_index and a._note_end_tick <= b.position
                and b.index == 0):
            yield i


def render_preview(singer, phrase, providers, language, render, options):
    """Return (mono, rate, stats), or None to use the ordinary whole-track path."""
    import numpy as np
    from .renderer import _acoustic_layout
    from .session import session_cache_enabled

    if not (session_cache_enabled() and singer.cache_revision) or providers.report()['fallbackReason']:
        return None
    frame_ms = singer.vocoder.frame_ms
    need = (phrase.need_energy, phrase.need_breathiness, phrase.need_voicing, phrase.need_tension)
    variance = options['variance_cfg']
    if any(need) and (not variance or variance.predict_dur or variance.frame_ms != frame_ms):
        return None
    segments, frames = _acoustic_layout(phrase, frame_ms)
    if frame_ms <= 0 or min(frames) < 0:
        return None
    cuts = list(_cuts(phrase, segments, frames, frame_ms))
    if not cuts or len(cuts) >= _MAX_WINDOWS:
        return None

    edges = [0, *cuts, len(segments) - 1]
    offsets = [0, *accumulate(frames)]
    samples_per_frame = frame_ms * _RATE / 1000
    length = round(offsets[-1] * samples_per_frame)
    if not (0 < length <= 128 * 1024 * 1024 // 4):
        return None
    audio = np.zeros(length, dtype=np.float32)
    context = (singer.cache_revision, singer.acoustic.speaker, language, frame_ms,
               need, options['depth'], options['steps'], providers.requested, tuple(providers))
    rendered = 0
    count = len(edges) - 1
    # Keep enough silence for onset/release, with room for short edge fades.
    margin = max(HEAD_FRAMES, TAIL_FRAMES, round(180 / frame_ms))
    previous_end = 0
    for i, (left, right) in enumerate(zip(edges, edges[1:])):
        first = segments[left + 1][2]
        last = segments[right - 1][2]
        if first < 0 or last < first:
            return None
        head = min(margin, frames[left] // 2) if i else frames[0]
        tail = min(margin, frames[right] // 2) if i + 1 < count else frames[-1]
        start = offsets[left + 1] - head
        end = offsets[right] + tail
        low, high = round(start * samples_per_frame), round(end * samples_per_frame)
        if low < previous_end or high <= low or high > length:
            return None
        previous_end = high
        body = [(s, ms, idx - first if idx >= 0 else -1)
                for s, ms, idx in segments[left + 1:right]]
        layout = ([('SP', head * frame_ms, -1), *body, ('SP', tail * frame_ms, -1)],
                  [head, *frames[left + 1:right], tail])
        # Keep the original tick origin / curves. sample_curve subtracts the
        # fixed HEAD_FRAMES, so moving only its ms origin selects the same grid.
        window = replace(phrase, phones=phrase.phones[first:last + 1],
                         position_ms=phrase.position_ms + start * frame_ms,
                         duration_ms=(end - start - head - tail) * frame_ms)
        key = _key(context, window, layout, frame_ms)
        block = _lookup(key)
        progress_range = (55 + 40 * i / count, 55 + 40 * (i + 1) / count)
        if block is None:
            block, sr = render(singer, window, providers, **options,
                               preview_layout=layout, progress_range=progress_range)
            if (sr != _RATE or block.ndim != 1 or not np.isfinite(block).all()
                    or abs(len(block) - (high - low)) > 2 or providers.report()['fallbackReason']):
                return None
            rendered += 1
            _remember(key, block)
        elif options.get('on_progress'):
            options['on_progress'](progress_range[1], '复用乐句 %d/%d' % (i + 1, count))
        # Absolute placement avoids accumulating rounding errors on resampling.
        n = min(len(block), high - low)
        audio[low:low + n] = block[:n]
        fade = min(round(0.008 * _RATE), n // 2)
        if fade and i:
            audio[low:low + fade] *= np.linspace(0, 1, fade)
        if fade and i + 1 < count:
            audio[low + n - fade:low + n] *= np.linspace(1, 0, fade)
    return audio, _RATE, {'phrases': count, 'reused': count - rendered, 'rendered': rendered}
