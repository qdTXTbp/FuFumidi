"""Only migrate the retired universal engine. Preserve old artifacts."""
import json

import pytest

import engine
import music2midi
import presets


@pytest.mark.parametrize("alias", ["basic", "Basic Pitch", "basic_pitch", "basic-pitch", "spotify-basic-pitch"])
def test_migrate_once(tmp_path, monkeypatch, alias):
    f = tmp_path / "presets.json"
    monkeypatch.setattr(presets, "PRESETS_FILE", str(f))
    monkeypatch.setattr(presets, "_migrate_legacy_once", lambda: None)
    old = dict(model=alias, basic_device="cpu", min_freq=60, onset_threshold=.6, auto_bpm=True)
    other = dict(mode="universal", params={"model": "miros", "custom": 4})
    f.write_text(json.dumps(dict(schema_version=3, order=["old", "other"],
                                 presets={"old": dict(mode="universal", params=old), "other": other},
                                 model_preset={alias: "old", "dettato": "custom"})), encoding="utf-8")
    loaded, _ = presets.load_presets()
    assert loaded["old"]["previous_786"] == old
    assert loaded["old"]["params"] == dict(model="dettato", device="cpu", auto_bpm=True, dettato_parts="adaptive")
    assert loaded["other"] == other
    assert json.loads(f.read_text("utf-8"))["model_preset"]["dettato"] == "custom"
    before = f.read_bytes()
    assert presets.load_presets()[0] == loaded
    assert f.read_bytes() == before


def test_cli_migration(capsys):
    args = music2midi.build_parser().parse_args(["convert", "old.wav", "--model", "basic_pitch",
                                                 "--basic-device", "cpu", "--multiple-pitch-bends"])
    result, _ = music2midi._resolve_params(args, "universal")
    assert result["model"] == "dettato" and result["device"] == "cpu"
    assert "迁移" in capsys.readouterr().out
    assert engine.DEFAULTS["universal"]["model"] == "dettato"
    assert "basic" not in engine.UNIVERSAL_MODELS
