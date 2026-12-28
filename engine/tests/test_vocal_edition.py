"""DiffSinger multi-embedding regression tests."""
from types import SimpleNamespace

import numpy as np

from diffsinger import session, variance, utils


def test_variance_uses_singer_embeddings_and_only_declared_channels(monkeypatch, tmp_path):
    cfg = variance.DsVarianceConfig(str(tmp_path), 'ling.onnx', 'variance.onnx', '',
                                    predict_voicing=False)
    singer = object()
    observed = {}
    def session_run(model, feeds, providers, kind, **kw):
        if kind == 'dsvariance':
            observed.update(feeds)
            observed['spk_embed'] = kw['spk_factory']()
        return [np.zeros((1, 10), dtype=np.float32)]
    monkeypatch.setattr(session, 'run_session', session_run)
    monkeypatch.setattr(variance, '_output_names',
                        lambda *a: ['encoder_out'] if a[0].endswith('ling.onnx') else ['breathiness_pred'])
    monkeypatch.setattr(variance, 'frame_tensor_for', lambda actor, frames, *, stage: (actor, frames, stage))
    monkeypatch.setattr(utils, 'sample_curve', lambda *a: [0.] * 10)
    variance.predict(singer, cfg, SimpleNamespace(pitches=[], tone_shift=[]),
                     [], [10], [1], None, [], 10, 1)
    assert observed['spk_embed'] == (singer, 10, cfg)
    assert 'voicing' not in observed and 'energy' not in observed
    assert observed['retake'].shape == (1, 10, 2)
    assert observed['tension'].shape == observed['breathiness'].shape == (1, 10)
