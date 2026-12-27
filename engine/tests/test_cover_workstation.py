"""Synthetic input only. Exercise real preview decoding, blend and file delivery."""
import json
from pathlib import Path
import sys

import numpy as np
import pytest
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import cover_mix
import engine_cover as cover


def tones(path, hz=220, sr=44100):
    t = np.arange(sr * 2) / sr
    sf.write(path, .04 * np.sin(t * 2 * np.pi * hz), sr)
    return path


def test_stereo_blend_and_source_protection(tmp_path):
    original = tmp_path / 'original.wav'
    dry = tones(tmp_path / 'dry.wav', 300)
    mono = sf.read(dry)[0]
    stereo = np.column_stack([mono, -mono])
    sf.write(original, stereo, 44100)
    before = [f.read_bytes() for f in (original, dry)]
    target = tmp_path / 'blend.wav'
    for amount in [0, .25, 1]:
        cover_mix.blend_lead(original, dry, target, amount)
        actual, rate = sf.read(target)
        assert rate == 44100
        assert np.max(np.abs(actual - stereo * (1-amount) - mono[:, None] * amount)) < 1.e-6
        assert before == [f.read_bytes() for f in (original, dry)]
    for amount in [-.01, 1.01, np.nan]:
        with pytest.raises(ValueError):
            cover_mix.blend_lead(original, dry, target, amount)


def test_short_preview_blend_keeps_source_clock(tmp_path, monkeypatch, capsys):
    original = tones(tmp_path / 'lead.wav')
    output = tmp_path / 'out'
    monkeypatch.setattr(cover, 'resolve_rvc_model', lambda *_: ('test', {'name':'demo'}))

    def convert(source, folder, *args, **kwargs):
        audio, sr = sf.read(source)
        dry = Path(folder) / 'fake.wav'
        sf.write(dry, -audio, sr, subtype='PCM_24')
        return str(dry), {'device':'cpu'}

    monkeypatch.setattr(cover, 'do_rvc', convert)
    monkeypatch.setattr(sys, 'argv', ['cover','all',str(original),'--outdir',str(output),
                                     '--no-separate','--rvc-model','demo','--preview-start','1.1',
                                     '--preview-seconds','.55','--voice-mix','.25'])
    assert cover.main() == 0
    result = json.loads(capsys.readouterr().out.split('###RESULT ')[-1])
    actual, sr = sf.read(result['dry'])
    audio = sf.read(original)[0]
    assert sr == 44100 and len(actual) == round(.55 * sr)
    assert np.max(np.abs(actual - audio[round(1.1 * sr):round(1.65 * sr)] * .5)) < 1.e-6
    assert result['info']['preview_start'] == 1.1 and result['info']['voice_mix'] == .25
    assert not (output / 'state.json').exists()


def test_separate_once_then_reuse_or_pair_stems(tmp_path, monkeypatch, capsys):
    original = tones(tmp_path / 'source.wav')
    backing = tones(tmp_path / 'pair.flac', 260, 32000)
    previous = [p.read_bytes() for p in (original, backing)]
    output = tmp_path / 'exports'

    def separate(args, folder, vocal, inst, _log):
        Path(vocal).parent.mkdir(parents=True,exist_ok=True)
        tones(vocal)
        tones(inst, 260)
        return 'fixture','cpu'

    monkeypatch.setattr(cover, '_separate_cached', separate)
    monkeypatch.setattr(sys, 'argv', ['cover','analyze',str(original),'--outdir',str(output),'--save-stems'])
    assert cover.main() == 0
    pair = json.loads(capsys.readouterr().out.split('###RESULT ')[-1])
    assert pair['stage'] == 'analyze'
    assert all(Path(pair[key]).is_file() and 'sep' not in Path(pair[key]).parts for key in ('vocals','instrumental'))
    monkeypatch.setattr(cover, 'resolve_rvc_model', lambda *_: ('test', {'name':'demo'}))
    monkeypatch.setattr(cover, 'do_rvc', lambda src,*a,**k: (src, {'device':'cpu'}))
    monkeypatch.setattr(sys, 'argv', ['cover','all',str(original),'--outdir',str(output),
                                     '--rvc-model','demo','--instrumental',str(backing),'--vocals',pair['vocals']])
    renders = []
    for _ in range(2):
        assert cover.main() == 0
        result = json.loads(capsys.readouterr().out.split('###RESULT ')[-1])
        files = {Path(result[key]) for key in ('out','dry','vocals','instrumental')}
        assert len(files) == 4
        assert all(path.parent == output and sf.info(path).format in ('WAV', 'WAVEX') for path in files)
        renders.append(files)
    assert not renders[0].intersection(renders[1])
    assert previous == [p.read_bytes() for p in (original, backing)]
