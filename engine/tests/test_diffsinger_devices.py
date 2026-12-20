"""Synthetic DiffSinger test bank. Contains no singing voice or trained weights."""
import json
import os
from types import SimpleNamespace

import pytest
import numpy as np
import onnx
from onnx import helper as h, TensorProto as T, numpy_helper as nh
from diffsinger import session as S, voicebank as VB, RenderError
from diffsinger.pipeline import render_phrase
from diffsinger.speaker_embed import frame_tensor_for
from engine_vbcheck import check_diffsinger
from singing.openutau.diffsinger.session import render_notes_sync

F = T.FLOAT
I = T.INT64


@pytest.fixture
def bank(tmp_path):
    base = tmp_path
    vb = base / '声库'
    dur = vb / 'dsdur'
    voc = base / '外部声码器'
    dur.mkdir(parents=True)
    voc.mkdir()

    def write(folder, name, text):
        (folder / name).write_text(text, encoding='utf8')

    write(vb, 'dsconfig.yaml', '''acoustic: acoustic.onnx
vocoder: test
phonemes: tokens.json
speakers: [one, two]
hidden_size: 4
num_mel_bins: 4
use_continuous_acceleration: true
use_variable_depth: true
max_depth: 1
''')
    write(dur, 'dsconfig.yaml', '''linguistic: linguistic.onnx
dur: dur.onnx
phonemes: tokens.json
speakers: [one, two]
hidden_size: 4
''')
    write(voc, 'vocoder.yaml', 'model: voice.onnx\nnum_mel_bins: 4\n')
    for d in [vb, dur]:
        write(d, 'tokens.json', json.dumps({'SP': 1, 'AP': 2, 'a': 3, 'i': 4}))
    write(dur, 'dictionary-zh.txt', 'a\ta\ni\ti\n')
    for name, gain in [('one', 0.2), ('two', 0.6)]:
        np.full(4, gain, dtype='<f4').tofile(vb / (name + '.emb'))

    def graph(path, names, outputs, nodes, **params):
        def value(desc):
            name, kind, *dims = desc
            return h.make_tensor_value_info(name, kind, dims)

        g = h.make_graph(nodes, path.stem, list(map(value, names)), list(map(value, outputs)),
                         [nh.from_array(np.asarray(v), k) for k, v in params.items()])
        model = h.make_model(g, ir_version=8, opset_imports=[h.make_opsetid('', 13)])
        onnx.checker.check_model(model)
        onnx.save(model, str(path))

    node = h.make_node
    graph(dur / 'linguistic.onnx',
          [('tokens', I, 1, 'n'), ('word_div', I, 1, 'm'), ('word_dur', I, 1, 'm')],
          [('enc', F, 1, 'n'), ('mask', F, 1, 'n')],
          [node('Cast', ['tokens'], ['enc'], to=F), node('Identity', ['enc'], ['mask'])])
    graph(dur / 'dur.onnx',
          [('encoder_out', F, 1, 'n'), ('x_masks', F, 1, 'n'),
           ('ph_midi', I, 1, 'n'), ('spk_embed', F, 1, 'n', 4)],
          [('duration', F, 1, 'n')], [node('Add', ['encoder_out', 'x_masks'], ['duration'])])
    # Encoding the parameters in the peak makes stale audio detectable.
    graph(vb / 'acoustic.onnx',
          [('tokens', I, 1, 'n'), ('durations', I, 1, 'n'), ('f0', F, 1, 't'),
           ('depth', F, 1), ('steps', I, 1), ('spk_embed', F, 1, 't', 4)],
          [('mel', F, 1, 't', 4)],
          [node('Cast', ['steps'], ['nsteps'], to=F), node('Mul', ['nsteps', 'scale'], ['offset']),
           node('Mul', ['spk_embed', 'depth'], ['dep']), node('Add', ['dep', 'offset'], ['mel'])],
          scale=np.float32(.001))
    graph(voc / 'voice.onnx',
          [('mel', F, 1, 't', 4), ('f0', F, 1, 't')], [('wav', F, 1, 'samples')],
          [node('MatMul', ['mel', 'projection'], ['frame']), node('Reshape', ['frame', 'flat'], ['wav'])],
          projection=np.full((4, 512), .25, dtype=np.float32), flat=np.array([1, -1], dtype=np.int64))
    return vb, voc / 'voice.onnx'


NOTES = [dict(lyric='a', pitch=60, startBeat=1, durBeat=1),
         dict(lyric='i', pitch=62, startBeat=2, durBeat=1)]


@pytest.mark.parametrize('phrase_mode', [False, True])
def test_synthesis_controls_and_repeated_render(bank, tmp_path, monkeypatch, phrase_mode):
    vb, voc = map(str, bank)
    monkeypatch.setattr(VB, 'model_hash', lambda _: pytest.fail('tensor cache is disabled'))
    for voice, depth, steps, expected, cached in [
        ('one', .5, 20, .12, False), ('two', .5, 20, .32, False),
        ('two', .75, 20, .47, False), ('two', .75, 10, .46, False),
        ('two', .75, 10, .46, True),
    ]:
        config = dict(voicebank=vb, vocoder=voc, device='cpu', bpm=120,
                      speaker=voice, depth=depth, steps=steps)
        if phrase_mode:
            r = render_notes_sync(**config, notes=NOTES, cache_dir=str(tmp_path / 'waves'))
            assert r['ok'], r.get('error')
            assert r['cached'] == int(cached)
            info, samples = r['device_info'], r['samples']
        else:
            r = render_phrase(dict(**config, notes=json.dumps(NOTES)))
            info, samples = r['device'], r['wav']
            assert samples.dtype == np.float32
        assert info['provider'] == 'CPUExecutionProvider'
        assert info['fallbackReason'] is None
        stages = {'dsdur linguistic', 'dsdur dur'}
        if not (phrase_mode and cached):
            stages.update(('acoustic', 'vocoder'))
        assert set(info['stages']) == stages
        assert np.abs(samples).max() == pytest.approx(expected, abs=1e-4)


def test_switching_speakers_and_replacing_files_in_place(bank):
    vb, voc = bank
    original = VB.load_singer(str(vb), str(voc))
    first = VB.for_render(original, 'one')
    second = VB.for_render(original, 'two')
    assert np.allclose(frame_tensor_for(second, 4), .6)
    assert np.allclose(frame_tensor_for(first, 4), .2)
    assert not getattr(original.acoustic, 'speaker', None)
    assert not [c for c in check_diffsinger(str(vb), [], str(voc))[0] if c['level'] == 'error']
    emb = vb / 'two.emb'
    np.full(4, .3, dtype='<f4').tofile(emb)
    os.utime(emb, (1000000000, 1000000000))
    assert np.allclose(frame_tensor_for(second, 4), .3)
    changed = VB.load_singer(str(vb), str(voc))
    assert changed.cache_revision != original.cache_revision
    os.utime(voc, (1000000000, 1000000000))
    assert VB.load_singer(str(vb), str(voc)).cache_revision != changed.cache_revision
    emb.write_bytes(b'bad')
    checks = check_diffsinger(str(vb), [], str(voc))[0]
    assert any(c['id'] == 'speakers_size' and c['level'] == 'error' for c in checks)


def test_tensor_cache_key_includes_speaker(tmp_path, monkeypatch):
    calls = []

    def run(_, feeds):
        calls.append(1)
        return [feeds['spk_embed']]

    fake = SimpleNamespace(run=run, get_inputs=lambda: [SimpleNamespace(name='spk_embed')])
    monkeypatch.setattr(S, 'make_session', lambda *a: fake)
    for value in (1, 2, 1):
        speaker = np.full((1, 4, 2), value, dtype=np.float32)
        out = S.run_session('unused', {}, ['CPUExecutionProvider'], 'acoustic', 42,
                            str(tmp_path), spk_factory=lambda: speaker)
        assert np.array_equal(out[0], speaker)
    assert len(calls) == 2


CPU, CUDA, DML = 'CPUExecutionProvider', 'CUDAExecutionProvider', 'DmlExecutionProvider'


def test_auto_can_select_directml_and_report_unavailable_cuda(monkeypatch):
    import onnxruntime as ort
    monkeypatch.setattr(S, '_PROVIDERS', {})
    monkeypatch.setattr(ort, 'get_available_providers', lambda: [DML, CPU])
    assert S.RenderProviders('auto') == [DML, CPU]
    assert S.RenderProviders('cpu') == [CPU]
    assert S.RenderProviders('cuda').report()['fallbackReason'] == 'unavailable'


def test_silent_fallback_reports_session_not_preference(monkeypatch):
    monkeypatch.setattr(S, '_PROVIDERS', {'auto': [CUDA, CPU]})
    plan = S.RenderProviders('auto')
    plan.record('dur', SimpleNamespace(get_providers=lambda: [CUDA, CPU]))
    plan.record('acoustic', SimpleNamespace(get_providers=lambda: [CPU]))
    report = plan.report()
    assert report['provider'] is None
    assert report['providers'] == [CPU, CUDA]
    assert report['fallbackReason'] == 'initialization'


def test_gpu_retry_local_to_model_and_render(monkeypatch):
    monkeypatch.setattr(S, '_PROVIDERS', {'cuda': [CUDA, CPU]})
    calls = []

    def make(path, providers):
        def run(*_):
            calls.append((path, providers[0]))
            if path == 'bad':
                raise ValueError('invalid input dimensions')
            if providers[0] == CUDA and path == 'large':
                raise RuntimeError('CUDA out of memory')
            return [1]
        return SimpleNamespace(get_inputs=lambda: [], run=run, get_providers=lambda: providers)
    monkeypatch.setattr(S, 'make_session', make)
    plan = S.RenderProviders('cuda')
    for path in ('large', 'large', 'small'):
        assert S.run_session(path, {}, plan, path) == [1]
    assert plan.report()['fallbackReason'] == 'runtime'
    assert calls == [('large', CUDA), ('large', CPU), ('large', CPU), ('small', CUDA)]
    assert not S.RenderProviders('cuda').cpu_only
    with pytest.raises(RenderError, match='invalid input'):
        S.run_session('bad', {}, plan, 'bad')
    assert calls[-1] == ('bad', CUDA)
