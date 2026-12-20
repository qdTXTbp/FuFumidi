"""Synthetic cover takes. Keep real segment caching, fades, mix and publication."""
import contextlib
import io
import json
from pathlib import Path
import sys

import numpy as np
import pytest
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import cover_segments
import engine_cover as cover


@pytest.mark.parametrize("fault", ["truncated", "tail", "nan"])
def test_duet_retry_only_recomputes_broken_voice(tmp_path, monkeypatch, fault):
    sr = 44100
    t = np.arange(sr * 2) / sr
    voice, backing = tmp_path / 'voice.wav', tmp_path / 'backing.wav'
    sf.write(voice, .15 * np.sin(t * 440 * np.pi), sr)
    sf.write(backing, np.column_stack([.04 * np.cos(t * 160 * np.pi), np.zeros_like(t)]), sr)
    originals = [p.read_bytes() for p in (voice, backing)]
    for model in ('left', 'right'):
        (tmp_path / model).mkdir()
    monkeypatch.setenv('FUFUMIDI_RVC_ASSETS', str(tmp_path / 'assets'))
    monkeypatch.setattr(cover, 'resolve_rvc_model', lambda m: (str(tmp_path / m), {}))
    monkeypatch.setattr(cover, '_cover_backend', lambda _: 'cpu')
    calls = []

    def render(src, model, dst, params, device, log, job, sig):
        name = Path(model).name
        calls.append(name)
        hz = 330 if name == 'left' else 440
        n = round(sf.info(src).duration * 32000)
        x = .12 * np.cos(np.arange(n) * 2 * np.pi * hz / 32000)
        if len(calls) == 2:
            if fault == 'nan':
                x[-1] = np.nan
            else:
                missing = 6400 if fault == 'truncated' else 1600
                x = x[:-missing]
        sf.write(dst, x, 32000, subtype='FLOAT')
        return {'device': 'cpu'}

    monkeypatch.setattr(cover, '_run_segment', render)
    plan = [dict(start=0, end=2, model='left', harmony='right', transpose=0)]
    monkeypatch.setattr(sys, 'argv', [
        'cover', 'all', str(voice), '--outdir', str(tmp_path), '--name', 'duet',
        '--vocals', str(voice), '--instrumental', str(backing), '--device', 'cpu',
        '--rvc-model', 'left', '--segments', json.dumps(plan)])
    previous = tmp_path / 'rvc' / 'segments.wav'
    previous.parent.mkdir()
    sf.write(previous, t * .01, sr)
    before = previous.read_bytes()
    with contextlib.redirect_stdout(io.StringIO()):
        assert cover.main() == 1
    assert previous.read_bytes() == before
    assert not (tmp_path / 'duet.wav').exists()
    with contextlib.redirect_stdout(io.StringIO()) as log:
        assert cover.main() == 0, log.getvalue()
    result = json.loads(log.getvalue().split('###RESULT ')[-1])
    assert result['info']['cached'] == 1
    assert calls == ['left', 'right', 'right']
    assert [p.read_bytes() for p in (voice, backing)] == originals
    master, rate = sf.read(result['out'])
    assert rate == sr and master.shape == (len(t), 2)
    assert np.isfinite(master).all() and not np.array_equal(master[:, 0], master[:, 1])
    dry, _ = sf.read(result['dry'])
    # Both singers must still be present in the last 50 ms.
    tail = dry[-2205:]
    for hz in (330, 440):
        assert abs(tail @ np.exp(-2j * np.pi * hz * t[:len(tail)])) > 45

    # Older metadata can legitimately match the checksum of a truncated WAV.
    if fault == 'tail':
        for meta in (tmp_path / 'rvc' / 'parts').glob('*/rvc/dry.meta.json'):
            record = json.loads(meta.read_text(encoding='utf-8'))
            if record['model'] == 'right':
                cached = meta.with_name('dry.wav')
                wave, rate = sf.read(cached)
                sf.write(cached, wave[:-1600], rate)
                record['wav'] = cover._file_sig(cached)
                meta.write_text(json.dumps(record), encoding='utf-8')
        with contextlib.redirect_stdout(io.StringIO()) as log:
            assert cover.main() == 0, log.getvalue()
        assert calls == ['left', 'right', 'right', 'right']
        restored = json.loads(log.getvalue().split('###RESULT ')[-1])
        np.testing.assert_array_equal(sf.read(restored['out'])[0], master)


def test_harmony_level_rejects_invalid_numbers():
    row = dict(start=0, end=1, model='left', harmony='right', transpose=0)
    for value in (None, False, True, '-6', -24.001, .01, np.nan, np.inf, -np.inf):
        with pytest.raises(ValueError, match='合唱电平'):
            cover_segments.parse_plan(json.dumps([dict(row, harmonyDb=value)]))
    for value in (-24, -6.75, 0):
        rows = cover_segments.parse_plan(json.dumps([dict(row, harmonyDb=value)]))
        assert rows[0]['harmonyDb'] == value


def test_nonfinite_unconverted_region_cannot_be_published(tmp_path):
    sr = 16000
    source = tmp_path / 'source.wav'
    samples = np.zeros((sr * 3, 2))
    samples[-1, 1] = np.nan
    sf.write(source, samples, sr, subtype='FLOAT')
    plan = [dict(start=0, end=1, model='left', transpose=0)]
    with pytest.raises(ValueError, match='采样'):
        cover_segments.render_segments(source, tmp_path, json.dumps(plan), None,
                                       lambda path, *_: (path, {}), lambda *_: None)
    assert not (tmp_path / 'rvc' / 'segments.wav').exists()


@pytest.mark.parametrize('sr', [44100, 48000])
def test_preview_preserves_clock_and_unselected_stereo(tmp_path, sr):
    import soxr
    source = tmp_path / 'preview.wav'
    x = np.zeros((sr * 4 + 7, 2), dtype='float32')
    x[:sr//2, 0] = .25
    x[3*sr:, 1] = -.125
    markers = [sr, 2 * sr + 5, 3 * sr - 2100]
    x[markers, :] = .7
    sf.write(source, x, sr, subtype='FLOAT')
    plan = [dict(start=10.5, end=13, model='a', harmony='b', transpose=0)]

    def render(ctx, model, shift, key):
        data, rate = sf.read(ctx, dtype='float32')
        out = tmp_path / (model + '.wav')
        model_rate = 32000 if model == 'a' else 40000
        sf.write(out, soxr.resample(data.mean(axis=1), rate, model_rate), model_rate)
        return out, {}

    path, _ = cover_segments.render_segments(source, tmp_path, json.dumps(plan), 10,
                                              render, lambda *_: None)
    actual, rate = sf.read(path)
    assert rate == sr and actual.shape == x.shape
    np.testing.assert_array_equal(actual[:sr//2], x[:sr//2])
    np.testing.assert_array_equal(actual[3*sr:], x[3*sr:])
    for i in markers:
        local = actual[i-20:i+21]
        assert np.min(local.max(axis=0)) > .35
        np.testing.assert_array_equal(np.argmax(local, axis=0), [20, 20])
