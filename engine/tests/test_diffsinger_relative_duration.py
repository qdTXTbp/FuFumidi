"""Exercise both duration signatures without a bundled voicebank."""
from pathlib import Path
import sys
from types import SimpleNamespace

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from diffsinger import g2p, pipeline, session
from diffsinger.config import DsAcousticConfig
from singing.openutau.diffsinger import session as phrases


@pytest.mark.parametrize("relative", [False, True])
@pytest.mark.parametrize("preview", [False, True])
def test_duration_receives_only_declared_timing_inputs(monkeypatch, tmp_path, relative, preview):
    symbols = ("SP", "AP", "zh/a")
    builder = g2p.G2pDictionary.new_builder()
    for token in symbols:
        builder.add_symbol(token, True)
    builder.add_entry("a", ["zh/a"])
    dictionary = builder.build()
    singer = SimpleNamespace(
        acoustic=DsAcousticConfig("", "", "", ""),
        dur=SimpleNamespace(frame_ms=10, root=str(tmp_path), use_lang_id=True),
        language_ids={"zh": 1}, phoneme_tokens=dict(zip(symbols, range(len(symbols)))),
        model=lambda name: name,
    )
    calls = {}

    def model(name, providers):
        assert name in ("linguistic", "dur")
        expected = {"tokens", "languages", "word_div", "word_dur"}
        if name == "dur":
            expected = {"encoder_out", "x_masks", "ph_midi"}
            if relative:
                expected.update(("word_div", "word_dur"))

        def run(_, feeds):
            assert set(feeds) == expected
            calls[name] = feeds
            if name == "linguistic":
                return feeds["tokens"], feeds["languages"]
            return [np.ones_like(feeds["ph_midi"])]

        return SimpleNamespace(get_inputs=lambda: [SimpleNamespace(name=k) for k in expected],
                               get_providers=lambda: ["CPUExecutionProvider"], run=run)

    monkeypatch.setattr(session, "make_session", model)
    monkeypatch.setattr(session, "resolve_providers", lambda _: ["CPUExecutionProvider"])
    monkeypatch.setattr(pipeline, "load_singer", lambda *args: singer)
    monkeypatch.setattr(pipeline, "load_variance", lambda _: None)
    monkeypatch.setattr(pipeline, "_render", lambda *a, **kw: (np.zeros(88200), 44100))
    monkeypatch.setattr(g2p, "load_ds_g2p", lambda *args: (dictionary, "zh"))
    monkeypatch.setattr(pipeline, "load_ds_g2p", g2p.load_ds_g2p)
    notes = [dict(startBeat=i, durBeat=1, pitch=60, lyric=t)
             for i, t in enumerate(("a", "+", "AP"))]
    if preview:
        result = pipeline.render_phrase(dict(
            voicebank=str(tmp_path), bpm=120, device="cpu", notes=notes))
        assert not result["warnings"]
    else:
        project, track, part = phrases.build_project(notes, 120)
        assert phrases.phonemize(part, singer, project, track) == 2
    assert set(calls) == {"linguistic", "dur"}
    if relative:
        for key in ("word_div", "word_dur"):
            assert calls["dur"][key] is calls["linguistic"][key]
            assert calls["dur"][key].dtype == np.int64
        assert calls["dur"]["word_dur"][0, -2:].tolist() == [100, 50]


def test_duration_keeps_speaker_and_rejects_unknown_inputs(monkeypatch):
    timing = {"word_div": np.array([[1]]), "word_dur": np.array([[17]]),
              "languages": np.array([[2]])}
    speaker = np.zeros((1, 1, 4), dtype=np.float32)
    names = ["word_div", "word_dur", "spk_embed"]
    model = SimpleNamespace(get_inputs=lambda: [SimpleNamespace(name=k) for k in names],
                            run=lambda _, feeds: [feeds])
    monkeypatch.setattr(session, "make_session", lambda *a: model)

    def run():
        return session.run_session("dur", {}, ["CPUExecutionProvider"], "dsdur dur",
                                   word_timing=timing, spk_factory=lambda: speaker)

    assert run()[0]["spk_embed"] is speaker
    names.append("unsupported")
    with pytest.raises(session.RenderError, match="unsupported"):
        run()
