import hashlib
import json
from pathlib import Path
from types import SimpleNamespace
import pytest

import engine_chords
import engine_transkun


def test_source_only_timeline_uses_real_time_and_does_not_include_audio_paths():
    data = {"beats": [0.4, 0.4, 0, 0.8], "downbeats": [0],
            "audio": "/data/private.wav",
            "keys": [{"start": 0, "end": 1, "key": "C"}],
            "chords": [SimpleNamespace(start=0.4, end=0.8, symbol="C")]}
    timeline = engine_chords.timeline(data)
    assert timeline["beats"] == [0, 0.4, 0.8]
    assert timeline["chords"] == [[0.4, 0.8, "C"]]
    assert timeline["keys"] == [[0, 1, "C"]]
    assert "private" not in json.dumps(timeline)
    with pytest.raises(ValueError):
        engine_chords.timeline({"beats": [float("nan")]})
    assert engine_chords.timeline({"beats": list(range(9000))})["truncated"]


def test_optional_uses_allowlist_only_and_checks_code_hash(tmp_path, monkeypatch):
    root = tmp_path / "root"
    root.mkdir()
    (root / "other.py").write_bytes(b"unused")
    (root / "a.py").write_bytes(b"first")
    manifest = tmp_path / "manifest.json"
    manifest.write_text(json.dumps([{"path": "a.py", "size": 5, "sha256": hashlib.sha256(b"first").hexdigest()}]))
    monkeypatch.setattr(engine_chords, "MANIFEST", manifest)
    engine_chords._prepare(root, tmp_path / "ok")
    assert list((tmp_path / "ok").iterdir()) == [tmp_path / "ok" / "a.py"]
    (root / "a.py").write_bytes(b"other")
    with pytest.raises(RuntimeError, match="校验失败"):
        engine_chords._prepare(root, tmp_path / "bad")


def test_aug_checks_config_before_moduleconf(tmp_path, monkeypatch):
    monkeypatch.setenv("FUFUMIDI_MODELS_DIR", str(tmp_path))
    with pytest.raises(RuntimeError, match="文件缺失"):
        engine_transkun._aug_files()
    folder = tmp_path / engine_transkun.AUG_ID / "checkpointMSimplerAug"
    folder.mkdir(parents=True)
    digests = {}
    for filename in ("model.conf", "checkpoint.pt"):
        (folder / filename).write_bytes(filename.encode())
        digests[filename] = hashlib.sha256(filename.encode()).hexdigest()
    monkeypatch.setattr(engine_transkun, "_AUG_FILES", digests)
    assert Path(engine_transkun._aug_files()[0]) == folder / "checkpoint.pt"
    (folder / "model.conf").write_bytes(b"changed")
    with pytest.raises(RuntimeError, match="model.conf"):
        engine_transkun._aug_files()
