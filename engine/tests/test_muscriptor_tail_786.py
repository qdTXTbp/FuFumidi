from dataclasses import dataclass
from pathlib import Path
import sys

import numpy as np
import pytest
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from muscriptor_tail import guarded_tail


@dataclass
class On:
    index: int = 0
    start_time: float = 1.
    pitch: int = 60
    instrument: str = "piano"


@dataclass
class Off:
    start_event: On
    end_time: float = 2.


def recording(tmp_path, kind="attack", sr=44100):
    name = tmp_path / "尾音.wav"
    arr = np.zeros((6*sr, 2), dtype="float32")
    if kind != "silence":
        start = 0 if kind == "ongoing" else round(4.8*sr)
        arr[start:, 1] = .1
    sf.write(name, arr, sr)
    return str(name)


@pytest.mark.parametrize("rate", [16000, 44100, 48000])
def test_empty_final_block_requires_two_independent_signals(tmp_path, rate):
    wav = recording(tmp_path, sr=rate)
    primary, hit, late = On(35), On(), On(1, 1.5)
    source = [primary, Off(primary)]
    paths = []

    def infer(file):
        paths.append(file)
        assert sf.info(file).samplerate == rate
        return [hit, Off(hit, 3.), Off(hit), late, Off(late)]

    events = list(guarded_tail(iter(source), wav, .2, infer))
    assert events[:2] == source and len(events) == 4
    assert events[2].index == 36 and events[2].start_time == pytest.approx(4.8)
    assert events[3].end_time == 6 and events[3].start_event is events[2]
    assert hit.index == 0 and not Path(paths[0]).exists()


@pytest.mark.parametrize("kind,end", [("silence", 2), ("ongoing", 2), ("attack", 5.4)])
def test_no_inference_on_silence_sustain_or_recognized_ending(tmp_path, kind, end):
    wav = recording(tmp_path, kind)
    on = On()
    source = [on, Off(on, end)]
    assert list(guarded_tail(iter(source), wav, .2, lambda _: pytest.fail("unexpected probe"))) == source


def test_bad_probe_does_not_change_primary_or_swallow_cancel(tmp_path):
    wav = recording(tmp_path)
    on = On()
    source = [on, Off(on)]
    def broken(_):
        yield Off(on)
        raise RuntimeError("optional inference failed")
    assert list(guarded_tail(iter(source), wav, .2, broken)) == source

    def cancel(_):
        raise InterruptedError()
    with pytest.raises(InterruptedError):
        list(guarded_tail(iter(source), wav, .2, cancel))
