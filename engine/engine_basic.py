# -*- coding: utf-8 -*-
"""
通用转录引擎：任意歌曲 / 人声 / 多乐器
========================================
基于 Spotify **basic-pitch**（ONNX 版，无需 TensorFlow）。
- 能从混音中同时识别多个音高（主旋律/人声 + 和弦 + 各类乐器），
  不再局限于纯钢琴。
- `melodia_trick` 开启后会对主旋律/人声做额外强化，更贴近听感。
- 任意音频格式：内部统一经 audio_io 解码为 22050Hz 单声道 WAV。
"""

import os

import pause_gate


def _install_audio_input_gate(inference_module=None):
    """把暂停闸门挂到 basic-pitch 的**取窗生成器**上（只挂一次，不叠加）。

    basic-pitch 的 `predict()` 是「一次调用跑完整首」，但它的取窗生成器
    `basic_pitch.inference.get_audio_input()` 是模块级生成器：每 yield 一个窗（约 1.6 秒
    音频）之前过一下闸门，就等于把断点放在"窗与窗之间"——窗的推理是下游"要下一个窗"时
    才发生的，所以停下时已算的窗都还在 `_predict` 的 output 列表里，继续时**从原处接着算**。

    包装器**不许**捕获 log_cb：worker 常驻、只挂一次，log_cb 却每次都不同（见 pause_gate 模块）。
    """
    if inference_module is None:
        from basic_pitch import inference as inference_module
    if getattr(inference_module, '_fufumidi_pause_wrapped', False):
        return
    _orig = inference_module.get_audio_input

    def _gated(*a, **kw):
        for item in _orig(*a, **kw):
            pause_gate.wait()
            yield item

    inference_module.get_audio_input = _gated
    inference_module._fufumidi_pause_wrapped = True


def available():
    """basic-pitch 是否安装。"""
    try:
        import basic_pitch  # noqa: F401
        return True
    except Exception:
        return False


def _rests(samples, sr):
    """Yield sample ranges of rests with audible music on both sides."""
    import numpy as np

    # Detect 80 ms of near-silence by peak, not average energy, to avoid
    # splitting quiet sustains or low notes at zero crossings.
    block = max(1, round(sr * .01))
    count = len(samples) // block
    if count < 10:
        return
    peaks = np.abs(samples[:count * block].reshape(count, block)).max(axis=1)
    active = np.flatnonzero(peaks > .0001)
    for lo, hi in zip(active, active[1:]):
        if hi - lo > 8 and peaks[:lo+1].max() >= .01 and peaks[hi:].max() >= .01:
            yield int((lo + 1) * block), int(hi * block)


def _quiet_split(samples, sr):
    choices = ((start + end) // 2 for start, end in _rests(samples, sr))
    return min(choices, key=lambda pos: abs(pos - len(samples) / 2), default=None)


def _release_before_repeat(audio, prev, note):
    """Check only likely merges, using at most 450 ms of the decoded mono WAV."""
    if abs(prev.end - note.start) > .05 or note.start - prev.start < .1:
        return prev.end
    sr = audio.samplerate
    start = round(max(prev.start, note.start - .36) * sr)
    try:
        audio.seek(start)
        samples = audio.read(round((note.start + .09) * sr) - start, dtype="float32")
    except (OSError, RuntimeError, ValueError):
        return prev.end
    for lo, hi in _rests(samples, sr):
        if abs((start + hi) / sr - note.start) <= .05:
            return min(prev.end, (start + lo) / sr)
    return prev.end


def _apply_basic_post(midi, wav, params, log_cb):
    from contextlib import ExitStack
    from functools import partial
    import soundfile as sf
    from midi_post import apply_post

    with ExitStack() as stack:
        resolve = None
        if params.get("merge_overlap", True):
            try:
                audio = stack.enter_context(sf.SoundFile(wav))
            except (OSError, RuntimeError, ValueError):
                audio = None
            if audio is not None and audio.channels == 1:
                resolve = partial(_release_before_repeat, audio)
        # A custom gap keeps its exact merge semantics. The default setting
        # can separate confident re-articulations after checking real rests.
        def separate(prev, note):
            return (getattr(note, "_basic_attack", False) and prev.end <= note.start
                    and note.start - prev.start >= .15)

        guard = separate if float(params.get("merge_gap_ms", 30) or 0) == 30 else None
        apply_post(midi, params, log_cb=log_cb, resolve_release=resolve, keep_attack=guard)


def _segment_predict_midi(wav_path, segment_sec, do_predict, log_cb=None, midi_tempo=120.0,
                          multiple_pitch_bends=False):
    """Stream overlapping windows. A seam belongs to exactly one core interval."""
    import os
    import tempfile
    import soundfile as sf
    import pretty_midi

    with sf.SoundFile(wav_path) as audio:
        sr, n = audio.samplerate, len(audio)
        seg = int(round(float(segment_sec) * sr))
        if seg <= 0 or n <= seg * 1.5:
            return None
        overlap = max(1, min(sr // 2, seg // 10))
        step = max(1, seg - overlap)
        starts = range(0, n-overlap, step)
        merged = pretty_midi.PrettyMIDI(initial_tempo=float(midi_tempo))
        tracks, latest = {}, {}
        # Four Basic Pitch frames of onset jitter across different windows.
        onset_slop = 4 * 256 / 22050
        with tempfile.TemporaryDirectory(prefix="fufumidi-basic-") as folder:
            tmp = os.path.join(folder, "window.wav")
            cut = None
            right = 0.0
            for i, st in enumerate(starts):
                audio.seek(st)
                samples = audio.read(min(n-st, seg), dtype="float32")
                if samples.ndim > 1:
                    samples = samples.mean(axis=1)
                # Keep the original time grid. Across a clear rest, avoid
                # feeding both attacks to a predictor with partial context.
                left = right
                after_rest = cut is not None
                if after_rest:
                    samples[:cut] = 0
                last = i + 1 == len(starts)
                cut = None if last else _quiet_split(samples[-overlap:], sr)
                if cut is not None:
                    samples[step+cut:] = 0
                boundary = cut if cut is not None else overlap / 2
                right = n / sr if last else (st + step + boundary) / sr
                sf.write(tmp, samples, sr, subtype="FLOAT")
                del samples
                # Keep only PrettyMIDI. The model activations can be larger than the audio.
                midi = do_predict(tmp)[1]
                off = st / sr
                for j, mi in enumerate(midi.instruments):
                    # Basic Pitch groups bends by pitch, with instrument order
                    # determined by the first onset in each separate window.
                    if multiple_pitch_bends and not mi.notes:
                        continue
                    lane = int(mi.notes[0].pitch) if multiple_pitch_bends else j
                    key = (lane, mi.program, mi.is_drum)
                    if key not in tracks:
                        tracks[key] = pretty_midi.Instrument(
                            program=mi.program, is_drum=mi.is_drum, name=mi.name or "Basic Pitch")
                    dest = tracks[key]
                    # An earlier attack in the current window can resolve a
                    # repeated pitch the preceding window took for a sustain.
                    seen_pitches = set()
                    for note in sorted(mi.notes, key=lambda item: item.start):
                        start = max(left if after_rest else off, off + float(note.start))
                        end = min(right if cut is not None else n / sr, off + float(note.end))
                        pitch = int(note.pitch)
                        if start >= right or end <= start:
                            continue
                        previous = latest.get((key, pitch))
                        first_here = pitch not in seen_pitches
                        seen_pitches.add(pitch)
                        if end <= left:
                            continue
                        if start < left and previous and previous.end >= start:
                            # Extend a sustain even when the previous window cut it
                            # short. Two attacks here can resolve a single held note
                            # there. Never move an already accepted onset backwards.
                            if first_here or start - previous.start <= onset_slop:
                                previous.end = max(previous.end, end)
                                continue
                        # A crossing note can start outside both core intervals
                        # when the two detectors disagree. Keep the right window's
                        # onset if there is no earlier note to extend.
                        if previous and previous.end > start:
                            tolerance = onset_slop if first_here else .01
                            if start - previous.start < tolerance:
                                previous.end = max(previous.end, end)
                                continue
                            previous.end = start
                        new_note = pretty_midi.Note(velocity=int(note.velocity), pitch=pitch,
                                                   start=start, end=end)
                        if getattr(note, "_basic_attack", False) and start == off + float(note.start):
                            new_note._basic_attack = True
                        dest.notes.append(new_note)
                        latest[(key, pitch)] = new_note
                    for bend in mi.pitch_bends:
                        at = off + bend.time
                        if left <= at < right:
                            dest.pitch_bends.append(pretty_midi.PitchBend(pitch=bend.pitch, time=at))
                del midi
                _log(log_cb, "分段识别：%d/%d（%.1fs/段）" % (i+1, len(starts), float(segment_sec)))
        merged.instruments.extend(tr for tr in tracks.values() if tr.notes)
        return merged


def _session_device(model):
    session = getattr(model, "model", None)
    providers = session.get_providers() if hasattr(session, "get_providers") else []
    return providers[0].replace("ExecutionProvider", "").lower() if providers else None


def _gpu_failure(exc):
    # Never repeat decoding, invalid arguments, cancellation or file errors.
    if isinstance(exc, (OSError, ValueError, TypeError)):
        return None
    text = str(exc).lower()
    if any(tag in text for tag in ("cancel", "invalid argument", "invalid_argument")):
        return None
    if any(tag in text for tag in ("out of memory", "failed to allocate memory", "cudnn_status_alloc_failed",
                                    "cudaerrormemoryallocation", "cublas_status_alloc_failed")):
        return "GPU_MEMORY"
    if any(tag in text for tag in ("cuda", "cudnn", "cublas", "directml", "dmlexecutionprovider",
                                    "device removed", "device hung", "no kernel image", "illegal memory access")):
        return "GPU_RUNTIME"
    if type(exc).__name__ == "EPFail":
        return "GPU_RUNTIME"
    return None


def transcribe_basic(audio_path, output_midi,
                     onset_threshold=0.5,
                     frame_threshold=0.3,
                     minimum_note_length=128.0,
                     minimum_frequency=None,
                     maximum_frequency=None,
                     melodia_trick=True,
                     multiple_pitch_bends=False,
                     midi_tempo=120.0,
                     num_threads=None,
                     log_cb=None,
                     **kwargs):
    """用 basic-pitch 把任意歌曲转录为 MIDI。

    参数:
        onset_threshold       起音阈值，越小越灵敏（默认 0.5）
        frame_threshold       音符判定阈值，越大过滤杂音越多（默认 0.3）
        minimum_note_length   最短音符时长(ms)，短于此被过滤（默认 128）
        minimum_frequency     最低音高 Hz；0 或 None 表示不限（默认 None）
        maximum_frequency     最高音高 Hz；0 或 None 表示不限（默认 None）
        melodia_trick         旋律增强（人声/主旋律更突出，默认 True）
        multiple_pitch_bends  True = 同一音符可以挂**多条**弯音曲线（颤音 / 滑音）。
                              basic-pitch 的默认是 False，我们过去没转发它 —— 所以一直按默认走。
                              开了会**真的落进导出的 MIDI**（midi_post 不动 pitch_bends，
                              播放端 fluidsynth 认弯音）。对唱腔 / 弦乐等有滑音的材料有用；
                              对钢琴、鼓这类是纯噪声（会多出大量弯音事件）。
        midi_tempo            导出 MIDI 的节拍速度 BPM（默认 120）
        num_threads           onnxruntime 推理线程数（None=用全部核心）

    返回:
        识别出的音符数量
    """
    from basic_pitch.inference import predict
    from engine_perf import make_basic_model

    from audio_io import decode_to_wav, remove_temp

    # ★ 转录中途暂停 / 继续（用户 2026-10-14 要求，见 pause_gate 模块）：
    #   basic-pitch 是一次调用跑完整首，但它的取窗生成器可以包 —— 停点落在「窗与窗之间」。
    pause_gate.install(log_cb)
    _install_audio_input_gate()

    # 可选：自动 BPM（降噪/电平统一已经合并进下面的「转录前音频链」，不再各管一段）
    auto_bpm = bool(kwargs.get("auto_bpm", False))

    _log(log_cb, f"解码音频 → 22050Hz …")
    _stage(log_cb, 3, "解码音频")
    wav = decode_to_wav(audio_path, 22050)
    try:
        # ★ 转录前音频链（2026-10-15 方案 A/B）：高通 → 降噪 → 电平统一。
        #   （旧路径用的是 preprocess.process_wav_file：前 0.3 秒估噪的谱减法 + 可选响度归一，
        #     实测会把现场音乐从 69 个音符变成 0 个；电平也不再随素材漂。）
        try:
            import audio_chain as _ac
            _ac.process_wav_inplace(wav, 22050, kwargs, log_cb,
                                    strong_runner=_ac.make_strong_runner(log_cb), measure_after=False)
        except Exception as _e:
            _log(log_cb, "[预处理] 音频链失败，按原始音频继续：%s" % _e)
        if auto_bpm:
            from preprocess import bpm_of_file
            detected = bpm_of_file(wav, 22050)
            if detected:
                _log(log_cb, f"智能预处理 · 检测到 BPM = {detected}")
                midi_tempo = float(detected)
        _log(log_cb, f"推理识别中（basic-pitch 通用模型）…")
        _stage(log_cb, 20, "推理中")
        _model = (make_basic_model(num_threads, force_cpu=True)
                  if kwargs.get('device') == 'cpu' else make_basic_model(num_threads))
        device = _session_device(_model)
        requested = getattr(_model, "_fu_requested", "").replace("ExecutionProvider", "").lower()
        fallback = getattr(_model, "_fu_fallback", None)

        def _do_predict(path):
            # Only use the streaming adapter for an actual ONNX session.
            # Alternate Basic Pitch implementations still use their predictor.
            run, options = predict, {}
            if callable(getattr(getattr(_model, "model", None), "run", None)) and hasattr(_model, "_fu_path"):
                from basic_stream import decode
                run = decode
                options["suppress_octaves"] = bool(kwargs.get("suppress_octaves", False))
            return run(
                path,
                _model,
                onset_threshold=float(onset_threshold),
                frame_threshold=float(frame_threshold),
                minimum_note_length=float(minimum_note_length),
                minimum_frequency=_none_or(minimum_frequency),
                maximum_frequency=_none_or(maximum_frequency),
                melodia_trick=bool(melodia_trick),
                multiple_pitch_bends=bool(multiple_pitch_bends),
                midi_tempo=float(midi_tempo),
                **options,
            )

        # ★ 识别片段长度：**默认不开启**（用户 2026-10-23「改成不强制开启分段识别，
        #   允许用户手动切换」）。0/不传 = 一次 predict 跑完整首，与取消分块后的
        #   行为一致；只有用户显式把滑条调离 0 才按秒切片逐段 predict 再合并。
        #   basic-pitch 的 ONNX 模型输入窗固定（约 2 秒），改窗会直接 InvalidArgument，
        #   所以只能在**音频层**切。
        _seg_sec = 0.0
        try:
            import segment_options as _so
            _seg_sec = _so.normalize_segment_sec(kwargs.get("segment_sec"))
        except Exception:
            _seg_sec = 0.0
        def infer():
            merged = (_segment_predict_midi(wav, _seg_sec, _do_predict, log_cb, midi_tempo,
                                             multiple_pitch_bends=multiple_pitch_bends) if _seg_sec else None)
            if merged is not None:
                _log(log_cb, "识别片段长度：%.1fs（basic-pitch 分段后合并）" % _seg_sec)
                return merged, []
            _, midi, events = _do_predict(wav)
            return midi, events

        retry = None
        try:
            midi_data, note_events = infer()
        except Exception as exc:
            if device not in ("cuda", "dml", "rocm"):
                raise
            retry = _gpu_failure(exc)
            if not retry:
                raise
        if retry:
            # Retry the complete preprocessed recording once, never stitch
            # partial GPU output to a different pass or switch model weights.
            from engine_perf import discard_basic_model
            original_path = _model._fu_path
            discard_basic_model(_model)
            _model = None
            _log(log_cb, "[Basic Pitch] %s，改用 CPU 重新识别" % retry)
            _model = make_basic_model(num_threads, force_cpu=True, model_path=original_path)
            fallback = retry
            midi_data, note_events = infer()
        actual = _session_device(_model)
        if actual:
            from engine_perf import report_execution
            if device and device != actual and not fallback:
                fallback = "GPU_RUNTIME"
            report_execution("Basic Pitch", actual, fallback, requested=requested,
                             cached=getattr(_model, "_fu_cached", False))
        # 后处理：合并同音高碎片 / 力度归一化（可开关）
        try:
            _apply_basic_post(midi_data, wav, kwargs, log_cb)
        except Exception:
            pass

        out_dir = os.path.dirname(os.path.abspath(output_midi))
        os.makedirs(out_dir, exist_ok=True)
        _stage(log_cb, 92, "整理音符")
        _log(log_cb, f"保存 MIDI → {os.path.basename(output_midi)}")
        _stage(log_cb, 98, "写入 MIDI")
        midi_data.write(output_midi)
        # The streaming adapter returns the mean frame activation of each raw
        # event. Merged notes are matched by onset and pitch by the review desk.
        if note_events and hasattr(_model, "_fu_path"):
            from engine_perf import report_basic_frames
            report_basic_frames(note_events)
        return _count_notes(midi_data) or len(note_events)
    finally:
        _model = None  # release the local session before measuring cleanup
        remove_temp(wav)
        # 释放放在 finally：成功 / 失败都释放，也不干扰上面的 return 与临时文件清理
        try:
            import transcribe_runtime as _TR
            _TR.release_memory(log_cb, "Basic Pitch ")
        except Exception:
            pass


def _count_notes(midi):
    try:
        return sum(len(inst.notes) for inst in midi.instruments)
    except Exception:
        return 0


def _none_or(v):
    """把 0 或空值转成 None（basic-pitch 中 None 表示不限频率）。"""
    if v is None:
        return None
    try:
        v = float(v)
    except (TypeError, ValueError):
        return None
    return v if v > 0 else None


def _log(cb, msg):
    if cb:
        try:
            cb(msg)
        except Exception:
            pass


def _stage(log_cb, percent, label):
    """阶段进度（解码 / 推理 / 写盘）。

    basic-pitch 是一次 predict 跑完整首、没有分块回调，所以只能给阶段点；
    长曲的平滑爬升由前端的时间估算兜底（停滞 20s 后接管）。
    """
    try:
        import transcribe_runtime as _TR
        _TR.emit_progress(log_cb, percent=percent, label=label)
    except Exception:
        pass
