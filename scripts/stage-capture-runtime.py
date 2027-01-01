"""Bundle a pinned WASAPI backend with the engine, also for updates retaining Python."""
import hashlib
import io
import json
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
    expected = json.loads((root / "scripts" / "vendor-capture-lock.json").read_text(encoding="utf-8"))
    if set(expected) != set(PARTS) | {"PORTAUDIO-LICENSE.txt"}:
        sys.exit("Capture inventory differs from the pinned wheel")
    # An intact pinned staging tree needs no network access, even on a clean
    # machine without a pip cache. Never trust a matching filename alone.
    if target.exists():
        present = set()
        for path in target.rglob("*"):
            if path.resolve() != path:
                sys.exit("Unexpected link in capture staging directory")
            if path.is_file():
                rel = path.relative_to(target).as_posix()
                if expected.get(rel) != hashlib.sha256(path.read_bytes()).hexdigest():
                    sys.exit("Unverified capture runtime file: " + rel)
                present.add(rel)
        if present == set(expected):
            print("Verified pinned capture backend offline")
            return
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
    if {name: hashlib.sha256(data).hexdigest() for name, data in payload.items()} != expected:
        sys.exit("Capture payload did not match the release lock")
    for name, content in payload.items():
        path = target / name
        if not path.exists():
            path.parent.mkdir(exist_ok=True, parents=True)
            with path.open("xb") as f:
                f.write(content)


if __name__ == "__main__":
    stage()
