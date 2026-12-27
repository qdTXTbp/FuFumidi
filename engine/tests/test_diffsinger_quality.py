"""No voicebank or music. Exercise score expressions and numeric signal edges."""
from pathlib import Path
import sys
import wave

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from diffsinger import pipeline, renderer
from diffsinger.phonemizer import UPhoneme, _apply_offsets, _finalize_durations


def pitches(**params):
    note = dict(startBeat=0, durBeat=1, pitch=62, lyric='la')
    note.update(params)
    axis, project = pipeline._make_axis({'bpm': 60}, [note])
    return np.asarray(renderer.build_pitches(project.parts[0].notes, axis, 0, 0, 0))


def test_low_note_and_signed_offsets_are_not_falsy():
    np.testing.assert_allclose(pitches(pitch=0), 0)
    np.testing.assert_allclose(pitches(pitch=1, pitchOffset=-100), 0)
    np.testing.assert_allclose(pitches(pitchOffset=-50), 6150)
    np.testing.assert_allclose(pitches(pitchOffset=35), 6235)


@pytest.mark.parametrize('muted', [{'vibrato': False}, {'vibFreq': 0}, {'vibDepth': 0}])
def test_zero_really_disables_vibrato(muted):
    options = dict(vibrato=True, vibDepth=31, vibFreq=4)
    options.update(muted)
    np.testing.assert_allclose(pitches(**options), 6200)


def test_vibrato_is_in_cents_and_hz_and_fades_are_relative_to_duration():
    opts = dict(vibrato=True, vibDepth=35, vibFreq=4, pitchOffset=-50)
    curve = pitches(**opts)
    assert curve.max() == pytest.approx(6185)
    assert curve.min() == pytest.approx(6115)
    assert curve[6] == pytest.approx(6185)
    assert curve[30] == pytest.approx(6185)
    faded = pitches(vibFade=.25, **opts)
    np.testing.assert_allclose(faded, pitches(vibFade=25, **opts))
    np.testing.assert_allclose(faded, pitches(vibIn=25, vibOut=25, **opts))
    assert faded[6] == pytest.approx(6150 + 35 * .25)
    assert faded[90] == pytest.approx(6150 - 35 * .25)
    assert pitches(vibShift=25, vibDrift=-20, **opts)[0] == pytest.approx(6150 + 28)
    assert pitches(vibrato=True, vibDepth=1, vibFreq=1)[24] == pytest.approx(6201)


def test_tempo_change_in_a_held_syllable_keeps_physical_frequency():
    note = dict(startBeat=0, durBeat=2, pitch=62, lyric='la', vibrato=True, vibDepth=35, vibFreq=4)
    axis, project = pipeline._make_axis({'bpm': 60, 'tempos': [{'beat': 1, 'bpm': 120}]}, [note])
    values = renderer.build_pitches(project.parts[0].notes, axis, 0, 0, 0)
    # A quarter cycle is 30 ticks at 60 BPM and 60 ticks after doubling it.
    assert values[6] == pytest.approx(6235)
    assert values[96 + 12] == pytest.approx(6235)


def test_offset_zero_index_survives_sort_crosses_tempo_and_cannot_reverse_a_phone():
    axis, project = pipeline._make_axis(
        {'bpm': 60, 'tempos': [{'beat': 1, 'bpm': 120}]},
        [dict(startBeat=1, durBeat=1, pitch=62, lyric='la',
              phonemeOverrides=[{'index': 0, 'offset': 100}, {'index': 1, 'offset': -1900}]),
         dict(startBeat=0, durBeat=1, pitch=62, lyric='la')])
    notes = project.parts[0].notes
    assert notes[-1]._app_index == 0
    offsets = {n._app_index: n._app_offsets_ms for n in notes}
    phones = [UPhoneme(0, 'a', _app_index=1, index=0, _note_end_tick=480),
              UPhoneme(456, 'l', _app_index=0, index=0, _note_end_tick=960),
              UPhoneme(600, 'a', _app_index=0, index=1, _note_end_tick=960)]
    _apply_offsets(phones, offsets, axis)
    _finalize_durations(phones, axis)
    assert phones[1].position_ms == pytest.approx(1050)
    assert phones[0].end_ms == pytest.approx(1000)
    assert phones[1].end_ms == phones[2].position_ms
    assert all(p.duration_ms > 0 for p in phones)


def test_click_guard_is_local_and_does_not_mutate_cache():
    raw = np.linspace(.20, -.10, 44100, dtype=np.float32)
    raw.flags.writeable = False
    out = pipeline._protect_output(raw, 44100)
    assert out[0] == out[-1] == 0
    assert raw[0] == pytest.approx(.2)
    assert len(out) == len(raw) and out.dtype == raw.dtype
    np.testing.assert_array_equal(out[88:-88], raw[88:-88])
    assert pipeline._protect_output(out, 44100) is out
    with pytest.raises(pipeline.RenderError):
        pipeline._protect_output([0, np.nan, 0], 44100)


def test_clip_protection_preserves_level_ratios_and_pcm_format(tmp_path):
    samples = np.array([0, -1.6, .8, 0, 1.2, -.4, 0])
    safe = pipeline._protect_output(samples, 48000)
    np.testing.assert_allclose(safe, samples * (.98 / 1.6))
    assert np.max(np.abs(safe)) == pytest.approx(.98)
    path = tmp_path / 'levels.wav'
    pipeline.write_wav(path, safe, 48000)
    with wave.open(str(path), 'rb') as w:
        assert (w.getnchannels(), w.getsampwidth(), w.getframerate()) == (1, 2, 48000)
        assert w.getnframes() == len(samples)
        assert np.abs(np.frombuffer(w.readframes(len(samples)), '<i2')).max() == int(.98 * 32767)
