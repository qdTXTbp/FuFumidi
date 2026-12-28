"""A voicebank may give identical phonemes different IDs in every model."""
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from diffsinger import RenderError
from diffsinger.config import DsAcousticConfig, DsDurConfig
from diffsinger.pitch_edit import DsPitchConfig
from diffsinger.renderer import Phrase, build_acoustic_inputs
from diffsinger.variance import DsVarianceConfig
from diffsinger.voicebank import load_phoneme_tokens, stage_tokens


class TestStageTokens(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name)
        self.acoustic = DsAcousticConfig(str(root), '', '', 'tokens.json', use_lang_id=True)
        self.duration = DsDurConfig(str(root / 'dsdur'), '', '', 'tokens.json')
        self.variance = DsVarianceConfig(str(root / 'dsvariance'), '', '', 'tokens.json')
        self.pitch = DsPitchConfig(str(root / 'dspitch'), '', '', 'tokens.txt')
        self.segments = [('SP', 80, -1), ('zh/y', 50, 0), ('zh/i', 200, 1), ('SP', 80, -1)]
        for config, ids in [(self.duration, [1, 2, 3]), (self.acoustic, [4, 20, 6]),
                            (self.variance, [5, 11, 8])]:
            folder = Path(config.root)
            folder.mkdir(exist_ok=True)
            (folder / config.phonemes).write_text(
                json.dumps(dict(zip(['SP', 'zh/y', 'zh/i'], ids))), encoding='utf-8')
        Path(self.pitch.root).mkdir()
        (Path(self.pitch.root) / self.pitch.phonemes).write_text('zh/i\nSP\nzh/y\n', encoding='utf-8-sig')
        self.fallback = load_phoneme_tokens(self.duration)

    def test_symbols_resolve_per_stage_including_padding_and_zero_index(self):
        for cfg, expected in [(self.duration, [1, 2, 3, 1]), (self.acoustic, [4, 20, 6, 4]),
                              (self.variance, [5, 11, 8, 5]), (self.pitch, [1, 2, 0, 1])]:
            self.assertEqual(stage_tokens(cfg, self.segments, self.fallback), expected)

    def test_acoustic_feeds_keep_pitches_and_languages_while_remapping_tokens(self):
        singer = SimpleNamespace(acoustic=self.acoustic, phoneme_tokens=self.fallback,
                                 acoustic_language_ids={'zh': 3},
                                 vocoder=SimpleNamespace(frame_ms=10, pitch_controllable=True))
        axis = SimpleNamespace(ms_pos_to_tick_pos=lambda ms: ms)
        phrase = Phrase(axis, 0, 0, 0, 0, 250, pitches=[6900.0])
        feeds, _ = build_acoustic_inputs(singer, phrase, self.segments, [8, 5, 20, 8], .6, 10)
        self.assertEqual(feeds['tokens'].tolist(), [[4, 20, 6, 4]])
        self.assertEqual(feeds['languages'].tolist(), [[0, 3, 3, 0]])
        self.assertEqual(feeds['f0'].tolist(), [[440.0] * 41])

    def test_explicit_broken_table_does_not_silently_use_duration_ids(self):
        table = Path(self.variance.root) / self.variance.phonemes
        table.write_text('{"SP": 0}', encoding='utf-8')
        with self.assertRaisesRegex(RenderError, 'zh/y'):
            stage_tokens(self.variance, self.segments, self.fallback)
        table.unlink()
        with self.assertRaises(RenderError):
            stage_tokens(self.variance, self.segments, self.fallback)
        self.variance.phonemes = ''
        self.assertEqual(stage_tokens(self.variance, self.segments, self.fallback), [1, 2, 3, 1])

    def test_replacing_a_vocabulary_invalidates_only_its_cached_table(self):
        self.assertEqual(stage_tokens(self.acoustic, self.segments, self.fallback), [4, 20, 6, 4])
        table = Path(self.acoustic.root) / self.acoustic.phonemes
        table.write_text('{"SP":4,"zh/y":3,"zh/i":9}', encoding='utf-8')
        self.assertEqual(stage_tokens(self.acoustic, self.segments, self.fallback), [4, 3, 9, 4])
        self.assertEqual(stage_tokens(self.duration, self.segments, self.fallback), [1, 2, 3, 1])
