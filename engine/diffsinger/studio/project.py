"""Process-local request validation, reproducible paths and durable job records."""
from __future__ import annotations

import contextlib
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import sys
import time
import uuid


class StudioError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def require(flag, code, message):
    if not flag:
        raise StudioError(code, message)


def read_json(file: Path, limit=2**22):
    require(file.is_file() and file.stat().st_size <= limit, 'BAD_JSON', str(file))
    return json.loads(file.read_text('utf-8-sig'))


def atomic(path: Path, write):
    """Use same-volume replace so an older valid file survives a failed write."""
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name('.' + path.name + '.' + uuid.uuid4().hex + '.part')
    try:
        with temp.open('xb') as output:
            write(output)
            output.flush()
            os.fsync(output.fileno())
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def put_text(file, text):
    atomic(file, lambda f: f.write(text.encode('utf-8')))


def put_json(file, value):
    put_text(file, json.dumps(value, ensure_ascii=False, allow_nan=False, indent=2) + '\n')


def digest(value):
    data = json.dumps(value, sort_keys=True, ensure_ascii=False, allow_nan=False, separators=(',', ':'))
    return hashlib.sha256(data.encode('utf-8')).hexdigest()


def sha(file, check=None):
    h = hashlib.sha256()
    with file.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            if check:
                check()
            h.update(block)
    return h.hexdigest()


def inside(root: Path, name):
    p = (root / name).resolve()
    require(p.is_relative_to(root.resolve()), 'UNSAFE_PATH', str(name))
    return p


def independent(first, second):
    return not first.is_relative_to(second) and not second.is_relative_to(first)


def path_arg(value, name):
    require(isinstance(value, str) and value and '\0' not in value and Path(value).is_absolute(),
            'BAD_PATH', name)
    return Path(value).resolve()


def number(value, low, high, name):
    require(type(value) in (int, float) and math.isfinite(value) and low <= value <= high,
            'BAD_VALUE', name)
    return value


def bounded_int(value, low, high, name):
    require(type(value) is int, 'BAD_VALUE', name)
    return int(number(value, low, high, name))


class Job:
    def __init__(self, options, progress=None):
        require(isinstance(options, dict), 'BAD_REQUEST', 'Expected an object')
        self.cfg = options
        self.action = options.get('action')
        require(self.action in ('probe', 'inspect', 'estimate', 'prepare', 'train', 'export', 'validate'),
                'BAD_ACTION', 'Unsupported studio operation')
        self.mode = options.get('mode', 'scratch')
        self.target = options.get('target', 'vocoder' if self.mode == 'vocoder' else 'acoustic')
        require(self.mode in ('scratch', 'finetune', 'vocoder') and
                self.target in ('acoustic', 'variance', 'duration', 'vocoder') and
                ((self.mode == 'vocoder') == (self.target == 'vocoder')),
                'BAD_TARGET', 'Incompatible training mode and target')
        self.smoke = options.get('smoke') is True
        self.device = options.get('device', 'cpu')
        require(self.device in ('cpu', 'cuda'), 'BAD_DEVICE', 'Choose CPU or CUDA')
        self.steps = bounded_int(options.get('steps', 2 if self.smoke else 100000), 1, 10**7, 'steps')
        self.paths = {key: path_arg(options[key], key)
                      for key in ('workspace', 'source', 'repo', 'config', 'cancelFile', 'pretrained',
                                  'vocoder', 'dictionary', 'peCheckpoint', 'bank', 'vocoderRepo', 'sofaModel', 'companion')
                      if options.get(key)}
        self.workspace = self.paths.get('workspace')
        self.source = self.paths.get('source')
        self.repo = self.paths.get('repo')
        self.progress = progress
        self.summary = {'missing': [], 'warnings': [], 'ready': False}
        self.records = {'version': 1, 'action': self.action, 'target': self.target,
                        'started': int(time.time()), 'summary': self.summary}
        self.stage = self.action
        self.uid = time.strftime('%Y%m%d-%H%M%S') + '-' + uuid.uuid4().hex[:10]
        self.report = None
        self.log = None
        self.last_progress = 0.0
        if self.workspace:
            require(self.workspace.parent != self.workspace, 'BAD_PATH', 'workspace')
            for key in ('source', 'repo', 'vocoder', 'vocoderRepo'):
                if key in self.paths:
                    require(independent(self.workspace, self.paths[key]), 'OVERLAP', key)
        else:
            require(self.action == 'probe', 'BAD_PATH', 'workspace')

    def start(self):
        if self.workspace:
            folder = inside(self.workspace, 'reports')
            folder.mkdir(parents=True, exist_ok=True)
            self.report = folder / (self.uid + '.json')
            self.log = folder / (self.uid + '.log')
            self.records['log'] = str(self.log)
        self.check()

    def diagnostic(self):
        self.records['diagnostic'] = True
        self.summary['installable'] = False
        if 'diagnostics_only' not in self.summary['warnings']:
            self.summary['warnings'].append('diagnostics_only')

    def select_base(self, file):
        """Track the exact base and retain diagnostic status across fine-tunes."""
        fingerprint = self.records['baseSha256'] = sha(file, self.check)
        state = file.with_name('state.json')
        # An arbitrary upstream checkpoint need not have a FuFumidi receipt.
        if not (file.name.startswith('model_ckpt_steps_') and state.is_file()):
            return
        info = read_json(state)
        if not isinstance(info, dict) or not {'target', 'binary', 'fingerprint'} <= info.keys():
            return
        require(info['target'] == self.target, 'CONFIG_TARGET', file.name)
        receipt = read_json(file.with_suffix('.json'))
        require(isinstance(receipt, dict) and receipt.get('sha256') == fingerprint,
                'BAD_CHECKPOINT', file.name)
        if info.get('diagnostic'):
            self.diagnostic()

    def check(self):
        marker = self.paths.get('cancelFile')
        if marker is not None and marker.exists():
            raise StudioError('CANCELLED', 'Cancelled')

    def notify(self, stage, done=0, total=1, message=''):
        self.check()
        now = time.monotonic()
        if self.progress and (stage != self.stage or done in (0, total) or now-self.last_progress > .15):
            self.progress({'stage': stage, 'done': done, 'total': total, 'message': message or stage})
            self.last_progress = now
        self.stage = stage

    def free(self, extra):
        free = shutil.disk_usage(self.workspace).free
        estimate = int(extra) + 64 * 1024**2
        self.summary.update(freeBytes=free, requiredBytes=max(estimate, self.summary.get('requiredBytes', 0)))
        require(free > estimate, 'NO_SPACE', f'{estimate} bytes required on {self.workspace.anchor}')

    @contextlib.contextmanager
    def lock(self):
        # File locks release on process exit, including an interrupted run.
        if not self.workspace:
            yield
            return
        file = inside(self.workspace, '.studio.lock')
        with file.open('a+b') as guard:
            guard.seek(0)
            try:
                if os.name == 'nt':
                    import msvcrt
                    msvcrt.locking(guard.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(guard, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError as exc:
                raise StudioError('BUSY', 'This project is already running') from exc
            yield

    def finish(self, error=None, output=None):
        result = {'ok': error is None, 'stage': self.stage, 'summary': self.summary}
        if self.workspace and self.summary.get('takeCacheFreed'):
            with contextlib.suppress(OSError):
                self.summary['freeAfterCacheBytes'] = shutil.disk_usage(self.workspace).free
        if output:
            result['output'] = str(output)
        if error:
            self.summary['ready'] = False
            self.summary['installable'] = False
            result.update(code=error.code, error=str(error)[:800], cancelled=error.code == 'CANCELLED')
        if self.report:
            result['report'] = str(self.report)
            self.records.update(result, finished=int(time.time()), python=sys.version.split()[0])
            put_json(self.report, self.records)
        return result
