"""Offline, deterministic pipeline tests. Only trained model calls are simulated."""
import sys
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from diffsinger import phrase_preview as cache, pipeline, session
from diffsinger.config import DsAcousticConfig, DsVocoderConfig
from diffsinger.phonemizer import UPhoneme, _finalize_durations


@pytest.fixture
def song(tmp_path, monkeypatch):
    cache.clear_preview_cache()
    monkeypatch.setenv('FUFUMIDI_DS_SESSION_CACHE', '1')
    singer = SimpleNamespace(
        dur=SimpleNamespace(root=str(tmp_path)), cache_revision='1',
        acoustic=DsAcousticConfig('', '', '', ''), vocoder=DsVocoderConfig(''),
        phoneme_tokens={'a': 1, 'SP': 0}, model=lambda label: label)
    calls = []
    cfg = dict(voicebank=str(tmp_path), bpm=120, device='cpu', phrase_preview=True,
               tempos=[dict(beat=3, bpm=75), dict(beat=5.5, bpm=123)],
               notes=[dict(startBeat=b, durBeat=1, lyric='a', pitch=p)
                      for b, p in [(1, 60), (4, 64), (7, 68)]])

    def phones(_, grouped, axis, *args):
        result = [UPhoneme(n.position, 'a', _app_index=n._app_index, index=0,
                           _note_end_tick=n.position+n.duration) for n, in grouped]
        _finalize_durations(result, axis)
        return result

    def inference(model, feeds, *args, **kwargs):
        if model == 'acoustic':
            calls.append(feeds)
            # Preserve per-frame f0 over voiced intervals, zero out SP.
            mask = np.repeat(feeds['tokens'][0], feeds['durations'][0])
            return [(feeds['f0'] * mask / 1000)[:, :, None]]
        assert model == 'vocoder'
        return [np.repeat(feeds['mel'][:, :, 0], singer.vocoder.hop_size, axis=1)]

    monkeypatch.setattr(session, 'resolve_providers', lambda _: ['CPUExecutionProvider'])
    monkeypatch.setattr(session, 'run_session', inference)
    monkeypatch.setattr(pipeline, 'load_singer', lambda *args: singer)
    monkeypatch.setattr(pipeline, 'load_variance', lambda _: None)
    monkeypatch.setattr(pipeline, 'load_ds_g2p', lambda *args: (None, 'stub'))
    monkeypatch.setattr(pipeline, 'process_part', phones)
    yield cfg, calls, singer
    cache.clear_preview_cache()


def test_full_and_cached_tempo_boundaries(song):
    cfg, calls, _ = song
    preview = pipeline.render_phrase(cfg)
    assert preview['phrase_stats']['rendered'] == 3
    full = pipeline.render_phrase(dict(cfg, full=True))
    assert 'phrase_stats' not in full
    assert len(calls) == 4
    assert len(full['phoneme_timing']) == 3
    assert preview['phoneme_timing'] == full['phoneme_timing']
    np.testing.assert_array_equal(preview['wav'], full['wav'])
    preview['wav'][:] = 0
    replay = pipeline.render_phrase(cfg)
    assert replay['phrase_stats']['reused'] == 3
    np.testing.assert_array_equal(replay['wav'], full['wav'])
    assert len(calls) == 4


def test_late_pitch_and_tempo_changes(song):
    cfg, calls, _ = song
    pipeline.render_phrase(cfg)
    cfg['notes'][-1]['pitch'] += 3
    # build_pitches extends the next tone back over the preceding silence.
    # The middle window's release padding therefore changes as well.
    changed = pipeline.render_phrase(cfg)
    assert changed['phrase_stats']['reused'] == 1
    assert len(calls) == 5
    np.testing.assert_array_equal(changed['wav'], pipeline.render_phrase(dict(cfg, full=True))['wav'])
    cfg['tempos'][-1]['bpm'] = 99
    result = pipeline.render_phrase(cfg)
    assert result['phrase_stats']['reused'] >= 1
    full = pipeline.render_phrase(dict(cfg, full=True))
    np.testing.assert_array_equal(result['wav'], full['wav'])
    assert result['phoneme_timing'] == full['phoneme_timing']


def test_editor_expressions_reach_acoustic_inputs_and_invalidate_cached_phrases(song):
    cfg, _, _ = song
    base = pipeline.render_phrase(cfg)
    cfg['notes'][0].update(pitchOffset=-50, vibrato=True, vibDepth=31, vibFreq=4)
    changed = pipeline.render_phrase(cfg)
    assert changed['phrase_stats']['rendered'] == 1
    assert not np.array_equal(base['wav'], changed['wav'])
    full = pipeline.render_phrase(dict(cfg, full=True))
    np.testing.assert_array_equal(changed['wav'], full['wav'])
    assert full['phoneme_timing'] == base['phoneme_timing']
    cfg['notes'][0]['vibDepth'] = 0
    assert pipeline.render_phrase(cfg)['phrase_stats']['rendered'] == 1


def test_raw_parameter_skips_only_output_protection(song, monkeypatch):
    cfg, _, _ = song
    monkeypatch.setattr(pipeline, '_protect_output', lambda signal, sr: signal * .5)
    normal = pipeline.render_phrase(cfg)
    raw = pipeline.render_phrase(dict(cfg, raw_output=True))
    assert raw['phrase_stats']['reused'] == 3
    assert normal['phoneme_timing'] == raw['phoneme_timing']
    np.testing.assert_array_equal(normal['wav'] * 2, raw['wav'])


def test_singer_and_session_invalidation(song):
    cfg, _, singer = song
    pipeline.render_phrase(cfg)
    for key, val in [('speaker', 'second'), ('language', 'ja'), ('steps', 9)]:
        cfg[key] = val
        assert pipeline.render_phrase(cfg)['phrase_stats']['reused'] == 0
    singer.cache_revision = '2'
    assert pipeline.render_phrase(cfg)['phrase_stats']['reused'] == 0
    session.clear_session_cache()
    assert pipeline.render_phrase(cfg)['phrase_stats']['reused'] == 0


def test_no_cut_on_short_pause_or_selection(song):
    cfg, calls, _ = song
    assert 'phrase_stats' not in pipeline.render_phrase(dict(cfg, start_beat=1, end_beat=4))
    cfg['notes'] = cfg['notes'][:2]
    cfg['notes'][1]['startBeat'] = 2.99
    assert 'phrase_stats' not in pipeline.render_phrase(cfg)
    assert len(calls) == 2


def test_preview_fallback_never_moves_progress_backwards(song, monkeypatch):
    cfg, _, _ = song
    normal = pipeline._render

    def reject_late(*args, **kwargs):
        if kwargs.get('preview_layout') and kwargs['progress_range'][0] > 55:
            raise RuntimeError('synthetic failure')
        return normal(*args, **kwargs)

    monkeypatch.setattr(pipeline, '_render', reject_late)
    progress = []
    result = pipeline.render_phrase(cfg, on_progress=lambda n, message: progress.append(n))
    assert result['ok'] and 'phrase_stats' not in result and result['warnings']
    assert progress == sorted(progress) and progress[-1] == 100


def test_bad_window_cannot_poison_following_preview(song, monkeypatch):
    cfg, _, _ = song
    normal = pipeline._render

    def broken(*args, **kwargs):
        block, sr = normal(*args, **kwargs)
        if kwargs.get('preview_layout'):
            block[0] = np.nan
        return block, sr

    monkeypatch.setattr(pipeline, '_render', broken)
    result = pipeline.render_phrase(cfg)
    assert 'phrase_stats' not in result and np.isfinite(result['wav']).all()
    monkeypatch.setattr(pipeline, '_render', normal)
    assert pipeline.render_phrase(cfg)['phrase_stats']['reused'] == 0


def test_lru_limits(monkeypatch):
    cache.clear_preview_cache()
    monkeypatch.setattr(cache, '_CACHE_BYTES', 128)
    monkeypatch.setattr(cache, '_CACHE_ENTRIES', 2)
    for key in range(2):
        cache._remember(key, np.ones(8, np.float32))
    assert not cache._lookup(0).flags.writeable
    cache._remember(2, np.ones(8, np.float32))
    assert list(cache._cache) == [0, 2]
    cache._remember(3, np.ones(9, np.float32))
    assert cache._lookup(3) is None
    cache.clear_preview_cache()
