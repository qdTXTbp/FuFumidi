#!/usr/bin/env node
// Windows AMD ROCm 7.2, CPython 3.12. Source and file sizes:
// https://repo.radeon.com/rocm/windows/rocm-rel-7.2/
// Usage: node scripts/build-gpu-package-rocm.js
// PY312, SEVENZIP, ROCM_WHEELS, GPU_PACKAGE_OUT and PART_SIZE override defaults.
// ROCM_LEGACY optionally points to the two pinned gpu-v2 .part files.
// DML_WHEEL points to the predownloaded ONNX DirectML wheel, if available.
// SKIP_DOWNLOAD=1 uses a complete offline cache. SKIP_ZIP=1 checks inputs only.
// No pip install or mutable staging tree. Generic dependencies come from the base runtime.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const repo = path.resolve(__dirname, '..');
const wheels = path.resolve(process.env.ROCM_WHEELS || path.join(repo, '_artifacts', 'rocm-wheels'));
const output = path.resolve(process.env.GPU_PACKAGE_OUT || path.join(repo, '_artifacts', 'gpu-package-out'));
const python = process.env.PY312 || 'python';
const partSize = Number(process.env.PART_SIZE || 67108864);
const base = 'https://repo.radeon.com/rocm/windows/rocm-rel-7.2/';
const inputs = new Map([
  ['rocm_sdk_core-7.2.0.dev0-py3-none-win_amd64.whl', 636833391],
  ['rocm_sdk_libraries_custom-7.2.0.dev0-py3-none-win_amd64.whl', 492439790],
  ['torch-2.9.1+rocmsdk20260116-cp312-cp312-win_amd64.whl', 821176252],
  ['torchaudio-2.9.1+rocmsdk20260116-cp312-cp312-win_amd64.whl', 514784],
  ['torchvision-0.24.1+rocmsdk20260116-cp312-cp312-win_amd64.whl', 1863238],
  ['rocm-7.2.0.dev0.tar.gz', 15865],
]);

function run(command, args, stdin) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: repo, windowsHide: true, stdio: ['pipe', 'inherit', 'inherit'] });
    child.on('error', reject);
    child.stdin.on('error', reject);
    child.on('close', code => code === 0 ? resolve() : reject(new Error(command + ' exit code ' + code)));
    child.stdin.end(stdin);
  });
}

const dmlName = 'onnxruntime_directml-1.24.4-cp312-cp312-win_amd64.whl';
const dmlUrl = 'https://files.pythonhosted.org/packages/88/ea/33814eb0ec96775eda4c1d30b0d86e91d7d2cd0d84c66d3915aef0e06fa3/' + dmlName;
const dmlWheel = path.resolve(process.env.DML_WHEEL || path.join(wheels, dmlName));

async function prepare([name, size]) {
  const file = path.join(wheels, name);
  if (!fs.existsSync(file) && !process.env.SKIP_DOWNLOAD) {
    const tmp = file + '.partial';
    if (!fs.existsSync(tmp) || fs.statSync(tmp).size !== size) {
      await run('curl.exe', ['--fail', '--silent', '--show-error', '--location', '--proto', '=https',
        '--retry', '5', '--retry-all-errors', '--connect-timeout', '20', '--speed-limit', '4096',
        '--speed-time', '90', '--continue-at', '-', '--output', tmp, name === dmlName ? dmlUrl : base + encodeURIComponent(name)]);
    }
    if (fs.statSync(tmp).size !== size) throw new Error('Incomplete download: ' + name);
    fs.renameSync(tmp, file);
  }
  if (!fs.existsSync(file) || fs.statSync(file).size !== size) {
    throw new Error('Missing or truncated input: ' + name);
  }
}

async function main() {
  if (!Number.isSafeInteger(partSize) || partSize < 4194304 || partSize > 2000000000) {
    throw new Error('PART_SIZE must be between 4 MiB and 2,000,000,000 bytes');
  }
  await run(python, ['-I', '-B', '-c', 'import sys; sys.exit(0 if sys.version_info[:2] == (3, 12) else "Set PY312 to a Python 3.12 executable")']);
  fs.mkdirSync(output, { recursive: true });
  fs.mkdirSync(wheels, { recursive: true });
  if (!process.env.SKIP_ZIP && fs.readdirSync(output).some(name => /^fufumidi-gpu-rocm-710\.zip(?:\.|$)/i.test(name))) {
    throw new Error('Choose a separate GPU_PACKAGE_OUT to preserve existing volumes');
  }
  if (process.env.ROCM_LEGACY) inputs.clear();
  const jobs = [...inputs];
  if (!process.env.DML_WHEEL) jobs.push([dmlName, 25111930]);
  const statuses = await Promise.allSettled(jobs.map(prepare));
  for (const result of statuses) if (result.status === 'rejected') throw result.reason;
  await run(python, ['-I', '-B', '-', wheels, output, String(partSize), dmlWheel, ...inputs.keys()], pack);
}

const pack = String.raw`"""Build one ZIP stream, splitting at byte boundaries used by gpu:importLocal."""
import hashlib
import json
from pathlib import Path, PurePosixPath
import os
import shutil
import stat
import sys
import tarfile
import tempfile
import zipfile

wheel_dir, output = map(Path, sys.argv[1:3])
part_size = int(sys.argv[3])

import bisect
import contextlib
import copy
import struct

dml = Path(sys.argv[4])
names = sys.argv[5:]
legacy = os.getenv('ROCM_LEGACY')
legacy_digests = {
    'fufumidi-gpu-rocm.part1': '49840326ccaa5b3279c925515f92afd0e4f4ef6318ad19924ff9fc831dc6f0c6',
    'fufumidi-gpu-rocm.part2': '1f29040b5a1ccd02bc2afcd641585fa8f379205faad0cbe337b35282d89055d6',
}


class LegacyParts:
    def __init__(self, streams):
        self.streams = streams
        self.pos = self.size = 0
        self.offsets = []
        for stream in streams:
            self.offsets.append(self.size)
            self.size += stream.seek(0, 2)

    def tell(self):
        return self.pos

    def seekable(self):
        return True

    def seek(self, offset, whence=0):
        self.pos = [0, self.pos, self.size][whence] + offset
        return self.pos

    def read(self, n=-1):
        if n == -1:
            n = self.size - self.pos
        chunks = []
        while n > 0 and self.pos < self.size:
            index = bisect.bisect_right(self.offsets, self.pos) - 1
            stream = self.streams[index]
            stream.seek(self.pos - self.offsets[index])
            chunk = stream.read(n)
            if not chunk:
                raise EOFError('Truncated volume')
            chunks.append(chunk)
            self.pos += len(chunk)
            n -= len(chunk)
        return b''.join(chunks)


def copy_compressed(reader, info, dst):
    # Preserve compressed streams from the two SHA-256 pinned gpu-v2 volumes.
    # Regenerate local headers and central directory; 7z checks all output CRCs.
    reader.seek(info.header_offset)
    signature, name_len, extra_len = struct.unpack('<4s22xHH', reader.read(30))
    if signature != b'PK\x03\x04' or info.flag_bits & 1:
        raise ValueError('Invalid ZIP header: ' + info.filename)
    reader.seek(name_len + extra_len, 1)
    entry = copy.copy(info)
    entry.extra = b''
    entry.flag_bits &= ~8
    entry.header_offset = dst.fp.tell()
    dst.fp.write(entry.FileHeader())
    remaining = info.compress_size
    while remaining:
        data = reader.read(min(1024 * 1024, remaining))
        if not data:
            raise EOFError('Truncated ZIP payload')
        dst.fp.write(data)
        remaining -= len(data)
    dst.start_dir = dst.fp.tell()
    dst.filelist.append(entry)
    dst.NameToInfo[entry.filename] = entry

prefix = 'fufumidi-gpu-rocm-710.zip'
manifest = dict(kind='rocm', vendor='amd', python='3.12', rocm='7.2',
                torch='2.9.1+rocmsdk20260116', torchvision='0.24.1+rocmsdk20260116',
                torchaudio='2.9.1+rocmsdk20260116', sdk=['rocm-sdk-core 7.2.0.dev0',
                'rocm-sdk-libraries-custom 7.2.0.dev0'], onnx_provider='DmlExecutionProvider', onnxruntime_directml='1.24.4',
                source_sha256={})


def sha256(path):
    with path.open('rb') as src:
        return hashlib.file_digest(src, 'sha256').hexdigest()


class PartWriter:
    """Seekable so zipfile can patch local headers even across a volume split."""
    def __init__(self, folder):
        self.folder = folder
        self.pos = 0
        self.streams = []

    def tell(self):
        return self.pos

    def seek(self, offset):
        self.pos = offset

    def write(self, data):
        buf = memoryview(data)
        while buf:
            index, offset = divmod(self.pos, part_size)
            if index == len(self.streams):
                path = self.folder / (prefix + '.%03d' % (index + 1))
                self.streams.append(path.open('xb'))
            stream = self.streams[index]
            stream.seek(offset)
            count = stream.write(buf[:part_size-offset])
            self.pos += count
            buf = buf[count:]
        return len(data)

    def flush(self):
        for stream in self.streams:
            stream.flush()

    def close(self):
        for stream in self.streams:
            stream.close()


def build(z):
    seen = set()

    def register(name):
        normalized = PurePosixPath(name)
        if (normalized.is_absolute() or '..' in normalized.parts or '\\' in name
                or ':' in name or str(normalized) != name or name.casefold() in seen):
            raise ValueError('Unsafe or duplicate runtime path: ' + name)
        seen.add(name.casefold())

    def copy_file(src, name, size):
        if not include(name):
            return
        register(name)
        if z is None:
            while src.read(1024 * 1024):
                pass
        else:
            with z.open('site-packages/' + name, 'w', force_zip64=size >= zipfile.ZIP64_LIMIT) as dst:
                shutil.copyfileobj(src, dst, 1024 * 1024)

    def include(name):
        low = name.casefold()
        if 'license' in low or 'notice' in low:
            return True
        return not (low.startswith(('torch/include/', 'torch/test/')) or
                    low.endswith(('.pdb', '.lib', '.exp', '.pyc')))

    if legacy:
        with contextlib.ExitStack() as stack:
            streams = []
            for name, expected in legacy_digests.items():
                path = Path(legacy) / name
                stream = stack.enter_context(path.open('rb'))
                digest = hashlib.file_digest(stream, 'sha256').hexdigest()
                if digest != expected:
                    raise ValueError('Wrong gpu-v2 digest: ' + name)
                streams.append(stream)
                manifest['source_sha256'][name] = digest
            reader = LegacyParts(streams)
            with zipfile.ZipFile(reader) as archive:
                for info in archive.infolist():
                    if info.is_dir() or info.filename == 'manifest.json':
                        continue
                    if not info.filename.startswith('site-packages/'):
                        raise ValueError('Unexpected gpu-v2 member: ' + info.filename)
                    name = info.filename[len('site-packages/'):]
                    if not include(name):
                        continue
                    register(name)
                    if z is not None:
                        copy_compressed(reader, info, z)
            print('Verified gpu-v2', len(seen), flush=True)

    if sha256(dml) != 'f2ecb68b7b7b259d2ef3112ae760149f9b5a1e7c0fbb73d539da6250a648a614':
        raise ValueError('Wrong ONNX DirectML wheel digest')
    for path in [*(wheel_dir / name for name in names), dml]:
        name = path.name
        manifest['source_sha256'][name] = sha256(path)
        if name.endswith('.whl'):
            with zipfile.ZipFile(path) as wheel:
                for info in wheel.infolist():
                    if info.is_dir():
                        continue
                    if stat.S_ISLNK(info.external_attr >> 16) or '.data/' in info.filename:
                        raise ValueError('Unsupported wheel entry: ' + info.filename)
                    with wheel.open(info) as src:
                        copy_file(src, info.filename, info.file_size)
        else:
            # Only include rocm_sdk from the AMD sdist. Do not run setup.py.
            base = 'rocm-7.2.0.dev0/src/'
            with tarfile.open(path, 'r:gz') as tar:
                for member in tar:
                    if member.isfile() and member.name.startswith(base + 'rocm_sdk/'):
                        with tar.extractfile(member) as src:
                            copy_file(src, member.name[len(base):], member.size)
        print('Verified', name, len(seen), flush=True)
    for name in ('torch/__init__.py', 'torchaudio/__init__.py', 'torchvision/__init__.py',
                 'rocm_sdk/__init__.py', 'onnxruntime/__init__.py', 'onnxruntime/capi/directml.dll'):
        if name not in seen:
            raise ValueError('Missing ' + name)
    for root in ('rocm_sdk_core', 'rocm_sdk_libraries'):
        if not any(n.lstrip('_').startswith(root) and n.endswith('.dll') for n in seen):
            raise ValueError('Missing AMD runtime DLLs: ' + root)
    if not any(n.startswith('torch/_c.') and n.endswith('.pyd') for n in seen):
        raise ValueError('Missing native torch extension')
    if z is not None:
        z.writestr('manifest.json', json.dumps(manifest, indent=2))


if os.getenv('SKIP_ZIP'):
    build(None)
else:
    import subprocess
    with tempfile.TemporaryDirectory(dir=output) as staging:
        tmp = Path(staging)
        writer = PartWriter(tmp)
        try:
            with zipfile.ZipFile(writer, 'w', zipfile.ZIP_DEFLATED, compresslevel=5) as z:
                build(z)
        finally:
            writer.close()
        parts = sorted(tmp.glob(prefix + '.*'))
        subprocess.run([os.getenv('SEVENZIP') or '7z', 't', '-bd', str(parts[0])], check=True)
        hashes = ''.join(sha256(p) + '  ' + p.name + '\n' for p in parts)
        sums = tmp / (prefix + '.sha256')
        sums.write_text(hashes, encoding='ascii', newline='\n')
        if any(output.glob(prefix + '.*')):
            raise FileExistsError('Choose a separate GPU_PACKAGE_OUT to preserve existing volumes')
        for p in [*parts, sums]:
            p.rename(output / p.name)
        print(hashes)
`;

main().catch(error => { console.error(error.message); process.exitCode = 1; });
