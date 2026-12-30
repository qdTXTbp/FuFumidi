"""Run only known upstream entry points. Keep completed checkpoints across cancellation."""
from __future__ import annotations

import hashlib
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import time
import zipfile
import zlib

from .project import (StudioError, atomic, digest, inside, put_json, read_json, require, sha)


def copy_file(src, dest):
    with src.open('rb') as stream:
        atomic(dest, lambda f: shutil.copyfileobj(stream, f, 1024 * 1024))


def checkout(job, run):
    # OpenVPI's export.py resolves checkpoints relative to its own file.
    # One isolated copy of *source code only* keeps project state out of that
    # checkout and prevents concurrent jobs from sharing a checkpoints dir.
    modules = ('augmentation', 'basics', 'configs', 'deployment', 'inference', 'modules',
               'preprocessing', 'scripts', 'training', 'utils')
    stamps = {}
    for module in modules:
        root = inside(job.repo, module)
        for file in sorted(root.rglob('*')):
            if not file.is_file() or file.suffix not in ('.py', '.yaml', '.yml', '.json'):
                continue
            require(not file.is_symlink() and file.resolve().is_relative_to(job.repo),
                    'UNSAFE_PATH', file.name)
            job.check()
            name = file.relative_to(job.repo).as_posix()
            out = inside(run, name)
            out.parent.mkdir(exist_ok=True, parents=True)
            shutil.copyfile(file, out)
            stamps[name] = sha(out)
    job.records['sourceVersion'] = digest(stamps)
    for entry in ('binarize', 'train', 'export'):
        require('scripts/' + entry + '.py' in stamps, 'INCOMPLETE_CHECKOUT', entry)


def stop(proc):
    if proc.poll() is not None:
        return
    if os.name == 'nt':
        tool = Path(os.environ['SystemRoot'])/'System32/taskkill.exe'
        try:
            subprocess.run([str(tool), '/PID', str(proc.pid), '/T', '/F'], stdin=subprocess.DEVNULL,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=8,
                           creationflags=subprocess.CREATE_NO_WINDOW)
        except (OSError, subprocess.TimeoutExpired):
            pass
    else:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    if proc.poll() is None:
        proc.kill()
    proc.wait(timeout=8)


def execute(job, cwd, stage, command, on_tick=None):
    job.notify(stage)
    args = [sys.executable, '-B', '-u', *map(str, command)]
    env = dict(os.environ, PYTHONNOUSERSITE='1', PYTHONUTF8='1', PYTHONDONTWRITEBYTECODE='1',
               PYTHONUNBUFFERED='1', MPLBACKEND='Agg', PYTHONPATH='', TOKENIZERS_PARALLELISM='false')
    scratch = inside(job.workspace, 'cache/tools')
    scratch.mkdir(parents=True, exist_ok=True)
    for variable, name in [('NUMBA_CACHE_DIR', 'numba'), ('MPLCONFIGDIR', 'mpl'),
                           ('TEMP', 'tmp'), ('TMP', 'tmp'), ('TMPDIR', 'tmp')]:
        sub = inside(scratch, name)
        sub.mkdir(exist_ok=True)
        env[variable] = str(sub)
    if job.device == 'cpu':
        env['CUDA_VISIBLE_DEVICES'] = '-1'
    flags = {'creationflags': subprocess.CREATE_NO_WINDOW} if os.name == 'nt' else {'start_new_session': True}
    with job.log.open('ab') as log:
        log.write(('\n== ' + stage + ' ==\n').encode())
        log.flush()
        start = log.tell()
        proc = subprocess.Popen(args, cwd=cwd, stdin=subprocess.DEVNULL, stdout=log,
                                stderr=subprocess.STDOUT, env=env, **flags)
        try:
            last_step = 0
            with job.log.open('rb') as src:
                src.seek(start)
                while proc.poll() is None:
                    job.check()
                    if on_tick:
                        on_tick()
                    block = src.read(65536)
                    steps = re.findall(rb'\bsteps=(\d+)', block)
                    if stage.startswith('train-') and steps:
                        current = int(steps[-1]) // (2 if stage == 'train-vocoder' else 1)
                        if last_step < current < job.steps:
                            last_step = current
                            job.notify(stage, last_step, job.steps)
                    time.sleep(.2)
        finally:
            stop(proc)
        job.check()
        if on_tick:
            on_tick()
    if proc.returncode != 0:
        with job.log.open('rb') as f:
            f.seek(max(start, job.log.stat().st_size-2048))
            reason = f.read().decode('utf-8', errors='replace').strip().splitlines()
        last = reason[-1][:400] if reason else str(proc.returncode)
        raise StudioError('UPSTREAM_FAILED', f'{stage}: {last}')
    total = job.steps if stage.startswith('train-') else 1
    job.notify(stage, total, total)


def list_ckpts(folder):
    for path in folder.glob('model_ckpt_steps_*.ckpt'):
        match = re.fullmatch(r'model_ckpt_steps_(\d+)\.ckpt', path.name)
        if match and path.is_file() and not path.is_symlink():
            yield int(match[1]), path


def latest(job, folder):
    for step, path in sorted(list_ckpts(folder), reverse=True):
        try:
            saved = read_json(path.with_suffix('.json'))
            size = path.stat().st_size
            if (saved['step'] == step and size and saved['size'] in (0, size)
                    and saved['sha256'] == sha(path, job.check)):
                if saved['size'] == 0:
                    # Early Windows builds observed size=0 until the trainer closed
                    # its handle. Recover only a checksum-matching, intact Torch ZIP.
                    with zipfile.ZipFile(path) as blob:
                        if not any(n.endswith('/data.pkl') for n in blob.namelist()) or blob.testzip():
                            raise ValueError('incomplete checkpoint')
                    job.summary['warnings'].append('recovered_size_' + str(step))
                return step, path
        except (ValueError, KeyError, OSError, TypeError, StudioError, zipfile.BadZipFile) as exc:
            if isinstance(exc, StudioError) and exc.code == 'CANCELLED':
                raise
        job.summary['warnings'].append('corrupt_checkpoint_' + str(step))
    return 0, None


def publish_checkpoint(job, path, dest, step):
    """Validate the exact bytes being archived, not a previous open of a changing path."""
    with zipfile.ZipFile(path, 'r') as ckpt:
        if not any(n.endswith('/data.pkl') for n in ckpt.namelist()):
            return False
        # Read size through the open handle; Windows can report a stale path size.
        src = ckpt.fp
        archive_size = src.seek(0, os.SEEK_END)
        job.free(archive_size)
        checksum = hashlib.sha256()

        def transfer(out):
            src.seek(0)
            remaining = archive_size
            while remaining:
                job.check()
                block = src.read(min(1024 * 1024, remaining))
                if not block:
                    raise EOFError('checkpoint still being written')
                out.write(block)
                checksum.update(block)
                remaining -= len(block)
            out.flush()
            # Validate CRCs from the private staging file before publication.
            with zipfile.ZipFile(out.name, 'r') as staged:
                if not any(n.endswith('/data.pkl') for n in staged.namelist()) or staged.testzip():
                    raise zipfile.BadZipFile('invalid checkpoint payload')
            job.check()

        atomic(dest, transfer)
        put_json(dest.with_suffix('.json'), {'step': step, 'size': archive_size, 'sha256': checksum.hexdigest()})
        return True


def checkpoint_archiver(job, active, archive, restored_step=0):
    """Publish complete torch ZIPs atomically; never trust a half-written checkpoint."""
    seen = {}
    archive.mkdir(exist_ok=True, parents=True)

    def sync():
        for step, path in sorted(list_ckpts(active)):
            # The previous run already owns this exact restored checkpoint.
            if step <= restored_step:
                continue
            try:
                stat = path.stat()
            except FileNotFoundError:
                continue
            signature = (stat.st_size, stat.st_mtime_ns)
            if seen.get(step) == signature:
                continue
            dest = archive/path.name
            try:
                if not publish_checkpoint(job, path, dest, step):
                    continue
            except (zipfile.BadZipFile, EOFError, PermissionError, FileNotFoundError, zlib.error):
                continue
            seen[step] = signature
            shown = step // 2 if job.target == 'vocoder' else step
            job.summary.update(steps=shown, checkpoint=str(dest))
            # Only this run's named auto-checkpoints. Leave manual exports alone.
            for old, p in sorted(list_ckpts(archive), reverse=True)[3:]:
                if old < step and p.with_suffix('.json').is_file():
                    p.unlink()
                    p.with_suffix('.json').unlink(missing_ok=True)

    return sync
