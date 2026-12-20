import os
import sys
from pathlib import Path

import numpy as np
import pretty_midi as pm
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from engine_basic import _apply_basic_post, _quiet_split, _segment_predict_midi


def test_seams_with_reordered_pitch_bend_tracks(tmp_path):
    source = tmp_path / 's.wav'
    sf.write(source, np.zeros((38000, 2)), 1000)
    windows = []

    def predict(path):
        info = sf.info(path)
        assert info.channels == 1
        windows.append((path, info.frames))
        i = len(windows) - 1
        out = pm.PrettyMIDI()
        for pitch in ([60, 64] if not i else [64, 60]):
            voice = pm.Instrument(4)
            if not i:
                voice.notes.append(pm.Note(80, pitch, 18, 20))
                voice.pitch_bends.append(pm.PitchBend(pitch, 19.6))
            else:
                voice.notes.extend([pm.Note(80, pitch, 0, 2), pm.Note(90, pitch, 3, 4)])
                voice.pitch_bends.append(pm.PitchBend(pitch, 1))
            out.instruments.append(voice)
        return None, out, None

    song = _segment_predict_midi(source, 20, predict, midi_tempo=87, multiple_pitch_bends=True)
    assert [n for _, n in windows] == [20000, 18500]
    assert len(set(p for p, _ in windows)) == 1
    assert not os.path.exists(windows[0][0])
    assert np.isclose(song.get_tempo_changes()[1][0], 87)
    assert len(song.instruments) == 2
    for inst in song.instruments:
        pitch = inst.notes[0].pitch
        assert [(n.pitch, n.start, n.end) for n in inst.notes] == [(pitch, 18, 21.5), (pitch, 22.5, 23.5)]
        assert [(b.pitch, b.time) for b in inst.pitch_bends] == [(pitch, 19.6), (pitch, 20.5)]


def test_short_file_stays_in_original_prediction_path(tmp_path):
    source = tmp_path / 's.wav'
    sf.write(source, np.zeros(1000), 1000)
    assert _segment_predict_midi(source, 20, None) is None


def _join_windows(tmp_path, *windows):
    source = tmp_path / 'boundaries.wav'
    sf.write(source, np.zeros((len(windows)*19500 - 1000,)), 1000)
    windows = iter(windows)

    def predict(path):
        out = pm.PrettyMIDI()
        voice = pm.Instrument(0)
        voice.notes.extend(pm.Note(80, p, s, e) for p, s, e in next(windows))
        out.instruments.append(voice)
        return None, out, []

    song = _segment_predict_midi(source, 20, predict)
    return [(n.pitch, round(n.start, 4), round(n.end, 4)) for tr in song.instruments for n in tr.notes]


def test_note_detected_on_opposite_sides_of_seam_is_kept_once(tmp_path):
    # The same attack is just outside both core intervals.
    assert _join_windows(tmp_path, [(60, 19.754, 19.89)], [(60, .232, 1.08)]) == [
        (60, 19.732, 20.58)]


def test_onset_drift_does_not_create_a_micro_note(tmp_path):
    assert _join_windows(tmp_path, [(64, 19.73, 19.881)], [(64, .267, 1.08)]) == [
        (64, 19.73, 20.58)]


def test_right_window_resolves_two_same_pitch_attacks(tmp_path):
    first = [(65, 18.742, 19.893)]
    second = [(65, .012, .197), (65, .209, .882)]
    assert _join_windows(tmp_path, first, second) == [
        (65, 18.742, 19.709), (65, 19.709, 20.382)]


def test_continuation_survives_early_cutoff_and_multiple_seams(tmp_path):
    assert _join_windows(tmp_path, [(60, 5, 19.73)], [(60, .012, 19.89)], [(60, 0, 5)]) == [
        (60, 5, 44)]


def test_previous_core_keeps_sole_ownership_of_old_notes(tmp_path):
    assert _join_windows(tmp_path, [(60, 15, 19.63)], [(60, .01, .2), (62, .15, 1)]) == [
        (60, 15, 19.63), (62, 19.65, 20.5)]


def test_no_extra_attack_when_both_windows_saw_the_pair(tmp_path):
    assert _join_windows(tmp_path, [(60, 18, 19.7), (60, 19.7, 19.9)],
                         [(60, .01, .195), (60, .21, .9)]) == [
        (60, 18, 19.7), (60, 19.7, 20.4)]


def test_quiet_split_leaves_soft_sustains_and_short_gaps_alone():
    signal = np.full(500, .2)
    for gap, level in [(70, 0), (100, .0002)]:
        signal[:] = .2
        signal[100:100+gap] = level
        assert _quiet_split(signal, 1000) is None
    signal[:400] = 0
    assert _quiet_split(signal, 1000) is None
    assert _quiet_split(signal[::-1], 1000) is None
    signal[0:50] = .2
    signal[130:210] = .2
    assert _quiet_split(signal, 1000) == 305


def test_clear_rest_separates_attacks_without_moving_the_timeline(tmp_path):
    source = tmp_path / 'rest.wav'
    audio = np.ones(38000, dtype=np.float32) * .25
    audio[19600:19740] = 0
    sf.write(source, audio, 1000)
    windows = []

    def predict(path):
        samples, _ = sf.read(path)
        windows.append(samples)
        out = pm.PrettyMIDI()
        voice = pm.Instrument(0)
        if len(windows) == 1:
            voice.notes.append(pm.Note(80, 64, 18, 19.64))
        else:
            voice.notes.append(pm.Note(90, 64, .24, 2))
        out.instruments.append(voice)
        return None, out, []

    song = _segment_predict_midi(source, 20, predict)
    assert len(windows) == 2
    assert np.all(windows[0][19600:] == 0) and np.all(windows[1][:240] == 0)
    assert np.array_equal(sf.read(source)[0], audio)
    assert [(n.start, n.end) for n in song.instruments[0].notes] == [(18, 19.64), (19.74, 21.5)]


def _post_pair(tmp_path, rest, *, attack=False, start=1, **params):
    source = tmp_path / 'same-pitch.wav'
    audio = np.full(2000, .2, dtype=np.float32)
    audio[rest[0]:rest[1]] = 0
    sf.write(source, audio, 1000)
    song = pm.PrettyMIDI()
    voice = pm.Instrument(0)
    voice.notes = [pm.Note(80, 62, .1, 1), pm.Note(90, 62, start, 1.9)]
    voice.notes[1]._basic_attack = attack
    song.instruments.append(voice)
    _apply_basic_post(song, source, params, None)
    return [(n.start, n.end) for n in voice.notes]


def test_basic_strong_repeat_preserves_real_release_and_custom_settings(tmp_path):
    assert _post_pair(tmp_path, (0, 0), attack=True) == [(.1, 1), (1, 1.9)]
    assert _post_pair(tmp_path, (0, 0), attack=True, start=.99) == [(.1, 1.9)]
    assert _post_pair(tmp_path, (0, 0), attack=True, merge_gap_ms=60) == [(.1, 1.9)]
    assert _post_pair(tmp_path, (850, 1000), attack=True) == [(.1, .85), (1, 1.9)]


def test_segment_keeps_strong_attack_on_second_window(tmp_path):
    source = tmp_path / 'second.wav'
    sf.write(source, np.full(38000, .2), 1000)
    windows = []

    def predict(path):
        windows.append(path)
        out = pm.PrettyMIDI()
        voice = pm.Instrument(0)
        if len(windows) == 2:
            voice.notes = [pm.Note(80, 62, 1, 2), pm.Note(90, 62, 2, 3)]
            voice.notes[1]._basic_attack = True
        out.instruments.append(voice)
        return None, out, None

    song = _segment_predict_midi(source, 20, predict)
    _apply_basic_post(song, source, {}, None)
    assert [(n.start, n.end) for n in song.instruments[0].notes] == [(20.5, 21.5), (21.5, 22.5)]


def test_merge_measures_a_clear_rest_ahead_of_a_repeat(tmp_path):
    assert _post_pair(tmp_path, (850, 1000)) == [(.1, .85), (1, 1.9)]


def test_merge_keeps_short_or_unrelated_rests_out_of_the_decision(tmp_path):
    assert _post_pair(tmp_path, (950, 1000)) == [(.1, 1.9)]
    assert _post_pair(tmp_path, (700, 810)) == [(.1, 1.9)]


def test_merge_respects_manual_gap_and_disabled_postprocessing(tmp_path):
    assert _post_pair(tmp_path, (850, 1000), merge_gap_ms=170) == [(.1, 1.9)]
    assert _post_pair(tmp_path, (850, 1000), merge_overlap=False) == [(.1, 1), (1, 1.9)]
