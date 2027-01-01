"""Regression for optional transcribers sharing one worker, without model downloads."""
import importlib
import pickle
import sys
import types

import pytest

import transcribe_runtime as runtime


def test_nested_models_never_share_code_or_leak_on_exception(tmp_path, monkeypatch):
    original = types.ModuleType("model")
    monkeypatch.setitem(sys.modules, "model", original)
    monkeypatch.setitem(sys.modules, "model.example", None)
    before = list(sys.path)
    for folder in ("repo", "amt", "repo"):
        base = tmp_path / folder
        for name in ("model", "utils", "config"):
            package = base / name
            package.mkdir(parents=True, exist_ok=True)
            (package / "__init__.py").write_text("")
            (package / "nested.py").write_text(f"SOURCE = {folder!r}")
        with pytest.raises(RuntimeError, match="test interruption"):
            with runtime.upstream_imports():
                runtime.prepare_paths(str(base))
                for name in ("model", "config", "utils"):
                    assert importlib.import_module(name + ".nested").SOURCE == folder
                raise RuntimeError("test interruption")
        assert sys.path == before
        assert sys.modules["model"] is original
        assert "model.example" in sys.modules and sys.modules["model.example"] is None
        assert "model.nested" not in sys.modules


def test_hft_pickle_mapping_does_not_replace_existing_model(tmp_path, monkeypatch):
    import engine_hft
    original = types.ModuleType("model")
    other = types.ModuleType("model.model_spec2midi")
    fake = types.ModuleType("hft_model")
    fake.Layer = list
    torch = types.ModuleType("torch")
    load = torch.load = object()
    for name, mod in (("torch", torch), ("model", original),
                      ("model.model_spec2midi", other), ("hft_model", fake)):
        monkeypatch.setitem(sys.modules, name, mod)
    data = tmp_path / "checkpoint"
    data.write_bytes(b"cmodel.model_spec2midi\nLayer\n.")
    with pytest.raises(AttributeError, match="to"):
        engine_hft._load_model(data)
    data.write_bytes(b"!")
    with pytest.raises(pickle.UnpicklingError):
        engine_hft._load_model(data)
    assert torch.load is load
    assert sys.modules["model"] is original
    assert sys.modules["model.model_spec2midi"] is other


def test_t5_dependency_versions_follow_each_model(tmp_path, monkeypatch):
    import logging

    monkeypatch.setattr(runtime, "_hf_packages", {})
    monkeypatch.setenv("FUFUMIDI_MODELS_DIR", str(tmp_path))
    logger = logging.getLogger("transformers")
    base_handlers = list(logger.handlers)
    base_t5 = types.ModuleType("transformers.models.t5")
    monkeypatch.setitem(sys.modules, "transformers.models.t5", base_t5)
    monkeypatch.setitem(sys.modules, "tokenizers.tokenizers", None)
    host_torch = sys.modules.get("torch")
    for model in ("miros", "yourmt3"):
        monkeypatch.delenv("FUFUMIDI_%s_RUNTIME" % model.upper(), raising=False)
        for name in ("transformers", "tokenizers"):
            path = tmp_path / model / "site" / name
            path.mkdir(parents=True)
            (path / "__init__.py").write_text(f"SOURCE = {model!r}")
            (path / "nested.py").write_text(f"SOURCE = {model!r}")
    ids = {}
    for model in ("miros", "yourmt3", "miros", "yourmt3"):
        with runtime.upstream_imports(model):
            runtime.prepare_paths(str(tmp_path / model), keep_env_packages=False)
            assert "transformers.models.t5" not in sys.modules
            assert "tokenizers.tokenizers" not in sys.modules
            for name in ("transformers.nested", "tokenizers.nested"):
                mod = importlib.import_module(name)
                assert mod.SOURCE == model
                assert ids.setdefault((model, name), mod) is mod
            logger.addHandler(logging.NullHandler())
        assert logger.handlers == base_handlers
        assert sys.modules["transformers.models.t5"] is base_t5
        assert sys.modules["tokenizers.tokenizers"] is None
        assert sys.modules.get("torch") is host_torch
    with pytest.raises(ValueError, match="bad import"):
        with runtime.upstream_imports("yourmt3"):
            sys.modules["transformers.failed"] = types.ModuleType("transformers.failed")
            raise ValueError("bad import")
    with runtime.upstream_imports("yourmt3"):
        assert "transformers.failed" not in sys.modules
    assert logger.handlers == base_handlers
