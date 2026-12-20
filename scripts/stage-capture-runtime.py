"""Bundle a pinned WASAPI backend with the engine, also for updates retaining Python."""
import hashlib
import io
import os
from pathlib import Path
import sys
from urllib.request import urlopen
from zipfile import ZipFile

URL = ("https://files.pythonhosted.org/packages/66/c7/16123d054aef6d445176c9122bfbe73c11087589b2413cab22aff5a7839a/"
       "sounddevice-0.5.3-py3-none-win_amd64.whl")
SHA = "f55ad20082efc2bdec06928e974fbcae07bc6c405409ae1334cefe7d377eb687"
PARTS = (
    "sounddevice.py", "_sounddevice.py", "_sounddevice_data/__init__.py",
    "_sounddevice_data/portaudio-binaries/libportaudio64bit.dll",
    "_sounddevice_data/portaudio-binaries/README.md",
    "sounddevice-0.5.3.dist-info/licenses/LICENSE",
)


def stage():
    root = Path(__file__).resolve().parents[1]
    target = root / "engine" / "vendor_capture"
    if target.resolve() != target:
        sys.exit("Refusing a linked capture staging directory")
    cache = os.getenv("FUFUMIDI_CAPTURE_WHEEL")
    if cache:
        data = Path(cache).read_bytes()
    else:
        with urlopen(URL, timeout=90) as r:
            data = r.read(4 * 1024 * 1024)
    if hashlib.sha256(data).hexdigest() != SHA:
        sys.exit("Unexpected sounddevice wheel digest")
    with ZipFile(io.BytesIO(data)) as archive:
        payload = {name: archive.read(name) for name in PARTS}
    payload["PORTAUDIO-LICENSE.txt"] = (root / "scripts" / "portaudio-license.txt").read_bytes()
    if target.exists():
        for path in target.rglob("*"):
            if path.resolve() != path:
                sys.exit("Unexpected link in capture staging directory")
            if path.is_dir():
                continue
            if payload.get(path.relative_to(target).as_posix()) != path.read_bytes():
                sys.exit("Capture staging has unexpected content. Use a fresh build directory.")
    for name, content in payload.items():
        path = target / name
        if not path.exists():
            path.parent.mkdir(exist_ok=True, parents=True)
            with path.open("xb") as f:
                f.write(content)


if __name__ == "__main__":
    stage()
