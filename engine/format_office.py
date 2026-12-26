"""Read a small, static OOXML subset. No macros, links, OLE, templates or external media.
Page layout is deliberately approximate. Chromium prints the isolated, generated document.
"""
import base64
from html import escape
from io import BytesIO
from pathlib import PurePosixPath
import posixpath
import re
import zipfile

from defusedxml import ElementTree as ET
from format_base import check, MIB, progress, require_space, MAX_PIXELS
from format_archives import _zip_items, _safe_members
from format_pages import open_image

LIMIT = 32*MIB
XML = {"docx": "word/document.xml", "pptx": "ppt/presentation.xml", "xlsx": "xl/workbook.xml"}


def _tag(e):
    return e.tag.rsplit("}", 1)[-1]


def _text(elem):
    return "".join((e.text or "") if _tag(e) == "t" else
                   "\n" if _tag(e) in ("br", "cr") else "\t" if _tag(e) == "tab" else ""
                   for e in elem.iter())


def _attr(e, key):
    return next((v for k, v in e.attrib.items() if k.rsplit("}", 1)[-1] == key), "")


def _rel_id(e):
    return next((v for k, v in e.attrib.items() if k.endswith("}id")), "")


def detect(file):
    with zipfile.ZipFile(file) as z:
        names = set(z.namelist())
        if "[Content_Types].xml" in names:
            return next((kind for kind, member in XML.items() if member in names), None)
    return None


class Document:
    def __init__(self, archive, kind, summary=False):
        self.z = archive
        self.kind = kind
        self.summary = summary
        records, size = _safe_members(_zip_items(self.z))
        check(len(records) <= 3000 and size <= 192*MIB, "tooLarge")
        check(not any(k.endswith(("vbaproject.bin", "vbasignature.bin")) for k in records), "macros")
        self.names = set(self.z.namelist())
        self.media = 0
        self.bytes = 0
        self.blocks = 0
        self.sample = []
        self.notes = {"officeLayout"}
        self.content = []

    def xml(self, path):
        check(path in self.names, "officeInvalid")
        info = self.z.getinfo(path)
        check(info.file_size <= LIMIT, "tooLarge")
        return ET.fromstring(self.z.read(info), forbid_dtd=True)

    def rels(self, path):
        member = PurePosixPath(path)
        relfile = (member.parent/"_rels"/(member.name+".rels")).as_posix()
        refs = {}
        if relfile in self.names:
            for e in self.xml(relfile):
                raw = e.get("Target", "")
                if e.get("TargetMode", "").lower() == "external" or ":" in raw or "\\" in raw:
                    self.notes.add("externalIgnored")
                    continue
                target = posixpath.normpath(posixpath.join(str(member.parent), raw)).lstrip("/")
                if target in self.names and not target.startswith("../"):
                    refs[e.get("Id", "")] = target
        return refs

    def write(self, markup, sample=""):
        self.bytes += len(markup)
        check(self.bytes <= 64*MIB, "tooLarge")
        if not self.summary:
            self.content.append(markup)
        if len(self.sample) < 8 and sample.strip():
            self.sample.append(sample.strip()[:130])
        self.blocks += 1
        check(self.blocks <= 50000, "tooLarge")

    def pictures(self, elem, refs):
        for e in elem.iter():
            if _tag(e) != "blip":
                continue
            path = refs.get(_attr(e, "embed"))
            if not path or "/media/" not in path or not path.lower().endswith((".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif")):
                self.notes.add("imageIgnored")
                continue
            check(self.z.getinfo(path).file_size <= 16*MIB, "tooLarge")
            if not self.summary:
                from PIL import ImageOps
                with open_image(BytesIO(self.z.read(path))) as im:
                    check(im.width*im.height <= min(MAX_PIXELS, 20000000), "pixelLimit")
                    im.thumbnail((1800, 1500))
                    out = BytesIO()
                    ImageOps.exif_transpose(im).convert("RGBA").save(out, "PNG")
                data = base64.b64encode(out.getvalue()).decode("ascii")
                self.write('<img src="data:image/png;base64,'+data+'">')
            self.media += 1
            check(self.media <= 128, "tooLarge")

    def table(self, elem):
        self.write("<table>")
        for row in elem:
            if _tag(row) != "tr":
                continue
            strings = [_text(cell) for cell in row if _tag(cell) == "tc"]
            check(len(strings) <= 256, "tooLarge")
            self.write("<tr>"+"".join("<td>"+escape(cell)+"</td>" for cell in strings)+"</tr>",
                       " · ".join(strings))
        self.write("</table>")

    def word(self):
        path = XML["docx"]
        refs = self.rels(path)
        body = self.xml(path).find("{*}body")
        check(body is not None, "officeInvalid")
        for block in body:
            if _tag(block) == "tbl":
                self.table(block)
            elif _tag(block) == "p":
                style = next((_attr(e, "val").lower() for e in block.iter() if _tag(e) == "pStyle"), "")
                tag = "h1" if style in ("title", "heading1", "1", "标题1") else \
                    "h2" if style in ("heading2", "2", "标题2") else "p"
                text = _text(block)
                self.write("<"+tag+">"+escape(text)+"</"+tag+">", text)
            self.pictures(block, refs)
            if any(_tag(e) == "br" and _attr(e, "type") == "page" for e in block.iter()):
                self.write('<div class="break"></div>')

    def slides(self):
        path = XML["pptx"]
        refs = self.rels(path)
        slides = [refs.get(_rel_id(e)) for e in self.xml(path).iter() if _tag(e) == "sldId"]
        check(0 < len(slides) <= 500, "officeInvalid")
        for i, path in enumerate(slides):
            root = self.xml(path)
            self.write('<section class="slide">')
            first = True
            for shape in root.iter():
                if _tag(shape) == "sp":
                    for para in shape.iter():
                        if _tag(para) == "p":
                            text = _text(para)
                            if text.strip():
                                tag = "h1" if first else "p"
                                self.write("<"+tag+">"+escape(text)+"</"+tag+">", text)
                                first = False
                elif _tag(shape) == "tbl":
                    self.table(shape)
            self.pictures(root, self.rels(path))
            self.write("</section>")
            if not self.summary:
                progress(.5*(i+1)/len(slides))

    def sheets(self):
        path = XML["xlsx"]
        refs = self.rels(path)
        shared = []
        if "xl/sharedStrings.xml" in self.names:
            shared = [_text(e) for e in self.xml("xl/sharedStrings.xml") if _tag(e) == "si"]
        sheets = [(e.get("name", ""), refs.get(_rel_id(e))) for e in self.xml(path).iter()
                  if _tag(e) == "sheet" and e.get("state", "visible") == "visible"]
        check(0 < len(sheets) <= 256, "officeInvalid")
        for i, (name, path) in enumerate(sheets):
            root = self.xml(path)
            self.write("<section><h2>"+escape(name)+"</h2><table>", name)
            for row in root.iter():
                if _tag(row) != "row" or row.get("hidden") == "1":
                    continue
                fields = []
                for cell in row:
                    if _tag(cell) != "c":
                        continue
                    col = 0
                    for char in re.match("[A-Z]*", cell.get("r", ""))[0]:
                        col = col*26+ord(char)-64
                        check(col <= 256, "tooLarge")
                    fields.extend([""]*max(0, col-len(fields)-1))
                    value = cell.findtext("{*}v", "")
                    t = cell.get("t")
                    if t == "s":
                        check(value.isdigit() and 0 <= int(value) < len(shared), "officeInvalid")
                        value = shared[int(value)]
                    elif t == "inlineStr":
                        value = _text(cell)
                    elif t == "b":
                        value = "TRUE" if value == "1" else "FALSE"
                    elif not value and cell.find("{*}f") is not None:
                        value = "=" + cell.findtext("{*}f", "")
                    fields.append(value or "")
                check(len(fields) <= 256, "tooLarge")
                if fields:
                    self.write("<tr>"+"".join("<td>"+escape(x)+"</td>" for x in fields)+"</tr>",
                               " · ".join(fields))
            self.write("</table>")
            refs2 = self.rels(path)
            for elem in root.iter():
                if _tag(elem) == "drawing":
                    target = refs2.get(_rel_id(elem))
                    if target:
                        self.pictures(self.xml(target), self.rels(target))
            self.write("</section>")
            if not self.summary:
                progress(.5*(i+1)/len(sheets))

    def read(self):
        {"xlsx": self.sheets, "docx": self.word, "pptx": self.slides}[self.kind]()
        check(self.sample or self.media, "officeEmpty")

    def html(self):
        # All text is HTML-escaped and the only retained URLs are re-encoded PNGs.
        heading = """<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">
<style>@page{size:A4 %s;margin:15mm}
*{box-sizing:border-box}body{margin:0;font:11pt/1.62 'Microsoft YaHei','Noto Sans CJK SC',sans-serif;color:rgb(29 39 56);overflow-wrap:anywhere}
section+section{break-before:page}p,h1,h2,td{white-space:pre-wrap;margin:0 0 6pt}p:empty{min-height:1em}
h1,h2{color:rgb(40 69 99);line-height:1.36;break-after:avoid}h1{font-size:21pt}h2{font-size:15pt}
img{max-width:100%%;max-height:126mm;display:block;object-fit:contain;margin:3mm auto;break-inside:avoid}
table{border-collapse:collapse;width:100%%;font-size:9.5pt;margin:3mm 0}tr{break-inside:avoid}
td{padding:2.5pt 5pt;border:0.55pt solid rgb(187 197 210);overflow-wrap:anywhere}tr:first-child{background:rgb(229 237 245);font-weight:600}tr:nth-child(2n){background:rgb(245 248 250)}
.break{break-after:page}.slide{font-size:14pt}.slide h1{margin:5mm 0 7mm;border-bottom:1pt solid rgb(154 175 199);padding-bottom:3mm}
</style></head><body>""" % ("portrait" if self.kind == "docx" else "landscape")
        return heading+"".join(self.content)+"</body></html>"


def inspect_office(file, kind):
    with zipfile.ZipFile(file) as z:
        doc = Document(z, kind, True)
        doc.read()
        return dict(kind="office", codec=kind, formats=["pdf"], sample=doc.sample,
                    images=doc.media, warnings=sorted(doc.notes))


def prepare(file, dest, kind):
    require_space(dest, file.stat().st_size + 96*MIB)
    with zipfile.ZipFile(file) as z:
        doc = Document(z, kind)
        doc.read()
        (dest / "print.html").write_text(doc.html(), encoding="utf-8")
        return sorted(doc.notes)
