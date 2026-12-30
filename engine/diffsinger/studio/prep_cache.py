"""Bound the disposable take cache, independently of recoverable training state.

One instance per workspace lock. Only this writer's verified, expired takes
can be reclaimed. Below-budget misses may be cached; other misses are
processed directly into the dataset (or returned to the inspector).
"""
from __future__ import annotations

from functools import wraps
import hashlib
import json
import re
import stat
import time

from .jobs import copy_file
from .project import StudioError, atomic, bounded_int, digest, put_json, put_text, read_json, sha


_OWNER = 'FuFumidi/take-cache/v1'
_BUCKET = re.compile(r'(?:alignment|quality-v1|pcm-\d{4,6}(?:-pad)?)')
_ITEM = re.compile(r'[0-9a-f]{64}\.(?:json|sha256|wav|receipt)')
_WEEK = 7 * 24 * 3600


def _plain(path, directory=False):
    """Do not follow a junction, symbolic link or multiply linked file."""
    info = path.lstat()
    if getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        return False
    if directory:
        return stat.S_ISDIR(info.st_mode)
    return stat.S_ISREG(info.st_mode) and info.st_nlink == 1


def _identity(path):
    info = path.lstat()
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def _record(marker):
    """A missing, invalid or foreign receipt can never authorize a replacement."""
    try:
        if not _plain(marker) or marker.lstat().st_size > 2**20:
            return None
        record = read_json(marker, limit=2**20)
        if (isinstance(record, dict) and record.get('owner') == _OWNER
                and record.get('key') == marker.stem):
            return record
    except (OSError, ValueError, RecursionError, StudioError):
        # Only read_json runs here. Cancellation checks remain outside.
        pass
    return None


def _optional(write):
    @wraps(write)
    def guarded(self, *args):
        try:
            return write(self, *args)
        except OSError:
            # A full or read-only cache must not invalidate the dataset copy.
            self.disabled = True
            self.job.summary['takeCacheSkipped'] += 1
    return guarded


class TakeCache:
    def __init__(self, job):
        self.job = job
        self.root = job.workspace / 'cache'
        self.limit = bounded_int(job.cfg.get('takeCacheGiB', 4), 0, 64, 'takeCacheGiB') * 1024**3
        self.used = 0
        self.disabled = False
        self.candidates = []
        job.summary.update(takeCacheLimit=self.limit, takeCacheBytes=0,
                           takeCacheSkipped=0, takeCacheFreed=0)
        try:
            if self.root.exists():
                if not _plain(self.root, True):
                    self.disabled = True
                    return
                cutoff = time.time() - _WEEK
                for folder in self.root.iterdir():
                    if not _BUCKET.fullmatch(folder.name) or not _plain(folder, True):
                        continue
                    for i, item in enumerate(folder.iterdir()):
                        if i % 128 == 0:
                            job.check()
                        if not _ITEM.fullmatch(item.name) or not _plain(item):
                            continue
                        meta = item.lstat()
                        self.used += meta.st_size
                        if (item.suffix in ('.json', '.receipt') and meta.st_mtime < cutoff
                                and job.action in ('prepare', 'train') and not job.smoke):
                            self.candidates.append((meta.st_mtime, item))
            self.candidates.sort(reverse=True)
        except OSError:
            # Uncertain accounting must never authorize a write or eviction.
            self.disabled = True
        job.summary['takeCacheBytes'] = self.used

    def path(self, bucket, name):
        folder = self.root / bucket
        item = folder / name
        if (self.disabled or not self.limit or not _BUCKET.fullmatch(bucket)
                or not _ITEM.fullmatch(name)):
            return None
        try:
            if folder.exists() and not _plain(folder, True):
                return None
            if item.exists() and not _plain(item):
                return None
            return item if item.resolve() == item else None
        except (OSError, RuntimeError):
            return None

    def _reclaim(self, stamp, marker):
        """Remove only self-identifying, checksum-valid records under cache/."""
        self.job.check()
        try:
            if (self.path(marker.parent.name, marker.name) != marker or not _plain(marker)
                    or marker.lstat().st_mtime != stamp or marker.lstat().st_size > 2**20):
                return
            versions = {marker: _identity(marker)}
            record = _record(marker)
            if not record:
                return
            files = [marker]
            if marker.suffix == '.receipt' and marker.parent.name.startswith('pcm-'):
                wav, checksum = marker.with_suffix('.wav'), marker.with_suffix('.sha256')
                if not _plain(wav) or not _plain(checksum) or checksum.lstat().st_size != 64:
                    return
                versions.update({wav: _identity(wav), checksum: _identity(checksum)})
                if (record.get('pcm') != checksum.read_text('ascii')
                        or record['pcm'] != sha(wav, self.job.check)):
                    return
                files = [wav, checksum, marker]
            elif marker.suffix == '.json' and marker.parent.name in ('alignment', 'quality-v1'):
                body, signature = (('levels', 'checksum') if marker.parent.name == 'quality-v1'
                                   else ('result', 'sha256'))
                if digest(record[body]) != record.get(signature):
                    return
            else:
                return
            for file in files:
                if (self.path(file.parent.name, file.name) != file or not _plain(file)
                        or file.lstat().st_mtime > stamp or _identity(file) != versions[file]):
                    return
            for file in files:
                # A sync client or another editor can replace a file while we
                # verify its companions. Never unlink that replacement.
                if (self.path(file.parent.name, file.name) != file or not _plain(file)
                        or _identity(file) != versions[file]):
                    return
                size = versions[file][2]
                file.unlink()
                self.used -= size
                self.job.summary['takeCacheFreed'] += size
                self.job.summary['takeCacheBytes'] = self.used
        except (OSError, ValueError, TypeError, KeyError, RecursionError):
            return

    def _admit(self, path, size):
        if not self.disabled and path is not None and size <= self.limit:
            while self.candidates and self.used + size > self.limit:
                stamp, marker = self.candidates.pop()
                if marker.parent != path.parent or marker.stem != path.stem:
                    self._reclaim(stamp, marker)
            if self.used + size <= self.limit:
                return True
        self.job.summary['takeCacheSkipped'] += 1
        return False

    def _account(self, size):
        self.used += size
        self.job.summary['takeCacheBytes'] = self.used

    def restore_json(self, path, body, signature):
        if path is None or self.path(path.parent.name, path.name) != path:
            return None
        record = _record(path)
        if not record or not isinstance(record.get(body), dict):
            return None
        try:
            return record[body] if digest(record[body]) == record.get(signature) else None
        except (ValueError, RecursionError, TypeError):
            return None

    @_optional
    def save_json(self, path, values):
        if (path is None or self.path(path.parent.name, path.name) != path
                or (path.exists() and not _record(path))):
            self.job.summary['takeCacheSkipped'] += 1
            return
        data = dict(values, owner=_OWNER, key=path.stem)
        raw = (json.dumps(data, ensure_ascii=False, allow_nan=False, indent=2) + '\n').encode('utf-8')
        if self._admit(path, len(raw)):
            before = path.stat().st_size if path.exists() else 0
            atomic(path, lambda out: out.write(raw))
            self._account(len(raw) - before)

    def restore_pcm(self, path, target, max_bytes):
        """Restore only an owned take. A changed cache must not replace a good dataset."""
        if path is None:
            return False
        checksum, receipt = path.with_suffix('.sha256'), path.with_suffix('.receipt')
        try:
            if any(self.path(f.parent.name, f.name) != f or not _plain(f)
                   for f in (path, checksum, receipt)):
                return False
            record = _record(receipt)
            if (not record or checksum.stat().st_size != 64 or path.stat().st_size > max_bytes
                    or checksum.read_text('ascii') != record.get('pcm')):
                return False
            expected = record['pcm']
            if (target.is_file() and target.stat().st_size <= max_bytes
                    and sha(target, self.job.check) == expected):
                return sha(path, self.job.check) == expected

            def write(out):
                h = hashlib.sha256()
                with path.open('rb') as stream:
                    for block in iter(lambda: stream.read(1024 * 1024), b''):
                        self.job.check()
                        if out.tell() + len(block) > max_bytes:
                            raise ValueError('take cache size changed')
                        h.update(block)
                        out.write(block)
                if h.hexdigest() != expected:
                    raise ValueError('take cache checksum changed')

            atomic(target, write)
            return True
        except (OSError, ValueError):
            # Fall back to the original recording. Do not swallow cancellation.
            return False

    @_optional
    def save_pcm(self, path, target):
        # The independent dataset copy is always written first.
        if path is None:
            self.job.summary['takeCacheSkipped'] += 1
            return
        checksum, receipt = path.with_suffix('.sha256'), path.with_suffix('.receipt')
        group = (path, checksum, receipt)
        if any(self.path(file.parent.name, file.name) != file for file in group):
            self.job.summary['takeCacheSkipped'] += 1
            return
        prior = _record(receipt) if receipt.exists() else None
        if any(file.exists() for file in group):
            # Refresh our own damaged checksum only. A replaced recording or
            # one with no verifiable receipt is never a writable target.
            if (not prior or (path.exists() and (path.stat().st_size > target.stat().st_size + 4096
                    or prior.get('pcm') != sha(path, self.job.check)))):
                self.job.summary['takeCacheSkipped'] += 1
                return
        if not self._admit(path, target.stat().st_size + 512):
            return
        before = sum(file.stat().st_size for file in group if file.exists())
        copy_file(target, path)
        value = sha(path, self.job.check)
        put_text(checksum, value)
        put_json(receipt, dict(owner=_OWNER, key=path.stem, pcm=value))
        self._account(sum(file.stat().st_size for file in group) - before)


def take_cache(job):
    if not hasattr(job, '_take_cache'):
        job._take_cache = TakeCache(job)
    return job._take_cache
