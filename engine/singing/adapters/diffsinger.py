# -*- coding: utf-8 -*-
"""DiffSinger（神经歌声合成）适配器。

歌词预览和渲染共用时长模型的词典与音素表。预览无需声学模型和声码器。

⚠ 关于验证方式的重要事实：**这条流水线不是逐位可复现的**。
实测同一份代码连跑 4 次，波形 `max|d| ≈ 0.11–0.16`、逐样本相关系数 ≈ 0（声码器激励相位每次不同），
所以「WAV sha256 相同」**不能**当作等价判据。改用对数谱（幅度谱）对照：
同码重跑相关 0.9927–0.9959，抽取前 vs 抽取后 0.9929–0.9961 —— 区间完全重叠，
即抽取带来的差异落在流水线自身的噪声地板上。详见 `engine/tests/test_singing_adapters.py`。
"""

import json
import math
import os
import sys

_HERE = os.path.dirname(os.path.abspath(__file__))
_ENGINE_DIR = os.path.dirname(os.path.dirname(_HERE))
if _ENGINE_DIR not in sys.path:
    sys.path.insert(0, _ENGINE_DIR)

import engine_diffsinger  # noqa: E402

from ..api import Phonemizer, Renderer, register_phonemizer, register_renderer  # noqa: E402
from ..types import Phoneme, PhonemizedNote, RenderContext, RenderPitchResult, RenderRequest, RenderResult  # noqa: E402


def normalize_notes(notes, bpm):
    """保留谱面 tick 检查连排；试听的最短 50 ms 不应改变相邻音符的边界。"""
    from singing.openutau.diffsinger.session import DEFAULT_RESOLUTION
    spb = 60.0 / max(20.0, min(400.0, float(bpm or 120)))
    out = []
    for n in notes or []:
        try:
            sb = float(n.get('startBeat', 0.0))
            db = float(n.get('durBeat', 1.0))
            pitch = int(n.get('pitch', 60))
            if not math.isfinite(sb) or not math.isfinite(db):
                continue
            pos = max(0, round(sb * DEFAULT_RESOLUTION))
            dur = max(1, round(db * DEFAULT_RESOLUTION))
        except (TypeError, ValueError, OverflowError):
            continue
        out.append({
            'position': pos,
            'duration': dur,
            'startSec': max(0.0, sb * spb),
            'durSec': max(0.05, db * spb),
            'pitch': max(0, min(127, pitch)),
            'lyric': str(n.get('lyric') or ''),
            'phonetic_hint': n.get('phoneticHint') or n.get('phonetic_hint'),
            'vibrato': bool(n.get('vibrato')),
            'vibDepth': float(n.get('vibDepth', 25)),
            'vibFreq': float(n.get('vibFreq', 5.5)),
            'vibFade': float(n.get('vibFade', 0)),
            'pitchOffset': float(n.get('pitchOffset') or 0),
        })
    out.sort(key=lambda x: x['startSec'])
    return out


def _dictionary(ctx, vb_dir, language):
    from diffsinger.g2p import load_ds_g2p
    from diffsinger.voicebank import load_ds_dur, load_phoneme_tokens

    # load_ds_g2p handles file revisions. A path-only cache here could keep a
    # replaced voice's dictionary and phoneme tokens alive after re-import.
    dur = load_ds_dur(vb_dir)
    warnings = []
    dictionary, _ = load_ds_g2p(dur.root, language, warnings)
    for warning in warnings:
        ctx.warn(warning)
    return dictionary, load_phoneme_tokens(dur)


@register_phonemizer
class DiffSingerPhonemizer(Phonemizer):
    """使用当前轨道语言预览每个音符对应的声库音素。"""

    name = 'diffsinger'
    kinds = ('diffsinger',)

    def phonemize(self, notes, ctx=None):
        ctx = ctx or RenderContext(voicebank_dir=self.voicebank_dir)
        vb_dir = self.voicebank_dir or ctx.voicebank_dir
        from diffsinger.g2p import resolve_symbols
        from diffsinger.phonemizer import group_extensions
        from singing.openutau.diffsinger.ml_phonemizer import MLNote
        bpm = float(self.opts.get('bpm') or ctx.cache.get('bpm') or 120.0)
        norm = normalize_notes(notes, bpm)
        if not norm:
            return []
        language = str(self.opts.get('language') or ctx.cache.get('language') or 'zh')
        dictionary, tokens = _dictionary(ctx, vb_dir, language)
        out = []
        notes_by_tick = [MLNote(n['position'], n['duration'], n['pitch'], n['lyric'],
                                n['phonetic_hint']) for n in norm]
        for word in group_extensions(notes_by_tick):
            note = word[0]
            phs, rejected = resolve_symbols(dictionary, tokens, note.lyric,
                                            note.phonetic_hint, language)
            if rejected and len(ctx.warnings) < 30:
                ctx.warn('第 %d 个音符无法识别以下音素：%s' % (len(out) + 1, ' '.join(rejected)))
            # 延音保留自己的格子，不触发新发音，也不把 + 作为歌词查词典。
            for i, n in enumerate(word):
                out.append(PhonemizedNote(
                    index=len(out), lyric=n.lyric,
                    phonemes=[Phoneme(phoneme=str(p)) for p in phs] if i == 0 else [],
                ))
        return out


@register_renderer
class DiffSingerRenderer(Renderer):
    """DiffSinger 渲染器：委托 `render_phrase()`（M2 从 cmd_render 抽出的整条流水线）。

    注意 `render_phrase` 的 `notes` 走的是 CLI 同款解析（JSON 字符串或 `@文件`），
    所以这里显式 `json.dumps` —— 直接传 list 会落到 `json.loads(list)` 而报错。
    """

    name = 'diffsinger'
    kinds = ('diffsinger',)

    def render(self, req, ctx=None):
        ctx = ctx or RenderContext(voicebank_dir=self.voicebank_dir, sample_rate=req.sample_rate)
        vb_dir = self.voicebank_dir or ctx.voicebank_dir
        p = req.params or {}
        cfg = {
            'voicebank': vb_dir,
            'notes': json.dumps(list(req.notes or []), ensure_ascii=False),
            'bpm': req.bpm,
            'vocoder': p.get('vocoder'),
            'language': p.get('language') or self.opts.get('language') or 'zh',
            'depth': p.get('depth'),
            'steps': p.get('steps'),
            'tempos': p.get('tempos') or p.get('tempo_map'),
            'start_beat': p.get('start_beat'),
            'end_beat': p.get('end_beat'),
            'context_sec': p.get('context_sec', 0.5),
            'full': p.get('full', False),
            'device': req.device or 'auto',
            # 适配器只要波形，不落盘（out 为空时 render_phrase 跳过写文件）
            'out': p.get('out') or '',
        }
        # RenderError 直接向上抛：接口约定「失败应抛异常，不要把错误塞进 samples」
        res = engine_diffsinger.render_phrase(cfg, on_progress=p.get('on_progress'))
        for w in (res.get('warnings') or []):
            ctx.warn(w)
        ctx.cache['bpm'] = req.bpm
        ctx.cache['language'] = cfg['language']
        return RenderResult(
            samples=res.get('wav'),
            sample_rate=int(res.get('sample_rate') or req.sample_rate or 44100),
            leading_ms=0.0,
            position_ms=0.0,
            estimated_length_ms=float(res.get('duration_ms') or 0.0),
        )
