"""Offline Dettato adapter. Load only the pinned, verified upstream wheel."""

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
        result = detector.transcribe(mono, rate=rate)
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
