"""Instrument cross-checks with isolated signal bursts and MIDI event fixtures."""
from collections import Counter
from io import BytesIO

import pytest
import audio_fidelity as af

np = pytest.importorskip("numpy")
sf = pytest.importorskip("soundfile")
mido = pytest.importorskip("mido")


def _score(events, extra=(), *, ppq=500, kind=0):
    """Times in ms. The primary clock halves its speed at 400ms."""
    midi = mido.MidiFile(type=kind, ticks_per_beat=ppq)
    track = midi.add_track()
    timed = [(0, mido.MetaMessage("set_tempo", tempo=500000))]
    if ppq == 500:
        timed.append((400, mido.MetaMessage("set_tempo", tempo=1000000)))
    for channel, program in sorted({(ch, gm) for _, _, _, ch, gm, _ in events}):
        timed.append((0, mido.Message("program_change", channel=channel, program=program)))
    for start, end, pitch, channel, _, velocity in events:
        timed.append((start, mido.Message("note_on", channel=channel, note=pitch, velocity=velocity)))
        timed.append((end, mido.Message("note_on", channel=channel, note=pitch, velocity=0)))
    pos = 0
    for ms, event in sorted([*timed, *extra], key=lambda row: row[0]):
        tick = round(400 + (ms - 400)/2 if ppq == 500 and ms > 400 else ms * ppq/500)
        track.append(event.copy(time=tick-pos))
        pos = tick
    buf = BytesIO()
    midi.save(file=buf)
    return buf.getvalue()


def _events(blob):
    out = Counter()
    for i, track in enumerate(mido.MidiFile(file=BytesIO(blob)).tracks):
        tick = 0
        for event in track:
            tick += event.time
            if event.type not in ("track_name", "end_of_track"):
                out[i, tick, str(event.copy(time=0))] += 1
    return out


def _sound(tmp_path, bursts, rate=24000, anti=False):
    y = np.zeros(rate*3, dtype="float32")
    for start, end, pitch in bursts:
        left, right = round(start * rate/1000), round(end * rate/1000)
        freq = 440 * 2 ** ((pitch - 69) / 12)
        y[left:right] += .1 * np.sin(2 * np.pi * freq * np.arange(right-left)/rate)
    source = tmp_path / "signal.wav"
    sf.write(source, np.stack((y, -y), axis=1) if anti else y, rate, subtype="FLOAT")
    return source


ORIGINAL = [(100, 1250, 44, 3, 33, 43), (400, 442, 38, 9, 0, 104)]
CANDIDATES = [(500, 578, 69, 0, 40, 27), (802, 954, 62, 0, 40, 92)]
BURSTS = [e[:3] for e in CANDIDATES]


@pytest.mark.parametrize("rate,anti", [(16000, False), (44100, True), (48000, False)])
def test_missing_voice_preserves_absolute_events_tempo_and_drums(tmp_path, rate, anti):
    source = _sound(tmp_path, BURSTS, rate, anti)
    base = _score(ORIGINAL, [(256, mido.Message("control_change", channel=3, control=64, value=71)),
                             (1040, mido.Message("pitchwheel", channel=3, pitch=-82))])
    review = _score(CANDIDATES + [(500, 570, 40, 9, 0, 51)], ppq=1000)
    log = []
    out = af.review_instruments(base, review, source, log.append)
    assert not _events(base) - _events(out)
    assert len(log) == 1
    assert af.review_instruments(out, review, source) == out
    midi = mido.MidiFile(file=BytesIO(out))
    assert midi.type == 1 and len(midi.tracks) == 2
    assert [(msg.channel, msg.program) for msg in midi.tracks[1] if msg.type == "program_change"] == [(0, 40)]
    assert sorted((t, msg) for (track, t, msg) in _events(out) if track == 1 and msg.startswith("note_")) == [
        (450, "note_on channel=0 note=69 velocity=27 time=0"),
        (489, "note_off channel=0 note=69 velocity=0 time=0"),
        (601, "note_on channel=0 note=62 velocity=92 time=0"),
        (677, "note_off channel=0 note=62 velocity=0 time=0")]


def test_reuses_fixed_timbre_even_after_previous_track_end(tmp_path):
    base = _score([(10, 160, 69, 4, 40, 81)])
    source = _sound(tmp_path, BURSTS)
    out = af.review_instruments(base, _score(CANDIDATES[:1]), source)
    assert not _events(base) - _events(out)
    assert list(_events(out) - _events(base)) == [
        (0, 450, "note_on channel=4 note=69 velocity=27 time=0"),
        (0, 489, "note_off channel=4 note=69 velocity=0 time=0")]


@pytest.mark.parametrize("extra", [
    mido.Message("program_change", channel=4, program=12),
    mido.Message("pitchwheel", channel=4, pitch=101),
    mido.Message("control_change", channel=4, control=32, value=2),
    mido.Message("note_on", channel=4, note=88, velocity=31),
])
def test_moving_or_uncertain_destinations_are_never_borrowed(tmp_path, extra):
    base = _score([(10, 160, 69, 4, 40, 81)], [(230, extra)])
    assert af.review_instruments(base, _score(CANDIDATES), _sound(tmp_path, BURSTS)) == base


@pytest.mark.parametrize("candidate", [
    CANDIDATES[:1],  # one detection is not a new voice
    [(500, 578, 69, 0, 40, 45), (500, 578, 62, 0, 40, 51)],  # one chord
    [(500, 578, 69, 0, 40, 45), (802, 954, 69, 0, 40, 51)],  # repeated pitch only
    [(500, 578, 69, 0, 122, 45), (802, 954, 62, 0, 122, 51)],  # GM effects
    [(500, 578, 69, 9, 0, 45), (802, 954, 62, 9, 0, 51)],  # drum pass is separate
])
def test_no_singleton_timbres(tmp_path, candidate):
    base = _score(ORIGINAL)
    assert af.review_instruments(base, _score(candidate), _sound(tmp_path, [e[:3] for e in candidate])) == base


@pytest.mark.parametrize("bursts", [
    [], [(440, 792, 69)], [(500, 590, 68)], [(500, 590, 70)], [(500, 590, 81)],
])
def test_no_silence_tail_neighbor_or_wrong_octave(tmp_path, bursts):
    base = _score([(10, 160, 69, 4, 40, 81)])
    assert af.review_instruments(base, _score(CANDIDATES[:1]), _sound(tmp_path, bursts)) == base


def test_reject_synchronous_harmonics_and_existing_sustains(tmp_path):
    existing = [(100, 1380, 57, 1, 40, 76), (150, 290, 57, 2, 12, 48)]
    check = [(500, 690, k, 0, 40, 106) for k in (57, 69, 76, 81)]
    base = _score(existing)
    source = _sound(tmp_path, [e[:3] for e in check])
    assert af.review_instruments(base, _score(check), source) == base


def test_no_channel_theft_or_unsupported_format(tmp_path):
    base = _score(ORIGINAL, [(0, mido.Message("control_change", channel=c, control=7, value=99))
                             for c in range(16) if c != 9])
    source = _sound(tmp_path, BURSTS)
    assert af.review_instruments(base, _score(CANDIDATES), source) == base
    plain = _score(ORIGINAL)
    assert af.review_instruments(plain, _score(CANDIDATES, kind=2), source) == plain
    assert af.review_instruments(plain, b"", None) == plain


def _bias(deltas=(100, 94, 112, 108), duration=360, release=0):
    # Four isolated pulses, with unequal note strengths and a tempo boundary.
    early = [(60 + 390*i, 60 + 390*i + duration, k, 1, 0, 16 + i*21)
             for i, k in enumerate((71, 65, 79, 69))]
    observed = [(a + dt, b + release, k, 3, 65, 112)
                for (a, b, k, *_), dt in zip(early, deltas)]
    return early, observed


def test_group_bias_repairs_onsets_only_at_original_dynamics(tmp_path):
    early, heard = _bias()
    src = _sound(tmp_path, [q[:3] for q in heard], rate=44100)
    old = _score(early)
    new = _score(heard, ppq=1000)
    out = af.review_instruments(old, new, src)
    expected = _score([(h[0], *e[1:]) for e, h in zip(early, heard)])
    assert _events(out) == _events(expected)
    assert out != old
    assert af.review_instruments(out, new, src) == out


@pytest.mark.parametrize("reason", ["weak", "normal", "anticipation", "arpeggio", "chord",
                                    "controller", "lyrics", "release", "long", "jitter", "few"])
def test_preserve_live_performance_and_ambiguous_edits(tmp_path, reason):
    early, heard = _bias()
    extra = []
    if reason in ("weak", "normal", "anticipation"):
        # The original, earlier performance is real, followed by a strong attack.
        # Include a target 36 dB below another tone at the same time.
        src = _sound(tmp_path, [q[:3] for q in heard])
        y, sr = sf.read(src)
        for a, b, k, *_ in early:
            left = round(sr*(a-(12 if reason=="anticipation" else 0))/1000)
            n = round(sr*.07)
            t = np.arange(n)/sr
            y[left:left+n] += (.0015 if reason=="weak" else .1) * np.sin(2*np.pi*(440*2**((k-69)/12))*t)
            if reason == "weak":
                y[left:left+n] += .1*np.sin(2*np.pi*105*t)
        sf.write(src, y, sr, subtype="FLOAT")
    else:
        if reason == "release":
            early, heard = _bias(release=70)
        elif reason == "long":
            early, heard = _bias(duration=805)
        elif reason == "jitter":
            early, heard = _bias(deltas=(88, 94, 103, 172), duration=650)
        elif reason == "few":
            early, heard = early[:3], heard[:3]
        elif reason in ("arpeggio", "chord"):
            t = early[1][0] + (50 if reason=="arpeggio" else 0)
            early += [(t, t+120, 52, 1, 0, 77)]
        elif reason == "controller":
            extra.append((500, mido.Message("control_change", channel=1, control=64, value=96)))
        elif reason == "lyrics":
            extra.append((500, mido.MetaMessage("lyrics", text="test")))
        src = _sound(tmp_path, [q[:3] for q in heard])
    old = _score(early, extra)
    assert af.review_instruments(old, _score(heard, ppq=1000), src) == old
