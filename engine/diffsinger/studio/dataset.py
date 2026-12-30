"""Read-only vocal take inspection, grouped holdouts and rebuildable training copies."""
from __future__ import annotations

import csv
import hashlib
import io
import math
from pathlib import Path
import re
from collections import Counter

from .alignment import Aligner
from .prep_cache import take_cache
from .project import StudioError, atomic, digest, inside, put_text, read_json, require, sha


FIELDS = ('name', 'ph_seq', 'ph_dur', 'ph_num', 'note_seq', 'note_dur', 'note_glide')
MATERIALS = {'singing', 'speech', 'mixed', 'choir', 'reverb', 'unknown'}
PHONE = re.compile(r'^[^\s/\\\x00-\x1f]+(?:/[^\s/\\\x00-\x1f]+)?$')


def read_csv(file):
    if not file.is_file():
        return {}
    require(file.stat().st_size < 64*1024**2, 'LABELS_TOO_LARGE', file.name)
    rows = {}
    with file.open('r', encoding='utf-8-sig', newline='') as stream:
        for row in csv.DictReader(stream):
            name = (row.get('name') or '').strip()
            require(name and name not in rows, 'DUPLICATE_LABEL', name or 'Missing name in ' + file.name)
            rows[name] = {k: str(v or '').strip() for k, v in row.items() if k}
    return rows


def word_divisions(items, words):
    """Use MFA's actual word boundaries. Never infer words from phone counts."""
    counts, first = [], 0
    for start, end, text in words:
        if first == len(items) or abs(float(items[first][0]) - float(start)) > .002:
            return ''
        stop = first
        while stop < len(items) and float(items[stop][1]) <= float(end) + .002:
            stop += 1
        if stop == first or abs(float(items[stop-1][1]) - float(end)) > .002:
            return ''
        if not text:
            if any(p not in ('', 'sil', 'sp', 'SP', 'AP') for _, _, p in items[first:stop]):
                return ''
            counts.extend(['1'] * (stop-first))
        else:
            counts.append(str(stop-first))
        first = stop
    return ' '.join(counts) if first == len(items) else ''


def from_sidecar(folder, name):
    """MFA long TextGrid or HTK timed phones. Plain text is never an alignment."""
    grid = inside(folder, name + '.TextGrid')
    lab = inside(folder, name + '.lab')
    items, words = [], []
    if grid.is_file() and grid.stat().st_size <= 2**20:
        speakers = set()
        for tier in re.split(r'item\s*\[\d+]\s*:', grid.read_text('utf-8-sig')):
            label = re.search(r'name\s*=\s*"(?:([^"]+) - )?(phones|phonemes|words)"', tier, re.I)
            if not label:
                continue
            speakers.add(label[1])
            dest = words if label[2].lower() == 'words' else items
            if len(speakers) > 1 or dest:
                return {}, 'ambiguous_speaker'
            dest.extend(re.findall(r'xmin\s*=\s*([0-9.eE+-]+)\s+xmax\s*=\s*([0-9.eE+-]+)'
                                   r'\s+text\s*=\s*"([^"]*)"', tier))
    elif lab.is_file() and lab.stat().st_size <= 2**20:
        for line in lab.read_text('utf-8-sig').splitlines():
            split = line.split()
            if not split:
                continue
            if len(split) != 3 or not all(x.isdecimal() for x in split[:2]):
                return {}, 'unaligned_lab'
            items.append((int(split[0])/1e7, int(split[1])/1e7, split[2]))
    if not items:
        return {}, 'missing_alignment'
    last, phones, lengths = 0., [], []
    for a, b, phone in items:
        a, b = float(a), float(b)
        if abs(a-last) > .002 or b <= a:
            return {}, 'alignment_boundary'
        last = b
        phones.append('SP' if phone in ('', 'sil', 'sp') else phone)
        lengths.append(f'{b-a:.9f}')
    timing = {'ph_seq': ' '.join(phones), 'ph_dur': ' '.join(lengths)}
    if words:
        timing['ph_num'] = word_divisions(items, words)
        if not timing['ph_num']:
            return {}, 'word_alignment'
    return timing, ''


def alignment(job, folder, name, row, seconds):
    row = {k: row.get(k, '') for k in FIELDS}
    if not row.get('ph_seq'):
        row, reason = from_sidecar(folder, name)
        if reason:
            return {}, reason
    phones = row['ph_seq'].split()
    durations = [float(n) for n in row['ph_dur'].split()]
    if (not phones or not all(PHONE.fullmatch(x) and len(x) < 80 for x in phones)
            or len(phones) != len(durations)
            or not all(math.isfinite(n) and n >= 0 for n in durations)
            or abs(sum(durations) - seconds) > max(.025, seconds * .002)):
        return {}, 'alignment_length'
    if len(phones) == 1 and not row.get('ph_num'):
        # A verified isolated vowel is one phoneme; never guess word boundaries.
        row['ph_num'] = '1'
    if job.target in ('duration', 'variance') or (
            job.target == 'acoustic' and (job.smoke or job.cfg.get('autoDuration') is True)):
        counts = [int(n) for n in row.get('ph_num', '').split()]
        if not all(n > 0 for n in counts) or sum(counts) != len(phones):
            return {}, 'word_alignment'
    if job.target == 'variance':
        notes = row.get('note_seq', '').split()
        lengths = [float(n) for n in row.get('note_dur', '').split()]
        if (not notes or all(n == 'rest' for n in notes) or len(notes) != len(lengths)
                or not all(math.isfinite(n) and n >= 0 for n in lengths)
                or abs(sum(lengths)-seconds) > max(.025, seconds * .002)):
            return {}, 'note_alignment'
    return row, ''


def levels(path):
    """Quality cues only, never infer permission, speaker count or singing from F0."""
    import numpy as np
    import soundfile as sf

    with sf.SoundFile(path) as audio:
        sr = audio.samplerate
        info = dict(sampleRate=sr, channels=audio.channels, subtype=audio.subtype, seconds=len(audio)/sr)
        if audio.format not in ('WAV', 'WAVEX', 'RF64') or sr <= 32000 or sr > 384000:
            return {**info, 'reason': 'recording_format'}
        if audio.channels != 1 or audio.subtype not in ('PCM_16', 'PCM_24', 'PCM_32', 'FLOAT', 'DOUBLE'):
            return {**info, 'reason': 'mono_16bit_required'}
        if info['seconds'] < .25 or info['seconds'] > 45:
            return {**info, 'reason': 'segment_duration'}
        x = audio.read(dtype='float32')
    if not np.isfinite(x).all():
        return {**info, 'reason': 'non_finite'}
    # Metadata chunks and PCM container type can differ even for the same take.
    # Compare the actual training input, bounded above by the duration guard.
    pcm = hashlib.sha256(sr.to_bytes(4, 'little'))
    pcm.update(memoryview(x.astype('<f4', copy=False)).cast('B'))
    info['signalId'] = pcm.hexdigest()
    peak = float(np.max(np.abs(x)))
    rms = float(np.mean(x**2, dtype='float64')**.5)
    info.update(peak=peak, rmsDB=round(20*math.log10(max(1e-8, rms)), 2),
                clipped=round(float(np.mean(np.abs(x) >= .9999)), 6))
    if peak > 1.0 or info['clipped'] > .0005:
        return {**info, 'reason': 'clipping'}
    if info['rmsDB'] < -50 or abs(float(np.mean(x))) > .05:
        return {**info, 'reason': 'level'}
    # Limited-cost normalized autocorrelation. This estimate is for inspection
    # only. Upstream Parselmouth / RMVPE independently creates training F0.
    stride = max(1, sr//11025)
    rate = sr/stride
    width, step = int(.055*rate), int(.025*rate)
    short = x[:len(x)//stride*stride].reshape(-1, stride).mean(axis=1)
    windows = np.lib.stride_tricks.sliding_window_view(short, width)[::step]
    frames = windows - windows.mean(axis=1, keepdims=True)
    nfft = 1 << (width * 2 - 1).bit_length()
    corr = np.fft.irfft(np.abs(np.fft.rfft(frames, nfft))**2, nfft)[:, :width]
    energy = np.cumsum(np.pad(frames.astype('float64')**2, ((0, 0), (1, 0))), axis=1)
    corr *= 2/np.maximum(1e-12, energy[:, width::-1][:, :width] + energy[:, -1:] - energy[:, :width])
    lags = np.arange(max(2, int(rate/1200)), min(int(rate/60), width-1))
    maxima = np.where((corr[:, lags] > corr[:, lags-1]) &
                      (corr[:, lags] >= corr[:, lags+1]), corr[:, lags], 0)
    voiced = (maxima.max(axis=1) > .68) & (energy[:, -1]/width > 1e-5)
    info['voiced'] = round(float(voiced.mean()), 3)
    if not voiced.any():
        return {**info, 'reason': 'low_periodicity'}
    picks = (maxima >= maxima.max(axis=1, keepdims=True)*.91).argmax(axis=1)
    f0 = rate/lags[picks[voiced]]
    lo, mid, hi = np.percentile(f0, [5, 50, 95])
    info.update(f0Min=round(float(lo), 1), f0Median=round(float(mid), 1), f0Max=round(float(hi), 1))
    if info['voiced'] < .24:
        info['reason'] = 'low_periodicity'
    return info


def cached_levels(job, path, key):
    budget = take_cache(job)
    cache = budget.path('quality-v1', key + '.json')
    if cache and cache.is_file():
        try:
            data = read_json(cache)
            if (isinstance(data.get('levels'), dict) and data['levels'].get('signalId')
                    and data.get('checksum') == digest(data['levels'])):
                return data['levels'], True
        except (KeyError, ValueError, OSError, TypeError, AttributeError, StudioError):
            pass
    data = levels(path)
    budget.save_json(cache, {'levels': data, 'checksum': digest(data)})
    return data, False


def recording_groups(files, details, groups):
    """Honor explicit recording splits across cuts, including separately reserved tests."""
    names, choices = {}, {}
    for file in files:
        name = file.stem
        meta = details.get(name, {})
        group = groups.get(name) or meta.get('groupId') or re.sub(r'[_-]\d+$', '', name) or name
        require(isinstance(group, str) and group.strip(), 'BAD_GROUPS', name)
        names[name] = group.strip()
        choice = meta.get('split', '').lower()
        if choice:
            require(choice in ('train', 'valid', 'test'), 'BAD_GROUPS', name)
            old = choices.setdefault(names[name], choice)
            require(old == choice, 'BAD_GROUPS', name)
    return names, choices


def split_recordings(rows, choices):
    groups = sorted({row['groupId'] for row in rows}, key=digest)
    held = {g for g in groups if choices.get(g) == 'valid'}
    if not held and len(groups) >= 2:
        available = [g for g in groups if g not in choices]
        held.update(available[:max(1, round(len(groups)*.1))])
    for row in rows:
        row['split'] = 'valid' if row['groupId'] in held else 'train'
    return held


def inspect(job):
    root = job.source
    require(root and root.is_dir(), 'NO_SOURCE', 'Select the original recordings directory')
    require(job.cfg.get('authorized') is True and str(job.cfg.get('origin') or '').strip(),
            'UNAUTHORIZED', 'A recorded source and permission to train are required')
    language = job.cfg.get('language', '')
    require(isinstance(language, str) and re.fullmatch('[A-Za-z][A-Za-z0-9_-]{0,31}', language),
            'BAD_LANGUAGE', 'Choose the language of this singer')
    material = job.cfg.get('material', 'unknown')
    require(material in MATERIALS, 'BAD_MATERIAL', str(material))
    groups = job.cfg.get('groups') or {}
    require(isinstance(groups, dict), 'BAD_GROUPS', 'Expected source recording groups')
    folder = inside(root, 'wavs') if (root/'wavs').is_dir() else root
    files = sorted((f for f in folder.iterdir() if f.suffix.lower() == '.wav'), key=lambda f: f.name)
    require(files, 'NO_WAV', 'No WAV recordings')
    labels = read_csv(inside(root, 'transcriptions.csv'))
    details = read_csv(inside(root, 'recordings.csv'))
    aligner = Aligner(job)
    names, choices = recording_groups(files, details, groups)
    # Process held-out recordings first to reject re-encoded copies in later
    # splits. A file without permission is never opened, even for this check.
    order = {'test': 0, 'valid': 1}
    files.sort(key=lambda f: order.get(choices.get(names[f.stem]), 2))
    seen, reserved, rows, n_cached = set(), set(), [], 0
    for i, path in enumerate(files):
        job.notify('inspect', i, len(files), path.name)
        name = path.stem
        meta = details.get(name, {})
        kind = meta.get('material') or material
        group = names[name]
        row = dict(name=name, source=path.name, groupId=str(group), material=kind, language=language,
                   origin=meta.get('origin') or job.cfg['origin'], authorized=True)
        rows.append(row)
        row['status'] = 'rejected'
        if (not path.is_file() or path.is_symlink() or not path.resolve().is_relative_to(folder)
                or not name or name.startswith(('#', '='))):
            row['reason'] = 'unsafe_file'
            continue
        if meta.get('authorized', 'true').lower() not in ('1', 'true', 'yes'):
            row.update(reason='no_permission', authorized=False)
            continue
        if kind != 'singing':
            row.update(reason='requires_solo_singing', status='review' if kind == 'unknown' else 'rejected')
            continue
        if meta.get('language') and meta['language'] != language:
            row.update(reason='language_mismatch', status='review')
            continue
        try:
            key = row['sha256'] = sha(path, job.check)
            info, hit = cached_levels(job, path, key)
            n_cached += int(hit)
            row.update(info)
            signal = info.get('signalId') or key
            if choices.get(group) == 'test':
                reserved.add(signal)
                row.update(status='reserved', reason='held_out_recording')
                continue
            if signal in reserved:
                row['reason'] = 'copy_of_test_recording'
                continue
            if signal in seen:
                row['reason'] = 'duplicate_recording'
                continue
            seen.add(signal)
            if row.get('reason'):
                if row['reason'] in ('segment_duration', 'low_periodicity'):
                    row['status'] = 'review'
                continue
            aligned = {}
            if job.target != 'vocoder':
                raw = labels.get(name, {})
                if not raw.get('ph_seq'):
                    timed, reason = from_sidecar(folder, name)
                    if reason in ('alignment_boundary', 'ambiguous_speaker', 'word_alignment'):
                        row.update(status='review', reason=reason)
                        continue
                    raw = {**raw, **timed}
                raw, auto = aligner.enrich(path, row, raw)
                if auto.get('review'):
                    row.update(status='review', reason=auto['review'])
                    continue
                aligned, reason = alignment(job, folder, name, raw, info['seconds'])
                if reason:
                    row.update(status='review', reason=reason)
                    continue
                if auto:
                    row['auto'] = auto
            row.update(status='accepted', labels=aligned)
        except (OSError, RuntimeError, ValueError, OverflowError):
            row['reason'] = 'unreadable_recording_or_label'
    passed = [r for r in rows if r['status'] == 'accepted']
    if len(passed) >= 4:
        median = sorted(r['rmsDB'] for r in passed)[len(passed)//2]
        for row in passed:
            if abs(row['rmsDB'] - median) > 16:
                row.update(status='review', reason='inconsistent_level')
    passed = [r for r in passed if r['status'] == 'accepted']
    # Hold out complete recordings, never segments of the same recording.
    held = split_recordings(passed, choices)
    valid = [r for r in passed if r['split'] == 'valid']
    phones = Counter(p for r in passed for p in r['labels'].get('ph_seq', '').split())
    train_phones = {p for r in passed if r['split'] == 'train' for p in r['labels'].get('ph_seq', '').split()}
    seconds = sum(r['seconds'] for r in passed)
    warnings = job.summary['warnings']
    job.summary.update(autoAligned=sum('phones' in r.get('auto', {}) for r in passed),
                       autoNotes=sum('notes' in r.get('auto', {}) for r in passed))
    if job.summary['autoAligned'] or job.summary['autoNotes']:
        warnings.append('review_automatic_annotations')
    if not held or len(valid) == len(passed):
        warnings.append('independent_recordings_required')
    if seconds < 900:
        warnings.append('short_dataset')
    if any(p not in train_phones for p in phones):
        warnings.append('unseen_validation_phonemes')
    job.summary.update(count=len(rows), accepted=len(passed),
                       rejected=sum(r['status'] == 'rejected' for r in rows),
                       reserved=sum(r['status'] == 'reserved' for r in rows),
                       trainSeconds=round(sum(r['seconds'] for r in passed if r['split'] == 'train'), 3),
                       validationSeconds=round(sum(r['seconds'] for r in valid), 3),
                       missingPhones=sorted(set(phones) - train_phones),
                       review=sum(r['status'] == 'review' for r in rows), cached=n_cached,
                       seconds=round(seconds, 3), trainCount=len(passed)-len(valid),
                       validationCount=len(valid), phones=sorted(phones),
                       f0Min=min((r['f0Min'] for r in passed), default=0),
                       f0Max=max((r['f0Max'] for r in passed), default=0),
                       ready=bool(held) and len(valid) < len(passed))
    job.records.update(items=rows, phonemes=dict(phones), source=str(root), language=language,
                       origin=job.cfg['origin'], authorized=True, heldOutGroups=sorted(held))
    job.notify('inspect', len(files), len(files))
    return folder, passed


def copy_budget(rows, sample_rate, padding=False, cache_limit=None):
    # 32-bit float in the rebuildable cache and the independent training copy.
    # Account for the largest atomic replacement plus headers and CSV labels.
    sizes = [4 * math.ceil((r['seconds'] + (.2 if padding else 0)) * sample_rate) + 4096 for r in rows]
    raw = sum(sizes)
    return raw + (raw if cache_limit is None else min(raw, cache_limit)) + max(sizes, default=0)


def prepare(job, inspected, sample_rate):
    import soundfile as sf
    from scipy.signal import resample_poly

    folder, rows = inspected
    require(job.summary['ready'], 'DATA_REVIEW', 'Need at least two independent clean and aligned recording groups')
    # A diagnostics-only copy may add measured silence at its boundaries.
    # No breath was recorded: in this mode alone AP shares the silence token
    # in OpenVPI's merged_phoneme_groups. Never invent a labelled breath.
    padding = job.smoke and job.target in ('duration', 'acoustic', 'variance') and 'SP' not in job.summary['phones']
    if padding:
        job.summary['warnings'].append('test_silence_padding')
    stamp = digest({'v': 2, 'padding': padding, 'language': job.cfg['language'], 'rate': sample_rate,
                    'files': [(r['sha256'], r['split'], r['labels']) for r in rows]})
    dest = inside(job.workspace, 'datasets/' + stamp)
    wavs = inside(dest, 'wavs')
    budget = take_cache(job)
    bucket = 'pcm-' + str(sample_rate) + ('-pad' if padding else '')
    job.free(copy_budget(rows, sample_rate, padding, budget.limit))
    text = io.StringIO()
    fields = [field for field in FIELDS if field != 'note_glide'
              or any(r['labels'].get(field) for r in rows)]
    writer = csv.DictWriter(text, fieldnames=fields, extrasaction='ignore', lineterminator='\n')
    writer.writeheader()
    for i, row in enumerate(rows):
        job.notify('prepare', i, len(rows), row['source'])
        filename = row['split'] + '_' + row['sha256'][:24]
        labels = row['labels'].copy()
        if padding:
            seconds = round(sample_rate*.10)/sample_rate
            labels['ph_seq'] = f"SP {labels['ph_seq']} SP"
            labels['ph_dur'] = f"{seconds:.9f} {labels['ph_dur']} {seconds:.9f}"
            labels['ph_num'] = f"1 {labels['ph_num']} 1"
            if job.target == 'variance':
                labels['note_seq'] = f"rest {labels['note_seq']} rest"
                labels['note_dur'] = f"{seconds:.9f} {labels['note_dur']} {seconds:.9f}"
                if labels.get('note_glide'):
                    labels['note_glide'] = f"none {labels['note_glide']} none"
        writer.writerow({**labels, 'name': filename})
        source = inside(folder, row['source'])
        pcm = budget.path(bucket, row['sha256'] + '.wav')
        checksum = budget.path(bucket, row['sha256'] + '.sha256')
        target = inside(wavs, filename + '.wav')
        # An earlier run may already have cached this take. Check the selected
        # source even on a hit and reject an input that changed since inspection.
        require(source.is_file() and sha(source, job.check) == row['sha256'], 'SOURCE_CHANGED', source.name)
        try:
            reusable = (pcm and checksum and pcm.is_file() and checksum.is_file() and checksum.stat().st_size == 64
                        and checksum.read_text('ascii') == sha(pcm, job.check))
        except (OSError, UnicodeError):
            reusable = False
        if not reusable:
            data, rate = sf.read(source, dtype='float32')
            require(sha(source, job.check) == row['sha256'], 'SOURCE_CHANGED', source.name)
            if rate != sample_rate:
                divisor = math.gcd(sample_rate, rate)
                data = resample_poly(data, sample_rate//divisor, rate//divisor)
            if padding:
                import numpy as np
                data = np.pad(data, round(sample_rate*.10))
            atomic(target, lambda f: sf.write(f, data, sample_rate, format='WAV', subtype='FLOAT'))
            budget.save_pcm(pcm, target)
        elif not target.is_file() or sha(target) != sha(pcm):
            atomic(target, lambda f: f.write(pcm.read_bytes()))
    put_text(inside(dest, 'transcriptions.csv'), text.getvalue())
    job.records['dataVersion'] = stamp
    job.summary['sampleRate'] = sample_rate
    job.notify('prepare', len(rows), len(rows))
    return dest
