import base64
import hashlib
import sys

import torch_layout


def test_cpu_wheel_shadow_resolution_preserves_files_and_gpu_overlays(tmp_path, monkeypatch):
    monkeypatch.setattr(sys, "meta_path", list(sys.meta_path))
    utils = tmp_path / "torch/utils"
    utils.mkdir(parents=True)
    source = utils / "_debug_mode.py"
    source.write_bytes(b"LAYOUT = 'module'\n")
    digest = base64.urlsafe_b64encode(hashlib.sha256(source.read_bytes()).digest()).decode().rstrip("=")
    version = utils.parent / "version.py"
    version.write_text("__version__ = '2.11.0+cpu'")
    metadata = tmp_path / "torch-2.11.0+cpu.dist-info"
    metadata.mkdir()
    (metadata / "RECORD").write_text(f"torch/utils/_debug_mode.py,sha256={digest},{source.stat().st_size}\n")
    assert not torch_layout.recover(tmp_path)
    shadow = utils / "_debug_mode/__init__.py"
    shadow.parent.mkdir()
    shadow.write_bytes(b"LAYOUT = 'package'\n")
    assert torch_layout.recover(tmp_path)
    finder = sys.meta_path[0]
    n = len(sys.meta_path)
    assert torch_layout.recover(tmp_path) and len(sys.meta_path) == n
    assert finder.find_spec("torch.utils._debug_mode", [utils]).origin == str(source)
    assert finder.find_spec("torch.utils._debug_mode", [tmp_path / "gpu/torch/utils"]) is None
    assert finder.find_spec("torch.utils", [utils]) is None
    assert shadow.read_bytes() == b"LAYOUT = 'package'\n"
    version.write_text("__version__ = '2.15.0+cpu'")
    assert not torch_layout.recover(tmp_path)
    version.write_text("__version__ = '2.11.0+cpu'")
    source.write_bytes(b"LAYOUT = 'broken'\n")
    assert not torch_layout.recover(tmp_path)
