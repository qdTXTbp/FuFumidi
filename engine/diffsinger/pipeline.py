# -*- coding: utf-8 -*-
r"""新管线的主流程入口 —— **保持与旧 `engine_diffsinger.render_phrase` 完全一致的契约**。

调用方（不能破）：
* `singing/adapters/diffsinger.py:139` —— `res.get('wav')` / `res.get('sample_rate')` /
  `res.get('warnings')` / `res.get('duration_ms')`
* `main/diffsinger.js:1048-1051` —— `###RESULT` 的 `ok` / `out` / `duration_ms` /
  `bytes` / `pipeline` …（`cmd_render` 会把除 `wav`/`sample_rate` 外的键原样输出）
* `tests/test_diffsinger_smoke.py`、`tests/test_singing_adapters.py`

## ★ 与旧实现的差异（都是有意的）

| | 旧（自造五段式） | 新（本包） |
|---|---|---|
| 分支 | `if vb.get("stages")` → 五段式 | **只有一条路径**；缺 `dsdur` 直接报错 |
| `durations` | 渲染阶段调 `sr3_dur`（被压短 2.6 倍） | A 层产出 ms → `DurationsMsToFrames` 直接换算 |
| `f0` | `sr3_pit` 输出**覆盖**基线 | **只**来自谱面曲线；渲染器不碰音高模型 |
| 响度 | 推到 −1 dBFS（峰值 89%） | **不归一化**（与上游一致，参考音频峰值 20%） |
| 音素前缀 | `ko/n`（裸名兜底命中字母序） | `zh/n`（`ValidatePhoneme` 加 lang 前缀） |
"""

import json
import math
import os
from typing import Dict, List, Optional, Sequence

from . import RenderError
from .diagnostics import WEAK_LOW_NOTES, weak_low_notes
from .g2p import load_ds_g2p
from .phonemizer import empty_phoneme_reason, group_extensions, process_part
from .renderer import DEFAULT_DEPTH, DEFAULT_STEPS, Phrase, build_pitches, render_phrase as _render
from .session import RenderProviders
from .variance import load_variance
from .voicebank import load_singer, for_render

ENGINE_VERSION = '0.3.0'
_P, _F = [], []


def _prog(cb, percent: int, text: str) -> None:
    if cb:
        cb(percent, text)


def _load_payload(raw):
    """把 `--notes` 载荷解析成 `(notes, pitch_curve)`。

    ★ 兼容两种形态（载荷由 `main/diffsinger.js:1049-1052` 写出）：
    * 裸 list —— 一直支持；
    * `{notes, pitchCurve}` 信封 —— 轨有 PIT 曲线时主进程改写的。此前新管线
      不认信封，导致**所有带音高曲线的轨**渲染报「notes 必须是数组」；
      且信封在旧引擎也从未被解开（全引擎没有 pitchCurve 消费方）——
      这里一并补上，曲线交给渲染（对齐 engine_ustx.py:523-537 的 pitd 直传语义）。
    """
    if isinstance(raw, (list, tuple)):
        return [dict(n) for n in raw], []
    if isinstance(raw, (bytes, bytearray)):
        raw = raw.decode('utf-8')
    if isinstance(raw, str) and raw.startswith('@'):
        path = raw[1:].strip().strip('"')
        with open(path, encoding='utf-8') as f:
            raw = f.read()
    try:
        data = json.loads(raw)
    except Exception as e:  # noqa: BLE001
        raise RenderError('notes JSON 解析失败：%s' % e)
    if isinstance(data, dict):
        notes = data.get('notes')
        if not isinstance(notes, list):
            raise RenderError('notes 必须是数组')
        curve = data.get('pitchCurve') or []
        return ([dict(n) for n in notes],
                [dict(p) for p in curve if isinstance(p, dict)])
    if not isinstance(data, list):
        raise RenderError('notes 必须是数组')
    return [dict(n) for n in data], []


def parse_notes(raw) -> List[Dict]:
    """把 `--notes` 的 JSON 解析成音符列表（容忍字符串 / 已解析的 list / 信封）。

    ★ 支持 `@文件路径` 形式 —— `main/diffsinger.js:1008-1012` 用它把音符载荷写进
      临时文件再传路径，**为了绕开 Windows 32K 命令行长度上限**。
    """
    notes, _ = _load_payload(raw)
    return notes


def write_wav(path: str, samples: Sequence[float], sample_rate: int) -> None:
    """分块 WAV 写出（mono int16）。

    ★ **不做响度归一化**（`DiffSingerRenderer.cs:139` 的 `WriteMono16Wav` 写的是
      vocoder 原始输出；`ApplyDynamics` 在**之后**才跑）。我们曾把它推到 −1 dBFS，
      比上游响 4.5 倍。
    """
    directory = os.path.dirname(path)
    if directory:
        os.makedirs(directory, exist_ok=True)
    from singing.pcm import write_mono16
    return write_mono16(path, samples, sample_rate)


def _pad_leading_silence(samples, sr, position_ms, warnings=None):
    """给渲染结果补上「从 0 到本句起点」的静音。

    ★ 为什么必须有：DiffSinger 的渲染器只产出**这一句**的样点，句首在整首歌里的位置
      由 `phrase.position_ms` 决定；上层（OpenUTAU 的合成器）负责把它摆到时间轴上。
      本 CLI 直接写 WAV，就必须自己补 —— 不补的话整条人声整体提前
      （实测《烦恼歌》96BPM：提前 0.82s，恰好等于第一个音素的位置），叠上伴奏全程抢拍。
    """
    try:
        import numpy as _np
        lead = int(round(float(position_ms) / 1000.0 * float(sr)))
        if lead < 0:
            return samples[-lead:]
        if lead > 0:
            return _np.concatenate([_np.zeros(lead, dtype=_np.asarray(samples).dtype),
                                    _np.asarray(samples)])
    except Exception as e:  # noqa: BLE001 —— 补静音失败不该让整次渲染失败
        if warnings is not None:
            warnings.append('前置静音补齐失败（结果可能整体提前 %sms）：%s' % (position_ms, e))
    return samples


def _place_render(samples, sr, phrase, warnings):
    # The vocoder already synthesized the head SP. Place it *before* the first
    # phone, keeping gaps on the same rounded frame grid as acoustic inference.
    from dataclasses import replace
    from singing.phoneme_timing import phoneme_timing

    spans = phrase.rendered_intervals
    lead = spans[0][0] if spans else 0.
    offset_ms = phrase.position_ms - lead
    expected = round(offset_ms / 1000 * sr)
    original_length = len(samples)
    samples = _pad_leading_silence(samples, sr, offset_ms, warnings)
    if len(samples) != original_length + expected or len(spans) != len(phrase.phones):
        return samples, []
    shift = expected * 1000 / sr
    aligned = (replace(phone, position_ms=start + shift, end_ms=end + shift)
               for phone, (start, end) in zip(phrase.phones, spans))
    return samples, phoneme_timing(aligned, len(samples) * 1000 / sr)


def _protect_output(samples, sr):
    """Suppress only edge steps and overrange PCM. Never raise a quiet take."""
    import numpy as np
    audio = np.asarray(samples)
    if not audio.size:
        return samples
    if audio.ndim != 1:
        raise RenderError('渲染音频无效')
    # Avoid a temporary abs() array the size of a full song.
    lo, hi = float(audio.min()), float(audio.max())
    if not math.isfinite(lo) or not math.isfinite(hi):
        raise RenderError('渲染音频中包含无效采样')
    peak = max(abs(lo), abs(hi))
    # At beat zero the timeline can cut into a leading consonant. Do not
    # shift any time, touch the interior, or fade normal near-silent edges.
    ramp = min(audio.size // 2, round(.002 * sr))
    first = ramp >= 2 and abs(audio[0]) > .001
    last = ramp >= 2 and abs(audio[-1]) > .001
    if not first and not last and peak <= 1:
        return samples
    # The phrase-cache arrays can be read-only and reused by A/B playback.
    audio = audio.astype(np.result_type(audio.dtype, np.float32), copy=True)
    if first or last:
        fade = .5 - .5 * np.cos(np.linspace(0., np.pi, ramp))
        if first:
            audio[:ramp] *= fade
        if last:
            audio[-ramp:] *= fade[::-1]
        if peak > 1:
            peak = max(abs(float(audio.min())), abs(float(audio.max())))
    if peak > 1:
        audio *= .98 / peak
    return audio


def render_phrase(cfg: Dict, on_progress=None,
                  axis=None, project=None) -> Dict:
    """渲染入口。`cfg` 的键与旧实现一致（见模块 docstring）。"""
    voicebank = cfg.get('voicebank')
    if not voicebank or not os.path.isdir(voicebank):
        raise RenderError('声库目录不存在：%r' % voicebank)
    notes, pitch_curve = _load_payload(cfg.get('notes'))
    if not notes:
        raise RenderError('没有音符可渲染')
    device = cfg.get('device') or 'auto'
    providers = RenderProviders(device)
    warnings: List[str] = []

    _prog(on_progress, 5, '加载声库配置…')
    # ★ 以前这里写的是 `cfg.get('vocoder') and None or None`（恒为 None）：覆盖参数从来没生效，
    #   却每次都报一条「暂不支持」—— 实际上通用声码器是**能用**的，没有 dsvocoder 的声库正需要它。
    _voc = cfg.get('vocoder') or None
    singer = for_render(load_singer(voicebank, _voc), cfg.get('speaker'))
    vocoder_info = None
    if _voc:
        _name = os.path.basename(str(_voc).rstrip('\\/'))
        try:
            _dir = _voc if os.path.isdir(_voc) else os.path.dirname(str(_voc))
            _used = os.path.realpath(_dir) == os.path.realpath(singer.vocoder.root)
        except Exception:
            _used = False
        vocoder_info = {'source': 'external' if _used else 'voicebank',
                        'model': os.path.basename(getattr(singer.vocoder, 'model', '') or _name)}
    # ★ 语言来自轨道（cfg.language），不再硬编码 'zh'：
    #   多语声库（如 花火 带 zh/ja/ko/en 四本词典）用日文/韩文歌词时必须能切换。
    lang = str(cfg.get('language') or 'zh')
    g2p, dict_name = load_ds_g2p(singer.dur.root, lang, warnings)

    # ---- 谱面 → TimeAxis
    _prog(on_progress, 12, '构建时间轴…')
    if axis is None or project is None:
        axis, project = _make_axis(cfg, notes)
    part = project.parts[0]

    # ---- A 层：音素化（含 dsdur 时长模型）
    _prog(on_progress, 25, '音素化…')
    # ★ 传**真正的 UNote 对象**（`process_part` 要读 `.position` / `.duration` / `.tone` / `.lyric`），
    #   不是 CLI 给的 dict。
    grouped = group_extensions(part.notes)
    phones = process_part(singer, grouped, axis, g2p, lang, providers, warnings)
    if not phones:
        raise RenderError(empty_phoneme_reason(grouped, lang))

    # ---- 组 Phrase
    _prog(on_progress, 40, '构建音高曲线…')
    acoustic = singer.acoustic
    phrase = Phrase(
        axis=axis, part_position=part.position,
        position=phones[0].position, leading=0,
        position_ms=axis.tick_pos_to_ms_pos(phones[0].position),
        # ★ phones[-1].end_ms 已经是**毫秒**，不能再喂给 ms_between_tick_pos(按 tick 解释) ——
        #   那样算出来的时长会偏大（实测 243.9s 的歌唱出 316.8s 的"时长"）。
        duration_ms=float(phones[-1].end_ms) - axis.tick_pos_to_ms_pos(phones[0].position),
        phones=phones,
        need_energy=acoustic.use_energy_embed,
        need_breathiness=acoustic.use_breathiness_embed,
        need_voicing=acoustic.use_voicing_embed,
        need_tension=acoustic.use_tension_embed,
    )
    phrase.pitches = build_pitches(part.notes, axis, part.position,
                                   phrase.position, phrase.leading,
                                   pitd_curve=_track_pitd_curve(project, pitch_curve))
    # 用户曲线（.ustx 的 SHFC/GENC/BREC/VOIC/TENC/VELC）；本 CLI 暂不带曲线 → 全默认
    n = max(64, len(phrase.pitches))
    phrase.tone_shift = [0.0] * n
    phrase.gender = [0.0] * n
    phrase.breathiness = [0.0] * n
    phrase.voicing = [100.0] * n          # ★ VOIC 的中性是 100（见 variance_delta）
    phrase.tension = [0.0] * n
    phrase.energy = [0.0] * n

    # ---- B 层：渲染
    _prog(on_progress, 55, '渲染…')
    variance_cfg = load_variance(voicebank)
    # ★ 本函数已把 0..55 用掉，渲染阶段映射到 55..100 —— 否则进度条会从 55 掉回 5
    options = dict(depth=float(DEFAULT_DEPTH if cfg.get('depth') is None else cfg['depth']),
                   steps=int(cfg.get('steps') or DEFAULT_STEPS),
                   variance_cfg=variance_cfg, on_progress=on_progress)
    preview = None
    fallback_start = 55
    if (cfg.get('phrase_preview') and not cfg.get('full') and
            cfg.get('start_beat') is None and cfg.get('end_beat') is None):
        try:
            from .phrase_preview import render_preview
            # A failed later window may already have reported 60–95%. Resume
            # the whole-track fallback there instead of jumping back to 55%.
            def preview_progress(pct, message):
                nonlocal fallback_start
                fallback_start = max(fallback_start, pct)
                _prog(on_progress, fallback_start, message)

            preview = render_preview(singer, phrase, providers, lang, _render,
                                     dict(options, on_progress=preview_progress))
        except Exception as error:
            # 不接受局部失败的拼接音频。整轨路径也失败时沿用其原始报错。
            warnings.append('乐句试听失败，已切换整轨渲染（%s）' % type(error).__name__)
    if preview is None:
        samples, sr = _render(singer, phrase, providers, **options, progress_range=(fallback_start, 100))
    else:
        samples, sr = preview[:2]

    samples, timing = _place_render(samples, sr, phrase, warnings)
    if not cfg.get('raw_output'):
        samples = _protect_output(samples, sr)
    # Compare only the final aligned vocal. Edited pitch curves can move a
    # sustained note away from its score pitch and invalidate the comparison.
    # A pre-phonemized preview can have timings without a vowel classifier.
    # The advisory must never prevent returning the completed render.
    vowel_test = getattr(g2p, 'is_vowel', None)
    if timing and not pitch_curve and callable(vowel_test) and weak_low_notes(
            samples, sr, timing, grouped, vowel_test):
        warnings.append(WEAK_LOW_NOTES)

    out = cfg.get('out')
    if out:
        write_wav(out, samples, sr)

    _prog(on_progress, 100, '完成')
    return {
        'ok': True,
        'out': out,
        'duration_ms': int(len(samples) / sr * 1000),
        'warnings': warnings[:40],
        'engine_version': ENGINE_VERSION,
        'phoneme_count': len(phones),
        'phoneme_timing': timing,
        'vocoder_info': vocoder_info,
        'sample_rate': sr,
        'device': providers.report(),
        'pipeline': 'upstream',
        **({'phrase_stats': preview[2]} if preview else {}),
        'range': None,
        'wav': samples,
    }


def _track_pitd_curve(project, pitch_curve):
    """轨级音高曲线（应用侧 PIT 泳道：音分@绝对拍）→ pitd `UCurve`。

    ★ 坐标系：`_make_axis` 的 part.position=0，UNote.position 就是工程绝对 tick，
      所以 `beat × ticks_per_beat` 直接可用（同 engine_ustx.py:523-537 的
      「pitchCurve → 段内 pitd 曲线、音分直传」语义；pitd 的 default=0 → 区间外为 0）。
    """
    if not pitch_curve:
        return None
    from singing.ustx.model import UCurve
    ticks_per_beat = float(project.resolution) * 4.0 / float(project.beat_unit or 4)
    pts = []
    for p in pitch_curve:
        if not isinstance(p, dict):
            continue
        try:
            beat = float(p.get('beat'))
        except (TypeError, ValueError):
            continue
        try:
            cents = float(p.get('cents') or 0)
        except (TypeError, ValueError):
            cents = 0.0
        pts.append((int(round(max(0.0, beat) * ticks_per_beat)), int(round(cents))))
    if not pts:
        return None
    pts.sort()
    return UCurve(xs=[x for x, _ in pts], ys=[y for _, y in pts],
                  abbr='pitd', descriptor=project.expressions.get('pitd'))


def _parameter(value, default, low, high):
    if not isinstance(value, (int, float)) or not math.isfinite(value):
        return default
    return min(high, max(low, value))


def _note_expression(note, data):
    """Transfer editor controls to the actual acoustic-input path."""
    note.tuning = round(_parameter(data.get('pitchOffset'), 0, -100, 100))
    offsets = {}
    for override in data.get('phonemeOverrides') or []:
        if not isinstance(override, dict):
            continue
        i = override.get('index')
        if isinstance(i, int) and not isinstance(i, bool) and i >= 0:
            offsets[i] = _parameter(override.get('offset'), 0, -2000, 2000)
    note._app_offsets_ms = offsets
    if not data.get('vibrato'):
        return
    depth = _parameter(data.get('vibDepth'), 35, 0, 100)
    hz = _parameter(data.get('vibFreq'), 5.5, 0, 12)
    if not depth or not hz:
        return
    # The editor's fade is a fraction. Imported projects can store percent.
    # Use a snapshot to retain sub-5-cent and sub-2-Hz settings that the
    # interactive OpenUtau controls would clamp.
    from singing.openutau.pipeline_source import VibratoSource
    fade = _parameter(data.get('vibFade'), 0, 0, 100)
    if fade <= 1:
        fade *= 100
    note.vibrato = VibratoSource(
        length=100, period=1000 / hz, depth=depth,
        vib_in=_parameter(data.get('vibIn'), fade, 0, 100),
        vib_out=_parameter(data.get('vibOut'), fade, 0, 100),
        shift=_parameter(data.get('vibShift'), 0, -100, 100),
        drift=_parameter(data.get('vibDrift'), 0, -100, 100),
    )


def _make_axis(cfg: Dict, notes: Sequence[Dict]):
    """造一个最小的 UProject + TimeAxis（CLI 没有工程上下文时用）。"""
    from singing.ustx.format import add_default_expressions
    from singing.ustx.model import UNote, UProject, UTrack, UVoicePart, UTempo

    p = UProject()
    p.name = 'render'
    p.bpm = float(cfg.get('bpm') or 120)
    # ---- 多点变速：cfg['tempos'] = [{beat, bpm}]（拍单位，应用侧 store.tempoMap 同构）。
    #      拍→tick 与 tempo 无关（见下），多点只影响 tick→ms（TimeAxis 分段换算）。
    tempos_in = cfg.get('tempos') or []
    tempos = []
    for t in tempos_in:
        if not isinstance(t, dict):
            continue
        try:
            beat = float(t.get('beat'))
            tbpm = float(t.get('bpm'))
        except (TypeError, ValueError):
            continue
        if beat < 0 or not (20.0 <= tbpm <= 400.0):
            continue
        tempos.append(UTempo(position=int(round(beat * p.resolution)), bpm=tbpm))
    if tempos:
        if not any(t.position == 0 for t in tempos):
            tempos.insert(0, UTempo(position=0, bpm=p.bpm))
        p.tempos = tempos
    else:
        # ★ 单点也必须显式写 tempos：`p.bpm` 是 ustx v0.6 的废弃字段，
        #   TimeAxis.build_segments 只认 tempos —— 旧实现漏了这一步，
        #   非 120bpm 渲染的 tick→ms 换算全部按默认 120 错位。
        p.tempos = [UTempo(position=0, bpm=p.bpm)]
    p.file_path = os.path.join(os.environ.get('TEMP', '.'), '_diffsinger_cli.ustx')
    add_default_expressions(p)
    tr = UTrack.for_project(p)  # 对应 C# 的 UTrack(UProject) 重载
    tr.track_no = 0
    p.tracks.append(tr)
    part = UVoicePart(track_no=0, position=0, name='render')
    p.parts.append(part)
    # ★ CLI 的音符用**拍**（startBeat / durBeat），而 UProject 用 **tick**。
    #   换算与 bpm **无关**：ticks_per_beat = resolution * 4 / beat_unit
    #   （resolution 固定 480、beat_unit 4 → 每拍 480 tick）。
    #   ★ 我第一版写成 `480 * 60 / bpm`（把毫秒混进来了），在 120bpm 下差 2 倍。
    ticks_per_beat = float(p.resolution) * 4.0 / float(p.beat_unit or 4)
    for note_i, n in enumerate(notes):
        if n.get('startBeat') is not None or n.get('durBeat') is not None:
            pos = int(round(float(n.get('startBeat') or 0) * ticks_per_beat))
            dur = int(round(float(n.get('durBeat', 1.0)) * ticks_per_beat))
        else:
            pos = int(n.get('position') or 0)
            dur = int(n.get('duration') or int(ticks_per_beat))
        part.notes.append(UNote(
            position=max(0, pos), duration=max(1, dur),
            tone=int(n.get('tone') if n.get('tone') is not None
                     else (n.get('pitch') if n.get('pitch') is not None else 60)),
            lyric=str(n.get('lyric') or ''),
        ))
        part.notes[-1]._app_index = note_i
        _note_expression(part.notes[-1], n)
    part.notes.sort(key=lambda x: x.position)
    part.notes[-1].next = None
    part.duration = max(x.position + x.duration for x in part.notes)
    from singing.openutau.timeaxis import TimeAxis
    axis = TimeAxis()
    axis.build_segments(p)
    # UNote 的毫秒字段只在完整工程校验时自动生成。CLI 的 dspitch 也需要
    # 这两项，逐端点走 tempo map 才能正确处理一枚音符内的变速。
    for note in part.notes:
        note.position_ms = axis.tick_pos_to_ms_pos(part.position + note.position)
        note.end_ms = axis.tick_pos_to_ms_pos(part.position + note.end)
    return axis, p


def _pitch_language(singer, requested=None):
    """独立音高编辑优先使用轨道语言，单语声库兼容没有传入语言的旧调用方。"""
    lang = requested
    if not lang:
        # Without a language embedding the runtime does not need a language
        # table, but it still needs the bank's one language-specific dictionary.
        root = singer.dur.root
        languages = set()
        for filename in os.listdir(root):
            for prefix, suffix in (('dsdict-', '.yaml'), ('dictionary-', '.txt')):
                if filename.startswith(prefix) and filename.endswith(suffix):
                    languages.add(filename[len(prefix):-len(suffix)])
        if not languages:
            languages = set(getattr(singer, 'language_ids', {}) or {})
        lang = next(iter(languages)) if len(languages) == 1 else 'zh'
    if (not isinstance(lang, str) or len(lang) > 32 or
            not lang.replace('-', '').replace('_', '').isalnum()):
        raise RenderError('无效的声库语言')
    return lang


def _pitch_edit_entry(voicebank: str, notes, bpm: float, device: str,
                      pitch_steps=None, tempo_map=None, language=None, vocoder=None) -> Dict:
    """`pitch-edit` 的实现（编辑功能，**不参与渲染**）。

    流程：A 层音素化 → `dspitch` 预测 → 按 `NoteBatchEdits.cs:540-566` 写回 PITD。
    ★ 写回的是**音分差**且**只下调**；`voiced == False` 的帧（head/tail SP、
      音素间隙）跳过。
    """
    from .g2p import load_ds_g2p
    from .phonemizer import process_part
    from .pitch_edit import load_pitch, load_rendered_pitch, pitch_result_to_pitd
    from .renderer import build_pitches
    from .session import resolve_providers
    from .voicebank import load_singer

    if isinstance(notes, str) and notes.startswith('@'):
        with open(notes[1:].strip().strip('"'), encoding='utf-8') as f:
            notes = f.read()
    if isinstance(notes, (str, bytes, bytearray)):
        try:
            notes = json.loads(notes)
        except ValueError as exc:
            raise RenderError('notes JSON 解析失败：%s' % exc) from exc
    if isinstance(notes, dict):
        language = language or notes.get('language')
        notes = notes.get('notes')
    if not isinstance(notes, (tuple, list)) or not notes:
        raise RenderError('notes 必须是非空数组')
    raw_notes = parse_notes(notes)
    providers = resolve_providers(device)
    singer = load_singer(voicebank, vocoder) if vocoder else load_singer(voicebank)
    warnings: List[str] = []
    lang = _pitch_language(singer, language)
    g2p, _ = load_ds_g2p(singer.dur.root, lang, warnings)

    cfg = load_pitch(voicebank)
    if cfg is None:
        raise RenderError('该声库没有 dspitch/（无音高预测器）—— '
                          '这是编辑功能，渲染本身不需要它')

    axis, project = _make_axis({'bpm': bpm, 'tempos': tempo_map}, raw_notes)
    part = project.parts[0]
    grouped = group_extensions(part.notes)
    phones = process_part(singer, grouped, axis, g2p, lang, providers, warnings)
    if not phones:
        raise RenderError(empty_phoneme_reason(grouped, lang))
    phrase = Phrase(
        axis=axis, part_position=part.position, position=phones[0].position, leading=0,
        position_ms=axis.tick_pos_to_ms_pos(phones[0].position),
        # ★ phones[-1].end_ms 已经是**毫秒**，不能再喂给 ms_between_tick_pos(按 tick 解释) ——
        #   那样算出来的时长会偏大（实测 243.9s 的歌唱出 316.8s 的"时长"）。
        duration_ms=float(phones[-1].end_ms) - axis.tick_pos_to_ms_pos(phones[0].position),
        phones=phones)
    phrase.pitches = build_pitches(part.notes, axis, part.position,
                                   phrase.position, phrase.leading)
    phrase.tone_shift = [0.0] * max(64, len(phrase.pitches))

    result = load_rendered_pitch(singer, cfg, phrase, part.notes,
                                 singer.phoneme_tokens, g2p, providers,
                                 pitch_steps=pitch_steps)
    pitd = pitch_result_to_pitd(result, phrase, part.position, list(phrase.pitches))
    return {
        'ok': True,
        'points': [[int(x), int(y)] for x, y in pitd],
        'point_count': len(pitd),
        'frames': len(result.tones),
        'voiced_frames': sum(1 for v in result.voiced if v) if result.voiced else None,
        'warnings': warnings[:40],
        'engine_version': ENGINE_VERSION,
        'pipeline': 'upstream-pitch',
    }
