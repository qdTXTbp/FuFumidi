"""Regression tests for bounded Dettato inference without model downloads."""
from dataclasses import dataclass
from pathlib import Path
import tempfile
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import unittest
from unittest.mock import patch
import numpy as np
import soundfile as sf
import engine_dettato as d
import engine_memory as memory

@dataclass
class Track:
    name: str
    program: int
    notes: np.ndarray
    is_drum: bool = False

@dataclass
class Result:
    source: str
    seconds: float
    tracks: list
    info: dict

class BoundedTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name)/"synthetic.wav"
        # Sample value encodes absolute time, making window offsets observable.
        sf.write(self.path, np.arange(1100, dtype=np.float32)/1100, 10, subtype="FLOAT")
        self.calls = []
        self.notes = [1., 19.99, 20., 39., 40.03, 59., 60., 69., 82., 109.]
    def fake(self, device, x, rate, mode):
        left = round(float(x[0])*1100)/rate
        self.calls.append((device, left, len(x)/rate))
        if device == "cuda" and len(x)/rate > 28:
            raise RuntimeError("CUDA out of memory")
        rows = [[t-left, min(t+.3, 110.)-left, 60, 80]
                for t in self.notes if left <= t < left+len(x)/rate]
        return Result("test", len(x)/rate,[Track("Piano",0,np.array(rows).reshape(-1,4)),
                    Track("Piano",0,np.array([[a,b,65,v] for a,b,p,v in rows]).reshape(-1,4))],{})
    def test_oom_retry_absolute_times_and_track_identity(self):
        progress=[]
        with patch.object(d,"_load",side_effect=lambda root,device:device), \
             patch.object(d,"_transcribe_parts",side_effect=self.fake), \
             patch.object(d,"_segment_seconds",return_value=60), patch.object(memory,"trim"):
            result=d._bounded_transcription(self.path,"cuda","adaptive",progress=progress.append)
        self.assertEqual(result.seconds,110.)
        self.assertEqual(len(result.tracks),2)
        for track in result.tracks:
            np.testing.assert_allclose(track.notes[:,0],self.notes,atol=1e-8)
        self.assertEqual(progress[-1],1.)
        self.assertTrue(all(a<b for a,b in zip(progress,progress[1:])))
        self.assertTrue(all(c[0]=="cuda" for c in self.calls))
    def test_gpu_to_cpu_and_non_oom(self):
        def infer(device,x,rate,mode):
            if device=="cuda":
                raise RuntimeError("CUDA out of memory")
            return self.fake(device,x,rate,mode)
        with patch.object(d,"_load",side_effect=lambda root,device:device), \
             patch.object(d,"_transcribe_parts",side_effect=infer), \
             patch.object(d,"_segment_seconds",return_value=20), patch.object(memory,"trim"):
            result=d._bounded_transcription(self.path,"cuda","adaptive")
        self.assertEqual(len(result.tracks[0].notes),len(self.notes))
        with patch.object(d,"_load",return_value="cuda"), \
             patch.object(d,"_transcribe_parts",side_effect=RuntimeError("bad model")):
            with self.assertRaisesRegex(RuntimeError,"bad model"):
                d._bounded_transcription(self.path,"cuda","adaptive")
    def test_mem_reserve(self):
        b=memory.plan(12199,10960)
        self.assertGreaterEqual(b.reserve,2400)
        self.assertLessEqual(b.cap,b.free-b.reserve)
        self.assertEqual(memory.plan(12199,10960,memory="allow").reserve,192)

if __name__=="__main__":
    unittest.main()
