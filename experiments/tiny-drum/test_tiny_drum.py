"""Independent tests using generated arrays and temporary files only."""
import hashlib
import json
from pathlib import Path
import tempfile
import unittest

from tiny_drum import (SR, GM, HOP, ROOT, WEIGHTS, features, forward, load_model,
                       predict, detect, read_audio, export_midi)
from drums import example
from train import TRAIN, NEGATIVE, DEV, tally
from evaluate import SYNTH_TEST, BANK_TEST, controls
import numpy as np
import mido
import soundfile as sf


class DrumTests(unittest.TestCase):
    def test_splits_and_paired_timbres(self):
        seeds = [*TRAIN, *NEGATIVE, *DEV, *SYNTH_TEST, *BANK_TEST, *range(60000, 60064), 50000]
        self.assertEqual(len(seeds), len(set(seeds)))
        x, events = example(30001)
        altered, same_events = example(30001, held_tone=True)
        self.assertEqual(events, same_events)
        self.assertFalse(np.array_equal(x, altered))
        self.assertNotEqual(events, example(30001, held_rhythm=True)[1])

    def test_frozen_weights_match_report(self):
        for weights, name in [(WEIGHTS, "metrics.json"), (ROOT / "baseline.npz", "metrics-baseline.json")]:
            report = json.loads((ROOT / name).read_text(encoding="utf-8"))
            self.assertEqual(hashlib.sha256(weights.read_bytes()).hexdigest(), report["weights_sha256"])
            model = load_model(weights)
            self.assertTrue(all(np.isfinite(value).all() for value in model.values()))
            self.assertEqual(sum(model[k].size for k in ("w1", "b1", "w2", "b2")), 6387)

    def test_chunk_boundaries_match_whole_clip(self):
        model = load_model()
        x = np.concatenate([example(i, True, True)[0] for i in range(60000, 60004)])[:-39]
        chunked = predict(x, model)
        direct = forward((features(x) - model["mean"]) / model["std"], model)[1]
        np.testing.assert_allclose(chunked, direct, atol=2e-6)
        self.assertEqual(detect(chunked, model["thresholds"]), detect(direct, model["thresholds"]))

    def test_no_generated_noise_hits(self):
        model = load_model()
        for x, _ in controls():
            self.assertEqual(detect(predict(x, model), model["thresholds"]), [])

    def test_polyphonic_peaks_and_one_to_one_scoring(self):
        p = np.zeros((14, 3), np.float32)
        p[1, :] = .91
        p[3, 2] = .88
        p[8, 0] = .92
        found = detect(p, [.5, .5, .5])
        self.assertEqual(found, [(HOP, 0), (HOP, 1), (HOP, 2), (8 * HOP, 0)])
        # One true hit with two estimates may be matched only once.
        counts, _ = tally([(4 * HOP, 0), (6 * HOP, 1)], found)
        self.assertEqual(counts.tolist(), [[1, 1, 0], [0, 1, 1], [0, 1, 0]])

    def test_stereo_wav_to_midi_roundtrip(self):
        model = load_model()
        signal, truth = example(60001, True, True)
        with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
            source = Path(tmp) / "鼓击样本.wav"
            path = Path(tmp) / "预测结果.mid"
            sf.write(source, np.stack((signal, signal), axis=1), SR)
            x = read_audio(source)
            events = detect(predict(x, model), model["thresholds"])
            self.assertGreater(len(events), len(truth) // 2)
            export_midi(events, x, path)
            midi = mido.MidiFile(path)
            self.assertEqual(midi.type, 0)
            self.assertEqual(midi.ticks_per_beat, 500)
            tick = 0
            edges = []
            offsets = []
            for message in midi.tracks[0]:
                tick += message.time
                if message.type == "set_tempo":
                    self.assertEqual(message.tempo, 500000)
                if message.type in ("note_on", "note_off"):
                    self.assertEqual(message.channel, 9)
                    if message.type == "note_on":
                        self.assertGreater(message.velocity, 0)
                        edges.append((tick, message.note))
                    else:
                        offsets.append((tick, message.note))
            self.assertEqual(edges, [(round(t * 1000 / SR), GM[part]) for t, part in events])
            self.assertEqual(offsets, [(tick + 32, note) for tick, note in edges])
            with self.assertRaises(FileExistsError):
                export_midi(events, x, path)


if __name__ == "__main__":
    unittest.main()
