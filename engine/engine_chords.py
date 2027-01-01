"""Optional, local-only analysis of the recording. Never rewrites the MIDI."""
import hashlib
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import tempfile

MANIFEST = Path(__file__).with_name("tsumugi-assets.json")
# Bound renderer transport and saved project metadata for unusually long recordings.
LIMIT = 8192


def _time(x):
    value = float(x)
    if not math.isfinite(value) or value < 0:
        raise ValueError("原音时间轴无效")
    return round(value, 4)


def timeline(raw):
    def spans(name, field):
        out = []
        for item in raw.get(name, [])[:LIMIT]:
            data = item if isinstance(item, dict) else vars(item) if not hasattr(item, field) else {
                k: getattr(item, k) for k in ("start", "end", field)}
            start, end = _time(data["start"]), _time(data["end"])
            label = str(data[field]).strip()[:64]
            if label and end > start:
                out.append([start, end, label])
        return sorted(out)
    return {
        "version": 1, "engine": "Tsumugi-Chords", "source": "audio",
        "beats": sorted(set(_time(t) for t in raw.get("beats", [])[:LIMIT])),
        "downbeats": sorted(set(_time(t) for t in raw.get("downbeats", [])[:LIMIT])),
        "keys": spans("keys", "key"), "chords": spans("chords", "symbol"),
        "truncated": any(len(raw.get(k, [])) > LIMIT for k in ("beats", "downbeats", "keys", "chords")),
    }


def _prepare(root, work):
    # Use only the packaged allowlist. An extra .py/.pth in user data must not
    # become an importable module. Copy only verified code into this process.
    for part in json.loads(MANIFEST.read_text("utf8")):
        path = root / part["path"]
        if not path.is_file() or not path.resolve().is_relative_to(root.resolve()) or path.stat().st_size != part["size"]:
            raise RuntimeError("请在资源中心修复 Tsumugi-Chords · " + part["path"])
        with path.open("rb") as f:
            code = f.read() if path.suffix == ".py" else None
            digest = hashlib.sha256(code) if code is not None else hashlib.file_digest(f, "sha256")
        if digest.hexdigest() != part["sha256"]:
            raise RuntimeError("和弦组件校验失败 · " + part["path"])
        if code is not None:
            copy = work / part["path"]
            copy.parent.mkdir(exist_ok=True, parents=True)
            copy.write_bytes(code)


def _worker(src):
    root = Path(os.environ["FUFUMIDI_MODELS_DIR"]) / "tsumugi_chords"
    with tempfile.TemporaryDirectory(prefix="fufu-chord-") as tmp:
        work = Path(tmp)
        _prepare(root, work)
        sys.path[:0] = [str(work / sub) for sub in ("Tsumugi-Chords", "SheetSage2-Refined")]
        from tsumugi_chords import HeadChords
        tracker = HeadChords.load(root / "chords", device="cpu", keys_model=root / "keys")
        return timeline(tracker.transcribe(src))


def analyze(src):
    # Optional decoder failures, including a native crash, cannot take down
    # the converter or leave its cached models in a partially loaded state.
    if not os.environ.get("FUFUMIDI_MODELS_DIR"):
        raise RuntimeError("未配置模型目录")
    env = dict(os.environ, HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1",
               HF_HUB_DISABLE_TELEMETRY="1", PYTHONIOENCODING="utf-8", CUDA_VISIBLE_DEVICES="",
               OMP_NUM_THREADS="4", MKL_NUM_THREADS="4")
    result = subprocess.run([sys.executable, "-B", str(Path(__file__).resolve()), str(Path(src).resolve())],
                            capture_output=True, timeout=900, encoding="utf-8", errors="replace", env=env)
    if result.returncode or not result.stdout:
        raise RuntimeError(result.stderr.strip().splitlines()[-1][:240] if result.stderr.strip() else "原音和弦进程未完成")
    return json.loads(result.stdout.strip().splitlines()[-1])


if __name__ == "__main__":
    print(json.dumps(_worker(sys.argv[1]), allow_nan=False, ensure_ascii=False))
