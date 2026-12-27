"""Cross-check path with isolated probes, no downloaded model or network."""
from io import BytesIO
from types import SimpleNamespace
import wave

import pytest

import audio_fidelity
import engine_dettato as dt

mido = pytest.importorskip("mido")


def example():
    m = mido.MidiFile(type=0)
    row = m.add_track()
    row.append(mido.MetaMessage("set_tempo", tempo=640000))
    row.append(mido.Message("program_change", channel=1, program=25))
    row.append(mido.Message("note_on", channel=1, note=54, velocity=41, time=30))
    row.append(mido.Message("note_on", channel=9, note=36, velocity=91, time=60))
    row.append(mido.Message("note_off", channel=9, note=36, time=18))
    row.append(mido.Message("note_off", channel=1, note=54, time=180))
    output = BytesIO()
    m.save(file=output)
    return output.getvalue()


def read_events(p):
    return [(m.channel, m.note, m.velocity) for m in mido.MidiFile(p) if m.type == "note_on"]


@pytest.mark.parametrize("model", ["muscriptor", "miros"])
def test_full_review_worker_options(model):
    import music2midi as cli
    args = cli.build_parser().parse_args(["convert", "signal.wav", "--model", model,
                                          "--drum-review", "dettato_all"])
    assert cli._resolve_params(args, "universal")[0]["drum_review"] == "dettato_all"


@pytest.mark.parametrize("choice", ["drums", "acoustic_piano", "flutes,strings", "flutes,drums"])
def test_manual_guards_apply_at_worker_too(tmp_path, monkeypatch, choice):
    target = tmp_path / "preview.mid"
    target.write_bytes(example())
    monkeypatch.setattr(dt, "drum_pass", lambda *args: [dict(onset=.15, offset=.19, pitch=38, velocity=.75)])
    monkeypatch.setattr(dt, "_review_mix", lambda *args: pytest.fail("expanded a constrained arrangement"))
    n = dt.review_output(None, target, {"model": "muscriptor", "muscriptor_instruments": choice,
                                       "drum_review": "dettato_all"})
    if choice != "flutes,drums":
        assert n is None and target.read_bytes() == example()
    else:
        assert n == 2 and sorted(read_events(target)) == [(1, 54, 41), (9, 38, 95)]


@pytest.mark.parametrize("rate", [24000, 44100])
def test_one_cross_check_pass_uses_original_source_and_keeps_low_rate_drums(tmp_path, monkeypatch, rate):
    pytest.importorskip("soundfile")
    import audio_io
    source, target = tmp_path / "input.wav", tmp_path / "review.mid"
    with wave.open(str(source), "wb") as w:
        w.setparams((1, 2, rate, 0, "NONE", ""))
        w.writeframes(bytes(rate * 2))
    target.write_bytes(example())
    calls = []
    monkeypatch.setattr(audio_io, "prepare_for_muscriptor", lambda s: (s, False))
    monkeypatch.setattr(dt, "available", lambda: True)
    monkeypatch.setattr(dt.runtime, "select_device", lambda: ("cpu", "32"))
    monkeypatch.setattr(dt, "_load", lambda *args: object())

    def detect(_model, x, sr, method):
        calls.append((len(x), sr, method))
        return SimpleNamespace(tracks=[
            SimpleNamespace(is_drum=False, notes=[(.04, .1, 60, 100)]),
            SimpleNamespace(is_drum=True, notes=[(.16, .19, 42, 85)])],
            to_midi=lambda: SimpleNamespace(write=lambda dst: dst.write(b"second pass")))

    def review(primary, evidence, original, log):
        assert (primary, evidence, original) == (example(), b"second pass", source)
        calls.append("instruments")
        return primary

    monkeypatch.setattr(dt, "_transcribe_parts", detect)
    monkeypatch.setattr(audio_fidelity, "checked", lambda packet, *_: packet)
    monkeypatch.setattr(audio_fidelity, "review_instruments", review)
    dt.review_output(source, target, {"model": "miros", "drum_review": "dettato_all"})
    assert calls == [(rate, rate, "adaptive"), "instruments"]
    assert sorted(read_events(target)) == [(1, 54, 41), (9, 36, 91) if rate < 40000 else (9, 42, 85)]
    assert source.is_file()


def test_invalid_candidate_cannot_replace_a_valid_midi(tmp_path, monkeypatch):
    target = tmp_path / "survive.mid"
    target.write_bytes(example())
    monkeypatch.setattr(dt, "_review_mix", lambda *_: (b"broken", []))
    with pytest.raises(ValueError):
        dt.review_output("source.wav", target, {"model": "miros", "drum_review": "dettato_all"})
    assert target.read_bytes() == example()
    assert list(tmp_path.iterdir()) == [target]
