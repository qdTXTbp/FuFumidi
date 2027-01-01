"""Stage an allow-listed Windows CUDA runtime, without importing target code.

The parent process supplies pins from the packaged manifest, not the old
installation. RECORD itself must match the pin before any old file is trusted.
All writes are to an empty, per-job site, never to the active package.
"""
import base64
import csv
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import stat
import sys
import zipfile

CHUNK = 1024 * 1024


def checked_path(name):
    parts = name.split('/')
    if not parts or any(not p or p in ('.', '..') or ':' in p or '\\' in p
                        or p.rstrip(' .') != p or '\x00' in p for p in parts):
        raise ValueError("非法依赖路径")
    if '.data/' in name:
        raise ValueError("不支持的 wheel 目录")
    return Path(*parts)


def needed(name):
    if any(k in name.lower() for k in ('license', 'notice')):
        return True
    return not (name.startswith(('torch/include/', 'torch/test/', 'torch/share/cmake/',
                                 'onnxruntime/datasets/', 'onnxruntime/tools/', 'onnxruntime/transformers/'))
                or name.endswith(('.pdb', '.lib', '.pyc', '.exp')) or '__pycache__' in name.split('/'))


def is_link(path):
    return path.is_symlink() or (hasattr(path, 'is_junction') and path.is_junction())


def old_file(root, rel):
    item = root / rel
    if is_link(root) or not item.is_file() or is_link(item) or not item.resolve().is_relative_to(root.resolve()):
        raise ValueError("组件文件不存在或为链接")
    return item


def records(raw, wheel):
    if hashlib.sha256(raw).hexdigest() != wheel['recordSha256']:
        raise ValueError("依赖索引校验失败")
    seen = set()
    total = 0
    for name, digest, size in csv.reader(io.StringIO(raw.decode('utf-8'))):
        # torchvision's Windows RECORD uses '\' while the ZIP uses '/'.
        name = name.replace('\\', '/')
        if not needed(name):
            continue
        rel = checked_path(name)
        key = name.casefold()
        if key in seen:
            raise ValueError("重复的依赖文件")
        seen.add(key)
        if name == wheel['record']:
            digest, size = wheel['recordSha256'], len(raw)
        else:
            if not digest.startswith('sha256='):
                raise ValueError("缺少依赖文件校验值")
            digest = base64.urlsafe_b64decode(digest[7:] + '==').hex()
        total += int(size)
        if int(size) < 0 or total > wheel['expanded']:
            raise ValueError("依赖大小超过清单")
        yield rel, digest, int(size)
    if total != wheel['expanded'] or wheel['record'].casefold() not in seen:
        raise ValueError("依赖清单不完整")


def reuse(old, target, wheel):
    """Copy and hash in one pass. Never link a writable active runtime."""
    created = []
    try:
        record = old_file(old, checked_path(wheel['record']))
        if record.stat().st_size > 8 * CHUNK:
            return False
        for rel, expected, size in records(record.read_bytes(), wheel):
            file = old_file(old, rel)
            if file.stat().st_size != size:
                raise ValueError("依赖长度不匹配")
            dest = target / rel
            dest.parent.mkdir(parents=True, exist_ok=True)
            h = hashlib.sha256()
            with file.open('rb') as src, dest.open('xb') as out:
                created.append(dest)
                while block := src.read(CHUNK):
                    h.update(block)
                    out.write(block)
            if h.hexdigest() != expected:
                raise ValueError("依赖校验失败")
        return True
    except (OSError, ValueError) as error:
        if isinstance(error, OSError) and error.errno not in (2, 13):
            raise
        for dest in reversed(created):
            dest.unlink()
        return False


def unpack(source, target, wheel):
    if source.stat().st_size != wheel['size'] or is_link(source):
        raise ValueError("依赖包大小或路径错误")
    with source.open('rb') as file:
        if hashlib.file_digest(file, 'sha256').hexdigest() != wheel['sha256']:
            raise ValueError("依赖包 SHA-256 校验失败")
        file.seek(0)
        with zipfile.ZipFile(file) as archive:
            indexed = archive.getinfo(wheel['record'])
            if indexed.file_size > 8 * CHUNK:
                raise ValueError("依赖索引过大")
            if not wheel.get('recordSha256'):
                # A whole archive pin is mandatory even without a reuse pin.
                wheel = dict(wheel, recordSha256=hashlib.sha256(archive.read(indexed)).hexdigest())
            for rel, _, size in records(archive.read(indexed), wheel):
                info = archive.getinfo(rel.as_posix())
                if info.file_size != size or stat.S_ISLNK(info.external_attr >> 16):
                    raise ValueError("依赖内容错误")
                dest = target / rel
                dest.parent.mkdir(parents=True, exist_ok=True)
                with archive.open(info) as src, dest.open('xb') as out:
                    shutil.copyfileobj(src, out, CHUNK)


def absolute(path):
    p = os.path.abspath(path)
    if os.name == 'nt' and p[1:3] == ':\\':
        p = '\\\\?\\' + p
    return Path(p)


def main():
    action, job, directory = sys.argv[1:]
    root = absolute(job)
    info = json.loads((root / 'components.json').read_text(encoding='utf-8'))
    target = root / 'site-packages'
    if action == 'prepare':
        target.mkdir()
        pending = []
        for wheel in info:
            if not wheel.get('recordSha256') or not reuse(absolute(directory), target, wheel):
                pending.append(wheel['name'])
        print(json.dumps(pending))
    elif action == 'unpack':
        src = absolute(directory)
        entry = next(w for w in info if w['name'] == src.name)
        unpack(src, target, entry)
    else:
        raise ValueError('未知操作')


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, zipfile.BadZipFile) as exc:
        print(exc.strerror if isinstance(exc, OSError) else str(exc), file=sys.stderr)
        sys.exit(1)
