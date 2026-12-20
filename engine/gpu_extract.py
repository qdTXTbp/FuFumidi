"""Extract an inference package into a fresh directory using the bundled Python."""
import os
from pathlib import Path, PurePosixPath, PureWindowsPath
import shutil
import stat
import sys
import zipfile


def extract(package, folder):
    folder = Path(folder).resolve(strict=True)
    if any(folder.iterdir()):
        raise ValueError('Expected a fresh staging directory')
    with zipfile.ZipFile(package) as archive:
        entries = []
        names = set()
        used = 0
        for member in archive.infolist():
            path = PurePosixPath(member.filename.replace('\\', '/'))
            if (path.is_absolute() or not path.parts or '..' in path.parts or
                    any(':' in p or p != p.rstrip(' .') for p in path.parts) or
                    stat.S_ISLNK(member.external_attr >> 16)):
                raise ValueError('Invalid ZIP entry')
            if path.parts[0] not in ('site-packages', 'assets'):
                continue
            dest = folder.joinpath(*path.parts)
            if (any(PureWindowsPath(p).is_reserved() for p in path.parts)
                    or str(dest).casefold() in names):
                raise ValueError('Invalid or duplicate ZIP entry')
            names.add(str(dest).casefold())
            used += member.file_size
            if used > 16 * 1024**3 or len(names) > 200000:
                raise ValueError('Package exceeds extraction budget')
            if not member.is_dir():
                entries.append((member, dest))
        if used > shutil.disk_usage(folder).free:
            raise OSError('Insufficient disk space')
        for member, dest in entries:
            # Native Windows long paths also work without a group policy change.
            target = Path('\\\\?\\' + str(dest)) if os.name == 'nt' and dest.drive.endswith(':') else dest
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(member) as src, target.open('xb') as dst:
                shutil.copyfileobj(src, dst, 1024 * 1024)
        if not (folder / 'site-packages').is_dir():
            raise ValueError('Missing site-packages')


if __name__ == '__main__':
    try:
        extract(*sys.argv[1:])
    except Exception as error:
        print(str(error)[:360], file=sys.stderr)
        sys.exit(1)
