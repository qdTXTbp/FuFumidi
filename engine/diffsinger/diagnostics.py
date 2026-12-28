"""Advisory checks on the finished, timeline-aligned vocal, before mixing."""
import math
from statistics import median


WEAK_LOW_NOTES = '这位歌手的部分低音偏弱。可试着升高八度，或换一位歌手。'


def weak_low_notes(samples, sample_rate, timing, groups, is_vowel):
    """Compare sustained vowels in the same take. Never modify audio or notes."""
    try:
        return _compare_vowels(samples, sample_rate, timing, groups, is_vowel)
    except (AttributeError, TypeError, ValueError, ArithmeticError, LookupError):
        # Incomplete optional metadata must never invalidate a finished take.
        return False


def _compare_vowels(samples, sample_rate, timing, groups, is_vowel):
    if not timing or len(groups) < 4 or sample_rate <= 0:
        return False
    # Per-note IDs refer to original input order, not the sorted score. Slurs
    # can cover multiple pitches, so do not attribute them to the first note.
    pitches = {group[0]._app_index: getattr(group[0], 'adjusted_tone', group[0].tone)
               for group in groups
               if len(group) == 1 and getattr(group[0], '_app_index', -1) >= 0
               and not str(group[0].lyric or '').startswith('+')}
    if sum(p <= 52 for p in pitches.values()) < 2 or sum(p >= 55 for p in pitches.values()) < 2:
        return False

    # Pick one sustained vowel per note, ignoring pauses and breaths even
    # when the pronunciation dictionary marks them as vowels for alignment.
    spans = {}
    for index, _, symbol, start, end in timing:
        if index not in pitches or end - start < 400 or not is_vowel(symbol):
            continue
        if symbol.rsplit('/', 1)[-1].upper() in ('SP', 'AP', 'EP', 'GS', 'SIL', 'PAU', 'BR'):
            continue
        if index not in spans or spans[index][0] < end - start:
            spans[index] = (end - start, (start + end) / 2)

    import numpy as np
    audio = np.asarray(samples)
    low, reference = [], []
    for index, (duration, center) in spans.items():
        # Avoid attacks, final consonants and fades. Bound work on long notes.
        half = min(duration * .30, 400.)
        a = round((center - half) * sample_rate / 1000)
        b = round((center + half) * sample_rate / 1000)
        if a < 0 or b > len(audio) or b <= a:
            continue
        window = audio[a:b]
        power = float(np.mean(window * window, dtype=np.float64))
        if not math.isfinite(power):
            continue
        db = 10 * math.log10(max(power, 1e-12))
        if pitches[index] <= 52:  # E3 and below
            low.append(db)
        elif pitches[index] >= 55 and db >= -35:
            reference.append(db)

    if len(reference) < 2 or len(low) < 2:
        return False
    # Require both a quiet absolute level and a large within-track difference.
    # A single weak syllable or a generally soft performance is inconclusive.
    threshold = min(-42., median(reference) - 14.)
    count = sum(db <= threshold for db in low)
    return count >= 2 and count * 2 > len(low)
