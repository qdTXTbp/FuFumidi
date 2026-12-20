"""Device query for upstream RMVPE without loading the training WebUI config."""
import re


def get_device_dtype_sm(idx):
    import torch
    cpu = torch.device('cpu'), torch.float32, 0.0, 0.0
    try:
        if not torch.cuda.is_available() or not 0 <= idx < torch.cuda.device_count():
            return cpu
        if getattr(getattr(torch, 'version', None), 'hip', None):
            # HIP exposes the cuda namespace but has no NVIDIA SM version.
            memory = torch.cuda.get_device_properties(idx).total_memory / (1024 ** 3)
            return torch.device('cuda:%d' % idx), torch.float32, 0.0, memory
        major, minor = torch.cuda.get_device_capability(idx)
        sm = major + minor / 10.0
        memory = torch.cuda.get_device_properties(idx).total_memory / (1024 ** 3) + .4
        if memory < 4 or sm < 6.1:
            return cpu
        gtx16 = sm == 7.5 and re.search(r'16[0-9]{2}', torch.cuda.get_device_name(idx))
        dtype = torch.float32 if sm == 6.1 or gtx16 else torch.float16
        return torch.device('cuda:%d' % idx), dtype, sm, memory
    except Exception:
        return cpu
