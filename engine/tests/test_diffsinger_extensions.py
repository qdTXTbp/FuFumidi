"""DiffSinger 连音及换气。测试用最小词典与固定时长张量，不依赖任何歌手文件。"""
from pathlib import Path
import sys
from types import SimpleNamespace

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from diffsinger import g2p, phonemizer, pipeline, session, suggest
from diffsinger.config import DsAcousticConfig
from singing.openutau.diffsinger import session as phrases


def note(beat, lyric, pitch=60, length=1):
    return dict(startBeat=beat, durBeat=length, pitch=pitch, lyric=lyric)


@pytest.fixture
def voice(tmp_path, monkeypatch):
    symbols = ('SP', 'AP', 'zh/a', 'zh/i')
    builder = g2p.G2pDictionary.new_builder()
    for symbol in symbols:
        builder.add_symbol(symbol, True)
    builder.add_entry('a', ['zh/a'])
    builder.add_entry('ai', ['zh/a', 'zh/i'])
    dictionary = builder.build()
    singer = SimpleNamespace(
        acoustic=DsAcousticConfig('', '', '', ''),
        dur=SimpleNamespace(frame_ms=10, root=str(tmp_path), use_lang_id=True),
        language_ids={'zh': 1}, phoneme_tokens={s: i for i, s in enumerate(symbols)},
        model=lambda label: label,
    )

    def run(model, feeds, *args, **kwargs):
        if model == 'linguistic':
            assert feeds['word_div'].sum() == feeds['tokens'].size
            return feeds['tokens'], feeds['languages']
        assert model == 'dur'
        return [np.ones_like(feeds['ph_midi'])]

    monkeypatch.setattr(session, 'run_session', run)
    monkeypatch.setattr(session, 'resolve_providers', lambda _: ['CPUExecutionProvider'])
    monkeypatch.setattr(pipeline, 'load_singer', lambda *args: singer)
    monkeypatch.setattr(pipeline, 'load_variance', lambda _: None)
    monkeypatch.setattr(g2p, 'load_ds_g2p', lambda *args: (dictionary, 'zh'))
    monkeypatch.setattr(pipeline, 'load_ds_g2p', g2p.load_ds_g2p)
    return singer


def test_render_keeps_one_vowel_through_pitch_and_tempo_change(voice, tmp_path, monkeypatch):
    captured = []

    def render(singer, phrase, *args, **kwargs):
        captured.append(phrase)
        return np.zeros(88200), 44100

    monkeypatch.setattr(pipeline, '_render', render)
    result = pipeline.render_phrase(dict(
        voicebank=str(tmp_path), bpm=120, device='cpu', tempos=[dict(beat=1, bpm=60)],
        notes=[note(0, 'a'), note(1, '+', 64), note(2, 'AP', length=0.5)]))
    assert not result['warnings']
    phrase, = captured
    assert [(p.phoneme, p._app_index, p.position, p.duration) for p in phrase.phones] == [
        ('zh/a', 0, 0, 960), ('AP', 2, 960, 240)]
    assert phrase.phones[0].end_ms == pytest.approx(1500)
    assert phrase.phones[1].end_ms == pytest.approx(2000)
    assert max(phrase.pitches) >= 6400


@pytest.mark.parametrize('mark', ['+', '+~', '+*'])
def test_cached_path_keeps_leading_parent_and_separate_breath(voice, mark):
    project, track, part = phrases.build_project([
        note(0, 'a'), note(1, mark, 64), note(2, '+', 62), note(3, 'AP')], 120)
    assert phrases.phonemize(part, voice, project, track) == 2
    vowel, breath = part.phonemes
    assert vowel.parent is part.notes[0]
    assert (vowel.phoneme, vowel.duration) == ('zh/a', 1440)
    assert breath.parent is part.notes[3]
    assert (breath.phoneme, breath.position, breath.duration) == ('AP', 1440, 480)
    assert [n.tone for n in part.notes] == [60, 64, 62, 60]


def test_compound_vowel_may_use_an_extra_note(voice):
    project, track, part = phrases.build_project([note(0, 'ai'), note(1, '+')], 120)
    assert phrases.phonemize(part, voice, project, track) == 2
    assert [(p.phoneme, p.position, p.duration) for p in part.phonemes] == [
        ('zh/a', 0, 480), ('zh/i', 480, 480)]
    assert all(p.parent is part.notes[0] for p in part.phonemes)


@pytest.mark.parametrize('mark', ['+', '+~', '+*'])
def test_one_tick_gap_does_not_extend_or_drop_following_word(voice, mark):
    gap = 1 / 480
    project, track, part = phrases.build_project([
        note(0, 'a'), note(1 + gap, mark), note(2 + gap, 'a')], 120)
    assert len(phonemizer.group_extensions(part.notes)) == 3
    assert phrases.phonemize(part, voice, project, track) == 2
    assert [(p.position, p.duration) for p in part.phonemes] == [(0, 480), (961, 480)]


def test_suggest_breath_and_rest_follow_supported_tokens(voice):
    def first(text, tokens):
        return suggest.suggest_lyric(text, 'zh', tokens)[0].text

    assert first('换气', voice.phoneme_tokens) == 'AP'
    assert first('休止', voice.phoneme_tokens) == 'SP'
    assert first('换气', {'SP': 0}) == 'SP'


def test_lyric_preview_does_not_reject_a_short_extension(voice, monkeypatch):
    from singing.adapters import diffsinger as adapter
    from singing.types import RenderContext
    dictionary, _ = g2p.load_ds_g2p()
    monkeypatch.setattr(adapter, '_dictionary', lambda *args: (dictionary, voice.phoneme_tokens))
    ctx = RenderContext(voicebank_dir=voice.dur.root)
    preview = adapter.DiffSingerPhonemizer().phonemize([
        note(0, 'a', length=1 / 16), note(1 / 16, '+', length=15 / 16), note(1, 'AP')], ctx)
    assert not ctx.warnings
    assert [(n.index, n.lyric, [p.phoneme for p in n.phonemes]) for n in preview] == [
        (0, 'a', ['zh/a']), (1, '+', []), (2, 'AP', ['AP'])]
