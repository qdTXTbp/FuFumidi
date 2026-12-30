"""Orchestrate the official OpenVPI commands against an isolated project."""
from __future__ import annotations

import math
import os
from pathlib import Path
import tempfile

import yaml

from . import dataset
from .companion import plan_companion
from .jobs import checkpoint_archiver, checkout, copy_file, execute, latest
from .profiles import dictionary, hyperparameters
from .project import (StudioError, digest, inside, put_json, put_text, read_json, require, sha)


def yaml_file(file, value):
    put_text(file, yaml.safe_dump(value, allow_unicode=True, sort_keys=False))


def verify_cache(job, folder):
    required = {'train.data', 'train.meta', 'valid.data', 'valid.meta', 'spk_map.json', 'lang_map.json'}
    try:
        entries = read_json(folder/'checksums.json')
        return required.issubset(entries) and all(
            value == sha(inside(folder, name), job.check) for name, value in entries.items()
        )
    except (OSError, ValueError, AttributeError, TypeError, StudioError) as exc:
        if isinstance(exc, StudioError) and exc.code == 'CANCELLED':
            raise
        return False


def binary(job, work, target, args, fingerprint):
    """Commit only complete preprocessed data. A failed experiment can reuse this cache."""
    folder = inside(job.workspace, 'cache/binary/' + fingerprint)
    if verify_cache(job, folder):
        job.notify('binary-cache', 1, 1, target)
        return folder
    tmp = work/('binary-' + target)
    yaml_file(work/'binarize.yaml', {**args, 'binary_data_dir': str(tmp)})
    execute(job, work, 'binarize-' + target, ['scripts/binarize.py', '--config', 'binarize.yaml'])
    hashes = {p.name: sha(p, job.check) for p in tmp.iterdir() if p.is_file() and not p.is_symlink()}
    put_json(tmp/'checksums.json', hashes)
    require(verify_cache(job, tmp), 'INCOMPLETE_BINARY', target)
    folder.parent.mkdir(exist_ok=True, parents=True)
    if folder.exists():
        # Only an invalid re-buildable cache with a matching project key is moved.
        os.replace(folder, work/('invalid-binary-' + target))
    os.replace(tmp, folder)
    return folder


def model_key(job, args, dict_key, target):
    # Schedules, devices and requested extra steps do not change data or tensor shapes.
    skip = ('max_updates', 'val_check_interval', 'pl_trainer_devices', 'pl_trainer_accelerator',
            'ds_workers', 'dataloader_prefetch_factor', 'num_valid_plots', 'num_sanity_val_steps',
            'finetune_ckpt_path', 'pe_ckpt', 'vocoder_ckpt', 'datasets', 'dictionaries',
            'binary_data_dir')
    hp = {k: v for k, v in args.items() if k not in skip}
    common = dict(data=job.records['dataVersion'], dictionary=dict_key,
                  upstream=job.records['sourceVersion'], pe=job.records.get('peSha256'),
                  target=target, language=job.cfg['language'])
    preprocessing = {k: v for k, v in hp.items() if k.startswith(
        ('audio_', 'use_', 'binar', 'predict_', 'f0_', 'pe', 'hnsep', 'mel_', 'augmentation', 'glide_',
         'fft_', 'hop_', 'win_', 'fmin', 'fmax', 'merged_', 'extra_', 'energy_', 'breathiness_',
         'voicing_', 'tension_', 'midi_smooth'))}
    return (digest({**common, 'args': hp, 'base': job.records.get('baseSha256')}),
            digest({**common, 'preprocessing': preprocessing}))


def restore(job, target, key):
    root = inside(job.workspace, 'checkpoints/' + target)
    if root.is_dir():
        for run in sorted(root.iterdir(), reverse=True):
            if not run.is_dir() or run.is_symlink() or not (run/'state.json').is_file():
                continue
            try:
                info = read_json(run/'state.json')
                if info.get('target', target) != target or info.get('fingerprint') != key:
                    continue
            except (OSError, ValueError, TypeError, AttributeError, StudioError):
                continue
            step, checkpoint = latest(job, run)
            if checkpoint:
                if info.get('diagnostic'):
                    job.diagnostic()
                return step, checkpoint
    return 0, None


def fit(job, work, target, args, key, binary_key):
    folder = work/'checkpoints'/target
    folder.mkdir(exist_ok=True, parents=True)
    old = job.cfg.get('resume') is True or job.action == 'export'
    step, checkpoint = restore(job, target, key) if old else (0, None)
    if old and not checkpoint and job.action == 'train' and target == 'duration' and (
            job.target == 'acoustic' and 'acoustic' in job.records.get('models', {})):
        # Interruption may have happened after the acoustic stage and before
        # a duration checkpoint existed. Never substitute another duration run.
        old = False
        job.summary['warnings'].append('starting_missing_duration')
    if old:
        require(checkpoint, 'RESUME_MISMATCH', f'No complete matching {target} checkpoint')
        copy_file(checkpoint, folder/checkpoint.name)
        job.summary.update(steps=step, checkpoint=str(checkpoint))
        job.notify('restore-' + target, step, max(job.steps, step))
    cached = binary(job, work, target, args, binary_key)
    args['binary_data_dir'] = str(cached)
    manifest = {'fingerprint': key, 'target': target, 'binary': binary_key,
                'data': job.records['dataVersion'], 'restored': step,
                'diagnostic': job.smoke or job.records.get('diagnostic', False)}
    if job.action != 'export' and step < job.steps:
        archive = inside(job.workspace, f'checkpoints/{target}/{job.uid}')
        put_json(archive/'state.json', manifest)
        yaml_file(archive/'profile.yaml', args)
        yaml_file(work/'train.yaml', args)
        archive_files = checkpoint_archiver(job, folder, archive, restored_step=step)
        try:
            execute(job, work, 'train-' + target, [
                'scripts/train.py', '--config', 'train.yaml', '--exp_name', target, '--reset',
            ], archive_files)
        finally:
            # Keep TensorBoard event streams when training is cancelled.
            events = folder/'lightning_logs'
            if events.is_dir():
                os.replace(events, archive/'lightning_logs')
        step, checkpoint = latest(job, archive)
        require(checkpoint and step == job.steps, 'NO_CHECKPOINT', f'{target} step {job.steps}')
    else:
        yaml_file(folder/'config.yaml', args)
        for p in [cached/'spk_map.json', cached/'lang_map.json', *cached.glob('dictionary-*.txt')]:
            copy_file(p, folder/p.name)
    job.records.setdefault('models', {})[target] = {
        **manifest, 'checkpoint': str(checkpoint), 'steps': step, 'sha256': sha(checkpoint, job.check),
    }
    return checkpoint


def run_model(job, work, target, args, raw, export):
    dict_key = dictionary(job, args, raw)
    key, data_key = model_key(job, args, dict_key, target)
    if job.action == 'prepare':
        return binary(job, work, target, args, data_key)
    if args.get('finetune_enabled'):
        # Only tensor-safe checkpoints are admitted. The script also checks the
        # target category so variance and acoustic cannot be interchanged.
        clean = work/(target + '-weights.ckpt')
        execute(job, work, 'verify-weights', [
            Path(__file__).resolve().with_name('weights.py'), target, args['finetune_ckpt_path'], clean,
        ])
        args['finetune_ckpt_path'] = str(clean)
    checkpoint = fit(job, work, target, args, key, data_key)
    if not export:
        return checkpoint
    out = work/(target + '-export')
    out.mkdir()
    export_type = 'acoustic' if target == 'acoustic' else 'variance'
    execute(job, work, 'export-' + target, [
        'scripts/export.py', export_type, '--exp', target, '--out', out,
    ])
    require((out/'dsconfig.yaml').is_file(), 'EXPORT_INCOMPLETE', target)
    return out


def storage_plan(job, rows, hp):
    """Estimate peak extra space before writing either the PCM cache or dataset."""
    rate, hop = hp['audio_sample_rate'], hp['hop_size']
    padding = job.smoke and 'SP' not in job.summary['phones']
    pcm = dataset.copy_budget(rows, rate, padding, job.summary.get('takeCacheLimit'))
    frames = sum(math.ceil((row['seconds'] + (.2 if padding else 0)) * rate / hop) for row in rows)
    # One float32 mel vector per frame plus alignment, pitch and auxiliary tracks.
    features = frames * (hp['audio_num_mel_bins'] + 24) * 4
    if job.target == 'vocoder':
        features += sum(math.ceil(row['seconds'] * rate) * 4 for row in rows)
    elif job.target == 'acoustic' and (job.smoke or job.cfg.get('autoDuration') is True):
        features += frames * 24 * 4
    features = max(features, math.ceil(job.summary['seconds'] * (400000 if job.target == 'vocoder' else 180000)))
    if job.action == 'prepare':
        models = 128 * 1024**2
    else:
        reserve_mb = 160 if job.smoke else 6144 if job.target == 'vocoder' else 3072
        models = reserve_mb * 1024**2
        base = job.paths.get('pretrained')
        if base and base.is_file() and job.mode != 'scratch':
            # Three retained snapshots, trainer working copies and staging.
            models = max(models, base.stat().st_size * 8)
    models += int(job.summary.get('companionBytes', 0))
    job.summary.update(recordingBytes=pcm, featureBytes=features, modelBytes=models,
                       melBins=hp['audio_num_mel_bins'])
    job.free(pcm + features + models)


def dispatch(job):
    if job.target == 'vocoder':
        from .vocoder import run_vocoder
        return run_vocoder(job)
    require(job.repo and job.repo.is_dir(), 'NO_CHECKOUT', 'Select the OpenVPI/DiffSinger checkout')
    inspected = dataset.inspect(job)
    hp = hyperparameters(job, job.target)
    companion = plan_companion(job)
    storage_plan(job, inspected[1], hp)
    if job.action == 'estimate':
        job.notify('estimate', 1, 1)
        return None
    raw = dataset.prepare(job, inspected, hp['audio_sample_rate'])
    export = job.action == 'export' or (job.action == 'train' and
                                        (job.smoke or job.cfg.get('autoExport') is True))
    if job.smoke:
        job.diagnostic()
    task_root = inside(job.workspace, 'tasks')
    task_root.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(prefix=job.uid + '-', dir=task_root) as tmp:
        work = Path(tmp)
        checkout(job, work)
        out = run_model(job, work, job.target, hp, raw, export)
        if not export:
            return out
        from .package import publish
        if job.target != 'acoustic':
            return publish(job, out, None, work)
        duration = None
        if job.smoke or job.cfg.get('autoDuration') is True:
            require(all(r['labels'].get('ph_num') for r in inspected[1]),
                    'WORD_ALIGNMENT', 'Duration training requires ph_num')
            params = hyperparameters(job, 'duration', internal=True)
            for field in ('audio_sample_rate', 'hop_size', 'win_size', 'fft_size', 'audio_num_mel_bins',
                          'fmin', 'fmax', 'merged_phoneme_groups', 'dictionaries'):
                if field in hp:
                    params[field] = hp[field]
            duration = run_model(job, work, 'duration', params, raw, True)
            model = job.records['models']['acoustic']
            job.summary.update(checkpoint=model['checkpoint'], steps=model['steps'],
                               sampleRate=hp['audio_sample_rate'], hopSize=hp['hop_size'])
        return publish(job, out, duration, work, companion)
