"""Compare the fast dictionary reader with the ordinary safe loader."""
from io import StringIO
from pathlib import Path
import sys

import pytest
import yaml

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from diffsinger import g2p


DICTIONARY = """symbols:
- symbol: zh/a
  type: vowel
- symbol: zh/y
  type: semivowel
entries:
- grapheme: a
  phonemes: [zh/a]
- grapheme: '呀'
  phonemes:
  - zh/y
  - zh/a
- grapheme: 'on'
  phonemes: [zh/a, missing]
"""


def test_stream_preserves_dictionary_semantics():
    if not hasattr(yaml, 'CSafeLoader'):
        pytest.skip('LibYAML unavailable')
    streamed, count = g2p._stream_dictionary(StringIO(DICTIONARY))
    expected, normal_count = g2p._read_yaml_dictionary(StringIO(DICTIONARY), len(DICTIONARY))
    assert count == normal_count == 3
    a, b = streamed.build(), expected.build()
    for key in ('a', '呀', 'on', 'unknown'):
        assert a.query(key) == b.query(key)
    assert a.is_vowel('zh/a') and a.is_glide('zh/y')


def test_no_libyaml_and_aliases_use_safe_fallback(monkeypatch):
    body = DICTIONARY.replace('[zh/a]', '&a [zh/a]').replace('[zh/a, missing]', '*a')
    for plain_python in (False, True):
        if plain_python:
            monkeypatch.delattr(yaml, 'CSafeLoader', raising=False)
        result, count = g2p._read_yaml_dictionary(StringIO(body), 2 ** 20)
        assert count == 3 and result.build().query('on') == ['zh/a']
        tagged = DICTIONARY.replace('zh/a, missing', '!!python/tuple []')
        with pytest.raises(yaml.YAMLError):
            g2p._read_yaml_dictionary(StringIO(tagged), 2 ** 20)


def test_inspect_and_render_share_one_parse_and_notice_replacement(tmp_path, monkeypatch):
    path = tmp_path / 'dsdict-zh.yaml'
    path.write_text(DICTIONARY, encoding='utf8')
    reads = []
    parse = g2p._read_yaml_dictionary

    def recorded(stream, size):
        reads.append(stream.name)
        return parse(stream, size)

    monkeypatch.setattr(g2p, '_read_yaml_dictionary', recorded)
    first, name, count = g2p.load_ds_g2p_info(tmp_path, 'zh')
    second, _ = g2p.load_ds_g2p(tmp_path, 'zh')
    assert first is second and len(reads) == 1
    assert (name, count) == ('dsdict-zh.yaml', 3)
    assert first.is_vowel('AP') and first.is_vowel('SP')
    path.write_text(DICTIONARY + '- grapheme: ya\n  phonemes: [zh/y, zh/a]\n', encoding='utf8')
    replaced, _, count = g2p.load_ds_g2p_info(tmp_path, 'zh')
    assert count == 4 and len(reads) == 2 and replaced.query('ya') == ['zh/y', 'zh/a']


def test_txt_count_uses_actual_nonempty_entries(tmp_path):
    (tmp_path / 'dictionary-zh.txt').write_text('a\ta\ncomment\nx\t\n', encoding='utf8')
    warnings = []
    dictionary, name, count = g2p.load_ds_g2p_info(tmp_path, 'zh', warnings)
    assert (name, count) == ('dictionary-zh.txt', 1)
    assert dictionary.query('a') == ['a']
    assert warnings

def test_inspect_unprefixed_english_and_chinese_priority(tmp_path):
    en = DICTIONARY.replace('zh/', '')
    (tmp_path / 'dsdict-en.yaml').write_text(en, encoding='utf-8')
    inspect = g2p.inspect_ds_dictionary
    assert inspect(tmp_path, [], []) == (['en'], 'dsdict-en.yaml', 3)
    # A stray phone prefix cannot make a missing dictionary selectable.
    assert inspect(tmp_path, ['en', 'zh'], []) == (['en'], 'dsdict-en.yaml', 3)
    (tmp_path / 'dsdict-zh.yaml').write_text(DICTIONARY, encoding='utf-8')
    assert inspect(tmp_path, ['en', 'zh'], []) == (['zh', 'en'], 'dsdict-zh.yaml', 3)


def test_inspect_shared_and_legacy_dictionary(tmp_path):
    inspect = g2p.inspect_ds_dictionary
    with pytest.raises(g2p.RenderError):
        inspect(tmp_path, [], [])
    (tmp_path / 'dictionary-ja.txt').write_text('あ\ta\n', encoding='utf-8')
    warnings = []
    assert inspect(tmp_path, [], warnings) == (['ja'], 'dictionary-ja.txt', 1)
    assert len(warnings) == 1
    (tmp_path / 'dsdict.yaml').write_text(DICTIONARY, encoding='utf-8')
    assert inspect(tmp_path, ['en', 'zh'], []) == (['zh', 'en'], 'dsdict.yaml', 3)
