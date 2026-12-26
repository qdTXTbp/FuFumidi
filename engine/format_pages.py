"""Bounded image transforms and page-at-a-time PDF exports."""
from contextlib import contextmanager
import math
import warnings
import zlib

from format_base import (check, number, option, preview, progress, require_space, select_pages,
                         ConversionError, MIB, IMAGES, MAX_PIXELS, MAX_FILES)

READABLE = ("JPEG", "PNG", "WEBP", "BMP", "GIF", "TIFF", "AVIF", "ICO")
SAVE_AS = {"jpg": "JPEG", "png": "PNG", "webp": "WEBP", "bmp": "BMP", "gif": "GIF"}


def writable():
    from PIL import Image
    Image.init()
    return [fmt for fmt in IMAGES if SAVE_AS[fmt] in Image.SAVE]


def _size(w, h):
    check(w > 0 and h > 0 and w*h <= MAX_PIXELS and max(w, h) <= 32000, "pixelLimit")


def _rotate(p):
    return option(p.get("rotate"), (0, 90, 180, 270), 0)


@contextmanager
def open_image(file):
    from PIL import Image
    with warnings.catch_warnings():
        warnings.simplefilter("error", Image.DecompressionBombWarning)
        with Image.open(file, formats=READABLE) as image:
            _size(*image.size)
            yield image


def inspect_image(file):
    from PIL import ImageOps
    with open_image(file) as image:
        animated = bool(getattr(image, "is_animated", False))
        alpha = "A" in image.getbands() or "transparency" in image.info
        thumb = ImageOps.exif_transpose(image)
        return dict(kind="image", codec=image.format, width=thumb.width, height=thumb.height,
                    alpha=alpha, animated=animated, metadata=bool(image.getexif() or
                    any(t in image.info for t in ("icc_profile", "exif", "comment", "xmp"))),
                    formats=[*writable(), "pdf"], preview=preview(thumb))


def _flat(image, background):
    from PIL import Image
    if "A" not in image.getbands() and "transparency" not in image.info:
        return image.convert("RGB")
    src = image.convert("RGBA")
    base = Image.new("RGB", src.size, background)
    base.paste(src, mask=src.getchannel("A"))
    return base


def _transform(image, p):
    from PIL import Image, ImageOps
    src = ImageOps.exif_transpose(image)
    turn = _rotate(p)
    if turn:
        src = src.transpose({90: Image.Transpose.ROTATE_270, 180: Image.Transpose.ROTATE_180,
                             270: Image.Transpose.ROTATE_90}[turn])
    w = number(p.get("width"), 0, 32000, integer=True)
    h = number(p.get("height"), 0, 32000, integer=True)
    mode = "RGBA" if "transparency" in src.info or "A" in src.getbands() else "RGB"
    if src.mode != mode:
        src = src.convert(mode)
    if w or h:
        scale = min(w/src.width if w else math.inf, h/src.height if h else math.inf)
        dims = (max(1, round(src.width*scale)), max(1, round(src.height*scale)))
        _size(*dims)
        if src.size != dims:
            src = src.resize(dims, Image.Resampling.LANCZOS)
    return src


def _save(image, output, fmt, p):
    from PIL import Image
    check(fmt in writable(), "unsupported")
    quality = number(p.get("quality"), 1, 100, 90, integer=True)
    image.info.clear()  # Never carry EXIF locations, stale orientation or embedded thumbnails.
    kwargs = {}
    if fmt in ("jpg", "bmp"):
        image = _flat(image, option(p.get("background"), ("white", "black"), "white"))
    if fmt == "jpg":
        kwargs.update(quality=quality, progressive=True, subsampling=0 if quality >= 90 else 2)
    elif fmt == "webp":
        kwargs.update(quality=quality, lossless=bool(p.get("lossless")))
    elif fmt == "png":
        kwargs.update(compress_level=6)
    elif fmt == "gif" and image.mode == "RGBA":
        # Reserve one palette entry for fully transparent pixels.
        mask = image.getchannel("A").point(lambda a: 255 if a < 128 else 0)
        image = image.convert("RGB").quantize(colors=255)
        image.paste(255, mask=mask)
        kwargs.update(transparency=255)
    require_space(output.parent, image.width*image.height*4)
    image.save(output, format=SAVE_AS[fmt], **kwargs)
    with Image.open(output, formats=[SAVE_AS[fmt]]) as readback:
        check(readback.size == image.size, "verify")
        readback.load()


def convert_image(inputs, dest, fmt, p):
    if fmt == "pdf":
        return images_pdf(inputs, dest, p)
    check(len(inputs) == 1, "invalid")
    output = dest / ("result." + option(fmt, IMAGES, "png"))
    with open_image(inputs[0]) as image:
        notes = ["firstFrame"] if getattr(image, "is_animated", False) else []
        _save(_transform(image, p), output, fmt, p)
    return [(output, "")], notes


class _PDF:
    """Stream lossless RGB images into independent A4 pages. No full album in memory."""
    def __init__(self, file):
        self.stream = file
        self.offsets = {}
        self.count = 0
        file.write(b"%PDF-1.5\n%\xe2\xe3\xcf\xd3\n")
        self._object(1, b"<< /Type /Catalog /Pages 2 0 R >>")

    def _begin(self, n):
        self.offsets[n] = self.stream.tell()
        self.stream.write(b"%d 0 obj\n" % n)

    def _object(self, n, data):
        self._begin(n)
        self.stream.write(data + b"\nendobj\n")

    def page(self, image, margin):
        page = 3 + self.count * 4
        w, h = image.size
        pw, ph = (595.28, 841.89) if w <= h else (841.89, 595.28)
        scale = min((pw - 2*margin)/w, (ph - 2*margin)/h)
        a, b = w*scale, h*scale
        ops = b"q %.5f 0 0 %.5f %.5f %.5f cm /I Do Q" % (a, b, (pw-a)/2, (ph-b)/2)
        self._object(page, (b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 %.2f %.2f] "
                    b"/Resources << /XObject << /I %d 0 R >> >> /Contents %d 0 R >>") %
                    (pw, ph, page+2, page+1))
        self._object(page+1, b"<< /Length %d >>\nstream\n" % len(ops) + ops + b"\nendstream")
        self._begin(page+2)
        stream = self.stream
        stream.write((b"<< /Type /XObject /Subtype /Image /Width %d /Height %d /ColorSpace /DeviceRGB "
                     b"/BitsPerComponent 8 /Filter /FlateDecode /Length %d 0 R >>\nstream\n") %
                     (w, h, page+3))
        first = stream.tell()
        compressor = zlib.compressobj(5)
        for y in range(0, h, 128):
            stream.write(compressor.compress(image.crop((0, y, w, min(y+128, h))).tobytes()))
        stream.write(compressor.flush())
        length = stream.tell()-first
        stream.write(b"\nendstream\nendobj\n")
        self._object(page+3, b"%d" % length)
        self.count += 1

    def finish(self):
        kids = b" ".join(b"%d 0 R" % (3+i*4) for i in range(self.count))
        self._object(2, b"<< /Type /Pages /Count %d /Kids [" % self.count + kids + b"] >>")
        start = self.stream.tell()
        size = len(self.offsets)+1
        self.stream.write(b"xref\n0 %d\n0000000000 65535 f \n" % size)
        for n in range(1, size):
            self.stream.write(b"%010d 00000 n \n" % self.offsets[n])
        self.stream.write(b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (size, start))


def images_pdf(inputs, dest, p):
    output = dest / "result.pdf"
    notes = []
    margin = number(p.get("margin"), 0, 40, 8) * 72 / 25.4
    require_space(dest, sum(f.stat().st_size for f in inputs))
    with output.open("xb") as stream:
        writer = _PDF(stream)
        for i, file in enumerate(inputs):
            with open_image(file) as image:
                if getattr(image, "is_animated", False):
                    notes = ["firstFrame"]
                page = _flat(_transform(image, p), "white")
                require_space(dest, 3*page.width*page.height + MIB)
                writer.page(page, margin)
                del page
            progress((i+1)/len(inputs)*.9)
        writer.finish()
    verify_pdf(output, len(inputs))
    return [(output, "")], notes


@contextmanager
def _pdf(file):
    import pypdfium2 as pdfium
    try:
        doc = pdfium.PdfDocument(str(file))
    except pdfium.PdfiumError as err:
        raise ConversionError("pdfLocked" if "password" in str(err).lower() else "pdfInvalid") from err
    try:
        check(len(doc) > 0, "pdfInvalid")
        yield doc
    finally:
        doc.close()


def verify_pdf(file, expected=None):
    with _pdf(file) as doc:
        check(not expected or len(doc) == expected, "verify")
        check(len(doc) <= 4096, "pageLimit")
        for i in range(len(doc)):
            w, h = doc.get_page_size(i)
            check(math.isfinite(w+h) and min(w, h) > 0, "verify")
            page = doc[i]
            try:
                bmp = page.render(scale=64/max(w, h))
                bmp.close()
            finally:
                page.close()
        return len(doc)


def _bitmap(page, scale, turn):
    w, h = page.get_size()
    _size(math.ceil(w*scale), math.ceil(h*scale))
    bitmap = page.render(scale=scale, rotation=turn)
    try:
        return bitmap.to_pil().copy()
    finally:
        bitmap.close()


def inspect_pdf(file, page=1):
    with _pdf(file) as doc:
        n = number(page, 1, len(doc), 1, integer=True)
        source = doc[n-1]
        try:
            w, h = source.get_size()
            check(min(w, h) > 0 and math.isfinite(w+h), "pdfInvalid")
            sample = _bitmap(source, min(800/w, 440/h), 0)
            return dict(kind="pdf", pages=len(doc), width=round(w), height=round(h), page=n,
                        formats=["png", "jpg", "webp", "pdf", "txt", "images"], preview=preview(sample))
        finally:
            source.close()


def _copy_pages(inputs, dest, p):
    import pypdf
    from contextlib import ExitStack
    split = bool(p.get("splitPages"))
    turn = _rotate(p)
    check(not split or len(inputs) == 1, "invalid")
    check(sum(f.stat().st_size for f in inputs) < 512*MIB, "tooLarge")
    require_space(dest, sum(f.stat().st_size for f in inputs)*2)
    results = []
    with ExitStack() as stack:
        sources = []
        for f in inputs:
            reader = pypdf.PdfReader(stack.enter_context(f.open("rb")))
            check(not reader.is_encrypted, "pdfLocked")
            pages = select_pages(p.get("pages", ""), len(reader.pages))
            sources.extend((reader, n) for n in pages)
            check(len(sources) <= 2000, "pageLimit")
        for i, (reader, n) in enumerate(sources):
            if split or not i:
                writer = pypdf.PdfWriter()
            copy = writer.add_page(reader.pages[n-1], excluded_keys=("/AA", "/Annots", "/OpenAction", "/PresSteps"))
            if turn:
                copy.rotate(turn)
            if split or i+1 == len(sources):
                output = dest / ("result-%04d.pdf" % n if split else "result.pdf")
                require_space(dest, 2*MIB)
                with output.open("xb") as stream:
                    writer.write(stream)
                writer.close()
                verify_pdf(output, 1 if split else len(sources))
                results.append((output, "-p%04d" % n if split else ""))
            progress((i+1)/len(sources)*.96)
    return results, ["pdfStatic"]


def convert_pdf(inputs, dest, fmt, p):
    if fmt == "pdf":
        return _copy_pages(inputs, dest, p)
    check(len(inputs) == 1, "invalid")
    check(fmt in ("txt", "images", "png", "jpg", "webp"), "invalid")
    dpi = number(p.get("dpi"), 72, 600, 180, integer=True)
    results = []
    with _pdf(inputs[0]) as doc:
        pages = select_pages(p.get("pages", ""), len(doc))
        if fmt in IMAGES:
            pixels = 0
            for n in pages:
                w, h = doc.get_page_size(n-1)
                w, h = math.ceil(w*dpi/72), math.ceil(h*dpi/72)
                _size(w, h)
                pixels += w*h
            require_space(dest, pixels*3)
        text = dest/"result.txt"
        text_found = False
        for i, n in enumerate(pages):
            page = doc[n-1]
            try:
                if fmt == "txt":
                    region = page.get_textpage()
                    try:
                        check(region.count_chars() < 2_000_000, "tooLarge")
                        content = region.get_text_bounded()
                    finally:
                        region.close()
                    text_found = text_found or bool(content.strip())
                    with text.open("a", encoding="utf-8", newline="\n") as f:
                        f.write(("\n\f\n" if i else "") + content.replace("\r\n", "\n"))
                    check(text.stat().st_size <= 96*MIB, "tooLarge")
                elif fmt == "images":
                    from pypdfium2 import raw
                    for j, obj in enumerate(page.get_objects(filter=[raw.FPDF_PAGEOBJ_IMAGE])):
                        check(len(results) < MAX_FILES, "tooMany")
                        _size(*obj.get_px_size())
                        bitmap = obj.get_bitmap()
                        # PDFium owns this buffer. Drop the wrapper once copied.
                        image = bitmap.to_pil().copy()
                        del bitmap
                        stem = "-p%04d-%03d" % (n, j+1)
                        output = dest / ("result" + stem + ".png")
                        _save(image, output, "png", p)
                        results.append((output, stem))
                else:
                    image = _bitmap(page, dpi/72, _rotate(p))
                    stem = "-p%04d" % n
                    output = dest / ("result" + stem + "." + fmt)
                    _save(image, output, fmt, p)
                    results.append((output, stem))
                    del image
            finally:
                page.close()
            progress((i+1)/len(pages)*.96)
        if fmt == "txt":
            check(text_found, "noText")
            results.append((text, ""))
        check(results, "noImages")
    return results, []
