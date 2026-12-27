"""CPU formant sketches for the singing editor.

Original procedural voices, no samples or trained weights.  A glottal pulse train
drives parallel, damped formants.  A separate frication path carries consonants.
Used for arranging and audition, not as a replacement for a trained singer.
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
import re
import wave

import numpy as np
from scipy.signal import lfilter

RATE = 24000
# Oral tract scale, tilt, breath floor, articulation, onset glide in seconds.
VOICES = {
    "fuform:dew": (1.08, .86, .036, .88, .048),
    "fuform:reed": (.94, .63, .011, 1.26, .032),
    "fuform:silk": (1.14, .78, .022, 1.01, .043),
}
VOWELS = {
    "a": (785, 1205, 2540, 3490),
    "i": (290, 2260, 3000, 3590),
    "u": (329, 789, 2245, 3300),
    "ü": (315, 1700, 2370, 3280),
    "e": (495, 1870, 2470, 3580),
    "o": (495, 885, 2410, 3440),
    "n": (255, 1175, 2165, 3210),
    "er": (530, 1390, 1790, 3190),
}
KANA = {k: prefix + vowel for prefix, row in zip(
    ("", "k", "s", "t", "n", "h", "m", "r", "g", "z", "d", "b", "p"),
    ("あいうえお", "かきくけこ", "さしすせそ", "たちつてと", "なにぬねの",
     "はひふへほ", "まみむめも", "らりるれろ", "がぎぐげご", "ざじずぜぞ",
     "だぢづでど", "ばびぶべぼ", "ぱぴぷぺぽ"))
        for k, vowel in zip(row, "aiueo")}
KANA.update(dict(zip("やゆよわをんゃゅょ", ("ya", "yu", "yo", "wa", "o", "n", "a", "u", "o"))))
KANA.update({"し": "shi", "ち": "chi", "つ": "tsu", "ふ": "fu", "じ": "ji"})
_INITIAL = re.compile(r"^(zh|ch|sh|ts|[bpmdtfngkhljqxrzcsyw])(?=[aeiouü])")


def _value(raw, default, low, high):
    try:
        n = float(raw)
    except (TypeError, ValueError):
        return default
    return min(high, max(low, n)) if math.isfinite(n) else default


def syllables(text: str):
    text = str(text or "a")[:120].strip().lower().replace("v", "ü")
    text = "".join(chr(ord(c)-96) if "ァ" <= c <= "ヶ" else c for c in text)
    if re.search("[一-鿿]", text):
        from pypinyin import lazy_pinyin
        text = " ".join(lazy_pinyin(text))
    text = "".join(" " + KANA[c] + " " if c in KANA else c for c in text)
    result = []
    for syl in re.findall("[a-zü]+", text):
        m = _INITIAL.match(syl)
        initial = m.group(0) if m else ""
        if initial in ("j", "q", "x", "y"):
            syl = syl.replace("u", "ü")
        vowels = re.findall("er|[aeiouü]", syl[len(initial):])
        if syl.endswith(("n", "ng")):
            vowels.append("n")
        if vowels:
            result.append((initial, vowels))
    return result[:24] or [("", ["a"])]


def time_axis(bpm, tempo_map):
    points = {0.0: _value(bpm, 120, 10, 600)}
    for p in tempo_map or []:
        points[_value(p.get("beat"), 0, 0, 100000)] = _value(p.get("bpm"), 120, 10, 600)
    x = np.array(sorted(points))
    periods = np.array([60. / points[k] for k in x])
    times = np.cumsum(np.r_[0, np.diff(x)*periods[:-1]])

    def seconds(beat):
        idx = max(0, np.searchsorted(x, beat, side="right")-1)
        return times[idx] + (beat - x[idx])*periods[idx]
    return seconds


def _resonance(source, freq, width):
    # Normalize formants for equal energy across differently pitched vowels.
    r = math.exp(-math.pi * width / RATE)
    w = 2 * math.pi * min(.44*RATE, freq) / RATE
    return lfilter([(1-r)*math.sin(w)*2], [1, -2*r*math.cos(w), r*r], source)


def _colour(source, vowel, size):
    out = np.zeros_like(source)
    for f, bw, amplitude in zip(VOWELS[vowel], (92, 123, 174, 255), (1, .77, .46, .25)):
        out += _resonance(source, f * size, bw) * amplitude
    return out


def _sound(sy, src, noise, size, accent, consonant_end):
    consonant, vowels = sy
    u = np.arange(len(src)) / RATE
    progress = np.clip((u-consonant_end)/max(.001, len(src)/RATE-consonant_end), 0, 1)
    out = _colour(src, vowels[0], size)
    for i, vowel in enumerate(vowels[1:], 1):
        pos = .82 if vowel == "n" else (.23 if vowels[0] in "iuü" and i == 1 else .66)
        blend = np.clip((progress-pos)*6+.5, 0, 1)
        out = out*(1-blend) + _colour(src, vowel, size)*blend
    if not consonant:
        return out
    blend = np.clip((u-consonant_end)/.016+.5, 0, 1)
    if consonant in ("n", "m", "l", "r", "w", "y"):
        colour = {"r": "er", "w": "u", "y": "i"}.get(consonant, "n")
        attack = _colour(src, colour, size)*.68
    else:
        hiss = 5100 if consonant in ("s", "z", "x", "c", "j", "q", "ts") else 2930
        if consonant in ("f", "h"):
            hiss = 1800
        attack = _resonance(noise, hiss, 1920)*.09*accent
        if consonant in ("b", "p", "d", "t", "g", "k"):
            attack *= np.exp(-np.abs(u-consonant_end*.62)/.007)
    return out*blend + attack*(1-blend)


def render(voice, notes, curves, bpm, tempo_map):
    if voice not in VOICES or not isinstance(notes, list) or not 0 < len(notes) <= 100000:
        raise ValueError("歌手或音符无效")
    size, tilt, breath, accent, glide = VOICES[voice]
    seconds = time_axis(bpm, tempo_map)
    by_curve = {}
    for curve in curves or []:
        if curve.get("abbr") not in ("PIT", "BRE", "GEN", "DYN"):
            continue
        pairs = sorted((seconds(float(p["beat"])), float(p["value"])) for p in curve.get("points", []))
        if pairs and np.isfinite(pairs).all():
            by_curve[curve["abbr"]] = tuple(zip(*pairs))

    def value(abbr, pos, default):
        if abbr not in by_curve:
            return default
        x, y = by_curve[abbr]
        return np.interp(pos, x, y)

    ranges = []
    for idx, n in enumerate(notes):
        beat = _value(n.get("startBeat"), 0, 0, 100000)
        dur = _value(n.get("durBeat"), .5, .001, 10000)
        start, end = seconds(beat), seconds(beat+dur)
        if end > 1800 or end-start > 90:
            raise ValueError("请分段合成过长的乐句")
        ranges.append((round(start*RATE), round(end*RATE), idx))
    if sum(e-s for s, e, _ in ranges) > RATE * 3600:
        raise ValueError("请分段合成过长的乐句")
    samples = np.zeros(max(e for _, e, _ in ranges)+round(RATE*.12), np.float32)
    timing = []
    prev_pitch, last_end, last_vowel = 0, -RATE, "a"
    for start, end, idx in sorted(ranges):
        if end-start < 4:
            continue
        n = notes[idx]
        pitch = _value(n.get("pitch"), 60, 24, 100)
        length = (end-start)/RATE
        u = np.arange(end-start, dtype=np.float64)/RATE
        pos = u + start/RATE
        motion = np.clip(value("PIT", pos, 0), -2400, 2400)/100
        if 0 <= start-last_end < RATE*.045:
            motion = motion + np.clip(prev_pitch-pitch, -4, 4)*np.square(np.clip(1-u/glide, 0, 1))
        if n.get("vibrato"):
            fade = _value(n.get("vibFade"), .2, 0, 1)*100
            onset = _value(n.get("vibIn"), fade, 0, 100)*length/100
            release = _value(n.get("vibOut"), fade, 0, 100)*length/100
            env = np.minimum(np.clip(u/max(.002, onset), 0, 1),
                             np.clip((length-u)/max(.002, release), 0, 1))
            phase = u*_value(n.get("vibFreq"), 5.3, 0, 12) + _value(n.get("vibShift"), 0, -100, 100)/100
            motion = motion + env*np.sin(2*math.pi*phase)*_value(n.get("vibDepth"), 25, 0, 100)/100
        f0 = 440*2**((pitch + motion - 69)/12)
        phase = np.cumsum(np.broadcast_to(f0, len(u)))/RATE
        excitation = np.diff(np.floor(phase), prepend=0) * np.sqrt(RATE / f0)
        excitation = lfilter([1-tilt], [1, -tilt], excitation)
        # Repeatable, note-local noise keeps other phrases bit-identical after edits.
        noise = np.random.default_rng(int(pitch*113+len(u))).standard_normal(len(u))
        air = np.clip(value("BRE", pos, _value(n.get("breath"), 0, 0, 100)), 0, 100)*.0025 + breath
        source = excitation + noise*air
        colour = _value(n.get("gender"), 50, 0, 100)*2-100
        tract = size * (1 - .0017*np.clip(value("GEN", float(pos[len(u)//2]), colour), -100, 100))
        lyric = str(n.get("lyric") or "a").strip()
        phones = [("", [last_vowel])] if lyric in ("+", "-", "ー", "_") else syllables(lyric)
        last_vowel = phones[-1][1][-1]
        offsets = {o.get("index"): _value(o.get("offset"), 0, -300, 300)/1000
                   for o in n.get("phonemeOverrides") or []}
        v = np.zeros_like(u)
        pi = 0
        for j, sy in enumerate(phones):
            consonant, vowels = sy
            a, b = len(u)*j//len(phones), len(u)*(j+1)//len(phones)
            if a == b:
                continue
            transition = 0
            def stamp(k, part, s, e):
                if len(timing) < 20000:
                    timing.append([idx, k, part, round((start+s)*1000/RATE, 2), round((start+e)*1000/RATE, 2)])
            if consonant:
                shift = offsets.get(pi+1, 0) - offsets.get(pi, 0)
                transition = float(np.clip(min(.084, .24*(b-a)/RATE) + shift, .004, .65*(b-a)/RATE))
                stamp(pi, consonant, a, a+transition*RATE)
                pi += 1
            stamp(pi, "".join(vowels), a+transition*RATE, b)
            pi += 1
            v[a:b] = _sound(sy, source[a:b], noise[a:b], tract, accent, transition)
        env = np.minimum(np.clip(u/.008, 0, 1), np.clip((length-u)/min(.03, .4*length), 0, 1))
        env *= .93 + .07*np.exp(-u/.12)
        dyn = np.clip(value("DYN", pos, _value(n.get("velocity"), 84, 0, 100)), 0, 100)/100
        gain = np.clip(.12 / max(1e-5, np.sqrt(np.mean(v*v))), .4, 7)
        samples[start:end] += v * env * gain * dyn
        last_end, prev_pitch = end, pitch
    if not np.isfinite(samples).all():
        raise ValueError("歌声采样无效")
    return np.tanh(samples), timing


def _json(value):
    return json.loads(Path(value[1:]).read_text("utf-8") if value.startswith("@") else value)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("action", choices=["render-track"])
    for key in ("voicebank", "notes", "out"):
        ap.add_argument("--" + key, required=True)
    ap.add_argument("--sample-note")
    ap.add_argument("--tempo-map", default="[]")
    ap.add_argument("--bpm", default=120, type=float)
    args = ap.parse_args()
    try:
        doc = _json(args.notes)
        if isinstance(doc, list):
            doc = {"notes": doc}
        pcm, timing = render(args.voicebank, doc["notes"], doc.get("curves"), args.bpm, _json(args.tempo_map))
        with wave.open(args.out, "wb") as fp:
            fp.setparams((1, 2, RATE, 0, "NONE", ""))
            fp.writeframes((pcm*32767).astype("<i2").tobytes())
        result = {"ok": True, "duration_ms": round(len(pcm)*1000/RATE), "out": args.out, "phoneme_timing": timing}
    except (ValueError, TypeError, OSError, KeyError, RuntimeError, ImportError) as exc:
        result = {"ok": False, "error": str(exc)}
    print("###RESULT " + json.dumps(result, ensure_ascii=False))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
