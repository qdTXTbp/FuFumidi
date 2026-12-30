"""Installation contract of FuFumidi's current DiffSinger renderer.

Pure config checks. No third-party weights or recordings are loaded here.
"""
from dataclasses import replace

import numpy as np
import pytest

from diffsinger import RenderError
from diffsinger.config import DsAcousticConfig, DsVocoderConfig
from diffsinger.renderer import apply_mel_base
from diffsinger.voicebank import load_ds_dur, load_singer, verify_vocoder_matches


def acoustic(**changes):
    return DsAcousticConfig(root='.', acoustic='acoustic.onnx', vocoder='local',
                            phonemes='phones.json', **changes)


@pytest.mark.parametrize(('field', 'value'), [
    ('sample_rate', 48000), ('hop_size', 256), ('fft_size', 4096),
    ('win_size', 1024), ('num_mel_bins', 80), ('mel_fmin', 80.),
    ('mel_fmax', 20000.), ('mel_scale', 'htk'),
])
def test_voice_and_vocoder_must_agree(field, value):
    with pytest.raises(RenderError, match=field):
        verify_vocoder_matches(replace(DsVocoderConfig(root='.'), **{field:value}), acoustic())


def test_non_default_sample_rate_and_distinct_duration_clock(tmp_path):
    settings = dict(sample_rate=48000, hop_size=480)
    voc = DsVocoderConfig(root='.', **settings)
    verify_vocoder_matches(voc, acoustic(**settings))
    dur = tmp_path / 'dsdur'
    dur.mkdir()
    (dur / 'dsconfig.yaml').write_text(
        'linguistic: linguistic.onnx\ndur: dur.onnx\nphonemes: phones.json\n'
        'sample_rate: 32000\nhop_size: 256\n', encoding='utf-8')
    assert load_ds_dur(str(tmp_path)).frame_ms == pytest.approx(8.)
    assert voc.frame_ms == pytest.approx(10.)


def test_mel_tolerance_and_base_conversion():
    verify_vocoder_matches(DsVocoderConfig(root='.', mel_fmin=40.000005, mel_base='e'), acoustic())
    with pytest.raises(RenderError, match='mel_fmin'):
        verify_vocoder_matches(DsVocoderConfig(root='.', mel_fmin=40.00002), acoustic())
    samples = np.array([-4., -1., 0., .5], np.float32)
    natural = apply_mel_base(samples, 'e', '10')
    np.testing.assert_allclose(natural, samples*np.log(10), rtol=5e-6)
    np.testing.assert_allclose(apply_mel_base(natural, '10', 'e'), samples, rtol=5e-6)
    with pytest.raises(RenderError):
        apply_mel_base(samples, 'e', 'not-a-base')


@pytest.mark.parametrize('missing', ['package', 'linguistic', 'dur', 'phonemes'])
def test_missing_duration_dependency_does_not_register_a_singer(tmp_path, missing):
    if missing != 'package':
        root = tmp_path / 'dsdur'
        root.mkdir()
        (root / 'dsconfig.yaml').write_text(''.join(k+': x\n' for k in
            ('linguistic', 'dur', 'phonemes') if k != missing), encoding='utf-8')
    with pytest.raises(RenderError, match='dsdur' if missing == 'package' else missing):
        load_singer(str(tmp_path))
