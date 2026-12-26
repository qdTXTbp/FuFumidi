"""Assemble a Windows inference ZIP without unpacking another copy of PyTorch."""
import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile

LIMIT = 64 * 1024 ** 2
DML = 'onnxruntime_directml-1.24.4-cp312-cp312-win_amd64.whl'
HASH = {
    'torch-2.11.0+cu126-cp312-cp312-win_amd64.whl': '1b7d728ddcf84b12f64ca10ec5f6ce91dd9edcc5e62ed5f0a7260ca00f029e8b',
    'torchaudio-2.11.0+cu126-cp312-cp312-win_amd64.whl': 'ca5b7815c6952c79c65dce9a78eb96be8b73a8b291f82ca473812a910cdc9fbc',
    'torchvision-0.26.0+cu126-cp312-cp312-win_amd64.whl': '10cc643e8c01634728e4f96b725a6096ea8cec423f2b8ba234ad139947b2ae17',
    DML: 'f2ecb68b7b7b259d2ef3112ae760149f9b5a1e7c0fbb73d539da6250a648a614',
    'torch-2.11.0+cu128-cp312-cp312-win_amd64.whl': '7c78215c3af4f62e63f2b2e360f1722fc719b0853c7ac22666483d9810613a4c',
    'torchaudio-2.11.0+cu128-cp312-cp312-win_amd64.whl': 'e0203d44b6dcf4c59f2ce38f997616e663b2a23a9e0b20ebb90ea0c787b5e86a',
    'torchvision-0.26.0+cu128-cp312-cp312-win_amd64.whl': '8c0d1c4fbb2c9a4d5d41d0aaa87da20e525bcb2a154ce405725b0be59456804b',
    'onnxruntime_gpu-1.26.0-cp312-cp312-win_amd64.whl': '5f49c44689894650990e4c8a857d2edafc276fbd79bba57ceb224bd18d25d491',
}


def digest(file):
    with file.open('rb') as src:
        return hashlib.file_digest(src, 'sha256').hexdigest()


def obtain(name, args):
    file = args.cache / name
    if not file.is_file() and not args.offline:
        index = 'https://download.pytorch.org/whl/' + name.split('+')[1].split('-')[0] if '+cu' in name else 'https://pypi.org/simple'
        pkg, version = name.split('-')[:2]
        subprocess.run([sys.executable, '-I', '-B', '-m', 'pip', '--isolated', 'download', '--no-deps',
                        '--only-binary=:all:', '--disable-pip-version-check', '--no-cache-dir',
                        '--index-url', index, '-d', str(args.cache), pkg + '==' + version], check=True)
    if not file.is_file() or digest(file) != HASH[name]:
        raise ValueError('Missing or unverified wheel ' + name)
    return file


def include(name):
    parts = PurePosixPath(name).parts
    if not parts or '..' in parts or '\\' in name or ':' in name or name.startswith('/'):
        raise ValueError(name)
    if 'license' in name.lower() or 'notice' in name.lower():
        return True
    # Keep native libraries and operator registrations, including audio codecs.
    return not (name.startswith(('torch/include/', 'torch/test/', 'torch/share/cmake/',
                                 'onnxruntime/datasets/', 'onnxruntime/tools/', 'onnxruntime/transformers/'))
                or name.endswith(('.pdb', '.lib', '.pyc', '.exp')) or '__pycache__' in parts)


def assemble(file, sources, args):
    seen = set()

    def write(name, source):
        if not include(name):
            return
        if name.lower() in seen:
            raise ValueError('Duplicate member ' + name)
        seen.add(name.lower())
        entry = zipfile.ZipInfo('site-packages/' + name)
        entry.compress_type = zipfile.ZIP_DEFLATED
        with source.open('rb') if isinstance(source, Path) else source as data:
            with archive.open(entry, 'w') as dest:
                shutil.copyfileobj(data, dest, 1024 ** 2)

    with zipfile.ZipFile(file, 'x', allowZip64=True) as archive:
        if args.site:
            for path in sorted(args.site.rglob('*')):
                if path.is_symlink() or path.is_junction():
                    raise ValueError('Unexpected link ' + path.name)
                if path.is_file():
                    write(path.relative_to(args.site).as_posix(), path)
        for wheel in sources:
            with zipfile.ZipFile(wheel) as src:
                for member in src.infolist():
                    if member.is_dir():
                        continue
                    name = re.sub(r'^[^/]+\.data/(purelib|platlib)/', '', member.filename)
                    if '.data/' in name:
                        raise ValueError('Unexpected wheel data ' + name)
                    with src.open(member) as stream:
                        write(name, stream)
        if 'onnxruntime/capi/onnxruntime.dll' not in seen:
            raise ValueError('Missing ONNX Runtime')
        if args.kind != 'dml':
            for lib in ('torch', 'torchaudio', 'torchvision'):
                if lib + '/__init__.py' not in seen:
                    raise ValueError('Missing ' + lib)
        if args.kind.startswith('cuda') and 'torch/lib/torch_cuda.dll' not in seen:
            raise ValueError('Missing CUDA')
        if args.kind == 'xpu' and 'torch/lib/torch_xpu.dll' not in seen:
            raise ValueError('Missing XPU')
        if args.kind != 'cuda' and 'onnxruntime/capi/directml.dll' not in seen:
            raise ValueError('Missing DirectML')
        archive.writestr('gpu-package.json', json.dumps({
            'kind': args.kind.split('-')[0], 'track': 'cu126' if args.kind == 'cuda-legacy' else 'cu128' if args.kind == 'cuda' else '', 'format': 1, 'build': '772', 'python': '3.12', 'platform': 'win_amd64',
            'wheels': {src.name: HASH[src.name] for src in sources},
        }, indent=2))
    with zipfile.ZipFile(file) as archive:
        broken = archive.testzip()
        if broken:
            raise ValueError('Failed CRC ' + broken)
    print('CRC checked', len(seen), 'members', file.stat().st_size, 'bytes', flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('kind', choices=['cuda', 'cuda-legacy', 'dml', 'xpu'])
    parser.add_argument('--cache', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--site', type=Path)
    parser.add_argument('--offline', action='store_true')
    args = parser.parse_args()
    if sys.version_info[:2] != (3, 12) or sys.platform != 'win32':
        parser.error('Use CPython 3.12 on Windows')
    if bool(args.site) != (args.kind == 'xpu'):
        parser.error('Only XPU requires a prepared --site')
    args.out.mkdir(parents=True, exist_ok=True)
    args.cache.mkdir(parents=True, exist_ok=True)
    name = 'fufumidi-gpu-' + args.kind + '-772.zip'
    if any(args.out.glob(name + '*')):
        parser.error('Use a fresh output directory')
    if args.kind == 'cuda':
        needed = [k for k in HASH if '+cu128' in k or k.startswith('onnxruntime_gpu-')]
    elif args.kind == 'cuda-legacy':
        needed = [k for k in HASH if '+cu126' in k or k == DML]
    else:
        needed = [DML]
    sources = [obtain(k, args) for k in needed]
    with tempfile.TemporaryDirectory(dir=args.out) as stage:
        file = Path(stage) / name
        assemble(file, sources, args)
        parts = []
        if file.stat().st_size > LIMIT:
            with file.open('rb') as src:
                while src.tell() < file.stat().st_size:
                    part = file.with_suffix('.zip.%03d' % (len(parts)+1))
                    with part.open('xb') as dest:
                        for _ in range(LIMIT // 1048576):
                            buf = src.read(1048576)
                            if not buf:
                                break
                            dest.write(buf)
                    parts.append(part)
        else:
            parts = [file]
        checks = ''.join(digest(p) + '  ' + p.name + '\n' for p in parts)
        for part in parts:
            part.rename(args.out / part.name)
        (args.out / (name + '.sha256')).write_text(checks, encoding='ascii')
        print(checks)


if __name__ == '__main__':
    main()
