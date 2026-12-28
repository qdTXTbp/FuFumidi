"""Mandarin pronunciation regressions with a tiny synthetic voice dictionary."""
from importlib.util import find_spec
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from diffsinger.g2p import resolve_symbols
from diffsinger.phonemizer import empty_phoneme_reason, group_extensions, process_part
from singing.openutau import base_chinese
from singing.openutau.g2p.dictionary import G2pDictionary


HANZI = '一二三四五六七八'
PINYIN = ['yi', 'er', 'san', 'si', 'wu', 'liu', 'qi', 'ba']


def groups(lyrics):
    return group_extensions([
        SimpleNamespace(lyric=text, position=i * 480, duration=480, tone=60)
        for i, text in enumerate(lyrics)
    ])


class TestMandarinPronunciation(unittest.TestCase):
    def setUp(self):
        builder = G2pDictionary.new_builder().add_symbol('SP', True)
        self.tokens = {'SP': 0}
        for index, syllable in enumerate(PINYIN, 1):
            token = 'zh/' + syllable
            self.tokens[token] = index
            builder.add_symbol(token, True).add_entry(syllable, [token])
        builder.add_entry('壹', ['zh/yi'])
        self.dictionary = builder.build()

    @unittest.skipUnless(find_spec('pypinyin'), 'pypinyin is not installed')
    def test_eight_hanzi_resolve_in_order(self):
        for character, syllable in zip(HANZI, PINYIN):
            phones, rejected = resolve_symbols(self.dictionary, self.tokens, character, None, 'zh')
            self.assertEqual(phones, ['zh/' + syllable])
            self.assertFalse(rejected)

    def test_missing_pinyin_reports_dependency_before_duration_models(self):
        singer = SimpleNamespace(dur=SimpleNamespace(frame_ms=10), phoneme_tokens=self.tokens)
        notes = groups(HANZI)
        with patch.object(base_chinese, '_PINYIN_MODULE', False):
            # No timing axis, provider, or model is needed for a wholly unknown phrase.
            self.assertEqual(process_part(singer, notes, None, self.dictionary, 'zh', None), [])
            reason = empty_phoneme_reason(notes, 'zh')
            self.assertIn('pypinyin', reason)
            self.assertNotIn('填写歌词', reason)
            self.assertNotIn(HANZI, reason)

    def test_without_pinyin_direct_lyrics_hints_and_hanzi_entries_still_work(self):
        with patch.object(base_chinese, '_PINYIN_MODULE', False):
            for lyric, hint in [('yi', None), ('一', 'zh/yi'), ('壹', None)]:
                self.assertEqual(resolve_symbols(self.dictionary, self.tokens, lyric, hint, 'zh'),
                                 (['zh/yi'], []))

    def test_empty_lyrics_and_unknown_dictionary_entries_are_distinct(self):
        with patch.object(base_chinese, '_PINYIN_MODULE', False):
            for lyrics in [[], [''], [' ', '+'], ['+~', '+*']]:
                self.assertIn('填写歌词', empty_phoneme_reason(groups(lyrics), 'zh'))
            self.assertIn('词典', empty_phoneme_reason(groups(['xyz']), 'zh'))
            self.assertIn('词典', empty_phoneme_reason(groups(['一']), 'ja'))
        with patch.object(base_chinese, '_PINYIN_MODULE', object()):
            self.assertIn('词典', empty_phoneme_reason(groups(['九']), 'zh'))
