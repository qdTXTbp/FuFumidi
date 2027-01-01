"""Handle one known Windows overlay upgrade without touching the Python tree.

Torch 2.15 shipped a package where 2.11 ships a module. Windows installers
preserve unknown files. Python prefers the leftover directory over the new
file, so a valid CPU wheel can fail before the first GPU check even starts.
"""
import base64
import hashlib
import importlib.util
from pathlib import Path
import sys


class _DebugModule:
    name = "torch.utils._debug_mode"

    def __init__(self, folder):
        self.folder = folder

    def find_spec(self, fullname, path=None, target=None):
        if fullname != self.name or not path:
            return None
        # Respect the package Python actually chose, including GPU overlays.
        if Path(next(iter(path))).resolve() != self.folder:
            return None
        return importlib.util.spec_from_file_location(fullname, self.folder / "_debug_mode.py")


def recover(root=None):
    """Only the shipped 2.11 CPU wheel is eligible. Never redirect a GPU site."""
    try:
        site = (Path(root) if root is not None else Path(sys.executable).parent / "Lib" / "site-packages")
        folder = site / "torch" / "utils"
        if not (folder / "_debug_mode" / "__init__.py").is_file():
            return False
        source = folder / "_debug_mode.py"
        if not source.is_file() or source.stat().st_size > 512 * 1024:
            return False
        if "__version__ = '2.11.0+cpu'" not in (site / "torch" / "version.py").read_text(encoding="utf-8"):
            return False
        digest = base64.urlsafe_b64encode(hashlib.sha256(source.read_bytes()).digest()).decode().rstrip("=")
        line = f"torch/utils/_debug_mode.py,sha256={digest},{source.stat().st_size}"
        record = site / "torch-2.11.0+cpu.dist-info" / "RECORD"
        with record.open(encoding="utf-8") as stream:
            if not any(x.rstrip() == line for x in stream):
                return False
        folder = folder.resolve()
        if not any(isinstance(x, _DebugModule) and x.folder == folder for x in sys.meta_path):
            sys.meta_path.insert(0, _DebugModule(folder))
        return True
    except (OSError, UnicodeError, RuntimeError):
        return False
