"""Run with resources/python/python.exe -I -B; validate the *installed* CPU graph offline."""
from importlib import import_module
from importlib.metadata import version
from pathlib import Path
import json
import os
import sys
import tempfile


def require(condition, why):
    if not condition:
        raise RuntimeError(why)


def offline(event, args):
    if event in {"socket.connect", "socket.getaddrinfo", "socket.sendto"}:
        raise RuntimeError("The bundled CPU probe cannot access the network")


def probe(scratch):
    py = Path(sys.executable).resolve().parent
    resources = py.parent
    engine = resources / "app.asar.unpacked" / "engine"
    require(sys.flags.isolated and sys.dont_write_bytecode, "Run with -I -B")
    require(sys.version_info[:2] == (3, 12) and sys.maxsize > 2**32, "Expected CPython 3.12 x64")
    require(Path(sys.prefix).resolve() == py and not list(py.glob("python*._pth")), "Unexpected Python search path")
    require(not (engine / "vendor_format").exists(), "Duplicate format runtime")
    for name in ("HF_HOME", "MPLCONFIGDIR", "NUMBA_CACHE_DIR", "TORCH_HOME", "TORCHINDUCTOR_CACHE_DIR", "XDG_CACHE_HOME", "TEMP", "TMP"):
        os.environ[name] = scratch
    os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", CUDA_VISIBLE_DEVICES="-1",
                      FUFUMIDI_MODELS_BUNDLED_DIR=str(resources / "models"),
                      OMP_NUM_THREADS="1", MKL_NUM_THREADS="1", OPENBLAS_NUM_THREADS="1")
    sys.addaudithook(offline)
    origins = {}
    for name in ("torch", "torch._dynamo", "torchvision", "torchaudio", "onnxruntime",
                 "numpy", "scipy", "soxr", "cffi", "soundfile", "mido", "pretty_midi", "librosa",
                 "muscriptor", "beat_this.inference", "amt.model", "ariautils", "piano_transcription_inference",
                 "safetensors.torch", "moduleconf", "transkun.transcribe", "yaml", "PIL",
                 "sympy", "networkx", "sklearn", "matplotlib.axes", "fontTools", "pygments",
                 "pypdf", "pypdfium2", "py7zr", "imageio_ffmpeg", "pip"):
        src = Path(import_module(name).__file__).resolve()
        require(src.is_relative_to(py), f"{name} loaded outside the bundle: {src}")
        origins[name] = str(src.relative_to(py))
    pinned = {"torch": "2.11.0+cpu", "torchvision": "0.26.0+cpu", "torchaudio": "2.11.0+cpu",
              "moduleconf": "0.1.4", "transkun": "2.0.1", "numpy": "1.26.4",
              "onnxruntime": "1.31.1", "safetensors": "0.8.0", "muscriptor": "0.3.0",
              "beat-this": "1.1.0", "piano-transcription-inference": "0.0.6",
              "aria-amt": "0.0.1", "ariautils": "0.0.1"}
    versions = {name: version(name) for name in pinned}
    require(versions == pinned, f"CPU runtime lock changed: {versions}")
    import torch
    import onnxruntime
    import imageio_ffmpeg
    require(torch.version.cuda is None and torch.version.hip is None, "GPU Torch leaked into CPU runtime")
    require("CPUExecutionProvider" in onnxruntime.get_available_providers(), "Missing ORT CPU provider")
    require(Path(imageio_ffmpeg.get_ffmpeg_exe()).resolve().is_relative_to(py), "External ffmpeg was used")
    sys.path.insert(0, str(engine))
    import engine_dettato
    model = engine_dettato._load(engine_dettato._root(), "cpu")
    require(model is not None, "Bundled Dettato failed to initialise on CPU")
    print(json.dumps({"platform": sys.platform, "python": sys.version.split()[0],
                      "versions": versions, "origins": origins, "dettato": type(model).__name__}))


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="fufumidi-cpu-probe-") as tmp:
        probe(tmp)
