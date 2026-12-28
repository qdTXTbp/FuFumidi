"""Four-stem selection and optional CPU regression with the official weights.

Set FUFUMIDI_TEST_SCNET_DIR to the directory containing both installed packs.
No downloads, recorded voices or song fixtures.
"""
import json
import os
import sys
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
import soundfile as sf

import engine_cover
import engine_msst as msst


NAMES = ["drums", "bass", "other", "vocals"]


def test_missing_separation_package_points_to_the_runtime_panel(monkeypatch, tmp_path):
    monkeypatch.setitem(sys.modules, "pymss", None)
    monkeypatch.delitem(sys.modules, "pymss.separator", raising=False)
    with pytest.raises(RuntimeError, match="资源管理 → 模型运行时") as error:
        msst.separate("not-opened.wav", str(tmp_path), {"arch": "UVR-VR"})
    assert isinstance(error.value.__cause__, ModuleNotFoundError)
    assert "pymss" in str(error.value)


@pytest.mark.parametrize("shape", [(697,), (2, 1721), (2, 2048)])
def test_vr_preserves_the_final_partial_hop(monkeypatch, tmp_path, shape):
    source = np.zeros(shape, dtype=np.float32)
    source[..., -1] = 0.75
    model = tmp_path / "vr.pth"
    model.touch()
    outputs = {}

    class Separator:
        def __init__(self, **kwargs):
            self.config = SimpleNamespace(training=SimpleNamespace(instruments=["Noise", "No Noise"]))

        def separate(self, mix, **kwargs):
            # Model the full-hop truncation at the inverse transform.
            signal = mix[..., :mix.shape[-1] // 1024 * 1024].T
            return {"Noise": signal * 0, "No Noise": signal}

    def save(path, audio, *_args):
        outputs[Path(path).name] = audio

    monkeypatch.setitem(sys.modules, "pymss", SimpleNamespace())
    monkeypatch.setitem(sys.modules, "pymss.separator", SimpleNamespace(MSSeparator=Separator))
    monkeypatch.setitem(sys.modules, "pymss.audio_io", SimpleNamespace(
        load_audio=lambda *_a, **_k: (source, 44100), save_audio=save))
    monkeypatch.setattr(msst, "_install_progress", lambda *_: None)
    import engine_gpu
    monkeypatch.setattr(engine_gpu, "torch_device", lambda: "cpu")
    msst.separate("end.wav", str(tmp_path), dict(arch="UVR-VR", model_path=str(model)))
    np.testing.assert_array_equal(outputs["end_No Noise.wav"], source.T)
    assert outputs["end_Noise.wav"].shape == source.T.shape


def test_backing_is_a_sum_not_the_first_non_vocal_sample():
    selected, plan = msst._stem_plan(NAMES, ["Vocals", "Instrumental", "bass"])
    assert selected == NAMES
    source = {key: np.full((14, 2), n) for n, key in enumerate(NAMES, 1)}
    result = msst._render_stems(source, plan)
    assert list(result) == ["vocals", "instrumental", "bass"]
    assert np.all(result["instrumental"] == 6)
    assert np.all(source["drums"] == 1)
    selected, _ = msst._stem_plan(NAMES, ["instrumental"])
    assert selected == NAMES[:-1]
    assert msst._stem_plan(NAMES, None) == (None, None)
    duo = ["Vocals", "Instrumental"]
    assert msst._stem_plan(duo, duo) == (duo, None)


def test_cover_requests_backing_and_resolves_only_the_current_stems(tmp_path, monkeypatch):
    audio = tmp_path / "my_vocal.wav"
    files = [tmp_path / ("my_vocal_" + name + ".wav") for name in ["drums", "vocals", "instrumental"]]
    for file in files:
        file.touch()
    def child(cmd, **kwargs):
        assert cmd[cmd.index("--stems") + 1] == "vocals,instrumental"
        assert "--normalize" not in cmd
        result = {"ok": True, "execution": {"device": "cpu"}, "outputs": list(map(str, files))}
        return SimpleNamespace(stdout=["###RESULT " + json.dumps(result)], wait=lambda: 0, returncode=0)
    monkeypatch.setattr(engine_cover.subprocess, "Popen", child)
    def separate():
        return engine_cover.do_separate(str(audio), str(tmp_path), "model", arch="SCNet-Masked", device="cpu")
    assert separate() == (str(files[1]), str(files[2]), "cpu")
    files.pop()
    with pytest.raises(RuntimeError, match="SCNet"):
        separate()


@pytest.mark.parametrize("arch", ["SCNet-Tran", "SCNet-Masked"])
def test_small_scnet_preserves_silence_and_flac_precision(monkeypatch, tmp_path, arch):
    key = arch.lower().replace("-", "_")
    assert msst.model_type_for(arch) == key
    model = tmp_path / "weights.ckpt"
    cfg = tmp_path / "config.yaml"
    model.touch()
    cfg.touch()
    mixture = np.zeros((2, 1024), dtype="float32")
    class Separator:
        def __init__(self, model_type, inference_params, **kwargs):
            assert model_type == key
            assert inference_params["chunk_size"] == 485100
            assert inference_params["batch_size"] == 1
            self.config = SimpleNamespace(training=SimpleNamespace(instruments=NAMES),
                                          inference=SimpleNamespace(normalize=True))
        def separate(self, mix, **kwargs):
            assert mix.any()
            return {name: mix.T / 4 for name in NAMES}
    monkeypatch.setitem(sys.modules, "msst_scnet", SimpleNamespace(SmallSCNetSeparator=Separator))
    monkeypatch.setitem(sys.modules, "pymss", SimpleNamespace())
    monkeypatch.setitem(sys.modules, "pymss.separator", SimpleNamespace(MSSeparator=Separator))
    monkeypatch.setitem(sys.modules, "pymss.audio_io", SimpleNamespace(
        load_audio=lambda *_a, **_k: (mixture, 44100), save_audio=None))
    monkeypatch.setattr(msst, "_install_progress", lambda *_: None)
    import engine_gpu
    monkeypatch.setattr(engine_gpu, "torch_device", lambda: "cpu")
    args = dict(arch=arch, model_path=str(model), config_path=str(cfg),
                normalize=True, stems="vocals,instrumental", output_format="flac")
    for silent in (True, False):
        if not silent:
            mixture[:] = np.tile([.013473, -.013473], 512)
        vocal, backing = msst.separate("clip.wav", str(tmp_path), args)
        assert sf.info(vocal).subtype == sf.info(backing).subtype == "PCM_24"
        np.testing.assert_allclose(sf.read(vocal)[0], mixture.T * .25, atol=1.5e-7)
        np.testing.assert_allclose(sf.read(backing)[0], mixture.T * .75, atol=1.5e-7)


@pytest.mark.skipif(not os.getenv("FUFUMIDI_TEST_SCNET_DIR"), reason="requires a local SCNet pack directory")
@pytest.mark.parametrize("key", ["scnet_tran", "scnet_masked"])
def test_official_pair_cpu(tmp_path, monkeypatch, key):
    import torch
    monkeypatch.setenv("FUFUMIDI_DISABLE_GPU", "1")
    base = Path(os.environ["FUFUMIDI_TEST_SCNET_DIR"]) / key
    manifest = Path(__file__).resolve().parents[2] / "main" / "separation-packs.json"
    parts = json.loads(manifest.read_text(encoding="utf-8"))[key]
    model, config = [str(base / part["path"]) for part in parts]
    args = dict(arch=key, model_path=model, config_path=config, chunk_size=44100, num_overlap=2)
    t = np.arange(48830) / 44100
    x = .05 * np.sin(2 * np.pi * t * (92 + 55 * t))
    src = tmp_path / "sweep.wav"
    data = np.column_stack([x, np.roll(x, 11)])
    sf.write(src, data, 44100)
    threads = torch.get_num_threads()
    try:
        torch.set_num_threads(min(3, threads))
        progress = []
        outputs = msst.separate(str(src), str(tmp_path), args, progress_cb=progress.append)
    finally:
        torch.set_num_threads(threads)
    assert progress[-1] == 100
    assert len(outputs) == 4
    rendered = []
    for file in outputs:
        audio, rate = sf.read(file)
        assert audio.shape == data.shape and rate == 44100
        assert np.isfinite(audio).all()
        rendered.append(audio)
    assert np.sqrt(np.mean((sum(rendered)-data)**2)) < .01
