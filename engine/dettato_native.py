"""Opt-in Dettato.cpp adapter. The offline Python engine remains independent.

Only a pinned binary and GGUF enter a private working directory. Use relative
ASCII command arguments even on Windows machines with non-ASCII user paths.
The upstream CLI buffers a complete WAV, so it only sees one bounded window.
"""
from collections import defaultdict, deque
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
from types import SimpleNamespace

import mido
import numpy as np

from dettato_journal import Journal
from dettato_segments import Stitcher
from engine_perf import execution_stage, report_execution
import pause_gate
import transcribe_runtime as runtime

_LOCK = json.loads(Path(__file__).with_name("dettato-native-lock.json").read_text("utf-8"))
# Same work ownership and 4-second context as the Python adapter and journal.
_CORE = 30
_PAD = 4


def options(params):
    target = params.get("dettato_native", "off")
    precision = params.get("dettato_gguf", "f16")
    if not re.fullmatch(r"off|cpu|vulkan(?::[0-9]{1,3})?", str(target)):
        raise ValueError("Dettato 原生设备无效，请选择 CPU 或 Vulkan 设备")
    if precision not in ("f16", "f32"):
        raise ValueError("Dettato 原生权重需选择 F16 或 F32")
    return target, precision


def _stage(root, name, dst, override=None):
    src = root / name
    locked = _LOCK["files"][name]
    if src.is_symlink() or not src.is_file():
        raise RuntimeError(f"缺少 Dettato 原生组件 {name}，请在资源中心安装或切回 Python")
    size = src.stat().st_size
    if (override and not 0 < size <= 256*1024**2) or (not override and size != locked["size"]):
        raise RuntimeError(f"Dettato 原生组件 {name} 大小不符，请修复安装")
    digest = hashlib.sha256()
    # Hash the bytes actually staged for this job. Never execute from a model
    # folder that can also contain downloaded DLLs or partially updated files.
    with src.open("rb") as f, dst.open("xb") as out:
        while block := f.read(1024*1024):
            if out.tell() + len(block) > size:
                raise RuntimeError(f"Dettato 原生组件 {name} 已变化，请重新验证")
            digest.update(block)
            out.write(block)
    if digest.hexdigest() != (override or locked["sha256"]):
        raise RuntimeError(f"Dettato 原生组件 {name} 校验失败，请修复安装")
    return digest.hexdigest()


def _prepare(work, backend, precision):
    configured = os.environ.get("FUFUMIDI_DETTATO_NATIVE_DIR")
    models = runtime.models_dir()
    if not configured and not models:
        raise RuntimeError("找不到模型目录，请在资源中心安装 Dettato 原生实验包")
    root = Path(configured) if configured else Path(models) / "dettato-native"
    if not root.is_absolute():
        raise RuntimeError("Dettato 原生模型目录必须为绝对路径")
    # A local build requires an explicit external trust decision. No paths or
    # executable hashes can be injected via a queue entry, preset or project.
    pin = os.environ.get("FUFUMIDI_DETTATO_NATIVE_SHA256", "").lower() if configured else ""
    if pin and not re.fullmatch("[0-9a-f]{64}", pin):
        raise ValueError("自编译 Dettato 原生程序的 SHA256 格式无效")
    cpu = backend == "cpu" and not pin and (root / "dettato_cpu.exe").is_file()
    exe = "dettato_cpu.exe" if cpu else "dettato_cli.exe"
    model = f"dettato-{precision}.gguf"
    identity = {"adapter": 1, "core": _CORE, "precision": precision}
    identity["exe"] = _stage(root, exe, work/"dettato.exe", pin)
    identity["gguf"] = _stage(root, model, work/"model.gguf")
    return identity


def _invoke(work, args, timeout):
    # Restrict DLL search paths and omit user secrets. The queue cancels the
    # whole process tree, including an active foreground CLI invocation.
    keep = {"SYSTEMROOT", "WINDIR", "TEMP", "TMP", "LOCALAPPDATA", "APPDATA",
            "PROGRAMDATA", "USERPROFILE", "NUMBER_OF_PROCESSORS"}
    env = {k: v for k, v in os.environ.items() if k.upper() in keep}
    if os.name == "nt":
        env["PATH"] = str(Path(os.environ["SystemRoot"]) / "System32")
    try:
        proc = subprocess.run([str(work/"dettato.exe"), *args], cwd=work, env=env,
                              creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                              stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                              stderr=subprocess.STDOUT, timeout=timeout)
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError("Dettato 原生进程超时，保留已完成分段，请检查驱动后重试") from exc
    except OSError as exc:
        raise RuntimeError(f"无法启动 Dettato 原生进程，请检查运行库和文件权限 ({exc.errno})") from exc
    text = proc.stdout.decode("utf-8", errors="replace")
    if proc.returncode:
        code = proc.returncode & 0xffffffff
        if code in (0xc0000135, 0xc000007b):
            raise RuntimeError("缺少或不兼容的原生运行库，请检查 Vulkan 驱动和 VC++ x64 运行库，或改选 CPU")
        if re.search("out of memory|allocat.*fail|bad_alloc", text, re.I):
            raise RuntimeError("Dettato 原生内存不足，请试用 F16、CPU 或 Python 后端")
        raise RuntimeError(f"Dettato 原生执行失败 (0x{code:08X})，请检查设备、驱动及实验包版本")
    return text


def _device(work, target):
    listing = _invoke(work, ["--list-devices"], 30)
    entries = re.findall(r"^\s*(\d+)\s+(CPU|Vulkan)\s+([^\r\n]+)", listing, re.M)
    backend, _, index = target.partition(":")
    for i, kind, name in entries:
        if kind.lower() == backend and (not index or int(index) == int(i)):
            # Only --list-devices appends this decoration (tools/cli.cpp).
            # The "loaded" line reports the underlying name verbatim.
            return ("cpu" if backend == "cpu" else i), name.strip().removesuffix(" (integrated)")
    if backend == "cpu":
        raise RuntimeError("未检测到原生 CPU，请检查原生实验包")
    raise RuntimeError("未检测到指定 Vulkan 设备，请检查显卡驱动、设备编号或改选原生 CPU")


def _parse(work, duration):
    sidecar, midi = work/"chunk.json", work/"chunk.mid"
    if not midi.is_file() or not sidecar.is_file():
        raise ValueError("原生进程未产生完整结果")
    if midi.stat().st_size > 4*1024**2 or sidecar.stat().st_size > 1024**2:
        raise ValueError("原生分段结果超出大小上限")
    raw = json.loads(sidecar.read_text("utf-8"))
    seq = mido.MidiFile(midi)
    if (seq.type != 1 or seq.ticks_per_beat != 480 or len(seq.tracks) > 1025 or
            len(raw["tracks"]) != len(seq.tracks)-1 or not abs(raw["seconds"]-duration) < .01):
        raise ValueError("原生结果的时长或分轨不一致")
    if [e.tempo for e in seq.tracks[0] if e.type == "set_tempo"] != [500000]:
        raise ValueError("原生分段时基异常")
    tracks = []
    for track, info in zip(seq.tracks[1:], raw["tracks"]):
        drum = info["is_drum"]
        program = info["program"]
        if type(drum) is not bool or type(program) is not int or not 0 <= program <= 127:
            raise ValueError("原生分段乐器标识异常")
        active = defaultdict(deque)
        rows = []
        tick = 0
        for event in track:
            tick += event.time
            if event.type == "program_change" and event.program == program:
                continue
            if event.type in ("track_name", "end_of_track"):
                continue
            if event.type not in ("note_on", "note_off") or (event.channel == 9) != drum:
                raise ValueError("原生分段事件或鼓通道异常")
            key = (event.channel, event.note)
            if event.type == "note_on" and event.velocity:
                active[key].append((tick, event.velocity))
            else:
                if not active[key]:
                    raise ValueError("原生分段存在孤立释放事件")
                start, velocity = active[key].popleft()
                if tick <= start:
                    raise ValueError("原生分段时值异常")
                rows.append([start/960., tick/960., event.note, velocity])
        if any(active.values()) or len(rows) != info["notes"]:
            raise ValueError("原生分段音符数量异常")
        tracks.append(SimpleNamespace(program=program, is_drum=drum, name=track.name,
                                      notes=np.asarray(rows, dtype=np.float64).reshape(-1, 4)))
    return SimpleNamespace(tracks=tracks, info={})


def _encode(tracks):
    # Re-encode the merged, absolute notes on the CLI's 960 ticks/s grid.
    data = io.BytesIO()
    midi = mido.MidiFile(type=1, ticks_per_beat=480)
    midi.tracks.append(mido.MidiTrack([mido.MetaMessage("set_tempo", tempo=500000)]))
    pitched = 0
    for part in tracks:
        track = mido.MidiTrack()
        midi.tracks.append(track)
        track.name = part.name
        ch = 9
        if not part.is_drum:
            port, ch = divmod(pitched, 15)
            if port > 127:
                raise ValueError("原生分轨超过标准 MIDI 端口上限")
            if port:
                track.append(mido.MetaMessage("midi_port", port=port))
            if ch >= 9:
                ch += 1
            track.append(mido.Message("program_change", program=part.program, channel=ch))
            pitched += 1
        events = []
        for start, end, key, velocity in part.notes:
            first = round(start*960)
            events.append((first, True, int(key), int(velocity)))
            events.append((max(first+1, round(end*960)), False, int(key), 64))
        prev = 0
        for tick, on, pitch, vel in sorted(events):
            track.append(mido.Message("note_on" if on else "note_off", channel=ch,
                                      note=pitch, velocity=vel, time=tick-prev))
            prev = tick
    midi.save(file=data)
    return data.getvalue()


def _window(audio, work, left, right):
    import soundfile as sf
    audio.seek(left)
    # Avoid allocating seconds × channels × sample rate on multichannel files.
    with sf.SoundFile(work/"chunk.wav", "w", samplerate=audio.samplerate,
                      channels=1, subtype="FLOAT") as wav:
        remaining = right-left
        while remaining:
            size = min(remaining, 16384)
            samples = audio.read(size, dtype="float32", always_2d=True)
            if len(samples) != size:
                raise ValueError("原生转录读取到截断音频")
            mono = samples.mean(axis=1)
            if not np.isfinite(mono).all():
                raise ValueError("原生转录检测到无效音频采样")
            wav.write(mono)
            remaining -= size


def _infer(work, audio, identity, source, device_index, backend, threads, journal, log):
    rate, total = audio.samplerate, len(audio)
    stitch = Stitcher(total/rate)
    start = 0
    fresh = False
    while start < total:
        pause_gate.wait()
        left = max(0, start-_PAD*rate)
        cached = journal.read(start) if journal else None
        if cached:
            end, chunk, _ = cached
            if log:
                log(f"[Dettato.cpp] 复用已验证分段 {start/rate:.1f}–{end/rate:.1f}s")
        else:
            end = min(total, start+_CORE*rate)
            right = min(total, end+_PAD*rate)
            with execution_stage("decode", "cpu"):
                _window(audio, work, left, right)
            for name in ("chunk.mid", "chunk.json"):
                (work/name).unlink(missing_ok=True)
            if log:
                log(f"[Dettato.cpp] {start/rate:.1f}–{end/rate:.1f}/{total/rate:.1f}s · {backend}")
            args = ["model.gguf", "chunk.wav", "-o", ".", "--device", device_index,
                    "--threads", str(threads), "--verbose"]
            if rate < 40000:
                args.append("--no-drums")
            with execution_stage("infer", backend):
                text = _invoke(work, args, 900)
                loaded = re.search(r"^loaded model\.gguf on (.+) \((Vulkan|CPU)\) in ", text, re.M)
                if not loaded or loaded.group(2).lower() != backend or loaded.group(1) != identity["name"]:
                    raise RuntimeError("Dettato 原生实际设备与所选设备不一致，已停止")
                chunk = _parse(work, (right-left)/rate)
            fresh = True
            report_execution("Dettato.cpp", backend, requested=identity["requested"])
            if journal:
                journal.write(start, end, chunk, backend)
        stitch.add(chunk, left/rate, start/rate, end/rate)
        start = end
        runtime.emit_progress(log, percent=12+78*end/total, label="原生分段识别")
    if not fresh:
        report_execution("Dettato.cpp", backend, requested=identity["requested"], cached=True)
    tracks = stitch.finish(lambda _path, _duration, parts, _info: parts, source)
    return _encode(tracks)


def _publish(path, data):
    dest = Path(path)
    temp = None
    try:
        with tempfile.NamedTemporaryFile(dir=dest.parent, suffix=".mid", delete=False) as stream:
            temp = Path(stream.name)
            stream.write(data)
        count = runtime.count_notes(temp)
        if not count:
            raise ValueError("原生引擎未识别到音符，请检查原音或试用 Python 版本")
        os.replace(temp, dest)
        return count
    finally:
        if temp:
            temp.unlink(missing_ok=True)


def transcribe(audio_path, output_midi, params, log=None, num_threads=None):
    import audio_fidelity
    import audio_io
    import soundfile as sf

    requested, precision = options(params)
    if requested == "off":
        raise ValueError("未选择 Dettato 原生后端")
    target = requested
    if params.get("device") == "cpu" or os.environ.get("FUFUMIDI_DISABLE_GPU") == "1":
        target = "cpu"
    backend = target.partition(":")[0]
    threads = max(1, min(int(num_threads or 4), 8))
    runtime.install_pause(log)
    runtime.emit_progress(log, percent=2, label="校验原生实验包")
    with tempfile.TemporaryDirectory(prefix="fufu-dettato-") as folder:
        work = Path(folder)
        with execution_stage("load", "cpu"):
            identity = _prepare(work, backend, precision)
            device, name = _device(work, target)
            identity.update(device=device, name=name, requested=requested, threads=threads)
        if log:
            if target != requested:
                log("[Dettato.cpp] 当前配置限定 CPU，未使用 Vulkan")
            log(f"[Dettato.cpp] 实验版 · {name} ({backend}) · {precision.upper()} · 原生官方分组，音色可能合并")
        runtime.emit_progress(log, percent=8, label="准备原音")
        with execution_stage("decode", "cpu"):
            source, temporary = audio_io.prepare_for_muscriptor(audio_path)
        try:
            with sf.SoundFile(source) as audio:
                if not 0 < len(audio) or not 0 < audio.samplerate <= 768000:
                    raise ValueError("原生引擎需要非空音频，最高采样率 768 kHz")
                if audio.samplerate < 40000 and log:
                    log("[Dettato.cpp] 原音低于 40 kHz，跳过鼓轨")
                journal = Journal.open(params.get("checkpoint_id"), audio_path, audio.samplerate,
                                       len(audio), "native", identity, log)
                data = _infer(work, audio, identity, source, device, backend, threads, journal, log)
            pause_gate.wait()
            runtime.emit_progress(log, percent=92, label="复核原音")
            with execution_stage("review"):
                checked = audio_fidelity.checked(data, source, params, log)
            with execution_stage("write", "cpu"):
                count = _publish(output_midi, checked)
            if journal:
                journal.finish()
            return count
        finally:
            if temporary:
                audio_io.remove_temp(source)
