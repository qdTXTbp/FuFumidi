"""The selected OpenVPI checkout supplies model defaults, never an implicit base model."""
from __future__ import annotations

import math
from pathlib import Path
import re

import yaml

from .project import bounded_int, inside, put_text, require, sha


def mapping(file):
    require(file.is_file() and file.stat().st_size <= 2**20, 'CONFIG_MISSING', str(file))
    value = yaml.safe_load(file.read_text('utf-8-sig'))
    require(isinstance(value, dict), 'BAD_CONFIG', str(file))
    return value


def merge(dst, src):
    for key, value in src.items():
        if isinstance(value, dict) and isinstance(dst.get(key), dict):
            merge(dst[key], value)
        else:
            dst[key] = value
    return dst


def resolve(repo, file, chain=()):
    file = file.resolve()
    require(file not in chain and len(chain) < 8, 'CONFIG_CYCLE', file.name)
    args = mapping(file)
    bases = args.pop('base_config', [])
    if isinstance(bases, str):
        bases = [bases]
    require(isinstance(bases, list) and len(bases) <= 4, 'BAD_CONFIG', file.name)
    result = {}
    for name in bases:
        require(isinstance(name, str), 'BAD_CONFIG', 'base_config')
        base = ((file.parent if name.startswith('.') else repo)/name).resolve()
        require(base.is_relative_to((repo/'configs').resolve()) or
                base.is_relative_to(file.parent), 'UNSAFE_CONFIG', name)
        merge(result, resolve(repo, base, chain + (file,)))
    return merge(result, args)


def contract(hp):
    spec = {
        'sample_rate': hp['audio_sample_rate'], 'hop_size': hp['hop_size'],
        'win_size': hp['win_size'], 'fft_size': hp['fft_size'],
        'num_mel_bins': hp['audio_num_mel_bins'], 'mel_fmin': hp['fmin'], 'mel_fmax': hp['fmax'],
        'mel_base': str(hp['mel_base']), 'mel_scale': hp.get('mel_scale', 'slaney'),
    }
    bounded_int(spec['sample_rate'], 8000, 384000, 'sample_rate')
    bounded_int(spec['fft_size'], 32, 32768, 'fft_size')
    bounded_int(spec['hop_size'], 1, spec['fft_size'], 'hop_size')
    bounded_int(spec['win_size'], spec['hop_size'], spec['fft_size'], 'win_size')
    bounded_int(spec['num_mel_bins'], 1, 2048, 'num_mel_bins')
    require(0 <= spec['mel_fmin'] < spec['mel_fmax'] <= spec['sample_rate']/2
            and spec['mel_base'] == 'e' and spec['mel_scale'] == 'slaney',
            'BAD_MEL', 'OpenVPI training expects a natural-log Slaney mel scale')
    return spec


def check_vocoder(job, spec):
    folder = job.paths.get('vocoder')
    if not folder:
        job.summary['warnings'].append('vocoder_required_for_runtime_validation')
        return
    selected = folder if folder.is_file() else None
    if selected:
        folder = job.paths['vocoder'] = folder.parent
    raw = mapping(inside(folder, 'vocoder.yaml'))
    model = inside(folder, raw.get('model', 'model.onnx'))
    require(model.is_file() and model.suffix.lower() == '.onnx', 'NO_VOCODER', model.name)
    if selected:
        require(selected in (model, folder/'vocoder.yaml'), 'VOCODER_MISMATCH', selected.name)
    # Match the optional-field defaults of engine/diffsinger/voicebank.py.
    actual = {'win_size': 2048, 'fft_size': 2048, 'mel_fmin': 40, 'mel_fmax': 16000,
              'mel_scale': 'slaney', 'mel_base': '10', **raw}
    for name, expected in spec.items():
        value = actual.get(name)
        if name == 'mel_base':
            # The local renderer explicitly converts between these two log bases.
            match = str(value) in ('e', '10')
        elif name == 'mel_scale':
            match = value == expected
        else:
            match = value is not None and math.isclose(float(value), expected, abs_tol=1e-5)
        require(match, 'VOCODER_MISMATCH', f'Vocoder {name}: {value}, expected {expected}')
    job.records['vocoder'] = {'name': str(raw.get('name') or folder.name),
                              'model': model.name, 'sha256': sha(model, job.check),
                              'melBase': str(actual['mel_base'])}


def hyperparameters(job, target, internal=False):
    code = 'variance' if target in ('variance', 'duration') else 'acoustic'
    args = resolve(job.repo, job.repo/'configs'/f'{code}.yaml')
    override = job.paths.get('config')
    if override and not internal:
        custom = resolve(job.repo, override)
        for field in ('task_cls', 'binarizer_cls'):
            require(custom.get(field, args[field]) == args[field], 'CONFIG_TARGET', field)
        for key in ('datasets', 'binary_data_dir', 'work_dir', 'exp_name', 'infer', 'hparams'):
            custom.pop(key, None)
        merge(args, custom)
    # A trainer may import classes by name. Reject arbitrary module redirections.
    require(args['task_cls'] == f'training.{code}_task.{code.capitalize()}Task'
            and args['binarizer_cls'] == f'preprocessing.{code}_binarizer.{code.capitalize()}Binarizer',
            'UNSAFE_CONFIG', code)
    require(args['optimizer_args']['optimizer_cls'] in
            ('modules.optimizer.muon.Muon_AdamW', 'torch.optim.AdamW', 'torch.optim.Adam')
            and re.fullmatch(r'torch\.optim\.lr_scheduler\.[A-Za-z0-9_]+',
                             args['lr_scheduler_args']['scheduler_cls']),
            'UNSAFE_CONFIG', 'optimizer/scheduler')
    if code == 'acoustic':
        spec = contract(args)
        job.records['mel'] = spec
        check_vocoder(job, spec)
        args.update(val_with_vocoder=False, num_valid_plots=0)
    elif target == 'duration':
        args.update(predict_dur=True, predict_pitch=False, predict_energy=False,
                    predict_breathiness=False, predict_tension=False, predict_voicing=False)
    if job.smoke:
        require(job.mode == 'scratch' and target in ('acoustic', 'duration', 'variance'), 'BAD_SMOKE_TARGET',
                'The diagnostic uses scratch DiffSinger models only')
        if 'AP' not in job.summary['phones']:
            args['merged_phoneme_groups'] = [['AP', 'SP']]
            if 'test_ap_alias' not in job.summary['warnings']:
                job.summary['warnings'].append('test_ap_alias')
        args.update(hidden_size=32, enc_layers=1, num_heads=2, num_sanity_val_steps=0,
                    max_batch_frames=1500, max_batch_size=2, num_valid_plots=0,
                    optimizer_args={'optimizer_cls': 'torch.optim.AdamW', 'lr': .0006})
        if code == 'acoustic':
            args.update(use_shallow_diffusion=False, backbone_type='lynxnet2')
            args['backbone_args'].update(num_channels=48, num_layers=1, kernel_size=7, dropout_rate=0.)
        else:
            args['dur_prediction_args'].update(hidden_size=32, num_layers=1, dur_num_blocks=1, dur_num_heads=2)
            if target == 'variance':
                args['melody_encoder_args'].update(hidden_size=32, enc_layers=1)
                args['pitch_prediction_args']['backbone_args'].update(num_layers=1, num_channels=48)
        for policy in args.get('augmentation_args', {}).values():
            policy['enabled'] = False

    args['binarization_args']['num_workers'] = 0
    if target != 'acoustic':
        args['binarization_args']['prefer_ds'] = False
    args.update(pl_trainer_accelerator=job.device, pl_trainer_devices=1, pl_trainer_num_nodes=1,
                ds_workers=1, dataloader_prefetch_factor=1, max_updates=job.steps,
                permanent_ckpt_start=0, permanent_ckpt_interval=0, num_ckpt_keep=3)
    if job.device == 'cpu':
        args['pl_trainer_precision'] = '32-true'
    interval = bounded_int(job.cfg.get('interval', 1 if job.smoke else args['val_check_interval']),
                           1, 10**7, 'interval')
    # OpenVPI saves checkpoints after validation. Ensure the final step survives.
    interval = min(interval, job.steps)
    if job.steps % interval:
        factors = (q for n in range(1, math.isqrt(job.steps)+1)
                   if job.steps % n == 0 for q in (n, job.steps // n))
        interval = max(n for n in factors if n <= interval)
        if interval < min(10, job.steps):
            interval = job.steps
    args['val_check_interval'] = interval
    args.update(finetune_enabled=job.mode == 'finetune' and not internal, finetune_ckpt_path=None)
    if args['finetune_enabled']:
        model = job.paths.get('pretrained')
        require(model and model.is_file() and model.suffix.lower() == '.ckpt',
                'NO_WEIGHTS', 'Select a licensed OpenVPI training checkpoint')
        require(override is not None, 'FINETUNE_CONFIG', 'Select the matching model configuration')
        args.update(finetune_ckpt_path=str(model), finetune_strict_shapes=True)
        job.select_base(model)
    elif internal and job.mode == 'finetune':
        # The user explicitly opted into a companion duration run. An acoustic
        # checkpoint cannot initialize it, so only its own exact run can resume.
        job.summary['warnings'].append('duration_from_scratch')
    elif job.paths.get('pretrained'):
        require(False, 'UNEXPECTED_WEIGHTS', 'Scratch training does not load a base model')
    pe = job.cfg.get('pe') or args['pe']
    require(pe in ('parselmouth', 'rmvpe', 'harvest'), 'BAD_PE', str(pe))
    args['pe'] = pe
    if pe == 'rmvpe':
        weights = job.paths.get('peCheckpoint')
        require(weights and weights.is_file(), 'NO_RMVPE', 'Select the RMVPE checkpoint')
        args['pe_ckpt'] = str(weights)
        job.records['peSha256'] = sha(weights, job.check)
    job.summary.update(sampleRate=args['audio_sample_rate'], hopSize=args['hop_size'])
    return args


def dictionary(job, hp, raw):
    lang = job.cfg['language']
    custom = job.paths.get('dictionary')
    selected = (hp.get('dictionaries') or {}).get(lang)
    if selected and not custom:
        custom = Path(selected)
        if not custom.is_absolute():
            custom = inside(job.repo, selected)
    if custom:
        require(custom.is_file() and custom.stat().st_size <= 16*1024**2, 'NO_DICTIONARY', str(custom))
        content = custom.read_text('utf-8-sig')
    else:
        # The fallback dictionary is phonetic input, not an invented language G2P.
        content = ''.join(f'{p}\t{p}\n' for p in job.summary['phones'] if p not in ('AP', 'SP'))
        if 'phonetic_input_only' not in job.summary['warnings']:
            job.summary['warnings'].append('phonetic_input_only')
    seen = {'AP', 'SP'}
    for line in content.splitlines():
        cols = line.strip().split('\t')
        require(len(cols) == 2 and cols[0] and cols[1].split(), 'BAD_DICTIONARY', lang)
        seen.update(cols[1].split())
    missing = set(job.summary['phones']) - seen
    require(not missing, 'UNKNOWN_PHONE', ', '.join(sorted(missing)[:20]))
    if not job.smoke:
        # OpenVPI requires coverage of every dictionary entry, including SP
        # and AP. Keep the user's explicit merged groups and report omissions.
        present = set(job.summary['phones'])
        for group in hp.get('merged_phoneme_groups') or []:
            labels = {str(p).removeprefix(lang + '/') for p in group}
            if labels & present:
                present.update(labels)
        missing = seen - present
        require(not missing, 'PHONEME_COVERAGE', ', '.join(sorted(missing)[:20]))
    name = inside(raw, 'dictionary-' + lang + '.txt')
    put_text(name, content)
    hp['dictionaries'] = {lang: str(name)}
    hp['datasets'] = [dict(language=lang, raw_data_dir=str(raw), speaker='singer',
                           spk_id=0, test_prefixes=['valid_'])]
    return sha(name)
