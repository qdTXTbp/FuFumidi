"""Budget against local VRAM when WDDM reports more room to PyTorch."""
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import engine_gpu as gpu
import engine_memory as mem


UID = "12345678-1234-1234-1234-123456789abc"
OTHER = "32145678-abcd-1234-1234-123456789abc"
ROW = f"GPU-{UID}, NVIDIA RTX, 11945, 7346"
ROWS = f"GPU-{OTHER}, NVIDIA RTX, 11945, 11306\n" + ROW


def test_select_actual_adapter_without_guessing():
    info = SimpleNamespace(name="NVIDIA RTX", uuid=UID.upper())
    assert gpu._adapter_free(info, 12199, ROWS) == 7346
    assert gpu._adapter_free(info, 12199, ROW.replace(UID, OTHER)) is None
    assert gpu._adapter_free(info, 4096, ROW) is None
    del info.uuid
    assert gpu._adapter_free(info, 12199, ROWS) is None
    assert gpu._adapter_free(info, 12199, ROW) == 7346
    assert gpu._adapter_free(info, 12199, ROW.replace("RTX", "other")) is None
    for value in ("N/A", "-1", "11946", "12.5"):
        assert gpu._adapter_free(info, 12199, ROW.replace("7346", value)) is None


@pytest.mark.parametrize("result, expected", [(ROWS, 7346), ("", 10956), (ROW.replace("7346", "11880"), 10956),
                                               (OSError("missing"), 10956),
                                               (subprocess.TimeoutExpired("smi", 1), 10956)])
def test_admission_preserves_reserve_and_worker_choice(monkeypatch, result, expected):
    api = SimpleNamespace(get_device_properties=lambda _: SimpleNamespace(uuid=UID),
                          mem_get_info=lambda _: (10956*mem.MIB, 12199*mem.MIB))
    def run(cmd, **options):
        assert options["timeout"] <= 1 and cmd[0] == "test-smi"
        if isinstance(result, BaseException):
            raise result
        return SimpleNamespace(stdout=result, returncode=0)
    monkeypatch.setattr(gpu, "os", SimpleNamespace(name="nt"))
    monkeypatch.setattr(gpu, "subprocess", SimpleNamespace(run=run, SubprocessError=subprocess.SubprocessError))
    monkeypatch.setattr(gpu, "_smi_path", lambda: "test-smi")
    monkeypatch.setattr(gpu, "detect", lambda: {"device": "cuda"})
    monkeypatch.setitem(sys.modules, "torch", SimpleNamespace(cuda=api))
    monkeypatch.delenv("FUFUMIDI_DISABLE_GPU", raising=False)
    h = mem.begin("quality", "auto")
    try:
        assert mem.current().free == expected
        assert mem.current().cap == expected - 2560
        assert mem.safe_device("cuda") == "cuda"
    finally:
        mem.end(h)
