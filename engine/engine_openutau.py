# -*- coding: utf-8 -*-
"""UTAU 渲染引擎（**OpenUTAU 搬运版**）—— 应用侧入口。

`engine_utau.py` 是本项目早期自己写的实现；本脚本把 `engine/singing/` 下那套
**照搬自 OpenUTAU 的核心**（`ClassicSinger` → `RenderPhrase` → `ClassicRenderer`
→ `Worldline` 变调 → `SharpWavtool` 拼接）包成与 `engine_utau.py` **同样的命令行契约**，
于是 `main/utau.js` 只要换一个 `script:` 就能切过来。

## 命令行契约（与 `engine_utau.py render-track` 保持一致，便于主进程无感切换）

    python engine_openutau.py render-track \
        --voicebank <声库目录> \
        --notes @<notes.json> | '<json>' \
        --sample-note C4 \
        --out out.wav \
        [--phonemizer auto|none|<tag>] [--tpb 480] [--bpm 120]

    python engine_openutau.py probe --voicebank <声库目录>     # 只看声库能否加载

stdout 只打印 `###RESULT {json}`；进度 `###PROG {json}`；警告/提示走 stderr
（与 `music2midi.py` / `engine_utau.py` 一致）。

## 这条链路真的能出声吗
`engine/tests/test_openutau_core_matches_source.py` 里的
`test_tools_manager_real_host_end_to_end` 已经证明：**只配好宿主路径、不装任何替身**，
`ClassicRenderer` 能回落出真的 `WorldlineResampler` + `SharpWavtool` 并渲染出
主频正确的样本（源 300Hz → 输出 440Hz）。本脚本就是把那条链路接上真实声库与真实音符。

## ★ 与上游的差别（都记在案，不是"顺手优化"）
1. **多乐句拼接**：C# 交给 `RenderEngine` + `MixPlanner`（那部分属 M3，未搬）。
   这里按 C# `RenderEngine` 里那句 `phraseOffsetMs = layout.positionMs - layout.leadingMs`
   摆位，重叠区取 **max**（而非相加）—— UTAU 的乐句基本首尾相接、不重叠，
   取 max 可以避免叠加导致的削波。**这是本脚本唯一一处自研的算法，已明确标注。**
2. **音素化**：默认 `--phonemizer auto`。auto 的判据是"声库能不能用音素化器"；
   一律失败时回落到 **把歌词当别名直接查 oto**（这与旧引擎的行为一致，
   所以任何 UTAU 声库都能出声）。指定 `none` 就是强制走别名直查。
3. `worldline.dll` 由 `singing.openutau.native_lib` 解析（随引擎包分发 6 个平台）。
"""

import argparse
import json
import math
import os
import re
import sys
import traceback

_HERE = os.path.dirname(os.path.abspath(__file__))
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)

# ★ 必须在 sys.path 调整**之后**导入：包 `singing` 就在本目录下
from singing.openutau.phonemizer import Phoneme, Phonemizer, Result  # noqa: E402

VERSION = 'openutau-port/0.2.0'
SR = 44100


def emit_result(obj):
    sys.stdout.write('###RESULT ' + json.dumps(obj, ensure_ascii=False) + '\n')
    sys.stdout.flush()


def emit_progress(percent, text=''):
    sys.stdout.write('###PROG ' + json.dumps({'percent': int(percent), 'text': text},
                                            ensure_ascii=False) + '\n')
    sys.stdout.flush()


def warn(msg):
    sys.stderr.write('[engine_openutau] ' + str(msg) + '\n')
    sys.stderr.flush()


# ---------------------------------------------------------------- 宿主（PathManager / ToolsManager / VoicebankFiles 的替身）

def setup_host(cache_dir, root_dir=None):
    """把 `ClassicHost` 的路径字段填好（对应 C# `PathManager.Inst` 的表达式属性）。

    不填的话 `ToolsManager.SearchResamplers` 会走进上游"扫描失败即清空整张表"的分支
    （见 `tools_manager.py` 的 docstring），后面连内置的 `worldline` 都取不到。

    """
    from singing.openutau.classic import resampler_item
    host = resampler_item.host
    host.root_path = root_dir or _HERE
    host.data_path = cache_dir
    host.cache_path = cache_dir
    try:
        os.makedirs(cache_dir, exist_ok=True)
    except OSError as e:
        warn('创建缓存目录失败：%s' % e)
    return host


def setup_phonemizers():
    """把**已导入**的音素化器登记进 `PhonemizerFactory` 并排好序。

    ★ C# 靠 `AppDomain` 扫描已加载的程序集自动发现；Python 没有运行时反射扫模块，
      所以改成**显式导入** `plugin_builtin`（它 import 全部内置音素化器，
      `@register` 装饰器在此过程中填 `_REGISTRY`），再逐个喂给 `PhonemizerFactory.get()`
      建工厂条目，最后 `build_list()` 按 tag 排序。
      —— 载体不同，行为等价：宿主能按 tag / 类型全名两种方式找到音素化器。
    """
    try:
        from singing.openutau import plugin_builtin            # noqa: F401  仅为触发注册
        from singing.openutau.api import PhonemizerFactory
        from singing.openutau.phonemizer import registered
        for cls in registered().values():
            PhonemizerFactory.get(cls)
        PhonemizerFactory.build_list()
        return len(PhonemizerFactory.get_all())
    except Exception as e:                                    # noqa: BLE001
        warn('音素化器注册表构建失败（不影响按 tag 的既有路径）：%s' % e)
        return 0


def setup_g2p():
    """装上 G2p 的 ONNX 会话工厂（**进程级**，所以每个子命令都调）。

    `g2p/pack.py` 的 `predict` 需要它才能对**未登录词**做神经网络预测；
    **不装也能跑**（`session is None` → 退化成纯词典查找），只是多音字消歧会弱。

    ★ 为什么不放在 `setup_host` 里：那个函数只在 `render-track` 路径上被调用
      （`cmd_probe` 不走它），而会话工厂是**全局**的 —— 装在 `main()` 里
      才能让 `probe` 也具备（将来做"声库/音素化能力自检"时会用到）。

    ★ 失败只 warn 不抛：引擎的其余部分与 onnxruntime 无关，不该因为它整个挂掉。
    """
    try:
        from singing.openutau.g2p import models as g2p_models
        if g2p_models.install_onnx_session_factory():
            warn('G2p 神经网络已启用（onnxruntime 会话工厂就绪）')
        else:
            warn('未启用 G2p 神经网络（缺 onnxruntime），未登录词将退化为纯词典查找')
        return True
    except Exception as e:                               # noqa: BLE001
        warn('G2p 神经网络初始化失败（不影响其余功能）：%s' % e)
        return False


# ---------------------------------------------------------------- 声库 → 歌手

def load_singer(vb_dir):
    """从目录加载 UTAU 声库并返回 `ClassicSinger`。

    优先走**照搬的** `VoicebankLoader`（有 `character.txt` 时它会连 character.yaml /
    subbank / prefix.map 一起读）；没有 `character.txt` 的裸 oto.ini 声库也支持
    （只装 oto，元信息留空）—— 旧引擎本来就能渲染这种声库，不能因为换引擎就退化成不能出声。
    """
    from singing.openutau.classic import VoicebankLoader, adjust_singer_type
    from singing.openutau.oto import Voicebank

    vb_dir = os.path.abspath(vb_dir)
    if not os.path.isdir(vb_dir):
        raise ValueError('声库目录不存在：%s' % vb_dir)

    char_txt = os.path.join(vb_dir, 'character.txt')
    bank = Voicebank()
    bank.base_path = vb_dir
    # ★ 统一入口（2026-10-06）：`bank.file` 一律指向 character.txt，**存不存在都走同一条路**。
    #   旧实现给不存在的分支留了 `bank.file = ''`，于是 `ClassicSinger.reload()` →
    #   `Voicebank.reload()` → `load_info('')` 抛 FileNotFoundError，最后报成
    #   「声库加载失败（oto 表为空？）」—— 没有 character.txt 的声库直接不可用。
    #   缺文件的情况由 `parse_character_txt` 兜底（只跳过读文件）。
    bank.file = char_txt
    VoicebankLoader.load_info(bank, char_txt, vb_dir)
    VoicebankLoader.load_subbanks(bank)
    VoicebankLoader.load_oto_sets(bank, vb_dir)
    if not (bank.name or '').strip():
        bank.name = os.path.basename(os.path.normpath(vb_dir))   # 无 character.txt 时用目录名当显示名
    singer = adjust_singer_type(bank)
    if singer is None:
        raise ValueError('声库无法识别歌手类型：%s' % vb_dir)
    # ClassicSinger 默认未加载（上游把加载交给宿主），这里补上这一下
    if not getattr(singer, 'loaded', False):
        singer.found = True
        singer.reload()
    if not getattr(singer, 'loaded', False):
        raise ValueError('声库加载失败（oto 表为空？）：%s' % vb_dir)
    return singer


# ---------------------------------------------------------------- 工程

#: UTAU 渲染必需的表达式表（对齐 `engine_utau.py` 与 OpenUTAU 的 `Ustx.AddDefaultExpressions`）
def build_project(bpm=120.0, tempo_map=None):
    """造一个带标准表达式表与时间轴的空工程（对应 C# `Ustx.Create()`）。

    `tempo_map` 是应用侧的多点变速 `[{beat, bpm}]`（拍单位）——给了就整体替换
    tempos（对应 ustx 的 tempos 列表；beat→tick = beat × 480，与 tempo 无关），
    `bpm` 标量退化为「首点兜底 / 缺省」。

    ★ 表达式表**必须用 `format.add_default_expressions` 的全套**（26 个描述符，
      含 genc/brec/pitd/tenc 等全部 CURVE）——旧实现手写了 7 条子集，导致曲线
      渲染通路里 genc/brec 因找不到描述符被整条丢弃。
    """
    from singing.ustx import UProject, UTempo
    from singing.ustx.format import add_default_expressions

    project = UProject()
    add_default_expressions(project)
    points = []
    for p in (tempo_map or []):
        if not isinstance(p, dict):
            continue
        try:
            beat = float(p.get('beat'))
            tbpm = float(p.get('bpm'))
        except (TypeError, ValueError):
            continue
        if beat < 0 or not (20.0 <= tbpm <= 400.0):
            continue
        points.append(UTempo(position=int(round(beat * project.resolution)), bpm=tbpm))
    if not any(t.position == 0 for t in points):
        points.insert(0, UTempo(position=0, bpm=float(bpm or 120.0)))
    try:
        project.tempos = points
    except Exception:                                       # noqa: BLE001
        pass
    project.time_axis.build_segments(project)
    return project


def _num(d, *keys, default=0.0):
    for k in keys:
        if k in d and d[k] is not None:
            try:
                return float(d[k])
            except (TypeError, ValueError):
                continue
    return default


def _clamp(v, lo, hi):
    """区间钳制（build_part 的颤音/表达式映射用）。

    ★ 别删：except 吞掉 NameError 会把「用了未定义函数」这类真 bug
      静默降级成默认值——旧版颤音哑火就是这条链路。
    """
    return lo if v < lo else (hi if v > hi else v)


def _ms_delta_to_ticks(axis, pos_tick, delta_ms):
    """把**相对**毫秒增量换算成 tick —— 实现在 `TimeAxis.ms_delta_to_ticks`。"""
    return axis.ms_delta_to_ticks(pos_tick, delta_ms)


#: 音名 → 音级（`C4` → 60）
_NAME_TO_PC = {'C': 0, 'D': 2, 'E': 4, 'F': 5, 'G': 7, 'A': 9, 'B': 11}


def note_name_to_midi(name, default=60):
    """`"C4"` → 60，`"A#3"` → 58。解析不了就给 `default`（不抛，与旧引擎一致）。"""
    s = str(name or '').strip()
    m = re.match(r'^([A-Ga-g])([#b]*)(-?\d+)$', s)
    if not m:
        return default
    pc = _NAME_TO_PC[m.group(1).upper()]
    for ch in m.group(2):
        pc += 1 if ch == '#' else -1
    return 12 * (int(m.group(3)) + 1) + pc


def build_part(project, track, notes, tpb=480, curves=None):
    """把应用侧的音符 JSON 变成一个 `UVoicePart`。

    **同时吃两套字段名**，以便和旧引擎 / 一致性测试互通：

    | 语义 | 应用侧（`UtauRender.renderPayload`） | 测试/通用侧 |
    |---|---|---|
    | 音高 | `note: "C4"`（音名），或 `pitch` / `tone`（MIDI 数字） | 同左 |
    | 时长 | `length_ms`（毫秒，**无起点** → 顺序累加） | `durBeat` / `dur`（拍） |
    | 起点 | 无（累加）/ `start`（毫秒）/ `startBeat`（拍） | 同左 |
    | 音高曲线 | `pitch_curve: [{pos: 0..1, cents}]` | `pitchData: [{x,y}]` |
    | 音高偏差 | `pitch_cents`（音分） | 同左 |
    | 颤音 | `vibrato: {depth_cent, freq_hz, delay_ms, fade_ms}` | `vibrato` + `vibDepth`… |

    `curves`：应用侧自动化子轨 `[{abbr, points: [{beat, value}]}]`（拍单位）——
    连续曲线值进渲染的关键通路（此前只有逐音符采样值，画了曲线渲染根本不理）。
    abbr 映射 `DYN→dyn / GEN→genc / BRE→brec`，坐标 beat×tpb（part.position=0）。

    ★ **单位转换（只 DYN 有）**：前端力度是 0..100（100=全音量），ustx 的 dyn
      曲线是 **0.1dB** 单位、范围 -240..120（0 = 0dB = 全音量，min 视为静音帧）。
      映射 `ustx = round(v × 2.4) − 240`。GEN 与 genc 同为 -100..100 直传；
      BRE 前端 0..100 只覆盖 brec 的正半轴（负半轴 UI 暂未暴露），直传。

    ★ UTAU 的 `flags`（`g`/`B`/`b`/`p`…）是**旧引擎自己的旋钮**，OpenUTAU 走的是
      表达式体系；这里**不解析** flags（照搬渲染链路，不做语义映射），需要时走音素化器
      或音高曲线表达。

    ## 每音符表达式（对齐 OpenUTAU 的 Note.phonemeExpressions）

    应用侧可以给每个音符带 `expressions`（`{abbr: 数值}`），取值对应 OpenUTAU 的表达式表
    （`vol / vel / dyn / atk / dec / shft / clr`，见 `build_project` 里的 `_EXPRESSION_SPECS`）。
    这些值落到**该音符的每个音素**上 —— 与上游一致：`UPhoneme.GetExpression` 先查
    `note.phoneme_expressions` 里 `index == 该音素下标` 的项，查不到才回落到轨道默认值。

    ★ 下标取值与上游一致：OpenUTAU 里**每个音符的音素下标从 0 开始**，宿主给的音符级
      数值落在 index 0（首个音素，通常是元音）上 —— 见
      `test_openutau_core_matches_source.py` 里 `part.notes[*].phoneme_indexes == [0]` 的断言。
      本函数在音素化**之前**执行，所以按 `n['phoneme_indexes']` 预置该下标，缺省用 0；
      调用方要精细到某个音素，传自己的下标列表即可。这样 `render_track` 之后不必再回填。
    """
    from singing.ustx import (
                              PitchPoint, UCurve, UExpression, UExpressionType, UNote, UPhonemeOverride, UPitch, UVibrato, UVoicePart)

    axis = project.time_axis
    part = UVoicePart(track_no=0, position=0)

    # ---- 应用侧曲线 → part.curves（渲染链路 render_phrase 从这里采样）
    #: 前端 abbr → ustx abbr（值域一致才直传；DYN 在下面单独换算）
    #: PIT = 轨级音高曲线（音分，相对音符音高的偏差）——与 ustx 的 pitd 完全同义，
    #: render_phrase 会对渲染音高做 `pitches[i] += pitd.sample(...)` 偏差应用。
    _ABBR_MAP = {'DYN': 'dyn', 'GEN': 'genc', 'BRE': 'brec', 'PIT': 'pitd'}
    _got_dyn = False
    for c in (curves or []):
        if not isinstance(c, dict):
            continue
        abbr = _ABBR_MAP.get(str(c.get('abbr') or '').upper())
        if not abbr:
            continue
        desc = project.expressions.get(abbr)
        if desc is None or desc.type != UExpressionType.CURVE:
            continue
        pts = []
        for p in (c.get('points') or []):
            if not isinstance(p, dict):
                continue
            beat = _num(p, 'beat', default=-1.0)
            value = _num(p, 'value', default=None)
            if beat is None or beat < 0 or value is None:
                continue
            if abbr == 'dyn':
                value = round(value * 2.4) - 240          # 0..100 → -240..0（0.1dB）
            pts.append((int(round(beat * tpb)), value))
        if not pts:
            continue
        pts.sort()
        part.curves.append(UCurve(xs=[p[0] for p in pts], ys=[p[1] for p in pts],
                                  abbr=abbr, descriptor=desc))
        if abbr == 'dyn':
            _got_dyn = True

    # 占位 dyn 曲线（全 0 = 0dB = 全音量）：只在没有真实 dyn 曲线时挂，
    # 否则会把用户画的力度曲线顶掉。
    dyn_desc = project.expressions.get('dyn')
    if dyn_desc is not None and not _got_dyn:
        part.curves.append(UCurve(xs=[0], ys=[0], abbr='dyn', descriptor=dyn_desc))

    out = []
    cursor_ms = 0.0
    for note_i, n in enumerate(notes or []):
        if not isinstance(n, dict):
            continue

        # ---- 音高
        if n.get('note'):
            tone = note_name_to_midi(n.get('note'))
        else:
            tone = int(_num(n, 'pitch', 'tone', default=60.0))

        # ---- 时长 / 起点（ms 为准，其次拍）
        dur_ms = _num(n, 'length_ms', 'lengthMs', 'durationMs', default=-1.0)
        if dur_ms > 0:
            duration = int(round(axis.ms_pos_to_tick_pos(dur_ms)))
        else:
            duration = int(round(_num(n, 'durBeat', 'dur', 'duration', default=1.0) * tpb))
        if duration <= 0:
            continue

        if 'start' in n or 'startMs' in n:
            # ms 起点走时间轴换算（多点变速下 axis 分段换算才是对的）
            pos_ms = _num(n, 'start', 'startMs', default=cursor_ms)
            position = int(round(axis.ms_pos_to_tick_pos(pos_ms)))
        elif 'startBeat' in n:
            # ★ 拍→tick 直换（×tpb），**与 tempo 无关**——旧实现绕道
            #   `startBeat × 60000/bpm → ms → tick`，单点时数值巧合相等，
            #   多点变速下所有音符都会错位（diffsinger/pipeline.py 有同样的前车之鉴）。
            position = int(round(_num(n, 'startBeat', default=0.0) * tpb))
        else:
            position = int(round(axis.ms_pos_to_tick_pos(cursor_ms)))
        cursor_ms = axis.tick_pos_to_ms_pos(position + duration)

        # ---- 音高曲线：pitchData/pitchPoints（x=ms，y=0.1 半音）优先；
        #      其次 pitch_curve（pos 0..1，cents → ms / 0.1 半音）。
        #      pitch_cents 是整颗音符的移调，走 UNote.tuning（百分之一半音），
        #      不再塞进弯音点里（那样会被 snapFirst 覆盖、且量纲差 10 倍）。
        pts = []
        raw = n.get('pitchData')
        if not isinstance(raw, list):
            raw = n.get('pitchPoints') if isinstance(n.get('pitchPoints'), list) else []
        for p in raw or []:
            if isinstance(p, dict):
                pts.append((int(_num(p, 'x', default=0.0)), int(_num(p, 'y', default=0.0))))
            elif isinstance(p, (list, tuple)) and len(p) >= 2:
                pts.append((int(p[0]), int(p[1])))
        if not pts:
            for i, p in enumerate(n.get('pitch_curve') or []):
                if isinstance(p, dict):
                    # PitchPoint.x 的单位是**毫秒**（RenderPhrase 用谱面时间轴换算回 tick），
                    # y 的单位是 0.1 半音（RenderPhrase 里 y*10 得音分）。
                    note_ms = (axis.tick_pos_to_ms_pos(position + duration)
                               - axis.tick_pos_to_ms_pos(position))
                    pos = int(round(_num(p, 'pos', default=0.0) * note_ms))
                    cents = _num(p, 'cents', default=0.0)
                    pts.append((pos, int(round(cents / 10.0))))
        cents = _num(n, 'pitch_cents', 'pitchCents', default=0.0)
        if not pts:
            # ★ 默认弯音点（OpenUtau `UProject.CreateNote()` / `DefaultPortamento`
            #   "Standard"：PortamentoStart=-40ms，PortamentoLength=80ms）：相对音符
            #   起点 (-40,0) 与 (+40,0)，单位毫秒 / 0.1 半音。
            #   缺了这两个点，note 只剩 (0,0) 单点；`UNote.Validate` 的 snapFirst 会
            #   把该点改成「上一音符音高 - 本音符音高」，RenderPhrase 再把单点延伸到
            #   符尾 → 相邻音符整颗唱成上一个音（gap 音符 snapFirst 归 0 所以正常）。
            #   有了这两个点，snapFirst 只把起点拉到上一音高，80ms 内滑到本音高。
            pts = [(-40, 0), (40, 0)]
        pts.sort()

        # ---- 颤音：完整 8 参（新字段优先，旧 4 参 vibFade 兜底 in=out）。
        #      ★ 旧实现给 UVibrato 传了不存在的 length_in/length_out 参数，
        #        dataclass 直接抛 TypeError 被 except 吞掉 → 颤音从未真正构造成功
        #        （一直是默认 length=0 = 关）。这里一并修掉。
        try:
            v = n.get('vibrato')
            if isinstance(v, dict) and (_num(v, 'depth_cent', 'depthCent', default=0.0) or 0):
                # 旧 renderPayload 格式：{depth_cent, freq_hz, delay_ms, fade_ms}
                # delay/fade 是**毫秒** → 按音符时长换算成 in/out 百分比
                note_ms = axis.tick_pos_to_ms_pos(position + duration) - axis.tick_pos_to_ms_pos(position)
                in_pct = _clamp(_num(v, 'delay_ms', default=0.0) / note_ms * 100.0, 0, 100) if note_ms > 0 else 0.0
                out_pct = _clamp(_num(v, 'fade_ms', default=0.0) / note_ms * 100.0, 0, 100) if note_ms > 0 else 0.0
                vib = UVibrato(length=100,
                               period=_clamp(1000.0 / _num(v, 'freq_hz', 'freqHz', default=5.5)
                                             if _num(v, 'freq_hz', 'freqHz', default=0) > 0 else 175.0, 5, 500),
                               depth=_clamp(_num(v, 'depth_cent', 'depthCent', default=40.0), 5, 200),
                               vib_in=in_pct, vib_out=out_pct)
            elif n.get('vibrato'):
                freq = _num(n, 'vibFreq', default=5.5)
                fade = _clamp(_num(n, 'vibFade', default=0.0), 0, 100)
                vib = UVibrato(
                    length=100,
                    period=_clamp(1000.0 / freq if freq > 0 else 175.0, 5, 500),
                    depth=_clamp(_num(n, 'vibDepth', default=35.0), 5, 200),
                    vib_in=_clamp(_num(n, 'vibIn', default=fade), 0, 100),
                    vib_out=_clamp(_num(n, 'vibOut', default=fade), 0, 100),
                    shift=_clamp(_num(n, 'vibShift', default=0.0), -100, 100),
                    drift=_clamp(_num(n, 'vibDrift', default=0.0), -100, 100),
                    vol_link=_clamp(_num(n, 'vibVolLink', default=0.0), -100, 100))
            else:
                vib = UVibrato(length=0)
        except Exception as e:                              # noqa: BLE001
            # 兜底不该静默：颤音哑火这种 bug 靠它才暴露（见上方注释）
            warn('颤音构造失败，退回默认（关）：%s' % e)
            vib = UVibrato()

        unote = UNote(position=position, duration=duration, tone=tone,
                      tuning=int(round(cents)),
                      lyric=str(n.get('lyric') or ''),
                      pitch=UPitch(data=[PitchPoint(x=x, y=y) for x, y in pts]),
                      vibrato=vib)
        # ---- 音素覆写（音素级时间微调）：前端单位 ms → 引擎 offset 走 tick
        #      （phoneme.position += override.offset，见 part_validate.py:291）、
        #      preutterDelta/overlapDelta 直传（phoneme.preutter 是 ms 域）。
        for o in (n.get('phonemeOverrides') or []):
            if not isinstance(o, dict):
                continue
            idx = int(_num(o, 'index', default=-1))
            if idx < 0:
                continue
            ov = UPhonemeOverride(index=idx)
            off_ms = _num(o, 'offset', default=None)
            if off_ms is not None:
                ov.offset = _ms_delta_to_ticks(axis, position, off_ms)
            pd = _num(o, 'preutterDelta', default=None)
            if pd is not None:
                ov.preutter_delta = float(pd)
            od = _num(o, 'overlapDelta', default=None)
            if od is not None:
                ov.overlap_delta = float(od)
            if ov.offset is None and ov.preutter_delta is None and ov.overlap_delta is None:
                continue          # 只有 index 没有任何值 → 无意义，丢弃
            unote.phoneme_overrides.append(ov)
        # 原始 JSON 挂运行时属性：音素化之后 `note_expressions.apply_note_expressions`
        # 从这里取 per-note 的 velocity/volume/gender/breath 写成音素级表达式
        # （UNote 模型没有这些字段，且表达式要按音素 index 匹配，只能后挂）。
        unote._app_note = n
        unote._app_index = note_i
        # ---- 表达式 → 该音符每个音素的 phoneme_expressions
        #      两级来源，**音素级优先**：
        #        1) 音符级 `expressions`（落到 `phoneme_indexes` 给的每个下标，缺省 [0]）
        #        2) 音素级 `phoneme_expressions: [{'index': i, 'expressions': {abbr: 数值}}]`
        #      ★ 同一 (下标, abbr) 只允许留一条：`UPhoneme.get_expression` 取的是**首个**
        #      命中项，所以被音素级覆盖的 (下标, abbr) 必须从音符级的扩散里排除，
        #      否则「辅音 100 / 元音 55」里的辅音会被音符级的 90 抢先命中。
        #      识别不了的 abbr、非法下标、类型不对的条目一律静默跳过：
        #      表达式表由工程决定，前端多传了不该让整轨渲染失败。
        pe_entries = []            # [(下标, abbr, 描述符, 值)]
        covered = set()            # 已被音素级覆盖的 (下标, abbr)
        raw_pe = n.get('phoneme_expressions')
        if isinstance(raw_pe, (list, tuple)):
            for item in raw_pe:
                if not isinstance(item, dict):
                    continue
                try:
                    idx = int(item.get('index'))
                except (TypeError, ValueError):
                    continue
                if idx < 0:
                    continue
                vals = item.get('expressions')
                if not isinstance(vals, dict):
                    continue
                for abbr, val in vals.items():
                    desc = project.expressions.get(str(abbr))
                    if desc is None:
                        continue
                    try:
                        fv = float(val)
                    except (TypeError, ValueError):
                        continue
                    pe_entries.append((idx, str(abbr), desc, fv))
                    covered.add((idx, str(abbr)))

        exp_list = []
        raw_exp = n.get('expressions')
        if isinstance(raw_exp, dict):
            raw_idx = n.get('phoneme_indexes')
            # 缺省 0：上游每个音符的音素下标都从 0 起（宿主给的音符级数值落在首个音素上）
            indexes = [int(i) for i in raw_idx] if isinstance(raw_idx, (list, tuple)) and raw_idx \
                else [0]
            for abbr, val in raw_exp.items():
                desc = project.expressions.get(str(abbr))
                if desc is None:
                    continue
                try:
                    fv = float(val)
                except (TypeError, ValueError):
                    continue
                for idx in indexes:
                    if (int(idx), str(abbr)) in covered:
                        continue
                    exp_list.append(UExpression(index=int(idx), abbr=str(abbr),
                                                descriptor=desc, _value=fv))
        for idx, abbr, desc, fv in pe_entries:
            exp_list.append(UExpression(index=idx, abbr=abbr, descriptor=desc, _value=fv))

        unote.phoneme_expressions = exp_list
        out.append(unote)
    part.notes.extend(out)
    return part


# ---------------------------------------------------------------- 音素化

def pick_phonemizer(singer, name):
    """按名字/自动挑一个音素化器；挑不到或明确要 `none` 就返回 `None`（走别名直查）。"""
    if name == 'none':
        return None
    if name and name != 'auto':
        # ★ 先按**类型全名**找：上游 `default_phonemizer` 存的是
        #   `PhonemizerFactory.type.FullName`（见 `PhonemizerTypeValues`），
        #   真实 .ustx 里就是这种值 —— 只按 tag 查会查不到。
        from singing.openutau.api import PhonemizerFactory
        _fac = PhonemizerFactory.get_by_type_name(name)
        if _fac is not None:
            return _fac.create()
        from singing.openutau.phonemizer import registered
        cls = registered().get(name)
        if cls is None:
            # 也接受小写 tag（如 'ja vcv'）
            for k, v in registered().items():
                if k.lower() == name.lower():
                    cls = v
                    break
        if cls is None:
            raise ValueError('没有这个音素化器：%s' % name)
        return cls()
    # auto：优先声库声明的 default_phonemizer，其次按歌手类型猜
    candidates = []
    try:
        dp = singer.default_phonemizer
        if dp:
            candidates.append(str(dp))
    except Exception:                                       # noqa: BLE001
        pass
    from singing.openutau.phonemizer import registered
    reg = registered()
    stype = ''
    try:
        stype = str(singer.singer_type)
    except Exception:                                       # noqa: BLE001
        pass
    if stype in ('CV', 'VCV'):
        candidates += ['JA VCV', 'ZH VCV', 'ZH CVVC']
    elif stype in ('CVC', 'CVVC'):
        candidates += ['ZH CVVC', 'JA CVVC', 'JA VCV', 'ZH VCV']
    from singing.openutau.api import PhonemizerFactory
    for c in candidates:
        # ★ 候选可能是 tag（'ZH CVVC'），也可能是类型全名（声库 default_phonemizer）
        _fac = PhonemizerFactory.get_by_type_name(c)
        if _fac is not None:
            return _fac.create()
        cls = reg.get(c)
        if cls is not None:
            return cls()
    return None


class _AliasDirectPhonemizer(Phonemizer):
    """「歌词即别名」的音素化器：一个音符 → 一个音素，音素名就是歌词。

    UTAU 声库最常见的用法就是 `oto.ini` 里的别名直接等于歌词，所以**即使一个语言
    音素化器都没有，本引擎也能出声**（与旧 `engine_utau.py` 的行为一致）。
    走 `validate_part_phonemes` 这条已验证的编排，prev/next 链与索引回填都交给它。
    """

    name = 'Alias (direct)'
    tag = 'ALIAS'
    language = ''

    def set_singer(self, singer) -> None:
        self.singer = singer

    def process(self, notes, prev=None, next_=None, prev_neighbour=None,
                next_neighbour=None, prevs=None) -> 'Result':
        return Result(phonemes=[Phoneme(index=0, phoneme=str(n.lyric or '')) for n in notes])


def run_phonemizer(project, track, part, singer, name):
    """对 part 跑音素化（`UPart` 的音素化段，对应 `part_validate.validate_part_phonemes`）。

    音素化器不可用时**回落到别名直查**而不是报错 —— 否则老声库会直接不能出声。
    """
    warns = []
    if name == 'none':
        ph = _AliasDirectPhonemizer()
    else:
        ph = pick_phonemizer(singer, name)
        if ph is None:
            ph = _AliasDirectPhonemizer()
            warns.append('没有可用的语言音素化器，按别名直查 oto（歌词需与 oto.ini 别名逐字一致）')
    try:
        ph.set_singer(singer)
        from singing.openutau import ValidateOptions
        from singing.openutau.part_validate import validate_part_phonemes
        validate_part_phonemes(ValidateOptions(), project, track, part, ph, timestamp=1)
        tag = getattr(ph, 'tag', '') or '?'
        return tag, len(part.phonemes), warns
    except Exception as e:                                  # noqa: BLE001
        warn('音素化失败，回落到别名直查：%s' % e)
        return 'none', 0, warns + ['音素化失败（%s）' % str(e)[:160]]


# ---------------------------------------------------------------- 渲染

def _assemble(results, phrases):
    """把各乐句的样本按时间轴摆成一条单声道轨。

    ★ **本脚本唯一一处自研算法**（上游是 `RenderEngine` + `MixPlanner`，属 M3 未搬）：
    摆位照搬 C# 的 `phraseOffsetMs = layout.positionMs - layout.leadingMs`；
    重叠区**相加**（与上游 `SampleSlot.Mix` 的 `buffer += data` 一致）—— 之前写的是
    `if v > buf[j]` 取 max，而 buf 初值是 0：**所有负样本都被丢掉**（半波整流），
    单乐句输出因此出现 0.04~0.075 的直流偏置（约 -23dBFS）和削掉的负半周。
    """
    total = 0
    spans = []
    for phrase, res in zip(phrases, results):
        samples = getattr(res, 'samples', None)
        if not samples:
            continue
        offset_ms = phrase.position_ms - (getattr(res, 'leading_ms', 0.0) or 0.0)
        start = int(round(offset_ms / 1000.0 * SR))
        if start < 0:
            samples = samples[-start:]
            if not len(samples):
                continue
            start = 0
        spans.append((start, samples))
        total = max(total, start + len(samples))
    buf = [0.0] * max(0, total)
    for start, samples in spans:
        for i, v in enumerate(samples):
            j = start + i
            if j >= len(buf):
                break
            buf[j] += v
    return buf


def render_track(vb_dir, notes, out_path, sample_note='C4', phonemizer='auto',
                 tpb=480, bpm=120.0, cache_dir=None, tempo_map=None, curves=None,
                 renderer='CLASSIC'):
    """渲染整条音轨到 `out_path`（WAV）。返回结果 dict。

    `tempo_map`：多点变速 `[{beat, bpm}]`（拍单位，应用侧 store.tempoMap 同构）；
    给了就覆盖单点 bpm —— 音符的 startBeat→tick 与 tempo 无关，tick→ms 由
    TimeAxis 沿段换算。
    `curves`：自动化子轨 `[{abbr, points:[{beat,value}]}]`（见 build_part）。
    """
    import asyncio

    from singing.openutau import Progress
    from singing.openutau.classic import ClassicRenderer
    from singing.openutau.render_phrase import RenderPhrase
    from singing.openutau.wave import Wave, render_wave_host

    cache_dir = cache_dir or os.path.join(os.path.dirname(os.path.abspath(out_path)), '_ou_cache')
    # 旧版仅取左声道，可能已缓存静音或噪声。保留原文件，改用新缓存。
    setup_host(os.path.join(cache_dir, 'pcm-v2'), _HERE)

    emit_progress(2, '加载声库…')
    singer = load_singer(vb_dir)

    # ★ 渲染器选择（WP4-5 的"最后一跳"）：默认 CLASSIC 就是原来的行为，**一个字节都不变**。
    #   给 WORLDLINE-R / WORLDLINE-R1.1 会换成**乐句级** `WorldlineRenderer` ——
    #   只有那条路会走到 `PhraseSynthV2`（v10 的 `Synth()` / v11 的 `SynthContinuousNoise()`）。
    #   注册在 `classic/__init__.py` 导入时就做完了（`register_worldline_renderers()`）。
    from singing.openutau.renderers import create_renderer, get_renderer_options
    renderer_id = (renderer or 'CLASSIC').strip() or 'CLASSIC'
    # ★ 必须**先按白名单校验**，不能直接丢给 `create_renderer`：
    #   它照搬了上游的**前缀兜底** —— "任何以 WORLDLINE 开头的 id 都落到 R1"。
    #   那是为 ustx 里存的历史字符串设计的；对**用户手敲的 CLI 参数**就成了陷阱：
    #   把 `WORLDLINE-R1.1` 打成 `WORLDLINE-R11` 会**静默变成 v10**，不报错。
    known = list(get_renderer_options())
    if renderer_id not in known:
        raise ValueError('未知渲染器 %r；可选：%s' % (renderer_id, '、'.join(known)))
    if renderer_id == 'CLASSIC':
        renderer_obj = ClassicRenderer()
    else:
        renderer_obj = create_renderer(renderer_id)
        if renderer_obj is None:
            raise ValueError('渲染器 %r 未注册（可选：%s）'
                             % (renderer_id, '、'.join(known)))

    project = build_project(bpm, tempo_map)
    track = project.tracks[0]
    track.renderer_settings.renderer = renderer_id
    track.renderer_settings.renderer_obj = renderer_obj
    track.renderer_settings.resampler = 'worldline'
    track.renderer_settings.wavtool = 'convergence'
    track.singer_obj = singer

    part = build_part(project, track, notes, tpb, curves=curves)
    if not part.notes:
        raise ValueError('没有可渲染的音符')
    project.parts.append(part)

    emit_progress(8, '音素化…')
    ph_tag, ph_count, warns = run_phonemizer(project, track, part, singer, phonemizer)
    if not ph_count:
        raise ValueError('音素化后没有任何音素（歌词是否为空？）')

    # per-note 参数 → 音素级表达式（vel/vol/genc/brec）—— 必须在音素化后
    # （表达式按音素 index 匹配），RenderPhrase.from_part 之前。
    from singing.openutau.note_expressions import apply_note_expressions
    n_exp = apply_note_expressions(project, track, part)
    if n_exp:
        emit_progress(10, '应用音符参数（%d 条表达式）' % n_exp)

    emit_progress(12, '构建乐句…')
    phrases = RenderPhrase.from_part(project, track, part)
    if not phrases:
        raise ValueError('没有可渲染的乐句（音素化后为空）')

    results = []
    rendered_phrases = []
    for i, phrase in enumerate(phrases):
        done = int((i / len(phrases)) * 84)
        emit_progress(12 + done, '渲染乐句 %d/%d' % (i + 1, len(phrases)))
        prog = Progress(len(phrase.phones))

        async def _go(p=phrase, pr=prog):
            return await renderer_obj.render(p, pr, track_no=0)

        with render_wave_host():
            res = asyncio.run(_go())
        if res is None or not getattr(res, 'samples', None):
            warns.append('乐句 %d 没有产出样本（oto 未命中？）' % (i + 1))
            continue
        rendered_phrases.append(phrase)
        results.append(res)

    if not results:
        raise ValueError('全部乐句都没有产出样本；请检查声库 oto.ini 与歌词是否匹配')

    emit_progress(97, '拼接…')
    track_samples = _assemble(results, rendered_phrases)
    from singing.phoneme_timing import phoneme_timing
    rendered = {(p.position_ms, p.end_ms) for phrase in rendered_phrases for p in phrase.phones}

    parent = os.path.dirname(os.path.abspath(out_path))
    if parent:
        os.makedirs(parent, exist_ok=True)
    Wave.write_mono16_wav(out_path, track_samples)

    dur_ms = int(round(len(track_samples) / SR * 1000))
    emit_progress(100, '完成')
    # 音素没命中但仍出了声 → 明确提示（这类问题以前最难查）
    if 'none' in ph_tag and len(warns) == 0:
        warns.append('按别名直查 oto：歌词需与 oto.ini 的别名逐字一致')
    return {
        'ok': True,
        'out': os.path.abspath(out_path),
        'duration_ms': dur_ms,
        'warnings': warns[:40],
        'engine_version': VERSION,
        'voicebank': os.path.abspath(vb_dir),
        'note_count': len(part.notes),
        'phrase_count': len(results),
        'phoneme_timing': phoneme_timing(part.phonemes, len(track_samples) * 1000 / SR, rendered),
        'phonemizer': ph_tag,
        'renderer': renderer_id,
        'sample_rate': SR,
    }


# ---------------------------------------------------------------- CLI

def _load_notes(raw):
    """`--notes` 支持 `@文件`（主进程默认，走临时文件避开 Windows 32K 命令行上限）或 JSON 字面量。

    dict 形态 `{"notes": [...], "curves": [...]}` 会把 curves 一并取出
    （应用侧自动化子轨，连续曲线进渲染用），返回 `(notes, curves)`。
    """
    if not raw:
        return [], None
    if raw.startswith('@'):
        with open(raw[1:], 'r', encoding='utf-8') as f:
            data = json.load(f)
    else:
        data = json.loads(raw)
    if isinstance(data, dict):
        curves = data.get('curves') if isinstance(data.get('curves'), list) else None
        notes = data.get('notes') or []
        return (notes if isinstance(notes, list) else []), curves
    return (data if isinstance(data, list) else []), None


def _load_json_list(raw):
    """`--tempo-map` 等 JSON 列表参数：支持 `@文件` 或 JSON 字面量；坏值一律空列表。"""
    if not raw:
        return []
    try:
        if raw.startswith('@'):
            with open(raw[1:], 'r', encoding='utf-8') as f:
                data = json.load(f)
        else:
            data = json.loads(raw)
    except Exception:                                       # noqa: BLE001
        warn('tempo-map 解析失败，退回单点变速')
        return []
    return data if isinstance(data, list) else []


def cmd_render_track(args):
    try:
        notes, curves = _load_notes(args.notes)
        if not notes:
            return {'ok': False, 'error': '没有音符'}
        res = render_track(args.voicebank, notes, args.out,
                           sample_note=args.sample_note or 'C4',
                           phonemizer=args.phonemizer or 'auto',
                           tpb=args.tpb, bpm=args.bpm,
                           tempo_map=_load_json_list(getattr(args, 'tempo_map', None)),
                           curves=curves,
                           renderer=getattr(args, 'renderer', None) or 'CLASSIC')
        return res
    except Exception as e:                                  # noqa: BLE001
        warn(traceback.format_exc())
        return {'ok': False, 'error': str(e)}


def cmd_probe(args):
    try:
        singer = load_singer(args.voicebank)
        return {
            'ok': True,
            'engine_version': VERSION,
            'name': getattr(singer, 'name', ''),
            'singer_type': str(getattr(singer, 'singer_type', '')),
            'oto_count': len(getattr(singer, 'otos', []) or []),
            'subbank_count': len(getattr(singer, 'subbanks', []) or []),
        }
    except Exception as e:                                  # noqa: BLE001
        return {'ok': False, 'error': str(e)}


# ---------------------------------------------------------------- 导入：.ust/.ustx → 工程数据 JSON

def _infer_language(phonemizer: str) -> str:
    """从音素化器全名猜轨道语言（前端轨道级 language 字段的取值域）。"""
    s = str(phonemizer or '').lower()
    if 'japanese' in s or 'japan' in s:
        return 'ja'
    if 'korean' in s:
        return 'ko'
    if 'english' in s or 'arpasing' in s:
        return 'en'
    if 'cantonese' in s:
        return 'yue'
    return 'zh'


_KANA_RE = re.compile(r'[\u3041-\u30ff\u31f0-\u31ff]')
_HANGUL_RE = re.compile(r'[\uac00-\ud7af\u1100-\u11ff]')


def _track_language(t) -> str:
    """轨道语言：先看音素化器名；DiffSinger 轨的音素化器名不含语言信息
    （如 `OPENUTAU(DiffSinger)`），推断恒为 zh —— 而语言决定 g2p 词典
    （dsdict-<lang>.yaml / dictionary-<lang>.txt），猜错就「歌词无法识别：い」。
    所以音素化器给不出信号时，按歌词文字推断（假名→ja、谚文→ko、其余→zh）。
    2026-10-11：用户导入的日语 ustx 全部歌词无法识别，正是这条链路断了。"""
    lang = _infer_language(getattr(t, 'phonemizer', None))
    if lang != 'zh':
        return lang
    lyrics = ' '.join(str(getattr(n, 'lyric', '') or '')
                      for n in (getattr(t, 'notes', None) or []))
    if _KANA_RE.search(lyrics):
        return 'ja'
    if _HANGUL_RE.search(lyrics):
        return 'ko'
    return lang


def _infer_engine(renderer: str) -> str:
    """渲染器名 → 前端轨道引擎（diffsinger / utau）。"""
    s = str(renderer or '').lower()
    if 'diffsinger' in s or 'vneutron' in s:
        return 'diffsinger'
    return 'utau'


def export_project_json(proj, project_dir: str) -> dict:
    """把 UProject 转成**导入用**的工程数据 JSON（tick/ms 单位，前端再转拍）。

    与 ustx 的对应关系都按「照搬」语义保留：
    * 每条 UTrack → 一条 voice 轨；R 音符剔除（ustx 语义里休止就是音符间隙）。
    * 音符的 pitch 弯音点（x=ms 相对音符起点，y=0.1 半音）换算成
      `pitchCurve: [{tick, cents}]`（**绝对**：tick 为工程绝对位置，
      cents = tone*100 + y*10）；颤音按字段直传。
    * 曲线 → `curves: [{abbr, points: [{tick, value}]}]`（xs 平移 part.position）。
    * UWavePart → 独立 audio 轨（`audio.path` 为**本机绝对路径**，仅内存使用；
      保存进 `.fufumidi` 包时由既有资产机制转存）。
    """
    from singing.openutau.timeaxis import TimeAxis
    from singing.ustx.model import UVoicePart, UWavePart

    axis = TimeAxis()
    axis.build_segments(proj)

    def ms_to_abs_tick(note_abs_tick: int, offset_ms: float) -> int:
        return axis.ms_pos_to_tick_pos(
            axis.tick_pos_to_ms_pos(note_abs_tick) + float(offset_ms))

    out_tracks = []
    voice_parts_by_track: Dict[int, list] = {}
    for i, t in enumerate(proj.tracks):
        fx = []
        fxm = getattr(t, 'mix_fx', None)
        if fxm is not None and getattr(fxm, 'enabled', False):
            fx = [{'type': 'eq', 'enabled': bool(fxm.eq_enabled), 'params': {
                       'lowDb': fxm.eq_low_db, 'midFreq': fxm.eq_mid_freq,
                       'midDb': fxm.eq_mid_db, 'highDb': fxm.eq_high_db,
                       'preset': fxm.eq_preset}},
                  {'type': 'comp', 'enabled': bool(fxm.comp_enabled), 'params': {
                       'thresholdDb': fxm.comp_threshold_db, 'ratio': fxm.comp_ratio,
                       'makeupDb': fxm.comp_makeup_db, 'preset': fxm.comp_preset}},
                  {'type': 'reverb', 'enabled': bool(fxm.reverb_enabled), 'params': {
                       'size': fxm.reverb_size, 'damp': fxm.reverb_damp,
                       'wet': fxm.reverb_wet, 'preDelayMs': fxm.reverb_pre_delay_ms,
                       'preset': fxm.reverb_preset}}]
        out_tracks.append({
            'trackNo': i,
            'kind': 'voice',
            'name': t.track_name,
            'engine': _infer_engine(t.renderer_settings.renderer if t.renderer_settings else ''),
            # ustx 里的 singer 是 id 字符串，本机未必装了同名声库：
            # 导入时**不绑定声库**（置空让用户重选），原名存 singerName 供展示。
            'singer': '',
            'singerName': t.singer or '',
            'language': _track_language(t),
            'muted': bool(t.mute) and not bool(t.solo),
            'volume': t.volume,
            'pan': t.pan,
            'color': t.track_color,
            'fx': fx,
            'notes': [],
            'pitchCurve': [],
            'curves': [],
            'partStarts': [],
        })

    audio_tracks = []
    for part in proj.parts:
        if isinstance(part, UVoicePart):
            if not (0 <= part.track_no < len(out_tracks)):
                continue
            # part 边界（tick，工程绝对）：时间线视图的块状容器
            voice_parts_by_track.setdefault(part.track_no, []).append(part.position)
            tr = out_tracks[part.track_no]
            vel_by_note = {}
            for n in part.notes:
                for e in n.phoneme_expressions:
                    if e.abbr == 'vel' and e.index == 0:
                        vel_by_note[id(n)] = e.value
            for n in part.notes:
                lrc = (n.lyric or '').strip()
                if not lrc or lrc == 'R':        # 休止 = 音符间隙，不进编辑器
                    continue
                note = {
                    'position': part.position + n.position,
                    'duration': n.duration,
                    'tone': n.tone,
                    'lyric': lrc,
                    'velocity': vel_by_note.get(id(n)),
                    'phonemeOverrides': [{
                        'index': o.index, 'phoneme': o.phoneme, 'offset': o.offset,
                        'preutterDelta': o.preutter_delta, 'overlapDelta': o.overlap_delta,
                        'attackTimeDelta': o.attack_time_delta,
                        'releaseTimeDelta': o.release_time_delta,
                    } for o in n.phoneme_overrides],
                }
                v = n.vibrato
                if v is not None and v.length:
                    note['vibrato'] = {
                        'length': v.length, 'depth': v.depth, 'period': v.period,
                        'in': v.vib_in, 'out': v.vib_out,
                        'shift': v.shift, 'drift': v.drift,
                    }
                tr['notes'].append(note)
                # 弯音点 → 绝对 (tick, cents)
                if n.pitch is not None:
                    abs_tick = part.position + n.position
                    for p in n.pitch.data:
                        tr['pitchCurve'].append({
                            'tick': ms_to_abs_tick(abs_tick, p.x),
                            'cents': n.tone * 100 + p.y * 10,
                        })
            for c in part.curves:
                tr['curves'].append({
                    'abbr': c.abbr,
                    'points': [{'tick': part.position + x, 'value': y}
                               for x, y in zip(c.xs, c.ys)],
                })
        elif isinstance(part, UWavePart):
            rel = part.relative_path or ''
            audio_tracks.append({
                'kind': 'audio',
                'name': part.name,
                'audio': {
                    'path': os.path.normpath(os.path.join(project_dir, rel)) if rel else '',
                    'fileName': os.path.basename(rel) or (part.name or 'audio'),
                    'durationMs': part.file_duration_ms,
                    'skip': part.skip, 'trim': part.trim,
                    'fadeIn': part.fadein, 'fadeOut': part.fadeout,
                },
            })

    # 曲线里的空点、缺字段的 note 收个尾（velocity 为 None 就不输出）
    for i, tr in enumerate(out_tracks):
        starts = sorted(set(voice_parts_by_track.get(i) or []))
        tr['partStarts'] = starts
        tr['notes'] = [{k: v for k, v in n.items() if v is not None}
                       for n in tr['notes']]
        tr['notes'].sort(key=lambda x: x['position'])

    return {
        'name': proj.name,
        'comment': proj.comment,
        'ustxVersion': str(proj.ustx_version or ''),
        'resolution': proj.resolution,
        'bpm': proj.tempos[0].bpm if proj.tempos else 120,
        'tempos': [{'position': t.position, 'bpm': t.bpm} for t in proj.tempos],
        'timeSignatures': [{'barPosition': t.bar_position, 'beatPerBar': t.beat_per_bar,
                            'beatUnit': t.beat_unit} for t in proj.time_signatures],
        'tracks': out_tracks + audio_tracks,
    }


def cmd_export_project(args):
    try:
        from singing.ustx.formats import read_project
        proj = read_project([args.project])
        data = export_project_json(
            proj, os.path.dirname(os.path.abspath(args.project)))
        return {'ok': True, 'external': True, 'project': data}
    except Exception as e:                                  # noqa: BLE001
        warn(traceback.format_exc())
        return {'ok': False, 'error': str(e)}


_N_PHONEMIZERS = [0]   # 进程级登记数（list 包装以便 cmd_deps 引用；serve 下 main 首次执行时填充）


def cmd_deps(args):
    """离线轻量探针（serve 会话健康检查用）：不加载声库/模型。"""
    return {'ok': True, 'engine_version': VERSION, 'phonemizers': _N_PHONEMIZERS[0]}


def cmd_serve(args):
    """常驻模式（协议见 engine_server.py）：stdin JSON 行循环。

    每个请求会跑一遍 module.main(argv)——进程级初始化（G2p/音素化器）在
    main 里做了幂等保护，只在首次执行。
    """
    try:
        sys.__stdout__.reconfigure(encoding='utf-8')
    except Exception:                                       # noqa: BLE001
        pass
    import engine_server
    engine_server.serve_loop(sys.modules[__name__])
    return 0


def main(argv=None):

    parser = argparse.ArgumentParser(
        prog='engine_openutau.py',
        description='UTAU 渲染引擎（OpenUTAU 搬运版）')
    sub = parser.add_subparsers(dest='cmd', required=True)

    t = sub.add_parser('render-track', help='渲染多音节音轨为 WAV')
    t.add_argument('--voicebank', required=True, help='声库目录（含 oto.ini）')
    t.add_argument('--notes', required=True, help='音符 JSON，或 @文件路径')
    t.add_argument('--sample-note', default='C4')
    t.add_argument('--out', required=True, help='输出 WAV 路径')
    t.add_argument('--phonemizer', default='auto',
                   help='auto | none | <音素化器 tag，如 "JA VCV"')
    t.add_argument('--tpb', type=float, default=480, help='每拍 tick 数（默认 480）')
    t.add_argument('--bpm', type=float, default=120.0)
    t.add_argument('--tempo-map', default=None,
                   help='多点变速 JSON `[{beat,bpm}]`（拍单位），或 @文件路径；给了就覆盖单点 bpm')
    # ★ WP4-5 的"最后一跳"：默认 CLASSIC 与以前完全一致；换成 Worldline 系列才会走
    #   乐句级 PhraseSynthV2（WORLDLINE-R = v10，WORLDLINE-R1.1 = v11，WORLDLINE-R2 = v20）。
    t.add_argument('--renderer', default='CLASSIC',
                   help='CLASSIC（默认，逐音素）| WORLDLINE-R | WORLDLINE-R1.1 | WORLDLINE-R2')
    t.set_defaults(func=cmd_render_track)

    p = sub.add_parser('probe', help='检查声库能否加载')
    p.add_argument('--voicebank', required=True)
    p.set_defaults(func=cmd_probe)

    ep = sub.add_parser('export-project',
                        help='导入：读取 .ust/.ustx 工程并输出结构化 JSON')
    ep.add_argument('--project', required=True, help='工程文件路径')
    ep.set_defaults(func=cmd_export_project)

    d = sub.add_parser('deps', help='离线依赖检查（serve 健康检查用）')
    d.set_defaults(func=cmd_deps)

    sv = sub.add_parser('serve', help='常驻模式：stdin 每行一个 {id, argv} 请求')
    sv.set_defaults(func=cmd_serve)

    args = parser.parse_args(argv)
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except Exception:                                       # noqa: BLE001
        pass
    # ★ 进程级初始化：G2p 的 ONNX 会话工厂对**每个**子命令都要装
    #   （不装也能跑，只是未登录词退化为纯词典）。放在 args.func 之前。
    #   serve 模式下 main 会被反复调用 → 幂等保护：只在首次执行。
    if not getattr(main, '_inited', False):
        setup_g2p()
        _n = setup_phonemizers()
        _N_PHONEMIZERS[0] = _n
        main._inited = True
        warn('已登记音素化器 %d 个' % _n)
    emit_result(args.func(args))
    return 0


if __name__ == '__main__':
    sys.exit(main())
