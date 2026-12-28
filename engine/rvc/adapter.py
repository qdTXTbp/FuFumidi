# -*- coding: utf-8 -*-
"""RVC 推理适配层（**薄胶水**）—— DSP 与模型全部走 vendor 的上游代码。

    vendor = engine/rvc/vendor/rvc/（RVC-Project 上游，MIT，**一行未改**）

这个文件只做三件上游没做的事：
  1. 把界面/引擎的参数翻译成上游 `pipeline.pipeline(...)` 的入参；
  2. 长音频按**低能量点**切段（思路照搬上游 `Pipeline.pipeline` 里 opt_ts 的做法），避免整首一次性进出显存；
  3. 用 soundfile 做音频 IO（上游 infer/audio.py 依赖 ffmpeg + PyAV，不搬）。

★ 照搬原则：模型构造、版本判定、f0、检索、合成一律用上游实现，**不自研**。
  上游没有的参数（例如老版的 filter_radius）这里也不提供 —— 给一个点了没反应的旋钮更糟。
"""
import os
import sys

from rvc.resources import resources
from rvc.optional import pipeline_class, select_index
from rvc.audio_stream import split_points  # re-export the planning helper

_HERE = os.path.dirname(os.path.abspath(__file__))
_VENDOR = os.path.join(_HERE, 'vendor', 'rvc')
# RMVPE imports configs.config only when a CUDA device is passed.
for _root in (os.path.join(_HERE, 'compat'), _VENDOR):
    if _root not in sys.path:
        sys.path.insert(0, _root)

#: 上游 Config.device_config() 的取值（configs/config.py）：fp16 一套、fp32 一套、≤4G 显存一套
_PAD_TABLE = {
    'half': (3, 10, 60, 65),
    'full': (1, 6, 38, 41),
    'small': (1, 5, 30, 32),
}


class Config(object):
    """上游 `configs.Config` 里**推理真正用到的那几个字段**（其余是 WebUI 的）。"""

    def __init__(self, device, is_half=False, gpu_mem=None):
        self.device = device
        self.is_half = is_half
        if gpu_mem is not None and gpu_mem <= 4:
            self.x_pad, self.x_query, self.x_center, self.x_max = _PAD_TABLE['small']
        else:
            self.x_pad, self.x_query, self.x_center, self.x_max = (
                _PAD_TABLE['half'] if is_half else _PAD_TABLE['full'])


def resolve_device(prefer='auto'):
    """The existing UI sends 'cuda' for the generic GPU choice, including Intel."""
    import torch
    requested = str(prefer or 'auto').strip().lower()
    if requested not in ('auto', 'cuda', 'xpu', 'rocm', 'cpu'):
        requested = 'auto'
    pack = os.environ.get('FUFUMIDI_GPU_KINDS', '').lower()
    disabled = os.environ.get('FUFUMIDI_DISABLE_GPU') == '1'
    cpu = torch.device('cpu'), False, 0.0, requested
    if requested == 'cpu':
        return (*cpu, None)
    if not disabled and pack not in ('dml', 'cpu'):
        if requested != 'xpu' and pack != 'xpu':
            from configs.config import get_device_dtype_sm
            device, dtype, _, memory = get_device_dtype_sm(0)
            hip = getattr(getattr(torch, 'version', None), 'hip', None)
            if device.type == 'cuda' and (hip or (requested != 'rocm' and pack != 'rocm')):
                return device, dtype == torch.float16, memory, requested, None
        if requested != 'rocm' and pack in ('', 'xpu'):
            try:
                if torch.xpu.is_available():
                    from engine_gpu import _probe_torch
                    if _probe_torch('xpu:0')[0]:
                        try:
                            memory = torch.xpu.get_device_properties(0).total_memory / (1024 ** 3)
                        except (AttributeError, RuntimeError, NotImplementedError):
                            memory = None
                        return torch.device('xpu:0'), False, memory, requested, None
            except (AttributeError, RuntimeError, OSError):
                pass
    fallback = None
    if requested != 'auto' or (not disabled and pack in ('cuda', 'rocm', 'xpu')):
        fallback = 'UNSUPPORTED' if pack == 'dml' else 'GPU_INIT'
    return (*cpu, fallback)


def pick_device(prefer='auto'):
    """Return the torch device, half-precision flag and memory in GiB."""
    return resolve_device(prefer)[:3]


def hubert_dir():
    """HuBERT/ContentVec 权重目录（随 kind=rvc 包装，公共组件而不是角色权重）。"""
    return os.environ.get('FUFUMIDI_RVC_HUBERT') or os.path.join(_VENDOR, 'assets', 'hubert_base')


def rmvpe_dir():
    """rmvpe 权重所在目录（上游 `Pipeline.get_f0` 读的是环境变量 rmvpe_root）。"""
    return os.environ.get('FUFUMIDI_RVC_RMVPE') or os.environ.get('rmvpe_root') or os.path.join(_VENDOR, 'assets')


def load_hubert(device, is_half=False, log=print, directory=None):
    """加载 HuBERT：走上游 `infer/hubert.py` 的加载器（transformers 版，不依赖 fairseq）。

    ★ 上游把路径写死成 `<vendor>/assets/hubert_base`；包的权重装在别处时用环境变量指过去
      —— 只改**指向**，不改上游一行代码。
    """
    import infer.hubert as H
    from pathlib import Path
    folder = Path(directory or hubert_dir()).resolve()
    if H.HUBERT_MODEL_PATH != folder:
        H.HUBERT_MODEL_PATH = folder
    H.hubert_audio_requires_normalization.cache_clear()
    if not os.path.isfile(os.path.join(str(H.HUBERT_MODEL_PATH), 'config.json')):
        raise RuntimeError(
            '缺少 HuBERT 权重，请选择包含 hubert_base 的推理资源目录：%s'
            % H.HUBERT_MODEL_PATH)
    log('加载 HuBERT：%s' % H.HUBERT_MODEL_PATH)
    return H.load_hubert_model(device, is_half)


def synth_table():
    """(version, if_f0) → 合成器类 —— **照搬上游** `infer/vc/modules.py::get_vc` 里的映射。"""
    from infer.module.models import (
        SynthesizerTrnMs256NSFsid, SynthesizerTrnMs256NSFsid_nono,
        SynthesizerTrnMs768NSFsid, SynthesizerTrnMs768NSFsid_nono,
    )
    return {
        ('v1', 1): SynthesizerTrnMs256NSFsid,
        ('v1', 0): SynthesizerTrnMs256NSFsid_nono,
        ('v2', 1): SynthesizerTrnMs768NSFsid,
        ('v2', 0): SynthesizerTrnMs768NSFsid_nono,
    }


def load_net_g(model_path, device, is_half=False, log=print):
    """加载角色权重 —— 逻辑**逐行照搬**上游 `infer/vc/modules.py::get_vc`：

        tgt_sr = cpt["config"][-1]
        cpt["config"][-3] = cpt["weight"]["emb_g.weight"].shape[0]   # n_spk 以权重为准
        version = cpt.get("version", "v1")；if_f0 = cpt.get("f0", 1)
        (v1,1)→Ms256 (v1,0)→Ms256_nono (v2,1)→Ms768 (v2,0)→Ms768_nono
        del net_g.enc_q → load_state_dict(strict=False) → eval → half/float
    """
    from rvc.resources import load_voice_checkpoint
    cpt = load_voice_checkpoint(model_path)
    if not isinstance(cpt.get('config'), (list, tuple)) or len(cpt['config']) < 3:
        raise ValueError('音色权重缺少有效的 config 配置')
    cpt['config'] = list(cpt['config'])
    tgt_sr = cpt['config'][-1]
    # ★ n_spk 以权重里 emb_g 的实际行数为准（上游就是这么回填 config[-3] 的）
    cpt['config'][-3] = cpt['weight']['emb_g.weight'].shape[0]
    if_f0 = cpt.get('f0', 1)
    version = cpt.get('version', 'v1')
    table = synth_table()
    cls = table.get((version, if_f0), table[('v1', 1)])
    net_g = cls(*cpt['config'], is_half=is_half)
    del net_g.enc_q
    net_g.load_state_dict(cpt['weight'], strict=False)
    net_g.eval().to(device)
    net_g = net_g.half() if is_half else net_g.float()
    log('模型：%s · %s · f0=%s · %s Hz（%s）'
        % (os.path.basename(model_path), version, if_f0, tgt_sr, 'fp16' if is_half else 'fp32'))
    return net_g, cpt, tgt_sr, version, if_f0


class ConversionSession:
    """One cover job. Keep HuBERT and the current voice, never a bank of GPU models."""

    def __init__(self):
        self.cpu_fallback = None
        self.clear_models()

    def clear_models(self):
        self.device_key = self.voice_key = None
        self.hubert = self.voice = self.pipeline = None
        self.rate = None

    def prepare(self, model_path, device, is_half, mem_gb, identity, log, encoder, pitch):
        try:
            loaded = sys.modules.get('infer.vc.pipeline')
            Pipeline = loaded.Pipeline if loaded is not None else pipeline_class()
        except (ImportError, OSError) as exc:
            raise RuntimeError('请在设置的 GPU 页安装或修复 RVC 推理包：%s' % exc) from exc

        assets = identity[1:] if isinstance(identity, tuple) else ()
        device_key = (str(device), is_half, os.path.realpath(encoder), os.path.realpath(pitch), assets)
        if self.device_key != device_key:
            self.clear_models()
            self.device_key = device_key
        key = (os.path.realpath(model_path), identity)
        reused = self.voice_key == key and identity is not None
        if not reused:
            # Drop the previous net before allocation. Never retain the CPU checkpoint.
            self.voice_key = self.voice = None
            net, checkpoint, rate, version, if_f0 = load_net_g(model_path, device, is_half, log=log)
            del checkpoint
            self.voice = (net, rate, version, if_f0)
            self.voice_key = key
        if self.hubert is None:
            self.hubert = load_hubert(device, is_half, log=log, directory=encoder)
        rate = self.voice[1]
        if self.pipeline is None or self.rate != rate:
            self.pipeline = Pipeline(rate, Config(device, is_half, gpu_mem=mem_gb or None))
            self.rate = rate
        return reused


def convert(in_wav, out_wav, model_path, index_path='', transpose=0, f0_method='rmvpe',
            index_rate=0.3, rms_mix_rate=0.25, protect=0.33, chunk_sec=60,
            device='auto', log=print, on_progress=None, *, session=None, identity=None, model_dir=None):
    """Use the upstream models with a bounded stream and sample-aligned joins."""
    session = session or ConversionSession()
    prior_failure = getattr(session, 'cpu_fallback', None) if device != 'cpu' else None
    if prior_failure:
        dev, is_half, mem_gb, _, _ = resolve_device('cpu')
        requested, fallback = device, prior_failure
    else:
        dev, is_half, mem_gb, requested, fallback = resolve_device(device)

    def run():
        return _convert_once(in_wav, out_wav, model_path, index_path, transpose, f0_method,
                             index_rate, rms_mix_rate, protect, chunk_sec, log, on_progress,
                             session, identity, model_dir, dev, is_half, mem_gb, requested, fallback)

    try:
        return run()
    except RuntimeError as exc:
        if str(dev).split(':')[0] not in ('cuda', 'xpu'):
            raise
        message = str(exc).lower()
        if any(tag in message for tag in ('out of memory', 'cuda_error_out_of_memory',
                                          'alloc_failed', 'out_of_device_memory')):
            fallback = 'GPU_MEMORY'
        elif isinstance(exc, NotImplementedError) or any(tag in message for tag in (
                'xpu', 'sycl', 'level_zero', 'onednn', 'cuda error', 'cublas', 'cudnn',
                'miopen', 'hip error', 'rocblas', 'no kernel image', 'device-side assert')):
            fallback = 'GPU_RUNTIME'
        else:
            raise
    # Exit the exception handler first so the failed graph's frames are collectible.
    # stream_convert only replaces the output after all windows have succeeded.
    session.clear_models()
    session.cpu_fallback = fallback
    log('GPU 变声失败（%s），从头使用 CPU 重算' % fallback)
    if on_progress:
        on_progress(0, '变声（CPU 回退）')
    dev, is_half, mem_gb, _, _ = resolve_device('cpu')
    return run()


def _convert_once(in_wav, out_wav, model_path, index_path, transpose, f0_method,
                  index_rate, rms_mix_rate, protect, chunk_sec, log, on_progress,
                  session, identity, model_dir, dev, is_half, mem_gb, requested, fallback):
    from rvc.audio_stream import stream_convert

    def prog(pct, stage):
        if on_progress:
            on_progress(pct, stage)

    log('设备：%s（fp16=%s%s）' % (dev, is_half, ('，显存 %.1fGB' % mem_gb) if mem_gb else ''))
    if fallback:
        log('请求设备 %s 不可用，已回退到 %s' % (requested, dev))
    if f0_method not in ('pm', 'rmvpe'):
        raise ValueError('此推理包不支持所选音高算法，请改用 RMVPE 或 PM')
    prog(5, '加载模型')
    encoder, pitch = resources(model_dir or os.path.dirname(model_path))
    reused = session.prepare(model_path, dev, is_half, mem_gb, identity, log, encoder, pitch)
    net_g, tgt_sr, version, if_f0 = session.voice
    if if_f0 and f0_method == 'rmvpe' and not (pitch / 'rmvpe.pt').is_file():
        raise RuntimeError('缺少 RMVPE 权重，请检查推理资源目录中的 rmvpe.pt 或改用 PM')
    index_path, warnings = select_index(index_path, index_rate)
    for warning in warnings:
        log(warning)

    def infer(seg):
        # HuBERT produces one feature per 320 input samples with a 400-sample
        # receptive field. Give the last partial frame real reflected context
        # so stream_convert can crop the result instead of padding with silence.
        import numpy as np
        pad = (-len(seg)) % 320 + 80
        seg = np.pad(seg, (0, pad), mode='reflect')
        return session.pipeline.pipeline(
            session.hubert, net_g, 0, seg, [0, 0, 0], int(transpose), f0_method,
            index_path,
            float(index_rate), int(if_f0), int(tgt_sr), 0, float(rms_mix_rate),
            version, float(protect),
        )

    prog(12, '读取音频')
    old_pitch = os.environ.get('rmvpe_root')
    try:
        if if_f0 and f0_method == 'rmvpe':
            os.environ['rmvpe_root'] = str(pitch)
        parts, frames = stream_convert(in_wav, out_wav, tgt_sr, float(chunk_sec), infer, prog,
                                       max_window=session.pipeline.t_max,
                                       envelope_fidelity=1. - float(rms_mix_rate))
    finally:
        if old_pitch is None:
            os.environ.pop('rmvpe_root', None)
        else:
            os.environ['rmvpe_root'] = old_pitch
    actual = str(dev)
    if actual.startswith('cuda'):
        import torch
        if getattr(getattr(torch, 'version', None), 'hip', None):
            actual = actual.replace('cuda', 'rocm', 1)
    return {'ok': True, 'out': out_wav, 'sr': int(tgt_sr), 'seconds': round(frames / float(tgt_sr), 2),
            'version': version, 'if_f0': int(if_f0), 'parts': parts, 'device': actual, 'fp16': is_half,
            'requested_device': requested, 'fallback': fallback, 'voice_loaded': not reused,
            'warnings': warnings, 'index_unavailable': bool(warnings)}
