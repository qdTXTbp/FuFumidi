"""Input order, alignment and dropped phrases without real singers or a model."""
import sys
import wave
from pathlib import Path
from types import SimpleNamespace

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import engine_openutau as ou
from diffsinger.pipeline import _make_axis, _pad_leading_silence
from diffsinger.phonemizer import UPhoneme
from singing.phoneme_timing import phoneme_timing


def make_bank(root):
    (root / 'character.txt').write_text('name=TimingFixture\n', encoding='ascii')
    (root / 'oto.ini').write_text('a.wav=a,0,120,-550,60,20\n', encoding='ascii')
    with wave.open(str(root / 'a.wav'), 'wb') as f:
        f.setparams((1, 2, ou.SR, 0, 'NONE', ''))
        data = np.sin(2 * np.pi * 220 * np.arange(ou.SR) / ou.SR) * 9000
        f.writeframes(data.astype('<i2').tobytes())


def test_missing_middle_keeps_original_timeline(tmp_path, monkeypatch):
    from singing.openutau.classic import ClassicRenderer
    from singing.openutau.classic import resampler_item
    monkeypatch.setattr(resampler_item, 'host', type(resampler_item.host)())
    make_bank(tmp_path)
    calls = []

    async def render(self, phrase, progress, **kwargs):
        calls.append(phrase.position_ms)
        if len(calls) == 2:
            return None
        return SimpleNamespace(leading_ms=0, samples=[0.25] * 441)

    monkeypatch.setattr(ClassicRenderer, 'render', render)
    notes = [dict(startBeat=b, durBeat=1, lyric='a', pitch=60) for b in [0, 4, 8]]
    result = ou.render_track(str(tmp_path), notes, str(tmp_path / 'track.wav'), phonemizer='none')
    np.testing.assert_allclose(calls, [0, 2000, 4000], atol=1e-6, rtol=0)
    assert result['duration_ms'] == 4010
    assert result['phrase_count'] == 2
    assert result['phoneme_timing'] == [[0, 0, 'a', 0, 500], [2, 0, 'a', 4000, 4010]]


def test_negative_leading_is_trimmed_without_shifting_music():
    audio = [0.1] * 441 + [0.2, -0.2]
    res = SimpleNamespace(leading_ms=10, samples=audio)
    assert ou._assemble([res], [SimpleNamespace(position_ms=0)]) == audio[-2:]
    assert _pad_leading_silence(audio, ou.SR, -10) == audio[-2:]


def test_ds_sort_preserves_ordinal_and_filters_invalid_times():
    notes = [dict(startBeat=b, durBeat=1, lyric='a', pitch=60) for b in [4, 0]]
    _, project = _make_axis({'bpm': 120}, notes)
    assert [n._app_index for n in project.parts[0].notes] == [1, 0]
    phones = [UPhoneme(0, 's', position_ms=-20, end_ms=8, _app_index=1, index=3),
              UPhoneme(0, 'a', position_ms=float('nan'), end_ms=80, _app_index=1, index=4)]
    assert phoneme_timing(phones, 1000) == [[1, 3, 's', 0, 8]]


def test_ds_head_sp_placed_before_onset_with_gap_on_the_acoustic_frame_grid():
    from diffsinger.pipeline import _place_render
    from diffsinger.renderer import _acoustic_layout
    from diffsinger.utils import padded_phone_durations
    phones = [UPhoneme(0, 's', position_ms=100, end_ms=115, duration_ms=15, _app_index=0, index=0),
              UPhoneme(0, 'a', position_ms=170, end_ms=200, duration_ms=30, _app_index=1, index=0)]
    phrase = SimpleNamespace(phones=phones, position_ms=100)
    segments, durations = _acoustic_layout(phrase, 10)
    assert durations == padded_phone_durations(phones, 10)
    audio = np.concatenate([np.full(frames * 10, i+1) for (_, _, i), frames in zip(segments, durations)])
    samples, rows = _place_render(audio, 1000, phrase, [])
    assert rows[0][3] == 100
    for (i, _, _, start, end) in rows:
        frames = np.flatnonzero(samples == i + 1)
        assert (frames[0], frames[-1] + 1) == (start, end)
    phrase.position_ms = 0
    samples, rows = _place_render(audio, 1000, phrase, [])
    assert rows[0][3] == 0 and samples[0] == 1


def test_slur_uses_expression_owner():
    parent = SimpleNamespace(extends=SimpleNamespace(_app_index=0), _app_index=1)
    phone = SimpleNamespace(parent=parent, index=4, phoneme='a', phoneme_mapped='a_C4',
                            position_ms=30, end_ms=80)
    assert phoneme_timing([phone], 100) == [[0, 4, 'a_C4', 30, 80]]
