"""Offline Dettato adapter. Load only the pinned, verified upstream wheel."""

from copy import copy
import hashlib
import io
import os
from pathlib import Path
import sys

import transcribe_runtime as runtime

_WHEEL = "dettato-2.0.1-py3-none-any.whl"
_SHA = "389b458f14de715bd8c3850764c80f84338062c20934529bb4e7ae89453cf6ef"
_STAGES = ("dettato", "dettato-drums", "dettato-evidence", "dettato-grouper")


def _root():
    base = runtime.models_dir()
    return Path(base) / "dettato" if base else None


def available():
    root = _root()
    if root is None or not (root / _WHEEL).is_file():
        return False
    return all((root / stage / filename).is_file() for stage in _STAGES
               for filename in ("config.json", "model.safetensors"))


def _load(root, device, drums_only=False):
    # The main process verifies the entire pack on installation. Check the
    # executable wheel again here before placing it on the import path.
    wheel = root / _WHEEL
    if (wheel.stat().st_size != 71547
            or hashlib.sha256(wheel.read_bytes()).hexdigest() != _SHA):
        raise RuntimeError("Dettato 运行库校验失败，请在模型管理中修复")
    prior = os.environ.get("DETTATO_WEIGHTS")
    os.environ["DETTATO_WEIGHTS"] = str(root)
    sys.path.insert(0, str(wheel))
    try:
        import dettato
        if not str(dettato.__file__).startswith(str(wheel) + os.sep):
            raise RuntimeError("Dettato 运行库来源冲突，请重启转录引擎")
        if drums_only:
            from dettato.drums import DrumTranscriber
            return DrumTranscriber.from_pretrained(device=device)
        return dettato.Dettato.from_pretrained(device=device)
    finally:
        sys.path.remove(str(wheel))
        if prior is None:
            os.environ.pop("DETTATO_WEIGHTS", None)
        else:
            os.environ["DETTATO_WEIGHTS"] = prior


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


def _transcribe_parts(detector, mono, rate, mode):
    """Use one inference pass and keep all per-job settings instance-local."""
    if mode == "official":
        return detector.transcribe(mono, rate=rate)

    # Shallow copies share the read-only network weights. In pinned 2.0.1
    # Grouper.group calls predict(song) before expanding **params in decode.
    # Use the song's own predictions, without patching package globals or
    # retaining the feature tensors after decoding.
    job = copy(detector)
    original = detector.grouper
    job.grouper = copy(original)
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


def _bounded_transcription(source, device, mode, log=None, progress=None):
    """Read overlapping windows; own notes by absolute onset, never redo completed cores.

    The pinned upstream package is untouched. OOM retries halve the current
    core, then fall back to CPU only if even the minimum GPU core fails.
    """
    import numpy as np
    import soundfile as sf
    import engine_memory
    import pause_gate

    detector = None
    result_type = None
    tracks = {}
    info = {}
    window = _segment_seconds(device)
    with sf.SoundFile(source) as audio:
        rate, total = audio.samplerate, len(audio)
        if not total:
            raise ValueError("音频为空")
        duration = total / rate
        start = 0
        while start < total:
            pause_gate.wait()
            end = min(total, start + window * rate)
            # Read context around an owned interval; same note is emitted only
            # by the interval containing its onset. Short recordings keep the
            # upstream one-pass path exactly.
            pad = 4 * rate
            left, right = max(0, start-pad), min(total, end+pad)
            audio.seek(left)
            mono = audio.read(right-left, dtype="float32", always_2d=True).mean(axis=1)
            if log:
                log(f"[Dettato] {start/rate:.1f}–{end/rate:.1f}/{duration:.1f}s · {device.upper()}")
            failed = False
            try:
                if detector is None:
                    detector = _load(_root(), device)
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
                if window > 10:
                    window = max(10, window // 2)
                elif str(device).split(":")[0] != "cpu":
                    device, window = "cpu", 20
                    if progress:
                        from engine_perf import report_execution
                        report_execution("Dettato", "cpu", "GPU_MEMORY")
                    if log:
                        log("[Dettato] 最小 GPU 分段仍不足，剩余分段改用 CPU")
                else:
                    raise RuntimeError("Dettato 最小 CPU 分段内存不足")
                continue
            if start == 0 and end == total:
                return result
            result_type = type(result)
            # Retain the original per-program/part ordering. Distinct tracks
            # of the same instrument are not collapsed into a single channel.
            ordinals = {}
            for track in result.tracks:
                base = (bool(track.is_drum), int(track.program), track.name)
                ordinal = ordinals.get(base, 0)
                ordinals[base] = ordinal + 1
                key = (*base, ordinal)
                rows = np.asarray(track.notes, dtype=np.float64).reshape(-1, 4).copy()
                if not len(rows):
                    continue
                rows[:, :2] += left / rate
                rows[:, 1] = np.minimum(rows[:, 1], duration)
                valid = np.isfinite(rows).all(axis=1) & (rows[:, 1] > rows[:, 0])
                rows = rows[valid]
                if key not in tracks:
                    template = copy(track)
                    template.notes = np.empty((0, 4), dtype=np.float64)
                    tracks[key] = (template, [], {})
                template, chunks, last_by_pitch = tracks[key]
                # Adjacent windows can disagree by a few frames. Only compare
                # with a previous core near the seam, never deduplicate rapid
                # re-attacks within the same core or across instrument tracks.
                owned = []
                prior = dict(last_by_pitch)
                for row in sorted(rows, key=lambda n: n[0]):
                    on, off, pitch, vel = row
                    old = prior.get(int(pitch))
                    if (old is not None and abs(on-old[0]) <= .045
                            and abs(on-start/rate) <= .15
                            and min(off, old[1]) > max(on, old[0])):
                        old[1] = max(old[1], off)
                        prior.pop(int(pitch), None)
                        continue
                    if start/rate <= on < end/rate:
                        owned.append(row)
                        last_by_pitch[int(pitch)] = row
                chunks.extend(owned)
            del result
            start = end
            if progress:
                progress(start / total)
            # Keep weights; return temporary inference buffers to the driver.
            engine_memory.trim()
        merged = []
        for template, rows, _ in tracks.values():
            if rows:
                template.notes = np.asarray(sorted(rows, key=lambda n: (n[0], n[2])), dtype=np.float64)
                merged.append(template)
        return result_type(str(source), duration, merged, info)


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
        model = _load(_root(), "cpu", drums_only=True)
        for start in range(0, total, 40 * rate):
            pause_gate.wait()
            end = min(total, start + 40*rate)
            left, right = max(0, start-4*rate), min(total, end+4*rate)
            audio.seek(left)
            x = audio.read(right-left, dtype="float32", always_2d=True).mean(axis=1)
            for hit in model.transcribe(x, sr=rate):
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


def review_output(audio_path, output_midi, params, log=None):
    """Commit only a readable, nonempty candidate; never overwrite on failure."""
    import tempfile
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
    with tempfile.TemporaryDirectory(dir=target.parent) as temp:
        reviewed = Path(temp) / "reviewed.mid"
        reviewed.write_bytes(candidate)
        count = runtime.count_notes(reviewed)
        if not count:
            raise ValueError("复核结果无有效音符")
        os.replace(reviewed, target)
    if log and hits:
        log(f"[Dettato] 独立鼓轨 {len(hits)} 个击打")
    return count


def transcribe_dettato(audio_path, output_midi, params=None, log_cb=None, num_threads=None):
    import audio_io
    import audio_fidelity
    import pause_gate
    import soundfile as sf
    from engine_perf import report_execution

    if not available():
        raise RuntimeError("Dettato 组件不完整，请在模型管理中下载或修复")
    params = params or {}
    runtime.install_pause(log_cb)
    runtime.limit_threads(num_threads)
    device, _ = runtime.select_device()
    report_execution("Dettato", device)
    runtime.emit_progress(log_cb, percent=3, label="解码音频")
    source, temporary = audio_io.prepare_for_muscriptor(audio_path)
    try:
        # Keep the natural sampling rate. An upsampled 16 kHz intermediate
        # would turn on the drum model with the high bands already missing.
        rate = sf.info(source).samplerate
        if rate < 40000 and log_cb:
            log_cb("[Dettato] 原音低于 40 kHz，跳过鼓轨")
        pause_gate.wait()
        runtime.emit_progress(log_cb, percent=10, label="加载 Dettato")
        runtime.emit_progress(log_cb, percent=20, label="识别乐器与鼓轨")
        result = _bounded_transcription(
            source, device, params.get("dettato_parts", "adaptive"), log_cb,
            lambda f: runtime.emit_progress(log_cb, percent=20+71*f, label="分段识别乐器与鼓轨"))
        pause_gate.wait()
        runtime.emit_progress(log_cb, percent=92, label="复核原音")
        data = io.BytesIO()
        result.to_midi().write(data)
        Path(output_midi).write_bytes(audio_fidelity.checked(data.getvalue(), source, params, log_cb))
        return runtime.count_notes(output_midi)
    finally:
        if temporary:
            audio_io.remove_temp(source)
