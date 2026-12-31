"""Regression for long-audio sample-index overflow on Windows NumPy 1.x."""
import math
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
import soundfile as sf

from audio_fidelity import Evidence


class LongAudioEvidenceTest(unittest.TestCase):
    def test_long_flac_crosses_int32_boundary(self):
        # Emulate the default Windows NumPy 1.x integer dtype on all platforms.
        real_arange = np.arange

        def windows_arange(*args, **kwargs):
            if len(args) == 2 and all(type(v) is int for v in args):
                kwargs.setdefault("dtype", np.int32)
            return real_arange(*args, **kwargs)

        with tempfile.TemporaryDirectory() as tmp:
            for sr in (44100, 48000, 96000):
                with self.subTest(samplerate=sr):
                    duration = math.ceil(2**31 / sr / Evidence.hz) + 3
                    path = Path(tmp) / f"long_{sr}.flac"
                    block = np.zeros((sr, 2), dtype=np.float32)
                    block[sr // 2:sr // 2 + 100] = .2
                    with sf.SoundFile(str(path), "w", samplerate=sr,
                                      channels=2, format="FLAC", subtype="PCM_16") as out:
                        for _ in range(duration):
                            out.write(block)
                    with patch.object(np, "arange", windows_arange):
                        ev = Evidence(str(path))
                    self.assertEqual(ev.env.shape, (duration * Evidence.hz, 4))
                    self.assertTrue(np.isfinite(ev.env).all())
                    self.assertTrue(np.isfinite(ev.flux).all())
                    self.assertGreater(ev.env.max(), 0)
