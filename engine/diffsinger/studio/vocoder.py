"""Optional OpenVPI/SingingVocoders fine-tuning. This never trains from an ONNX file."""
from __future__ import annotations

import math
import os
from pathlib import Path
import tempfile
import time

from . import dataset
from .jobs import checkpoint_archiver, checkout, copy_file, execute, latest
from .profiles import check_vocoder, contract, mapping, resolve
from .project import StudioError, bounded_int, digest, inside, put_json, put_text, read_json, require, sha
from .training import restore, storage_plan, yaml_file


def profile(job, repo):
    hp = resolve(repo, repo/'configs/ft_hifigan.yaml')
    if job.paths.get('config'):
        from .profiles import merge
        merge(hp, resolve(repo, job.paths['config']))
    require(hp['task_cls'] == 'training.nsf_HiFigan_task.nsf_HiFigan'
            and hp['lr_scheduler_args']['scheduler_cls'] == 'lr_scheduler.scheduler.WarmupLR'
            and all(hp[key]['optimizer_cls'] == 'torch.optim.AdamW'
                    for key in ('discriminate_optimizer_args', 'generater_optimizer_args')),
            'CONFIG_TARGET', 'Expected a SingingVocoders PC-NSF-HiFiGAN profile')
    hp.setdefault('mel_base', 'e')
    spec = contract(hp)
    require(math.prod(hp['model_args']['upsample_rates']) == spec['hop_size'],
            'VOCODER_MISMATCH', 'Generator upsampling does not match hop size')
    if job.paths.get('vocoder'):
        check_vocoder(job, spec)
    job.records['mel'] = spec
    job.summary.update(sampleRate=spec['sample_rate'], hopSize=spec['hop_size'])
    # The upstream GAN applies both discriminator and generator optimizers to
    # each batch. A displayed step is a full batch, two Lightning global steps.
    interval = bounded_int(job.cfg.get('interval', hp['val_check_interval']), 1, 10**7, 'interval')
    hp.update(pl_trainer_devices=1, pl_trainer_num_nodes=1, pl_trainer_accelerator=job.device,
              ds_workers=1, dataloader_prefetch_factor=1, num_valid_plots=0, num_sanity_val_steps=0,
              max_updates=job.steps*2, val_check_interval=min(job.steps, interval),
              val_num=0, train_set_name='train', valid_set_name='valid', num_ckpt_keep=3,
              permanent_ckpt_start=0, permanent_ckpt_interval=0, finetune_enabled=True,
              finetune_ckpt_path=None, finetune_strict_shapes=True, finetune_ignored_params=[],
              data_input_path=[], data_out_path=[], DataIndexPath=None, pe=job.cfg.get('pe') or hp['pe'])
    if job.steps % hp['val_check_interval']:
        hp['val_check_interval'] = math.gcd(job.steps, interval)
    require(hp['pe'] in ('parselmouth', 'harvest'), 'BAD_PE', str(hp['pe']))
    if job.device == 'cpu':
        hp.update(pl_trainer_precision='32-true', batch_size=min(2, hp['batch_size']))
    return hp


def prepare_vocoder(job, repo, work, raw, hp, key):
    """Replace upstream's random validation split with the job's recording groups."""
    cache = inside(job.workspace, 'cache/vocoder/' + key)
    expected = {f.stem + '.npz' for f in (raw/'wavs').glob('*.wav')}
    checksums = cache/'checksums.json'
    valid = False
    if checksums.is_file():
        try:
            files = read_json(checksums, 16*1024**2)
            valid = set(files) == expected and all(
                files[name] == sha(inside(cache, name), job.check) for name in expected)
        except (OSError, ValueError, TypeError, StudioError) as exc:
            if isinstance(exc, StudioError) and exc.code == 'CANCELLED':
                raise
    if not valid:
        tmp = work/'features'
        args = {**hp, 'data_input_path': [str(raw/'wavs')], 'data_out_path': [str(tmp)],
                'DataIndexPath': str(work/'unused-index')}
        yaml_file(work/'process.yaml', args)
        execute(job, work, 'prepare-vocoder', [
            repo/'process.py', '--config', 'process.yaml', '--num_cpu', 1, '--strx', 1,
        ])
        actual = {p.name for p in tmp.glob('*.npz') if p.is_file() and not p.is_symlink()}
        require(actual == expected, 'INCOMPLETE_BINARY',
                f'Expected {len(expected)} complete vocoder features, got {len(actual)}')
        put_json(tmp/'checksums.json', {n: sha(tmp/n, job.check) for n in sorted(expected)})
        cache.parent.mkdir(exist_ok=True, parents=True)
        if cache.exists():
            os.replace(cache, work/'invalid-features')
        os.replace(tmp, cache)
    else:
        job.notify('binary-cache', 1, 1, 'vocoder')
    for split in ('train', 'valid'):
        names = sorted(name for name in expected if name.startswith(split + '_'))
        require(names, 'DATA_REVIEW', split)
        put_text(inside(cache, split), ''.join((cache/n).as_posix() + '\n' for n in names))
    hp.update(DataIndexPath=str(cache), data_input_path=[str(raw/'wavs')], data_out_path=[str(cache)])
    return cache


def verify_vocoder(job, out):
    import numpy as np
    import onnxruntime as ort
    job.notify('validate-vocoder')
    spec = job.records['mel']
    start = time.monotonic()
    cfg = mapping(out/'vocoder.yaml')
    path = inside(out, cfg['model'])
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 2
    session = ort.InferenceSession(str(path), sess_options=opts, providers=['CPUExecutionProvider'])
    require({v.name for v in session.get_inputs()} == {'mel', 'f0'}, 'BAD_SIGNATURE', path.name)
    # A non-musical constant feature probe, in memory only, checks dynamic lengths.
    for length in (13, 29):
        mel = np.full((1, length, spec['num_mel_bins']), -6., dtype='float32')
        output = session.run(None, {'mel': mel, 'f0': np.zeros((1, length), dtype='float32')})[0]
        require(output.size == length*spec['hop_size'] and np.isfinite(output).all()
                and np.any(np.abs(output) > 1e-8), 'INVALID_OUTPUT', 'Invalid vocoder inference')
    job.summary.update(verified=True, installable=False, samples=int(output.size),
                       inferenceMs=round(1000*(time.monotonic()-start)))
    job.notify('validate-vocoder', 1)


def run_vocoder(job):
    require(not job.smoke, 'BAD_SMOKE_TARGET', 'Use a licensed vocoder training checkpoint')
    repo = job.paths.get('vocoderRepo')
    require(repo and repo.is_dir(), 'NO_VOCODER_CHECKOUT', 'Select openvpi/SingingVocoders')
    for entry in ('train.py', 'process.py', 'export_ckpt.py', 'configs/ft_hifigan.yaml'):
        require(inside(repo, entry).is_file(), 'INCOMPLETE_CHECKOUT', entry)
    base = job.paths.get('pretrained')
    if job.action != 'prepare':
        require(base and base.is_file() and base.suffix.lower() == '.ckpt', 'NO_WEIGHTS',
                'Select a licensed PC-NSF-HiFiGAN training checkpoint')
    hp = profile(job, repo)
    inspected = dataset.inspect(job)
    storage_plan(job, inspected[1], hp)
    if job.action == 'estimate':
        job.notify('estimate', 1, 1)
        return None
    raw = dataset.prepare(job, inspected, hp['audio_sample_rate'])
    tasks = inside(job.workspace, 'tasks')
    tasks.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(prefix=job.uid + '-', dir=tasks) as tmp:
        work = Path(tmp)
        checkout(job, work)
        code = {p.relative_to(repo).as_posix(): sha(p, job.check) for p in sorted(repo.rglob('*.py'))
                if p.is_file() and not p.is_symlink() and p.resolve().is_relative_to(repo)}
        job.records['vocoderVersion'] = digest(code)
        binary_key = digest({'data': job.records['dataVersion'], 'source': digest(code),
                             'mel': job.records['mel'], 'pe': hp['pe'],
                             'limits': [hp['f0_min'], hp['f0_max']]})
        cache = prepare_vocoder(job, repo, work, raw, hp, binary_key)
        if job.action == 'prepare':
            return cache
        job.select_base(base)
        key = digest({'binary': binary_key, 'base': job.records['baseSha256'], 'args': {
            k: v for k, v in hp.items() if k not in ('max_updates', 'val_check_interval')}})
        old = job.cfg.get('resume') is True or job.action == 'export'
        step, saved = restore(job, 'vocoder', key) if old else (0, None)
        active = work/'checkpoints'/'vocoder'
        active.mkdir(parents=True)
        if old:
            require(saved and step % 2 == 0, 'RESUME_MISMATCH', 'No complete matching vocoder checkpoint')
            copy_file(saved, active/saved.name)
            job.notify('restore-vocoder', step//2, max(job.steps, step//2))
        manifest = {'target': 'vocoder', 'fingerprint': key, 'binary': binary_key,
                    'diagnostic': job.records.get('diagnostic', False),
                    'data': job.records['dataVersion'], 'restored': step//2}
        if job.action != 'export' and step < hp['max_updates']:
            if not old:
                clean = work/'base.ckpt'
                execute(job, work, 'verify-weights', [
                    Path(__file__).with_name('weights.py').resolve(), 'vocoder', base, clean,
                ])
                hp['finetune_ckpt_path'] = str(clean)
            archive = inside(job.workspace, 'checkpoints/vocoder/' + job.uid)
            put_json(archive/'state.json', manifest)
            yaml_file(archive/'profile.yaml', hp)
            yaml_file(work/'train.yaml', hp)
            sync = checkpoint_archiver(job, active, archive, restored_step=step)
            try:
                execute(job, work, 'train-vocoder', [
                    repo/'train.py', '--config', 'train.yaml', '--exp_name', 'vocoder',
                    '--work_dir', active.parent,
                ], sync)
            finally:
                if (active/'lightning_logs').is_dir():
                    os.replace(active/'lightning_logs', archive/'lightning_logs')
            step, saved = latest(job, archive)
            require(saved and step == hp['max_updates'], 'NO_CHECKPOINT', f'vocoder step {job.steps}')
        job.summary.update(steps=step//2, checkpoint=str(saved))
        job.records['models'] = {'vocoder': {
            **manifest, 'steps': step//2, 'optimizerSteps': step, 'sha256': sha(saved, job.check),
        }}
        if job.action != 'export' and not job.cfg.get('autoExport'):
            return saved
        yaml_file(active/'config.yaml', hp)
        generator = work/'converted'/'model.ckpt'
        execute(job, work, 'export-generator', [
            repo/'export_ckpt.py', '--ckpt_path', active/saved.name, '--save_path', generator,
        ])
        out = work/'vocoder-export'
        yaml_file(work/'vocoder-export.yaml', hp)
        execute(job, work, 'export-vocoder', [
            'scripts/export.py', 'nsf-hifigan', '--config', 'vocoder-export.yaml',
            '--ckpt', generator, '--out', out, '--name', 'nsf_hifigan',
        ])
        verify_vocoder(job, out)
        from .package import publish
        return publish(job, out, None, work)
