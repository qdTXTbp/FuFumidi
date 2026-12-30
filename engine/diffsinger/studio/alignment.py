"""Optional local annotations. Never transcribe words from pitch or assume a recording is singing."""
from __future__ import annotations

from collections import Counter
from importlib.metadata import version
import math
import re

from .prep_cache import take_cache
from .project import StudioError, digest, inside, read_json, require, sha


def sound_pitch(wav):
    import numpy as np
    import parselmouth
    snd = parselmouth.Sound(str(wav))
    curve = snd.to_pitch_ac(time_step=.005, pitch_floor=60, pitch_ceiling=1200)
    frames = curve.selected_array
    hz = frames['frequency']
    valid = (hz > 0) & (frames['strength'] >= .62)
    midi = np.full(len(hz), np.nan)
    midi[valid] = 69 + 12*np.log2(hz[valid]/440)
    return curve.xs(), midi


def islands(pitch, seconds):
    """Sustained, separated vowels only. Do not extrapolate syllables across legato."""
    import numpy as np
    t, midi = pitch
    voiced = np.flatnonzero(np.isfinite(midi))
    intervals = []
    if not voiced.size:
        return intervals
    for sequence in np.split(voiced, np.flatnonzero(np.diff(t[voiced]) > .065)+1):
        a, b = t[sequence[0]]-.0025, t[sequence[-1]]+.0025
        if b-a < .08:
            continue
        intervals.append((0. if a < .045 else float(a), seconds if seconds-b < .045 else float(b)))
    return intervals


def vowel_alignment(phones, pitch, seconds):
    spans = islands(pitch, seconds)
    if len(phones) != len(spans):
        return None
    result = []
    edge = 0.
    for i, (label, (a, b)) in enumerate(zip(phones, spans)):
        if a > edge:
            result.append(('SP', a-edge, -1))
        result.append((label, b-a, i))
        edge = b
    if seconds > edge:
        result.append(('SP', seconds-edge, -1))
    return result


def notes_from_pitch(pitch, seconds):
    """Conservative monophonic note gate, not a polyphonic transcription model."""
    import numpy as np
    times, midi = pitch
    notes, durs, centers = [], [], []
    cursor = 0.
    for start, stop in islands(pitch, seconds):
        data = midi[(times >= start) & (times < stop)]
        good = data[np.isfinite(data)]
        if len(good) < 16 or len(good) < .8*len(data):
            return None
        p10, center, p90 = np.percentile(good, [10, 50, 90])
        # A stable pitch may include vibrato. A phrase, a portamento and an
        # octave error require explicit annotations or an external note model.
        if p90-p10 > 1.55 or not (0 <= center <= 127):
            return None
        if start > cursor:
            notes.append('rest')
            durs.append(start-cursor)
        semitone = int(round(center))
        name = ('C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B')[semitone % 12]
        cents = round((center-semitone)*100)
        notes.append(f'{name}{semitone//12-1}' + (f'{cents:+d}' if cents else ''))
        centers.append(round(float(center), 3))
        durs.append(stop-start)
        cursor = stop
    if not centers:
        return None
    if cursor < seconds:
        notes.append('rest')
        durs.append(seconds-cursor)
    return ' '.join(notes), ' '.join(f'{x:.9f}' for x in durs), centers


def monotone_path(scores, edges, optional, check):
    """Find a maximum likelihood ordered path. Only optional silences can be skipped."""
    import numpy as np
    n, size = scores.shape
    if n < size - int(np.sum(optional)) or size > 512 or n*size > 6_000_000:
        return None
    edge = np.clip(np.asarray(edges).reshape(-1), 1e-6, 1-1e-6)
    if len(edge) != n or not np.isfinite(edge).all() or not np.isfinite(scores).all():
        return None
    back = np.zeros((n, size), dtype='uint8')
    prev = np.full(size, -np.inf)
    width = 2 if optional[0] and size >= 2 else 1
    prev[:width] = scores[0, :width]
    logs = np.log(edge)
    no_edge = np.log1p(-edge)
    positions = np.arange(size)
    for i in range(1, n):
        if i % 256 == 0:
            check()
        choices = np.full((3, size), -np.inf)
        choices[0] = prev + no_edge[i]
        choices[1, 1:] = prev[:-1] + logs[i]
        if size > 2:
            choices[2, 2:] = np.where(optional[1:-1], prev[:-2]+logs[i], -np.inf)
        back[i] = choices.argmax(axis=0)
        prev = choices[back[i], positions] + scores[i]
    end = size-1
    if size > 1 and optional[-1] and prev[-2] > prev[-1]:
        end -= 1
    if not np.isfinite(prev[end]):
        return None
    path = np.empty(n, dtype='int32')
    for t in range(n-1, -1, -1):
        path[t] = end
        end -= int(back[t, end])
    return path


class Aligner:
    def __init__(self, job):
        self.job = job
        self.dictionary = None
        self.session = None
        self.sofa_key = None
        self.enabled = job.cfg.get('autoAlign', True) is not False
        job.summary.update(autoAligned=0, autoNotes=0, alignmentCache=0)

    def terms(self, folder, name, raw):
        if raw.get('ph_seq'):
            counts = list(map(int, (raw.get('ph_num') or '').split()))
            tokens = raw['ph_seq'].split()
            if not counts:
                return [[tokens[0]]] if len(tokens) == 1 else []
            if any(n < 1 for n in counts) or sum(counts) != len(tokens):
                return []
            phrases = []
            for n in counts:
                phrases.append(tokens[:n])
                tokens = tokens[n:]
            return phrases
        text = raw.get('text') or raw.get('lyrics')
        if not text:
            for suffix in ('.lab', '.txt'):
                path = inside(folder, name+suffix)
                if path.is_file() and path.stat().st_size <= 65536:
                    text = path.read_text('utf-8-sig').strip()
                    break
        if not text:
            return []
        tokens = re.findall(r'[\u3400-\u9fff]|[\w\u00c0-\u02af\-]+', text)
        dictionary = self.job.paths.get('dictionary')
        if not dictionary:
            return [[t] for t in tokens] if all(t in ('a', 'e', 'i', 'o', 'u', 'ü') for t in tokens) else []
        if self.dictionary is None:
            require(dictionary.is_file() and dictionary.stat().st_size < 16*1024**2,
                    'NO_DICTIONARY', str(dictionary))
            self.dictionary = {}
            for item in dictionary.read_text('utf-8-sig').splitlines():
                split = item.split('\t')
                if len(split) == 2:
                    self.dictionary[split[0]] = split[1].split()
        if not all(self.dictionary.get(t) for t in tokens):
            return []
        return [self.dictionary[t] for t in tokens]

    def sofa(self, wav, terms, seconds):
        import numpy as np
        import onnxruntime as ort
        import soundfile as sf
        from scipy.signal import resample_poly
        from .profiles import mapping
        model = self.job.paths['sofaModel']
        if self.session is None:
            self.config = mapping(inside(model.parent, 'config.yaml'))
            opts = ort.SessionOptions()
            opts.intra_op_num_threads = 2
            self.session = ort.InferenceSession(str(model), sess_options=opts, providers=['CPUExecutionProvider'])
            require({v.name for v in self.session.get_inputs()} == {'waveform', 'num_frames', 'ph_seq_id'},
                    'BAD_SOFA', 'Select an OpenVPI SOFA ONNX export with config.yaml')
        vocab = self.config['vocab']
        items = [('SP', -1)]
        for i, unit in enumerate(terms):
            if any(p not in vocab for p in unit):
                return None
            items.extend((phone, i) for phone in unit)
            items.append(('SP', -1))
        ids = np.asarray([vocab[p] for p, _ in items], dtype=np.int64)
        spec = self.config['melspec_config']
        sr = int(spec['sample_rate'])
        frames = int((seconds*sr*spec['scale_factor']+.5)/spec['hop_length'])
        require(8000 <= sr <= 192000 and 0 < frames < 50000 and frames*len(ids) <= 6_000_000,
                'BAD_SOFA', 'Frame budget exceeded')
        audio, source_rate = sf.read(wav, dtype='float32')
        if sr != source_rate:
            gcd = math.gcd(sr, source_rate)
            audio = resample_poly(audio, sr//gcd, source_rate//gcd)
        outputs = self.session.run(['ph_prob_log', 'edge_prob'], {
            'waveform': audio[None], 'num_frames': np.asarray(frames, dtype='int64'),
            'ph_seq_id': ids[None],
        })
        scores = outputs[0].reshape(-1, outputs[0].shape[-1])[:, ids]
        path = monotone_path(scores, outputs[1], np.array([w < 0 for _, w in items]), self.job.check)
        if path is None:
            return None
        counts = np.bincount(path, minlength=len(items))
        selected = np.exp(scores[np.arange(len(path)), path])
        if np.mean(selected) < .42:
            return None
        result = []
        for j, ((label, word), count) in enumerate(zip(items, counts)):
            if not count:
                continue
            duration = float(count*seconds/len(path))
            if word >= 0 and (duration < .018 or selected[path == j].mean() < .15):
                return None
            result.append((label, duration, word))
        return result

    def enrich(self, wav, item, row):
        if not self.enabled or self.job.target == 'vocoder':
            return row, {}
        need_times = not row.get('ph_dur')
        need_notes = self.job.target == 'variance' and not (row.get('note_seq') or row.get('note_dur'))
        if not (need_times or need_notes):
            return row, {}
        terms = self.terms(wav.parent, wav.stem, row) if need_times else []
        if need_times and not terms:
            return row, {}
        model = self.job.paths.get('sofaModel')
        fast = all(len(unit) == 1 and unit[0] in ('a', 'e', 'i', 'o', 'u', 'ü') for unit in terms)
        if need_times and not fast:
            if not model:
                return row, {'review': 'sofa_required'}
            if not self.sofa_key:
                config = inside(model.parent, 'config.yaml')
                require(model.is_file() and model.suffix.lower() == '.onnx' and config.is_file(),
                        'NO_SOFA', 'SOFA requires local ONNX and its config.yaml')
                self.sofa_key = digest([sha(model, self.job.check), sha(config)])
                self.job.records['sofaVersion'] = self.sofa_key
        try:
            pitch_version = version('praat-parselmouth') if need_notes or fast else None
        except ImportError:
            return row, {'review': 'parselmouth_required'}
        key = digest([1, item['sha256'], terms, need_notes, pitch_version, None if fast else self.sofa_key])
        cache = take_cache(self.job)
        file = cache.path('alignment', key + '.json')
        if file and file.is_file():
            try:
                data = read_json(file)
                if digest(data['result']) == data['sha256']:
                    self.job.summary['alignmentCache'] += 1
                    return {**row, **data['result']['labels']}, data['result']['auto']
            except (OSError, ValueError, KeyError, TypeError, StudioError):
                pass
        pitch = sound_pitch(wav) if need_notes or fast else None
        info, labels = {}, {}
        seconds = item['seconds']
        if need_times:
            spans = (vowel_alignment([unit[0] for unit in terms], pitch, seconds)
                     if fast else self.sofa(wav, terms, seconds))
            if not spans:
                return row, {'review': 'uncertain_phoneme_alignment'}
            info['phones'] = 'praat-separated-vowels' if fast else 'sofa-onnx'
            counts = Counter(w for _, _, w in spans if w >= 0)
            groups = [1 if w < 0 else counts[w] for i, (_, _, w) in enumerate(spans)
                      if w < 0 or i == 0 or spans[i-1][2] != w]
            labels.update(ph_seq=' '.join(p for p, _, _ in spans),
                          ph_dur=' '.join(f'{d:.9f}' for _, d, _ in spans),
                          ph_num=' '.join(str(n) for n in groups))
        if need_notes:
            notes = notes_from_pitch(pitch, seconds)
            if not notes:
                return row, {'review': 'uncertain_notes'}
            labels.update(note_seq=notes[0], note_dur=notes[1])
            info.update(notes='praat-stable', pitchCenters=notes[2])
        result = {'labels': labels, 'auto': info}
        cache.save_json(file, {'result': result, 'sha256': digest(result)})
        return {**row, **labels}, info
