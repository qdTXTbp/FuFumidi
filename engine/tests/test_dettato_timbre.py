"""Dettato per-song grouping, exercised without network access or model weights."""

from types import SimpleNamespace

import numpy as np
import pytest

import engine_dettato as det


_DEFAULTS = dict(min_notes=30, absorb_frac=.25, merge=True, alpha=.5, tau2=.4)


@pytest.mark.parametrize("value", ["official", "adaptive", "short"])
def test_part_strategy_reaches_cli_and_worker(value):
    import music2midi as cli

    args = cli.build_parser().parse_args(["convert", "test.wav", "--model", "dettato", "--dettato-parts", value])
    assert cli._resolve_params(args, "universal")[0]["dettato_parts"] == value


def _predictions(counts):
    # Score matrices only. The first timbre can be any instrument in the pack.
    return np.repeat(np.eye(len(counts)), counts, axis=0)


@pytest.mark.parametrize("p", [
    np.empty((0, 3)), np.empty((3, 0)), _predictions([45, 0]), _predictions([81, 1]),
    _predictions([900, 2]), np.tile([[.70, .30], [.29, .71]], (5, 1)),
    np.array([[.95, .05], [.90, .1], [.1, .9], [np.nan, 1.]]),
])
def test_solos_isolated_or_ambiguous_votes_keep_official_rules(p):
    assert det._adaptive_parts(p, _DEFAULTS) == {}


def test_minority_timbre_is_preserved_even_when_no_part_has_thirty_notes():
    probs = _predictions([12, 22, 24, 29])
    before = probs.copy()
    assert det._adaptive_parts(probs, _DEFAULTS) == {"min_notes": 6, "absorb_frac": 12 / 87}
    np.testing.assert_array_equal(probs, before)
    # No preference for any particular instrument or ordering.
    assert det._adaptive_parts(probs[::-1, ::-1], _DEFAULTS) == det._adaptive_parts(probs, _DEFAULTS)


def test_low_support_never_forces_one_note_tracks_or_raises_either_threshold():
    p = _predictions([6, 2, 2])
    assert det._adaptive_parts(p, _DEFAULTS) == {"min_notes": 2, "absorb_frac": .2}
    assert det._adaptive_parts(_predictions([120, 120]), _DEFAULTS) == {
        "min_notes": 30, "absorb_frac": .25}
    assert det._adaptive_parts(_predictions([88, 12]), {"min_notes": 5, "absorb_frac": .1}) == {
        "min_notes": 5, "absorb_frac": .1}


class _Detector:
    def __init__(self):
        self.calls = []
        self.grouper = SimpleNamespace(params=_DEFAULTS.copy(), predict=self.predict)

    def predict(self, song):
        self.calls.append(song)
        return {"probs": song}

    def transcribe(self, mono, rate):
        # The pinned Grouper decodes the prediction with **params, in this order.
        def decode(prediction, **kwargs):
            return prediction["probs"], kwargs, rate

        return decode(self.grouper.predict(mono), **self.grouper.params)


@pytest.mark.parametrize("mode,minimum,share", [
    ("official", 30, .25), ("adaptive", 6, 12 / 87), ("short", 2, 0.),
    ("unrecognised", 6, 12 / 87),
])
def test_one_pass_keeps_rate_and_original_model_unchanged(mode, minimum, share):
    detector = _Detector()
    original = detector.grouper
    song = _predictions([12, 22, 24, 29])
    result, options, rate = det._transcribe_parts(detector, song, 48000, mode)
    assert rate == 48000 and result is song
    assert detector.calls == [song]
    assert options == dict(_DEFAULTS, min_notes=minimum, absorb_frac=share)
    assert detector.grouper is original and original.params == _DEFAULTS
    _, restored, _ = det._transcribe_parts(detector, song, 48000, "official")
    assert restored == _DEFAULTS and len(detector.calls) == 2


def test_failure_does_not_leave_a_hook_or_rewrite_options():
    detector = _Detector()

    def fail(_):
        raise RuntimeError("capture failed")

    detector.grouper.predict = fail
    with pytest.raises(RuntimeError, match="capture failed"):
        det._transcribe_parts(detector, None, 32000, "adaptive")
    assert detector.grouper.predict is fail
    assert detector.grouper.params == _DEFAULTS
