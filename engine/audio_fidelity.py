"""Evidence-based MIDI refinement. No beat interpolation or synthetic drum hits.

All times are relative to the untouched recording. The tempo map, program and
controller events are retained, as are track and channel identities. The model
is the only source of additional notes in instrument or percussion review.
"""
from bisect import bisect_right, bisect_left
from collections import defaultdict, deque
from io import BytesIO
import math


def _number(params, key, default, low, high):
    try:
        v = float(params.get(key, default))
    except (TypeError, ValueError):
        return default
    return max(low, min(high, v)) if math.isfinite(v) else default


class Evidence:
    """5 ms frames. Read bounded blocks, retain four band envelopes, not the STFT."""
    hz = 200

    def __init__(self, path):
        import numpy as np
        import soundfile as sf

        frames = []
        with sf.SoundFile(path) as f:
            sr, total = f.samplerate, len(f)
            if total <= 0:
                raise ValueError("empty audio")
            self.duration = total / sr
            width = max(32, int(.032 * sr))
            fft = 1 << (width - 1).bit_length()
            window = np.hanning(width).astype("float32")
            bounds = [0] + [min(fft // 2, round(hz * fft / sr)) for hz in (175, 1350, 5150)] + [fft // 2+1]
            # Use sample positions, not a rounded hop (44100/200 is fractional).
            # Keep the grid half-open. For example, ceil(.07 * 200) adds a frame at EOF.
            count = (total * self.hz + sr - 1) // sr
            for start in range(0, count, 512):
                idx = np.rint(np.arange(start, min(start+512, count), dtype=np.int64) * sr / self.hz).astype("int64")
                left = int(idx[0]) - width // 2
                right = int(idx[-1]) + width
                begin = max(0, left)
                size = min(total, right) - begin
                f.seek(begin)
                x = f.read(size, dtype="float32", always_2d=True)
                if len(x) != size:
                    raise ValueError("truncated audio")
                mono = x.mean(axis=1)
                # Preserve audibility of negatively correlated stereo recordings.
                if x.shape[1] > 1 and np.sum(mono**2) < .08*np.sum(x[:, 0]**2):
                    mono = x[:, 0]
                mono = np.pad(mono, (max(0, -left), max(0, right-total)))
                block = np.lib.stride_tricks.sliding_window_view(mono, width)[idx-idx[0]]
                power = np.abs(np.fft.rfft(block*window, n=fft, axis=-1))**2
                frames.append(np.stack([power[:, a:b].sum(axis=1) for a, b in zip(bounds, bounds[1:])], axis=1))
        self.env = np.sqrt(np.concatenate(frames)).astype("float32")
        self.level = self.env.max(axis=1)
        self.floor = max(1e-6, float(np.percentile(self.level, 98)) * .0008)
        self.flux = np.maximum(0, np.diff(self.env, axis=0, prepend=self.env[:1]))
        self.reference = np.maximum(self.floor, np.percentile(self.flux, 92, axis=0))
        self.wide = (self.flux / self.reference).sum(axis=1)

    def audible(self, sec):
        if not 0 <= sec < self.duration:
            return False
        i = round(sec * self.hz)
        return self.level[max(0, i-5):i+14].max(initial=0) > self.floor

    def attack(self, sec, band, radius_ms):
        import numpy as np
        i, r = round(sec*self.hz), max(1, round(radius_ms*.2))
        lo, hi = max(0, i-r), min(len(self.env), i+r+1)
        if hi <= lo or not self.audible(sec):
            return sec, False, 0.
        curve = self.flux[:, band] if band is not None else self.wide
        pivot = lo + int(np.argmax(curve[lo:hi]))
        local = curve[max(0, i-34):i+35]
        ref = self.reference[band] if band is not None else 1
        clear = curve[pivot] > max(ref*.65, float(np.median(local))*3.5)
        power = self.env[max(i-1, 0):i+13]
        energy = float(power[:, band].max(initial=0) if band is not None else power.max(initial=0))
        return pivot / self.hz if clear else sec, clear, energy


class TempoMap:
    def __init__(self, changes, ppq):
        self.ticks, self.times, self.steps = [0], [0.], [.5/ppq]
        for tick, tempo in sorted(changes, key=lambda v: v[0]):
            self.times.append(self.seconds(tick))
            self.ticks.append(tick)
            self.steps.append(tempo / (ppq*1e6))

    def seconds(self, tick):
        j = max(0, bisect_right(self.ticks, tick)-1)
        return self.times[j] + (tick-self.ticks[j])*self.steps[j]

    def tick(self, sec):
        j = max(0, bisect_right(self.times, sec)-1)
        return max(0, round(self.ticks[j]+(sec-self.times[j])/self.steps[j]))


def _drum(pitch):
    return (0 if pitch in (35, 36) else 1 if pitch in (37, 38, 40)
            else 2 if pitch in (42, 44, 46) else pitch)


def _band(pitch):
    key = _drum(pitch)
    return 0 if key == 0 else 2 if key == 1 else 3 if key == 2 else None


def suspect_ranges(rows, duration, full=False):
    """Adjacent attacks identify candidate *regions*, never candidate notes."""
    if full:
        return [(0., duration)]
    lanes = defaultdict(list)
    for sec, pitch in rows:
        k = _drum(pitch)
        if k in (0, 1, 2):
            lanes[k].append(sec)
    gaps = []
    for seq in lanes.values():
        seq.sort()
        for i in range(2, len(seq)-3):
            a, b = seq[i:i+2]
            spacing = max((a-seq[i-2])/2, (seq[i+3]-b)/2)
            if .055 <= spacing <= 1.6 and b-a > max(.78, spacing*2.6):
                gaps.append((a+.07, b-.07))
    merged = []
    for a, b in sorted(gaps):
        if merged and a < merged[-1][1]+.3:
            merged[-1] = (merged[-1][0], max(merged[-1][1], b))
        else:
            merged.append((a, b))
    return merged


def review_drums(rows, evidence, infer, mode):
    """One-to-one filtering with local acoustic support and an actual second pass."""
    regions = suspect_ranges(rows, evidence.duration, mode == "full")
    existing = defaultdict(list)
    zones = {family: suspect_ranges([(s, p) for s, p in rows if _drum(p) == family], evidence.duration)
             for family in (0, 1, 2)} if mode != "full" else {}
    pitches = {p for _, p in rows}
    for sec, pitch in rows:
        existing[_drum(pitch)].append(sec)
    for seq in existing.values():
        seq.sort()
    found = []
    for a, b in regions:
        # Do not decode quiet gaps. Limit auto review to suspected dropouts.
        if mode != "full" and (b-a > 15 or not evidence.level[int(a*200):int(b*200)].max(initial=0) > evidence.floor):
            continue
        for sec, pitch in infer(a, b):
            group = _drum(pitch)
            if group not in (0, 1, 2) or not a <= sec < b:
                continue
            seq = existing[group]
            if mode != "full":
                if pitch not in pitches or not any(lo <= sec < hi for lo, hi in zones[group]):
                    continue
            j = bisect_left(seq, sec)
            if any(abs(t-sec) <= .06 for t in seq[max(j-1, 0):j+1]):
                continue
            _, supported, _ = evidence.attack(sec, _band(pitch), 25)
            if not supported:
                continue
            seq.insert(j, sec)
            found.append((sec, pitch))
    return found


def replace_drum_track(data, hits):
    """Replace channel 10 notes only. Preserve conductor data, CCs and all pitched events."""
    import mido
    if not hits:
        return data
    m = mido.MidiFile(file=BytesIO(data))
    if m.type == 2 or m.ticks_per_beat <= 0:
        return data
    changes = []
    for track in m.tracks:
        pos = skipped = 0
        keep = []
        for msg in track:
            pos += msg.time
            if msg.type == "set_tempo":
                changes.append((pos, msg.tempo))
            if msg.type in ("note_on", "note_off") and msg.channel == 9:
                skipped += msg.time
            else:
                keep.append(msg.copy(time=msg.time + skipped))
                skipped = 0
        track[:] = keep
    clock = TempoMap(sorted(changes), m.ticks_per_beat)
    events = []
    last_off = {}
    # Repeated detectors can report the same attack twice. Combine identical
    # MIDI ticks before emitting note_off, otherwise an attack can last 0 ticks.
    valid = {}
    for hit in hits:
        try:
            a, b = float(hit["onset"]), float(hit["offset"])
            raw, v = float(hit["pitch"]), float(hit["velocity"])
            if not (0 <= a < b and math.isfinite(b) and 0 <= raw <= 127
                    and raw.is_integer() and 0 < v and math.isfinite(v)):
                continue
            key = (clock.tick(a), int(raw))
            end, strongest = valid.get(key, (0, 0))
            valid[key] = max(end, clock.tick(b)), max(strongest, min(v, 1))
        except (TypeError, ValueError, KeyError, OverflowError):
            continue
    for (tick, pitch), (end_tick, v) in sorted(valid.items()):
        if pitch in last_off:
            last_off[pitch][0] = min(last_off[pitch][0], tick)
        velocity = max(1, round(127*v))
        end = [max(tick+1, end_tick), mido.Message("note_off", channel=9, note=pitch, velocity=0)]
        events.extend([[tick, mido.Message("note_on", channel=9, note=pitch, velocity=velocity)], end])
        last_off[pitch] = end
    if not events:
        return data
    if m.type == 0:
        m.type = 1
    target = m.add_track("Drums - Dettato")
    tick = 0
    for pos, msg in sorted(events, key=lambda row: row[0]):
        target.append(msg.copy(time=pos-tick))
        tick = pos
    out = BytesIO()
    m.save(file=out)
    return out.getvalue()


def _part_notes(midi):
    """Absolute times and unambiguous fixed-program destinations per channel."""
    changes, pitched = [], []
    owners, unsafe = {}, set()
    destinations = defaultdict(set)
    for index, track in enumerate(midi.tracks):
        tick, programs, pending = 0, {}, defaultdict(deque)
        for msg in track:
            tick += msg.time
            if msg.type == "set_tempo":
                if not msg.tempo:
                    return None
                changes.append((tick, msg.tempo))
            if not hasattr(msg, "channel") or msg.channel == 9:
                continue
            channel = msg.channel
            if owners.setdefault(channel, index) != index:
                unsafe.add(channel)
            if msg.type == "program_change":
                programs[channel] = msg.program
                if tick:  # A second voice cannot rely on a moving patch.
                    unsafe.add(channel)
            if ((msg.type == "pitchwheel" and msg.pitch) or
                    (msg.type == "control_change" and msg.control in (0, 32) and msg.value)):
                unsafe.add(channel)
            if msg.type not in ("note_on", "note_off"):
                continue
            lane = pending[channel, msg.note]
            if msg.type == "note_on" and msg.velocity:
                gm = programs.get(channel, 0)
                destinations[channel].add((index, gm))
                lane.append((tick, gm, msg.velocity))
            elif lane:
                start, gm, velocity = lane.popleft()
                if tick > start:
                    pitched.append((start, tick, msg.note, gm, velocity))
        if any(pending.values()):
            # Unknown release time: adding a note could turn the old one off.
            return None
    clock = TempoMap(changes, midi.ticks_per_beat)
    routes = defaultdict(list)
    programs = set()
    for channel, parts in destinations.items():
        programs.update(gm for _, gm in parts)
        if channel not in unsafe and len(parts) == 1:
            index, gm = next(iter(parts))
            routes[gm].append((index, channel))
    rows = [(clock.seconds(a), clock.seconds(b), k, gm, v)
            for a, b, k, gm, v in sorted(pitched)]
    return clock, rows, set(owners), programs, routes


def _pitch_attack(wav, start, end, pitch, protect=False):
    """Require pitched energy rising against a local pre-attack, not a loud beat."""
    import numpy as np

    sr = wav.samplerate
    hz = 440 * 2 ** ((pitch - 69) / 12)
    # 18 cycles where possible. Only retain two small windows, even on long files.
    width = round(sr * min(.1, max(.05, 18 / hz), end - start))
    if width < max(32, .045 * sr) or hz >= .48 * sr:
        return False
    point = round(start * sr)
    left = point - round(.025 * sr) - width
    wav.seek(max(0, left))
    x = wav.read(point + width - max(0, left), dtype="float32", always_2d=True)
    if left < 0:
        x = np.pad(x, ((-left, 0), (0, 0)))
    if len(x) != point + width - left:
        return False
    # Opposite-polarity channels can cancel in a mono mix.
    mono = x.mean(axis=1)
    if x.shape[1] > 1 and np.mean(mono**2) < .08 * np.mean(x**2):
        mono = x[:, np.argmax(np.mean(x**2, axis=0))]
    y = np.stack((mono[:width], mono[-width:]))
    power = float(np.sqrt(np.mean(y[1]**2)))
    if not power > 1e-5:
        return False
    window = np.hanning(width)
    # Check adjacent semitones as well as the first three partials. A broad
    # low-frequency lobe alone is weak evidence for a neighbouring note.
    probes = np.array([2 ** (-1/12), 2 ** (1/12), 1, 2, 3]) * hz
    probes = probes[probes < .5 * sr]
    if len(probes) < 3:
        return False
    waves = np.exp((2j * np.pi / sr) * np.outer(probes, np.arange(width)))
    bands = 2 * abs(((y * window)[:, None, :] * waves).sum(axis=2)) / window.sum()
    pre, post = bands[:, 2:]
    if protect:
        # A quiet pitched peak in the earlier window vetoes retiming even
        # under a much louder simultaneous bass note or percussion hit.
        return post[0] >= 1e-5 and (post[0] > power * .18 or post[0] > 1.08 * max(bands[1, :2]))
    if post[0] * 1.04 < max(bands[1, :2]):
        return False
    # Reject drum transients and harmonics with no audible fundamental. A
    # sustained or decaying note must not vote for its own second attack.
    if post[0] < max(7e-5, power * .19):
        return False
    return (post[0] > 1.8 * pre[0] or
            (post[0] > .75 * pre[0] and np.linalg.norm(post) > 1.8 * np.linalg.norm(pre)))


def _late_attacks(midi, clock, groups):
    """Align only repeated short, unvoiced lead-ins whose releases agree.

    Require several different pitches with the same time bias. Leave isolated
    grace notes, simultaneous chords, arpeggio order and controller regions intact.
    """
    from statistics import median

    changes = defaultdict(dict)
    fences = {}
    for (index, channel, _), proposals in groups.items():
        batch = list(proposals.values())
        if len(batch) < 4:
            continue
        if index not in fences:
            stamps, tick = [], 0
            for msg in midi.tracks[index]:
                tick += msg.time
                if msg.type == "note_off" or (msg.type == "note_on" and not msg.velocity):
                    continue
                stamps.append(tick)
            fences[index] = stamps
        stamps = fences[index]
        centre = median(new - old for old, new, _ in batch)
        approved = []
        for old, new, pitch in batch:
            if abs(new - old - centre) > .035:
                continue
            # The only attack or boundary in the proposed move must be itself.
            first = bisect_left(stamps, clock.tick(max(0, old - .025)))
            last = bisect_right(stamps, clock.tick(new + .025))
            if last - first == 1:
                approved.append((old, new, pitch))
        if (len(approved) >= 4 and len({pitch for _, _, pitch in approved}) >= 3
                and approved[-1][0] - approved[0][0] >= .75):
            for old, new, pitch in approved:
                changes[index][clock.tick(old), channel, pitch] = clock.tick(new)
    return changes


def review_instruments(data, review_data, source, log=None):
    """Opt-in second opinion. Restore missing and consistently early pitched attacks.

    Both inputs are MIDI bytes from the same recording. The second detector's
    timebase is independent. Percussion is handled separately by drum review.
    """
    import mido
    import soundfile as sf

    if not data or not review_data or data == review_data:
        return data
    main, check = [mido.MidiFile(file=BytesIO(blob)) for blob in (data, review_data)]
    if any(m.type == 2 or m.ticks_per_beat <= 0 for m in (main, check)):
        return data
    primary, secondary = _part_notes(main), _part_notes(check)
    if not primary or not secondary:
        return data
    clock, notes, occupied, programs, routes = primary
    if not secondary[1] or not any(msg.type == "note_on" and msg.velocity for t in main.tracks for msg in t):
        return data

    # Prefix maxima catch long notes held across a later same-pitch attack
    # in another voice. Looking up a candidate is O(log n), not O(track size).
    spans = defaultdict(lambda: ([], [], []))
    for start, end, pitch, program, _ in notes:
        times, limits, arcs = spans[pitch]
        arcs.append((start, end, program))
        times.append(start)
        limits.append(max(limits[-1], end) if limits else end)
    # A coincident upper partial of the same predicted instrument is
    # ambiguous. Keep any such notes already played, never add them anew.
    parts = defaultdict(list)
    for start, _, pitch, gm, _ in secondary[1]:
        parts[gm, pitch].append(start)

    def overtone(sec, pitch, gm):
        for semitones in (12, 19, 24):
            lower = parts.get((gm, pitch - semitones), ())
            pos = bisect_left(lower, sec - .045)
            if pos < len(lower) and lower[pos] <= sec + .045:
                return True
        return False

    additions, prior, offsets = defaultdict(list), {}, defaultdict(dict)
    with sf.SoundFile(source) as wav:
        duration = len(wav) / wav.samplerate
        for a, b, pitch, gm, velocity in secondary[1]:
            b = min(duration, b)
            start, stop = clock.tick(a), clock.tick(b)
            if start >= stop or gm >= 120:
                continue
            begin, finish = clock.seconds(start), clock.seconds(stop)
            if begin <= prior.get(pitch, -1):
                continue
            if overtone(a, pitch, gm):
                continue
            times, limits, arcs = spans[pitch]
            i = bisect_right(times, max(begin + .075, finish + .004))
            if i and (times[i - 1] >= begin - .075 or limits[i - 1] >= begin - .004):
                old, end, program = arcs[i - 1]
                if (.08 < begin - old < min(.18, (end-old)/3) and end-old < .75
                        and abs(end-finish) <= .05 and len(routes[program]) == 1
                        and (i < 2 or limits[i - 2] < old)
                        and not _pitch_attack(wav, old, begin-.015, pitch, protect=True)
                        and _pitch_attack(wav, a, b, pitch)):
                    route = routes[program][0] + (gm,)
                    offsets[route].setdefault((old, pitch), (old, begin, pitch))
                continue
            if (gm in programs and len(routes[gm]) != 1) or not _pitch_attack(wav, a, b, pitch):
                continue
            additions[gm].append((begin, finish, pitch, velocity))
            prior[pitch] = max(begin + .075, finish + .004)

    moves = _late_attacks(main, clock, offsets)
    extra = defaultdict(list)
    free = [c for c in range(16) if c != 9 and c not in occupied]
    count = created = 0
    for gm, found in sorted(additions.items(), key=lambda item: -len(item[1])):
        if gm in programs:
            index, channel = routes[gm][0]
        else:
            # A single chord or repeatedly split tail cannot establish a new timbre.
            if not free or found[-1][0] - found[0][0] < .15 or len({n[2] for n in found}) < 2:
                continue
            channel = free.pop(0)
            main.type = 1
            index = len(main.tracks)
            track = main.add_track(f"GM {gm + 1} - Dettato")
            track.append(mido.Message("program_change", channel=channel, program=gm))
            created += 1
        events = extra[index]
        for a, b, pitch, velocity in found:
            start = clock.tick(a)
            stop = max(start + 1, clock.tick(b))
            events.append((start, mido.Message("note_on", channel=channel, note=pitch, velocity=velocity)))
            events.append((stop, mido.Message("note_off", channel=channel, note=pitch, velocity=0)))
        count += len(found)
    for index in moves.keys() | extra.keys():
        track, changes = main.tracks[index], moves[index]
        events, tick = [], 0
        for msg in track:
            tick += msg.time
            pos = tick
            if msg.type == "note_on" and msg.velocity:
                pos = changes.get((tick, msg.channel, msg.note), tick)
            events.append((pos, msg))
        events.extend(extra[index])
        track.clear()
        tick = 0
        for pos, msg in sorted(events, key=lambda row: row[0]):
            track.append(msg.copy(time=pos - tick))
            tick = pos
    moved = sum(len(changes) for changes in moves.values())
    if log:
        log(f"[乐器复核] 起音修正 {moved} · 补入 {count} 个音符 · 新增 {created} 个声部")
    if not (count or moved):
        return data
    result = BytesIO()
    main.save(file=result)
    return result.getvalue()


def _decay_artifacts(notes, clock, ev):
    """Identify implausible bursts or stuck chord retriggers in the last release.

    Never raise the audibility threshold: quiet accompaniment and isolated notes
    can be genuine. Only inspect the last 1.5 s of activity, and require both a
    measured fade and at least 200 ms of silence after it.
    """
    import numpy as np

    if len(notes) < 10:
        return set()
    active = ev.level > ev.floor
    end = len(active) - int(np.argmax(active[::-1]))
    if len(active) - end < ev.hz // 5:
        return set()
    final = end / ev.hz

    def fading(sec):
        # Compare each 50 ms band's peak to the previous bin. Offset the bins
        # to include a slightly early attack in the first candidate bin.
        step = ev.hz // 20
        first = round(sec * ev.hz) - step - round(.015 * ev.hz)
        if first < 0:
            return False
        block = ev.env[first:end+step]
        peaks = block[:len(block)//step*step].reshape(-1, step, 4).max(axis=1)
        if len(peaks) < 3 or min(peaks[0].max(), peaks[1].max()) < 32 * ev.floor:
            return False
        if np.any(peaks[1:] > 1.35 * np.maximum(peaks[:-1], ev.floor * .5)):
            return False
        # An abrupt cut to silence is not a natural release.
        tail = ev.level[first+step:end]
        return np.count_nonzero((tail > ev.floor) & (tail < .4 * peaks[0].max())) >= ev.hz * .06

    groups = defaultdict(list)
    for ti, on, off, program in reversed(notes):
        sec = clock.seconds(on[0])
        if sec < final - 1.5:
            break
        if sec <= final + .025:
            msg = on[1]
            groups[on[0]].append(((ti, msg.channel, program, msg.note), clock.seconds(off[0]) - sec, id(on)))

    remove, runs = set(), defaultdict(list)
    for tick, group in sorted(groups.items()):
        sec = clock.seconds(tick)
        # Many simultaneous pitches lasting only a few decoder frames.
        flash = [(key[-1], ref) for key, dur, ref in group if 0 < dur <= .025]
        if (len(flash) >= 16 and len({pitch for pitch, _ in flash}) >= 12
                and final - sec <= .45 and fading(sec)):
            remove.update(ref for _, ref in flash)
        # Keep single voices, percussion rolls and sustained notes out of
        # consideration even when they coincide with a suspicious chord.
        chord = [(key, dur, ref) for key, dur, ref in group if key[1] != 9 and .04 <= dur <= .2]
        if len({key[-1] for key, _, _ in chord}) >= 2:
            runs[tuple(sorted(key for key, _, _ in chord))].append((sec, chord))

    for run in runs.values():
        if len(run) < 5 or final - run[-1][0] > .2:
            continue
        gaps = [b[0] - a[0] for a, b in zip(run, run[1:])]
        if max(gaps) > 1.25 * min(gaps):
            continue
        # Require lockstep note-offs right at the next onset, including
        # consistent duration for the last chord.
        if any(abs(dur - gap) > .015 for (_, chord), gap in zip(run, gaps + gaps[-1:])
               for _, dur, _ in chord):
            continue
        if fading(run[0][0]):
            remove.update(ref for _, chord in run for _, _, ref in chord)
    return remove


def refine(data, source, params, log=None, infer=None):
    import mido
    import numpy as np
    strength = _number(params, "velocity_detail", 0, 0, 100)
    radius = _number(params, "onset_detail_ms", 0, 0, 40)
    review = params.get("drum_review", "off")
    trim = params.get("silence_guard", True)
    if not (trim or strength or radius or infer and review in ("gaps", "full")):
        return data
    m = mido.MidiFile(file=BytesIO(data))
    if m.type == 2 or m.ticks_per_beat <= 0:
        return data
    tracks, changes, notes = [], [], []
    drum_track = None
    for ti, track in enumerate(m.tracks):
        tick, pending, events, programs = 0, defaultdict(deque), [], {}
        tracks.append(events)
        for msg in track:
            tick += msg.time
            record = [tick, msg]
            events.append(record)
            if msg.type == "set_tempo":
                changes.append((tick, msg.tempo))
            if msg.type == "program_change":
                programs[msg.channel] = msg.program
            if msg.type == "note_on" and msg.velocity:
                if msg.channel == 9:
                    drum_track = ti
                pending[msg.channel, msg.note].append((record, programs.get(msg.channel, 0)))
            elif msg.type in ("note_on", "note_off") and pending[msg.channel, msg.note]:
                on, program = pending[msg.channel, msg.note].popleft()
                notes.append((ti, on, record, program))
    if not notes:
        return data
    clock = TempoMap(changes, m.ticks_per_beat)
    ev = Evidence(source)
    discarded, dynamics, moved = set(), defaultdict(list), 0
    percussion = []
    # Never move the start of a note past a
    # neighbour of the same pitch or a controller/program change.
    fences = defaultdict(list)
    for ti, track in enumerate(tracks):
        for t, msg in track:
            if msg.type in ("control_change", "program_change", "pitchwheel"):
                fences[ti, msg.channel].append(t)
    prior = {}
    notes.sort(key=lambda n: n[1][0])
    artifacts = _decay_artifacts(notes, clock, ev) if trim else set()
    for ti, on, off, program in notes:
        t, msg = on
        start = clock.seconds(t)
        if start >= ev.duration or (trim and (id(on) in artifacts or not ev.audible(start))):
            discarded.update((id(on), id(off)))
            continue
        drum = msg.channel == 9
        if drum:
            percussion.append((start, msg.note))
        if radius or strength:
            band = _band(msg.note) if drum else (0 if msg.note < 47 else 1 if msg.note < 81 else 2)
            near, supported, energy = ev.attack(start, band, radius or 20)
            if strength and energy:
                dynamics[ti, msg.channel, program, _drum(msg.note) if drum else -1].append((msg, energy))
            if radius and supported and abs(near-start) <= radius*.001:
                dest = clock.tick(near)
                edges = fences[ti, msg.channel]
                prev = prior.get((ti, msg.channel, msg.note), 0)
                if (prev <= dest < off[0] and dest != t and
                        bisect_right(edges, t) == bisect_right(edges, dest)):
                    on[0] = dest
                    moved += 1
        off[0] = max(on[0]+1, min(off[0], clock.tick(ev.duration)))
        prior[ti, msg.channel, msg.note] = off[0]
    if len(discarded) == 2*len(notes):
        raise NoSignal("识别的音符全部落在静音区或录音结束之后")
    for series in dynamics.values():
        if len(series) < 3:
            continue
        median = float(np.median([e for _, e in series]))
        for msg, energy in series:
            delta = min(22., max(-32., 11.5*math.log2(energy/median)))
            msg.velocity = max(1, min(127, round(msg.velocity + strength*.01*delta)))
    found = []
    if infer and review in ("gaps", "full"):
        found = review_drums(percussion, ev, infer, review)
        if found and drum_track is None:
            drum_track = len(tracks)
            m.tracks.append(mido.MidiTrack())
            tracks.append([[0, mido.MetaMessage("track_name", name="Drums")]])
        for sec, pitch in found:
            a = clock.tick(sec)
            b = max(a+1, clock.tick(min(sec+.045, ev.duration)))
            tracks[drum_track].extend([[a, mido.Message("note_on", channel=9, note=pitch, velocity=86)],
                                       [b, mido.Message("note_off", channel=9, note=pitch, velocity=0)]])
    if log:
        log("[原音复核] 静音剔除 %d · 鼓点恢复 %d · 起音对齐 %d · 力度声部 %d" %
            (len(discarded)//2, len(found), moved, len(dynamics)))
    for track, records in zip(m.tracks, tracks):
        track.clear()
        last = 0
        original_end = max((t for t, msg in records if msg.type == "end_of_track"), default=0)
        for record in sorted(records, key=lambda e: e[0]):
            tick, msg = record
            if id(record) in discarded or msg.type == "end_of_track":
                continue
            track.append(msg.copy(time=tick-last))
            last = tick
        track.append(mido.MetaMessage("end_of_track", time=max(0, min(original_end, clock.tick(ev.duration)) - last)))
    result = BytesIO()
    m.save(file=result)
    return result.getvalue()


class NoSignal(ValueError):
    pass


def with_bpm(data, bpm):
    """Change beat labelling without time-stretching the performance."""
    import mido
    midi = mido.MidiFile(file=BytesIO(data))
    if midi.type == 2 or not midi.tracks or midi.ticks_per_beat <= 0:
        return data
    changes = []
    for track in midi.tracks:
        tick = 0
        for msg in track:
            tick += msg.time
            if msg.type == "set_tempo":
                changes.append((tick, msg.tempo))
    before = TempoMap(changes, midi.ticks_per_beat)
    tempo = mido.bpm2tempo(max(20, min(240, bpm)))
    after = TempoMap([(0, tempo)], midi.ticks_per_beat)
    for idx, track in enumerate(midi.tracks):
        old, tick, out = 0, 0, []
        if idx == 0:
            out.append(mido.MetaMessage("set_tempo", tempo=tempo))
        for msg in track:
            old += msg.time
            if msg.type != "set_tempo":
                position = after.tick(before.seconds(old))
                out.append(msg.copy(time=position-tick))
                tick = position
        track[:] = out
    result = BytesIO()
    midi.save(file=result)
    return result.getvalue()


def checked(data, source, params, log=None, infer=None):
    try:
        refined = refine(data, source, params, log, infer)
        bpm = _number(params, "performance_bpm", 0, 0, 240)
        return with_bpm(refined, bpm) if bpm else refined
    except NoSignal:
        raise
    except (OSError, RuntimeError, ValueError, EOFError, ImportError) as exc:
        if log:
            log("[原音复核] 跳过，保留原结果 · %s" % str(exc)[:150])
        return data
