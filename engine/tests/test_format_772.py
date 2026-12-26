"""Real bundled codecs and offline conversions, no downloaded fixtures."""
import os
from pathlib import Path
import shutil
import sys
import wave
from zipfile import ZipFile

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import format_base as base
from format_convert import dispatch
from format_archives import _safe_members


def inspect(file):
    return dispatch(dict(op="inspect", paths=[str(file)]))["info"]


def convert(files, dest, fmt, **params):
    dest.mkdir()
    return dispatch(dict(op="run", paths=[str(x) for x in files], dest=str(dest), format=fmt, params=params))


def test_ranges():
    assert base.select_pages("39–41，61,40,1", 959) == [39,40,41,61,1]
    assert base.select_pages("3-1",3) == [3,2,1]
    for expr in ["1,", "0", "1--2", "-2", "1-42", "1 2", "9e1", ""]:
        with pytest.raises(base.ConversionError):
            base.select_pages(expr,41,limit=39)


@pytest.mark.parametrize("name",[
    "..\\target", "/root", "c:/path", "a/../b", "NUL/aaa", "page:ads", "CON .txt",
    "file. ", "aux", "LPT1.png", "a//echo", "//machine/share", "secret\u202etxt",
])
def test_unsafe_paths(name):
    with pytest.raises(base.ConversionError):
        _safe_members([(name,False,1,None)])


def test_arbitrary_file_or_directory_overlap():
    for names in [("Title.txt","title.TXT"), ("a","a/b"), ("A/b","a")]:
        with pytest.raises(base.ConversionError):
            _safe_members([(n,False,2,None) for n in names])
    with pytest.raises(base.ConversionError):
        _safe_members([("large",False,base.MAX_UNPACK+1,None)])


@pytest.mark.parametrize("fmt",["zip","7z"])
def test_pack_split_rejoin_roundtrip(tmp_path,fmt):
    if fmt=="7z":
        pytest.importorskip("py7zr")
    sample=tmp_path/"中文 混合.bin"
    sample.write_bytes(os.urandom(1111111))
    orig=base.sha(sample)
    parts=convert([sample,sample],tmp_path/"pack",fmt,volumeMB=1)["files"]
    all_parts=[tmp_path/"pack"/x["name"] for x in parts]
    assert inspect(all_parts[0])["kind"]=="volume"
    with pytest.raises(base.ConversionError):
        convert(all_parts[1:],tmp_path/"missing","unpack")
    dest=tmp_path/"unpack"
    result=convert(all_parts[::-1],dest,"unpack")["files"][0]
    assert result["files"] == 2
    assert base.sha(dest/result["name"]/"中文 混合 (2).bin")==orig==base.sha(sample)


def test_damaged_and_unsafe_archive(tmp_path):
    file=tmp_path/"archive.zip"
    with ZipFile(file,"w") as z:
        z.writestr("a.txt","SAMPLE-BLOCK")
    file.write_bytes(file.read_bytes().replace(b"SAMPLE-BLOCK",b"DAMAGE-BLOCK"))
    with pytest.raises(Exception):
        convert([file],tmp_path/"crc","test")
    with ZipFile(file,"w") as z:
        z.writestr("../escaped.txt","not allowed")
    with pytest.raises(base.ConversionError):
        convert([file],tmp_path/"unsafe","unpack")
    assert not (tmp_path/"escaped.txt").exists()


def test_space(tmp_path,monkeypatch):
    monkeypatch.setattr(shutil,"disk_usage",lambda _p:type("Drive",(),{"free":64})())
    sample=tmp_path/"sample.txt"
    sample.write_text("No space",encoding="utf8")
    with pytest.raises(base.ConversionError) as err:
        convert([sample],tmp_path/"pack","zip")
    assert err.value.code=="space" and not any((tmp_path/"pack").iterdir())


def test_pdf_roundtrip(tmp_path):
    pytest.importorskip("pypdfium2")
    pytest.importorskip("pypdf")
    from PIL import Image
    samples=[]
    for color in ["red","green","blue"]:
        name=tmp_path/(color+".data")
        Image.new("RGBA",(80,120),color).save(name,format="PNG")
        samples.append(name)
    assert inspect(samples[0])["alpha"]
    data=convert(samples,tmp_path/"pdf","pdf")
    pdf=tmp_path/"pdf"/data["files"][0]["name"]
    assert inspect(pdf)["pages"]==3
    out=convert([pdf],tmp_path/"extract","png",pages="3,1",rotate=90,dpi=72)
    assert [f["suffix"] for f in out["files"]]==["-p0003","-p0001"]
    with Image.open(tmp_path/"extract"/out["files"][0]["name"]) as img:
        assert img.width>img.height and img.getpixel((img.width//2,img.height//2))[2]>200
    out=convert([pdf,pdf],tmp_path/"merged","pdf",pages="3-2")
    assert inspect(tmp_path/"merged"/out["files"][0]["name"])["pages"]==4
    out=convert([pdf],tmp_path/"embedded","images")
    assert len(out["files"])==3
    with pytest.raises(base.ConversionError) as err:
        convert([pdf],tmp_path/"txt","txt")
    assert err.value.code=="noText"


def test_office_markup_is_inert(tmp_path):
    pytest.importorskip("defusedxml")
    src=tmp_path/"文稿.docx"
    def make(contents,macro=False):
        with ZipFile(src,"w") as doc:
            doc.writestr("[Content_Types].xml","<Types/>")
            doc.writestr("word/document.xml",contents)
            doc.writestr("word/_rels/document.xml.rels",'<rels><r Id="a" Target="https://example.org" TargetMode="External"/></rels>')
            if macro:doc.writestr("word/vbaProject.bin","blocked")
    text="<document><body><p><t>汉字 &lt;script&gt;print()&lt;/script&gt;</t></p></body></document>"
    make(text)
    out=tmp_path/"out"
    assert convert([src],out,"pdf")["print"]
    page=(out/"print.html").read_text(encoding="utf8")
    assert "汉字" in page and "<script>" not in page and "https:" not in page
    make(text,True)
    with pytest.raises(base.ConversionError) as err:
        inspect(src)
    assert err.value.code=="macros"
    make('<!DOCTYPE document [<!ENTITY a "x">]>'+text)
    with pytest.raises(Exception):
        inspect(src)


def test_audio_intervals(tmp_path):
    pytest.importorskip("imageio_ffmpeg")
    src=tmp_path/"静音 样本.wav"
    with wave.open(str(src),"wb") as out:
        out.setnchannels(2);out.setsampwidth(2);out.setframerate(24000);out.writeframes(bytes(4*48000))
    opts=inspect(src)
    assert opts["kind"]=="audio" and opts["audio"][0]["rate"]==24000
    dest=tmp_path/"out"
    data=convert([src],dest,"wav",start=.25,end=1.75,split=.5,channels=1,rate=16000)
    assert len(data["files"])==3
    for f in data["files"]:
        with wave.open(str(dest/f["name"])) as wav:
            assert (wav.getframerate(),wav.getnchannels(),wav.getnframes())==(16000,1,8000)
