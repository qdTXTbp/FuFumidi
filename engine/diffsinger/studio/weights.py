"""Validate a selected training checkpoint before handing it to an upstream trainer."""
from __future__ import annotations

from pathlib import Path
import sys
import zipfile


def isolate(target, source, destination):
    import torch
    if not zipfile.is_zipfile(source):
        raise ValueError('A PyTorch ZIP training checkpoint is required')
    obj = torch.load(source, weights_only=True, map_location='cpu')
    if not isinstance(obj, dict):
        raise ValueError('Missing state_dict')
    state = obj.get('state_dict')
    if not isinstance(state, dict) or not state or any(
            not isinstance(key, str) or not isinstance(tensor, torch.Tensor)
            for key, tensor in state.items()):
        raise ValueError('Expected named tensor weights')
    if target == 'vocoder':
        if not any('generator.' in k for k in state):
            raise ValueError('Select a SingingVocoders training checkpoint')
        accepted = {}
    else:
        category = 'variance' if target == 'duration' else target
        if obj.get('category') != category:
            raise ValueError(f'Select a {category} checkpoint')
        accepted = {'category': category}
    # Never load the original object again in an upstream process. Optimizer,
    # callback and trainer state belong only to protected local resume files.
    accepted['state_dict'] = {str(k): v.detach().clone() for k, v in state.items()}
    torch.save(accepted, destination)


if __name__ == '__main__':
    isolate(sys.argv[1], Path(sys.argv[2]), Path(sys.argv[3]))
