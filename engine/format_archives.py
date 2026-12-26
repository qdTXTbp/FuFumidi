"""Pack, verify and safely unpack ZIP/7z, including numbered raw volumes."""
from contextlib import contextmanager
import os
from pathlib import Path
import re
import shutil
import stat
import unicodedata
import zipfile
import zlib

from format_base import (check, number, require_space, sha, progress, MIB, MAX_FILES,
                         MAX_UNPACK, ARCHIVES, ConversionError)

VOLUME = re.compile(r"^(.+\.(zip|7z))\.(\d{3})$", re.I)
INVALID = re.compile(r'[\x00-\x1f<>:"|?*]|[\u202a-\u202e\u2066-\u2069]')
RESERVED = re.compile(r"^(?:nul|aux|prn|con|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(\.|$)", re.I)


def _relative(name):
    check(isinstance(name, str) and 0 < len(name) <= 450, "archivePath")
    clean = name.replace("\\", "/").removesuffix("/")
    parts = clean.split("/")
    check(1 <= len(parts) <= 30 and all(
        0 < len(piece) <= 200 and not INVALID.search(piece) and not RESERVED.match(piece)
        and piece[-1] not in ". " and piece not in (".", "..") for piece in parts
    ), "archivePath")
    return clean


def _key(name):
    return unicodedata.normalize("NFC", name).casefold()


def _safe_members(items):
    files = {}
    seen = set()
    folders = set()
    total = 0
    for name, is_folder, size, crc in items:
        name = _relative(name)
        alias = _key(name)
        check(alias not in seen and len(seen) < MAX_FILES, "archivePath")
        seen.add(alias)
        for parent in Path(alias).parents:
            ref = parent.as_posix()
            check(ref not in files, "archivePath")
            folders.add(ref)
        if is_folder:
            folders.add(alias)
            continue
        check(alias not in folders, "archivePath")
        check(isinstance(size, int) and 0 <= size <= MAX_UNPACK, "unpackLimit")
        total += size
        check(total <= MAX_UNPACK, "unpackLimit")
        files[alias] = (name, size, crc)
    check(files, "emptyArchive")
    return files, total


def _zip_items(z):
    for item in z.infolist():
        mode = (item.external_attr >> 16) & 0xFFFF
        check(stat.S_IFMT(mode) in (0, stat.S_IFDIR, stat.S_IFREG)
              and not item.external_attr & 0x400 and item.filename == item.orig_filename, "archivePath")
        check(not item.flag_bits & 1, "encrypted")
        check(item.compress_type in (zipfile.ZIP_DEFLATED, zipfile.ZIP_STORED, zipfile.ZIP_BZIP2,
                                     zipfile.ZIP_LZMA), "unsupported")
        yield item.filename, item.is_dir(), item.file_size, item.CRC


def _seven_items(z):
    check(not z.needs_password(), "encrypted")
    for item in z.files:
        check(not item.is_symlink and not item.is_junction and not item.is_socket and
              (item.is_directory or item.is_file), "archivePath")
        yield item.filename, item.is_directory, item.uncompressed, item.crc32


@contextmanager
def entries(file, kind):
    check(kind in ARCHIVES, "unsupported")
    check(file.stat().st_size <= MAX_UNPACK + 20*MIB, "unpackLimit")
    if kind == "zip":
        with zipfile.ZipFile(file, "r") as z:
            records, size = _safe_members(_zip_items(z))
            yield z, records, size
    else:
        import py7zr
        with py7zr.SevenZipFile(file, mode="r", max_extract_size=MAX_UNPACK) as z:
            records, size = _safe_members(_seven_items(z))
            yield z, records, size


def inspect_archive(file, kind):
    with entries(file, kind) as (_, records, size):
        return dict(kind="archive", codec=kind, items=len(records), uncompressed=size,
                    sample=[item[0] for item in list(records.values())[:24]], formats=["unpack", "test"])


def _validate_tree(where, items, source=None):
    pending = items.copy()
    root = where.resolve()
    for path in where.rglob("*"):
        check(not path.is_symlink() and not path.is_junction() and
              path.resolve().is_relative_to(root), "archivePath")
        if path.is_dir():
            continue
        key = _key(path.relative_to(where).as_posix())
        check(path.is_file() and key in pending, "verify")
        _, size, crc = pending.pop(key)
        check(path.stat().st_size == size, "verify")
        if source:
            check(key in source and sha(path) == sha(source[key]), "verify")
        elif crc is not None:
            value = 0
            with path.open("rb") as stream:
                for block in iter(lambda: stream.read(MIB), b""):
                    value = zlib.crc32(block, value)
            check(value == crc, "verify")
    check(not pending and (not source or len(source) == len(items)), "verify")


def _unpack(file, where, kind, source=None, start=0, end=.95):
    with entries(file, kind) as (archive, items, size):
        require_space(where.parent, size)
        where.mkdir(exist_ok=False)
        if kind == "zip":
            count = len(items)
            for i, item in enumerate(archive.infolist()):
                path = where / _relative(item.filename)
                if item.is_dir():
                    path.mkdir(exist_ok=True, parents=True)
                    continue
                path.parent.mkdir(exist_ok=True, parents=True)
                with archive.open(item) as reader, path.open("xb") as output:
                    shutil.copyfileobj(reader, output, MIB)
                if count < 300 or i % 32 == 0:
                    progress(start + (end-start)*.75*(i+1)/len(archive.infolist()))
        else:
            archive.extractall(path=where, enable_symlink=False)
        _validate_tree(where, items, source)
        progress(end)
        return len(items), size


def _make_archive(inputs, dest, fmt, p):
    check(1 <= len(inputs) <= MAX_FILES, "tooMany")
    size = sum(f.stat().st_size for f in inputs)
    check(size <= MAX_UNPACK, "unpackLimit")
    require_space(dest, size*2 + 20*MIB)
    level = number(p.get("level"), 0, 9, 5, integer=True)
    files = {}
    for f in inputs:
        name = _relative(f.name)
        idx = 1
        while _key(name) in files:
            idx += 1
            name = _relative("%s (%d)%s" % (f.stem, idx, f.suffix))
        files[_key(name)] = (name, f)
    target = dest/("result." + fmt)
    if fmt == "zip":
        writer = zipfile.ZipFile(target, "x", compression=zipfile.ZIP_DEFLATED if level else
                                 zipfile.ZIP_STORED, compresslevel=level if level else None)
    else:
        import py7zr
        # Limit dictionaries for small-memory machines.
        writer = py7zr.SevenZipFile(target, "x", filters=[{"id": py7zr.FILTER_LZMA2, "preset": min(level, 6)}])
    with writer:
        for i, (name, f) in enumerate(files.values()):
            writer.write(f, arcname=name)
            progress(.50*(i+1)/len(files))
    verify = dest/"verify"
    _unpack(target, verify, fmt, {key: x[1] for key, x in files.items()}, .50, .85)
    shutil.rmtree(verify)
    volume = number(p.get("volumeMB"), 0, 2048, 0, integer=True)*MIB
    if volume == 0 or target.stat().st_size <= volume:
        return [(target, "")], []
    check(target.stat().st_size <= volume*999, "tooMany")
    results = []
    with target.open("rb") as data:
        while data.tell() < target.stat().st_size:
            suffix = ".%03d" % (len(results)+1)
            volume_path = target.with_name(target.name + suffix)
            with volume_path.open("xb") as segment:
                left = volume
                while left:
                    part = data.read(min(left, MIB))
                    if not part:
                        break
                    segment.write(part)
                    left -= len(part)
            results.append((volume_path, ""))
    import hashlib
    digest = hashlib.sha256()
    for output, _ in results:
        with output.open("rb") as f:
            for chunk in iter(lambda: f.read(MIB), b""):
                digest.update(chunk)
    check(digest.hexdigest() == sha(target), "verify")
    target.unlink()
    return results, []


def _join(inputs, dest):
    ordered = {}
    group = None
    fmt = None
    for file in inputs:
        match = VOLUME.fullmatch(file.name)
        check(match and (group is None or group == _key(match[1])), "volumeOrder")
        group, fmt = _key(match[1]), match[2].lower()
        idx = int(match[3])
        check(idx > 0 and idx not in ordered, "volumeOrder")
        ordered[idx] = file
    check(sorted(ordered) == list(range(1, len(ordered)+1)), "volumeOrder")
    size = sum(f.stat().st_size for f in inputs)
    check(size <= MAX_UNPACK + 20*MIB, "unpackLimit")
    require_space(dest, size)
    out = dest / ("combined." + fmt)
    with out.open("xb") as stream:
        for idx in sorted(ordered):
            with ordered[idx].open("rb") as src:
                shutil.copyfileobj(src, stream, MIB)
    return out, fmt


def convert(inputs, dest, fmt, p, kind=None):
    if fmt in ARCHIVES:
        return _make_archive(inputs, dest, fmt, p)
    check(fmt in ("unpack", "test"), "invalid")
    if kind == "volume":
        file, kind = _join(inputs, dest)
    else:
        check(len(inputs) == 1, "invalid")
        file = inputs[0]
    folder = dest / "files"
    _unpack(file, folder, kind)
    if fmt == "test":
        shutil.rmtree(folder)
        return [], []
    return [(folder, "")], []
