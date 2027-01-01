"""CPU-only failure drills for the Dettato adapter, using a local pulse train."""
from dataclasses import dataclass
import hashlib
import json
import os
from types import SimpleNamespace
from unittest.mock import Mock

import mido
import numpy as np
import pytest
import soundfile as sf

import audio_fidelity
import dettato_journal as journal
from dettato_native import _encode
import engine_dettato as dettato
import engine_memory as memory
import engine_perf as perf
import pause_gate


RATE = 40000
SECONDS = 20.375
JOB = "ab" * 16
# Both sides of each 10 s seam, plus a pair of attacks in the short final core.
TONES = (0.125, 9.875, 10., 19.875, 20., 20.25)
DRUMS = (0.25, 9.75, 10.25, 19.75, 20.125)


@dataclass
class Result:
    source: str
    seconds: float
    tracks: list
    info: dict

    def to_midi(self):
        return SimpleNamespace(write=lambda stream: stream.write(_encode(self.tracks)))


class PulseDetector:
    """Replace the upstream wheel only. The adapter wraps and times each method."""
    def __init__(self, device, fault):
        self.device = device
        self.transcriber = SimpleNamespace(device=device, run=lambda: fault("notes"))
        self.repairer = SimpleNamespace(device=device, from_run=lambda: fault("evidence"))
        self.grouper = SimpleNamespace(device=device, params={}, group=lambda: fault("instruments"))
        self.drums = SimpleNamespace(device=device, transcribe=lambda: fault("drums"))

    def transcribe(self, mono, rate):
        self.transcriber.run()
        self.repairer.from_run()
        self.grouper.group()
        self.drums.transcribe()
        tracks = []
        for drum, indices, pitch in [(False, np.flatnonzero(mono > 0), 60),
                                     (True, np.flatnonzero(mono < 0), 36)]:
            rows = [[i/rate, (i/rate)+.0625, pitch, 80] for i in indices]
            tracks.append(SimpleNamespace(name="Kit" if drum else "Piano", program=0,
                                          is_drum=drum, notes=np.asarray(rows)))
        return Result("pulses", len(mono)/rate, tracks, {})


@pytest.fixture
def pulses(tmp_path, monkeypatch):
    wav = tmp_path / "断点.wav"
    signal = np.zeros(int(RATE*SECONDS), np.float32)
    signal[[int(t*RATE) for t in TONES]] = .5
    signal[[int(t*RATE) for t in DRUMS]] = -.5
    sf.write(wav, signal, RATE, subtype="PCM_16")
    monkeypatch.setenv("FUFUMIDI_DATA_ROOT", str(tmp_path))
    monkeypatch.delenv("FUFUMIDI_PAUSE_FILE", raising=False)
    monkeypatch.delenv("FUFUMIDI_GPU_KINDS", raising=False)
    monkeypatch.setattr(pause_gate, "_CURRENT", None)
    monkeypatch.setattr(memory, "trim", lambda: None)
    monkeypatch.setattr(memory, "available_mib", lambda device: None)
    monkeypatch.setattr(dettato, "_resolve", lambda root: {})
    monkeypatch.setattr(dettato, "_restored_result", Result)
    monkeypatch.setattr(dettato.runtime, "limit_threads", lambda threads: None)

    # Observe actual file reads, including failed attempts before model loading.
    reads = []
    read = sf.SoundFile.read

    def observed(audio, frames, **kwargs):
        reads.append((audio.tell()/RATE, frames/RATE))
        return read(audio, frames, **kwargs)

    monkeypatch.setattr(sf.SoundFile, "read", observed)
    fault = Mock()

    def load(root, device):
        fault("load")
        return PulseDetector(device, fault)

    monkeypatch.setattr(dettato, "_load", load)
    perf.reset_execution()
    yield wav, reads, fault
    perf.reset_execution()


def reopen(wav, **changes):
    spec = dict(identifier=JOB, source=wav, rate=RATE, frames=int(SECONDS*RATE),
                mode="adaptive", model=dettato._LOCK)
    return journal.Journal.open(**{**spec, **changes})


def assert_pulses(merged):
    assert merged.seconds == SECONDS
    assert len(merged.tracks) == 2
    for track, onsets, drum, pitch in zip(merged.tracks, [TONES, DRUMS], [False, True], [60, 36]):
        assert track.is_drum is drum
        np.testing.assert_array_equal(track.notes, [[t, t+.0625, pitch, 80] for t in onsets])


@pytest.mark.parametrize("stage", ["load", "notes", "evidence", "instruments", "drums"])
@pytest.mark.parametrize("prefix", [10, 20], ids=["middle", "tail"])
def test_reopen_after_interrupt_then_managed_oom_and_cpu_resume(pulses, monkeypatch, stage, prefix):
    wav, reads, fault = pulses
    store = reopen(wav)

    def interrupt(done):
        if done >= prefix/SECONDS:
            raise KeyboardInterrupt()

    with memory.attempt("compact", {}), pytest.raises(KeyboardInterrupt):
        dettato._bounded_transcription(wav, "cpu", "adaptive", journal=store, progress=interrupt)
    committed = {p: p.read_bytes() for p in store.folder.glob("*.json")}
    assert {int(p.stem) for p in committed} == set(range(0, prefix*RATE, 10*RATE))

    def fail(name):
        if name == stage:
            raise RuntimeError("CUDA out of memory")

    fault.side_effect = fail
    monkeypatch.setattr(memory, "available_mib", lambda device: 512 if device == "cuda" else None)
    for attempt in ("first", "compact"):
        reads.clear()
        perf.reset_execution()
        with memory.attempt(attempt, {}), pytest.raises(RuntimeError, match="CUDA out of memory"):
            dettato._bounded_transcription(wav, "cuda", "adaptive", journal=reopen(wav))
        failed = [e for e in perf.execution_result()["stage_times"] if not e["ok"]]
        assert [(e["name"], e["device"], e.get("calls", 1)) for e in failed if e["name"] != "infer"] == [
            (stage, "cuda", 1)]
        assert reads == [(prefix-4, SECONDS-prefix+4)]
        assert {p: p.read_bytes() for p in store.folder.glob("*.json")} == committed

    fault.side_effect = None
    reads.clear()
    progress = []
    with memory.attempt("cpu", {}):
        merged = dettato._bounded_transcription(wav, "cpu", "adaptive", journal=reopen(wav),
                                               progress=progress.append)
    assert reads == [(prefix-4, SECONDS-prefix+4)]
    assert progress == [s/SECONDS for s in range(10, prefix+1, 10)] + [1.]
    assert_pulses(merged)


@pytest.mark.parametrize("error", [MemoryError(), RuntimeError("bad grouping configuration")])
def test_cpu_retry_ceiling_and_non_memory_error(pulses, error):
    wav, reads, fault = pulses
    store = reopen(wav)

    def fail(stage):
        if len(reads) > 3:
            pytest.fail("CPU retry ceiling exceeded")
        if stage == "instruments":
            raise error

    fault.side_effect = fail
    oom = isinstance(error, MemoryError)
    with memory.attempt("cpu", {}), pytest.raises(RuntimeError, match="CPU" if oom else "bad grouping"):
        dettato._bounded_transcription(wav, "cpu", "adaptive", journal=store)
    if oom:
        assert 1 < len(reads) <= 3 and reads[-1] == (0, 14)
        assert all(left == 0 for left, _ in reads)
    else:
        assert reads == [(0, SECONDS)]
    assert not list(store.folder.iterdir())


@pytest.mark.parametrize("failure", ["review", "write"])
def test_reopen_after_inference_never_loads_weights_or_decodes_twice(pulses, tmp_path, monkeypatch, failure):
    wav, reads, fault = pulses
    options = {"checkpoint_id": JOB, "device": "cpu"}
    dest = tmp_path / "result.mid"
    review = Mock(side_effect=InterruptedError("review") if failure == "review" else lambda data, *_: data)
    monkeypatch.setattr(audio_fidelity, "checked", review)
    with memory.attempt("compact", {}), pytest.raises(InterruptedError if failure == "review" else FileNotFoundError):
        dettato.transcribe_dettato(wav, dest if failure == "review" else tmp_path/"missing"/dest.name, options)
    assert not dest.exists()
    folder = reopen(wav).folder
    assert {int(p.stem) for p in folder.glob("*.json")} == {0, 10*RATE, 20*RATE}
    assert any(e["name"] == failure and not e["ok"] for e in perf.execution_result()["stage_times"])

    first_midi = review.call_args.args[0]
    review.side_effect = lambda data, *_: data
    fault.side_effect = AssertionError("completed inference must not be replayed")
    reads.clear()
    perf.reset_execution()
    assert dettato.transcribe_dettato(wav, dest, options) == len(TONES) + len(DRUMS)
    assert reads == [] and perf.execution_result()["execution"]["cached"]
    assert dest.read_bytes() == first_midi
    assert not folder.exists()
    midi = mido.MidiFile(dest)
    assert len(midi.tracks) == 3
    for track, onsets, channel in zip(midi.tracks[1:], [TONES, DRUMS], [0, 9]):
        tick, events = 0, []
        for message in track:
            tick += message.time
            if message.type == "note_on" and message.velocity:
                events.append((tick/960, message.channel))
        assert events == [(t, channel) for t in onsets]


def test_interrupted_replace_keeps_committed_file_and_allows_restart(pulses, monkeypatch):
    wav, reads, _ = pulses
    logs = []
    store = reopen(wav, log=logs.append)
    replace = os.replace

    def fail_second(src, dest):
        if dest == store.folder / f"{10*RATE}.json":
            raise OSError("disk full")
        return replace(src, dest)

    with monkeypatch.context() as disk, memory.attempt("compact", {}):
        disk.setattr(os, "replace", fail_second)
        assert_pulses(dettato._bounded_transcription(wav, "cpu", "adaptive", journal=store))
    assert len(logs) == 1 and not store.enabled
    assert list(store.folder.iterdir()) == [store.folder / "0.json"]
    reads.clear()
    assert_pulses(dettato._bounded_transcription(wav, "cpu", "adaptive", journal=reopen(wav)))
    assert reads == [(6, SECONDS-6)]


def test_larger_cpu_window_stops_before_valid_tail_after_corruption(pulses):
    wav, reads, _ = pulses
    store = reopen(wav)
    with memory.attempt("compact", {}):
        dettato._bounded_transcription(wav, "cpu", "adaptive", journal=store)
    (store.folder / f"{10*RATE}.json").write_bytes(b"truncated")
    tail = store.folder / f"{20*RATE}.json"
    original = tail.read_bytes()
    total = int(SECONDS*RATE)
    probe = reopen(wav)
    assert probe.limit_end(0, total) == 20*RATE  # Ignore invalid records.
    probe.finish()
    assert tail.read_bytes() == original  # Looking ahead does not consume the tail.
    reads.clear()
    progress = []
    restart = reopen(wav)
    merged = dettato._bounded_transcription(wav, "cpu", "adaptive", journal=restart,
                                           progress=progress.append)
    assert_pulses(merged)
    assert reads == [(6, SECONDS-6)]
    assert progress == [10/SECONDS, 20/SECONDS, 1.]
    assert restart.read(10*RATE)[0] == 20*RATE
    assert tail.read_bytes() == original
    restart.finish()
    assert not store.folder.exists()


def test_unreadable_review_output_preserves_previous_midi_and_checkpoints(pulses, tmp_path, monkeypatch):
    wav, _, _ = pulses
    dest = tmp_path / "existing.mid"
    original = _encode([SimpleNamespace(name="Previous", program=0, is_drum=False,
                                        notes=[[.1, .2, 67, 80]])])
    dest.write_bytes(original)
    monkeypatch.setattr(audio_fidelity, "checked", lambda *_: b"truncated")
    options = {"device": "cpu", "checkpoint_id": JOB}
    with memory.attempt("compact", {}), pytest.raises((RuntimeError, ValueError)):
        dettato.transcribe_dettato(wav, dest, options)
    assert dest.read_bytes() == original
    assert {int(p.stem) for p in reopen(wav).folder.glob("*.json")} == {0, 10*RATE, 20*RATE}


def test_relocated_checkpoint_requires_matching_source_and_configuration(pulses):
    wav, _, _ = pulses
    store = reopen(wav)
    dettato._bounded_transcription(wav, "cpu", "adaptive", journal=store)
    path = store.folder / "0.json"
    saved = path.read_bytes()
    assert wav.name.encode() not in saved

    def verify_mismatch(other):
        assert other.folder != store.folder
        # A misplaced file still carries a valid checksum for the original request.
        foreign = other.folder / path.name
        foreign.write_bytes(saved)
        assert other.read(0) is None
        other.finish()
        assert foreign.read_bytes() == saved

    for change in [dict(rate=RATE+1), dict(frames=int(SECONDS*RATE)-1), dict(mode="official"),
                   dict(model=["other-component"]), dict(identifier="12"*16)]:
        verify_mismatch(reopen(wav, **change))
    stat = wav.stat()
    with wav.open("r+b") as source:
        source.seek(-2, os.SEEK_END)
        source.write(b"\x01\x00")
    os.utime(wav, ns=(stat.st_atime_ns, stat.st_mtime_ns))
    verify_mismatch(reopen(wav))
    assert path.read_bytes() == saved


def test_malformed_queue_id_disables_checkpoints_without_raising(pulses):
    wav, _, _ = pulses
    for invalid in (int("1"*32), "../"+JOB, "", None):
        assert reopen(wav, identifier=invalid) is None


def test_invalid_record_never_marks_segment_complete_or_eligible_for_cleanup(pulses):
    wav, _, _ = pulses
    store = reopen(wav)
    dettato._bounded_transcription(wav, "cpu", "adaptive", journal=store)
    file = store.folder / "0.json"
    original = file.read_bytes()
    assert reopen(wav).read(0) is not None
    for defect in ("checksum", "row-shape", "duration", "tracks", "device", "missing-device", "padding"):
        data = json.loads(original)
        note = data["tracks"][0]["notes"][0]
        if defect == "checksum":
            note[2] += 1
        elif defect == "row-shape":
            data["tracks"][0]["notes"] = [note[:2], note[2:]]
        elif defect == "duration":
            note[1] = note[0]
        elif defect == "tracks":
            data["tracks"] = {}
        elif defect == "device":
            data["device"] = []
        elif defect == "missing-device":
            del data["device"]
        elif defect == "padding":
            data["core"]["left"] += 1
        if defect != "checksum":
            del data["checksum"]
            data["checksum"] = hashlib.sha256(journal._dump(data)).hexdigest()
        file.write_bytes(journal._dump(data))
        restart = reopen(wav)
        assert restart.read(0) is None, defect
        restart.finish()
        assert file.exists(), defect
