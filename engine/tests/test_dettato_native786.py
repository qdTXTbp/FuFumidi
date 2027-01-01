"""Opt-in protocol, real parser, isolated process contract and durable boundaries."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
from types import SimpleNamespace

import mido
import numpy as np
import pytest
import soundfile as sf

import dettato_native as native
import engine_dettato
import engine_perf
import music2midi
from eval_quality import load_midi


def cli_params(*args):
    parsed = music2midi.build_parser().parse_args(["convert", "sample.wav", *args])
    return music2midi._resolve_params(parsed, "universal")[0]


def test_opt_in_and_explicit_preset_override(monkeypatch):
    import presets
    monkeypatch.setattr(presets, "load_presets", lambda: ({"saved": {"params": {
        "model": "dettato", "dettato_native": "cpu", "dettato_gguf": "f32"}}}, None))
    assert native.options(cli_params("--model", "dettato")) == ("off", "f16")
    assert native.options(cli_params("--preset", "saved")) == ("cpu", "f32")
    opts = cli_params("--preset", "saved", "--dettato-native", "vulkan:1", "--dettato-gguf", "f16")
    assert native.options(opts) == ("vulkan:1", "f16")
    assert native.options(cli_params("--preset", "saved", "--dettato-native", "off")) == ("off", "f32")
    monkeypatch.setattr(native, "transcribe", lambda *_: 7)
    assert engine_dettato.transcribe_dettato("in.wav", "out.mid", opts) == 7


def test_muscriptor_default_and_saved_modes(monkeypatch):
    import engine_muscriptor
    import presets
    monkeypatch.setattr(presets, "load_presets", lambda: ({"legacy": {"params": {
        "model": "muscriptor", "muscriptor_instruments": "probe"}}}, None))
    def mode(*args):
        return engine_muscriptor._instrument_mode(cli_params("--model", "muscriptor", *args))
    assert mode() == ("adaptive", [])
    assert mode("--preset", "legacy") == mode("--muscriptor-instruments", "probe") == ("probe_segments", [])
    assert mode("--preset", "legacy", "--muscriptor-instruments", "none") == ("none", [])
    assert mode("--muscriptor-instruments", "acoustic_piano") == ("limit", ["acoustic_piano"])


@pytest.mark.parametrize("spec", ["Vulkan", 1, "vulkan:-1", "auto", "vulkan:0\n--device cpu", "cpu.exe", None])
def test_invalid_target_rejected(spec):
    with pytest.raises(ValueError):
        native.options({"dettato_native":spec})
    with pytest.raises(ValueError):
        native.options({"dettato_native":"cpu", "dettato_gguf":"../../model"})


def test_external_trust_does_not_come_from_preset(tmp_path, monkeypatch):
    root = tmp_path/"模型目录"
    work = tmp_path/"work"
    root.mkdir()
    work.mkdir()
    exe = root/"dettato_cli.exe"
    exe.write_bytes(b"untrusted")
    monkeypatch.setenv("FUFUMIDI_DETTATO_NATIVE_DIR", str(root))
    monkeypatch.delenv("FUFUMIDI_DETTATO_NATIVE_SHA256", raising=False)
    with pytest.raises(RuntimeError, match="大小"):
        native._prepare(work, "vulkan", "f16")
    monkeypatch.setenv("FUFUMIDI_DETTATO_NATIVE_SHA256", "0"*64)
    with pytest.raises(RuntimeError, match="校验"):
        native._prepare(work, "vulkan", "f16")
    (work/"dettato.exe").unlink()
    monkeypatch.setenv("FUFUMIDI_DETTATO_NATIVE_SHA256", hashlib.sha256(exe.read_bytes()).hexdigest())
    with pytest.raises(RuntimeError, match="gguf"):
        native._prepare(work, "vulkan", "f16")


def test_launch_cleans_env_and_argv(monkeypatch, tmp_path):
    monkeypatch.setenv("HF_TOKEN", "test-secret")
    monkeypatch.setenv("VK_DRIVER_FILES", "/external")
    def runner(cmd, **kw):
        assert cmd == [str(tmp_path/"dettato.exe"), "--list-devices"]
        assert "HF_TOKEN" not in kw["env"] and "VK_DRIVER_FILES" not in kw["env"]
        assert kw["cwd"] == tmp_path and kw["timeout"] == 30 and not kw.get("shell")
        return SimpleNamespace(returncode=0, stdout=b"0  Vulkan  GPU A\r\n1  Vulkan  GPU B (integrated)\r\n2 CPU CPU\r\n")
    monkeypatch.setattr(subprocess, "run", runner)
    assert native._device(tmp_path, "vulkan:1") == ("1", "GPU B")
    assert native._device(tmp_path, "vulkan") == ("0", "GPU A")
    assert native._device(tmp_path, "cpu") == ("cpu", "CPU")
    with pytest.raises(RuntimeError, match="Vulkan"):
        native._device(tmp_path, "vulkan:9")
    def stalled(*args, **kwargs):
        raise subprocess.TimeoutExpired(args, 30)
    monkeypatch.setattr(subprocess, "run", stalled)
    with pytest.raises(RuntimeError, match="超时"):
        native._device(tmp_path, "vulkan")


def fake_cli(work, seconds, notes):
    tracks = [SimpleNamespace(name="Cello", is_drum=False, program=42, notes=notes)]
    (work/"chunk.mid").write_bytes(native._encode(tracks))
    meta = {"seconds":seconds, "tracks":[dict(name="Cello", is_drum=False, program=42, notes=len(notes))]}
    (work/"chunk.json").write_text(json.dumps(meta), "utf-8")


def test_cli_output_validation_and_no_partial_publication(tmp_path):
    fake_cli(tmp_path, 4., [[0.,.2,60,80],[.05,.42,60,47]])
    obj = native._parse(tmp_path, 4.)
    assert obj.tracks[0].notes[:,3].tolist() == [80,47]
    with pytest.raises(ValueError):
        native._parse(tmp_path, 1.)
    meta = tmp_path/"chunk.json"
    meta.write_text(meta.read_text().replace("false", "true"))
    with pytest.raises(ValueError):
        native._parse(tmp_path, 4.)
    dest = tmp_path/"kept.mid"
    dest.write_bytes(b"old")
    with pytest.raises(ValueError):
        native._publish(dest, b"invalid")
    assert dest.read_bytes()==b"old"
    assert not [p for p in tmp_path.glob("*.mid") if p.name not in {"chunk.mid", "kept.mid"}]


def test_windows_recovery_and_actual_device_validation(tmp_path, monkeypatch):
    rate = 8000
    src = tmp_path/"测试.wav"
    sf.write(src, np.zeros((rate*36, 2), dtype=np.float32), rate)
    monkeypatch.setenv("FUFUMIDI_DATA_ROOT", str(tmp_path))
    monkeypatch.delenv("FUFUMIDI_DISABLE_GPU", raising=False)
    monkeypatch.setattr(native, "_prepare", lambda *args: {"exe":"pinned"})
    monkeypatch.setattr(native, "_device", lambda *args: ("1", "GPU B"))
    import audio_fidelity
    monkeypatch.setattr(audio_fidelity, "checked", lambda data, *args: data)
    calls = []
    def infer(work, args, timeout):
        wav = sf.info(work/"chunk.wav")
        assert wav.channels == 1 and wav.samplerate == rate
        assert args[args.index("--device")+1]=="1" and "--no-drums" in args
        calls.append(wav.frames/rate)
        if len(calls)==2:
            raise KeyboardInterrupt()
        hits = [[29.9, 30.1, 60, 66], [30.3, 30.6, 62, 57]]
        shift = 0 if len(calls)==1 else 26
        fake_cli(work, calls[-1], [[a-shift,b-shift,p,v] for a,b,p,v in hits])
        if len(calls)==3:
            return "loaded model.gguf on CPU (CPU) in 0.1 s\n"
        return "loaded model.gguf on GPU B (Vulkan) in 0.4 s\n"
    monkeypatch.setattr(native, "_invoke", infer)
    out = tmp_path/"out.mid"
    options = {"checkpoint_id": "1"*32, "dettato_native":"vulkan:1"}
    engine_perf.reset_execution()
    with pytest.raises(KeyboardInterrupt):
        native.transcribe(src, out, options)
    assert not out.exists()
    with pytest.raises(RuntimeError, match="实际设备"):
        native.transcribe(src, out, options)
    assert not out.exists()
    assert native.transcribe(src, out, options) == 2
    assert calls == [34, 10, 10, 10]
    assert [r["start"] for r in load_midi(out)["notes"]] == pytest.approx([29.9,30.3])
    assert engine_perf.execution_result()["execution"]["device"] == "vulkan"
    assert not list((tmp_path/"transcription-recovery").rglob("*.json"))
    engine_perf.reset_execution()
