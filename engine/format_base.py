"""Shared, bounded primitives for the offline file converter."""
import base64
import hashlib
import io
import json
import math
from pathlib import Path
import shutil
import sys

MIB = 2**20
MAX_FILES = 4096
MAX_UNPACK = 2 * 1024 * MIB
MAX_PIXELS = 64_000_000
AUDIO = ("wav", "flac", "mp3", "aac", "m4a", "ogg", "opus")
VIDEO = ("mp4", "mkv", "mov", "webm", "avi")
IMAGES = ("png", "jpg", "webp", "bmp", "gif")
ARCHIVES = ("zip", "7z")


class ConversionError(ValueError):
    def __init__(self, code, message=""):
        super().__init__(message)
        self.code = code


def check(value, code="unsupported", detail=""):
    if not value:
        raise ConversionError(code, detail)
    return value


def number(v, low, high, default=0, *, integer=False):
    x = default if v in ("", None) else v
    check(isinstance(x, (int, float)) and not isinstance(x, bool)
          and math.isfinite(x) and low <= x <= high, "invalid")
    if integer:
        check(int(x) == x, "invalid")
        return int(x)
    return x


def option(value, allowed, default):
    if value in ("", None):
        return default
    return check(value in allowed, "invalid") and value


def emit(data):
    sys.stdout.write("###FORMAT " + json.dumps(data, ensure_ascii=True, allow_nan=False) + "\n")
    sys.stdout.flush()


def progress(fraction):
    emit({"progress": round(min(1, max(0, fraction)), 5)})


def require_space(where, estimate):
    check(0 <= estimate and shutil.disk_usage(where).free > estimate + 64 * MIB, "space")


def sha(file):
    with Path(file).open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def preview(image):
    from PIL import Image
    image.thumbnail((800, 440), Image.Resampling.LANCZOS)
    out = io.BytesIO()
    if "A" in image.getbands() or "transparency" in image.info:
        image = image.convert("RGBA")
        bg = Image.new("RGB", image.size, (244, 241, 233))
        bg.paste(image, mask=image.getchannel("A"))
        image = bg
    image.convert("RGB").save(out, "JPEG", quality=80)
    return base64.b64encode(out.getvalue()).decode("ascii")


def select_pages(expression, count, limit=2000):
    """Return one-based numbers in user order. Preserve descending ranges."""
    import re
    check(isinstance(expression, str) and len(expression) <= 12000, "range")
    expr = expression.strip().replace("，", ",").replace("–", "-")
    if not expr:
        check(0 < count <= limit, "pageLimit")
        return list(range(1, count + 1))
    selected = {}
    for part in expr.split(","):
        m = re.fullmatch(r"\s*(\d{1,6})(?:\s*-\s*(\d{1,6}))?\s*", part)
        check(m, "range")
        a = int(m[1])
        b = int(m[2] or m[1])
        check(1 <= min(a, b) <= max(a, b) <= count and abs(b-a) < limit, "range")
        step = 1 if b >= a else -1
        for pg in range(a, b + step, step):
            selected[pg] = True
            check(len(selected) <= limit, "pageLimit")
    return list(selected)
