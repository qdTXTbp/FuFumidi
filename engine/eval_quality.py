# -*- coding: utf-8 -*-
"""
P1-3 质量基准：MIDI 对齐指标 + 确定性合成样本 + 自检
====================================================
为什么要"确定性合成样本"：仓库里没有 6 首固定的人工标注曲（版权/体积），而质量门禁必须
能在任何机器上复现。这里用参数化合成生成 6 个用例的 WAV + 真值 MIDI（同一个音符表既渲染
音频又写 MIDI，所以真值是精确的）。真实模型跑出来后用 --gt/--pred 或 --pred-dir 对同一批
真值算指标，指标口径与这里一致。

指标口径（与 v6 计划 P1-3 对齐）：
  · note  F1：音高一致 + 起点误差 ≤ onset_tol（默认 50ms）；贪心一对一匹配
  · onset F1：唯一化后的 onset 时间集合（±tol）匹配
  · pedal F1：CC64 踏板区间（≥64 视为踩下）
音频侧只做基本校验（时长/峰值/RMS），音色质量属于听感，不塞进数字门禁。

用法：
  python engine/eval_quality.py --synth-dir engine/tests/quality
  python engine/eval_quality.py --gt a.mid --pred b.mid --json
  python engine/eval_quality.py --self-test --json
  python engine/eval_quality.py --pred-dir engine/tests/quality/pred --json
"""
import argparse
import json
import math
import os
import sys
import wave

try:
    import numpy as np
except Exception as e:  # pragma: no cover
    print(json.dumps({"ok": False, "error": "numpy 不可用：" + str(e)}), file=sys.stderr)
    sys.exit(2)
try:
    import mido
except Exception as e:  # pragma: no cover
    print(json.dumps({"ok": False, "error": "mido 不可用：" + str(e)}), file=sys.stderr)
    sys.exit(2)

TPB = 480
BPM = 120
BEAT_SEC = 60.0 / BPM
ONSET_TOL = 0.05


# ---------------------------------------------------------------- MIDI 读写

def load_midi(path):
    """Read onsets in wire order, preserving the program/bank at NoteOn.

    CC0/32 select the bank of the next program change. Program/channel state is
    shared across tracks, whereas each overlapping same-key attack owns its
    own velocity, patch, track and release.
    """
    import heapq
    from collections import defaultdict, deque

    mid = mido.MidiFile(path)
    if mid.type == 2 or mid.ticks_per_beat <= 0:
        raise ValueError("Use a synchronous MIDI timeline with positive PPQ")

    def stream(track, track_no):
        tick = 0
        for order, message in enumerate(track):
            tick += message.time
            yield tick, track_no, order, message

    tempo, last, t = 500000, 0, 0.0
    active = defaultdict(deque)
    programs, banks, pending = [0]*16, [0]*16, [0]*16
    notes, pedal, orphans, invalid = [], [], 0, 0
    streams = [stream(track, i) for i, track in enumerate(mid.tracks)]
    for tick, ti, _, msg in heapq.merge(*streams):
        if tick != last:
            t += mido.tick2second(tick-last, mid.ticks_per_beat, tempo)
            last = tick
        if msg.type == "set_tempo":
            tempo = msg.tempo
            continue
        if not hasattr(msg, "channel"):
            continue
        ch = msg.channel
        if msg.type == "program_change":
            programs[ch], banks[ch] = msg.program, pending[ch]
        elif msg.type == "note_on" and msg.velocity > 0:
            active[ch, msg.note].append((t, msg.velocity, programs[ch], banks[ch], ti))
        elif msg.type in ("note_off", "note_on"):
            stack = active.get((ch, msg.note))
            if not stack:
                orphans += 1
                continue
            st, vel, program, bank, source = stack.popleft()
            if st >= t:
                invalid += 1
                continue
            notes.append({"start": round(st, 6), "end": round(t, 6), "program": program,
                          "pitch": msg.note, "velocity": vel, "channel": ch, "track": source,
                          "bank": bank})
        elif msg.type == "control_change":
            if msg.control == 0:
                pending[ch] = (msg.value << 7) | (pending[ch] & 127)
            elif msg.control == 32:
                pending[ch] = (pending[ch] & (127 << 7)) | msg.value
            elif msg.control == 64:
                pedal.append({"time": round(t, 6), "value": msg.value, "channel": ch})
    notes.sort(key=lambda n: (n["start"], n["pitch"]))
    return {"path": path, "notes": notes, "pedal": pedal,
            "duration": round(t, 6), "orphanOff": orphans, "invalid": invalid,
            "unclosed": sum(map(len, active.values()))}


def pedal_intervals(events, with_channel=False):
    """Pair CC64 edges on the same channel. Repeated downs do not restart a hold."""
    out, down = [], {}
    for e in sorted(events, key=lambda x: x["time"]):
        ch = e.get("channel", 0)
        if e["value"] >= 64:
            down.setdefault(ch, e["time"])
        elif ch in down:
            interval = (down.pop(ch), e["time"])
            out.append((ch, *interval) if with_channel else interval)
    return out


def write_midi(path, notes, pedal_events=None):
    mid = mido.MidiFile(ticks_per_beat=TPB)
    track = mido.MidiTrack()
    mid.tracks.append(track)
    evs = []
    for n in notes:
        tick = int(round(n["start"] / BEAT_SEC * TPB))
        off = int(round(n["end"] / BEAT_SEC * TPB))
        ch = int(n.get("channel", 0))
        if "program" in n:
            evs.append((tick, 1, mido.Message("program_change", program=n["program"], channel=ch, time=0)))
        evs.append((tick, 1, mido.Message("note_on", note=int(n["pitch"]), velocity=int(n["velocity"]), channel=ch, time=0)))
        evs.append((max(tick + 1, off), 0, mido.Message("note_off", note=int(n["pitch"]), velocity=0, channel=ch, time=0)))
    for p in pedal_events or []:
        tick = int(round(p["time"] / BEAT_SEC * TPB))
        evs.append((tick, 2, mido.Message("control_change", control=64, value=int(p["value"]), channel=int(p.get("channel", 0)), time=0)))
    evs.sort(key=lambda x: (x[0], x[1]))
    last = 0
    for tick, _rank, msg in evs:
        msg = msg.copy(time=max(0, tick - last))
        last = tick
        track.append(msg)
    track.append(mido.MetaMessage("end_of_track", time=0))
    mid.save(path)
    return path


def synth_wav(path, notes, sr=22050, pedal_events=None):
    """把同一份音符表渲染成 WAV：正弦 + 二次谐波 + ADSR；CC64 延音把 release 拉长。"""
    if not notes:
        dur = 0.5
        data = np.zeros(int(sr * dur), dtype=np.float32)
    else:
        end = max(n["end"] for n in notes) + 0.6
        sustain = pedal_intervals(pedal_events or [])
        dur = max(end, (max((e for s, e in sustain), default=0.0) + 0.4))
        data = np.zeros(int(sr * dur) + 1, dtype=np.float32)
        rng = np.random.default_rng(20261018)
        for n in notes:
            f = 440.0 * (2 ** ((n["pitch"] - 69) / 12.0))
            a = max(0.0, n["start"])
            b = n["end"]
            # 踏板把音尾延长（最多 1.2s）
            ext = 0.0
            for s, e in sustain:
                if s <= a < e:
                    ext = max(ext, min(1.2, e - b))
            length = max(0.05, (b - a) + ext)
            i0 = int(a * sr)
            i1 = min(len(data), int((a + length) * sr) + int(0.4 * sr))
            if i1 <= i0:
                continue
            tt = np.arange(i1 - i0) / sr
            atk = 0.01
            dec = 0.12
            sus = 0.55
            rel = 0.25
            env = np.ones_like(tt)
            env = np.where(tt < atk, tt / atk, env)
            env = np.where((tt >= atk) & (tt < atk + dec), 1.0 - (1.0 - sus) * (tt - atk) / dec, env)
            env = np.where(tt >= atk + dec, sus, env)
            rel_start = max(0.0, length - rel)
            env = np.where(tt > rel_start, sus * np.clip(1.0 - (tt - rel_start) / rel, 0.0, 1.0), env)
            wave_ = np.sin(2 * np.pi * f * tt) + 0.28 * np.sin(4 * np.pi * f * tt) + 0.08 * np.sin(6 * np.pi * f * tt)
            amp = 0.16 * (n["velocity"] / 127.0)
            data[i0:i1] += (amp * env * wave_).astype(np.float32)
        peak = float(np.max(np.abs(data))) if len(data) else 0.0
        if peak > 0.98:
            data *= 0.98 / peak
        data = data + rng.normal(0, 0.0008, data.shape).astype(np.float32)  # 极轻底噪，避免"完美静音"退化
        data = np.clip(data, -1.0, 1.0)
    pcm = (data * 32767.0).astype(np.int16)
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(pcm.tobytes())
    return {"path": path, "duration": round(len(data) / sr, 3), "peak": round(float(np.max(np.abs(data))) if len(data) else 0.0, 4),
            "rms": round(float(np.sqrt(np.mean(data ** 2))) if len(data) else 0.0, 4), "sampleRate": sr}


# ---------------------------------------------------------------- 指标

def _label(n, scope):
    channel = n.get("channel", 0)
    if scope == "channel":
        return channel
    if scope == "preset":
        return "%s:%d:%d" % ("drum" if channel == 9 else "tone", n.get("bank", 0), n.get("program", 0))
    if scope == "family":
        return "drums" if channel == 9 else n.get("program", 0)//8
    if scope == "instrument":
        return "drums" if channel == 9 else n.get("program", 0)
    return "*"


def _matched_times(a, b, tol):
    # Oldest feasible pair first maximises cardinality on a sorted timeline.
    a, b = sorted(a), sorted(b)
    i = j = hit = 0
    while i < len(a) and j < len(b):
        if abs(a[i] - b[j]) <= tol + 1e-9:
            hit += 1
            i += 1
            j += 1
        elif a[i] < b[j]:
            i += 1
        else:
            j += 1
    return hit


def _result(hit, ng, npred):
    return _prf(hit / npred if npred else float(not ng), hit / ng if ng else float(not npred))


def note_stats(gt_notes, pred_notes, tol=ONSET_TOL, scope="pitch"):
    groups, counts = {}, {}
    for side, seq in enumerate((gt_notes, pred_notes)):
        for n in seq:
            tag = _label(n, scope)
            groups.setdefault((tag, n["pitch"]), ([], []))[side].append(n["start"])
            counts.setdefault(tag, [0, 0, 0])[side + 1] += 1
    for (tag, _), (a, b) in groups.items():
        counts[tag][0] += _matched_times(a, b, tol)
    hit = sum(row[0] for row in counts.values())
    return dict(_result(hit, len(gt_notes), len(pred_notes)), matched=hit,
                groups={str(k): dict(_result(*v), matched=v[0], expected=v[1], found=v[2])
                        for k, v in counts.items()})


def match_notes(gt_notes, pred_notes, tol=ONSET_TOL):
    return note_stats(gt_notes, pred_notes, tol)["matched"]


def onset_f1(gt_notes, pred_notes, tol=ONSET_TOL):
    gt, pr = ({n["start"] for n in seq} for seq in (gt_notes, pred_notes))
    return _result(_matched_times(gt, pr, tol), len(gt), len(pr))


def pedal_f1(gt_events, pred_events, tol=0.05):
    gt, pr = (sorted(pedal_intervals(events, True)) for events in (gt_events, pred_events))
    i = j = hit = 0
    while i < len(gt) and j < len(pr):
        ch, start, end = gt[i]
        c, x, y = pr[j]
        if c == ch and abs(start-x) <= tol+1e-9 and abs(end-y) <= 2*tol+1e-9:
            hit += 1
            i += 1
            j += 1
        elif c < ch or (c == ch and (x < start-tol or y < end-2*tol)):
            j += 1
        else:
            i += 1
    return _result(hit, len(gt), len(pr))


def _prf(p, r):
    f1 = (2 * p * r / (p + r)) if (p + r) else 0.0
    return {"precision": round(p, 4), "recall": round(r, 4), "f1": round(f1, 4)}


# Diagnostic protocol v1. Match independently for each tolerance (matching
# first on onset alone and subsequently testing velocity loses valid pairs).
def _pairs(reference, prediction, tol, accept=None):
    from bisect import bisect_left, bisect_right
    from collections import Counter, defaultdict, deque

    def key(note):
        return note["pitch"], note.get("channel") == 9

    indexes = defaultdict(list)
    times = {}
    for j, note in enumerate(prediction):
        indexes[key(note)].append(j)
    for k, ids in indexes.items():
        ids.sort(key=lambda i: prediction[i]["start"])
        times[k] = [prediction[i]["start"] for i in ids]

    coincident = Counter((key(n), n["start"]) for n in reference)

    def candidates(i):
        x = reference[i]
        k = key(x)
        if k not in indexes:
            return ()
        a = bisect_left(times[k], x["start"]-tol-1e-9)
        b = bisect_right(times[k], x["start"]+tol+1e-9)
        # A coincident unison must not count as a piano error just because
        # a co-incident guitar was listed after it and omitted by the model.
        unison = coincident[k, x["start"]] > 1
        def rank(j):
            y = prediction[j]
            wrong = _label(x, "instrument") != _label(y, "instrument")
            error = abs(y["start"]-x["start"])
            tie = (wrong, error) if unison else (error, wrong)
            return (*tie, abs(y["end"]-x["end"]), j)
        return sorted((j for j in indexes[k][a:b] if accept is None or accept(x, prediction[j])), key=rank)

    matched, owner = {}, {}
    # Reserve supported timbres first only among competing unisons. The
    # augmenting path below still maximises cardinality for every metric.
    def priority(i):
        n = reference[i]
        if coincident[key(n), n["start"]] <= 1:
            return 0
        return int(not any(_label(n, "instrument") == _label(prediction[j], "instrument")
                           for j in candidates(i)))
    for first in sorted(range(len(reference)), key=priority):
        queue = deque([first])
        previous = {}
        while queue:
            i = queue.popleft()
            for j in candidates(i):
                if j in previous:
                    continue
                previous[j] = i
                if j in owner:
                    queue.append(owner[j])
                    continue
                while j is not None:
                    i = previous[j]
                    old = matched.get(i)
                    matched[i], owner[j] = j, i
                    j = old
                queue.clear()
                break
    return matched


def extend_notes(data):
    """Audible pedal view in addition to, never in place of, raw key release."""
    from bisect import bisect_right
    from collections import defaultdict
    spans, pressed = defaultdict(list), {}
    for e in sorted(data.get("pedal", []), key=lambda x: x["time"]):
        ch = e.get("channel", 0)
        if e["value"] >= 64:
            pressed.setdefault(ch, e["time"])
        elif ch in pressed:
            spans[ch].append((pressed.pop(ch), e["time"]))
    for ch, t in pressed.items():
        if data.get("duration", 0) > t:
            spans[ch].append((t, data["duration"]))
    result, following = [], {}
    for n in reversed(sorted(data["notes"], key=lambda x: x["start"])):
        ch, end = n.get("channel", 0), n["end"]
        key = ch, n["pitch"]
        rows = spans[ch]
        i = bisect_right(rows, (end, math.inf))-1
        if ch != 9 and i >= 0 and end < rows[i][1]:
            end = max(end, min(rows[i][1], following.get(key, math.inf)))
        result.append(dict(n, end=end))
        following[key] = n["start"]
    result.reverse()
    return result


def frame_f1(gt_notes, pred_notes):
    """10 ms frame centres, union of active pitched keys, no dense piano roll."""
    from collections import defaultdict

    def bins(notes):
        spans, total = defaultdict(list), 0
        for n in sorted(notes, key=lambda v: v["start"]):
            if n.get("channel") == 9:
                continue
            a, b = (math.ceil(n[field]*100-.5-1e-9) for field in ("start", "end"))
            if b <= a:
                continue
            events = spans[n["pitch"]]
            if events and a <= events[-1][1]:
                total += max(0, b-events[-1][1])
                events[-1][1] = max(b, events[-1][1])
            else:
                total += b-a
                events.append([a, b])
        return spans, total

    a, na = bins(gt_notes)
    b, nb = bins(pred_notes)
    hit = 0
    for pitch in a.keys() & b.keys():
        x, y = a[pitch], b[pitch]
        i = j = 0
        while i < len(x) and j < len(y):
            hit += max(0, min(x[i][1], y[j][1])-max(x[i][0], y[j][0]))
            if x[i][1] <= y[j][1]:
                i += 1
            else:
                j += 1
    return dict(_result(hit, na, nb), matched=hit, expected=na, found=nb)


def instrument_report(gt, prediction, tol=ONSET_TOL):
    """Independent musical metrics. Never treat one recogniser as truth for another."""
    from collections import Counter, defaultdict

    ref, found = gt["notes"], prediction["notes"]
    def drum(n):
        return n.get("channel", 0) == 9
    melodic = [n for n in ref if not drum(n)]
    played = [n for n in found if not drum(n)]
    sustained = extend_notes(gt)
    sustained_pr = extend_notes(prediction)
    extended = [n for n in sustained if not drum(n)]
    extended_pr = [n for n in sustained_pr if not drum(n)]
    def offset(x, y):
        return abs(x["end"]-y["end"]) <= max(.05, (x["end"]-x["start"])*.2)+1e-9
    def velocity(x, y):
        return abs(x["velocity"]-y["velocity"]) <= 12
    def aligned(a, b, criterion):
        m = len(_pairs(a, b, tol, criterion))
        return dict(_result(m, len(a), len(b)), matched=m, expected=len(a), found=len(b))
    def label(n):
        return str(_label(n, "instrument"))
    mapping = _pairs(ref, found, tol)
    claimed = set(mapping.values())
    matrix = defaultdict(Counter)
    onset, release, dynamics = [], [], []
    wrong = 0
    coincidence = Counter((n["pitch"], n["start"]) for n in melodic)
    for i, n in enumerate(ref):
        other = found[mapping[i]] if i in mapping else None
        matrix[label(n)][label(other) if other else "miss"] += 1
        if other is not None:
            wrong += int(label(n) != label(other))
            onset.append((other["start"]-n["start"])*1000)
            if not drum(n):
                release.append((other["end"]-n["end"])*1000)
                dynamics.append(other["velocity"]-n["velocity"])
    for j, n in enumerate(found):
        if j not in claimed:
            matrix["extra"][label(n)] += 1
    def errors(values):
        if not values:
            return None
        xs = sorted(abs(x) for x in values)
        return {"mae": round(sum(xs)/len(xs), 3), "bias": round(sum(values)/len(values), 3),
                "p95": round(xs[math.ceil(len(xs)*.95)-1], 3), "n": len(xs)}
    def subset(predicate):
        idx = [i for i, n in enumerate(ref) if predicate(n)]
        matched = sum(i in mapping for i in idx)
        correct = sum(i in mapping and label(ref[i]) == label(found[mapping[i]]) for i in idx)
        return {"expected": len(idx), "matched": matched, "correctProgram": correct,
                "recall": round(matched/len(idx), 4) if idx else None}
    gt_pedal, pred_pedal = gt.get("pedal", []), prediction.get("pedal", [])
    pedal = dict(pedal_f1(gt_pedal, pred_pedal, tol),
                 expected=len(pedal_intervals(gt_pedal)), found=len(pedal_intervals(pred_pedal)))
    result = {
        "onset": onset_f1(ref, found, tol), "pedal": pedal,
        "protocol": "fufu-v1", "matched": len(mapping), "incorrectProgram": wrong,
        "miss": len(ref)-len(mapping), "extra": len(found)-len(mapping),
        "confusion": {k: dict(v) for k, v in matrix.items()},
        "pitched": note_stats(melodic, played, tol),
        "pitchedProgram": note_stats(melodic, played, tol, "instrument"),
        "family": note_stats(melodic, played, tol, "family"),
        "bankProgram": note_stats(ref, found, tol, "preset"),
        "drum": note_stats([n for n in ref if drum(n)], [n for n in found if drum(n)], tol),
        "offset": aligned(melodic, played, offset),
        "offsetExtended": aligned(extended, extended_pr, offset),
        "velocity": aligned(melodic, played, velocity),
        "frame": frame_f1(melodic, played), "frameExtended": frame_f1(extended, extended_pr),
        "onsetMs": errors(onset), "releaseMs": errors(release), "velocityDelta": errors(dynamics),
        "weak": subset(lambda n: not drum(n) and n["velocity"] <= 55),
        "unison": subset(lambda n: not drum(n) and coincidence[n["pitch"], n["start"]] > 1),
        "structural": {k: prediction.get(k, 0) for k in ("orphanOff", "invalid", "unclosed")},
    }

    # No positive or negative observations is not perfect performance.
    for name in ("pitched", "pitchedProgram", "family", "bankProgram", "drum"):
        item = result[name]
        for field in ("expected", "found"):
            item[field] = sum(x[field] for x in item["groups"].values())
    for item in result.values():
        if isinstance(item, dict) and "f1" in item and item.get("expected") == item.get("found") == 0:
            item.update(precision=None, recall=None, f1=None)
    return result


def eval_pair(gt_path, pred_path):
    gt = load_midi(gt_path)
    pr = load_midi(pred_path)
    note_m = match_notes(gt["notes"], pr["notes"])
    p = note_m / len(pr["notes"]) if pr["notes"] else (1.0 if not gt["notes"] else 0.0)
    r = note_m / len(gt["notes"]) if gt["notes"] else (1.0 if not pr["notes"] else 0.0)
    return {
        "gt": os.path.basename(gt_path), "pred": os.path.basename(pred_path),
        "gtNotes": len(gt["notes"]), "predNotes": len(pr["notes"]),
        "note": _prf(p, r),
        "instrument": note_stats(gt["notes"], pr["notes"], scope="instrument"),
        "channel": note_stats(gt["notes"], pr["notes"], scope="channel"),
        "detail": instrument_report(gt, pr),
        "onset": onset_f1(gt["notes"], pr["notes"]),
        "pedal": pedal_f1(gt["pedal"], pr["pedal"]),
        "durationErrorSec": round(abs(gt["duration"] - pr["duration"]), 3),
    }


# ---------------------------------------------------------------- 6 个确定性用例

def case_defs():
    def note(start_beats, dur_beats, pitch, vel=100, ch=0):
        return {"start": start_beats * BEAT_SEC, "end": (start_beats + dur_beats) * BEAT_SEC, "pitch": pitch, "velocity": vel, "channel": ch}

    cases = []
    # 1) 单旋律（C 大调音阶，8 拍）
    mel = [60, 62, 64, 65, 67, 69, 71, 72]
    cases.append(("case1_melody", [note(i * 0.5, 0.5, p) for i, p in enumerate(mel)], []))
    # 2) 三和弦（C F G C，各 1 小节）
    chords = []
    for b, pcs in [(0, [60, 64, 67]), (2, [65, 69, 72]), (4, [67, 71, 74]), (6, [60, 64, 67])]:
        for pc in pcs:
            chords.append(note(b, 2, pc, 90))
    cases.append(("case2_chords", chords, []))
    # 3) 快速音阶（16 分音符 32 个）
    fast = []
    for i in range(32):
        p = 60 + [0, 2, 4, 5, 7, 9, 11, 12][i % 8]
        fast.append(note(i * 0.25, 0.2, p, 85))
    cases.append(("case3_fast", fast, []))
    # 4) 踏板：两小节和弦，CC64 踩住
    ped_notes = []
    for b, pcs in [(0, [60, 64, 67]), (2, [65, 69, 72])]:
        for pc in pcs:
            ped_notes.append(note(b, 1, pc, 95))
    ped = [{"time": 0.0, "value": 127}, {"time": 3.0, "value": 0}]
    cases.append(("case4_pedal", ped_notes, ped))
    # 5) 宽音域（C2..C6）
    wide = [note(i * 0.5, 0.5, 36 + i * 5, 90) for i in range(10)]
    cases.append(("case5_wide", wide, []))
    # 6) 力度与休止（强弱交替 + 空拍）
    dyn = []
    for i in range(12):
        if i % 4 == 3:
            continue
        dyn.append(note(i * 0.5, 0.4, 60 + (i % 5), 40 if i % 2 else 120))
    cases.append(("case6_dynamics", dyn, []))
    return cases


def synth_cases(out_dir):
    os.makedirs(out_dir, exist_ok=True)
    out = []
    for name, notes, pedal in case_defs():
        mid_path = os.path.join(out_dir, name + ".mid")
        wav_path = os.path.join(out_dir, name + ".wav")
        write_midi(mid_path, notes, pedal)
        info = synth_wav(wav_path, notes, pedal_events=pedal)
        out.append({"name": name, "mid": mid_path, "wav": wav_path, "notes": len(notes), "pedal": len(pedal), "audio": info})
    return out


# ---------------------------------------------------------------- 自检

def self_test():
    """identity 必须全 1.0；扰动样本应落在合理区间（证明指标真在算东西）。"""
    import tempfile
    tmp = tempfile.mkdtemp(prefix="fufumidi-quality-")
    cases = synth_cases(tmp)
    results = {}
    for c in cases:
        ident = eval_pair(c["mid"], c["mid"])
        side = load_midi(c["mid"])
        rng = np.random.default_rng(20261018)
        pert = []
        for n in side["notes"]:
            r = float(rng.random())
            if r < 0.15:
                continue                                  # 15% 漏检
            start = n["start"]
            pitch = n["pitch"]
            if r < 0.30:
                start = max(0.0, start + 0.12)            # 15% 起点偏出容差
            if r < 0.40:
                pitch = max(0, min(127, pitch + 1))       # 10% 音高错半音
            pert.append({"start": start, "end": max(start + 0.2, n["end"]),
                         "pitch": pitch, "velocity": n["velocity"], "channel": n["channel"]})
        for _ in range(max(1, len(pert) // 10)):
            st = float(rng.random() * 4.0)
            pert.append({"start": st, "end": st + 0.2, "pitch": 60 + int(rng.integers(0, 12)), "velocity": 80, "channel": 0})
        pert_path = os.path.join(tmp, c["name"] + ".pert.mid")
        write_midi(pert_path, pert, [])
        results[c["name"]] = {"identity": ident, "perturbed": eval_pair(c["mid"], pert_path)}
        if ident["note"]["f1"] < 0.999 or ident["onset"]["f1"] < 0.999:
            return {"ok": False, "error": "identity 自检失败：" + c["name"], "cases": results}
    return {"ok": True, "cases": results}


def main(argv=None):
    ap = argparse.ArgumentParser(description="P1-3 质量基准")
    ap.add_argument("--synth-dir")
    ap.add_argument("--gt")
    ap.add_argument("--pred")
    ap.add_argument("--pred-dir")
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args(argv)

    if args.synth_dir:
        cases = synth_cases(args.synth_dir)
        print(json.dumps({"ok": True, "dir": args.synth_dir, "cases": cases}, ensure_ascii=False))
        return 0
    if args.self_test:
        r = self_test()
        print(json.dumps(r, ensure_ascii=False))
        return 0 if r.get("ok") else 1
    if args.gt and args.pred:
        r = eval_pair(args.gt, args.pred)
        print(json.dumps({"ok": True, **r}, ensure_ascii=False))
        return 0
    if args.pred_dir:
        base = os.path.dirname(os.path.abspath(args.pred_dir))
        out = []
        for name, _notes, _ped in case_defs():
            gt = os.path.join(base, name + ".mid")
            pr = os.path.join(args.pred_dir, name + ".mid")
            if os.path.exists(gt) and os.path.exists(pr):
                out.append(eval_pair(gt, pr))
        print(json.dumps({"ok": True, "cases": out}, ensure_ascii=False))
        return 0
    ap.print_help()
    return 0


if __name__ == "__main__":
    sys.exit(main())
