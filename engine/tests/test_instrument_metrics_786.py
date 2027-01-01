"""Quality gate uses independent annotations, not inter-model agreement."""
from random import Random

import mido
import pytest

from eval_quality import (extend_notes, frame_f1, instrument_report, load_midi, match_notes,
                          _pairs)


def hit(t=0, pitch=60, end=None, ch=0, gm=0, vel=80, bank=0):
    return dict(start=t, pitch=pitch, end=t+.3 if end is None else end,
                channel=ch, program=gm, velocity=vel, bank=bank)


def test_patch_latch_track_identity_and_orphans(tmp_path):
    mid = mido.MidiFile(ticks_per_beat=100)
    mid.tracks.append(mido.MidiTrack([
        mido.Message("control_change", control=0, value=2),
        mido.Message("control_change", control=32, value=7),
        mido.Message("program_change", program=21),
        mido.Message("control_change", control=0, value=3, time=10),
        mido.Message("program_change", program=24, time=10),
        mido.MetaMessage("set_tempo", tempo=1000000),
    ]))
    mid.tracks.append(mido.MidiTrack([
        mido.Message("note_on", note=60, velocity=45, time=10),
        mido.Message("note_on", note=60, velocity=110, time=11),
        mido.Message("note_off", note=60, time=10),
        mido.Message("note_on", note=60, velocity=0, time=10),
        mido.Message("note_off", note=61),
        mido.Message("note_on", note=62),
    ]))
    path = tmp_path/"bank.mid"
    mid.save(path)
    read = load_midi(path)
    assert [(n["track"], n["program"], n["bank"], n["velocity"], n["end"])
            for n in read["notes"]] == [(1, 21, 263, 45, .21), (1, 24, 391, 110, .31)]
    assert read["orphanOff"] == read["unclosed"] == 1


def test_family_bank_drum_confusion_are_independent():
    ref = [hit(gm=24), hit(.4, gm=0), hit(.7, 38, ch=9)]
    hyp = [hit(gm=25), hit(.4, gm=0, bank=32), hit(.7, 38, ch=3)]
    r = instrument_report({"notes": ref}, {"notes": hyp})
    assert r["pitchedProgram"]["matched"] == 1
    assert r["bankProgram"]["matched"] == 0
    assert r["family"]["matched"] == 2
    assert r["drum"]["matched"] == 0
    assert r["miss"] == r["extra"] == r["incorrectProgram"] == 1
    assert r["confusion"]["24"] == {"25": 1}
    assert r["confusion"]["drums"]["miss"] == r["confusion"]["extra"]["0"] == 1


def test_retrigger_and_unison_do_not_double_count_velocity_or_offset():
    gt = [hit(0, end=.3, gm=0, vel=60), hit(0, end=.49, gm=24, vel=48)]
    pred = [hit(0, end=.49, gm=24, vel=48), hit(.03, end=.3, gm=0, vel=72)]
    rep = instrument_report({"notes": gt}, {"notes": pred})
    assert rep["offset"]["matched"] == rep["velocity"]["matched"] == 2
    assert rep["unison"]["expected"] == 2
    assert rep["pitchedProgram"]["f1"] == 1
    pred.pop()
    r = instrument_report({"notes": gt}, {"notes": pred})
    assert r["matched"] == 1 and r["miss"] == 1 and r["extra"] == 0
    assert r["offset"]["matched"] == r["velocity"]["matched"] == 1
    assert r["confusion"]["24"] == {"24": 1} and r["confusion"]["0"] == {"miss": 1}
    assert r["drum"]["f1"] is None and r["pedal"]["f1"] is None


def test_alignment_maximum_cardinality_and_exact_tol():
    rng = Random(186)
    for _ in range(100):
        a, b = ([hit(round(rng.random(), 3)) for _ in range(16)] for _ in range(2))
        assert len(_pairs(a, b, .05)) == match_notes(a, b, .05)
    assert len(_pairs([hit(.1), hit(.16)], [hit(.05), hit(.14)], .05)) == 2
    assert not _pairs([hit(.1)], [hit(.150001)], .05)


def test_frames_collapse_unisons_without_fabricating_silence():
    r = frame_f1([hit(0, end=.5), hit(.1, end=.7), hit(.72, end=.78), hit(.9, ch=9)],
                 [hit(.4, end=.8)])
    assert (r["expected"], r["found"], r["matched"]) == (76, 40, 36)
    assert frame_f1([], [])["f1"] == 1 and frame_f1([hit()], [])["f1"] == 0
    assert frame_f1([hit(1000000, end=1000001)], [hit(1000000, end=1000001)])["matched"] == 100


def test_pedal_release_uses_channel_and_respects_reattacks():
    gt = {"notes": [hit(), hit(.4), hit(.5, ch=1), hit(.51, ch=9)],
          "pedal": [{"time": .1, "value": 64}, {"time": .9, "value": 0}]}
    held = extend_notes(gt)
    assert [n["end"] for n in held] == pytest.approx([.4, .9, .8, .81])
    assert gt["notes"][0]["end"] == .3
    r = instrument_report(gt, {"notes": held})
    assert r["offset"]["f1"] < r["offsetExtended"]["f1"] == 1
    assert r["frame"]["f1"] < r["frameExtended"]["f1"] == 1


def test_no_false_evidence_on_empty_reference():
    r = instrument_report({"notes": []}, {"notes": [hit()]})
    assert r["onsetMs"] is None and r["weak"]["recall"] is None
    assert r["matched"] == 0 and r["extra"] == 1
    assert r["pitched"]["f1"] == 0


def test_offline_label_gate_and_listener_anonymisation(tmp_path):
    from pathlib import Path
    import json
    import runpy
    from eval_quality import write_midi
    cli = runpy.run_path(str(Path(__file__).resolve().parents[2] / "scripts/quality-786.py"))
    audio = tmp_path/"test.wav"
    audio.write_bytes(b"nonmusic-calibration-data")
    labels = tmp_path/"labels.json"
    reference = dict(source="owner", license="local evaluation", notes=[hit()],
                     sha256=cli["digest"](audio))
    labels.write_text(json.dumps(reference))
    path = write_midi(tmp_path/"pred.mid", reference["notes"])
    pred = [("alpha", Path(path)), ("beta", Path(path))]
    with pytest.raises(ValueError, match="independent"):
        cli["score"](labels, audio, pred)
    score = cli["score"](labels, audio, pred, independent=True)
    assert score["predictions"]["alpha"]["metrics"]["pitchedProgram"]["f1"] == 1
    assert score["listenerResults"] is None
    audio.write_bytes(b"changed")
    with pytest.raises(ValueError, match="SHA256"):
        cli["score"](labels, audio, pred, independent=True)
    folder = tmp_path/"blind"
    cli["blind"](pred, folder)
    copies = list((folder/"listener").glob("*.mid"))
    assert len(copies) == 2
    assert all(load_midi(copy)["notes"] == load_midi(path)["notes"] for copy in copies)
    assert (folder/"private-key.json").is_file()
    assert "alpha" not in (folder/"listener"/"score.json").read_text()
