"""Isolated DiffSinger resource probes. No real models or network needed."""
from pathlib import Path
import sys
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from engine_vbcheck import check_diffsinger
import engine_diffsinger as ds


def test_suggestions_require_only_duration_tokens(tmp_path, monkeypatch):
    dur = tmp_path / 'dsdur'
    dur.mkdir()
    (dur / 'dsconfig.yaml').write_text(
        'linguistic: linguistic.onnx\ndur: timing.onnx\nphonemes: songs.json\n', encoding='utf8')
    (dur / 'songs.json').write_text('{"zh/n": 1, "zh/i": 2}', encoding='utf8')
    results = []
    monkeypatch.setattr(ds, 'emit_result', results.append)
    ds.cmd_suggest(SimpleNamespace(voicebank=str(tmp_path), language='zh', text='ni', limit=8))
    assert results[0]['ok'], results
    assert any(i['text'] == 'ni' for i in results[0]['items'])


def test_probe_missing_empty_and_complete_vocoder(tmp_path):
    bank = tmp_path / 'bank'
    bank.mkdir()
    shared = tmp_path / 'external'
    shared.mkdir()
    (shared / 'vocoder.yaml').write_text('model: shared.onnx', encoding='utf8')
    weight = shared / 'shared.onnx'

    def probe():
        checks, _ = check_diffsinger(str(bank), [], str(weight))
        return next(item for item in checks if item['id'] == 'vocoder_model')

    assert probe()['level'] == 'error'
    weight.write_bytes(b'')
    assert probe()['level'] == 'error'
    weight.write_bytes(b'fixture')
    assert probe()['level'] == 'ok'
    onboard = bank / 'dsvocoder'
    onboard.mkdir()
    (onboard / 'vocoder.yaml').write_text('model: local.onnx', encoding='utf8')
    assert probe()['level'] == 'error' and 'local.onnx' in probe()['text']
