"""Release tails from synthetic non-musical test tones, no model or samples."""
from io import BytesIO

import mido
import numpy as np
import pytest
import soundfile as sf

import audio_fidelity as fidelity


def _audio(tmp_path, release_ms=660, *, sr=24000, attacks=(), cut=False, quiet=True):
    start = release_ms / 1000
    t = np.arange(round(sr*(start + (.94 if quiet else .65))))/sr
    env = (t < start + .54) if cut else np.exp(-12.4 * np.maximum(0., t - start))
    x = .36 * env * np.sin(t * 480 * 2 * np.pi)
    for ms in attacks:
        dt = t - ms/1000
        # A faint transient in a different band, under the louder release.
        x += .0025 * np.sin(dt * 2440 * 2 * np.pi) * np.exp(-38 * np.maximum(0., dt)) * (dt >= 0)
    path = tmp_path / "tone.wav"
    sf.write(path, x, sr, subtype="FLOAT")
    return path


def _midi(notes, *, timeline=None):
    # A tempo change before the release ensures all comparisons are in seconds.
    m = mido.MidiFile(type=1, ticks_per_beat=500)
    m.add_track().extend([mido.MetaMessage("set_tempo", tempo=250000),
                          mido.MetaMessage("set_tempo", tempo=500000, time=200)])
    for channel in (0, 5, 9):
        track = m.add_track()
        track.append(mido.Message("program_change", program=channel, channel=channel))
        events = [(450, mido.Message("control_change", channel=channel, control=64, value=96)),
                  (1230, mido.Message("control_change", channel=channel, control=64, value=0))]
        for ms, dur, pitch, ch in notes:
            if ch == channel:
                events.append((ms + 100, mido.Message("note_on", channel=ch, note=pitch, velocity=13)))
                events.append((ms + dur + 100, mido.Message("note_on", channel=ch, note=pitch, velocity=0)))
        last = 0
        for tick, msg in sorted(events, key=lambda row: row[0]):
            track.append(msg.copy(time=tick - last))
            last = tick
        if timeline is not None:
            # Removing a spurious final attack must not shorten its track.
            end = sum(msg.time for msg in timeline.tracks[len(m.tracks) - 1])
            assert end >= last
            track.append(mido.MetaMessage("end_of_track", time=end - last))
    buf = BytesIO()
    m.save(file=buf)
    return buf.getvalue()


def _flash(ms):
    return [(ms, 14, 34+i, [0, 5, 9][i % 3]) for i in range(24)]


def _repeats(ms, *, gates=94, gap=95, voices=((57, 0), (71, 5))):
    return [(ms + i*gap, gates, pitch, ch) for i in range(6) for pitch, ch in voices]


@pytest.mark.parametrize("release,sr", [(660, 16000), (1250, 44100)])
def test_removes_decoder_flash_only_keeps_held_notes_controls_and_tempo(tmp_path, release, sr):
    source = _audio(tmp_path, release, sr=sr)
    at = release + 240
    keep = [(110, release-40, 66, 0), (at, 285, 69, 5), (at+24, 18, 43, 9)]
    raw = _midi(keep + _flash(at))
    assert fidelity.refine(raw, source, {}) == _midi(keep, timeline=mido.MidiFile(file=BytesIO(raw)))
    assert fidelity.refine(raw, source, {"silence_guard": False}) == raw
    assert fidelity.refine(raw, source, {"silence_guard": False, "velocity_detail": 1}) == raw


def test_removes_paired_retriggers_keeps_drum_rolls_and_legato(tmp_path):
    source = _audio(tmp_path)
    keep = [(110, 720, 60, 0), (717, 380, 67, 5), (928, 290, 69, 5)]
    keep += _repeats(720, voices=((42, 9), (38, 9)))
    raw = _midi(keep + _repeats(720))
    assert fidelity.refine(raw, source, {"silence_guard": True}) == _midi(keep, timeline=mido.MidiFile(file=BytesIO(raw)))


@pytest.mark.parametrize("notes,attacks", [
    (_flash(900), [900]),
    (_repeats(720), [720 + i*95 for i in range(6)]),
    (_repeats(720), [911]),
])
def test_preserves_weak_reattack_beneath_residual_energy(tmp_path, notes, attacks):
    raw = _midi(notes)
    assert fidelity.refine(raw, _audio(tmp_path, attacks=attacks), {}) == raw


@pytest.mark.parametrize("notes", [
    _repeats(720, gates=44),  # staccato
    _repeats(720, voices=((61, 5),)) * 2,  # doubled unison
    _repeats(720, voices=((42, 9), (38, 9))),  # percussion only
    _flash(900)[:10],  # conventional chord
    _flash(900)[:6] * 4,  # stacked orchestration with few distinct pitches
])
def test_preserves_ordinary_articulations_during_a_fade(tmp_path, notes):
    raw = _midi(notes)
    assert fidelity.refine(raw, _audio(tmp_path), {}) == raw


@pytest.mark.parametrize("options", [{"cut": True}, {"quiet": False}])
def test_requires_both_gradual_decay_and_trailing_silence(tmp_path, options):
    raw = _midi(_flash(900) + _repeats(720))
    assert fidelity.refine(raw, _audio(tmp_path, **options), {}) == raw
