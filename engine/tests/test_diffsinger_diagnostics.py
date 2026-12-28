"""Weak-register advice uses only synthetic level windows. No models or clips."""
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from diffsinger.diagnostics import weak_low_notes


def take(levels, tones=None):
    # 1 kHz lets the timing rows use integer milliseconds as sample offsets.
    tones = tones or [48, 50, 52, 53, 55, 57, 59, 60][:len(levels)]
    audio = np.zeros(len(levels) * 1000, dtype=np.float32)
    timing, groups = [], []
    for i, (db, tone) in enumerate(zip(levels, tones)):
        groups.append([SimpleNamespace(tone=tone, _app_index=i, lyric='a')])
        start = i * 1000
        audio[start:start + 800] = 10 ** (db / 20)
        timing.append([i, 0, 'zh/a', start, start + 800])
    audio.flags.writeable = False
    return audio, 1000, timing, groups, lambda symbol: symbol != 'zh/s'


class TestLowNotes(unittest.TestCase):
    def test_quiet_low_vowels_in_an_otherwise_healthy_take(self):
        case = take([-53.5, -45.6, -32.6, -32, -31, -26.3, -26.8, -26.3])
        before = case[0].copy()
        case[3].reverse()  # original note IDs survive a score re-sort
        self.assertTrue(weak_low_notes(*case))
        np.testing.assert_array_equal(before, case[0])
        high = take([-28, -28.9, -24.8, -23.8, -23.5, -22.4, -20.3, -20.5],
                    [60, 62, 64, 65, 67, 69, 71, 72])
        self.assertFalse(weak_low_notes(*high))

    def test_quiet_take_single_weak_note_or_lack_of_reference_is_inconclusive(self):
        for levels in ([-52, -50, -47, -46], [-53, -32, -26, -30],
                       [-52, -50, -26, -49], [-43, -44, -33, -33],
                       [-34, -35, -17, -16]):
            with self.subTest(levels=levels):
                self.assertFalse(weak_low_notes(*take(levels, [48, 50, 57, 59])))
        self.assertFalse(weak_low_notes(*take([-54, -50, -30, -29, -30, -24, -25],
                                             [48, 49, 50, 51, 52, 55, 57])))

    def test_skip_breath_silence_short_vowel_consonant_and_slur(self):
        for symbol in ('AP', 'SP', 'zh/s', 'br', 'zh/SIL'):
            case = take([-56, -49, -24, -25], [48, 50, 57, 59])
            case[2][0][2] = symbol
            self.assertFalse(weak_low_notes(*case), symbol)
        case = take([-56, -49, -24, -25], [48, 50, 57, 59])
        case[2][0][4] = 340
        self.assertFalse(weak_low_notes(*case))
        case[2][0][4] = 800
        case[3][0].append(SimpleNamespace(lyric='+', tone=60))
        self.assertFalse(weak_low_notes(*case))

    def test_multiple_phones_cannot_count_as_two_notes(self):
        case = take([-52, -50, -25, -26], [48, 50, 57, 59])
        case[2][0][0] = 1
        self.assertFalse(weak_low_notes(*case))
        case[2].clear()
        self.assertFalse(weak_low_notes(*case))

    def test_partial_timing_metadata_never_blocks_output(self):
        case = take([-52, -50, -25, -26], [48, 50, 57, 59])
        case[2].append([4, 1, 'zh/a'])
        self.assertFalse(weak_low_notes(*case))
