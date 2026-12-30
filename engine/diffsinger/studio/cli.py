"""File-scoped CLI. No code, shell arguments or download URLs in the request."""
from __future__ import annotations

import argparse
import contextlib
import importlib.metadata
import json
import os
from pathlib import Path
import sys
import traceback

if __package__:
    from . import dataset
    from .project import Job, StudioError, read_json, require
else:
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
    from studio import dataset
    from studio.project import Job, StudioError, read_json, require


MODULES = ('numpy', 'scipy', 'soundfile', 'PyYAML', 'torch', 'torchaudio', 'lightning',
           'onnx', 'onnxruntime', 'onnxsim', 'praat-parselmouth', 'librosa', 'pyworld',
           'h5py', 'tensorboard', 'tensorboardX', 'MonkeyType')
IMPORT_NAMES = {'PyYAML': 'yaml', 'praat-parselmouth': 'parselmouth', 'MonkeyType': 'monkeytype'}


def check_imports(job, missing):
    # dist-info can survive a partial installation or a missing runtime DLL.
    # Check the interpreter itself only for an explicit probe, including the
    # final setup step. Never let onnxsim try to install a broken onnxruntime.
    for index, package in enumerate(MODULES):
        job.notify('probe', index, len(MODULES), package)
        try:
            importlib.import_module(IMPORT_NAMES.get(package, package))
        except Exception as exc:
            missing.append(f'{package} ({type(exc).__name__})')
            job.records['importError'] = str(exc)[:500]
            return
    job.notify('probe', len(MODULES), len(MODULES))


def probe(job):
    versions, missing = {}, job.summary['missing']
    for module in MODULES:
        try:
            versions[module] = importlib.metadata.version(module)
        except importlib.metadata.PackageNotFoundError:
            missing.append(module)
    if versions.get('onnxsim') == '0.9.0':
        missing.append('onnxsim==0.6.5 (0.9.0 incompatible)')
    if sys.version_info < (3, 10):
        missing.append('python>=3.10')
    for name in ('scripts/binarize.py', 'scripts/train.py', 'scripts/export.py',
                 'configs/acoustic.yaml', 'configs/variance.yaml'):
        if not job.repo or not (job.repo/name).is_file():
            missing.append(name)
    if job.action == 'probe' and not missing:
        check_imports(job, missing)
    if job.device == 'cuda' and 'torch' in versions and not missing:
        import torch
        if not torch.cuda.is_available():
            missing.append('CUDA')
        else:
            free, total = torch.cuda.mem_get_info()
            job.summary.update(gpuFreeBytes=free, gpuTotalBytes=total)
    job.records.update(versions=versions, interpreter=sys.executable)
    job.summary.update(ready=not missing, python=sys.version.split()[0])
    if job.workspace:
        job.free(0)


def execute(job):
    if job.action == 'probe':
        return probe(job)
    if job.action == 'inspect':
        dataset.inspect(job)
        return None
    if job.action == 'validate':
        require('bank' in job.paths, 'MISSING_BANK', 'Select a candidate voicebank')
        if __package__:
            from .package import validate
        else:
            from studio.package import validate
        return validate(job, job.paths['bank'])
    # A storage estimate uses the selected profile, without probing CUDA or
    # invoking the trainer. Recheck the actual environment and free space on run.
    if job.action != 'estimate':
        probe(job)
        require(job.summary['ready'], 'INCOMPLETE_ENVIRONMENT', ', '.join(job.summary['missing']))
    else:
        job.free(0)
    if __package__:
        from .training import dispatch
    else:
        from studio.training import dispatch
    return dispatch(job)


def run(request, progress=None):
    job = None
    try:
        job = Job(request, progress)
        job.start()
        with job.lock():
            result = execute(job)
            return job.finish(output=result)
    except Exception as exc:
        if job and job.log:
            with contextlib.suppress(OSError):
                with job.log.open('a', encoding='utf-8') as log:
                    traceback.print_exc(file=log)
        if isinstance(exc, StudioError):
            err = exc
        elif isinstance(exc, ImportError):
            err = StudioError('INCOMPLETE_ENVIRONMENT', str(exc))
        elif isinstance(exc, (TypeError, ValueError, KeyError)):
            err = StudioError('BAD_INPUT', str(exc))
        elif isinstance(exc, OSError):
            err = StudioError('NO_SPACE' if exc.errno == 28 else 'IO_ERROR', str(exc))
        else:
            err = StudioError('INTERNAL_ERROR', str(exc))
        if job:
            with contextlib.suppress(OSError, ValueError):
                return job.finish(error=err)
        return {'ok': False, 'stage': 'request', 'code': err.code, 'error': str(err)[:800]}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--request', required=True)
    opt = parser.parse_args()
    output = sys.stdout
    output.reconfigure(encoding='utf-8', errors='replace', line_buffering=True)

    def emit(prefix, payload):
        print(prefix, json.dumps(payload, ensure_ascii=False, allow_nan=False),
              file=output, flush=True)

    try:
        request = read_json(Path(opt.request))
        with contextlib.redirect_stdout(sys.stderr):
            result = run(request, lambda p: emit('###PROGRESS', p))
    except Exception as exc:
        result = {'ok': False, 'code': 'REQUEST_ERROR', 'stage': 'request', 'error': str(exc)[:800]}
    emit('###RESULT', result)
    return 0 if result['ok'] else 130 if result.get('cancelled') else 1


if __name__ == '__main__':
    # Constrain native thread pools to the selected task, not the host application.
    for key in ('OMP_NUM_THREADS', 'MKL_NUM_THREADS', 'OPENBLAS_NUM_THREADS'):
        os.environ.setdefault(key, '2')
    raise SystemExit(main())
