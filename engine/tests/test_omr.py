# -*- coding: utf-8 -*-
"""OMR 回归测试：用合成乐谱图（标准答案已知）钉住整条识别链。
真实扫描件没法进单测，所以 engine/tests/omr_fixture.py 用 PIL 画一张确定的谱子：
4 行谱表 / 2 个系统 / 15 个音符（含 #F、bB、还原 C）。
"""
import os
import sys
import tempfile

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import engine_omr as E  # noqa: E402
import omr_fixture  # noqa: E402


class Opts:
    beats = 4
    beat_type = 4
    tempo = 120.0


@pytest.fixture(scope="module")
def recognized():
    tmp = tempfile.mkdtemp(prefix="omr-test-")
    png = os.path.join(tmp, "score.png")
    path, meta = omr_fixture.build(png)
    frames = E.load_frames(path)
    name, gray = frames[0]
    page = E.analyze_page(gray, Opts(), 0)
    notes, _warn = E.assign_pitch_time(page, Opts())
    return {"page": page, "notes": notes, "meta": meta, "tmp": tmp}


def test_staves_and_systems(recognized):
    page = recognized["page"]
    assert len(page["staves"]) == 4, "应识别出 4 行谱表"
    assert len(page["systems"]) == 2, "应识别出 2 个系统"
    assert all(len(s) == 2 for s in page["systems"]), "每个系统应有两行谱表"


def test_clefs(recognized):
    staves = recognized["page"]["staves"]
    assert [s["clef"] for s in staves] == ["treble", "bass", "treble", "bass"], \
        "钢琴谱的上下两行应分别是高音/低音谱号"


def test_barlines(recognized):
    page = recognized["page"]
    meta = recognized["meta"]
    for st in page["staves"]:
        assert len(st["barlines"]) >= 3, "每行谱表至少该找到 3 条小节线，实际 %d" % len(st["barlines"])


def test_note_count(recognized):
    page = recognized["page"]
    expected = len(recognized["meta"]["expect"])
    got = len(page["notes"])
    assert 0.75 * expected <= got <= 1.35 * expected, \
        "识别音符数 %d 与期望 %d 相差过大" % (got, expected)


def test_pitches_and_onsets(recognized):
    notes = recognized["notes"]
    expect = recognized["meta"]["expect"]
    beats = 4.0
    hit = 0
    misses = []
    for (midi, onset, dur, staff_idx) in expect:
        found = None
        for n in notes:
            if n["midi"] != midi:
                continue
            if abs(n["onset"] - onset) <= 0.26:
                found = n
                break
        if found:
            hit += 1
        else:
            misses.append((midi, onset, staff_idx))
    acc = hit / float(len(expect))
    assert acc >= 0.85, "音高/起拍命中率 %.2f 太低，未命中：%s" % (acc, misses)


def test_accidentals(recognized):
    """系统 2 高音谱表的三个音依次带升号 / 降号 / 还原号 —— 分类器必须对得上。"""
    notes = recognized["notes"]
    expect = recognized["meta"]["expect"]
    want_kinds = ["sharp", "flat", "natural"]
    exp = [e for e in expect if e[3] == 2]
    assert len(exp) == 3, "合成谱里系统 2 应有 3 个带变化音的音"
    got = []
    for (midi, onset, _dur, _si), kind in zip(exp, want_kinds):
        hit = [n for n in notes if n["midi"] == midi and abs(n["onset"] - onset) <= 0.26]
        got.append(hit[0]["acc"] if hit else None)
    assert got == want_kinds, "变化音识别结果 %s，期望 %s" % (got, want_kinds)


def test_midi_output(recognized):
    mido = pytest.importorskip("mido")
    out = os.path.join(recognized["tmp"], "out.mid")
    E.write_midi(recognized["notes"], out, Opts())
    mid = mido.MidiFile(out)
    n_on = sum(1 for tr in mid.tracks for m in tr if m.type == "note_on" and m.velocity > 0)
    assert n_on == len(recognized["notes"]), "写出的 MIDI 音符数应与识别结果一致"
    assert mid.ticks_per_beat == 480


@pytest.mark.parametrize("meter,rest,accidentals", [(4, False, False), (3, True, False), (4, False, True)])
def test_piano_systems_keep_order_across_pages(tmp_path, meter, rest, accidentals):
    import json
    import mido
    first, second = tmp_path / "a.png", tmp_path / "b.png"
    out, report = tmp_path / "render.mid", tmp_path / "report.json"
    expected = omr_fixture.repeated_piano(first, meter=meter, rest=rest, accidentals=accidentals)
    ending = omr_fixture.repeated_piano(second, systems=1, meter=meter, accidentals=accidentals)
    # 第 1 页两组大谱表、每组两小节，最后一小节即使休止也占据时间。
    expected.extend((beat + 4 * meter, pitch) for beat, pitch in ending)
    assert E.main(["to-midi", "--in", str(first), "--in", str(second), "--out", str(out),
                   "--report", str(report), "--mode", "piano", "--prep", "off"]) == 0
    info = json.loads(report.read_text(encoding="utf8"))
    assert (info["systems"], info["measures"], info["beats"]) == (3, 6, meter)
    mid = mido.MidiFile(out)
    attacks = []
    for track in mid.tracks:
        tick = 0
        for msg in track:
            tick += msg.time
            if msg.type == "note_on" and msg.velocity:
                attacks.append((tick / mid.ticks_per_beat, msg.note))
    assert sorted(attacks) == sorted(expected)


def test_staff_crops_keep_full_page_notehead_scores(tmp_path, monkeypatch):
    import numpy as np
    png, _ = omr_fixture.build(tmp_path / "score.png")
    gray = E.load_frames(str(png))[0][1]
    detected = []
    full = E.detect_noteheads

    def record(band, staff, **kwargs):
        heads, score = full(band, staff, **kwargs)
        detected.append((len(band), staff["top"], heads))
        return heads, score

    monkeypatch.setattr(E, "detect_noteheads", record)
    page = E.analyze_page(gray, Opts(), 0)
    ink = page["ink"]
    spacing = np.median([st["spacing"] for st in page["staves"]])
    mask = ink & ~E.horizontal_structures(ink, spacing)
    assert len(detected) == len(page["staves"]) == 4
    for st, (height, top, local) in zip(page["staves"], detected):
        assert height < len(ink)
        shift = st["top"] - top
        expected, _ = full(ink, st, ink_det=mask)
        assert [(y + shift, x, score) for y, x, score in local] == expected


def test_accidental_scope_and_duration_in_later_measures():
    staff = dict(clef="treble", spacing=12, bottom=90, measures=[(0, 300), (300, 600)])
    # F4 升号后，F5 不继承，F4 继承，下一小节 F4 还原。
    staff["glyphs"] = [dict(cx=8, cy=84, kind="sharp")]
    staff["noteheads"] = [
        (90 - 6 * step, x, 1, {"_duration_features": (kind, 40, 0)})
        for x, step, kind in ((24, 1, "filled"), (99, 8, "filled"), (174, 1, "filled"),
                              (324, 1, "open"), (399, 1, "filled"))]
    notes, _ = E.assign_pitch_time({"systems": [[staff]], "staves": [staff]}, Opts())
    assert [n["midi"] for n in notes] == [66, 77, 66, 65, 65]
    assert [n["onset"] for n in notes] == [0, 1, 2, 4, 5]
    assert notes[3]["dur"] == 1


def test_meter_uses_actual_end_of_each_note():
    # 4/4 二分 + 四分 + 四分。把第一音的二拍加到末音会误判超出一拍。
    staff = dict(clef="treble", spacing=12, bottom=90, measures=[(0, 300)])
    staff["noteheads"] = [
        (84, x, 1, {"_duration_features": (kind, 40, 0)})
        for x, kind in ((24, "open"), (174, "filled"), (249, "filled"))]
    page = {"systems": [[staff]], "staves": [staff]}
    E.assign_pitch_time(page, Opts(), _fit_only=True)
    assert staff["fill"] == 1
    notes, _ = E.assign_pitch_time(page, Opts())
    assert [(n["onset"], n["dur"]) for n in notes] == [(0, 2), (2, 1), (3, 1)]


@pytest.mark.parametrize("meter", [2, 3])
def test_auto_meter_long_first_note_then_two_eighths(meter):
    staff = dict(clef="treble", spacing=12, bottom=90, measures=[(0, 300)])
    first = "open" if meter == 3 else "filled"
    staff["noteheads"] = [
        (84, 24, 1, {"_duration_features": (first, 40, 0)}),
        (84, 324 - 300 / meter, 1, {"_duration_features": ("filled", 40, 1)}),
        (84, 324 - 150 / meter, 1, {"_duration_features": ("filled", 40, 1)})]
    page = {"systems": [[staff]], "staves": [staff]}
    chosen, _ = E.pick_meter([page], E.argparse.Namespace(beats="auto", beat_type=4))
    assert chosen == meter
