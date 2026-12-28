# -*- coding: utf-8 -*-
"""翻唱工作流（一键）：一首歌 → 分离 → 变声 → 混音 → 成品。

    python engine_cover.py all <歌曲> --outdir <输出目录> --rvc-model <模型 id> [选项]

分工：
  engine_rvc.py   变声（导入的 RVC 模型把原唱人声换成目标音色）
  cover_mix.py    干声 + 伴奏 → 成品（原曲能量比配平 + 吐字 EQ + 后期链）
  本文件          串起来 + 进度协议（###PROG）+ 结果协议（###RESULT）

★ 扒谱与歌词环节已整段删除：RVC 是「把原唱的人声换成另一个音色」，旋律、节奏、咬字
  本来就来自原唱，不需要知道歌词也不需要音符表（cover_notes.py 仍在，调教/扒谱自己用）。
★ 旧的 GPT-SoVITS 逐句参考重合成与「DiffSinger 声库接 RVC」两条通道已删除。

子命令（便于分步调试 / 前端分步显示）：
  analyze  只做分离，产出 vocals/instrumental
  convert  只做「原唱人声 → 目标音色干声」
  mix      只做「干声 + 伴奏 → 成品」
  all      全流程
"""
import argparse
import re
import shutil
import json
import os
import subprocess
import sys
import time
import tempfile
from contextlib import contextmanager

_HERE = os.path.dirname(os.path.abspath(__file__))
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)


def emit_prog(percent, stage='', extra=None):
    d = {'percent': round(float(percent), 1)}
    if stage:
        d['stage'] = stage
    if extra:
        d.update(extra)
    sys.stdout.write('###PROG ' + json.dumps(d, ensure_ascii=False) + chr(10))
    sys.stdout.flush()


def emit_result(obj):
    sys.stdout.write('###RESULT ' + json.dumps(obj, ensure_ascii=False) + chr(10))
    sys.stdout.flush()


def _sig(obj):
    """把任何 JSON 可序列化的东西压成一个短指纹（用于「这步的结果还能用吗」）。"""
    import hashlib
    raw = json.dumps(obj, ensure_ascii=False, sort_keys=True, default=str)
    return hashlib.sha256(raw.encode('utf-8')).hexdigest()[:16]


def _file_sig(path):
    """流式摘要，兼容同名、同长度且保留时间戳的替换文件。"""
    import hashlib
    digest = hashlib.sha256()
    with open(path, 'rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def _job_digest(fp, cache):
    if cache is None:
        return _file_sig(fp)
    st = os.stat(fp)
    key = (os.fspath(fp), st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns)
    if key not in cache:
        cache[key] = _file_sig(fp)
    return cache[key]


def _model_sig(model_dir, job_cache=None):
    items = []
    for root, _, files in os.walk(model_dir):
        for f in files:
            if f.lower().endswith(('.pth', '.pt', '.index', '.ckpt', '.onnx', '.json', '.safetensors', '.bin')):
                fp = os.path.join(root, f)
                items.append((os.path.relpath(fp, model_dir), _job_digest(fp, job_cache)))
    return _sig(sorted(items))


def _audio_sig(path):
    import soundfile as sf
    info = sf.info(path)
    if info.frames <= 0 or info.samplerate <= 0:
        raise ValueError('音频没有有效采样')
    if info.format in ('WAV', 'WAVEX') and info.subtype in ('FLOAT', 'DOUBLE'):
        # A PEAK chunk can include the current second. Equal samples written
        # across that boundary must still hit the same segment cache.
        import hashlib
        h = hashlib.sha256()
        dtype = 'float32' if info.subtype == 'FLOAT' else 'float64'
        with sf.SoundFile(path) as audio:
            for block in audio.blocks(blocksize=65536, dtype=dtype, always_2d=True):
                h.update(memoryview(block).cast('B'))
        digest = dtype + ':' + h.hexdigest()
    else:
        digest = _file_sig(path)
    return [digest, info.samplerate, info.frames, info.channels]


@contextmanager
def _staged_wave(target):
    """同卷暂存。只有正常退出且产物可读才替换已有音频。"""
    import soundfile as sf
    with tempfile.TemporaryDirectory(dir=os.path.dirname(target)) as folder:
        tmp = os.path.join(folder, os.path.basename(target))
        yield tmp
        if sf.info(tmp).frames <= 0:
            raise ValueError('生成的音频为空')
        os.replace(tmp, target)


def _read_meta(path):
    """读旁边那份 `.meta.json`；坏了就当作没有（宁可重算，不许用错结果）。"""
    try:
        with open(path, encoding='utf-8') as f:
            d = json.load(f)
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def _write_meta(path, obj):
    try:
        with tempfile.TemporaryDirectory(dir=os.path.dirname(path)) as folder:
            tmp = os.path.join(folder, 'meta.json')
            with open(tmp, 'w', encoding='utf-8') as f:
                json.dump(obj, f, ensure_ascii=False, indent=1)
            os.replace(tmp, path)
    except OSError:
        pass


def load_state(outdir):
    return _read_meta(os.path.join(outdir, 'state.json'))


def save_state(outdir, obj):
    obj = dict(obj)
    obj['updated'] = time.strftime('%Y-%m-%d %H:%M:%S')
    _write_meta(os.path.join(outdir, 'state.json'), obj)


def default_sep_model():
    """默认分离模型：Models 里的 inst/vox duality v2（配置在 msst_configs）。"""
    root = os.environ.get('FUFUMIDI_MODELS_DIR') or ''
    name = 'melband_roformer_instvox_duality_v2'
    model = os.path.join(root, 'vocal', name, name + '.ckpt')
    cfg = os.path.join(_HERE, 'msst_configs', 'config_melbandroformer_instvoc_duality.yaml')
    if os.path.isfile(model) and os.path.isfile(cfg):
        return model, cfg, 'Mel-Band Roformer'
    return '', '', ''


def cuda_free_gb():
    """Return the eligible MSST backend and reason, respecting the shared probe."""
    if os.environ.get('FUFUMIDI_DISABLE_GPU') == '1':
        return None, '已禁用 GPU'
    try:
        from engine_gpu import detect
        info = detect()
        dev = str(info.get('device') or 'cpu').split(':')[0]
        if dev in ('mps', 'xpu'):
            return dev, '设备可用'
        if dev == 'privateuseone' and info.get('torch_directml'):
            return 'directml', '设备可用'
        # An ONNX provider alone cannot accelerate this PyTorch model.
        if dev != 'cuda':
            return None, info.get('compute_error') or info.get('arch_reason') or '无可用的分离加速设备'
        backend = 'rocm' if info.get('rocm') or info.get('backend') == 'rocm' else 'cuda'
        import torch
        try:
            free, _total = torch.cuda.mem_get_info()
        except (RuntimeError, AttributeError, NotImplementedError):
            # Some HIP runtimes pass the compute probe but cannot query VRAM.
            if backend == 'rocm':
                return backend, '无法查询显存，已通过计算验证'
            raise
        gb = free / (1024 ** 3)
        if gb < 3.0:
            return None, '空闲显存仅 %.1fGB' % gb
        return backend, '空闲显存 %.1fGB' % gb
    except Exception as e:
        return None, str(e)[:60]


def do_separate(audio, outdir, model='', config='', arch='', use_tta=False, batch_size=1,
                log=print, device='auto'):
    """分离：**走与「音频处理」面板同一个引擎入口**（music2midi.py separate），不另写一套。

    · 参数由调用方（主进程 main/separate-common.js）传入；只有 CLI 单跑才用默认模型兜底。
    · GPU 失败 → 自动换 CPU 重跑（必须新进程 + CUDA_VISIBLE_DEVICES='' 才真生效）。
    """
    sep_dir = os.path.join(outdir, 'sep')
    os.makedirs(sep_dir, exist_ok=True)
    if not model:
        model, config, arch = default_sep_model()
        if model:
            log('未指定分离模型 → 用默认 duality 模型')
    if not model:
        raise RuntimeError('找不到分离模型（可显式传 --sep-model/--sep-config/--sep-arch）')

    # The legacy "cuda" option is labelled GPU in ViewCover. Honour the
    # active package (including XPU and ROCm) instead of forcing NVIDIA.
    if device != 'cpu':
        backend, why = cuda_free_gb()
        if device not in ('auto', 'cuda', 'gpu', backend):
            backend, why = None, '指定的分离设备不可用'
        device = backend or 'cpu'
        log('分离计划设备：%s（%s）' % (device, why))

    args = [sys.executable, os.path.join(_HERE, 'music2midi.py'), 'separate', audio,
            '--output', sep_dir, '--model', model, '--arch', arch or '',
            '--format', 'wav', '--batch-size', str(int(batch_size or 1))]
    if str(arch).lower().startswith('scnet'):
        args += ['--stems', 'vocals,instrumental']
    else:
        args.append('--normalize')
    if config:
        args += ['--config', config]
    if use_tta:
        args.append('--tta')

    def _run(dev):
        env = dict(os.environ)
        if dev == 'cpu':
            env['CUDA_VISIBLE_DEVICES'] = ''
            env['FUFUMIDI_DISABLE_GPU'] = '1'
        env.setdefault('PYTHONUNBUFFERED', '1')
        p = subprocess.Popen(args, cwd=_HERE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                             text=True, encoding='utf-8', errors='ignore', env=env)
        last, result = '', {}
        for line in p.stdout:
            if line.startswith('###PROG'):
                try:
                    v = json.loads(line[7:])
                    emit_prog(2 + float(v.get('percent') or 0) * 0.16, '分离')
                except Exception:     # noqa: BLE001
                    pass
            elif line.startswith('###RESULT '):
                try:
                    value = json.loads(line[10:])
                    result = value if isinstance(value, dict) else {}
                except ValueError:
                    result = {}
            elif line.strip():
                last = line.rstrip()[:200]
                if log:
                    log('  ' + last[:160])
        p.wait()
        return p.returncode, result, last

    t0 = time.time()
    code, result, last = _run(device)
    if (code != 0 or result.get('ok') is False) and device != 'cpu':
        log('分离在 GPU 上失败（退出码 %s）→ 回退 CPU 重跑' % code)
        emit_prog(2, '分离（CPU 回退）')
        code, result, last = _run('cpu')
    if code != 0 or result.get('ok') is False:
        raise RuntimeError('分离失败（退出码 %s）：%s' % (code, str(result.get('error') or last)[:200]))

    # The child can recover internally (e.g. an unsupported XPU operator).
    # An older child may omit execution evidence. Never label it from the plan.
    execution = result.get('execution')
    device = ''
    if result.get('ok') is True and isinstance(execution, dict):
        actual = str(execution.get('device') or '').lower().split(':')[0]
        if actual in ('cuda', 'rocm', 'xpu', 'cpu', 'directml', 'dml', 'mps'):
            device = 'rocm' if actual == 'cuda' and os.environ.get('FUFUMIDI_GPU_KINDS') == 'rocm' else actual
    base = os.path.splitext(os.path.basename(audio))[0]
    voc = os.path.join(sep_dir, base + '_Vocals.wav')
    inst = os.path.join(sep_dir, base + '_Instrumental.wav')
    if str(arch).lower().startswith('scnet'):
        # Use the current job's two named stems even when the song filename
        # contains "vocal", or the destination also contains a previous job.
        stems = {os.path.basename(p).lower(): p for p in result.get('outputs', []) if os.path.isfile(p)}
        voc = stems.get((base + '_vocals.wav').lower())
        inst = stems.get((base + '_instrumental.wav').lower())
        if not voc or not inst:
            raise RuntimeError('SCNet 未返回完整人声和伴奏')
    elif not (os.path.isfile(voc) and os.path.isfile(inst)):
        cand = [os.path.join(sep_dir, f) for f in os.listdir(sep_dir)]
        voc = next((c for c in cand if 'vocal' in os.path.basename(c).lower()), voc)
        inst = next((c for c in cand if 'vocal' not in os.path.basename(c).lower()), inst)
    log('分离完成 %.1fs（%s）' % (time.time() - t0, device or '未报告设备'))
    return voc, inst, device


def _cover_backend(device):
    if device == 'cpu' or os.environ.get('FUFUMIDI_DISABLE_GPU') == '1':
        return 'cpu'
    return os.environ.get('FUFUMIDI_GPU_KINDS', 'auto')


def _separate_cached(a, outdir, voc, inst, log):
    import shutil
    if not a.audio or not os.path.isfile(a.audio):
        raise ValueError('缺少输入音频')
    model, config, arch = ((a.sep_model, a.sep_config, a.sep_arch)
                           if a.sep_model else default_sep_model())
    if not model:
        raise ValueError('找不到分离模型')
    meta = os.path.join(outdir, 'sep', 'stems.meta.json')
    sig = _sig([_file_sig(a.audio), _file_sig(model), _file_sig(config) if config else None,
                arch, a.tta, a.device, _cover_backend(a.device),
                [_file_sig(os.path.join(_HERE, name)) for name in ('music2midi.py', 'engine_msst.py')]])
    cached = _read_meta(meta)
    if (a.resume and cached.get('sig') == sig and os.path.isfile(voc) and os.path.isfile(inst)
            and cached.get('voc') == _file_sig(voc) and cached.get('inst') == _file_sig(inst)):
        return '复用已核对的分离结果', ''
    with tempfile.TemporaryDirectory(dir=outdir) as folder:
        work = os.path.join(folder, 'src' + (os.path.splitext(a.audio)[1] or '.wav'))
        shutil.copyfile(a.audio, work)
        v, i, device = do_separate(work, folder, model, config, arch, a.tta, device=a.device)
        # Float WAVs have a sample-based _audio_sig. The cache lookup above
        # compares complete file bytes, so store the same digest here.
        import soundfile as sf
        if any(sf.info(track).frames <= 0 for track in (v, i)):
            raise ValueError('音频没有有效采样')
        v_sig, i_sig = _file_sig(v), _file_sig(i)
        os.makedirs(os.path.dirname(meta), exist_ok=True)
        os.replace(v, voc)
        os.replace(i, inst)
        _write_meta(meta, {'sig': sig, 'voc': v_sig, 'inst': i_sig, 'device': device})
        return ('已分离（%s）' % device if device else '已分离'), device


def _verify_download(model_id, folder, manifest, digests):
    """Check the actual loader inputs before either a cache hit or inference.

    The app supplies the selected release's pins. Local imports have none.
    The CLI can also re-check managed downloads against their install record.
    """
    raw = os.environ.get('FUFUMIDI_RVC_PINS')
    expected = json.loads(raw).get(model_id) if raw else None
    if expected is None and (raw or not manifest.get('catalogId') or manifest.get('source') != 'files'):
        return
    error = '音色「%s」权重或索引缺失、已更改，请移除该音色后重新下载' % model_id
    files = manifest.get('files') or {}
    model, index = files.get('model'), files.get('index') or ''
    if (manifest.get('id') != model_id or manifest.get('catalogId') != model_id
            or manifest.get('source') != 'files' or os.path.islink(folder)
            or not model or os.path.basename(model) != model or os.path.basename(index) != index):
        raise RuntimeError(error)
    recorded = {model: manifest.get('sha256')}
    if index:
        recorded[index] = manifest.get('indexSha256')
    if expected is not None and expected != recorded:
        raise RuntimeError(error)
    try:
        # The RVC loader searches by extension. Refuse shadow files as well as
        # replacement symlinks, even when the expected pair is still present.
        with os.scandir(folder) as entries:
            for item in entries:
                if (not item.is_file(follow_symlinks=False) or
                        (item.name.lower().endswith(('.pth', '.pt', '.index')) and item.name not in recorded)):
                    raise RuntimeError(error)
        for name, digest in recorded.items():
            if _job_digest(os.path.join(folder, name), digests) != digest:
                raise RuntimeError(error)
    except OSError as exc:
        raise RuntimeError(error) from exc


def resolve_rvc_model(model_id):
    """模型 id → (模型目录, 清单)。

    两种落点（见 main/rvc.js）：
      · <模型目录>/rvc/<id>/model.json  —— zip / 逐个文件导入（文件在应用目录里）
      · <模型目录>/rvc/index.json       —— 文件夹导入（**引用式**，dir 指向用户自己的目录）
    """
    root = os.environ.get('FUFUMIDI_MODELS_DIR') or ''
    base = os.path.join(root, 'rvc')
    if (not isinstance(model_id, str) or not model_id.strip(' .')
            or any(c in model_id for c in '/\\:\0')):
        raise ValueError('请选择有效的翻唱模型')

    def checked(folder, manifest):
        # Validate before expensive separation, without importing torch.
        import engine_rvc
        if not engine_rvc.find_weights(folder)[0]:
            raise RuntimeError('找不到音色权重「%s」，请检查原目录或重新导入模型' % model_id)
        return folder, manifest
    d = os.path.join(base, str(model_id))
    mf = os.path.join(d, 'model.json')
    if os.path.isfile(mf):
        try:
            with open(mf, encoding='utf-8') as f:
                return checked(d, json.load(f))
        except (OSError, ValueError):
            pass
    idx = _read_meta(os.path.join(base, 'index.json'))
    m = (idx.get('models') or {}).get(model_id)
    if m and m.get('dir'):
        return checked(m['dir'], m)
    raise RuntimeError('找不到翻唱模型「%s」（已导入的模型在 %s）' % (model_id, base))


def do_rvc(voc, outdir, model_id, device='auto', log=print, resume=True, params=None, job_cache=None):
    """原唱人声 → 目标音色干声（engine_rvc.py convert）。

    ★ 变声是整首最慢的一步（长歌几十分钟），所以同样写 `*.meta.json` 签名：
      模型指纹 + 人声轨 + 全部参数都没变就直接用上次的干声。
    """
    p = params or {}
    model_dir, manifest = resolve_rvc_model(model_id)
    digests = {} if job_cache is None else job_cache
    _verify_download(model_id, model_dir, manifest, digests)
    sdir = os.path.join(outdir, 'rvc')
    os.makedirs(sdir, exist_ok=True)
    dry = os.path.join(sdir, 'dry.wav')
    meta = os.path.join(sdir, 'dry.meta.json')
    from rvc.resources import resources
    encoder, pitch = resources(model_dir)
    voice_sig = _model_sig(model_dir, digests)
    encoder_sig = _model_sig(encoder, digests)
    pitch_file = pitch / 'rmvpe.pt'
    pitch_sig = (_job_digest(pitch_file, digests) if p.get('f0_method', 'rmvpe') == 'rmvpe'
                 and pitch_file.is_file() else None)
    voc_sig = _audio_sig(voc)
    sig = _sig({'model': voice_sig, 'encoder': encoder_sig, 'pitch': pitch_sig, 'id': model_id, 'voc': voc_sig,
                'params': p, 'device': device,
                'backend': _cover_backend(device),
                'engine': [_file_sig(os.path.join(_HERE, f))
                    for f in ('engine_rvc.py', 'rvc/adapter.py', 'rvc/optional.py', 'rvc/audio_stream.py', 'rvc/resources.py',
                              'rvc/compat/configs/config.py', 'rvc/vendor/rvc/infer/rmvpe.py',
                              'rvc/vendor/rvc/infer/vc/pipeline.py', 'rvc/vendor/rvc/tools/cuda_graph.py')]})
    cached = _read_meta(meta)
    reusable = (resume and cached.get('sig') == sig and os.path.isfile(dry) and cached.get('wav') == _file_sig(dry)
                and not cached.get('index_unavailable')
                and cached.get('fallback') not in ('GPU_INIT', 'GPU_MEMORY', 'GPU_RUNTIME'))
    if job_cache is not None:
        from cover_segments import validate_render
        if reusable:
            try:
                validate_render(dry, voc_sig[1], voc_sig[2])
            except (ValueError, RuntimeError, OSError):
                # 旧缓存可能在拼接前就记录了不完整的声部，只重算这一份。
                reusable = False
    if reusable:
        log('变声：复用已有干声（模型与人声轨、参数都没变）')
        if job_cache is None:
            emit_prog(60, '变声', {'reused': True})
        return dry, {'reused': True, 'model': manifest.get('name') or model_id,
                     'device': cached.get('device'),
                     'requested_device': cached.get('requested_device') or device,
                     'fallback': cached.get('fallback')}
    log('变声：%s（%s）' % (manifest.get('name') or model_id, manifest.get('engine') or 'rvc'))
    with _staged_wave(dry) as tmp:
        if job_cache is not None:
            res = _run_segment(voc, model_dir, tmp, p, device, log, job_cache,
                               (voice_sig, encoder_sig, pitch_sig))
            validate_render(tmp, voc_sig[1], voc_sig[2])
        else:
            res = _run_rvc(voc, model_dir, tmp, p, device, log)
        digest = _file_sig(tmp)
    res['out'] = dry
    _write_meta(meta, {'sig': sig, 'model': model_id, 'params': p, 'wav': digest,
                       'device': res.get('device'),
                       'requested_device': res.get('requested_device') or device,
                       'fallback': res.get('fallback'), 'index_unavailable': res.get('index_unavailable', False)})
    return dry, res


def _run_segment(voc, model_dir, dry, p, device, log, job, voice_sig):
    """The cover process is already isolated. Load only on a segment cache miss."""
    import engine_rvc
    pth, index, _ = engine_rvc.find_weights(model_dir)
    if not pth:
        raise RuntimeError('未找到音色权重，请在模型管理中重新导入：%s' % model_dir)
    if 'session' not in job:
        hint = engine_rvc.missing_hint(engine_rvc.deps())
        if hint:
            raise RuntimeError(hint)
        from rvc.adapter import ConversionSession
        job['session'] = ConversionSession()
    from rvc.adapter import convert
    return convert(voc, dry, pth, index_path=index, device=device, log=log, model_dir=model_dir,
                   transpose=p['transpose'], f0_method=p['f0_method'],
                   index_rate=p['index_rate'], rms_mix_rate=p['rms_mix_rate'],
                   protect=p['protect'], chunk_sec=max(5, p['chunk_sec']),
                   session=job['session'], identity=voice_sig, on_progress=job.get('progress'))


def _run_rvc(voc, model_dir, dry, p, device, log):
    cmd = [sys.executable, os.path.join(_HERE, 'engine_rvc.py'), 'convert', voc,
           '--model', model_dir, '--out', dry,
           '--transpose', str(int(p.get('transpose') or 0)),
           '--f0-method', str(p.get('f0_method') or 'rmvpe'),
           '--index-rate', str(float(p.get('index_rate') if p.get('index_rate') is not None else 0.3)),
           '--rms-mix-rate', str(float(p.get('rms_mix_rate') if p.get('rms_mix_rate') is not None else 0.25)),
           '--protect', str(float(p.get('protect') if p.get('protect') is not None else 0.33)),
           '--chunk-sec', str(float(p.get('chunk_sec') or 60)),
           '--device', device]
    if p.get('auto_predict_f0'):
        cmd.append('--auto-predict-f0')
    res = {}
    tail = []
    proc = subprocess.Popen(cmd, cwd=_HERE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            text=True, encoding='utf-8', errors='ignore')
    for line in proc.stdout:
        if line.startswith('###PROG'):
            try:
                v = json.loads(line[7:])
                emit_prog(20 + float(v.get('percent') or 0) * 0.65, '变声',
                          {'part': v.get('parts') and (v.get('part') or 1), 'parts': v.get('parts')})
            except Exception:         # noqa: BLE001
                pass
        elif line.startswith('###RESULT'):
            try:
                res = json.loads(line[9:])
            except Exception:         # noqa: BLE001
                pass
        elif line.strip():
            tail.append(line.rstrip()[:200])
            log('  ' + line.rstrip()[:200])
    proc.wait()
    if proc.returncode != 0 or not (res.get('ok') and os.path.isfile(dry)):
        why = str(res.get('error') or ('进程退出码 %s' % proc.returncode))
        if tail:
            why += '｜' + tail[-1]
        from rvc.optional import conversion_error
        raise RuntimeError(conversion_error(why))
    for w in res.get('warnings') or []:
        log('  ⚠ ' + str(w))
    return res


def _guard_inputs(a, *targets):
    for src in (a.audio, a.vocals, a.instrumental, *getattr(a, 'input_paths', ())):
        if not src:
            continue
        for target in targets:
            if (os.path.normcase(os.path.realpath(src)) == os.path.normcase(os.path.realpath(target))
                    or (os.path.exists(src) and os.path.exists(target) and os.path.samefile(src, target))):
                raise ValueError('输入文件与工作缓存重名，请更换输出目录')


def _publish_cover(folder, outdir, name, info, mix, dry=None, stems=None):
    """先验证整组，独占发布，成品最后可见。冲突时整组换名。"""
    import soundfile as sf
    # 分离缓存可能被下一首覆盖。先复制到同卷临时目录，参与同一次冲突检查与回滚。
    copies = []
    if stems:
        for original, suffix in zip(stems, ('_原唱.wav', '_伴奏.wav')):
            copy = os.path.join(folder, 'stem' + suffix)
            shutil.copyfile(original, copy)
            copies.append((copy, suffix))
    for wav in (mix, dry, *(item[0] for item in copies)):
        if wav and sf.info(wav).frames <= 0:
            raise ValueError('生成的音频为空')
    for n in range(1, 10001):
        stem = name if n == 1 else '%s (%d)' % (name, n)
        base = os.path.join(outdir, stem)
        out, voice, doc = base + '.wav', base + '_干声.wav', base + '_说明.md'
        tracks = [(src, base + suffix) for src, suffix in copies]
        if any(os.path.lexists(path) for path in [out, voice, doc] + [dst for _, dst in tracks]):
            continue
        note = write_readme(folder, stem, info, mixed=bool(dry))
        files = [(note, doc)] + tracks + ([(dry, voice)] if dry else []) + [(mix, out)]
        created = []
        try:
            for source, target in files:
                identity = os.stat(source)
                # Windows rename 已有目标时失败，POSIX rename 则会覆盖。
                if os.name == 'nt':
                    os.rename(source, target)
                else:
                    os.link(source, target)
                created.append((source, target, identity))
            return out, voice if dry else out, doc, [dst for _, dst in tracks]
        except OSError as exc:
            for source, target, identity in reversed(created):
                if not os.path.samestat(identity, os.lstat(target)):
                    raise RuntimeError('发布期间文件发生变化，请检查输出目录') from exc
                if os.name == 'nt':
                    os.rename(target, source)
                else:
                    os.unlink(target)
            if not isinstance(exc, FileExistsError):
                raise
    raise FileExistsError('输出目录同名文件过多，请更换成品名称')


def write_readme(outdir, name, info, *, mixed):
    p = os.path.join(outdir, name + '_说明.md')
    rows = [
        ('原曲', info.get('source', '')),
        ('时长', '%s 秒' % info.get('seconds', '')),
        ('音色（模型）', info.get('singer', '')),
        ('引擎', info.get('engine', '')),
        ('变调', '见下方分段明细' if info.get('segments') else '%s 半音' % info.get('transpose', 0)),
        ('f0 算法', info.get('f0_method', '')),
        ('变声比例', '%g%%' % (100 * info.get('voice_mix', 1))),
        ('index 检索', info.get('index_rate', '')),
        ('原曲 人声/伴奏 能量比', info.get('orig_vocal_over_inst', '')),
        ('成品配平', '%s dB（其中清晰度 %s dB）' % (info.get('level_match_db', ''), info.get('clarity_boost_db', ''))),
        ('辅音区 2.5-6k 占比', '变声后 %s / 原唱 %s' % (info.get('share_syn', ''), info.get('share_orig', ''))),
    ]
    if mixed and 'ceiling_db' in info:
        rows.extend([
            ('立体声峰值上限', '%g dBFS' % info['ceiling_db']),
            ('输出采样峰值 / RMS', '%s / %s dBFS' % tuple(
                info[k] if info[k] is not None else '−∞' for k in ('peak_dbfs', 'rms_dbfs'))),
            ('自动提升 / 总增益', '%s / %s dB' % ('开' if info['auto_level'] else '关', info['master_gain_db'])),
            ('人声压缩混合比例', '%g%%' % (100 * info['compression'])),
        ])
    txt = ['# %s · 翻唱工作流产出' % name, '', '| 项 | 值 |', '| --- | --- |']
    txt += ['| %s | %s |' % r for r in rows]
    txt += ['', '## 文件', '']
    if info.get('stem_files'):
        txt += ['- %s_原唱.wav' % name, '- %s_伴奏.wav' % name]
    if mixed:
        txt += ['- %s.wav —— 成品（变声人声 + 分离伴奏）' % name,
                '- %s_干声.wav —— 变声后的人声（未混伴奏）' % name]
    else:
        txt.append('- %s.wav —— 变声整轨（未混伴奏）' % name)
    txt += ['', '> 由 FuFumidi 翻唱工作流自动生成。',
            '> 模型为社区开源权重（CC-BY-NC-4.0）：禁止商用，须署名训练者。']
    if info.get('segments'):
        txt += ['', '## 分段变声', '']
        for row in info['segments']:
            models = row['model']
            if row.get('harmony'):
                models += ' + %s（合唱相对主唱 %g dB）' % (row['harmony'], row.get('harmonyDb', 0))
            txt.append('- %g–%g s · %s · %+d' % (row['start'], row['end'], models, row['transpose']))
    with open(p, 'w', encoding='utf-8') as f:
        f.write(chr(10).join(txt))
    return p


def _deliver_stems(folder, name, vocals, backing):
    """Freeze the separated pair before a second song can replace the cache."""
    target = tempfile.mkdtemp(prefix=name[:60] + '_', dir=folder)
    paths = [os.path.join(target, part) for part in ('原唱.wav', '伴奏.wav')]
    try:
        for src, dst in zip((vocals, backing), paths):
            shutil.copyfile(src, dst)
    except Exception:
        shutil.rmtree(target, ignore_errors=True)
        raise
    return paths


def _clip_preview(source, folder, role, start, seconds=15):
    from audio_probe import ffmpeg_exe
    import soundfile as sf
    target = os.path.join(folder, role + '.wav')
    cmd = [ffmpeg_exe(), '-nostdin', '-v', 'error', '-ss', str(start), '-i', source,
           '-map', '0:a:0', '-t', str(seconds), '-ar', '44100', '-c:a', 'pcm_s24le', target]
    process = subprocess.run(cmd, capture_output=True, timeout=120)
    if process.returncode or not os.path.isfile(target):
        raise ValueError('试听片段解码失败 ' + process.stderr.decode('utf8', errors='replace')[-220:])
    if sf.info(target).frames < 4410:
        raise ValueError('试听起点太靠近结尾，请提前选择')
    return target


def _input_wav(source, folder, role):
    """Keep valid WAVs as-is. Decode compressed files once for RVC, DSP and export."""
    import soundfile as sf
    from audio_probe import ffmpeg_exe
    try:
        if sf.info(source).format in ('WAV', 'WAVEX', 'RF64'):
            return source
    except (OSError, RuntimeError):
        pass
    target = os.path.join(folder, role + '.wav')
    process = subprocess.run([ffmpeg_exe(), '-nostdin', '-v', 'error', '-i', source,
                              '-map', '0:a:0', '-c:a', 'pcm_s24le', target],
                             capture_output=True, timeout=1200)
    if process.returncode or not os.path.isfile(target) or sf.info(target).frames <= 0:
        raise ValueError('读取文件失败')
    return target


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest='cmd', required=True)
    for nm in ('analyze', 'convert', 'mix', 'all'):
        s = sub.add_parser(nm)
        s.add_argument('audio', nargs='?' if nm != 'all' else None)
        s.add_argument('--outdir', required=True)
        s.add_argument('--rvc-model', default='', help='导入的翻唱模型 id（见 <模型目录>/rvc）')
        s.add_argument('--name', default='')
        s.add_argument('--device', default='cuda')
        s.add_argument('--sep-model', default='')
        s.add_argument('--sep-config', default='')
        s.add_argument('--sep-arch', default='')
        s.add_argument('--tta', action='store_true')
        s.add_argument('--clarity-db', type=float, default=2.0)
        s.add_argument('--preview-start', type=float)
        s.add_argument('--preview-seconds', type=float, default=15.0)
        s.add_argument('--voice-mix', type=float, default=1.0)
        s.add_argument('--save-stems', action='store_true')
        s.add_argument('--segments', default='')
        s.add_argument('--reverb-wet', type=float, default=0.09)
        s.add_argument('--backing-db', type=float, default=0)
        s.add_argument('--vocal-pan', type=float, default=0)
        s.add_argument('--ceiling-db', type=float, default=-1)
        s.add_argument('--compression', type=float, default=1)
        s.add_argument('--no-auto-level', action='store_true')
        s.add_argument('--doubling', action='store_true')
        s.add_argument('--no-separate', action='store_true',
                       help='不分离：整曲直接变声（没有伴奏可混，成品=变声后的整轨）')
        s.add_argument('--vocals', default='', help='已分离好的人声轨（给了就跳过分离）')
        s.add_argument('--instrumental', default='', help='已分离好的伴奏轨（给了就跳过分离）')
        s.add_argument('--no-resume', dest='resume', action='store_false',
                       help='不复用上次的中间结果（分离 / 变声全部重算）')
        s.set_defaults(resume=True)
        # ---- RVC 参数（界面「常用 + 高级」直接映射过来，界面不自己实现 DSP）
        s.add_argument('--transpose', type=int, default=0)
        s.add_argument('--f0-method', default='rmvpe')
        s.add_argument('--index-rate', type=float, default=0.3)
        s.add_argument('--rms-mix-rate', type=float, default=0.25)
        s.add_argument('--protect', type=float, default=0.33)
        s.add_argument('--chunk-sec', type=float, default=60)
        s.add_argument('--auto-predict-f0', dest='auto_predict_f0', action='store_true')
        s.set_defaults(auto_predict_f0=False)
    a = ap.parse_args()
    try:
        if not .1 <= a.preview_seconds <= 15 or not 0 <= a.voice_mix <= 1:
            raise ValueError('试听时长或变声比例超出范围')
        if not 5 <= a.chunk_sec <= 600:
            raise ValueError('变声分块须在 5 至 600 秒之间')
        if a.f0_method not in ('pm', 'rmvpe'):
            raise ValueError('此推理包不支持所选音高算法，请改用 RMVPE 或 PM')
        if a.cmd in ('all', 'convert') and not a.rvc_model:
            raise ValueError('缺少翻唱模型，请先导入音色')
        if a.segments:
            import cover_segments
            rows = cover_segments.parse_plan(a.segments)
            if a.cmd != 'all':
                raise ValueError('分段翻唱仅支持完整工作流')
            if a.preview_start is not None:
                rows = [r for r in rows if r['end'] > a.preview_start and r['start'] < a.preview_start + a.preview_seconds]
                if not rows:
                    raise ValueError('试听范围与翻唱分段没有交集')
            for voice in dict.fromkeys(m for r in rows for m in (r['model'], r.get('harmony')) if m):
                resolve_rvc_model(voice)
        elif a.cmd in ('all', 'convert'):
            resolve_rvc_model(a.rvc_model)
        if not (0 <= a.reverb_wet <= 0.6 and -24 <= a.backing_db <= 12 and -1 <= a.vocal_pan <= 1
                and -12 <= a.ceiling_db <= -0.5 and 0 <= a.compression <= 1):
            raise ValueError('混音参数超出范围')
        if a.preview_start is not None:
            if a.cmd != 'all' or not 0 <= a.preview_start <= 86400:
                raise ValueError('试听时间无效')
            preview = os.path.join(os.path.abspath(a.outdir), '试听')
            os.makedirs(preview, exist_ok=True)
            # 试听先截取再分离，整曲的状态、干声、分离缓存均不被替换。
            with tempfile.TemporaryDirectory(dir=preview) as temp:
                source = a.audio
                if a.vocals and a.instrumental:
                    a.vocals = _clip_preview(a.vocals, temp, 'voice', a.preview_start, a.preview_seconds)
                    a.instrumental = _clip_preview(a.instrumental, temp, 'backing', a.preview_start, a.preview_seconds)
                else:
                    a.audio = _clip_preview(source, temp, 'source', a.preview_start, a.preview_seconds)
                return _execute(a, temp, preview, source)
        folder = os.path.abspath(a.outdir)
        if a.cmd == 'all' and (a.no_separate or (a.vocals and a.instrumental)):
            source = a.audio
            a.input_paths = (a.audio, a.vocals, a.instrumental)
            os.makedirs(folder, exist_ok=True)
            with tempfile.TemporaryDirectory(dir=folder) as temp:
                if a.no_separate:
                    a.audio = _input_wav(a.audio, temp, 'lead')
                else:
                    a.vocals = _input_wav(a.vocals, temp, 'lead')
                    a.instrumental = _input_wav(a.instrumental, temp, 'backing')
                    # Always publish independent WAV stems, never temp paths.
                    a.save_stems = True
                return _execute(a, folder, folder, source)
        return _execute(a, folder, folder, a.audio)
    except Exception as e:
        emit_result({'ok': False, 'error': str(e)})
        return 1


def _execute(a, outdir, delivery, source):
    os.makedirs(outdir, exist_ok=True)
    name = a.name or os.path.splitext(os.path.basename(source or 'cover'))[0]
    if (not name.strip() or name.endswith((' ', '.')) or re.search(r'[<>:"/\\|?*\x00-\x1f]', name)
            or re.fullmatch(r'CON|PRN|AUX|NUL|(?:COM|LPT)[1-9¹²³]', name.split('.')[0].rstrip(), re.I)):
        emit_result({'ok': False, 'error': '成品名称无效，请检查特殊字符、保留名称或结尾空格'})
        return 1
    info = {'source': os.path.basename(source or '')}
    if a.preview_start is not None:
        info['preview_start'] = a.preview_start
        name += '_试听_%gs' % a.preview_start
    t_all = time.time()
    log_ = print
    try:
        sep_dir = os.path.join(outdir, 'sep')
        voc = os.path.join(sep_dir, 'src_Vocals.wav')
        inst = os.path.join(sep_dir, 'src_Instrumental.wav')
        if a.cmd in ('convert', 'all'):
            _guard_inputs(a, os.path.join(outdir, 'rvc', 'dry.wav'),
                          os.path.join(outdir, 'rvc', 'dry.meta.json'))
        if a.cmd != 'analyze':
            _guard_inputs(a, os.path.join(outdir, 'state.json'))
        prev_state = load_state(outdir) if a.resume else {}
        if prev_state.get('stage'):
            log_('输出目录里已有上次的状态：stage=%s（--no-resume 可全部重算）' % prev_state['stage'])
        # ⓪ 不分离：整曲直接变声（用户自主选择，不强制人声分离模型）
        if getattr(a, 'no_separate', False) and a.cmd == 'all':
            voc, inst = a.audio, ''
            info['separate'] = '未分离（变声整曲）'
            log_('未分离：整曲直接变声（可用 --sep-model 指定分离模型改变这一行为）')
        # ① 直接复用调用方给的分离结果（音频处理面板刚导出的音轨 / 之前跑过的结果）
        elif a.vocals and a.instrumental and os.path.isfile(a.vocals) and os.path.isfile(a.instrumental):
            voc, inst = a.vocals, a.instrumental
            info['separate'] = '复用已有分离结果（跳过分离）'
            log_('复用已有分离结果，跳过分离')
        elif a.cmd in ('analyze', 'all'):
            _guard_inputs(a, voc, inst, os.path.join(sep_dir, 'stems.meta.json'))
            sep_desc, sep_device = _separate_cached(a, outdir, voc, inst, log_)
            info['separate'] = sep_desc
            if sep_device:
                info['separate_device'] = sep_device
        elif os.path.isfile(voc) and os.path.isfile(inst):
            info['separate'] = '复用本次输出目录里已有的分离结果'
        if a.cmd == 'analyze':
            if getattr(a, 'save_stems', False):
                voc, inst = _deliver_stems(delivery, name, voc, inst)
            emit_result({'ok': True, 'stage': 'analyze', 'vocals': voc, 'instrumental': inst, 'info': info})
            return 0

        params = {'transpose': a.transpose, 'f0_method': a.f0_method, 'index_rate': a.index_rate,
                  'rms_mix_rate': a.rms_mix_rate,
                  'protect': a.protect, 'chunk_sec': a.chunk_sec, 'auto_predict_f0': a.auto_predict_f0}
        if a.cmd in ('convert', 'all'):
            emit_prog(20, '变声')
            if a.segments:
                import cover_segments
                _guard_inputs(a, os.path.join(outdir, 'rvc', 'segments.wav'))

                job_cache = {}

                def convert_segment(path, model, shift, key):
                    folder = os.path.join(outdir, 'rvc', 'parts', _sig(key))
                    _guard_inputs(a, os.path.join(folder, 'rvc', 'dry.wav'),
                                  os.path.join(folder, 'rvc', 'dry.meta.json'))
                    return do_rvc(path, folder, model, device=a.device, log=log_,
                                  resume=a.resume, params=dict(params, transpose=shift), job_cache=job_cache)

                def progress(index, count):
                    def update(percent, _stage):
                        emit_prog(20 + 60 * (index + percent / 100) / count, '分段变声',
                                  {'part': index + 1, 'parts': count})
                    job_cache['progress'] = update
                    update(0, '')

                try:
                    dry, sres = cover_segments.render_segments(voc, outdir, a.segments, a.preview_start,
                                                               convert_segment, progress)
                finally:
                    job_cache.clear()
                info.update(segments=sres['segments'], cached=sres['cached'], renders=sres['renders'],
                            voice_loads=sres['voice_loads'])
                manifest = {'name': ' / '.join(dict.fromkeys(m for row in info['segments']
                                                              for m in (row['model'], row.get('harmony')) if m))}
            else:
                dry, sres = do_rvc(voc, outdir, a.rvc_model, device=a.device, log=log_,
                                   resume=a.resume, params=params)
                _model_dir, manifest = resolve_rvc_model(a.rvc_model)
            info.update({'singer': manifest.get('name') or a.rvc_model,
                         'engine': manifest.get('engine') or 'rvc',
                         'device': sres.get('device'),
                         'requested_device': sres.get('requested_device') or a.device,
                         'rvc_fallback': sres.get('fallback'),
                         'transpose': a.transpose, 'f0_method': a.f0_method,
                         'index_rate': a.index_rate, 'rvc_reused': bool(sres.get('reused'))})
            save_state(outdir, {'stage': 'convert', 'dry': dry, 'info': info})
            if a.cmd == 'convert':
                emit_result({'ok': True, 'stage': 'convert', 'dry': dry, 'info': info})
                return 0
        else:
            dry = os.path.join(outdir, 'rvc', 'dry.wav')
            if not os.path.isfile(dry):
                emit_result({'ok': False, 'error': '没有变声结果：先跑 convert（或 all）'})
                return 1

        emit_prog(88, '混音')
        import soundfile as sf
        seconds = float(sf.info(dry).duration or 0)
        with tempfile.TemporaryDirectory(dir=outdir) as folder:
            tmp = os.path.join(folder, 'mix.wav')
            voice = None
            info['voice_mix'] = getattr(a, 'voice_mix', 1.)
            if info['voice_mix'] < 1:
                from cover_mix import blend_lead
                blended = os.path.join(folder, 'blend.wav')
                blend_lead(voc, dry, blended, a.voice_mix)
                dry = blended
            if not inst:
                shutil.copyfile(dry, tmp)
                info['separate'] = '未分离（变声整曲，无伴奏混音）'
                info.update({'seconds': round(seconds, 6), 'clarity_boost_db': 0})
            else:
                import cover_mix as CM
                stats = CM.mix_song([dry], inst, voc, tmp, [(0.0, seconds)],
                                    vocal_boost_db=a.clarity_db, reverb_wet=a.reverb_wet,
                                    backing_db=a.backing_db, vocal_pan=a.vocal_pan, doubling=a.doubling,
                                    ceiling_db=a.ceiling_db, compression=a.compression,
                                    auto_level=not a.no_auto_level,
                                    progress=lambda ratio: emit_prog(88 + 9 * ratio, '混音'))
                info.update(reverb_wet=a.reverb_wet, backing_db=a.backing_db,
                            vocal_pan=a.vocal_pan, doubling=a.doubling)
                voice = stats['dry']
                try:
                    so = CM.band_shares(voc)
                    emit_prog(98, '混音')
                    ss = CM.band_shares(voice)
                    emit_prog(99, '混音')
                    info['share_orig'] = '%.3f/%.3f/%.3f' % tuple(so)
                    info['share_syn'] = '%.3f/%.3f/%.3f' % tuple(ss)
                except Exception:
                    pass
                info.update({k: stats[k] for k in ('seconds', 'orig_vocal_over_inst',
                                                    'level_match_db', 'clarity_boost_db', 'peak_dbfs',
                                                    'rms_dbfs', 'master_gain_db', 'match_limited',
                                                    'ceiling_db', 'compression', 'auto_level')})
            keep_stems = inst and (getattr(a, 'save_stems', False) or a.preview_start is not None or
                                   any(os.path.dirname(os.path.realpath(p)) == os.path.realpath(sep_dir)
                                       for p in (voc, inst)))
            info['stem_files'] = bool(keep_stems)
            out_wav, dry_path, readme, tracks = _publish_cover(
                folder, delivery, name, info, tmp, voice, (voc, inst) if keep_stems else None)
            if tracks:
                voc, inst = tracks
        save_state(outdir, {'stage': 'done', 'info': info, 'out': out_wav,
                            'dry': dry_path, 'readme': readme, 'vocals': voc if inst else '', 'instrumental': inst})
        emit_prog(100, '完成')
        emit_result({'ok': True, 'stage': 'all', 'out': out_wav, 'dry': dry_path, 'readme': readme,
                     'source': source, 'vocals': voc if inst else '',
                     'instrumental': inst,
                     'elapsed_s': round(time.time() - t_all, 1), 'info': info})
        return 0
    except Exception as e:
        emit_result({'ok': False, 'error': str(e)})
        return 1


if __name__ == '__main__':
    # Keep upstream RMVPE's implicit torch.load restricted in this worker only.
    os.environ.pop('TORCH_FORCE_NO_WEIGHTS_ONLY_LOAD', None)
    os.environ['TORCH_FORCE_WEIGHTS_ONLY_LOAD'] = '1'
    sys.exit(main())
