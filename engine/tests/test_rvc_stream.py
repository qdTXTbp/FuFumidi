"""RVC stream, segment jobs and resource handling with synthetic audio."""
import json
import sys
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import cover_segments
import engine_cover as cover
from rvc import adapter, audio_stream
from rvc.resources import resources


def _tone(tmp_path, rate=16000, seconds=19):
    path = tmp_path / 'input.wav'
    samples = np.arange(rate * seconds + 11) / rate
    wave = .25 * np.sin(2*np.pi*210*samples)
    sf.write(path, np.stack([wave, wave*.75], axis=1), rate, subtype='FLOAT')
    return path


@pytest.mark.parametrize('sr', [16000, 44100, 48000])
def test_stream_resampling_and_overlaps_preserve_clock(tmp_path, sr):
    import soxr
    src = _tone(tmp_path, sr)
    dst = tmp_path / 'output.wav'
    data = sf.read(src, dtype='float32')[0].mean(axis=1)
    expected = (len(data) * 32000 + sr - 1) // sr
    ref = data if sr == 16000 else soxr.resample(data, sr, 16000, quality='HQ')
    sizes, progress = [], []

    def passthrough(x):
        sizes.append(len(x))
        return np.repeat(x, 2)

    parts, length = audio_stream.stream_convert(src, dst, 32000, 5, passthrough,
                                                lambda n, _: progress.append(n))
    actual, rate = sf.read(dst)
    assert parts == len(sizes) > 1 and max(sizes) < 8 * 16000
    assert rate == 32000 and len(actual) == length == expected
    shared = min(length, 2 * len(ref))
    assert np.max(np.abs(actual[:shared] - np.repeat(ref, 2)[:shared])) < .00005
    assert progress == sorted(progress) and progress[-1] == 94


@pytest.mark.parametrize('invalid', [np.array([np.nan]), np.zeros(1), np.zeros((100, 1))])
def test_bad_second_take_keeps_existing_file(tmp_path, invalid):
    src = _tone(tmp_path)
    dst = tmp_path / 'previous.wav'
    dst.write_bytes(b'previous')
    count = 0

    def infer(samples):
        nonlocal count
        count += 1
        return samples if count == 1 else invalid

    with pytest.raises(RuntimeError, match='第 2 段'):
        audio_stream.stream_convert(src, dst, 16000, 5, infer, lambda *_: None)
    assert dst.read_bytes() == b'previous'
    assert set(tmp_path.iterdir()) == {src, dst}


@pytest.mark.parametrize('length', [1600, 1601, 1919, 1920, 1921, 192007])
def test_encoder_never_cuts_off_partial_last_hop(tmp_path, monkeypatch, length):
    source, target = tmp_path / 'source.wav', tmp_path / 'out.wav'
    samples = np.linspace(.15, .35, length, dtype='float32')
    sf.write(source, samples, 16000, subtype='FLOAT')
    seen = []

    def pipeline(hubert, net, sid, audio, *args):
        seen.append(len(audio))
        # A valid-convolution encoder only produces a complete 400-sample window.
        frames = (len(audio) - 400) // 320 + 1
        return np.repeat(audio[:frames * 320], 2)

    session = SimpleNamespace(prepare=lambda *a: False, voice=(None, 32000, 'v1', 1),
                              hubert=None, pipeline=SimpleNamespace(pipeline=pipeline, t_max=8*16000))
    monkeypatch.setattr(adapter, 'resolve_device', lambda _: ('cpu', False, None, 'cpu', None))
    report = adapter.convert(source, target, 'sample.pth', f0_method='pm', device='cpu',
                             chunk_sec=600, session=session)
    out, sr = sf.read(target)
    assert sr == 32000 and report['parts'] == len(seen)
    assert max(seen) + 160 <= session.pipeline.t_max
    if length > session.pipeline.t_max:
        assert len(seen) > 1
    np.testing.assert_allclose(out, np.repeat(samples, 2), atol=1 / 32768)


@pytest.mark.parametrize('name,sm,gb,expected', [
    ('GeForce GTX 1660 Ti', (7, 5), 6, 'float32'),
    ('GeForce RTX 2060', (7, 5), 6, 'float16'),
    ('Pascal', (6, 1), 8, 'float32'),
    ('Older', (6, 0), 8, 'cpu'),
    ('Small', (8, 6), 3, 'cpu'),
    ('Modern', (8, 9), 12, 'float16'),
])
def test_rmvpe_and_synth_share_cuda_profile(monkeypatch, name, sm, gb, expected):
    from configs.config import get_device_dtype_sm
    cuda = SimpleNamespace(is_available=lambda: True, device_count=lambda: 1,
                           get_device_capability=lambda _: sm, get_device_name=lambda _: name,
                           get_device_properties=lambda _: SimpleNamespace(total_memory=gb * 1024**3))
    torch = SimpleNamespace(device=lambda v: SimpleNamespace(type=v.split(':')[0]), cuda=cuda,
                            float32='float32', float16='float16')
    monkeypatch.setitem(sys.modules, 'torch', torch)
    dev, half, _, _, fallback = adapter.resolve_device('cuda')
    pitch_dev, dtype, _, _ = get_device_dtype_sm(0)
    assert dev.type == pitch_dev.type == ('cpu' if expected == 'cpu' else 'cuda')
    assert dtype == ('float32' if expected == 'cpu' else expected)
    assert half == (expected == 'float16')
    assert fallback == ('GPU_INIT' if expected == 'cpu' else None)
    assert get_device_dtype_sm(1)[0].type == 'cpu'


def test_model_rounding_does_not_insert_internal_silence(tmp_path):
    src = _tone(tmp_path)
    dst = tmp_path / 'output.wav'
    audio_stream.stream_convert(src, dst, 16000, 5,
                                lambda x: np.full(len(x)-120, 8192, dtype=np.int16), lambda *_: None)
    assert np.all(sf.read(dst)[0][:-120] == .25)
    with pytest.raises(ValueError, match='覆盖'):
        audio_stream.stream_convert(src, src, 16000, 5, None, None)


def test_empty_windows_skip_pitch_inference_and_keep_source_clock(tmp_path):
    source, target = tmp_path / '静音 输入.wav', tmp_path / '静音 输出.wav'
    frames = 44100 * 4 + 975
    sf.write(source, np.zeros((frames, 2)), 44100)
    progress = []
    parts, length = audio_stream.stream_convert(
        source, target, 32000, 1, lambda audio: pytest.fail('F0 on silence'),
        lambda pct, _: progress.append(pct))
    data, rate = sf.read(target)
    assert parts > 1 and rate == 32000
    assert len(data) == length == (frames * rate + 44099) // 44100
    assert not data.any() and progress[-1] == 94


def test_silent_padding_and_gap_remove_synth_bias_but_keep_quiet_audio(tmp_path):
    source, target = tmp_path / 'source.wav', tmp_path / 'target.wav'
    audio = np.full(16000 * 3, 1e-7, dtype='float32')
    audio[:3200] = audio[12000:26000] = audio[44800:] = 0
    audio[34000:34800] = 0  # 50 ms dropout, shorter than the rest threshold
    sf.write(source, audio, 16000, subtype='FLOAT')
    audio_stream.stream_convert(source, target, 32000, 1,
                                lambda x: np.full(len(x)*2, .25), lambda *_: None)
    converted = sf.read(target)[0]
    assert not converted[:6000].any() and not converted[90000:].any()
    assert not converted[24400:51600].any()
    assert np.all(converted[6600:24000] == .25)
    assert np.all(converted[52000:89200] == .25)
    assert np.max(np.abs(np.diff(converted))) < .002


def test_cancel_after_first_take_preserves_previous_file(tmp_path):
    source, target = _tone(tmp_path), tmp_path / 'prior.wav'
    target.write_bytes(b'prior')

    def cancel(percent, stage):
        if stage == '合成':
            raise InterruptedError('cancelled')

    with pytest.raises(InterruptedError, match='cancelled'):
        audio_stream.stream_convert(source, target, 16000, 5, lambda audio: audio, cancel)
    assert target.read_bytes() == b'prior'
    assert set(tmp_path.iterdir()) == {source, target}


@pytest.mark.parametrize('rate', [22050, 32000, 40000, 48000])
def test_short_unvoiced_bursts_follow_envelope_without_gating_or_copying_pitch(rate):
    t = np.arange(16000, dtype='float32') / 16000
    x = .02 * np.sin(2*np.pi*220*t)
    x[5600:8800] = .02 * np.sin(2*np.pi*6100*t[5600:8800])
    x[11200:] = 1e-7  # never turn quiet breaths into a hard gate
    y = np.full(rate, .12, dtype='float32')
    bypass = audio_stream._tame_sibilants(x, y, rate, 0.)
    guarded = audio_stream._tame_sibilants(x, y, rate, .75)
    assert np.array_equal(bypass, y) and (y == .12).all()
    assert (guarded[:rate//3] == y[:rate//3]).all()  # pitched source, no change
    gain = guarded / y
    np.testing.assert_allclose(gain[rate*4//10:rate//2], 10**(-6.75/20), atol=1e-6)
    assert np.max(abs(np.diff(gain))) < .003
    assert (gain[rate*6//10:] == 1).all()
    # The original is an envelope reference only. No boost or leaked samples.
    quiet = np.full(rate, .005, dtype='float32')
    np.testing.assert_array_equal(audio_stream._tame_sibilants(x, quiet, rate, 1.), quiet)
    assert not audio_stream._tame_sibilants(x, quiet*0, rate, 1.).any()


def test_truncated_prediction_does_not_replace_previous_take_with_silent_tail(tmp_path):
    src = _tone(tmp_path, seconds=2)
    dst = tmp_path / 'previous.wav'
    dst.write_bytes(b'previous')
    with pytest.raises(RuntimeError, match='第 1 段'):
        audio_stream.stream_convert(src, dst, 16000, 5, lambda x: x[:-800], lambda *_: None)
    assert dst.read_bytes() == b'previous'


def test_streamed_stereo_duet_handles_fade_crossing_io_block(tmp_path):
    src = _tone(tmp_path)
    original = src.read_bytes()
    reports = []
    start = 16000
    stop = start + 65536 - 100
    plan = [dict(start=start/16000, end=stop/16000, model='a', harmony='b', transpose=0),
            dict(start=stop/16000, end=(stop+65536+100)/16000, model='b', transpose=2)]

    def render(clip, model, shift, _key):
        out = tmp_path / (model + str(shift) + '.wav')
        sf.write(out, np.full(sf.info(clip).frames*2, .5 if model == 'a' else .25), 32000)
        return out, {'voice_loaded': True}

    out, stats = cover_segments.render_segments(src, str(tmp_path), json.dumps(plan), None,
                                                render, lambda i, n: reports.append((i, n)))
    data, _ = sf.read(out)
    assert src.read_bytes() == original
    assert len(data) == sf.info(src).frames and stats['renders'] == 3
    assert reports == [(0, 3), (1, 3), (2, 3)]
    assert np.allclose(data[stop:stop+320, 0], np.linspace(.375, .25, 320), atol=2e-5)
    assert np.allclose(data[stop+65636:], sf.read(src)[0][stop+65636:], atol=2e-6)


def test_rvc_session_reuses_one_voice_and_invalidates_changed_weights(monkeypatch):
    calls = []
    monkeypatch.setitem(sys.modules, 'infer.vc.pipeline', SimpleNamespace(Pipeline=lambda *_: object()))
    monkeypatch.setattr(adapter, 'load_hubert', lambda *a, **kw: calls.append('hubert') or object())
    monkeypatch.setattr(adapter, 'load_net_g', lambda path, *a, **kw:
                        (calls.append(path) or object(), {}, 40000, 'v2', 1))
    s = adapter.ConversionSession()
    for model, signature, reused in [('a', '1', False), ('a', '1', True), ('a', '2', False),
                                      ('b', '3', False), ('a', '2', False)]:
        assert s.prepare(model, 'cpu', False, 0, signature, print, 'hub', 'pitch') == reused
    assert calls == ['a', 'hubert', 'a', 'b', 'a']
    assert not s.prepare('a', 'cuda', False, 8, '2', print, 'hub', 'pitch')
    assert calls[-2:] == ['a', 'hubert']


def test_resources_follow_voice_pack_and_explicit_override(monkeypatch, tmp_path):
    for key in ('FUFUMIDI_RVC_ASSETS', 'FUFUMIDI_RVC_HUBERT', 'FUFUMIDI_RVC_RMVPE', 'rmvpe_root'):
        monkeypatch.delenv(key, raising=False)
    voice = tmp_path / 'singer'
    pack = tmp_path / 'pack'
    monkeypatch.setenv('FUFUMIDI_RVC_PACK', str(pack))
    (pack / 'hubert_base').mkdir(parents=True)
    (pack / 'hubert_base/config.json').write_text('{}')
    (pack / 'rmvpe.pt').write_bytes(b'pitch')
    assert resources(voice) == (pack / 'hubert_base', pack)
    (voice / 'assets/hubert_base').mkdir(parents=True)
    (voice / 'assets/hubert_base/config.json').write_text('{}')
    (voice / 'rmvpe.pt').write_bytes(b'pitch')
    assert resources(voice) == (voice / 'assets/hubert_base', voice)
    monkeypatch.setenv('FUFUMIDI_RVC_ASSETS', str(tmp_path))
    assert resources(voice) == (tmp_path / 'hubert_base', tmp_path)


def test_missing_harmony_stops_before_separation(monkeypatch, tmp_path, capsys):
    monkeypatch.setenv('FUFUMIDI_MODELS_DIR', str(tmp_path))
    for name in ('lead', 'harmony'):
        voice = tmp_path / 'rvc' / name
        voice.mkdir(parents=True)
        (voice / 'model.json').write_text('{}')
        (voice / ('lead.pth' if name == 'lead' else 'rmvpe.pt')).write_bytes(b'weights')
    rows = [dict(start=0, end=3, model='lead', harmony='harmony', transpose=0)]
    monkeypatch.setattr(sys, 'argv', ['cover', 'all', str(_tone(tmp_path)), '--outdir', str(tmp_path),
                                      '--rvc-model', 'lead', '--segments', json.dumps(rows)])
    monkeypatch.setattr(cover, '_separate_cached', lambda *a: pytest.fail('spent time on separation'))
    assert cover.main() == 1
    assert 'harmony' in capsys.readouterr().out
    assert not (tmp_path / 'state.json').exists()


def test_download_pins_prevent_swapped_or_shadowed_files_before_inference(monkeypatch, tmp_path):
    monkeypatch.setenv('FUFUMIDI_MODELS_DIR', str(tmp_path))
    folder = tmp_path / 'rvc' / 'selected'
    folder.mkdir(parents=True)
    model, index = folder / 'voice.pth', folder / 'voice.index'
    model.write_bytes(b'fixture')
    index.write_bytes(b'indexes')
    pins = {p.name: cover._file_sig(p) for p in (model, index)}
    manifest = {'catalogId': 'selected', 'id': 'selected', 'source': 'files',
                'sha256': pins[model.name], 'indexSha256': pins[index.name],
                'files': {'model': model.name, 'index': index.name}}
    (folder / 'model.json').write_text(json.dumps(manifest))
    monkeypatch.setenv('FUFUMIDI_RVC_PINS', json.dumps({'selected': pins}))
    digests = {}
    cover._verify_download('selected', folder, manifest, digests)
    assert len(digests) == 2
    cover._model_sig(folder, digests)
    assert len(digests) == 3  # reuse both digests, add model.json once
    monkeypatch.setattr(cover, '_run_rvc', lambda *a: pytest.fail('blocked pair reached inference'))
    monkeypatch.setattr(cover, '_run_segment', lambda *a: pytest.fail('blocked pair reached FAISS'))

    def blocked():
        for cache in (None, {}):
            with pytest.raises(RuntimeError, match='权重或索引.*重新下载'):
                cover.do_rvc('unused', tmp_path / 'out', 'selected', job_cache=cache)
        assert not (tmp_path / 'out').exists()

    shadow = folder / '000.index'
    shadow.write_bytes(index.read_bytes())
    blocked()
    shadow.unlink()
    model.write_bytes(b'changed')
    blocked()
    model.write_bytes(b'fixture')
    index.unlink()
    blocked()
    index.write_bytes(b'changed')
    blocked()
    # Mutable installation metadata alone must not override a selected release.
    manifest['indexSha256'] = cover._file_sig(index)
    (folder / 'model.json').write_text(json.dumps(manifest))
    blocked()
    # A local import is not governed by a different voice's download pins.
    cover._verify_download('local', folder, {'source': 'folder'}, {})


def test_encoder_and_pitch_change_invalidate_dry_cache(monkeypatch, tmp_path):
    import shutil

    monkeypatch.setenv('FUFUMIDI_MODELS_DIR', str(tmp_path))
    voice = tmp_path / 'rvc' / 'voice'
    voice.mkdir(parents=True)
    (voice / 'model.json').write_text('{}')
    (voice / 'lead.pth').write_bytes(b'voice')
    shared = tmp_path / 'shared'
    monkeypatch.setenv('FUFUMIDI_RVC_ASSETS', str(shared))
    hubert = shared / 'hubert_base'
    hubert.mkdir(parents=True)
    encoder = hubert / 'model.safetensors'
    pitch = shared / 'rmvpe.pt'
    pitch.write_bytes(b'a')
    encoder.write_bytes(b'a')
    src = _tone(tmp_path, seconds=1)
    calls = []

    def infer(voc, folder, target, *args):
        calls.append(folder)
        shutil.copyfile(voc, target)
        return {'device': 'cpu'}

    monkeypatch.setattr(cover, '_run_rvc', infer)

    def cached():
        _, report = cover.do_rvc(src, tmp_path / 'out', 'voice')
        return bool(report.get('reused'))

    assert not cached() and cached()
    encoder.write_bytes(b'b')
    assert not cached() and cached()
    pitch.write_bytes(b'b')
    assert not cached() and cached()
    assert len(calls) == 3
    monkeypatch.delenv('FUFUMIDI_DISABLE_GPU', raising=False)
    monkeypatch.setenv('FUFUMIDI_GPU_KINDS', 'xpu')
    assert not cached() and cached()
    monkeypatch.setenv('FUFUMIDI_GPU_KINDS', 'rocm')
    assert not cached() and cached()
    monkeypatch.setenv('FUFUMIDI_DISABLE_GPU', '1')
    assert not cached() and cached()
