"""Lock the window clock, tail, option and onset behavior of the ONNX path."""
import sys
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import basic_stream as stream

cfg = SimpleNamespace(AUDIO_N_SAMPLES=43844, FFT_HOP=256, ANNOT_N_FRAMES=172,
                      N_FREQ_BINS_NOTES=88, N_FREQ_BINS_CONTOURS=264,
                      AUDIO_SAMPLE_RATE=22050)
stride = 36164


class Windows:
    def __init__(self, src):
        self.padded = np.pad(src, (3840, cfg.AUDIO_N_SAMPLES))
        self.count = 0

    def predict(self, x):
        first = self.count * stride
        assert x.shape == (1, 43844, 1)
        np.testing.assert_array_equal(x[0, :, 0], self.padded[first:first+43844])
        self.count += 1
        y = np.zeros((1, 172, 88), np.float32)
        y[0, 15:-15, 0] = np.arange(142) + (self.count - 1) * 142
        return dict(note=y, onset=y, contour=np.zeros((1, 172, 264), np.float32))


@pytest.mark.parametrize("size", [1, stride - 1, stride, stride + 1, 3 * stride + 3200, 185 * 22050])
def test_window_context_no_gaps_and_last_frame(tmp_path, monkeypatch, size):
    source = np.random.default_rng(7).uniform(-1, 1, size).astype(np.float32)
    path = tmp_path / "test.wav"
    sf.write(path, source, 22050, subtype="FLOAT")
    model = Windows(source)
    checks = []
    monkeypatch.setattr(stream.pause_gate, "wait", lambda: checks.append(1))
    data, seconds = stream._activations(path, model, cfg)
    assert model.count == len(checks) == (size + stride - 1) // stride
    expected = [i + j * 256 for i in range(0, size, stride) for j in range(142) if i + j * 256 < size]
    assert [round(seconds(i) * 22050) for i in range(len(expected)+1)] == expected + [size]
    np.testing.assert_array_equal(data["note"][:-1, 0], np.arange(len(expected)))
    for a in data.values():
        assert a.dtype == np.float32 and not a[-1].any()


def test_silent_and_dense_onset_estimates():
    frames = np.zeros((110, 88), dtype=np.float32)
    with np.errstate(all="raise"):
        assert not stream._onsets(frames, frames).any()
    rng = np.random.default_rng(32)
    frames = rng.random(frames.shape, dtype=np.float32)
    raw = rng.random(frames.shape, dtype=np.float32)
    from basic_pitch.note_creation import get_infered_onsets
    np.testing.assert_allclose(stream._onsets(frames, raw), get_infered_onsets(raw, frames), atol=1e-6)


def test_upper_octaves_keep_independent_attacks_and_strong_unisons():
    root = (24, 60, 48, .90)
    weak = (22, 61, 60, .48)
    others = [(24, 60, 60, .81), (30, 60, 60, .45), (23, 78, 60, .51), (23, 59, 55, .24)]
    raw = np.zeros((90, 88), np.float32)
    assert stream._filter_octaves([weak, *others, root], raw, 21) == [*others, root]


@pytest.mark.parametrize('start,delta,level,keep', [
    (0, 0, .81, True), (5, -3, .8, True), (9, 3, .8, True),
    (5, 4, .96, False), (9, -4, .99, False), (11, 0, .79, False),
])
def test_weak_upper_octave_keeps_its_own_model_attack(start, delta, level, keep):
    raw = np.zeros((60, 88), np.float32)
    raw[start, 48 - 21] = .99
    raw[start + delta, 60 - 21] = level
    raw[-1, 60 - 21] = 1
    root = (start, 50, 48, .92)
    upper = (start, 47, 60, .41)
    assert stream._filter_octaves([root, upper], raw, 21) == ([root, upper] if keep else [root])


def test_recover_tail_with_frequency_limits_and_bends(tmp_path):
    import pretty_midi as pm
    src = tmp_path / "long.wav"
    target = tmp_path / "out.mid"
    # 110 full windows. With an integer 86 fps crop the final 105 frames vanish.
    length = stride * 110
    sf.write(src, np.zeros(length, np.float32), 22050)

    class Model:
        i = 0

        def predict(self, _):
            self.i += 1
            y = np.zeros((1, 172, 88), np.float32)
            z = np.zeros((1, 172, 264), np.float32)
            if self.i == 110:
                y[0, 89:157, [0, 48, 60]] = .9
                z[0, 89:157, 145] = .9
            onset = np.zeros_like(y)
            onset[:, 89] = y[:, 89]
            return dict(note=y, onset=onset, contour=z)

    _, midi, timed = stream.decode(src, Model(), onset_threshold=.5, frame_threshold=.3,
                                  minimum_note_length=100, minimum_frequency=20, maximum_frequency=440,
                                  melodia_trick=True, multiple_pitch_bends=True, midi_tempo=97)
    assert sorted(ev[2] for ev in timed) == [21, 69]
    assert all(note._basic_attack for tr in midi.instruments for note in tr.notes)
    assert all(e[1] == length / 22050 for e in timed)
    midi.write(str(target))
    got = pm.PrettyMIDI(str(target))
    assert len(got.instruments) == 2
    assert any(p.pitch > 0 for tr in got.instruments for p in tr.pitch_bends)
    assert got.get_tempo_changes()[1][0] == pytest.approx(97, abs=.001)
    assert all(abs(tr.notes[0].end - length/22050) < .002 for tr in got.instruments)


def test_octave_filter_cli_defaults_and_opt_in():
    import music2midi as cli
    for flags in ([], ["--suppress-octaves"]):
        args = cli.build_parser().parse_args(["convert", "test.wav", *flags])
        assert bool(cli._resolve_params(args, "universal")[0].get("suppress_octaves")) is bool(flags)


@pytest.mark.parametrize("size,threshold", [(35, .31), (340, .45), (628, .25)])
def test_ranked_residuals_match_reference_with_ties_and_boundaries(size, threshold):
    from basic_pitch import note_creation as notes
    rng = np.random.default_rng(size)
    frames = rng.integers(0, 10, size=(size, 88)).astype("float32") / 10
    frames[:, 3:-3] = 0
    raw = rng.random(frames.shape, dtype=np.float32)
    raw[frames == 0] = 0
    args = dict(onset_thresh=.98, frame_thresh=threshold, min_note_len=4,
                min_freq=None, max_freq=None, infer_onsets=False)
    expected = notes.output_to_notes_polyphonic(frames, raw, melodia_trick=True, **args)
    events = notes.output_to_notes_polyphonic(frames, raw, melodia_trick=False, **args)
    stream._residual_notes(frames, events, threshold, 4, notes.MIDI_OFFSET)
    assert events == expected
