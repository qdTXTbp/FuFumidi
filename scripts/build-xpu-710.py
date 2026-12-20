"""Build the Windows XPU inference overlay without installing into the host.

The app supplies shared Python dependencies. The packaging wrapper adds ONNX.
Example: python -I -B scripts/build-xpu-710.py --cache wheels --site stage/site-packages
"""
import argparse
from email.parser import BytesParser
import hashlib
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile

REQUIREMENTS = Path(__file__).resolve().parents[1] / 'engine' / 'requirements-gpu-xpu.txt'
INDEX = 'https://download.pytorch.org/whl/xpu'
# Official Win64 wheel SHA-256 values. The torch index only publishes the
# metadata hash, so its wheel digest was taken from the official download.
SHA256 = {
    'torch': '095a50ae7d13fc91cdd07ab893129e10eb5b09e3baff686e91dffe59bfeadaa6',
    'torchaudio': 'ac6ea14f0d1a9f0056eb24ca168e37f70b9787122a6aaaeac5e395db10fa13e8',
    'torchvision': '03788e0e5a5b85a2f09d11f0263d579fcb0cf5623d8810149be0e37836c2738c',
    'dpcpp-cpp-rt': '3a8645e0ae570f54e2514c92fbfb57c0759158afe576b8c966ba06dc90729ca5',
    'intel-cmplr-lib-rt': '89bba5899d0e057f0ecbc55768558e55bd7a3740950d0e4d0b01d25d8b62b020',
    'intel-cmplr-lib-ur': '28dcf7e7401e54f16c4ece55c07029d9ef2b8fe8602b6530f0bcfec906c63823',
    'intel-cmplr-lic-rt': 'b4d79398df82325dbd121ad7239735117e541b768c45ae4ad29fb40b07531d7e',
    'intel-opencl-rt': 'fa0df93b218eb1b690729ac2b842aba491648b52556d9d520ac88e0c73a9f8e6',
    'intel-openmp': '8950bb59ffd146232aaf5c0d4272acdfcbe251f5982b83b329dab2e67069dc11',
    'intel-pti': '5f50056cea4ef1dbfb0a52c96feab2137e9fc2fbd742e8d4081adfb467d221be',
    'intel-sycl-rt': 'c3a38e2ec1f15417c77f67ece1e8ebb0aef81ffab946e0bf8b1aaa2052e700bb',
    'mkl': '74084f58784c4cde1dc3284bdf3a19df30fbfe11416567e4ba6419d3bd9ce33e',
    'onemkl-license': '9fa45b274f05a61797f9ec3166b136124250ec7c9c91dedb87f3a926bfed9a54',
    'onemkl-sycl-blas': '8a094fb2d6f393e6beb030e507475cdb704178ac7afec80b634a5d1eb848b557',
    'onemkl-sycl-dft': '720d31ef23d5fe15355e6b95434244b27e254f817c45c89057f576a8a3e087a1',
    'onemkl-sycl-lapack': 'b4df2a705422a7c27d5ad35ea853a26103a39dbfc1fe4c5180c4d7b39ba34e7e',
    'onemkl-sycl-rng': 'fe9bf5b9db1bb72578df997beb7e8ff7e4c0345b692fe947ee4a0af284709006',
    'onemkl-sycl-sparse': '994969efc1a4ee0483466ce0b75c510df4c5ffc89a6a12a0e878d5536ce29c69',
    'tbb': '8187e4c50a77c75c51ca9395febddd3a67d88dcb4cc537947d68d244925710f7',
    'tcmlib': '5202a1fd8541182fbd4ef72848784e4bf94340152d7ddff33d401d30930fa53c',
    'umf': '2182a623433329bd53863ac3b15a4af253d0eda62c603dc7c4e2bdce78658270',
}


def requirements():
    versions = {}
    for line in REQUIREMENTS.read_text(encoding='utf8').splitlines():
        item = line.partition('#')[0].strip()
        if not item or item.startswith(('transformers>', 'onnxruntime-directml==')):
            continue
        key, version = item.split('==')
        if key in versions:
            raise ValueError('Duplicate requirement: ' + key)
        versions[key] = version
    if versions.keys() != SHA256.keys():
        raise ValueError('XPU version manifest and SHA256 lock disagree')
    return versions


def pip_download(cache, versions, index):
    # Only the explicitly pinned wheels are eligible, even on a mirror.
    with tempfile.TemporaryDirectory(dir=cache) as temp:
        lock = Path(temp) / 'xpu.lock'
        lock.write_text(''.join(f'{p}=={v} --hash=sha256:{SHA256[p]}\n'
                                for p, v in versions.items()), encoding='utf8')
        subprocess.run([sys.executable, '-I', '-B', '-m', 'pip', '--isolated', 'download',
                        '--no-cache-dir', '--disable-pip-version-check', '--no-input',
                        '--only-binary=:all:', '--no-deps', '--require-hashes',
                        '--index-url', index, '--extra-index-url', 'https://pypi.org/simple',
                        '--dest', str(cache), '-r', str(lock)], check=True)


def verify_wheels(cache, versions):
    wheels = {}
    for package, version in versions.items():
        stem = package.replace('-', '_') + '-' + version + '-'
        files = list(cache.glob(stem + '*-win_amd64.whl'))
        files = [f for f in files if f.name.startswith((stem + 'cp312-cp312-', stem + 'py'))]
        if len(files) != 1:
            raise RuntimeError(f'Expected one Windows wheel for {package} {version}, got {len(files)}')
        wheel = files[0]
        with wheel.open('rb') as f:
            if hashlib.file_digest(f, 'sha256').hexdigest() != SHA256[package]:
                raise ValueError('SHA256 mismatch: ' + wheel.name)
        wheels[package] = wheel

    with zipfile.ZipFile(wheels['torch']) as z:
        metadata = next(n for n in z.namelist() if n.endswith('.dist-info/METADATA'))
        fields = BytesParser().parsebytes(z.read(metadata))
        for dep in fields.get_all('Requires-Dist', []):
            match = re.fullmatch(r'([a-z0-9-]+)==([\d.]+)', dep)
            # Triton is for compiling graphs, not used by the eager engines.
            if match and match[1] != 'triton-xpu' and versions.get(match[1]) != match[2]:
                raise ValueError('Missing or mismatched Intel runtime: ' + dep)
    return wheels


def unpack(wheel, site):
    # Stream directly to staging to avoid a second multi-GB pip install tree.
    with zipfile.ZipFile(wheel) as z:
        for entry in z.infolist():
            parts = PurePosixPath(entry.filename).parts
            if not parts or entry.is_dir():
                continue
            if entry.filename.startswith('/') or '..' in parts or re.search(r'[:\\]', entry.filename):
                raise ValueError('Invalid wheel path: ' + entry.filename)
            if parts[0].endswith('.data'):
                if parts[1] not in ('data', 'purelib', 'platlib'):
                    continue
                parts = parts[2:]
            file = site.joinpath(*parts)
            # No extension compilation, static linking or debug symbols in the runtime.
            if parts[:2] == ('torch', 'include') or file.suffix.lower() in ('.lib', '.pdb', '.pyc'):
                continue
            file.parent.mkdir(parents=True, exist_ok=True)
            if file.exists():
                if file.read_bytes() != z.read(entry):
                    raise ValueError('Conflicting wheel files: ' + str(file))
                continue
            with z.open(entry) as src, file.open('xb') as dst:
                shutil.copyfileobj(src, dst, 1024 * 1024)


def smoke(site):
    # Use the same DLL path as the app and a fresh interpreter for native code.
    # The base runtime must provide the common dependencies (numpy, pillow, etc.).
    env = os.environ.copy()
    dll_paths = [site / 'Library' / 'bin', site / 'Library' / 'lib', site / 'torch' / 'lib']
    env['PATH'] = os.pathsep.join([*map(str, dll_paths), env.get('PATH', '')])
    code = """
import sys
from pathlib import Path
site = Path(sys.argv[1])
sys.path.insert(0, str(site))
import torch, torchaudio, torchvision
for mod in (torch, torchaudio, torchvision):
    if not Path(mod.__file__).resolve().is_relative_to(site) or '+xpu' not in mod.__version__:
        raise RuntimeError('Wrong runtime: ' + mod.__name__)
    print(mod.__name__, mod.__version__)
if torch.xpu.is_available():
    torch.manual_seed(710)
    x = torch.randn(256, 256)
    result = (x.to('xpu') @ x.to('xpu')).cpu()
    torch.testing.assert_close(result, x @ x, atol=1e-2, rtol=1e-4)
    print('XPU matrix test passed:', torch.xpu.get_device_name(0))
else:
    print('XPU import passed. No Intel accelerator available for hardware testing.')
"""
    subprocess.run([sys.executable, '-I', '-B', '-c', code, str(site)], env=env,
                   timeout=120, check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--site', required=True, type=Path)
    parser.add_argument('--cache', required=True, type=Path)
    parser.add_argument('--index-url', default=INDEX, help='PyTorch XPU wheel mirror')
    parser.add_argument('--offline', action='store_true', help='Use verified cached wheels only')
    parser.add_argument('--smoke', action='store_true', help='Test imports against the installed base dependencies')
    args = parser.parse_args()
    if sys.platform != 'win32' or sys.version_info[:2] != (3, 12) or sys.maxsize < 2**32:
        parser.error('Requires Windows x64 CPython 3.12')
    site, cache = args.site.resolve(), args.cache.resolve()
    if site.exists() and any(site.iterdir()):
        parser.error('Use a fresh, empty staging directory')
    cache.mkdir(parents=True, exist_ok=True)
    versions = requirements()
    if not args.offline:
        pip_download(cache, versions, args.index_url)
    wheels = verify_wheels(cache, versions)
    site.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=site.parent) as temp:
        stage = Path(temp) / 'site-packages'
        for wheel in wheels.values():
            unpack(wheel, stage)
        for pattern in ['torch/_C.cp312-*.pyd', 'torch/lib/c10_xpu.dll', 'torch/lib/torch_xpu.dll',
                        'Library/bin/sycl*.dll', 'Library/bin/ur_adapter_level_zero.dll',
                        'Library/bin/mkl_sycl_blas*.dll', 'Library/bin/tbb12.dll']:
            if not any(stage.glob(pattern)):
                raise RuntimeError('Missing XPU component: ' + pattern)
        if args.smoke:
            smoke(stage)
        if site.exists():
            site.rmdir()
        stage.rename(site)
    print(f'{len(wheels)} XPU wheels verified and assembled in {site}')


if __name__ == '__main__':
    main()

