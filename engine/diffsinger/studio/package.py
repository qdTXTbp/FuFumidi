"""Build a versioned, non-destructive candidate and verify it in FuFumidi."""
from __future__ import annotations

import os
from pathlib import Path
import sys
import time

import yaml

from .project import StudioError, inside, put_json, put_text, read_json, require, sha
from .profiles import mapping
from .companion import include_companion


def update_config(job, bank):
    import onnx
    from .training import yaml_file
    cfg = mapping(bank/'dsconfig.yaml')
    acoustic = inside(bank, cfg['acoustic'])
    model = onnx.load(str(acoustic), load_external_data=False)
    names = {n.name for n in model.graph.input}
    require({'tokens', 'durations', 'f0'}.issubset(names), 'BAD_SIGNATURE', acoustic.name)
    # Some OpenVPI versions advertise optional controls pruned during export.
    # The runtime will reject a feed with any extra input, including velocity.
    for field, port in [('key_shift', 'gender'), ('speed', 'velocity'), ('energy', 'energy'),
                        ('breathiness', 'breathiness'), ('voicing', 'voicing'), ('tension', 'tension')]:
        cfg['use_' + field + '_embed'] = port in names
    cfg['use_lang_id'] = 'languages' in names
    if job.records.get('vocoder'):
        cfg['vocoder'] = job.records['vocoder']['name']
    job.records['acousticInputs'] = sorted(names)
    yaml_file(bank/'dsconfig.yaml', cfg)


# In an English pronunciation the nucleus often precedes a final consonant.
# The duration model and OpenUtau use this type to decide which sound to hold.
_ARPA_VOWELS = frozenset(
    'aa ae ah ao aw ax axr ay eh er ey ih ix iy ow oy uh uw ux'.split())


def _nuclei(parts, lang):
    if lang.lower().split('-')[0] == 'en':
        vowels = [p for p in parts
                  if p.rsplit('/', 1)[-1].lower().rstrip('012') in _ARPA_VOWELS]
        if vowels:
            return vowels
    # Other dictionaries can represent the final as a single composite phone.
    return parts[-1:]


def make_dictionary(folder, lang):
    path = inside(folder, 'dictionary-' + lang + '.txt')
    if not path.is_file():
        return
    entries, symbols = [], {'SP': 'vowel', 'AP': 'vowel'}
    for line in path.read_text('utf-8-sig').splitlines():
        text, phones = line.split('\t')
        parts = phones.split()
        entries.append({'grapheme': text, 'phonemes': parts})
        for part in parts:
            symbols.setdefault(part, 'consonant')
        for vowel in _nuclei(parts, lang):
            symbols[vowel] = 'vowel'
    data = {'symbols': [{'symbol': k, 'type': v} for k, v in symbols.items()], 'entries': entries}
    put_text(inside(folder, 'dsdict-' + lang + '.yaml'), yaml.safe_dump(data, allow_unicode=True, sort_keys=False))


def check_manifest(job, bank):
    receipt = inside(bank, 'studio-manifest.json')
    if not receipt.exists():
        # A staging folder before publish, or a legacy user-selected singer.
        return
    info = read_json(receipt)
    require(isinstance(info, dict) and info.get('schema') == 1 and info.get('kind') == 'acoustic'
            and info.get('language') == job.cfg['language'] and isinstance(info.get('files'), dict)
            and info['files'], 'BAD_MANIFEST', receipt.name)
    if info.get('diagnostic') is not False:
        job.diagnostic()
    for item, expected in info['files'].items():
        file = inside(bank, item)
        require(file.is_file() and sha(file, job.check) == expected, 'HASH_MISMATCH', item)


def sample_lyric(bank, lang, phones):
    """Render an existing dictionary grapheme, including non-Latin dictionaries."""
    preferred = ('a', 'e', 'i', 'o', 'u')
    path = inside(bank, 'dictionary-' + lang + '.txt')
    best = None
    if path.is_file():
        with path.open('r', encoding='utf-8-sig') as dictionary:
            for line in dictionary:
                lyric, _, text = line.strip().partition('\t')
                sounds = text.split()
                if not lyric or not sounds or any(p in ('AP', 'SP', '<PAD>') for p in sounds):
                    continue
                rank = (len(sounds), preferred.index(sounds[-1]) if sounds[-1] in preferred else len(preferred))
                if not best or rank < best[0]:
                    best = (rank, lyric, text)
                if rank == (1, 0):
                    break
    if best:
        return best[1], best[2]
    token = next((p for p in preferred if p in phones), phones[0])
    return token, token


def validate(job, bank):
    import numpy as np
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
    from diffsinger.pipeline import render_phrase
    from diffsinger.voicebank import load_singer
    job.notify('validate')
    lang = job.cfg['language']
    check_manifest(job, bank)
    folders = [bank, inside(bank, 'dsdur')]
    for name in ('dspitch', 'dsvariance'):
        stage = inside(bank, name)
        if (stage/'dsconfig.yaml').is_file():
            folders.append(stage)
    for folder in folders:
        config = mapping(inside(folder, 'dsconfig.yaml'))
        for key in ('acoustic', 'linguistic', 'dur', 'pitch', 'variance', 'phonemes', 'languages'):
            if config.get(key):
                require(inside(folder, config[key]).is_file(), 'MISSING_ASSET', key)
    vocoder = job.paths.get('vocoder')
    params = {'voicebank': str(bank), 'device': 'cpu', 'language': lang, 'bpm': 120, 'steps': 4}
    if vocoder:
        params['vocoder'] = str(vocoder)
    start = time.monotonic()
    try:
        singer = load_singer(str(bank), params.get('vocoder'))
    except Exception as exc:
        raise StudioError('RUNTIME_INFERENCE', str(exc)) from exc
    phones = sorted(x for x in singer.phoneme_tokens if x not in ('AP', 'SP', '<PAD>'))
    require(phones, 'EMPTY_DICTIONARY', lang)
    lyric, phone = sample_lyric(bank, lang, phones)
    params['notes'] = [{'lyric': lyric, 'startBeat': 0., 'durBeat': 1., 'tone': 60}]
    try:
        result = render_phrase(params)
        if (bank/'dspitch'/'dsconfig.yaml').is_file():
            from diffsinger.pipeline import _pitch_edit_entry
            job.check()
            prediction = _pitch_edit_entry(str(bank), params['notes'], 120, 'cpu',
                                            pitch_steps=4, language=lang, vocoder=params.get('vocoder'))
            require(prediction.get('ok') and prediction.get('frames', 0) > 0
                    and prediction.get('point_count', 0) > 0, 'INVALID_OUTPUT', 'dspitch')
            job.summary['pitchFrames'] = prediction['frames']
    except StudioError:
        raise
    except Exception as exc:
        raise StudioError('RUNTIME_INFERENCE', str(exc)) from exc
    output = np.asarray(result.get('wav', []))
    require(result.get('ok') and output.size and np.isfinite(output).all()
            and np.max(np.abs(output)) > 1e-8, 'INVALID_OUTPUT', 'Empty or nonfinite verification audio')
    job.summary.update(inferenceMs=round(1000*(time.monotonic()-start)),
                       sampleRate=int(result['sample_rate']), samples=int(output.size),
                       peak=float(np.max(np.abs(output))), verified=True, ready=True)
    job.summary['warnings'].extend(result.get('warnings', []))
    job.records['verification'] = {'testPhone': phone, 'lyric': lyric, 'device': result.get('device'),
                                   'durationMs': result['duration_ms']}
    job.notify('validate', 1)
    return bank


def publish(job, source, duration, work, companion=None):
    folder = inside(job.workspace, 'exports')
    folder.mkdir(parents=True, exist_ok=True)
    lang = job.cfg['language']
    if job.target == 'acoustic':
        update_config(job, source)
        put_text(source/'character.txt', 'name=FuFumidi ' + lang + (' Test' if job.smoke else '') + '\n')
        put_text(source/'character.yaml', 'singer_type: diffsinger\ntext_file_encoding: utf-8\n')
        make_dictionary(source, lang)
        if duration:
            os.replace(duration, source/'dsdur')
            make_dictionary(source/'dsdur', lang)
        include_companion(job, source, companion)
        if companion:
            for stage in job.summary['companionRoles']:
                make_dictionary(source/stage, lang)
        if (source/'dsdur').is_dir() and job.paths.get('vocoder'):
            validate(job, source)
        else:
            job.summary['warnings'].append('standalone_acoustic_needs_duration_and_vocoder')
    diagnostic = job.smoke or bool(job.records.get('diagnostic'))
    job.summary['installable'] = job.target == 'acoustic' and bool(job.summary.get('verified')) and not diagnostic
    manifest = {'schema': 1, 'kind': job.target, 'language': lang, 'diagnostic': diagnostic,
                'sourceVersion': job.records['sourceVersion'], 'dataset': job.records['dataVersion'],
                'origin': job.cfg['origin'], 'vocoder': job.records.get('vocoder'),
                'models': {k: {p: v[p] for p in ('steps', 'sha256', 'fingerprint')}
                           for k, v in job.records['models'].items()},
                'files': {p.relative_to(source).as_posix(): sha(p, job.check)
                          for p in source.rglob('*') if p.is_file()}}
    if companion:
        manifest['companion'] = job.records['companion']
    put_json(source/'studio-manifest.json', manifest)
    final = folder/(job.target + '-' + job.uid)
    job.check()
    os.replace(source, final)
    return final
