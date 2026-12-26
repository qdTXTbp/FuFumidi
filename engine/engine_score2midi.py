# -*- coding: utf-8 -*-
r"""乐谱 → MIDI（「变谱」功能的引擎侧）：MusicXML / MXL → 标准 MIDI 文件。

## 为什么自己写解析器，而不是 pip install music21

* music21 会拖进 numpy/scipy/matplotlib 一整串依赖（几十 MB），而这个功能只需要
  「把音符搬进 MIDI」；
* 随包 Python 已经有 `mido`（写 MIDI）与标准库的 `xml.etree`/`zipfile`（读 XML / 解 .mxl），
  零新增依赖，离线可用；
* 需要的语义其实是**有权威文档**的（MusicXML 4.0 规范 + musicxml.com 的教程）：
  一个游标 + `backup`/`forward` + `chord` + 连音线，就能把多声部/多声部钢琴正确串起来。

## 关键规则（踩错就会「时值全乱」）

1. `divisions` 是**每四分音符的 tick 数**，且可以在任意小节里改变 —— 每读到一个
   `<attributes><divisions>` 就要更新；
2. 一个小节内所有声部是**顺序**写下来的：游标 + `<backup><duration>` 回到分叉点，
   再写第二个声部。只按「前一个音符的结束」推时间就会把第二声部整体后移；
3. `<chord/>` 表示与**前一个**音符同时发声（起点相同、不推进游标）；
4. 连音线（`tie type=start/stop`）要把两段**并成一个长音**，否则会听到断音；
5. 速度来自 `<sound tempo>` / `<metronome><per-minute>`，可以有多次变化 → 写速度表；
6. 拍号/调号同理，按位置写成 MIDI meta 事件。

## CLI

`python engine_score2midi.py to-midi --in score.musicxml --out song.mid`
`python engine_score2midi.py to-midi --in score.mxl --out song.mid --json-only`（只解析报统计）
"""
import argparse
import io
import json
import os
import sys
import zipfile
import re
import codecs
import xml.etree.ElementTree as ET

#: 与其它引擎一致的输出协议（主进程解析这两行前缀）
def emit_result(obj):
    sys.stdout.write("###RESULT " + json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def emit_progress(percent, text=''):
    sys.stdout.write("###PROG " + json.dumps({"percent": int(percent), "text": text}, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def _warn(msg):
    sys.stderr.write("[score] " + str(msg) + "\n")
    sys.stderr.flush()


STEP_SEMITONES = {'C': 0, 'D': 2, 'E': 4, 'F': 5, 'G': 7, 'A': 9, 'B': 11}


def _localname(tag):
    """去掉命名空间：MusicXML 的命名空间各家写法不一（有的还没声明）。"""
    return tag.rsplit("}", 1)[-1] if "}" in tag else tag


def _text(el, name, default=''):
    for c in el:
        if _localname(c.tag) == name:
            return (c.text or default)
    return default


def _child(el, name):
    for c in el:
        if _localname(c.tag) == name:
            return c
    return None


def _children(el, name):
    return [c for c in el if _localname(c.tag) == name]


def _int(s, default=0):
    try:
        return int(str(s).strip())
    except Exception:
        try:
            return int(float(str(s).strip()))
        except Exception:
            return default


SCORE_MAX = 96 * 1024 * 1024


def _safe_xml(text):
    if '\x00' in text or '\ufffd' in text or re.search(r'<!ENTITY\b|<!DOCTYPE[^>]*\[', text, re.I):
        raise ValueError("MusicXML: invalid XML characters or DTD subset")
    return re.sub(r'<!DOCTYPE\s+[^>]*>', '', text, flags=re.I)


def _decode_score(data):
    guess = None
    if data.startswith((b'\xff\xfe', b'<\0')):
        guess = 'utf-16-le'
    elif data.startswith((b'\xfe\xff', b'\0<')):
        guess = 'utf-16-be'
    elif data.startswith(b'\xef\xbb\xbf'):
        guess = 'utf-8'
    start = data[:1024].decode(guess or 'utf-8', 'ignore').lstrip('\ufeff')
    match = re.match(r"""\s*<\?xml\s+[^?]*?encoding\s*=\s*['"]([^'"]+)""", start, re.I)
    enc = codecs.lookup(match[1]).name if match else (guess or 'utf-8')
    if enc == 'utf-16' and guess in ('utf-16-le', 'utf-16-be'):
        enc = guess
    if enc not in ('ascii', 'utf-8', 'utf-16-le', 'utf-16-be', 'shift_jis', 'gb18030', 'gb2312', 'gbk', 'iso8859-1', 'cp1252') or (guess and enc != guess):
        raise ValueError("MusicXML: unsupported or conflicting encoding " + enc)
    return _safe_xml(data.decode(enc).lstrip('\ufeff'))


def read_score_bytes(path):
    if not 0 < os.path.getsize(path) <= SCORE_MAX:
        raise ValueError("MusicXML: 1 B – 96 MiB")
    with open(path, 'rb') as f:
        raw = f.read(SCORE_MAX + 1)
    if len(raw) > SCORE_MAX:
        raise ValueError("MusicXML > 96 MiB")
    if raw[:2] != b'PK':
        return _decode_score(raw), 'xml'
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        names = z.namelist()
        if len(set(names)) != len(names) or len(names) > 2048:
            raise ValueError('MXL: duplicate or too many entries')
        total = 0
        for item in z.infolist():
            total += item.file_size
            if (re.search(r'(^/|\\|:|\0|(?:^|/)\.\.?(?:/|$))', item.orig_filename)
                    or item.flag_bits & 1 or item.compress_type not in (0, 8)
                    or item.file_size > SCORE_MAX or total > SCORE_MAX * 2
                    or item.file_size > max(2097152, item.compress_size * 500)):
                raise ValueError('MXL: unsafe entry or size limit')
        if 'META-INF/container.xml' in names:
            if z.getinfo('META-INF/container.xml').file_size > 1048576:
                raise ValueError('MXL container > 1 MiB')
            c = ET.fromstring(_decode_score(z.read('META-INF/container.xml')))
            group = _child(c, 'rootfiles')
            if _localname(c.tag) != 'container' or group is None:
                raise ValueError('MXL container')
            target = next((el.get('full-path') for el in _children(group, 'rootfile')
                           if el.get('full-path') in names and (not el.get('media-type')
                           or re.search(r'musicxml|application/xml|text/xml', el.get('media-type'), re.I))), None)
        else:
            candidates = [n for n in names if not n.lower().startswith('meta-inf/') and n.lower().endswith(('.xml', '.musicxml'))]
            target = candidates[0] if len(candidates) == 1 else None
            if target:
                _warn('MXL: missing META-INF/container.xml')
        if not target:
            raise ValueError('MXL: missing or ambiguous rootfile')
        return _decode_score(z.read(target)), 'mxl:' + target


def parse_musicxml(text):
    """MusicXML → 中间结构（每个 part 一串音符，带 tick 时间）。

    返回 `{parts: [{name, notes: [{start, end, midi, vel}], staves}], tempos, times, keys, tpb}`
    """
    root = ET.fromstring(_safe_xml(text))
    # 根可能是 score-partwise（主流）或 score-timewise；timewise 先按小节拆再拼
    tag = _localname(root.tag)
    if tag not in ("score-timewise", "score-partwise"):
        raise ValueError("MusicXML: unsupported root " + tag)
    if tag == "score-timewise":
        parts = _timewise_to_partwise(root)
    else:
        parts = _children(root, 'part')
    if not parts:
        raise ValueError("这份 MusicXML 里没有 <part>（是不是只导出了样式/页面？）")

    # ---- 全局的 divisions（每小节的 <attributes> 里还可能改）
    divisions = 1
    for p in parts:
        for m in _children(p, 'measure'):
            att = _child(m, 'attributes')
            if att is not None:
                d = _int(_text(att, 'divisions'), 0)
                if d > 0:
                    divisions = d
                    break
        break
    #: MIDI 的每四分音符 tick 数取整到舒服的值（MusicXML 的 divisions 常见 480/1/2/8）
    tpb = 480

    # part-list 里的名字（MuseScore/Finale 都把 <part-name> 放在这里，而不是 <part> 里）
    part_names = {}
    for el in root.iter():
        if _localname(el.tag) == 'score-part':
            pid = el.get('id') or ''
            part_names[pid] = (_text(el, 'part-name') or '').strip()

    out_parts = []
    tempos, times, keys = [], [], []
    #: 整小节休止的时长（tick）。★ Audiveris 不知道拍号时，每小节的长度 = 它写出来的
    #: **内容**长度（末尾休止符通常不写），所以 measureLens 的众数会偏向"半小节"。
    #: 只有「整小节休止」必须占满一小节 —— 它的 duration 就是 Audiveris 认定的拍长，
    #: 这是唯一不受"省略休止符"影响的直接证据（见 engine_omr_backends.infer_meter）。
    bar_rest_lens = []

    for pi, part in enumerate(parts):
        name = ((_text(part, 'part-name') or '').strip()
                or part_names.get(part.get('id') or '', '')
                or ('Part %d' % (pi + 1)))
        notes = []
        cursor = 0                       # 全局 tick 游标（跨小节连续）
        bar_ticks = 4 * tpb
        divisions = 1
        open_ties = {}                   # (voice, midi) -> 正在延长的音符 dict
        cur_vel = 0                      # 最近的力度记号（<sound dynamics> / <dynamics>）
        measure_start = 0
        measure_lens = []                # 每个小节被算成多长（Audiveris 不知道拍号时按内容定长）
        for mi, m in enumerate(_children(part, 'measure')):
            measure_start = cursor
            furthest = 0
            cur = 0                      # 小节内游标（backup/forward 作用在它上面）
            voice_max = {}               # 每个声部在本小节里走到哪（用于结尾对齐，可不用）
            last_note = None             # 供 <chord/> 用
            for el in m:
                t = _localname(el.tag)
                if t == 'attributes':
                    d = _int(_text(el, 'divisions'), 0)
                    if d > 0:
                        divisions = d
                    tm = _child(el, 'time')
                    if tm is not None:
                        beats = _int(_text(tm, 'beats'), 4) or 4
                        bt = _int(_text(tm, 'beat-type'), 4) or 4
                        bar_ticks = round(4 * beats * tpb / bt)
                        times.append({'tick': measure_start + cur, 'beats': beats, 'beatType': bt})
                    ky = _child(el, 'key')
                    if ky is not None:
                        keys.append({'tick': measure_start + cur, 'fifths': _int(_text(ky, 'fifths'), 0)})
                    continue
                if t == 'backup':
                    furthest = max(furthest, cur)
                    cur = max(0, cur - _dur_ticks(el, divisions, tpb))
                    continue
                if t == 'forward':
                    cur += _dur_ticks(el, divisions, tpb)
                    continue
                if t == 'direction':
                    bpm = _direction_tempo(el)
                    if bpm:
                        tempos.append({'tick': measure_start + cur, 'bpm': bpm})
                    dv = _velocity_from_direction(el)
                    if dv:
                        cur_vel = dv
                    continue
                if t == 'sound':
                    bpm = _int(el.get('tempo'), 0)
                    if bpm:
                        tempos.append({'tick': measure_start + cur, 'bpm': bpm})
                    continue
                if t != 'note':
                    continue
                voice = _text(el, 'voice', '1') or '1'
                ticks = _dur_ticks(el, divisions, tpb)
                is_chord = _child(el, 'chord') is not None
                rest_el = _child(el, 'rest')
                is_rest = rest_el is not None
                is_grace = _child(el, 'grace') is not None
                # 整小节休止（<rest measure="yes">）：它的时长就是一小节
                if rest_el is not None and ticks > 0:
                    try:
                        mr = str(rest_el.get('measure') or '').strip().lower()
                    except Exception:                     # noqa: BLE001
                        mr = ''
                    if mr in ('yes', '1', 'true'):
                        bar_rest_lens.append(int(ticks))
                if is_grace:
                    ticks = max(15, ticks)
                # ★ 发音记号只改变**发声**长度，不改变谱面时值：游标仍按 ticks 前进，
                #   否则一个断奏音之后的所有音都会提前（旧解析器干脆忽略这些记号）。
                art_f, art_vel = _articulations(el)
                start = cur if not is_chord else (last_note['start'] if last_note else cur)
                is_cue = _child(el, 'cue') is not None
                snd_ticks = ticks
                if art_f != 1.0 and not is_rest and not is_cue:
                    snd_ticks = max(1, int(round(ticks * art_f)))
                if is_rest or is_cue:
                    if not is_chord and not is_grace:
                        cur += ticks
                    continue
                pitch = _child(el, 'pitch')
                if pitch is None:
                    if not is_chord and not is_grace:
                        cur += ticks
                    continue
                step = (_text(pitch, 'step', 'C') or 'C').strip().upper()[:1]
                octv = _int(_text(pitch, 'octave'), 4)
                alter = _int(_text(pitch, 'alter'), 0)
                midi = max(0, min(127, 12 * (octv + 1) + STEP_SEMITONES.get(step, 0) + alter))
                # Audiveris 的 TEXTS 步常把力度记号 OCR 进 <lyric><text>（实测这份总谱：
                # 16 个 lyric "f" 里有一半没有对应的 <direction>）→ 也当成力度记号用。
                lyr = _lyric_text(el)
                if lyr in DYNAMICS:
                    cur_vel = DYNAMICS[lyr]
                vel = _int(el.get('velocity') or _text(el, 'velocity'), 0)
                if not vel:
                    vel = cur_vel or 80
                vel = max(1, min(127, vel + art_vel))
                tie_start = _has_tie(el, 'start')
                tie_stop = _has_tie(el, 'stop')
                key = (_text(el, "staff","1"), voice, midi)
                if tie_stop and key in open_ties and open_ties[key]['end'] == measure_start + start:
                    # 连音线的后半段：并进前一个音，不加新音
                    prev = open_ties[key]
                    prev['end'] = max(prev['end'], measure_start + start + snd_ticks)
                    if not tie_start:
                        del open_ties[key]
                    if not is_grace:
                        cur += ticks
                    last_note = {'start': start, 'midi': midi}
                    continue
                note = {'start': measure_start + start, 'end': measure_start + start + snd_ticks,
                        'midi': midi, 'vel': vel,
                        # ★ m / off = 第几小节 + 小节内偏移。Audiveris 在拍号不明的谱上会
                        #   **按这一小节认出来的内容**给小节定长（日志会写 "No target duration
                        #   for measures ... please check time signatures"），于是同一页里
                        #   不同声部的小节长度能差一倍 —— 合到一条时间轴上就各走各的拍。
                        #   有了 m/off 就能把每个声部重新摆到统一的小节网格上（见 merge_pages）。
                        'm': mi, 'off': start,
                        # ★ <staff> 是「这一行属于大谱表的第几行」：钢琴谱右/左手共用一个 <part>，
                        #   不记它就只能合成一条轨（用户要的是左右手分开可编辑）。
                        'staff': _int(_text(el, 'staff'), 1) or 1}
                notes.append(note)
                if tie_start:
                    open_ties[key] = note
                if not is_chord and not is_grace:
                    cur += ticks
                last_note = {'start': start, 'midi': midi}
            span = max(cur, furthest)
            if not span and m.get("implicit") != "yes":
                span = bar_ticks
            cursor = measure_start + span
            measure_lens.append(cursor - measure_start)
        notes.sort(key=lambda n: (n['start'], n['midi']))
        staves = 1
        first_m = _children(part, 'measure')
        if first_m:
            att0 = _child(first_m[0], 'attributes')
            if att0 is not None:
                staves = max(1, _int(_text(att0, 'staves'), 1) or 1)
        out_parts.append({'name': name, 'notes': notes, 'staves': staves,
                          'measureLens': measure_lens})

    times_from_score = bool(times)          # 谱面自己写没写拍号（Audiveris 不导出 <time>）
    if not tempos:
        tempos = [{'tick': 0, 'bpm': 120}]
    if not times:
        times = [{'tick': 0, 'beats': 4, 'beatType': 4}]
    if not keys:
        keys = [{'tick': 0, 'fifths': 0}]
    temps = {}
    for t in tempos:
        temps[t['tick']] = t['bpm']
    tempos = [{'tick': k, 'bpm': temps[k]} for k in sorted(temps)]
    return {'parts': out_parts, 'tempos': tempos, 'times': _dedupe(times), 'keys': _dedupe(keys),
            'tpb': tpb, 'timesFromScore': times_from_score, 'barRestLens': bar_rest_lens}


def _dedupe(seq):
    out, seen = [], set()
    for x in seq:
        k = x['tick']
        if k in seen:
            continue
        seen.add(k)
        out.append(x)
    return out


def _dur_ticks(el, divisions, tpb):
    """<duration> 是「divisions 单位」→ 换算成 tick（divisions 随时可能变，必须现算）。"""
    d = _int(_text(el, 'duration'), 0)
    return int(round(d * tpb / max(1, divisions)))


#: <beat-unit> 的名字 → 等于几个四分音符
_BEAT_UNIT_QUARTERS = {
    'maxima': 32, 'long': 16, 'breve': 8, 'whole': 4, 'half': 2,
    'quarter': 1, 'eighth': 0.5, '16th': 0.25, '32nd': 0.125,
    '64th': 0.0625, '128th': 0.03125, '256th': 0.015625,
}


def _metronome_bpm(el):
    """<metronome> → **四分音符** BPM（按 <beat-unit> 与附点换算）。

    ★ 2026-10-18 修：旧实现直接拿 <per-minute> 当 BPM，把拍号单位当成了四分音符。
      于是 "♩. = 60"（附点四分 = 60，即四分音符 90）被读成 60 —— 整首曲子的速度只有真值的三分之二；
      "♩ = 60" 没问题，但 "♪ = 120"（八分 = 120 → 四分 60）、"half = 60"（二分 = 60 → 四分 120）
      全都会错。MIDI 的 set_tempo 永远是**四分音符** BPM，所以这里必须换算。
    """
    met = None
    for s in el.iter():
        if _localname(s.tag) == 'metronome':
            met = s
            break
    if met is None:
        return 0
    per = 0
    unit = 'quarter'
    dots = 0
    for c in met:
        nm = _localname(c.tag)
        if nm == 'per-minute':
            per = _int(c.text, 0)
        elif nm == 'beat-unit':
            unit = (c.text or '').strip().lower()
        elif nm == 'beat-unit-dot':
            dots += 1
    if per <= 0:
        return 0
    # 音符 = 单位 × (2 - 2^-dots)：一个附点 = ×1.5，两个附点 = ×1.75
    unit_q = _BEAT_UNIT_QUARTERS.get(unit)
    if not unit_q:
        return 0
    mult = unit_q * (2.0 - 2.0 ** (-dots))
    # per 表示「每个 beat 数量 / 分钟」→ 四分音符速度 = per × 每个 beat 含几个四分音符
    bpm = per * mult
    return max(1, min(400, int(round(bpm))))


def _direction_tempo(el):
    """从 <direction> 里取速度（**换算成四分音符 BPM**）：<sound tempo> 优先，其次 <metronome>。"""
    for s in el.iter():
        if _localname(s.tag) == 'sound' and s.get('tempo'):
            return _int(s.get('tempo'), 0)
    bpm = _metronome_bpm(el)
    if bpm:
        return bpm
    return 0


DYNAMICS = {'ppp': 20, 'pp': 33, 'p': 49, 'mp': 64, 'mf': 80, 'f': 96, 'ff': 112, 'fff': 126}


def _velocity_from_direction(el):
    """<direction> 里的力度 → 0..127。

    ★ 优先认 <dynamics><f/> 这种**字母**：它按 MIDI 的力度分级（f=96），给 ff/fff 留出余量。
      以前优先用 <sound dynamics> 的百分比 ×1.27，f（Audiveris 写 100）被顶成 127 ——
      页面上所有强奏一个响度，听感是"平的"（用户实测反馈：「谱子里的记号没有都识别并转换」）。
      没有字母记号时才退回百分比（0~100 → 0~127）。
    """
    for s in el.iter():
        nm = _localname(s.tag)
        if nm in DYNAMICS:
            return DYNAMICS[nm]
    for s in el.iter():
        if _localname(s.tag) == 'sound' and s.get('dynamics'):
            try:
                v = int(round(float(s.get('dynamics')) * 1.27))
                return max(1, min(127, v))
            except Exception:  # noqa: BLE001
                pass
    return 0


#: 发音记号 → (时值系数, 力度增减)。Audiveris 会导出 <notations><articulations>，但旧解析器
#: 完全忽略它们：断奏被拉满、重音被抹平、延音记号没有 —— 用户："谱子里的记号没有都识别".
_ARTIC = {
    'staccato': (0.50, 0),          # 断奏：只响一半（游标仍按谱面时值前进，后面的音不许提前）
    'staccatissimo': (0.30, 0),
    'marcato': (0.72, 24),          # 强音记号：更短更响
    'accent': (1.00, 16),           # 重音：时值不变，力度抬一档
    'tenuto': (1.00, 6),            # 保持音：略重一点
    'detached-legato': (0.70, 0),
    'breath-mark': (0.92, 0),
}


def _articulations(note_el):
    """音符上的发音/延长记号 → (时值系数, 力度增减)。"""
    dur_f = 1.0
    vel_d = 0
    for s in note_el.iter():
        nm = _localname(s.tag)
        hit = _ARTIC.get(nm)
        if hit:
            dur_f = min(dur_f, hit[0])
            vel_d = max(vel_d, hit[1])
        elif nm == 'fermata':       # 延长记号：让这个音多响一会儿（不挪后面的音，否则整拍会错位）
            dur_f = max(dur_f, 1.5)
    return dur_f, vel_d


def _lyric_text(note_el):
    """音符上挂的歌词/文字（Audiveris 的 TEXTS 步常把力度记号 OCR 成 <lyric><text>）。"""
    for s in note_el.iter():
        if _localname(s.tag) == 'text':
            return (s.text or '').strip()
    return ''


def _has_tie(el, kind):
    for c in el:
        if _localname(c.tag) == 'tie' and (c.get('type') or '') == kind:
            return True
    for c in el.iter():
        if _localname(c.tag) == 'tied' and (c.get('type') or '') == kind:
            return True
    return False


def _timewise_to_partwise(root):
    rows = _children(root, 'measure')
    ids = dict.fromkeys(p.get('id') for m in rows for p in _children(m, 'part'))
    if None in ids or len(rows) * len(ids) > 250000:
        raise ValueError('MusicXML: invalid part id / too many measures')
    parts = {pid: ET.Element('part', {'id': pid}) for pid in ids}
    for row in rows:
        group = {p.get('id'): p for p in _children(row, 'part')}
        for pid, part in parts.items():
            bar = ET.SubElement(part, 'measure', row.attrib)
            if pid in group:
                bar.extend(group[pid])
    return list(parts.values())


def write_midi(parsed, out_path):
    """中间结构 → MIDI 文件（type 1，每 part 一轨；第 0 轨放速度/拍号/调号）。"""
    import mido
    tpb = int(parsed.get('tpb') or 480)
    mid = mido.MidiFile(type=1, ticks_per_beat=tpb)
    # 第 0 轨：时间/速度/调号
    meta = mido.MidiTrack()
    mid.tracks.append(meta)
    events = []
    for t in parsed['tempos']:
        events.append((t['tick'], 0, mido.MetaMessage('set_tempo', tempo=mido.bpm2tempo(t['bpm']), time=0)))
    for t in parsed['times']:
        events.append((t['tick'], 1, mido.MetaMessage('time_signature', numerator=t['beats'],
                                                    denominator=t['beatType'], time=0)))
    for k in parsed['keys']:
        events.append((k['tick'], 2,
                       mido.MetaMessage('key_signature', key=_key_name(k['fifths']), time=0)))
    meta.append(mido.MetaMessage('track_name', name='Score', time=0))
    events.sort(key=lambda e: (e[0], e[1]))
    pos = 0
    for tick, _p, msg in events:
        msg.time = max(0, tick - pos)
        pos = tick
        meta.append(msg)
    meta.append(mido.MetaMessage('end_of_track', time=0))

    for part in parsed['parts']:
        trk = mido.MidiTrack()
        mid.tracks.append(trk)
        trk.append(mido.MetaMessage('track_name', name=part['name'] or 'Part', time=0))
        evs = []
        for n in part['notes']:
            evs.append((n['start'], 1, mido.Message('note_on', note=n['midi'], velocity=n['vel'], time=0)))
            evs.append((max(n['end'], n['start'] + 1), 0,
                        mido.Message('note_off', note=n['midi'], velocity=0, time=0)))
        evs.sort(key=lambda e: (e[0], e[1]))
        pos = 0
        for tick, _p, msg in evs:
            msg.time = max(0, tick - pos)
            pos = tick
            trk.append(msg)
        trk.append(mido.MetaMessage('end_of_track', time=0))
    d = os.path.dirname(os.path.abspath(out_path))
    if d:
        os.makedirs(d, exist_ok=True)
    mid.save(out_path)
    return out_path


KEYS = ['Cb', 'Gb', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#']


def _key_name(fifths):
    i = max(-7, min(7, int(fifths))) + 7
    return KEYS[i]


def _ticks_to_ms(parsed, tick):
    """按速度表把 tick 换算成毫秒（速度中途变过时不能只按第一个 bpm 乘）。"""
    tpb = float(parsed['tpb'] or 480)
    tempos = parsed['tempos'] or [{'tick': 0, 'bpm': 120}]
    total = 0.0
    for i, t in enumerate(tempos):
        seg_end = tempos[i + 1]['tick'] if i + 1 < len(tempos) else tick
        a = min(t['tick'], tick)
        b = min(seg_end, tick)
        if b > a:
            total += (b - a) / tpb * (60000.0 / max(1, t['bpm']))
        if seg_end >= tick:
            break
    return int(total)


def cmd_to_midi(args):
    try:
        emit_progress(10, '读取乐谱…')
        text, how = read_score_bytes(args.infile)
        emit_progress(35, '解析 MusicXML…')
        parsed = parse_musicxml(text)
        note_count = sum(len(p['notes']) for p in parsed['parts'])
        if note_count == 0:
            raise ValueError("这份乐谱里没有可转换的音符")
        emit_progress(65, '写 MIDI…')
        if args.out:
            write_midi(parsed, args.out)
        last = 0
        for p in parsed['parts']:
            for n in p['notes']:
                last = max(last, n['end'])
        dur_ms = _ticks_to_ms(parsed, last)
        emit_progress(100, '完成')
        emit_result({
            'ok': True,
            'out': args.out or '',
            'source': how,
            'tpb': parsed['tpb'],
            'bpm': parsed['tempos'][0]['bpm'],
            'timeSig': '%d/%d' % (parsed['times'][0]['beats'], parsed['times'][0]['beatType']),
            'key': _key_name(parsed['keys'][0]['fifths']),
            'tempoChanges': len(parsed['tempos']),
            'tracks': [{'name': p['name'], 'notes': len(p['notes']),
                        'range': ([min(n['midi'] for n in p['notes']), max(n['midi'] for n in p['notes'])] if p['notes'] else None)}
                       for p in parsed['parts']],
            'noteCount': note_count,
            'durationMs': dur_ms,
        })
    except Exception as e:  # noqa: BLE001 —— CLI 约定：失败也走 ###RESULT
        emit_result({'ok': False, 'error': str(e)})
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description='乐谱（MusicXML/MXL）→ MIDI')
    sub = ap.add_subparsers(dest='cmd')
    p = sub.add_parser('to-midi', help='转成 MIDI 文件')
    p.add_argument('--in', dest='infile', required=True)
    p.add_argument('--out', default='')
    p.set_defaults(func=cmd_to_midi)
    args = ap.parse_args(argv)
    if not getattr(args, 'func', None):
        ap.print_help()
        return 2
    return args.func(args)


if __name__ == '__main__':
    sys.exit(main())