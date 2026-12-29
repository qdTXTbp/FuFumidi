"""Regression checks for OpenVPI exports used by the local Studio."""
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
from diffsinger import RenderError
from diffsinger.pipeline import _make_axis, _pitch_language
from diffsinger.utils import padded_word_div_and_dur


def phrase_for(*symbols):
    phones = [
        SimpleNamespace(phoneme=token, duration_ms=50., position_ms=i*50., end_ms=(i+1)*50.)
        for i, token in enumerate(symbols)
    ]
    return SimpleNamespace(phones=phones)


class PitchRegression(unittest.TestCase):
    def test_single_vowel_keeps_all_frames(self):
        durations = [8, 44, 8]
        div, frames = padded_word_div_and_dur(phrase_for('a'), durations, {'a'}.__contains__,
                                              1000*512/44100, 8, 8)
        self.assertEqual(div, [1, 1, 1])
        self.assertEqual(frames, durations)
        self.assertEqual(durations, [8, 44, 8])
        self.assertEqual(sum(frames), 60)

    def test_gap_and_consonants_do_not_drop_tokens(self):
        phrase = phrase_for('k', 'a', 't', 'i')
        phrase.phones[-1].position_ms += 50.
        phrase.phones[-1].end_ms += 50.
        durations = (8, 3, 11, 2, 4, 6, 8)
        div, frames = padded_word_div_and_dur(phrase, durations, {'a', 'i'}.__contains__, 10, 8, 8)
        self.assertEqual(div, [2, 3, 1, 1])
        self.assertEqual(frames, [11, 17, 6, 8])
        self.assertEqual(sum(frames), sum(durations))
        with self.assertRaises(ValueError):
            padded_word_div_and_dur(phrase, durations[:-1], bool, 10, 8, 8)
        self.assertEqual(padded_word_div_and_dur(phrase_for('k'), (8, 9, 8), lambda _: False,
                                                10, 8, 8), ([1, 1, 1], [8, 9, 8]))

    def test_cross_tempo_boundaries(self):
        _, project = _make_axis({'bpm': 120., 'tempos': [{'beat': 1., 'bpm': 60.}]},
                                [{'startBeat': .5, 'durBeat': 1., 'tone': 60}])
        note = project.parts[0].notes[0]
        self.assertAlmostEqual(note.position_ms, 250.)
        self.assertAlmostEqual(note.end_ms, 1000.)
        self.assertAlmostEqual(note.duration_ms, 750.)

    def test_legacy_language_and_explicit_choice(self):
        with tempfile.TemporaryDirectory() as path:
            singer = SimpleNamespace(dur=SimpleNamespace(root=path), language_ids={})
            self.assertEqual(_pitch_language(singer), 'zh')
            (Path(path)/'dsdict-en.yaml').touch()
            (Path(path)/'dictionary-en.txt').touch()
            self.assertEqual(_pitch_language(singer), 'en')
            (Path(path)/'dsdict-zh.yaml').touch()
            self.assertEqual(_pitch_language(singer), 'zh')
            self.assertEqual(_pitch_language(singer, 'ja'), 'ja')
            with self.assertRaises(RenderError):
                _pitch_language(singer, '../arbitrary')


if __name__ == '__main__':
    unittest.main()
