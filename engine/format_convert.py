"""Single-job, local conversion bridge. File paths are resolved by the privileged process."""
import json
from pathlib import Path
import re
import sys
import zipfile

from format_base import (check, emit, sha, progress, MAX_FILES, MIB, ARCHIVES, IMAGES, AUDIO, VIDEO,
                         ConversionError, option)


def detect(file):
    from format_archives import VOLUME
    name = file.name.lower()
    if VOLUME.fullmatch(name):
        return "volume", None
    with file.open("rb") as f:
        prefix = f.read(2048)
    if prefix.startswith(b"%PDF-") or b"%PDF-" in prefix[:1024] and name.endswith((".pdf", ".caj")):
        return "pdf", None
    if name.endswith(".caj"):
        raise ConversionError("caj")
    if prefix.startswith(b"MThd"):
        return "midi", None
    if prefix.startswith(b"7z\xbc\xaf\x27\x1c"):
        return "archive", "7z"
    if prefix.startswith(b"PK") and zipfile.is_zipfile(file):
        from format_office import detect as detect_office
        kind = detect_office(file)
        if kind:
            return "office", kind
        return "archive", "zip"
    if prefix.startswith((b"\x89PNG", b"\xff\xd8\xff", b"GIF87a", b"GIF89a", b"BM",
                          b"II*\0", b"MM\0*", b"\0\0\1\0")) or prefix[8:12] in (b"WEBP", b"avif"):
        return "image", None
    if name.endswith((".srt", ".vtt", ".ass")):
        return "subtitle", file.suffix[1:].lower()
    return "av", None


def inspect_file(file, page=1):
    kind, codec = detect(file)
    if kind == "volume":
        return dict(kind=kind, formats=["unpack", "test"])
    if kind == "archive":
        from format_archives import inspect_archive
        return inspect_archive(file, codec)
    if kind == "office":
        from format_office import inspect_office
        return inspect_office(file, codec)
    if kind == "pdf":
        from format_pages import inspect_pdf
        return inspect_pdf(file, page)
    if kind == "image":
        from format_pages import inspect_image
        return inspect_image(file)
    if kind == "av":
        from format_av import media
        return media(file, poster=True)
    return dict(kind=kind, codec=codec, formats=[])


def _outputs(dest, items):
    results = []
    check(len(items) <= MAX_FILES, "tooMany")
    for file, suffix in items:
        check(file.parent == dest and not file.is_symlink(), "verify")
        if file.is_dir():
            files = [x for x in file.rglob("*") if x.is_file()]
            results.append(dict(name=file.name, folder=True, suffix=suffix, files=len(files),
                                size=sum(x.stat().st_size for x in files)))
        else:
            check(file.is_file() and file.stat().st_size > 0, "verify")
            results.append(dict(name=file.name, size=file.stat().st_size, suffix=suffix, sha256=sha(file)))
    return results


def dispatch(request):
    check(isinstance(request, dict), "invalid")
    op = request.get("op")
    if op == "verifyOffice":
        from format_pages import verify_pdf
        dest = Path(request["dest"])
        target = dest / "result.pdf"
        return dict(files=_outputs(dest, [(target, "")]), pages=verify_pdf(target))
    paths = request.get("paths")
    check(isinstance(paths, list) and 1 <= len(paths) <= MAX_FILES, "tooMany")
    inputs = [Path(path) for path in paths]
    check(all(f.is_file() and f.is_absolute() for f in inputs), "missing")
    if op == "inspect":
        check(len(inputs) == 1, "invalid")
        return dict(info=inspect_file(inputs[0], request.get("page", 1)))
    check(op == "run", "invalid")
    dest = Path(request["dest"])
    check(dest.is_dir() and not any(dest.iterdir()), "invalid")
    fmt = request.get("format")
    check(fmt in (*ARCHIVES, *IMAGES, *AUDIO, *VIDEO, "pdf", "images", "txt", "test", "unpack"), "unsupported")
    params = request.get("params", {})
    check(isinstance(params, dict), "invalid")
    progress(.005)
    if fmt in ARCHIVES:
        kind, codec = "archive", fmt
    else:
        kind, codec = detect(inputs[0])
    if kind in ("archive", "volume"):
        from format_archives import convert
        items, messages = convert(inputs, dest, fmt, params, "volume" if kind == "volume" else codec)
    elif kind == "image":
        from format_pages import convert_image
        items, messages = convert_image(inputs, dest, fmt, params)
    elif kind == "pdf":
        from format_pages import convert_pdf
        items, messages = convert_pdf(inputs, dest, fmt, params)
    elif kind == "office":
        from format_office import prepare
        check(len(inputs) == 1 and fmt == "pdf", "invalid")
        return dict(print=True, warnings=prepare(inputs[0], dest, codec))
    elif kind == "av":
        from format_av import convert
        items, messages = convert(inputs, dest, fmt, params)
    else:
        raise ConversionError("unsupported")
    return dict(files=_outputs(dest, items), warnings=list(dict.fromkeys(messages)))


if __name__ == "__main__":
    try:
        body = sys.stdin.buffer.read(1024*1024 + 1)
        check(len(body) <= MIB, "tooLarge")
        emit(dict(ok=True, **dispatch(json.loads(body.decode("utf8")))))
    except ConversionError as exc:
        emit(dict(ok=False, error=exc.code, detail=str(exc)[:400]))
    except ImportError as exc:
        emit(dict(ok=False, error="missingRuntime", detail=str(exc)[:160]))
    except PermissionError:
        emit(dict(ok=False, error="permission"))
    except Exception as exc:
        emit(dict(ok=False, error="invalidFile", detail=type(exc).__name__ + " " + str(exc)[:300]))
