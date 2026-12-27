"""Optional HM Soft NOTELIA OMR Line recognizer for single-voice notation.

The model is not bundled and never selected by auto detection. Its input and
symbol conventions are documented at https://huggingface.co/HMSOFT/notelia-omr-line
(model weights © HM Soft, CC BY-NC 4.0). The page segmentation, decoder,
overlay and MIDI conversion below are local to FuFumidi.
"""
import math
import os
import re
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageOps

TPB = 480
KEYS = ('Cb', 'Gb', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#')
STEP = {'C': 0, 'D': 2, 'E': 4, 'F': 5, 'G': 7, 'A': 9, 'B': 11}
SYMBOL = re.compile(r'([A-G][0-9]|r)_(1|2|4|8|16|32)([.t]?)$')
MAX_PIXELS = 16_800_000
MAX_WIDTH = 8192


class LineError(ValueError):
    """A page or model cannot be processed safely."""


class BlankPage(LineError):
    """An empty sheet may be skipped; a failed recognition still needs review."""


def collapse(logp, vocab):
    """Greedy CTC. Consecutive identical classes need a separating blank."""
    if logp.ndim != 2 or logp.shape[1] != len(vocab) or not np.isfinite(logp).all():
        raise LineError("NOTELIA 模型输出与词表不匹配")
    result = []
    previous = 0
    for index, value in enumerate(logp.argmax(axis=1)):
        value = int(value)
        if value:
            score = min(1., math.exp(min(0., float(logp[index, value]))))
            item = (vocab[value], (index + .5) / len(logp), score)
            if previous != value:
                result.append(item)
            elif result[-1][2] < score:
                result[-1] = item
        previous = value
    return result


def displacement(key, letter):
    if key > 0 and letter in 'FCGDAEB'[:key]:
        return 1
    if key < 0 and letter in 'BEADGCF'[:-key]:
        return -1
    return 0


class Part:
    """Decode consecutive lines, retaining ties, key, meter and bar position."""
    def __init__(self, beats=None, beat_type=4, transpose=0):
        self.notes = []
        self.keys = {}
        self.meters = {}
        self.override = bool(beats)
        self.num, self.den = int(beats or 4), int(beat_type if beats else 4)
        self.transpose = max(-24, min(24, int(transpose)))
        self.tick = self.key = self.bar_start = self.bars = 0
        self.tie = False
        self.acc = {}
        self.irregular = []

    @property
    def bar_ticks(self):
        return self.num * TPB * 4 // self.den

    def read(self, symbols):
        alter = None
        octave = 0
        start = len(self.notes)
        last_end = max((i for i, token in enumerate(symbols) if token == 'oEnd'), default=-1)
        for index, token in enumerate(symbols):
            if token == '|':
                span = self.tick - self.bar_start
                if span:
                    self.bars += 1
                    if span != self.bar_ticks:
                        self.irregular.append(self.bars)
                    self.bar_start = self.tick
                alter = None
                self.acc.clear()
                continue
            if token == '~':
                self.tie = bool(self.notes)
                continue
            if token in ('acc#', 'accb', 'acc='):
                alter = {'acc#': 1, 'accb': -1, 'acc=': 0}[token]
                continue
            if re.fullmatch(r'k-?[0-7]', token):
                key = int(token[1:])
                if not self.keys or self.key != key:
                    self.keys[self.tick] = key
                    self.acc.clear()
                self.key = key
                continue
            if re.fullmatch(r't\d{1,2}/(2|4|8|16)', token):
                if not self.override:
                    meter = tuple(map(int, token[1:].split('/')))
                    if 0 < meter[0] <= 32 and (not self.meters or meter != (self.num, self.den)):
                        self.meters[self.tick] = meter
                        self.num, self.den = meter
                continue
            if token in ('o8va', 'o8vb', 'oEnd'):
                octave = 12 if token == 'o8va' and index < last_end else -12 if token == 'o8vb' and index < last_end else 0
                continue
            if token == 'rM':
                self.tick += self.bar_ticks
                self.tie, alter = False, None
                continue
            m = SYMBOL.fullmatch(token)
            if not m:
                continue
            name, value, shape = m.groups()
            duration = TPB * 4 // int(value)
            if shape == '.':
                duration = duration * 3 // 2
            elif shape == 't':
                duration = duration * 2 // 3
            if name != 'r':
                if alter is not None:
                    self.acc[name] = alter
                pitch = (int(name[1]) + 1) * 12 + STEP[name[0]]
                pitch += self.acc.get(name, displacement(self.key, name[0])) + octave + self.transpose
                if 0 <= pitch <= 127:
                    if self.tie and self.notes and self.notes[-1][0] == pitch and self.notes[-1][2] == self.tick:
                        self.notes[-1][2] += duration
                    else:
                        self.notes.append([pitch, self.tick, self.tick + duration])
            self.tick += duration
            self.tie, alter = False, None
        return len(self.notes) - start

    def save(self, destination, bpm):
        import mido
        midi = mido.MidiFile(type=0, ticks_per_beat=TPB)
        track = midi.add_track('NOTELIA')
        timed = [(0, 0, mido.MetaMessage('set_tempo', tempo=mido.bpm2tempo(bpm)))]
        self.meters.setdefault(0, (4, 4) if not self.override else (self.num, self.den))
        for tick, (num, den) in self.meters.items():
            timed.append((tick, 0, mido.MetaMessage('time_signature', numerator=num, denominator=den)))
        for tick, key in self.keys.items():
            if self.transpose:
                # A key signature describes a set of accidentals, no major/minor guess is needed.
                pc = (key * 7 + self.transpose) % 12
                key = min((k for k in range(-7, 8) if k * 7 % 12 == pc), key=abs)
            timed.append((tick, 0, mido.MetaMessage('key_signature', key=KEYS[key + 7])))
        for pitch, start, end in self.notes:
            timed.append((start, 2, mido.Message('note_on', note=pitch, velocity=84)))
            timed.append((end, 1, mido.Message('note_off', note=pitch, velocity=0)))
        prev = 0
        for tick, _, msg in sorted(timed, key=lambda e: (e[0], e[1])):
            msg.time = tick - prev
            track.append(msg)
            prev = tick
        track.append(mido.MetaMessage('end_of_track', time=max(0, self.tick - prev)))
        midi.save(destination)


def line_windows(gray, margin=1.6):
    """One independent padded window per five-line staff; suppress neighbouring staves."""
    from engine_omr import binarize, detect_staves
    ink = binarize(gray)[0]
    rows = detect_staves(ink)
    h, w = ink.shape
    if not rows:
        # A tightly cropped, degraded scan can lose the continuous horizontal rules.
        # The fallback is only for a single explicit line crop, never a full page.
        if w >= 3 * h and .003 < ink.mean() < .45:
            yield Image.fromarray(gray), (0, 0, w, h), (0, 0, w, h)
        return
    if len(rows) > 96:
        raise LineError("谱行过多，请裁剪后分段识别")
    image = Image.fromarray(gray)
    for i, staff in enumerate(rows):
        top, bottom = staff['top'], staff['bottom']
        height = max(8, bottom - top)
        x = max(0, round(staff['x0'] - .4 * height))
        right = min(w, round(staff['x1'] + .4 * height))
        a, b = round(top - height * margin), round(bottom + height * margin)
        low = max(0, a, round((top + rows[i - 1]['bottom']) / 2) if i else 0)
        high = min(h, b, round((bottom + rows[i + 1]['top']) / 2) if i + 1 < len(rows) else h)
        if right <= x or high <= low:
            continue
        patch = Image.new('L', (right - x, b - a), 255)
        patch.paste(image.crop((x, low, right, high)), (0, low - a))
        yield patch, (x, low, right, high), (x, round(top), right, round(bottom))


def prepared_windows(gray, margin, prep):
    """Improve faint and narrow scans, keeping overlay boxes in source coordinates."""
    scale = 1
    if prep != "off":
        page = Image.fromarray(gray)
        low, high = page.getextrema()
        if low > 8 and high - low > 20:
            page = ImageOps.autocontrast(page, cutoff=(.2, .5))
        # The stave detector merges adjacent rows. Give compressed small staves
        # enough room to distinguish their rules before finding crop windows.
        if page.width < 320 and page.height * 3 <= 8192 and page.width * page.height * 9 <= MAX_PIXELS:
            scale = 3
            page = page.resize((page.width * scale, page.height * scale), Image.Resampling.LANCZOS)
        gray = np.asarray(page)
    for patch, box, staff in line_windows(gray, margin):
        if scale > 1:
            box = tuple(round(x / scale) for x in box)
            staff = tuple(round(x / scale) for x in staff)
        yield patch, box, staff


def read_line(session, vocab, image):
    w = round(128 * image.width / image.height)
    if not 32 <= w <= MAX_WIDTH:
        raise LineError("谱行过长或过短，请选取一段完整的单行五线谱")
    resized = image.resize((w, 128), Image.Resampling.LANCZOS)
    data = 1.0 - np.asarray(resized, dtype=np.float32) / 255.0
    output = session.run(['logp'], {'img': data[None, None, ...]})[0]
    return collapse(output[0], vocab)


def load_model(folder):
    import onnxruntime as ort
    model, tokens = Path(folder) / 'omrnet.onnx', Path(folder) / 'omrnet_vocab.txt'
    if not model.is_file() or not tokens.is_file():
        raise LineError("请先下载 NOTELIA 单行识谱模型")
    vocab = tokens.read_text(encoding='utf-8-sig').splitlines()
    if len(vocab) != 588 or vocab[0] != '<blank>':
        raise LineError("NOTELIA 词表版本不匹配，请重新下载")
    cfg = ort.SessionOptions()
    cfg.intra_op_num_threads = min(4, os.cpu_count() or 1)
    return ort.InferenceSession(str(model), sess_options=cfg, providers=['CPUExecutionProvider']), vocab


def recognize(args, out_mid, report):
    """Recognize sequential staves of a solo part; never interleave piano hands."""
    from engine_omr import prep_gray
    root = args.notelia_dir
    if not root:
        base = os.environ.get('FUFUMIDI_MODELS_DIR')
        if not base:
            raise LineError("请先下载 NOTELIA 单行识谱模型")
        root = os.path.join(base, 'notelia')
    session, vocab = load_model(root)
    bpm = 120 if args.tempo == 'auto' else max(20., min(300., float(args.tempo)))
    beats = None if args.beats == 'auto' else max(1, min(16, int(args.beats)))
    margin = max(.8, min(2.5, float(args.line_margin)))
    part = Part(beats, args.beat_type, args.line_transpose)
    checks, reports, overlays = [], [], []
    for index, src in enumerate(args.inputs, 1):
        report(6 + 86 * (index - 1) / len(args.inputs), "NOTELIA · %d / %d" % (index, len(args.inputs)))
        with Image.open(src) as im:
            if im.width * im.height > MAX_PIXELS or max(im.size) > 8192:
                raise LineError("图片过大，请先裁剪")
            if 'A' in im.getbands() or 'transparency' in im.info:
                rgba = im.convert('RGBA')
                paper = Image.new('L', im.size, 255)
                paper.paste(rgba.convert('L'), mask=rgba.getchannel('A'))
            else:
                paper = im.convert('L')
            low, high = paper.getextrema()
            blank = low >= 160 and high - low <= 4
            gray = np.asarray(paper)
            if not blank:
                gray, _ = prep_gray(gray, args.prep)
                # Faint ink is still content. Only consider a despeckled scan
                # blank if its original background also had very low contrast.
                blank = low >= 180 and high - low <= 48 and gray.min() >= 250
        gray = np.clip(gray, 0, 255).astype(np.uint8)
        output = Image.fromarray(gray).convert('RGB') if args.overlay else None
        pen = ImageDraw.Draw(output) if output else None
        n_before, b_before = len(part.notes), part.bars
        for i, (image, box, staff) in enumerate(() if blank else prepared_windows(gray, margin, args.prep), 1):
            tokens = read_line(session, vocab, image)
            symbols = [token for token, _, _ in tokens]
            start = part.tick
            n = part.read(symbols)
            weak = [token for token, _, score in tokens if score < .60]
            reports.append({'page': index, 'line': i, 'box': box, 'height': int(gray.shape[0]), 'start': start,
                            'end': part.tick, 'notes': n, 'weak': len(weak)})
            if pen:
                x, y, right, bottom = staff
                size = max(2, round((bottom-y)/15))
                pen.rectangle(box, outline='#d58329' if weak or not n else '#219777', width=size)
                pen.text((x+3, box[1]+3), str(i), fill='#234aac')
                for token, pos, score in tokens:
                    if token != '|' and not SYMBOL.fullmatch(token):
                        continue
                    col = x + round(pos * (right-x))
                    color = '#d24e32' if score < .60 else '#4a64d6'
                    pen.ellipse((col-size, bottom+size, col+size, bottom+size*3), fill=color)
        if not blank and len(part.notes) == n_before:
            raise LineError("未识别到单声部五线谱，请框选包含谱号的完整谱行")
        if output:
            Path(args.overlay).mkdir(parents=True, exist_ok=True)
            target = Path(args.overlay) / ('notelia-%03d.png' % index)
            output.save(target)
            overlays.append(str(target))
        if blank:
            checks.append({'page': index, 'bars': 0, 'notes': 0, 'issues': [{'code': 'empty-page'}]})
            continue
        checks.append({'page': index, 'bars': part.bars-b_before + int(part.tick > part.bar_start),
                       'notes': len(part.notes)-n_before, 'issues': []})
    if not part.notes:
        raise BlankPage("检测到空白页")
    part.save(out_mid, bpm)
    return {'ok': True, 'backend': 'notelia', 'engine': 'notelia', 'out': out_mid,
            'lines': reports, 'lineCount': len(reports), 'pageChecks': checks, 'overlays': overlays,
            'notes': len(part.notes), 'noteCount': len(part.notes), 'tracks': 1, 'pages': len(args.inputs),
            'pageTotal': len(args.inputs), 'irregularBars': part.irregular,
            'timeSig': '%d/%d' % part.meters[0], 'bpm': bpm, 'bpmSource': 'default' if args.tempo == 'auto' else 'manual',
            'durationMs': round(part.tick * 60000 / (bpm * TPB))}
