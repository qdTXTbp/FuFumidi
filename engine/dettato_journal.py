"""Local, bounded, data-only checkpoints for the user's transcription queue.

The caller supplies an opaque queue id, never an output directory. The model's
unpadded and padded sample indices are stored as integers. No source sound,
absolute path, Python object or credentials are persisted.
"""
from bisect import bisect_right
import hashlib
import json
import os
from pathlib import Path
import re
import tempfile
from types import SimpleNamespace

import numpy as np

_MAX_BYTES = 16 * 1024**2
_ID = re.compile(r"[a-f0-9]{32}")


def _dump(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"),
                      sort_keys=True, allow_nan=False).encode("utf-8")


def _safe_dir(path):
    path.mkdir(exist_ok=True)
    if not path.is_dir() or path.is_symlink() or (hasattr(path, "is_junction") and path.is_junction()):
        raise OSError("恢复目录无效")
    return path


def _fingerprint(file):
    h = hashlib.sha256()
    import pause_gate
    with Path(file).open("rb") as f:
        stat = os.fstat(f.fileno())
        while block := f.read(4 * 1024**2):
            pause_gate.wait()
            h.update(block)
        after = os.fstat(f.fileno())
        if (stat.st_size, stat.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
            raise OSError("音源已改变")
    return h.hexdigest()


def _track(t):
    if not isinstance(t.get("name"),str) or len(t["name"]) > 512 or type(t.get("is_drum")) is not bool:
        raise ValueError
    program = t.get("program")
    if type(program) is not int or not 0 <= program <= 127:
        raise ValueError
    # A flattened or ragged record must not become a different set of notes.
    notes = t["notes"]
    if not isinstance(notes, list):
        raise ValueError
    rows = np.asarray(notes, dtype=np.float64) if notes else np.empty((0, 4))
    if (rows.ndim != 2 or rows.shape[1] != 4 or not np.isfinite(rows).all()
            or (rows < 0).any() or (rows[:, 1] <= rows[:, 0]).any() or (rows[:, 2:] > 127).any()):
        raise ValueError
    return SimpleNamespace(name=t["name"], program=program, is_drum=t["is_drum"], notes=rows)


class Journal:
    @classmethod
    def open(cls, identifier, source, rate, frames, mode, model, log=None):
        base = os.environ.get("FUFUMIDI_DATA_ROOT")
        if not base or not isinstance(identifier, str) or not _ID.fullmatch(identifier):
            return None
        try:
            folder = _safe_dir(Path(base).resolve(strict=True) / "transcription-recovery")
            folder = _safe_dir(folder / identifier)
            spec = dict(schema=1, algorithm="dettato-core-v2", job=identifier,
                        audio=_fingerprint(source), samples=int(frames), sampleRate=int(rate),
                        model="2.0.1", components=hashlib.sha256(_dump(model)).hexdigest(), parts=mode)
            run = hashlib.sha256(_dump(spec)).hexdigest()
            return cls(_safe_dir(folder/run), spec, log)
        except OSError:
            if log:
                log("[Dettato] 无法创建恢复目录，本次将继续处理但不写断点")
            return None

    def __init__(self, folder, spec, log):
        self.folder = folder
        self.spec = spec
        self.log = log
        self.enabled = True
        self.used = set()
        self._starts = None

    def _core(self, start, end):
        rate, total = self.spec["sampleRate"], self.spec["samples"]
        return dict(start=start, end=end, left=max(0,start-4*rate), right=min(total,end+4*rate),
                    startSec=start/rate, endSec=end/rate)

    def limit_end(self, start, end):
        """A larger retry window must not consume a valid core beyond a gap."""
        if self._starts is None:
            try:
                # Index only pre-existing frame names, once per resumed job.
                self._starts = sorted(int(p.stem) for p in self.folder.iterdir()
                                      if re.fullmatch(r"[1-9][0-9]{0,18}\.json", p.name))
            except OSError:
                self._starts = []
        index = bisect_right(self._starts, start)
        while index < len(self._starts) and self._starts[index] < end:
            candidate = self._starts[index]
            if self._read(candidate, consume=False) is not None:
                return candidate
            index += 1
        return end

    def read(self, start):
        return self._read(start, consume=True)

    def _read(self, start, *, consume):
        file = self.folder / (str(start)+".json")
        try:
            if file.is_symlink() or not file.is_file() or file.stat().st_size > _MAX_BYTES:
                return None
            with file.open("rb") as f:
                data = json.loads(f.read(_MAX_BYTES))
            checksum = data.pop("checksum")
            if checksum != hashlib.sha256(_dump(data)).hexdigest() or data["spec"] != self.spec:
                raise ValueError
            end = data["core"]["end"]
            if type(end) is not int or not start < end <= min(
                    start+60*self.spec["sampleRate"],self.spec["samples"]):
                raise ValueError
            tracks, device = data["tracks"], data["device"]
            if (data["core"] != self._core(start,end) or not isinstance(tracks, list)
                    or len(tracks) > 1024 or not isinstance(device, str)
                    or not re.fullmatch(r"[a-zA-Z][a-zA-Z0-9_]{0,31}(?::[0-9]{1,4})?", device)):
                raise ValueError
            obj = SimpleNamespace(tracks=[_track(t) for t in tracks], info={})
            if consume:
                self.used.add(file)
            return end, obj, device
        except (ValueError, TypeError, AttributeError, KeyError, IndexError,
                OverflowError, OSError, RecursionError):
            if self.log:
                self.log("[Dettato] 分段断点无效，重新计算此段")
            return None

    def write(self, start, end, result, device):
        if not self.enabled:
            return
        tmp = None
        try:
            tracks = [dict(name=t.name,program=int(t.program),is_drum=bool(t.is_drum),
                           notes=np.asarray(t.notes,dtype=np.float64).reshape(-1,4).tolist())
                      for t in result.tracks]
            data = dict(spec=self.spec, core=self._core(start,end), tracks=tracks, device=str(device))
            data["checksum"] = hashlib.sha256(_dump(data)).hexdigest()
            content = _dump(data)
            if len(content) > _MAX_BYTES:
                raise ValueError
            dest = self.folder / (str(start)+".json")
            with tempfile.NamedTemporaryFile(dir=self.folder,delete=False,
                                             prefix="core-",suffix=".pending") as f:
                tmp = Path(f.name)
                f.write(content)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, dest)
            self.used.add(dest)
        except (ValueError, OSError, TypeError):
            self.enabled = False
            if self.log:
                self.log("[Dettato] 无法保存新断点，保留已有进度并继续处理")
        finally:
            if tmp:
                try:
                    tmp.unlink(missing_ok=True)
                except OSError:
                    pass

    def finish(self):
        # Success only. Never remove other fingerprints, unknown files, or
        # checkpoints belonging to an interrupted job.
        for file in self.used:
            try:
                file.unlink(missing_ok=True)
            except OSError:
                pass
        for folder in (self.folder,self.folder.parent):
            try:
                folder.rmdir()
            except OSError:
                pass
