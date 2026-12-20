"""Application voicebank decoding and native synthesis without external voices."""
import json
from pathlib import Path
import sys

import numpy as np
import pytest
import soundfile as sf

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parent), str(HERE)]
from singing.openutau import native_lib, wave
from test_engine_openutau_cli import run


@pytest.mark.parametrize('kind', ['PCM_16', 'PCM_24', 'FLOAT'])
def test_singer_decodes_one_consistent_channel(tmp_path, kind):
    path = str(tmp_path / 'vowel.wav')
    t = np.arange(22050) / 44100
    tone = .32 * np.sin(2 * np.pi * 260 * t)
    sf.write(path, np.column_stack((tone, -tone)), 44100, subtype=kind)
    expected = sf.read(path)[0][:, 0]
    with wave.render_wave_host():
        np.testing.assert_array_equal(wave.Wave.get_samples(path), expected)
    sf.write(path, np.column_stack((tone * 0, tone)), 44100, subtype=kind)
    with wave.render_wave_host():
        np.testing.assert_array_equal(wave.Wave.get_samples(path), expected)


def test_bad_voice_sample_restores_original_decoder(tmp_path):
    path = str(tmp_path / 'invalid.wav')
    sf.write(path, [0., np.nan, 0.], 44100, subtype='FLOAT')
    original = wave.host
    with pytest.raises(ValueError, match='采样'), wave.render_wave_host():
        wave.Wave.get_samples(path)
    assert wave.host is original


@pytest.mark.parametrize('renderer', ['CLASSIC', 'WORLDLINE-R'])
def test_native_render_mixed_rates_and_silent_rest(tmp_path, monkeypatch, renderer):
    rid = native_lib.platform_rid()
    library = Path(native_lib.PKG_NATIVE_DIR) / (rid or '') / native_lib.library_name(rid)
    if not library.is_file():
        pytest.skip('No bundled Worldline for this platform')
    monkeypatch.setenv('FUFUMIDI_WORLDLINE', str(library))
    bank = tmp_path / 'bank'
    bank.mkdir()
    (bank / 'character.txt').write_text('name=SynthTest\nauthor=FuFumidi\n', encoding='utf8')
    (bank / 'oto.ini').write_text('[oto.ini]\na.wav=a,0,0,0,0,0\nb.wav=b,0,0,0,0,0\nc.wav=c,0,0,0,0,0\n', encoding='utf8')
    for key, rate, subtype in [('a', 48000, 'PCM_24'), ('b', 32000, 'FLOAT'), ('c', 44100, 'PCM_16')]:
        t = np.arange(rate * 3 // 4) / rate
        x = .36 * np.sin(2 * np.pi * 300 * t) + .1 * np.sin(2 * np.pi * 600 * t)
        signal = {'a': np.column_stack((x, -x)), 'b': np.column_stack((x * 0, x)), 'c': x * 0}
        sf.write(bank / (key + '.wav'), signal[key], rate, subtype=subtype)

    notes = [dict(startBeat=0, durBeat=4, pitch=69, lyric='a'),
             dict(startBeat=5, durBeat=2, pitch=60, lyric='b'),
             dict(startBeat=8, durBeat=1, pitch=69, lyric='c')]
    output = tmp_path / 'out.wav'
    args = ['render-track', '--voicebank', str(bank), '--renderer', renderer,
            '--notes', json.dumps(notes), '--out', str(output), '--bpm', '120']
    result, _, errors, code = run(args)
    assert code == 0 and result['ok'], (result, errors[-500:])
    audio, sr = sf.read(output)
    assert sr == 44100 and audio.ndim == 1 and np.isfinite(audio).all()
    for start, end, hz in [(.2, 1.8, 440), (2.7, 3.3, 261.626)]:
        section = audio[round(start * sr):round(end * sr)]
        spectrum = np.abs(np.fft.rfft(section * np.hanning(len(section))))
        assert abs(np.argmax(spectrum) * sr / len(section) - hz) < 2
    assert not audio[round(2.17 * sr):round(2.34 * sr)].any()
    assert len(audio) >= round(4.4 * sr)
    assert not audio[round(4.1 * sr):].any()
