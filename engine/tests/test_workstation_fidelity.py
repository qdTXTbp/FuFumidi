"""Timing, decoding and preview invariants using synthetic impulses and raw events."""
from io import BytesIO
import shutil
import wave

import pytest

import audio_fidelity as fidelity
import audio_probe
import engine_dettato as det
import engine_piano_onnx as piano
from engine_pt import polish_piano


def _fixture():
    mido = pytest.importorskip("mido")
    m = mido.MidiFile(type=0, ticks_per_beat=480)
    t = m.add_track()
    t.append(mido.MetaMessage("set_tempo", tempo=500000))
    t.append(mido.Message("program_change", program=48))
    t.append(mido.Message("note_on", note=55, velocity=37))
    t.append(mido.Message("note_on", note=40, channel=9, velocity=90, time=120))
    t.append(mido.Message("note_off", note=40, channel=9, time=20))
    t.append(mido.MetaMessage("set_tempo", tempo=1000000, time=340))
    t.append(mido.Message("control_change", channel=9, control=10, value=64, time=45))
    t.append(mido.Message("note_off", note=55, time=435))
    buf = BytesIO()
    m.save(file=buf)
    return buf.getvalue()


def _hit(**kwargs):
    return {**dict(onset=.5, offset=.85, pitch=38, velocity=.5), **kwargs}


def test_drum_review_keeps_tempo_controller_and_interleaved_voice():
    data = _fixture()
    import mido
    out = fidelity.replace_drum_track(data, [
        _hit(onset=.75, offset=.85), _hit(), _hit(onset=.5001, velocity=1),
        _hit(onset=.75, pitch=42), _hit(onset=.88, offset=.88)])
    m = mido.MidiFile(file=BytesIO(out))
    assert m.type == 1 and m.ticks_per_beat == 480
    lanes = []
    for track in m.tracks:
        tick, events = 0, []
        for msg in track:
            tick += msg.time
            if msg.type not in ("end_of_track", "track_name"):
                events.append((tick, msg.type, getattr(msg, "note", None)))
        lanes.append(events)
    assert lanes[0] == [(0, "set_tempo", None), (0, "program_change", None), (0, "note_on", 55),
                        (480, "set_tempo", None), (525, "control_change", None), (960, "note_off", 55)]
    assert lanes[1] == [(480, "note_on", 38), (600, "note_off", 38), (600, "note_on", 38),
                        (600, "note_on", 42), (648, "note_off", 38), (648, "note_off", 42)]
    assert next(x for x in m.tracks[1] if x.type == "note_on").velocity == 127


@pytest.mark.parametrize("row", [None, {}, _hit(velocity=float("nan")), _hit(onset=-1),
                                 _hit(offset=float("inf")), _hit(pitch=128), _hit(pitch=1.5)])
def test_unusable_second_pass_preserves_original_bytes(row):
    data = _fixture()
    assert fidelity.replace_drum_track(data, [row]) == data


@pytest.mark.parametrize("samples", [1, 159999, 160000, 160001, 240000, 240171, 480321])
def test_piano_window_boundaries_have_no_holes_or_repeated_frames(samples):
    np = pytest.importorskip("numpy")
    class TestSession:
        def run(self, names, inputs):
            block = inputs["audio"]
            assert block.shape == (1, 160000)
            return [np.broadcast_to(block[:, ::160, None], (1, 1000, 1 if "pedal" in name else 88))
                    for name in names]
    signal = np.arange(samples, dtype=np.float32)
    calls = []
    result = piano._forward(TestSession(), signal, lambda i, n: calls.append((i, n)))
    assert calls == [(i, len(calls)) for i in range(len(calls))]
    for frames in result.values():
        np.testing.assert_array_equal(frames[:, -1], signal[::160])


def test_piano_soft_attacks_pedals_and_repetition():
    notes = [dict(onset_time=a, offset_time=a+.09, midi_note=21, velocity=20) for a in [0, .10]]
    pedals = [dict(onset_time=0., offset_time=b) for b in [.01, .5]]
    keys, kept = polish_piano(notes, pedals, 35, 0, True, {"min_pedal_ms": 40, "piano_velocity": .6})
    assert len(keys) == 2 and keys[0]["velocity"] > 20 and notes[0]["velocity"] == 20
    assert kept == pedals[1:]
    tied, _ = polish_piano(notes, pedals, 35, 25, False, {})
    assert len(tied) == 1 and tied[0]["velocity"] == 20 and not _


def test_invalid_runtime_wheel_never_runs(tmp_path):
    (tmp_path / det._WHEEL).write_bytes(bytes(71547))
    with pytest.raises(RuntimeError, match="校验"):
        det._load(tmp_path, "cpu")


def test_pass_retains_low_sample_rate_audio(tmp_path, monkeypatch):
    pytest.importorskip("soundfile")
    import audio_io
    path = tmp_path / "low.wav"
    with wave.open(str(path), "wb") as fp:
        fp.setparams((1, 2, 32000, 0, "NONE", ""))
        fp.writeframes(bytes(6400))
    monkeypatch.setattr(det, "available", lambda: True)
    monkeypatch.setattr(audio_io, "prepare_for_muscriptor", lambda p: (p, False))
    monkeypatch.setattr(det, "_load", lambda *a, **kw: pytest.fail("no inference expected"))
    logs = []
    assert det.drum_pass(str(path), logs.append) == [] and "40 kHz" in logs[0]


def test_preview_decodes_only_requested_range_and_does_not_overwrite(tmp_path):
    if not shutil.which(audio_probe.ffmpeg_exe()):
        pytest.skip("ffmpeg unavailable")
    source, target = tmp_path / "原始 音.wav", tmp_path / "clip.wav"
    with wave.open(str(source), "wb") as fp:
        fp.setparams((1, 2, 48000, 0, "NONE", ""))
        fp.writeframes(bytes(96000) + b"\x00\x20"*(48000*16))
    audio_probe.preview_clip(str(source), str(target), 1)
    with wave.open(str(target), "rb") as fp:
        assert fp.getnchannels() == 2 and fp.getframerate() == 48000
        assert fp.getnframes() == 48000*15 and any(fp.readframes(4))
    with pytest.raises(ValueError):
        audio_probe.preview_clip(str(source), str(target), 0)
    with pytest.raises(ValueError):
        audio_probe.preview_clip(str(source), str(tmp_path / "no.wav"), -1)
