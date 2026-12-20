# -*- coding: utf-8 -*-
"""P2-1 VST3 离线渲染宿主（Phase A）

背景：应用内置插件节点（core/plugin_node.js）只能模拟 gain/EQ/压缩/饱和；真实 VST3 需要
宿主库。这里用 **pedalboard**（JUCE 封装，pip 可装）做离线宿主，不引入实时宿主：

  · FX：输入 WAV → 加载 .vst3 → 设参数 → 渲染 → 输出 WAV
  · 乐器：给音符列表（MIDI）→ 加载音源 .vst3 → 渲染 → 输出 WAV
  · 插件路径支持 .vst3 包目录或包内 DLL（pedalboard 在 Windows 上两种情况实测均需指向 DLL）

宿主解释器不在安装包里（pip 依赖数 GB 级环境）：由 FUFUMIDI_PLUGIN_PYTHON 指定，
未配置时使用系统 Python；缺少依赖时明确提示用户。

CLI（主进程 main/plugin-host.js 调用；输出单行 JSON）：
  python plugin_render.py list --dir <dir> [--dir ...]
  python plugin_render.py fx --plugin <path> --in a.wav --out b.wav [--params '{"Name":0.5}']
  python plugin_render.py instrument --plugin <path> --notes '[{"note":60,"velocity":100,"start":0,"duration":0.5}]'
                                      --duration 2.0 --out c.wav [--sample-rate 48000]
"""
import argparse
import json
import os
import sys
import time
import tempfile

SR_DEFAULT = 48000


def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + '\n')
    sys.stdout.flush()


def need(mod):
    try:
        return __import__(mod)
    except Exception as e:  # noqa: BLE001
        raise RuntimeError('缺少 Python 依赖 %s（请在插件宿主环境里 pip install %s）：%s'
                           % (mod, mod, str(e)[:160]))


def load_pedalboard():
    return need('pedalboard')


def resolve_plugin(path):
    """插件路径 → pedalboard 可加载的 DLL 路径；支持 .vst3 包目录。"""
    p = os.path.abspath(str(path or ''))
    if os.path.isfile(p):
        return p
    if os.path.isdir(p):
        for root, _dirs, files in os.walk(p):
            for f in files:
                if f.lower().endswith('.vst3'):
                    return os.path.join(root, f)
    raise RuntimeError('找不到 VST3 插件：%s' % p)


def plugin_name(path):
    p = resolve_plugin(path)
    return os.path.basename(p).rsplit('.', 1)[0]


def list_plugins(dirs):
    seen, out = set(), []
    for d in dirs or []:
        d = os.path.abspath(str(d))
        if not os.path.isdir(d):
            continue
        for root, _sub, files in os.walk(d):
            for f in files:
                if not f.lower().endswith('.vst3'):
                    continue
                path = os.path.join(root, f)
                if path in seen:
                    continue
                seen.add(path)
                # 只列可加载的 .vst3 文件（Windows 上真正可加载的是包内 DLL）；
                # 包目录虽也能被 resolve_plugin 递归解析，但不重复列，避免列表噪声。
                out.append({'name': f.rsplit('.', 1)[0], 'path': path, 'format': 'vst3'})
    return out


def make_plugin(path):
    pb = load_pedalboard()
    return pb.load_plugin(resolve_plugin(path))


def apply_params(plugin, params):
    if not isinstance(params, dict) or len(params) > 64:
        raise ValueError('VST3 参数格式无效')
    for name, value in params.items():
        if not isinstance(name, str) or not name or len(name) > 96 or type(value) not in (int, float) or not 0 <= value <= 1:
            raise ValueError('VST3 参数必须是 0 到 1 的归一化数值')
        if name not in plugin.parameters:
            raise ValueError('未知的 VST3 参数：' + name)
        plugin.parameters[name].raw_value = float(value)
    return list(params)


def _sample_rate(requested, default):
    if requested is None or requested == 0:
        return default
    if not isinstance(requested, int) or not 8000 <= requested <= 192000:
        raise ValueError('插件采样率必须是 8000 到 192000 Hz 之间的整数')
    return requested


def _fx_audio(sf, path, requested):
    """Decode to channel-first float32 at the actual rate passed to the plug-in."""
    import numpy as np

    info = sf.info(path)
    if info.frames < 1 or info.samplerate <= 0:
        raise ValueError('输入音频为空或采样率无效')
    sr = _sample_rate(requested, info.samplerate)
    frames = (info.frames * sr + info.samplerate // 2) // info.samplerate
    if frames < 1:
        raise ValueError('输入音频过短，重采样后不足一帧')
    # Ordinary RIFF/WAV cannot represent a data chunk >= 4 GiB.
    width = {'PCM_24': 3, 'PCM_32': 4, 'FLOAT': 4, 'DOUBLE': 8}.get(info.subtype, 2)
    if frames * info.channels * width >= 2 ** 32:
        raise ValueError('重采样后超过 WAV 文件大小上限，请缩短选区或降低采样率')
    if sr == info.samplerate:
        audio = sf.read(path, dtype='float32', always_2d=True)[0].T
    else:
        # The packaged engine includes soxr. A standalone plug-in interpreter
        # may only have Pedalboard, whose file reader also offers sinc SRC.
        try:
            import soxr
        except ImportError:
            from pedalboard.io import AudioFile
            with AudioFile(path).resampled_to(sr) as stream:
                audio = stream.read(frames)
        else:
            source = sf.read(path, dtype='float32', always_2d=True)[0]
            audio = soxr.resample(source, info.samplerate, sr, quality='VHQ').T
    if audio.ndim != 2 or audio.shape[0] != info.channels or not audio.shape[1]:
        raise ValueError('重采样后的音频声道数或长度无效')
    # Some readers round the last fractional sample down, others round up.
    if abs(audio.shape[1] - frames) > 1:
        raise ValueError('重采样后的音频时长不匹配')
    if audio.shape[1] < frames:
        audio = np.pad(audio, ((0, 0), (0, frames - audio.shape[1])))
    audio = audio[:, :frames]
    if not (np.isfinite(audio.min()) and np.isfinite(audio.max())):
        raise ValueError('输入音频包含非有限采样值')
    return audio, sr, info.subtype


def _write_fx(sf, path, out, sr, subtype):
    # A failed render or disk write must not truncate an earlier export.
    if subtype not in ('PCM_16', 'PCM_24', 'PCM_32', 'FLOAT', 'DOUBLE'):
        subtype = 'PCM_16'
    fd, tmp = tempfile.mkstemp(suffix='.wav', dir=os.path.dirname(os.path.abspath(path)))
    os.close(fd)
    try:
        sf.write(tmp, out.T, sr, subtype=subtype)
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def render_fx(args):
    sf = need('soundfile')
    import numpy as np
    t0 = time.time()
    if os.path.exists(args.out) and os.path.samefile(args.input, args.out):
        raise ValueError('请另选输出文件，不能覆盖插件输入音频')
    audio, sr, subtype = _fx_audio(sf, args.input, args.sample_rate)
    plugin = make_plugin(args.plugin)
    params = json.loads(args.params) if args.params else {}
    applied = apply_params(plugin, params)
    out = plugin(audio, float(sr), buffer_size=int(args.buffer or 8192))
    out = np.asarray(out, dtype='float32')
    if out.ndim == 1:
        out = out.reshape(1, -1)
    if out.shape != audio.shape:
        raise ValueError('插件输出声道数或时长无效')
    peak = float(max(abs(out.min()), abs(out.max())))
    if not np.isfinite(peak):
        raise ValueError('插件输出包含非有限采样值')
    # Accumulate in double precision without converting and squaring two
    # entire copies of a long, high-rate mix.
    rms = float(np.sqrt(np.einsum('ij,ij->', out, out, dtype=np.float64) / out.size))
    _write_fx(sf, args.out, out, sr, subtype)
    emit({'ok': True, 'mode': 'fx', 'plugin': plugin.name, 'params': applied,
          'sampleRate': int(sr), 'seconds': round(out.shape[1] / float(sr), 3),
          'peak': round(peak, 5), 'rms': round(rms, 5), 'out': os.path.abspath(args.out),
          'elapsed': round(time.time() - t0, 2)})
    return 0


def status(_args):
    # No VST is loaded while listing local files or checking dependencies.
    need('numpy')
    need('soundfile')
    load_pedalboard()
    emit({'ok': True})


def render_pcm(args):
    """Process planar little-endian float32 blocks staged by the desktop host."""
    import numpy as np
    rate = _sample_rate(args.sample_rate, 0)
    size = args.frames * args.channels * 4
    if not rate or args.channels not in (1, 2) or not 0 < size <= 512 * 1024 ** 2 or os.path.getsize(args.input) != size:
        raise ValueError('音频块大小或格式无效')
    audio = np.fromfile(args.input, dtype='<f4').reshape(args.channels, args.frames)
    if not (np.isfinite(audio.min()) and np.isfinite(audio.max())):
        raise ValueError('输入音频包含非有限采样值')
    plugin = make_plugin(args.plugin)
    apply_params(plugin, json.loads(args.params))
    out = np.asarray(plugin(audio, float(rate), buffer_size=8192), dtype='<f4')
    if out.ndim == 1:
        out = out.reshape(1, -1)
    if out.shape != audio.shape or not (np.isfinite(out.min()) and np.isfinite(out.max())):
        raise ValueError('VST3 输出声道、时长或采样值无效')
    with open(args.out, 'xb') as stream:
        out.tofile(stream)
    emit({'ok': True, 'sampleRate': rate, 'frames': args.frames, 'channels': args.channels})


def render_instrument(args):
    sf = need('soundfile')
    mido = need('mido')
    import numpy as np
    t0 = time.time()
    sr = _sample_rate(args.sample_rate, SR_DEFAULT)
    plugin = make_plugin(args.plugin)
    params = json.loads(args.params) if args.params else {}
    applied = apply_params(plugin, params)
    notes_raw = str(args.notes or '[]')
    if notes_raw.startswith('@'):
        with open(notes_raw[1:], 'r', encoding='utf-8') as f:
            notes_raw = f.read()
    notes = json.loads(notes_raw)
    if not notes:
        raise RuntimeError('没有音符（--notes 为空）')
    msgs = []
    for n in notes:
        note = max(0, min(127, int(n.get('note', 60))))
        vel = max(0, min(127, int(n.get('velocity', 100))))
        start = max(0.0, float(n.get('start', 0.0)))
        dur = max(0.01, float(n.get('duration', 0.5)))
        ch = max(0, min(15, int(n.get('channel', 0))))
        msgs.append(mido.Message('note_on', note=note, velocity=vel, time=start, channel=ch))
        msgs.append(mido.Message('note_off', note=note, velocity=0, time=start + dur, channel=ch))
    msgs.sort(key=lambda m: m.time)
    out = plugin(msgs, duration=float(args.duration), sample_rate=float(sr),
                 num_channels=int(args.channels or 2), buffer_size=int(args.buffer or 8192))
    out = np.asarray(out, dtype='float32')
    if out.ndim == 1:
        out = out.reshape(1, -1)
    sf.write(args.out, out.T, sr)
    peak = float(np.abs(out).max()) if out.size else 0.0
    rms = float(np.sqrt((out.astype('float64') ** 2).mean())) if out.size else 0.0
    emit({'ok': True, 'mode': 'instrument', 'plugin': plugin.name, 'params': applied,
          'sampleRate': sr, 'duration': float(args.duration), 'notes': len(notes),
          'peak': round(peak, 5), 'rms': round(rms, 5), 'out': os.path.abspath(args.out),
          'elapsed': round(time.time() - t0, 2)})
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description='FuFumidi VST3 离线渲染宿主')
    sub = ap.add_subparsers(dest='cmd', required=True)
    sub.add_parser('status').set_defaults(func=status)
    pcm = sub.add_parser('pcm')
    pcm.add_argument('--plugin', required=True)
    pcm.add_argument('--in', dest='input', required=True)
    pcm.add_argument('--out', required=True)
    pcm.add_argument('--params', default='{}')
    pcm.add_argument('--sample-rate', type=int, required=True)
    pcm.add_argument('--frames', type=int, required=True)
    pcm.add_argument('--channels', type=int, required=True)
    pcm.set_defaults(func=render_pcm)
    lp = sub.add_parser('list')
    lp.add_argument('--dir', action='append', default=[])
    lp.set_defaults(func=lambda a: (emit({'ok': True, 'plugins': list_plugins(a.dir)}), 0)[1])
    fx = sub.add_parser('fx')
    fx.add_argument('--plugin', required=True)
    fx.add_argument('--in', dest='input', required=True)
    fx.add_argument('--out', required=True)
    fx.add_argument('--params', default='')
    fx.add_argument('--sample-rate', type=int, default=0)
    fx.add_argument('--buffer', type=int, default=8192)
    fx.set_defaults(func=render_fx)
    ins = sub.add_parser('instrument')
    ins.add_argument('--plugin', required=True)
    ins.add_argument('--notes', required=True)
    ins.add_argument('--duration', type=float, required=True)
    ins.add_argument('--out', required=True)
    ins.add_argument('--params', default='')
    ins.add_argument('--sample-rate', type=int, default=SR_DEFAULT)
    ins.add_argument('--channels', type=int, default=2)
    ins.add_argument('--buffer', type=int, default=8192)
    ins.set_defaults(func=render_instrument)
    a = ap.parse_args(argv)
    try:
        return a.func(a) or 0
    except Exception as e:  # noqa: BLE001
        emit({'ok': False, 'error': str(e), 'code': 'plugin-error'})
        return 1


if __name__ == '__main__':
    sys.exit(main())
