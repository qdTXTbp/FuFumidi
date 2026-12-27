"""Instrument masks must never hide known solos or preclude automatic drum review."""
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
import soundfile as sf

import audio_fidelity
import engine_muscriptor as ms
import instrument_probe


class Model:
    def __init__(self, outro="acoustic_piano"):
        self.outro = outro
        self.calls = []

    def transcribe(self, path, instruments=None, prelude_forcing=True):
        self.calls.append((Path(path).name, sf.info(path).duration, instruments))
        if instruments == ["drums"]:
            yield SimpleNamespace(instrument="drums", start_time=.3, pitch=36)
            return
        part = self.outro if Path(path).name == "outro.wav" else "acoustic_piano"
        for i in range(4):
            yield SimpleNamespace(instrument=part, index=i, start_time=i)


@pytest.fixture
def source(tmp_path, monkeypatch):
    # Flat blocks for probing window coverage, with a quieter ending and trailing silence.
    monkeypatch.setattr(ms, "_valid_instruments", lambda groups: list(groups))
    path = tmp_path / "source.wav"
    data = np.ones(28000, dtype="float32") * .2
    data[21500:] = .01
    data[24500:] = 0
    sf.write(path, data, 1000)
    return str(path)


@pytest.mark.parametrize("part", ["solo", "winds", "voice", "drums"])
def test_late_player_outside_loud_windows_disables_mask(source, part):
    model = Model(outro=part)
    kw = ms._transcribe_kwargs(model, source, {"muscriptor_instruments": "adaptive"}, None)
    assert kw == {"prelude_forcing": True}
    assert model.calls[-1] == ("outro.wav", 5, None)
    assert sum(call[1] for call in model.calls) < sf.info(source).duration


def test_consistent_short_sample_can_lock_but_tiny_sample_skips_probe(source, monkeypatch):
    model = Model()
    params = {"muscriptor_instruments": "adaptive"}
    kw = ms._transcribe_kwargs(model, source, params, None)
    assert kw["instruments"] == ["acoustic_piano"]
    assert len(model.calls) == 3
    model.calls.clear()
    monkeypatch.setattr(sf, "info", lambda path: SimpleNamespace(duration=9.2))
    assert "instruments" not in ms._transcribe_kwargs(model, source, params, None)
    assert not model.calls


def test_rare_part_dropped_by_global_counts_cannot_be_masked(source, monkeypatch):
    windows = [{"keys": 70}, {"keys": 70}, {"keys": 60, "solo": 1}]
    kept, total = instrument_probe.select_groups(windows)
    assert kept == ["keys"]
    report = {"groups": kept, "notes": total, "per_window": windows, "windows": [[0, 28]]}
    monkeypatch.setattr(instrument_probe, "probe", lambda *a, **k: report)
    kw = ms._transcribe_kwargs(Model(), source, {"muscriptor_instruments": "adaptive"}, None)
    assert "instruments" not in kw
    # The user's explicit whole-song mask is independent of adaptive heuristics.
    kw = ms._transcribe_kwargs(Model(), source, {"muscriptor_instruments": "probe"}, None)
    assert kw["instruments"] == ["keys"]


@pytest.mark.parametrize("choice", ["adaptive", "probe"])
@pytest.mark.parametrize("review", ["gaps", "full"])
def test_missing_automatic_drums_allow_real_candidates_only(source, choice, review):
    model = Model()
    params = {"muscriptor_instruments": choice, "drum_review": review}
    kw = ms._transcribe_kwargs(model, source, params, None)
    assert "instruments" not in kw
    infer = ms._drum_review(model, source, kw, None, params)
    assert list(infer(0., 1.)) == [(.3, 36)]
    # Neither a detected gap nor a second-pass prediction alone can create a hit.
    evidence = audio_fidelity.Evidence(source)
    assert audio_fidelity.review_drums([], evidence, infer, review) == []


@pytest.mark.parametrize("choice", ["acoustic_piano", ["voice", "strings"], "drums"])
def test_manual_exclusion_or_drums_only_never_adds_drums(source, choice):
    model = Model()
    params = {"muscriptor_instruments": choice, "drum_review": "full"}
    kw = ms._transcribe_kwargs(model, source, params, None)
    assert kw["instruments"] == ([choice] if isinstance(choice, str) else choice)
    assert ms._drum_review(model, source, kw, None, params) is None
    assert not model.calls


def test_manual_mix_can_request_drum_review(source):
    model = Model()
    params = {"muscriptor_instruments": "acoustic_piano,drums", "drum_review": "gaps"}
    kw = ms._transcribe_kwargs(model, source, params, None)
    assert list(ms._drum_review(model, source, kw, None, params)(0., 1.)) == [(.3, 36)]
