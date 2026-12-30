"""Package explicitly selected OpenVPI exports, without loading their checkpoints."""
from __future__ import annotations

import re

from .jobs import copy_file
from .profiles import mapping
from .project import StudioError, inside, read_json, require, sha

_HASH = re.compile('[0-9a-f]{64}')
_CONTROLS = ('energy', 'breathiness', 'voicing', 'tension')


def _asset(root, files, name):
    # Studio exports have flat file names. Never consult arbitrary paths
    # supplied by dsconfig.yaml, including ONNX external-data sidecars.
    require(isinstance(name, str) and name and not re.search(r'[:/\\\x00-\x1f]', name)
            and name not in ('.', '..') and name == name.rstrip(' .')
            and isinstance(files.get(name), str) and _HASH.fullmatch(files[name]),
            'COMPANION_ASSET', str(name))
    path = root / name
    require(not path.is_symlink() and path.resolve() == path and path.is_file(),
            'COMPANION_ASSET', name)
    return path


def _standalone_graph(path):
    """The flat companion format cannot vouch for sidecar tensor files."""
    import onnx
    try:
        graph = onnx.load(str(path), load_external_data=False)
    except Exception as exc:
        raise StudioError('COMPANION_GRAPH', path.name) from exc
    require(graph.graph.output, 'COMPANION_GRAPH', path.name)

    # Walk actual protobuf message fields, including branches of If and Loop.
    # Do not ask the runtime to resolve a location from within the model.
    def inspect(message):
        if isinstance(message, onnx.TensorProto):
            require(message.data_location != onnx.TensorProto.EXTERNAL and not message.external_data,
                    'COMPANION_GRAPH', path.name)
            return
        for field, value in message.ListFields():
            if field.message_type is not None:
                if hasattr(value, 'ListFields'):
                    inspect(value)
                else:
                    for child in value:
                        inspect(child)

    inspect(graph)


def plan_companion(job):
    root = job.paths.get('companion')
    if not root:
        return None
    require(job.target == 'acoustic' and not job.smoke and root.is_dir(),
            'COMPANION_TARGET', 'Select a production acoustic run')
    require(job.cfg.get('companionConfirmed') is True,
            'COMPANION_RIGHTS', 'Confirm permission for the selected companion')
    receipt = root / 'studio-manifest.json'
    require(receipt.is_file() and not receipt.is_symlink() and receipt.resolve() == receipt,
            'COMPANION_MANIFEST', receipt.name)
    data = read_json(receipt)
    require(isinstance(data, dict) and data.get('schema') == 1 and data.get('diagnostic') is False
            and data.get('kind') in ('variance', 'duration') and data.get('language') == job.cfg['language']
            and isinstance(data.get('files'), dict) and isinstance(data.get('models'), dict)
            and all(_HASH.fullmatch(str(data.get(k))) for k in ('dataset', 'sourceVersion')),
            'COMPANION_MANIFEST', receipt.name)
    model = data['models'].get(data['kind'])
    require(isinstance(model, dict) and type(model.get('steps')) is int and model['steps'] > 0
            and all(_HASH.fullmatch(str(model.get(k))) for k in ('sha256', 'fingerprint')),
            'COMPANION_MANIFEST', data['kind'])
    hashes = data['files']
    file = _asset(root, hashes, 'dsconfig.yaml')
    require(sha(file, job.check) == hashes[file.name], 'HASH_MISMATCH', file.name)
    cfg = mapping(file)
    mel = job.records['mel']
    require(all(cfg.get(k) == mel[k] for k in ('sample_rate', 'hop_size')),
            'COMPANION_PROFILE', 'sample_rate / hop_size')
    roles = {}
    if not job.cfg.get('autoDuration'):
        require(cfg.get('dur') and cfg.get('predict_dur'), 'COMPANION_DURATION', 'dsdur')
        roles['dsdur'] = 'dur'
    if data['kind'] == 'variance':
        if cfg.get('pitch'):
            roles['dspitch'] = 'pitch'
        if cfg.get('variance'):
            roles['dsvariance'] = 'variance'
    require(roles, 'COMPANION_UNUSED', 'Duration is already provided by auto training')
    for key in ['linguistic', *roles.values()]:
        name = cfg.get(key)
        require(isinstance(name, str) and name.lower().endswith('.onnx'), 'COMPANION_GRAPH', key)
    common = [cfg.get('linguistic'), cfg.get('phonemes')]
    if cfg.get('languages'):
        common.append(cfg['languages'])
    if cfg.get('speakers'):
        require(isinstance(cfg['speakers'], list) and len(cfg['speakers']) <= 256
                and all(isinstance(n, str) for n in cfg['speakers']), 'COMPANION_ASSET', 'speakers')
        common.extend(n + '.emb' for n in cfg['speakers'])
    for name in ('dictionary-' + data['language'] + '.txt', 'dsdict-' + data['language'] + '.yaml'):
        if name in hashes:
            common.append(name)
    selected = {}
    for folder, role in roles.items():
        entries = {}
        for name in common + [cfg[role]]:
            path = _asset(root, hashes, name)
            require(path.suffix.lower() in ('.json', '.txt', '.yaml', '.emb', '.onnx'),
                    'COMPANION_ASSET', name)
            entries[name] = path
        selected[folder] = entries
    for path in set(p for group in selected.values() for p in group.values()):
        require(sha(path, job.check) == hashes[path.name], 'HASH_MISMATCH', path.name)
        if path.suffix.lower() == '.onnx':
            _standalone_graph(path)
    # Actual copies are independent for portability in OpenUtau.
    job.summary.update(companionBytes=sum(p.stat().st_size for g in selected.values() for p in g.values()),
                       companionRoles=list(roles))
    provenance = {k: data[k] for k in ('sourceVersion', 'dataset', 'kind')}
    provenance['model'] = {k: model[k] for k in ('steps', 'sha256', 'fingerprint')}
    provenance['stages'] = list(roles)
    job.records['companion'] = provenance
    return cfg, roles, selected, hashes


def include_companion(job, bank, plan):
    if not plan:
        return
    from .training import yaml_file
    cfg, roles, selected, hashes = plan
    needs = set(job.records['acousticInputs']).intersection(_CONTROLS)
    if needs or 'dsvariance' in roles:
        require(needs and 'dsvariance' in roles and all(cfg.get('predict_' + key) for key in needs),
                'COMPANION_VARIANCE', ' / '.join(sorted(needs)) or 'No matching expression inputs')
    for folder, role in roles.items():
        dest = inside(bank, folder)
        dest.mkdir()
        for name, source in selected[folder].items():
            job.check()
            target = dest / name
            copy_file(source, target)
            require(sha(target, job.check) == hashes[name], 'HASH_MISMATCH', name)
        # The linguistic graph keeps its original predict_dur input contract.
        local = {key: value for key, value in cfg.items() if key not in ('dur', 'pitch', 'variance') or key == role}
        yaml_file(dest / 'dsconfig.yaml', local)
