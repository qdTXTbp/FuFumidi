# -*- coding: utf-8 -*-
"""
统一转录入口：按模式选择引擎
============================
- universal  通用识别（任意歌曲/人声/多乐器）   → Dettato
- piano      钢琴专用（最高精度）              → piano-transcription
- separate   人声/乐器分离（独立输出音频）     → MSST

GUI 与命令行只依赖本模块，切换模式即可。
"""

import os

# 模式定义：显示名 + 描述（GUI 用）
MODES = {
    "universal": ("通用识别", "任意歌曲 · 人声 · 多乐器（内置 Dettato 2.0.1）"),
    "piano":     ("钢琴专用", "纯钢琴高精度（piano-transcription / Aria-AMT / Transkun）"),
    "separate":  ("人声分离", "分声部转录：人声/贝斯/乐器/鼓（需 demucs）"),
}

DEFAULT_MODE = "universal"

# 通用转录子模型（universal 模式下的候选模型）
UNIVERSAL_MODELS = {
    "muscriptor": ("MuScriptor", "Kyutai 多乐器转录 · 资源中心下载 · Small/Medium/Large"),
    "dettato":  ("Dettato", "内置多乐器与独立鼓轨"),
    "yourmt3":  ("YourMT3+", "YPTF+Single · 资源中心下载（运行时+权重）"),
    "miros":    ("MIROS", "AMT Challenge 2025 冠军 · 资源中心下载（运行时+权重）"),
}
MUSCRIPTOR_SIZES = ["small", "medium", "large"]

# 钢琴引擎子模型（piano 模式下的候选模型）
PIANO_MODELS = {
    "piano_pt": ("piano-transcription（ByteDance）", "内置模型"),
    "piano_onnx": ("Piano CRNN ONNX", "CPU · 含踏板检测"),
    "aria":     ("Aria-AMT（EleutherAI）", "资源中心下载"),
    "transkun_v2_aug": ("TransKun V2 Aug", "时值已延长，单独安装"),
    "transkun": ("Transkun（Neural Semi-CRF）", "pip 安装含权重"),
    "hft":      ("hFT-Transformer（Sony）", "资源中心下载 · 22 MB · CPU 可跑"),
}

# 各模式默认参数（GUI 滑块与 CLI 共用基准）
DEFAULTS = {
    "universal": {
        "model": "dettato",
        "dettato_parts": "adaptive",
        "midi_tempo": 120.0,
        "model_size": "medium",
        # 后处理（midi_post）：
        "merge_overlap": True,
        "merge_gap_ms": 30.0,
        "normalize_vel": True,
        # 智能音频预处理（可选）：
        #   denoise_mode 是三档（off/light/strong，见 engine/audio_chain.py）；
        #   denoise/normalize 只保留给旧前端兼容 —— 电平统一现在是恒定执行的，不看这两个键。
        "denoise_mode": "off",
        "denoise": False,
        "normalize": False,
        "auto_bpm": False,
    },
    "piano": {
        "onset_threshold": 0.3,
        "frame_threshold": 0.1,
        "min_note_ms": 60,
        "merge_gap_ms": 40,
        "include_pedal": True,
        # 智能音频预处理（可选）：
        "denoise_mode": "off",
        "denoise": False,
        "normalize": False,
    },
    "separate": {
        "onset_threshold": 0.5,
        "frame_threshold": 0.3,
        "minimum_note_length": 128.0,
        "include_drums": False,
        "midi_tempo": 120.0,
        # 智能音频预处理（可选）：
        "denoise": False,
        "normalize": False,
        "auto_bpm": False,
    },
}


def engine_available(mode):
    """该模式的引擎是否可用。"""
    if mode == "universal":
        return _dettato_ok() or _muscriptor_ok() or _yourmt3_ok() or _miros_ok()
    if mode == "piano":
        from engine_pt import available as _pt_ok
        if _pt_ok():
            return True
        for _m in ("aria", "transkun", "hft", "piano_onnx"):
            try:
                if piano_model_available(_m):
                    return True
            except Exception:
                pass
        return False
    if mode == "separate":
        # 音频处理（MSST 分离）为独立引擎，不参与音频→MIDI 转录
        try:
            import engine_msst
            return bool(engine_msst.available())
        except Exception:
            return False
    return False


def _dettato_ok():
    import engine_dettato
    return engine_dettato.available()


def _muscriptor_ok():
    try:
        import engine_muscriptor
        return engine_muscriptor.available()
    except Exception:
        return False


def _yourmt3_ok():
    try:
        import engine_yourmt3
        return engine_yourmt3.available()
    except Exception:
        return False


def _miros_ok():
    try:
        import engine_miros
        return engine_miros.available()
    except Exception:
        return False


def piano_model_available(model):
    """钢琴子模型是否可用（piano_pt / aria / transkun）。"""
    if model == "piano_onnx":
        import engine_piano_onnx
        return engine_piano_onnx.available()
    if model == "aria":
        try:
            import engine_aria
            return engine_aria.available()
        except Exception:
            return False
    if model in ("transkun", "transkun_v2_aug"):
        try:
            import engine_transkun
            return engine_transkun.available(model)
        except Exception:
            return False
    if model == "hft":
        try:
            import engine_hft
            return engine_hft.available()
        except Exception:
            return False
    # 默认 piano_pt
    from engine_pt import available
    return available()


def _release_gpu_memory():
    """转录完成/中断后统一释放模型与显存。

    torch 的缓存分配器不会自动把已删除张量的显存归还给驱动，
    需显式 empty_cache()；否则模型卸载后显存仍被占用（用户直观感受「占显存」）。
    各引擎进程内加载的模型对象在 transcribe_* 返回后引用归零，
    这里的 gc.collect() + torch.cuda.empty_cache() 即可真正释放。
    """
    try:
        import gc
        gc.collect()
        try:
            import torch
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
        except Exception:
            pass
    except Exception:
        pass


def _apply_auto_bpm(midi_path, audio_path, log_cb=None):
    """统一 auto-BPM 后处理：从源音频测速，并把整份 MIDI 换到那个速度上。

    用于未内置测速且以固定 120 BPM 写入 MIDI 的引擎。

    ★ 2026-10-14 修掉的真缺陷（用户实测：「转写出来结尾拖长音」）：
      旧实现只把 `set_tempo` 的**数值**改成测出来的 BPM，音符的 tick 一个没动 ——
      于是「标签 152 BPM、位置还是 120 BPM」，文件播放快 152/120 = 1.27 倍，
      总长只剩音频的 79%。实测：180 秒素材转出来只到 141.98 秒（0.789 = 120/152）；
      整曲 7231 秒转出来 6029 秒（0.833 = 120/144）。界面上把这条压缩后的时间轴
      摊回音频长度时，每个音都会被拉长 27%，结尾尤其明显。
      正确做法：**每个音符的绝对秒数不许变** —— tick 按「旧速度 / 新速度」缩放
      （`tick ×= us_old / us_new`），标签与位置一起改。这样自动测速才真正实现
      「节拍网格对上原曲、播放时长与原曲一致」的原意。
    """
    import os
    if not midi_path or not os.path.isfile(midi_path):
        return
    from preprocess import detect_bpm
    try:
        bpm = detect_bpm(audio_path, 22050)
    except Exception as e:
        if log_cb:
            log_cb(f"[auto-bpm] 测速失败，保留默认速度: {e}")
        return
    if not bpm:
        if log_cb:
            log_cb("[auto-bpm] 测速失败，保留默认速度")
        return
    import mido
    mid = mido.MidiFile(midi_path)
    us_new = int(round(60_000_000 / float(bpm)))
    # 旧速度 = 文件里第一个 set_tempo（转录输出至多一个）；没有就按默认 120 BPM
    us_old = 500000
    for tr in mid.tracks:
        found = False
        for msg in tr:
            if msg.type == 'set_tempo':
                us_old = int(msg.tempo)
                found = True
                break
        if found:
            break
    scale = float(us_old) / float(us_new)
    if abs(scale - 1.0) > 1e-9:
        # ★ 按**绝对 tick** 缩放再还原成 delta：逐条 delta 乘的话，
        #   长素材（100 分钟 ≈ 700 万个 tick）会累积舍入漂移。
        for tr in mid.tracks:
            abs_old = 0
            abs_new = 0
            for msg in tr:
                abs_old += int(msg.time)
                tgt = int(round(abs_old * scale))
                msg.time = max(0, tgt - abs_new)
                abs_new = tgt
    done = False
    for tr in mid.tracks:            # 转录输出至多一个 tempo，统一改写
        for msg in tr:
            if msg.type == 'set_tempo':
                msg.tempo = us_new
                done = True
    if not done:
        first = mid.tracks[0]
        first.insert(0, mido.MetaMessage('set_tempo', tempo=us_new, time=0))
    # This is an optional post-process. Never truncate the playable
    # transcription if disk space, the encoder or the final rename fails.
    import tempfile
    tmp = None
    try:
        with tempfile.NamedTemporaryFile(dir=os.path.dirname(os.path.abspath(midi_path)),
                                         prefix=".fufu-tempo-", suffix=".mid", delete=False) as out:
            tmp = out.name
            mid.save(file=out)
            out.flush()
            os.fsync(out.fileno())
        tracks = len(mid.tracks)
        del mid
        parsed = mido.MidiFile(tmp)
        if len(parsed.tracks) != tracks or not all(
                tr and tr[-1].type == "end_of_track" for tr in parsed.tracks):
            raise ValueError("incomplete tempo rewrite")
        os.replace(tmp, midi_path)
        tmp = None
    finally:
        if tmp:
            try:
                os.unlink(tmp)
            except FileNotFoundError:
                pass
    if log_cb:
        log_cb(f"[auto-bpm] 已按源音频自动测速：{bpm} BPM"
               + (f"（时间轴按 {us_old}→{us_new} µs/拍 同步缩放，播放时长与原曲一致）"
                  if abs(scale - 1.0) > 1e-9 else ""))


def transcribe(audio_path, output_midi, mode=None, params=None, log_cb=None,
               perf_mode="quality"):
    """统一转录入口。

    参数:
        audio_path  输入音频（任意格式）
        output_midi 输出 .mid 路径
        mode        引擎模式（universal / piano / separate）
        params      参数字典（各模式默认值见 DEFAULTS）
        log_cb      日志回调 func(str)
        perf_mode   性能模式：quality(默认,全部核心) / balanced / fast（低配）
    返回:
        音符数量
    """
    import engine_perf
    import time as _time
    engine_perf.apply_global(perf_mode)
    num_threads = engine_perf.resolve_threads(perf_mode)

    mode = mode or DEFAULT_MODE
    # 3.2.6 健壮性加固：入口统一做存在性检查，覆盖现有与未来接入的全部引擎，
    # 避免文件真缺失时抛出 libsndfile「File does not exist or is not a regular
    # file (possibly a pipe?)」这类误导性错误
    if not os.path.isfile(audio_path):
        raise RuntimeError(f"音频文件不存在或不可读：{audio_path}")
    params = {**DEFAULTS.get(mode, {}), **(params or {})}
    if mode == "universal":
        from transcribe_migration import normalize_model
        params = normalize_model(params, log_cb)
    auto_bpm = bool(params.get("auto_bpm"))
    native_bpm = False
    n = 0
    _t_all = _time.perf_counter()
    _t_engine = None
    _engine_label = mode
    import engine_memory
    # A native child owns its own GPU context. Do not reserve a CUDA pool in
    # its parent or advertise a Torch allocator budget for a Vulkan process.
    native = (mode == "universal" and params.get("model") == "dettato" and
              params.get("dettato_native", "off") != "off")
    skip_torch = native or params.get("device") == "cpu"
    budget = engine_memory.begin(perf_mode, params.get("memory_mode", "auto"), log_cb, skip_torch)
    try:
        _t_engine = _time.perf_counter()
        if mode == "piano":
            # 钢琴子模型：piano_pt（默认 / ByteDance）/ aria / transkun
            pmodel = (params or {}).get("model") or "piano_pt"
            _engine_label = f"piano/{pmodel}"
            if pmodel == "piano_onnx":
                import engine_piano_onnx
                n = engine_piano_onnx.transcribe_piano_onnx(audio_path, output_midi, params, log_cb, num_threads)
            elif pmodel == "aria":
                import engine_aria
                n = engine_aria.transcribe_aria(audio_path, output_midi, params=params,
                                                log_cb=log_cb, num_threads=num_threads)
            elif pmodel in ("transkun", "transkun_v2_aug"):
                import engine_transkun
                n = engine_transkun.transcribe_transkun(audio_path, output_midi, params=params,
                                                        log_cb=log_cb, num_threads=num_threads)
            elif pmodel == "hft":
                import engine_hft
                n = engine_hft.transcribe_hft(audio_path, output_midi, params=params,
                                              log_cb=log_cb, num_threads=num_threads)
            elif pmodel == "piano_pt":
                import engine_pt
                params["perf_mode"] = perf_mode   # 性能档 → engine_pt 批量前向上限（自适应）
                n = engine_pt.transcribe_pt(audio_path, output_midi, log_cb=log_cb,
                                            num_threads=num_threads, **params)
            else:
                raise ValueError(f"未知钢琴模型 {pmodel}")

        elif mode == "separate":
            # 音频处理（MSST 分离）已改为独立 `separate` 子命令（engine_msst），
            # 不再走「分离后转 MIDI」的转录链路。若被误调用则给出明确引导。
            raise RuntimeError(
                "音频处理（MSST 分离）已不再生成 MIDI。\n"
                "请使用新的「音频处理」面板输出分离音轨；需要转 MIDI 请用通用识别或钢琴专用模式。"
            )

        elif mode == "universal":
            umodel = params["model"]
            _engine_label = f"universal/{umodel}"
            if umodel == "muscriptor":
                import engine_muscriptor
                # ★ 2026-11-07：MuScriptor 自己也测速 —— 官方 transcribe_to_midi 默认
                #   detect_tempo="best-effort"，会把节拍网格与速度一起写进 MIDI，并把音符
                #   起点贴到网格上。再叠一层 _apply_auto_bpm（整曲按检测到的 BPM 重缩放）
                #   等于把官方的网格结果二次拉伸，节奏反而更歪 → 拿到网格时视为内置测速。
                #   没拿到（Beat This! 权重没下载）才退回我们的测速兜底，别让 MIDI 停在占位 120。
                native_bpm = True
                n = engine_muscriptor.transcribe_muscriptor(audio_path, output_midi, params=params,
                                                            log_cb=log_cb, num_threads=num_threads)
                if not (getattr(engine_muscriptor, "LAST_BEAT_GRID", {}) or {}).get("used"):
                    native_bpm = False
            elif umodel == "dettato":
                import engine_dettato
                n = engine_dettato.transcribe_dettato(audio_path, output_midi, params, log_cb, num_threads)
            elif umodel == "yourmt3":
                import engine_yourmt3
                n = engine_yourmt3.transcribe_yourmt3(audio_path, output_midi, params=params,
                                                      log_cb=log_cb, num_threads=num_threads)
            elif umodel == "miros":
                import engine_miros
                n = engine_miros.transcribe_miros(audio_path, output_midi, params=params,
                                                  log_cb=log_cb, num_threads=num_threads)
            else:
                raise ValueError(f"未知通用模型 {umodel}")
        else:
            raise ValueError(f"未知转录模式 {mode}")
        if log_cb:
            try:
                import audio_io as _aio
                _dec = getattr(_aio, "LAST_DECODE_SEC", None)
                _dec_s = f"，其中音频解码 {_dec:.1f}s" if _dec else ""
                log_cb(f"[计时] 推理引擎（{_engine_label}）耗时 {_time.perf_counter() - _t_engine:.1f}s{_dec_s}")
            except Exception:
                pass

        if (mode == "universal" and params.get("model") in ("muscriptor", "miros")
                and params.get("drum_review") in ("dettato", "dettato_all")):
            try:
                import engine_dettato
                if params["drum_review"] == "dettato_all":
                    _release_gpu_memory()
                n = engine_dettato.review_output(audio_path, output_midi, params, log_cb) or n
            except (OSError, ImportError, RuntimeError, ValueError, EOFError, TypeError, KeyError, IndexError) as exc:
                if log_cb:
                    log_cb("[转录复核] 保留原结果 · " + str(exc)[:160])
        if auto_bpm and not native_bpm and not params.get("performance_bpm"):
            _t_bpm = _time.perf_counter()
            try:
                with engine_perf.execution_stage("tempo", "cpu"):
                    _apply_auto_bpm(output_midi, audio_path, log_cb)
            except Exception as e:
                if log_cb:
                    log_cb(f"[警告] 自动 BPM 应用失败，保留默认速度: {e}")
            if log_cb:
                try:
                    log_cb(f"[计时] 自动 BPM 后处理：{_time.perf_counter() - _t_bpm:.1f}s")
                except Exception:
                    pass
        if log_cb:
            try:
                log_cb(f"[计时] 总耗时 {_time.perf_counter() - _t_all:.1f}s（{_engine_label}）")
            except Exception:
                pass
        return n
    finally:
        # 无论成功/异常，转录结束后释放模型对象与显存
        try:
            _release_gpu_memory()
        finally:
            engine_memory.end(budget, log_cb)


def merge_params(mode, values):
    """把部分参数与默认值合并成完整参数字典（并清理 None/非法键）。"""
    merged = dict(DEFAULTS.get(mode, {}))
    if values:
        merged.update(values)
    return merged
