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


def drum_pass(audio_path, log=None):
    """Load the independent drum head only, after releasing the primary model."""
    import audio_io
    import pause_gate
    import soundfile as sf
    if not available():
        raise RuntimeError("请先下载 Dettato")
    source, temporary = audio_io.prepare_for_muscriptor(audio_path)
    try:
        if sf.info(source).samplerate < 40000:
            if log:
                log("[Dettato] 原音低于 40 kHz，保留原鼓轨")
            return []
        pause_gate.wait()
        # Small model, independent of the optional GPU pack and its available VRAM.
        model = _load(_root(), "cpu", drums_only=True)
        x, rate = sf.read(source, dtype="float32", always_2d=True)
        hits = model.transcribe(x.mean(axis=1), sr=rate)
        pause_gate.wait()
        return hits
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
        raw, rate = sf.read(source, dtype="float32", always_2d=True)
        if not len(raw):
            raise ValueError("音频为空")
        mono = raw.mean(axis=1)
        del raw
        device, _ = runtime.select_device()
        if log:
            log("[Dettato] 复核乐器与鼓点 · " + device.upper())
        detector = _load(_root(), device)
        result = _transcribe_parts(detector, mono, rate, "adaptive")
        del mono, detector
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
    detector = None
    try:
        # Keep the natural sampling rate. An upsampled 16 kHz intermediate
        # would turn on the drum model with the high bands already missing.
        x, rate = sf.read(source, dtype="float32", always_2d=True)
        if not len(x):
            raise ValueError("音频为空")
        mono = x.mean(axis=1)
        del x
        if rate < 40000 and log_cb:
            log_cb("[Dettato] 原音低于 40 kHz，跳过鼓轨")
        pause_gate.wait()
        runtime.emit_progress(log_cb, percent=10, label="加载 Dettato")
        detector = _load(_root(), device)
        pause_gate.wait()
        runtime.emit_progress(log_cb, percent=20, label="识别乐器与鼓轨")
        result = _transcribe_parts(detector, mono, rate, params.get("dettato_parts", "adaptive"))
        pause_gate.wait()
        runtime.emit_progress(log_cb, percent=92, label="复核原音")
        data = io.BytesIO()
        result.to_midi().write(data)
        Path(output_midi).write_bytes(audio_fidelity.checked(data.getvalue(), source, params, log_cb))
        return runtime.count_notes(output_midi)
    finally:
        del detector
        if temporary:
            audio_io.remove_temp(source)
