"""Exercise late source frames and MIDI ticks without constructing a long recording."""
from collections import namedtuple
from contextlib import nullcontext
from fractions import Fraction
from io import BytesIO
import json
from types import SimpleNamespace

import mido
import numpy as np
import pytest
import soundfile as sf

import audio_fidelity as fidelity
import audio_io
import engine_dettato as dettato
import engine_memory
import engine_muscriptor as muscriptor
from dettato_journal import Journal


RATES = (24000, 32000, 44100, 48000, 96000)
LIMIT = 2**31


class SparseAudio:
    """Frame-addressed virtual file. Materialize only a requested excerpt."""

    def __init__(self, rate, channels, total, impulses=()):
        self.samplerate, self.channels, self.total = rate, channels, total
        self.impulses = impulses
        self.reads = []

    def __len__(self):
        return self.total

    def seek(self, pos):
        assert 0 <= pos <= self.total
        self.pos = pos

    def read(self, frames, *, dtype, always_2d=False):
        assert 0 < frames <= 5 * self.samplerate
        self.reads.append((self.pos, frames))
        data = np.zeros((min(frames, self.total - self.pos), self.channels), dtype=dtype)
        for point in self.impulses:
            if self.pos <= point < self.pos + len(data):
                data[point - self.pos] = [1, -1][:self.channels]
        self.pos += len(data)
        return data


@pytest.mark.parametrize("rate", RATES)
@pytest.mark.parametrize("channels", [1, 2])
def test_evidence_windows_at_both_int32_boundaries(rate, channels, monkeypatch):
    hz = fidelity.Evidence.hz

    def sample(index):
        return round(Fraction(index * rate, hz))

    # First overflow of grid_index * rate, then a seek beyond 2**31 source frames.
    crossing = (LIMIT + rate - 1) // rate
    block = crossing // 512 * 512
    tail = (LIMIT * hz // rate // 512 + 1) * 512
    total = sample(tail + 7) + 1
    audio = SparseAudio(rate, channels, total, (sample(crossing), total - 1))

    def selected_blocks(start, stop, step):
        assert (start, stop, step) == (0, tail + 8, 512)
        return block, tail

    arange = np.arange

    def windows_arange(*args, **kwargs):
        if len(args) == 2 and all(type(x) is int for x in args):
            kwargs.setdefault("dtype", np.int32)  # Windows NumPy 1.x
        return arange(*args, **kwargs)

    monkeypatch.setattr(sf, "SoundFile", lambda _: nullcontext(audio))
    monkeypatch.setattr(fidelity, "range", selected_blocks, raising=False)
    monkeypatch.setattr(np, "arange", windows_arange)
    ev = fidelity.Evidence("virtual")
    half = (rate * 32 // 1000) // 2
    assert [p for p, _ in audio.reads] == [sample(block) - half, sample(tail) - half]
    assert audio.reads[-1][0] >= LIMIT
    assert sum(audio.reads[-1]) == total
    assert ev.env.shape == (520, 4) and np.isfinite(ev.flux).all()
    assert ev.level[:512].argmax() == crossing - block
    assert ev.level[512:].argmax() == 7


@pytest.mark.parametrize("rate", RATES)
@pytest.mark.parametrize("channels", [1, 2])
def test_short_audio_grid_excludes_eof(rate, channels):
    # 70 ms is exactly 14 frames. Floating-point ceil(.07 * 200) gives 15.
    edge = rate * 7 // 100
    for n, count in ((0, 0), (1, 1), (edge - 1, 14), (edge, 14), (edge + 1, 15)):
        wav = BytesIO()
        sf.write(wav, np.ones((n, channels), dtype="float32"), rate, format="WAV")
        wav.seek(0)
        if not n:
            with pytest.raises(ValueError, match="empty audio"):
                fidelity.Evidence(wav)
            continue
        ev = fidelity.Evidence(wav)
        assert len(ev.env) == count
        assert ev.audible(0) and not ev.audible(ev.duration)


def test_short_read_rejected_before_window_indexing(monkeypatch):
    audio = SparseAudio(48000, 2, 4800)
    read = audio.read
    monkeypatch.setattr(audio, "read", lambda size, **kw: read(size, **kw)[:2000])
    monkeypatch.setattr(sf, "SoundFile", lambda _: nullcontext(audio))
    with pytest.raises(ValueError, match="truncated audio"):
        fidelity.Evidence("short-read")
    with pytest.raises(ValueError, match="截断"):
        dettato._bounded_transcription("short-read", "cpu", "official")
    midi = mido.MidiFile()
    midi.add_track().extend([mido.Message("note_on"), mido.Message("note_off", time=1)])
    data, logs = BytesIO(), []
    midi.save(file=data)
    assert fidelity.checked(data.getvalue(), "short-read", {}, logs.append) == data.getvalue()
    assert "truncated audio" in logs[-1]


@pytest.mark.parametrize("rate", RATES)
@pytest.mark.parametrize("channels", [1, 2])
def test_resampling_length_around_int32_product(rate, channels):
    target = 16000
    crossing = (LIMIT + target - 1) // target
    for n in (crossing - 1, crossing):
        stream = BytesIO()
        sf.write(stream, np.zeros((n, channels), dtype="float32"), rate, format="WAV")
        stream.seek(0)
        with sf.SoundFile(stream) as src, sf.SoundFile(
                BytesIO(), "w", target, 1, format="WAV") as dst:
            audio_io._stream_mono(src, dst)
            assert dst.tell() == (n * target + rate - 1) // rate


@pytest.mark.parametrize("rate", RATES)
def test_dettato_resume_after_int32_frame_keeps_seam_and_last_sample(rate, tmp_path, monkeypatch):
    core = 40 * rate
    seed = (LIMIT // core + 1) * core
    end = seed + core
    total = end + rate // 10 + 1
    audio = SparseAudio(rate, 2, total)
    journal = Journal(tmp_path, {"sampleRate": rate, "samples": total}, None)
    result = namedtuple("Result", "source seconds tracks info")

    def part(a, b, pitch):
        track = SimpleNamespace(name="Part", program=0, is_drum=False, notes=[[a, b, pitch, 80]])
        return result("virtual", 0, [track], {})

    # Simulate the silent prefix in memory. Round-trip the two late cores on disk.
    journal.write(seed, end, part(44 - 1 / rate, 44.01, 60), "cpu")
    read = journal.read

    def cached(start):
        if start < seed:
            return start + core, result("virtual", 40, [], {}), "cpu"
        return read(start)

    monkeypatch.setattr(journal, "read", cached)
    monkeypatch.setattr(sf, "SoundFile", lambda _: nullcontext(audio))
    monkeypatch.setattr(engine_memory, "available_mib", lambda _: None)
    monkeypatch.setattr(engine_memory, "trim", lambda: None)
    monkeypatch.setattr(dettato, "_root", lambda: None)
    monkeypatch.setattr(dettato, "_load", lambda *args: "cpu")
    monkeypatch.setattr(dettato, "_transcribe_parts", lambda *args: part(4, 5, 62))
    out = dettato._bounded_transcription("virtual", "cpu", "official", journal=journal)
    assert audio.reads == [(end - 4 * rate, total - end + 4 * rate)]
    assert read(end)[0] == total and out.seconds == total / rate
    last = json.loads((tmp_path / f"{end}.json").read_bytes())["core"]
    fields = ("left", "start", "end", "right")
    assert all(type(last[key]) is int for key in fields)
    assert [last[key] for key in fields] == [end - 4 * rate, end, total, total]
    assert len(out.tracks) == 1
    np.testing.assert_allclose(out.tracks[0].notes[:, :2] * rate,
                               [[end - 1, end + rate // 100], [end, total]], atol=1e-5, rtol=0)


@pytest.mark.parametrize("audio_end,expected_off,expected_end", [
    (5, 4, 4),     # File ends inside the last note. Discard synthetic model padding.
    (40, 8, 16),   # Enough audio remains. Preserve the note and the trailing rest.
])
def test_absolute_ticks_cross_int32_during_tempo_change_and_refinement(
        monkeypatch, audio_end, expected_off, expected_end):
    # Legal short delta-times accumulate past int32. The last note straddles a tempo change.
    ppq = 24000
    clock = fidelity.TempoMap([(0, 500000), (LIMIT, 400000)], ppq)
    for tick in (LIMIT - 1, LIMIT, LIMIT + 1):
        assert clock.tick(clock.seconds(tick)) == tick
    midi = mido.MidiFile(ticks_per_beat=ppq)
    track = midi.add_track()
    step = LIMIT // 16
    for _ in range(15):
        track.append(mido.MetaMessage("marker", time=step))
    track.append(mido.Message("note_on", note=60, time=step - 1))
    track.append(mido.MetaMessage("set_tempo", tempo=400000, time=1))
    track.append(mido.Message("note_off", note=60, time=10))
    track.append(mido.MetaMessage("end_of_track", time=10))
    data = BytesIO()
    midi.save(file=data)
    ev = SimpleNamespace(duration=clock.seconds(LIMIT + audio_end), audible=lambda _: True)
    monkeypatch.setattr(fidelity, "Evidence", lambda _: ev)
    out = fidelity.checked(data.getvalue(), "virtual", {"performance_bpm": 120})
    tick, events = 0, {}
    for msg in mido.MidiFile(file=BytesIO(out)).tracks[0]:
        assert 0 <= msg.time < 2**28
        tick += msg.time
        events[msg.type] = tick
    assert events["note_on"] == LIMIT - 1
    assert events["note_off"] == LIMIT + expected_off
    assert events["end_of_track"] == LIMIT + expected_end


def test_muscriptor_late_excerpt_and_lead_in_use_original_time(monkeypatch):
    rate = 44100
    start = (LIMIT + 1) / rate + 1.75
    audio = SparseAudio(rate, 2, LIMIT + 5 * rate)
    monkeypatch.setattr(sf, "SoundFile", lambda _: nullcontext(audio))
    monkeypatch.setattr(sf, "write", lambda *args, **kw: None)

    def transcribe(path, instruments):
        assert instruments == ["drums"]
        yield SimpleNamespace(instrument="drums", pitch=36, start_time=1.75)

    infer = muscriptor._drum_review(SimpleNamespace(transcribe=transcribe), "virtual", {}, None)
    [(time, pitch)] = infer(start, start + .5)
    assert audio.reads == [(LIMIT + 1, 4 * rate)]
    assert pitch == 36 and abs(time - start) < 1e-9
    event = SimpleNamespace(start_time=start + .2, end_time=start + .3)
    [shifted] = muscriptor._shift_events([event], .2)
    assert abs(shifted.start_time - time) < 1e-9
    assert abs(shifted.end_time - time - .1) < 1e-9
