"""Offline voice audition and multi-embedding DiffSinger regressions."""
from types import SimpleNamespace

import numpy as np
import pytest

import engine_formant as f
from diffsinger import session, variance, utils


def test_offline_voices_are_distinct_reproducible_and_synchronized():
    note = dict(startBeat=.5, durBeat=1, pitch=61, lyric='na', vibrato=True)
    tempo = [dict(beat=1, bpm=60)]
    waveforms = []
    for voice in f.VOICES:
        signal, phones = f.render(voice, [note], [], 120, tempo)
        np.testing.assert_array_equal(signal, f.render(voice, [note], [], 120, tempo)[0])
        assert not signal[:f.RATE//4].any()
        assert .025 < np.sqrt(np.mean(signal * signal)) < .3
        assert np.isfinite(signal).all() and np.max(abs(signal)) <= 1
        assert phones[0][3] == 250 and phones[-1][-1] == 1000
        assert len(phones) == 2
        waveforms.append(signal)
    assert len({s.tobytes() for s in waveforms}) == len(f.VOICES) == 3
    with pytest.raises(ValueError):
        f.render('old-singer', [note], [], 120, tempo)


def test_formant_pitch_breath_timing_and_dynamics_are_audible():
    note = dict(startBeat=0, durBeat=1, pitch=62, lyric='la')
    def sample(abbr, value):
        return f.render('fuform:dew', [note], [dict(abbr=abbr, points=[dict(beat=0, value=value)])], 120, [])[0]
    normal, phones = f.render('fuform:dew', [note], [], 120, [])
    assert not sample('DYN', 0).any()
    for abbr in ('PIT', 'BRE', 'GEN'):
        assert not np.allclose(sample(abbr, 80), normal)
    shifted = dict(note, phonemeOverrides=[dict(index=1, offset=25)])
    after, timing = f.render('fuform:dew', [shifted], [], 120, [])
    assert timing[1][3] == phones[1][3] + 25
    assert not np.allclose(after, normal)


def test_variance_uses_singer_embeddings_and_only_declared_channels(monkeypatch, tmp_path):
    cfg = variance.DsVarianceConfig(str(tmp_path), 'ling.onnx', 'variance.onnx', '',
                                    predict_voicing=False)
    singer = object()
    observed = {}
    def session_run(model, feeds, providers, kind, **kw):
        if kind == 'dsvariance':
            observed.update(feeds)
            observed['spk_embed'] = kw['spk_factory']()
        return [np.zeros((1, 10), dtype=np.float32)]
    monkeypatch.setattr(session, 'run_session', session_run)
    monkeypatch.setattr(variance, '_output_names',
                        lambda *a: ['encoder_out'] if a[0].endswith('ling.onnx') else ['breathiness_pred'])
    monkeypatch.setattr(variance, 'frame_tensor_for', lambda actor, frames: (actor, frames))
    monkeypatch.setattr(utils, 'sample_curve', lambda *a: [0.] * 10)
    variance.predict(singer, cfg, SimpleNamespace(pitches=[], tone_shift=[]),
                     [], [10], [1], None, [], 10, 1)
    assert observed['spk_embed'] == (singer, 10)
    assert 'voicing' not in observed and 'energy' not in observed
    assert observed['retake'].shape == (1, 10, 2)
    assert observed['tension'].shape == observed['breathiness'].shape == (1, 10)
