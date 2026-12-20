"""Offline GPU package importer, with no GPU or native runtime required."""
import stat
from zipfile import ZipFile, ZipInfo

import pytest

from gpu_extract import extract


def test_extract_zip64_inference_files(tmp_path):
    package = tmp_path / "package.zip"
    stage = tmp_path / "stage"
    stage.mkdir()
    with ZipFile(package, "w") as z:
        with z.open("site-packages/torch/lib/mock.dll", "w", force_zip64=True) as out:
            out.write(b"runtime")
        z.writestr("assets/manifest.json", b"{}")
        z.writestr("readme.md", b"outside runtime")
    extract(package, stage)
    assert (stage / "site-packages/torch/lib/mock.dll").read_bytes() == b"runtime"
    assert (stage / "assets/manifest.json").read_bytes() == b"{}"
    assert not (stage / "readme.md").exists()
    with pytest.raises(ValueError, match="fresh"):
        extract(package, stage)


@pytest.mark.parametrize("entry", [
    "../escape", "site-packages\\..\\escape", "/absolute", "C:/absolute",
    "site-packages/aux/name.txt", "site-packages/hidden:stream",
    "site-packages/tool. /x", "site-packages/FILE.DLL", "site-packages/link",
])
def test_reject_invalid_members_before_writing(tmp_path, entry):
    stage = tmp_path / "stage"
    stage.mkdir()
    package = tmp_path / "package.zip"
    with ZipFile(package, "w") as z:
        z.writestr("site-packages/file.dll", b"valid")
        info = ZipInfo(entry)
        if entry.endswith("/link"):
            info.external_attr = (stat.S_IFLNK | 0o777) << 16
        z.writestr(info, b"invalid")
    with pytest.raises(ValueError, match="Invalid"):
        extract(package, stage)
    assert not list(stage.iterdir())
    assert not (tmp_path / "escape").exists()


def test_reject_missing_site(tmp_path):
    stage = tmp_path / "stage"
    stage.mkdir()
    package = tmp_path / "package.zip"
    with ZipFile(package, "w") as z:
        z.writestr("readme.md", b"text only")
    with pytest.raises(ValueError, match="Missing"):
        extract(package, stage)
