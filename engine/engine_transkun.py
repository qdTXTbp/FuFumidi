# -*- coding: utf-8 -*-
"""
Transkun 钢琴转录引擎（Yujia-Yan, Neural Semi-CRF）
====================================================
- Transformer + Neural Semi-CRF，表现力转录（velocity / pedal / 微时值），MIT
- pip install transkun 已包含权重（CLI：transkun <audio> <midi>）
- GPU：--device cuda；Blackwell（RTX 50 系）需 cu128 torch
"""
import os
import shutil
import subprocess
import sys


AUG_ID = "transkun_v2_aug"
_AUG_FILES = {
    "checkpoint.pt": "8bd6b4b5ddf9ce8c5f296a57859eec9f166cd337c35245ec2a2576d90be68c4c",
    "model.conf": "d3d989214eb148230ee5df476d994dcde6af595904d3f968f1221d2e3bea5ac6"
}


def _aug_files():
    """The config imports Python modules. Pin it before letting moduleconf parse it."""
    from pathlib import Path
    import hashlib
    root = os.environ.get("FUFUMIDI_MODELS_DIR")
    if not root:
        raise RuntimeError("未找到模型目录，请在资源中心安装 TransKun V2 Aug")
    base = Path(root) / AUG_ID / "checkpointMSimplerAug"
    for name, digest in _AUG_FILES.items():
        file = base / name
        if file.is_symlink() or not file.is_file():
            raise RuntimeError("TransKun V2 Aug 文件缺失，请修复 " + name)
        with file.open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != digest:
                raise RuntimeError("TransKun V2 Aug 文件校验失败，请修复 " + name)
    return str(base / "checkpoint.pt"), str(base / "model.conf")


def available(model="transkun"):
    """transkun 是否可用（pip 包或源码）。"""
    if model == AUG_ID:
        try:
            _aug_files()
        except (OSError, RuntimeError):
            return False
    from importlib.util import find_spec
    if find_spec("transkun") is None:
        return shutil.which("transkun") is not None
    return all(find_spec(name) is not None for name in ("moduleconf", "soxr", "pretty_midi", "torch", "pkg_resources"))


def transcribe_transkun(audio_path, output_midi, params=None, log_cb=None,
                        num_threads=None, **kwargs):
    params = params or {}
    # 设备解析：优先显式传入；auto → engine_gpu 探测（无 CUDA 增强包时回退 CPU，
    # 避免 CPU 版 torch 收到 --device cuda 直接崩溃）
    device = str(params.get("device") or "")
    if not device or device == "auto":
        try:
            from engine_gpu import torch_device as _td
            _d = _td()
            # transkun CLI 认 cuda / xpu / cpu（DirectML 的 privateuseone 设备名它不认）。
            # xpu 是 Intel 专供包（torch+xpu）；transkun 内部走 torch，所以能吃。
            device = _d if _d in ("cuda", "xpu") else "cpu"
        except Exception as exc:
            if "GPU_MEMORY" in str(exc) or "GPU_RUNTIME" in str(exc):
                raise
            device = "cpu"
    from engine_perf import execution_stage
    augmented = params.get("model") == AUG_ID
    weight = str(params.get("weight") or "").strip()
    if augmented:
        with execution_stage("load", "cpu"):
            weight, conf = _aug_files()
        _log(log_cb, "TransKun V2 Aug · 预测时值已含踏板延音，不再延长")

    out_dir = os.path.dirname(os.path.abspath(output_midi))
    os.makedirs(out_dir, exist_ok=True)

    _log(log_cb, "Transkun 推理中（钢琴转录）…")
    # 3.2.6 健壮性加固：transkun 内部音频加载器（torchaudio 系）对非标准 MP3
    # （重命名容器/损坏头）会抛晦涩错误。与 muscriptor 引擎同款修复：统一先经
    # 内置 ffmpeg 预解码为标准 PCM WAV（16000 = 模型原生采样率）再喂 CLI。
    from audio_io import decode_to_wav, remove_temp
    _stage(log_cb, 3, "解码音频")
    # TransKun 2.0.1 uses 44.1 kHz. Avoid reducing the source to 16 kHz before its own resampler.
    with execution_stage("decode", "cpu"):
        wav = decode_to_wav(audio_path, 44100)
    try:
        # Prefer the bundled runtime to an unrelated executable on PATH.
        from importlib.util import find_spec
        if not find_spec("transkun") and shutil.which("transkun"):
            cmd = ["transkun"]
        else:
            cmd = [sys.executable, "-m", "transkun.transcribe"]
        _stage(log_cb, 20, "推理中")
        from engine_perf import report_execution
        report_execution("TransKun V2 Aug" if augmented else "Transkun", device)
        cmd += [wav, output_midi, "--device", device]
        if weight:
            cmd += ["--weight", weight]
        if augmented:
            cmd += ["--conf", conf]
        # ★ 识别片段长度：**默认不开启**（用户 2026-10-23）。不传时 Transkun 用
        #   模型配置自带的片段长度；只有用户显式调了滑条才传 --segmentSize。
        try:
            import segment_options as _so
            cmd += _so.transkun_segment_args(params.get("segment_sec"))
        except Exception:
            pass
        with execution_stage("infer", device):
            _run(cmd, log_cb)
    finally:
        remove_temp(wav)

    _stage(log_cb, 92, "整理音符")
    n = _count_notes(output_midi)
    if not n:
        raise RuntimeError("TransKun 未识别到音符。请检查钢琴音源或改用另一版本，当前结果未入库。")
    _log(log_cb, f"保存 MIDI → {os.path.basename(output_midi)}（{n} 音符）")
    _stage(log_cb, 99, "完成")
    # 子进程已退出，但父进程（常驻 worker）仍持有 torch/CUDA 缓存与已释放页
    try:
        import transcribe_runtime as _TR
        _TR.release_memory(log_cb, "TransKun ")
    except Exception:
        pass
    return n


def _run(cmd, log_cb):
    _log(log_cb, "TransKun · " + cmd[cmd.index("--device") + 1])
    r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=3600,
                       env={**os.environ, "PYTHONIOENCODING":"utf-8"})
    if r.returncode != 0:
        raise RuntimeError((r.stderr or r.stdout or "").strip()[-500:])


def _count_notes(midi_path):
    try:
        import pretty_midi
        pm = pretty_midi.PrettyMIDI(midi_path)
        return sum(len(inst.notes) for inst in pm.instruments)
    except Exception:
        return 0


def _log(cb, msg):
    if cb:
        try:
            cb(msg)
        except Exception:
            pass


def _stage(log_cb, percent, label):
    """阶段进度（解码 / 推理 / 整理音符 / 写盘）。

    这两个引擎（aria / transkun）是外部 CLI 一次性推理，上游没有分块回调，
    只能给阶段点；长曲的平滑爬升由前端的时间估算兜底。
    """
    try:
        import transcribe_runtime as _TR
        _TR.emit_progress(log_cb, percent=percent, label=label)
    except Exception:
        pass
