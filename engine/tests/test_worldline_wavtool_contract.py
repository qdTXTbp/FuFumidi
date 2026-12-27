"""Regression checks for the OpenUtau 4ef547c6 cache paths and direct-sample contract."""
from pathlib import Path
from types import SimpleNamespace
import os
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from singing.openutau import Wave, hnsep, worldline
from singing.openutau.classic import exe_wavtool, resampler_item, SharpWavtool
from singing.openutau.classic.worldline_renderer import WorldlineRenderer


def test_v11_missing_dependency_reports_the_local_host_api(monkeypatch):
    monkeypatch.setattr(worldline, '_default_hnsep', lambda: None)
    monkeypatch.setattr(hnsep, 'autoload', lambda: None)
    monkeypatch.setattr(hnsep, 'autoload_error', lambda: 'test-local-diagnostic')
    with pytest.raises(RuntimeError) as exc:
        WorldlineRenderer(11)._make_phrase_synth()
    message = str(exc.value)
    assert 'hnsep_240512' in message and 'worldline.set_hnsep()' in message
    assert 'test-local-diagnostic' in message and '资源中心' not in message


@pytest.mark.parametrize('offset, cutoff, start, stop', [
    (1.0, -2.0, 44, 132),    # negative cutoff is a duration, not an endpoint
    (1.0, 1.0, 44, 156),
    (8.0, 0.0, 200, 200),
    (-1.0, -1.0, 0, 44),     # .NET Skip(-44) does not count backwards
])
def test_direct_uses_effective_item_offsets(tmp_path, offset, cutoff, start, stop):
    source = str(tmp_path / 'sample.wav')
    Wave.write_mono16_wav(source, [i / 256 for i in range(200)])
    samples = Wave.get_samples(source)
    # Preutter may pull the offset earlier (OpenUtau b30d3347). Reading the
    # unmodified oto would return an entirely different region.
    phone = SimpleNamespace(direct=True, position_ms=0., leading_ms=0.,
                            oto=SimpleNamespace(offset=9., cutoff=0.))
    item = SimpleNamespace(phrase=phone, phone=phone, input_file=source,
                           skip_over=0., offset=offset, cutoff=cutoff,
                           envelope_ms_to_samples=lambda: [], apply_envelope=lambda _: None)
    assert SharpWavtool(False).concatenate([item], str(tmp_path)) == samples[start:stop]


@pytest.mark.parametrize('relative', [False, True])
def test_batch_uses_the_cache_as_its_working_directory(tmp_path, monkeypatch, relative):
    monkeypatch.chdir(tmp_path)
    cache = Path('cache path') if relative else tmp_path / 'cache path'
    cache.mkdir()
    monkeypatch.setattr(resampler_item, 'host', SimpleNamespace(cache_path=str(cache)))
    monkeypatch.setattr(exe_wavtool.Preferences, 'wine_path', '')
    tool = exe_wavtool.ExeWavtool(str(tmp_path / 'tool.exe'), str(tmp_path))
    # All input/output files are joined with the same cache directory by the
    # production host. The batch file must reference them exactly once.
    phone = SimpleNamespace(direct=True, duration=480, adjusted_tempo=120,
                            duration_ms=500., envelope=[SimpleNamespace(x=0, y=0)] * 5)
    item = SimpleNamespace(resampler=SimpleNamespace(file_path='r.exe'), phone=phone,
                           input_temp=str(cache / 'voice in.wav'), output_file=str(cache / 'res.wav'),
                           volume=100, velocity=100, modulation=0, pitches=[0], overlap=0,
                           skip_over=0, offset=0, tempo=120, tone=60, dur_correction=0,
                           get_flags_string=lambda: '')
    captured = []

    def record(file, args, logger, work_dir, timeout_ms):
        assert work_dir == os.path.abspath(cache)
        captured.append(Path(file).read_text(encoding=tool._encoding))

    monkeypatch.setattr(exe_wavtool, 'run_process', record)
    tool.concatenate([item], str(cache / 'final.wav'))
    script, = captured
    root = tool.convert_if_needed(str(cache.resolve()))
    assert '@set cachedir=' + root + '\n' in script
    assert '@set oto=' + root + '\n' in script
    assert '@set output=final.wav\n' in script
    assert r'@set temp="%cachedir%\res.wav"' in script
    assert r'@"%tool%" "%output%" "%oto%\voice in.wav" 0 500.0 %env%' in script
