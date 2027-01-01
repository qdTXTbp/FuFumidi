"""Regression tests for the global tempo path, with synthetic impulses only."""
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import mido
import numpy as np
import soundfile as sf

import bpm_tempo
import engine
import preprocess


SR = 22050


def impulses():
    y = np.zeros(SR * 17, dtype=np.float32)
    y[2205::27562] = .7
    return y


class TestAutoTempo(unittest.TestCase):
    def test_grid_and_no_jit(self):
        # librosa beat_track's 54-hop bin at this rate is 47.8515625 BPM.
        with patch.dict(sys.modules, {"librosa": None, "numba": None}):
            y = impulses()
            self.assertEqual(bpm_tempo.estimate(y, SR), 47.8515625)
            self.assertEqual(preprocess.detect_bpm(y.astype(np.float64), float(SR)), 48)

    def test_late_peak_and_block_boundaries(self):
        y = impulses()
        y[:SR * 13] *= 1e-5
        y[512 * 512 - 5] = .4
        with patch.object(bpm_tempo, "_BATCH", 1024):
            expected = bpm_tempo._onsets(lambda a, b: y[a:b], len(y), SR)
        self.assertGreater(expected.max(), 0)
        self.assertFalse(expected[:400].any())
        reads = []

        def read(a, b):
            reads.append((a, b))
            return y[a:b]

        with patch.object(bpm_tempo, "_BATCH", 64):
            actual = bpm_tempo._onsets(read, len(y), SR)
        self.assertLessEqual(max(b - a for a, b in reads), 64 * 512 + 2048)
        np.testing.assert_allclose(actual, expected, atol=1e-4)

    def test_midi_timing_and_cleanup(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "pulses.wav"
            output = Path(directory) / "probe.mid"
            sf.write(source, impulses(), SR)
            mid = mido.MidiFile(ticks_per_beat=480)
            track = mid.add_track()
            track.append(mido.MetaMessage("set_tempo", tempo=500000, time=0))
            track.append(mido.Message("note_on", note=60, time=9600))
            track.append(mido.Message("note_off", note=60, time=480))
            mid.save(output)
            with patch.object(tempfile, "tempdir", directory), patch.object(
                sf, "read", side_effect=AssertionError("whole-file read")
            ):
                engine._apply_auto_bpm(output, source)
            measured = mido.MidiFile(output)
            self.assertEqual(measured.tracks[0][0].tempo, 1250000)
            self.assertEqual(measured.tracks[0][1].time, 3840)
            self.assertAlmostEqual(measured.length, 10.5)
            self.assertEqual(set(Path(directory).iterdir()), {source, output})

    def test_silence_and_invalid_input(self):
        for y in (np.zeros(SR), np.zeros(0), np.array([np.nan]), np.zeros((2, SR))):
            self.assertIsNone(preprocess.detect_bpm(y, SR))
