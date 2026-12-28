"""Synthetic speaker tables exercise stage-specific paths without loading any voice or ONNX."""
from types import SimpleNamespace

import numpy as np
import pytest

from diffsinger import pitch_edit, session
from diffsinger.config import DsAcousticConfig, DsDurConfig
from diffsinger.speaker_embed import SpeakerEmbedError, frame_tensor_for, phone_tensor_for
from diffsinger.variance import DsVarianceConfig
from diffsinger.voicebank import for_render


def embeddings(folder, width, offset):
    names = ['embeds/regular', 'embeds/soft']
    (folder / 'embeds').mkdir(parents=True, exist_ok=True)
    for i, name in enumerate(names):
        np.full(width, offset + i, dtype='<f4').tofile(folder / (name + '.emb'))
    return names


@pytest.fixture
def singer(tmp_path):
    root = DsAcousticConfig(str(tmp_path), '', '', '', hidden_size=256,
                            speakers=embeddings(tmp_path, 256, 10))
    dur = DsDurConfig(str(tmp_path / 'dsdur'), '', '', '', hidden_size=384,
                      speakers=embeddings(tmp_path / 'dsdur', 384, 20))
    return SimpleNamespace(dir=str(tmp_path), acoustic=root, dur=dur)


def test_duration_uses_own_384_values_while_acoustic_keeps_256(singer):
    selected = for_render(singer, 'soft')
    duration = phone_tensor_for(selected, ['', 'regular', 'embeds/soft'])
    assert duration.shape == (1, 3, 384)
    assert np.all(duration[0, 0] == 21)
    assert np.all(duration[0, 1] == 20)
    assert np.all(duration[0, 2] == 21)
    acoustic = frame_tensor_for(selected, 4)
    assert acoustic.shape == (1, 4, 256)
    assert np.all(acoustic == 11)
    assert np.all(phone_tensor_for(singer, ['']) == 20)


def test_optional_predictor_can_have_speakers_without_acoustic_table(tmp_path, singer):
    singer.acoustic.speakers = None
    cfg = DsVarianceConfig(str(tmp_path / 'dsvariance'), '', '', '', raw={
        'speakers': embeddings(tmp_path / 'dsvariance', 384, 30), 'hiddenSize': 384,
    })
    selected = for_render(singer, 'soft')
    assert frame_tensor_for(selected, 2) is None
    vector = frame_tensor_for(selected, 2, stage=cfg)
    assert vector.shape == (1, 2, 384)
    assert np.all(vector == 31)


def test_shared_embeddings_use_legacy_fallback_only_when_not_declared(singer):
    singer.dur.speakers = None
    assert np.all(phone_tensor_for(singer, ['soft']) == 11)
    singer.dur.speakers = ['../embeds/regular', '../embeds/soft']
    singer.dur.hidden_size = 256
    assert np.all(phone_tensor_for(singer, ['soft']) == 11)
    singer.dur.speakers = ['missing']
    with pytest.raises(SpeakerEmbedError, match='missing'):
        phone_tensor_for(singer, [''])
    singer.dur.speakers = ['../../outside']
    with pytest.raises(SpeakerEmbedError, match='声库目录'):
        phone_tensor_for(singer, [''])


def test_legacy_shared_list_does_not_mask_partial_or_incompatible_stage_tables(tmp_path, singer):
    singer.dur.root = str(tmp_path / 'legacy')
    with pytest.raises(SpeakerEmbedError):
        phone_tensor_for(singer, [''])
    singer.dur.hidden_size = 256
    assert np.all(phone_tensor_for(singer, ['soft']) == 11)
    root = tmp_path / 'legacy' / 'embeds'
    root.mkdir(parents=True)
    np.full(256, 1, dtype='<f4').tofile(root / 'regular.emb')
    with pytest.raises(SpeakerEmbedError, match='soft'):
        phone_tensor_for(singer, [''])


def test_pitch_routes_speaker_vectors_to_the_predictor_only(monkeypatch, tmp_path, singer):
    folder = tmp_path / 'dspitch'
    cfg = pitch_edit.DsPitchConfig(str(folder), 'ling.onnx', 'pitch.onnx', '', raw={
        'speakers': embeddings(folder, 384, 40), 'hidden_size': 384,
    })

    def fake_session(model, providers):
        name = 'encoder_out' if model.endswith('ling.onnx') else 'pitch_pred'
        return SimpleNamespace(get_outputs=lambda: [SimpleNamespace(name=name)])

    def fake_run(model, feeds, providers, label, **kwargs):
        if label == 'dspitch linguistic':
            assert 'spk_factory' not in kwargs
            return [np.zeros((1, 3, 384), dtype=np.float32)]
        vector = kwargs['spk_factory']()
        assert vector.shape == (*feeds['pitch'].shape, 384)
        assert np.all(vector == 41)
        return [feeds['pitch']]

    monkeypatch.setattr(session, 'make_session', fake_session)
    monkeypatch.setattr(session, 'run_session', fake_run)
    phone = SimpleNamespace(phoneme='a', position_ms=0, end_ms=100, duration_ms=100)
    note = SimpleNamespace(tone=60, position_ms=0, duration_ms=100, end_ms=100, lyric='a')
    g2p = SimpleNamespace(is_valid_symbol=lambda s: True, is_vowel=lambda s: True)
    result = pitch_edit.load_rendered_pitch(for_render(singer, 'soft'), cfg,
        SimpleNamespace(phones=[phone]), [note], {'SP': 0, 'a': 1}, g2p, [])
    assert result.tones and all(tone == 60 for tone in result.tones)
