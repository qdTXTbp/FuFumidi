from dataclasses import dataclass
from io import BytesIO
from contextlib import nullcontext
from types import SimpleNamespace

import mido
import numpy as np
import pytest
import soundfile as sf

import audio_fidelity as detail
import engine_muscriptor as ms
import instrument_probe as probe
import miros_adapter


def test_no_bar_shift_or_mutation():
    @dataclass
    class Grid:
        bpm: float = 89.
        first_downbeat: float = .98
        onset_delay: float = .124
    original = Grid()
    actual = ms._performance_grid(original)
    assert (actual.bpm, actual.first_downbeat, actual.onset_delay) == (89., 0., 0.)
    assert original == Grid()


def test_short_probe_covers_outro_and_retains_sustained_and_solo():
    wins = probe.pick_windows(np.ones(28000), 1000)
    assert wins[0][0] == 0 and wins[-1][1] == 28 and len(wins) == 3
    groups, _ = probe.select_groups([{"drums": 450, "bass": 9}, {"drums": 450, "solo": 3,
                                     "strings": 2, "wrong": 1}], durations=[{}, {"strings": 5}])
    assert set(groups) == {"drums", "bass", "solo", "strings"}
    assert probe.parse_mode("adaptive") == ("adaptive", [])


def test_fp32_disables_only_preprocess_cast_and_restores_on_error():
    model = SimpleNamespace(encoder=SimpleNamespace(is_flash=True))
    def inference(x, _):
        assert not model.encoder.is_flash
        raise RuntimeError("simulated")
    model.inference = inference
    with pytest.raises(RuntimeError, match="simulated"):
        miros_adapter._predict(SimpleNamespace(inference_mode=nullcontext), model, [1], False)
    assert model.encoder.is_flash is True


def test_review_requires_actual_onsets_second_pass_and_no_neighbours(tmp_path):
    sr = 44100
    x = np.zeros(sr*7)
    for sec in [1, 1.5, 2, 3, 4, 4.5, 5]:
        t = np.arange(sr//8)/sr
        p = int(sec*sr)
        x[p:p+len(t)] = np.sin(t*2*np.pi*85)*np.exp(-36*t)
    path = str(tmp_path/"check.wav")
    sf.write(path, x, sr)
    e = detail.Evidence(path)
    rows = [(sec, 36) for sec in [1, 1.5, 2, 4, 4.5, 5]]
    assert detail.review_drums(rows, e, lambda *args: [], "gaps") == []
    def candidates(*args):
        return [(2.5, 36), (3, 36), (3.01, 35), (4, 36), (3.5, 38)]
    assert detail.review_drums(rows, e, candidates, "gaps") == [(3, 36)]
    assert detail.review_drums(rows, e, candidates, "full") == [(3, 36)]


def _midi():
    midi = mido.MidiFile(ticks_per_beat=960)
    tempo = midi.add_track()
    tempo.append(mido.MetaMessage("set_tempo", tempo=500000))
    tempo.append(mido.MetaMessage("set_tempo", tempo=1000000, time=1920))
    t = midi.add_track()
    t.append(mido.Message("program_change", program=41))
    t.append(mido.Message("control_change", control=64, value=127))
    for i, tick in enumerate([480, 960, 1440, 2400, 3360, 5400]):
        t.append(mido.Message("note_on", note=60, velocity=75, time=tick-(last if i else 0)))
        t.append(mido.Message("note_off", note=60, velocity=0, time=80))
        last = tick+80
    stream = BytesIO()
    midi.save(file=stream)
    return stream.getvalue()


def _starts(data):
    sec, notes = 0, []
    for msg in mido.MidiFile(file=BytesIO(data)):
        sec += msg.time
        if msg.type == "note_on" and msg.velocity:
            notes.append((sec, msg.velocity))
    return notes


def test_tempo_edit_retains_absolute_seconds_across_changes():
    before = _midi()
    actual = detail.with_bpm(before, 111)
    assert len(_starts(before)) == len(_starts(actual))
    for (x, _), (y, _) in zip(_starts(before), _starts(actual)):
        assert x == pytest.approx(y, abs=.001)


def test_raw_bypass_dynamics_trim_preserves_timbre_tempo_and_pedal(tmp_path):
    path = tmp_path/"sample.wav"
    source = np.zeros(3*32000)
    for i, sec in enumerate([.25, .5, .75, 1.5]):
        start = round(sec*32000)
        source[start:start+1600] = .1*(i+1)*np.sin(np.arange(1600)*2*np.pi*300/32000)
    sf.write(path, source, 32000)
    initial = _midi()
    assert detail.refine(initial, path, {"silence_guard": 0}) == initial
    out = detail.refine(initial, path, {"velocity_detail": 100, "silence_guard": 1})
    notes = _starts(out)
    assert [t for t, v in notes] == pytest.approx([.25, .5, .75, 1.5])
    assert notes[0][1] < notes[1][1] < notes[2][1] < notes[3][1]
    events = list(mido.MidiFile(file=BytesIO(out)))
    assert [e.tempo for e in events if e.type == "set_tempo"] == [500000, 1000000]
    assert [e.program for e in events if e.type == "program_change"] == [41]
    assert [e.control for e in events if e.type == "control_change"] == [64]
    assert len([e for e in events if e.type == "note_off"]) == 4
