"""Offline Dettato adapter. Load only the pinned, verified upstream wheel."""

from copy import copy
import hashlib
import io
import os
from pathlib import Path
from functools import lru_cache
import json
import stat
import threading
import tempfile
import sys

import transcribe_runtime as runtime

_WHEEL = "dettato-2.0.1-py3-none-any.whl"
_LOCK = json.loads(Path(__file__).with_name("dettato-lock.json").read_text("utf-8"))
_LOAD_LOCK = threading.RLock()


def _root():
    # Portable and installed builds pass the resources directory via main/paths.
    # A manual CLI run from source can use the same files directly.
    root = os.environ.get("FUFUMIDI_MODELS_BUNDLED_DIR")
    if not root:
        parent = Path(__file__).resolve().parents[1]
        root = parent.parent / "models" if parent.name == "app.asar.unpacked" else parent / "resources/models"
    return Path(root) / "dettato"


@lru_cache(maxsize=48)
def _matches(file, identity, expected):
    with file.open("rb") as fh:
        digest = hashlib.file_digest(fh, "sha256").hexdigest()
    return digest == expected and _identity(file) == identity


def _identity(file):
    st = file.lstat()
    if not stat.S_ISREG(st.st_mode):
        raise OSError("Not a regular file")
    return st.st_size, st.st_dev, st.st_ino, st.st_mtime_ns, st.st_ctime_ns


def _resolve(root):
    user = runtime.models_dir()
    candidates = [root]
    if user:
        candidates.append(Path(user) / "dettato")
    files = {}
    for entry in _LOCK:
        for folder in candidates:
            if not folder:
                continue
            file = folder / entry["path"]
            try:
                ident = _identity(file)
                if ident[0] == entry["size"] and _matches(file, ident, entry["sha256"]):
                    files[entry["path"]] = file
                    break
            except OSError:
                continue
        else:
            raise RuntimeError("Dettato 组件缺失或校验失败，请在资源中心修复 · " + entry["path"])
    return files


def available():
    try:
        _resolve(_root())
        return True
    except RuntimeError:
        return False


def _load(root, device, drums_only=False):
    # The pinned wheel funnels all four stages through hub.fetch(). Supply a
    # closed file map so a repair never needs to duplicate the intact stages.
    files = _resolve(root)
    wheel = files[_WHEEL]
    with _LOAD_LOCK:
        sys.path.insert(0, str(wheel))
        try:
            import dettato
            if not str(dettato.__file__).startswith(str(wheel) + os.sep):
                raise RuntimeError("Dettato 运行库来源发生变化，请重启转录引擎")
            from dettato import hub
            previous = hub.fetch

            def fetch(stage, filename, revision=None):
                key = hub.REPOS[stage].split("/", 1)[1] + "/" + filename
                if key not in files:
                    raise FileNotFoundError("未登记的 Dettato 组件 " + key)
                return str(files[key])

            hub.fetch = fetch
            try:
                if drums_only:
                    from dettato.drums import DrumTranscriber
                    return DrumTranscriber.from_pretrained(device=device)
                return dettato.Dettato.from_pretrained(device=device)
            finally:
                hub.fetch = previous
        finally:
            sys.path.remove(str(wheel))


def _adaptive_parts(probabilities, defaults):
    """Relax grouping only for multiple independently supported timbres."""
    import numpy as np

    p = np.asarray(probabilities)
    if p.ndim != 2 or min(p.shape) < 2:
        return {}
    # Count strong votes, not the sum of many small probabilities. Isolated
    # outliers must not change a solo recording or destabilise a long score.
    confident = p.max(axis=1) >= .75
    votes = np.bincount(p.argmax(axis=1)[confident])
    support = max(2, min(12, (len(p) + 199) // 200))
    supported = votes[votes >= support]
    if len(supported) < 2:
        return {}
    rare = int(supported.min())
    # Leave enough headroom for one voice split across two tracklets. A part
    # with at least the supported minority's share escapes small-track folding.
    return {
        "min_notes": min(defaults["min_notes"], max(2, rare // 2)),
        "absorb_frac": min(defaults["absorb_frac"], rare / len(p)),
    }


def _timed_parts(job):
    """Only the per-request copies are wrapped. No package globals or model
    weights are modified. Child intervals are included in the full infer time."""
    from engine_perf import execution_stage

    def instrument(component, method, stage):
        part = getattr(job, component, None)
        if not callable(getattr(part, method, None)):
            return
        if component != "grouper":
            part = copy(part)
            setattr(job, component, part)
        call = getattr(part, method)
        device = getattr(part, "device", None)

        def timed(*args, **kwargs):
            with execution_stage(stage, device):
                return call(*args, **kwargs)

        setattr(part, method, timed)

    instrument("transcriber", "run", "notes")
    instrument("repairer", "from_run", "evidence")
    instrument("grouper", "group", "instruments")
    instrument("drums", "transcribe", "drums")


def _transcribe_parts(detector, mono, rate, mode):
    """Use one inference pass and keep all per-job settings instance-local."""
    # Shallow copies share the read-only network weights. In pinned 2.0.1
    # Grouper.group calls predict(song) before expanding **params in decode.
    # Use the song's own predictions, without patching package globals or
    # retaining the feature tensors after decoding.
    job = copy(detector)
    original = detector.grouper
    job.grouper = copy(original)
    _timed_parts(job)
    if mode == "official":
        return job.transcribe(mono, rate=rate)
    options = job.grouper.params = dict(original.params)
    if mode == "short":
        # One isolated event is not a reliable instrument. Keep the normal
        # similarity clustering and same-instrument merge for genuine solos.
        options.update(min_notes=2, absorb_frac=0.)
    else:
        def predict(song):
            result = original.predict(song)
            options.update(_adaptive_parts(result["probs"], original.params))
            return result

        job.grouper.predict = predict
    return job.transcribe(mono, rate=rate)



def _segment_seconds(device):
    """Bound all duration-dependent Dettato stages, not only the CNN batch."""
    import engine_memory
    budget = engine_memory.current()
    if str(device).split(":")[0] == "cpu":
        return 40
    if budget.cap and budget.cap < 4096:
        return 20
    if budget.cap and budget.cap < 6144:
        return 40
    return 60


def _restored_result(source, duration, tracks, info):
    # All inference may have finished before an interruption in review/write.
    # Only the checked data classes are needed, not a model or GPU allocation.
    wheel = _resolve(_root())[_WHEEL]
    with _LOAD_LOCK:
        sys.path.insert(0, str(wheel))
        try:
            import dettato
            if not str(dettato.__file__).startswith(str(wheel) + os.sep):
                raise RuntimeError("Dettato 运行库来源发生变化，请重启转录引擎")
            from dettato.pipeline import Transcription
            return Transcription(source, duration, tracks, info)
        finally:
            sys.path.remove(str(wheel))


def _bounded_transcription(source, device, mode, log=None, progress=None, journal=None):
    """Read overlapping windows; own notes by absolute onset, never redo completed cores.

    The pinned upstream package is untouched. OOM retries halve the current
    core, then fall back to CPU only if even the minimum GPU core fails.
    """
    from time import perf_counter
    from dettato_segments import Stitcher
    import soundfile as sf
    import engine_memory
    import pause_gate

    from engine_perf import report_execution, execution_stage
    detector = None
    result_type = None
    window = 10 if engine_memory.compact_retry() else _segment_seconds(device)
    fallback = None
    measured = 0
    resumed = 0
    elapsed = 0.
    with sf.SoundFile(source) as audio:
        rate, total = audio.samplerate, len(audio)
        if not total:
            raise ValueError("音频为空")
        duration = total / rate
        start = 0
        stitch = Stitcher(duration)
        while start < total:
            pause_gate.wait()
            cached = journal.read(start) if journal else None
            if cached:
                end, saved, saved_device = cached
                stitch.add(saved, max(0, start-4*rate)/rate, start/rate, end/rate)
                resumed += 1
                if resumed == 1 and log:
                    log(f"[Dettato] 已找到有效断点，复用完成的分段 · {saved_device}")
                if progress:
                    progress(end / total)
                start = end
                del cached, saved
                continue
            begin = perf_counter()
            headroom = engine_memory.available_mib(device)
            size = window
            if headroom is not None:
                size = min(size, 10 if headroom<1024 else 20 if headroom<2048 else 40 if headroom<4096 else 60)
                if size != window and log:
                    log(f"[GPU] 当前余量 {headroom} MiB · 本段缩至 {size}s")
            end = min(total, start + size * rate)
            if journal:
                end = journal.limit_end(start, end)
            # Read context around an owned interval; same note is emitted only
            # by the interval containing its onset. Short recordings keep the
            # upstream one-pass path exactly.
            pad = 4 * rate
            left, right = max(0, start-pad), min(total, end+pad)
            with execution_stage("decode", "cpu"):
                audio.seek(left)
                mono = audio.read(right-left, dtype="float32", always_2d=True).mean(axis=1)
                if len(mono) != right-left:
                    raise ValueError("音频数据截断")
            if log:
                log(f"[Dettato] {start/rate:.1f}–{end/rate:.1f}/{duration:.1f}s · {device.upper()}")
            failed = False
            try:
                if detector is None:
                    with execution_stage("load", device):
                        detector = _load(_root(), device)
                    if progress:
                        report_execution("Dettato", getattr(detector, "device", device), fallback)
                with execution_stage("infer", getattr(detector, "device", device)):
                    result = _transcribe_parts(detector, mono, rate, mode)
            except (RuntimeError, MemoryError) as exc:
                if not engine_memory.oom(exc) and not isinstance(exc, MemoryError):
                    raise
                failed = True
                if log:
                    log(f"[Dettato] {device.upper()} 内存不足，安全重试当前分段")
            finally:
                del mono
            # Outside except: traceback no longer retains the failed GPU tensors.
            if failed:
                detector = None
                engine_memory.trim()
                if size > 10:
                    window = max(10, size // 2)
                elif str(device).split(":")[0] != "cpu":
                    if engine_memory.managed():
                        raise RuntimeError("CUDA out of memory: Dettato 最小分段仍无法运行")
                    device, window, fallback = "cpu", 20, "GPU_MEMORY"
                    if progress:
                        from engine_perf import report_execution
                        report_execution("Dettato", "cpu", "GPU_MEMORY")
                    if log:
                        log("[Dettato] 最小 GPU 分段仍不足，剩余分段改用 CPU")
                else:
                    raise RuntimeError("Dettato 最小 CPU 分段内存不足")
                continue
            if journal:
                journal.write(start, end, result, getattr(detector, "device", device))
            if start == 0 and end == total:
                return result
            result_type = type(result)
            stitch.add(result, left/rate, start/rate, end/rate)
            del result
            measured += end-start
            elapsed += perf_counter()-begin
            if log and end != total:
                log(f"[Dettato] 分段已完成 {end/rate:.1f}s · 剩余推理约 {elapsed*(total-end)/measured:.0f}s")
            start = end
            if progress:
                progress(start / total)
            engine_memory.trim()
        if resumed and log:
            log(f"[Dettato] 已复用 {resumed} 个分段")
        if result_type is None:
            report_execution("Dettato", saved_device, cached=True)
        return stitch.finish(result_type or _restored_result, source)


def _bounded_drum_hits(source, log=None):
    """Independent CPU drum pass also uses bounded audio windows."""
    import soundfile as sf
    import pause_gate
    hits = []
    with sf.SoundFile(source) as audio:
        rate, total = audio.samplerate, len(audio)
        if rate < 40000:
            if log:
                log("[Dettato] 原音低于 40 kHz，保留原鼓轨")
            return hits
        from engine_perf import execution_stage
        with execution_stage("load", "cpu"):
            model = _load(_root(), "cpu", drums_only=True)
        for start in range(0, total, 40 * rate):
            pause_gate.wait()
            end = min(total, start + 40*rate)
            left, right = max(0, start-4*rate), min(total, end+4*rate)
            audio.seek(left)
            segment = audio.read(right-left, dtype="float32", always_2d=True)
            if len(segment) != right-left:
                raise ValueError("鼓轨复核读取不完整，请检查源音频")
            x = segment.mean(axis=1)
            with execution_stage("drums", getattr(model, "device", "cpu")):
                result = model.transcribe(x, sr=rate)
            for hit in result:
                on, off = hit["onset"] + left/rate, hit["offset"] + left/rate
                if start/rate <= on < end/rate and off > on:
                    hits.append(dict(hit, onset=on, offset=min(off, total/rate)))
            del x
    return hits


def drum_pass(audio_path, log=None):
    """Load the independent drum head only, after releasing the primary model."""
    import audio_io
    import pause_gate
    if not available():
        raise RuntimeError("请先下载 Dettato")
    source, temporary = audio_io.prepare_for_muscriptor(audio_path)
    try:
        return _bounded_drum_hits(source, log)
    finally:
        if temporary:
            audio_io.remove_temp(source)


def _review_mix(audio_path, data, params, log):
    """Get independent part and drum evidence in one pass over the source."""
    import audio_fidelity
    import audio_io
    import pause_gate
    import soundfile as sf
    if not available():
        raise RuntimeError("请先下载 Dettato")
    source, temporary = audio_io.prepare_for_muscriptor(audio_path)
    try:
        pause_gate.wait()
        rate = sf.info(source).samplerate
        device, _ = runtime.select_device()
        if log:
            log("[Dettato] 复核乐器与鼓点 · " + device.upper())
        result = _bounded_transcription(source, device, "adaptive", log)
        pause_gate.wait()
        hits = []
        if rate >= 40000:
            for track in result.tracks:
                if track.is_drum:
                    hits.extend(dict(onset=a, offset=b, pitch=p, velocity=v / 127)
                                for a, b, p, v in track.notes)
        elif log:
            log("[Dettato] 原音低于 40 kHz，保留原鼓轨")
        stream = io.BytesIO()
        result.to_midi().write(stream)
        evidence = audio_fidelity.checked(stream.getvalue(), source, {
            key: params[key] for key in ("onset_detail_ms", "velocity_detail", "silence_guard") if key in params
        }, log)
        enriched = audio_fidelity.review_instruments(data, evidence, source, log)
        pause_gate.wait()
        return enriched, hits
    finally:
        if temporary:
            audio_io.remove_temp(source)


def _publish_score(target, data):
    """Don't replace a previous export or finalize recovery with unreadable MIDI."""
    with tempfile.TemporaryDirectory(dir=target.parent, prefix=".dettato-") as temp:
        reviewed = Path(temp) / "reviewed.mid"
        with reviewed.open("xb") as fp:
            fp.write(data)
            fp.flush()
            os.fsync(fp.fileno())
        count = runtime.count_notes(reviewed)
        if not count:
            raise ValueError("Dettato 复核结果不可读或无有效音符")
        os.replace(reviewed, target)
    return count


def review_output(audio_path, output_midi, params, log=None):
    """Commit only a readable, nonempty candidate; never overwrite on failure."""
    from audio_fidelity import replace_drum_track
    model, review = params.get("model"), params.get("drum_review")
    if model not in ("muscriptor", "miros") or review not in ("dettato", "dettato_all"):
        return None
    if model == "muscriptor":
        # A manual instrument constraint also applies to imported presets and
        # direct worker calls. Never expand a constrained arrangement.
        choice = str(params.get("muscriptor_instruments") or "").strip()
        if choice not in ("", "probe", "adaptive", "none"):
            parts = {s.strip() for s in choice.split(",") if s.strip()}
            if "drums" not in parts or len(parts) < 2:
                return None
            review = "dettato"
    target = Path(output_midi)
    original = target.read_bytes()
    if review == "dettato_all":
        candidate, hits = _review_mix(audio_path, original, params, log)
    else:
        candidate, hits = original, drum_pass(audio_path, log)
    if hits:
        candidate = replace_drum_track(candidate, hits)
    elif log:
        log("[Dettato] 未取得可用鼓轨，保留原鼓轨")
    if candidate == original:
        return None
    count = _publish_score(target, candidate)
    if log and hits:
        log(f"[Dettato] 独立鼓轨 {len(hits)} 个击打")
    return count


def transcribe_dettato(audio_path, output_midi, params=None, log_cb=None, num_threads=None):
    if (params or {}).get("dettato_native", "off") != "off":
        import dettato_native
        return dettato_native.transcribe(audio_path, output_midi, params, log_cb, num_threads)
    import audio_io
    import audio_fidelity
    import pause_gate
    import soundfile as sf
    from engine_perf import execution_stage

    _resolve(_root())
    params = params or {}
    runtime.install_pause(log_cb)
    runtime.limit_threads(num_threads)
    device = "cpu" if params.get("device") == "cpu" else runtime.select_device()[0]
    runtime.emit_progress(log_cb, percent=3, label="解码音频")
    with execution_stage("decode", "cpu"):
        source, temporary = audio_io.prepare_for_muscriptor(audio_path)
    try:
        # Keep the natural sampling rate. An upsampled 16 kHz intermediate
        # would turn on the drum model with the high bands already missing.
        from dettato_journal import Journal
        audio = sf.info(source)
        rate = audio.samplerate
        mode = params.get("dettato_parts", "adaptive")
        journal = Journal.open(params.get("checkpoint_id"), audio_path, rate, audio.frames,
                               mode, _LOCK, log_cb) if audio.frames > 10*rate else None
        if rate < 40000 and log_cb:
            log_cb("[Dettato] 原音低于 40 kHz，跳过鼓轨")
        pause_gate.wait()
        runtime.emit_progress(log_cb, percent=10, label="加载 Dettato")
        runtime.emit_progress(log_cb, percent=20, label="识别乐器与鼓轨")
        result = _bounded_transcription(
            source, device, mode, log_cb,
            lambda f: runtime.emit_progress(log_cb, percent=20+71*f, label="分段识别乐器与鼓轨"),
            journal=journal)
        pause_gate.wait()
        runtime.emit_progress(log_cb, percent=92, label="复核原音")
        data = io.BytesIO()
        result.to_midi().write(data)
        with execution_stage("review"):
            checked = audio_fidelity.checked(data.getvalue(), source, params, log_cb)
        with execution_stage("write", "cpu"):
            count = _publish_score(Path(output_midi), checked)
        if journal:
            journal.finish()
        return count
    finally:
        if temporary:
            audio_io.remove_temp(source)
