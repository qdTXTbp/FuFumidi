"""Resolve the exact local encoder and pitch weights used by an RVC job."""
import os
import re
from pathlib import Path


class InvalidVoiceWeights(ValueError):
    """A content error, not a missing dependency or inaccessible path."""


def load_voice_checkpoint(path):
    """Use the same restricted reader for import checks and actual conversion."""
    import pickle
    import torch

    release = re.match(r'^(\d+)\.(\d+)\.(\d+)(?:\+|$)', str(getattr(torch, '__version__', '')))
    if not release or tuple(map(int, release.groups())) < (2, 6, 0):
        raise RuntimeError('请更新翻唱推理包，读取音色权重需要 PyTorch 2.6.0 或更高正式版')
    try:
        checkpoint = torch.load(path, map_location='cpu', weights_only=True)
    except (pickle.UnpicklingError, EOFError) as exc:
        # Avoid surfacing torch's suggested unsafe retry in the import dialog.
        raise InvalidVoiceWeights('无法按纯权重格式读取，请使用可信来源导出的标准 RVC 音色包') from exc
    except TypeError as exc:
        raise RuntimeError('当前推理包无法按纯权重格式读取，请更新后重试') from exc
    except RuntimeError as exc:
        if str(exc).startswith(('PytorchStreamReader failed reading zip archive', 'Invalid magic number',
                                'Invalid protocol version')):
            raise InvalidVoiceWeights('权重文件格式错误或不完整') from exc
        raise
    if not isinstance(checkpoint, dict):
        raise InvalidVoiceWeights('音色权重缺少配置字典')
    return checkpoint


def resources(model_dir):
    bundled = Path(__file__).parent / 'vendor' / 'rvc' / 'assets'
    model = Path(model_dir)
    external = os.environ.get('FUFUMIDI_RVC_ASSETS')
    pack = os.environ.get('FUFUMIDI_RVC_PACK')
    common = [Path(pack)] if pack else []
    root = os.environ.get('FUFUMIDI_MODELS_DIR')
    if root:
        common.append(Path(root) / 'rvc' / 'assets')
    common.append(bundled)

    encoder = os.environ.get('FUFUMIDI_RVC_HUBERT')
    pitch = os.environ.get('FUFUMIDI_RVC_RMVPE') or os.environ.get('rmvpe_root')
    private = model / 'assets'
    if external:
        return Path(external) / 'hubert_base', Path(external)
    if (private / 'hubert_base' / 'config.json').is_file():
        encoder = private / 'hubert_base'
    for folder in (private, model):
        if (folder / 'rmvpe.pt').is_file():
            pitch = folder
            break
    if not encoder:
        encoder = next((p / 'hubert_base' for p in common if (p / 'hubert_base' / 'config.json').is_file()),
                       bundled / 'hubert_base')
    if not pitch:
        pitch = next((p for p in common if (p / 'rmvpe.pt').is_file()), bundled)
    return Path(encoder), Path(pitch)
