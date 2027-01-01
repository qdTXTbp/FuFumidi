"""Musically separate seam events and the queue's local restart contract."""
import os
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
import pytest
import soundfile as sf

import dettato_journal as journal
from dettato_segments import Stitcher
import engine_dettato as d
import engine_memory
import engine_perf


def track(rows, drum=False, program=0):
    return SimpleNamespace(notes=np.asarray(rows,dtype=np.float64), is_drum=drum,
                           name="Part",program=program)


class Result:
    def __init__(self, src, seconds, tracks, info):
        self.tracks, self.info = tracks, info


def result(*tracks):
    return Result(None, 0, list(tracks), {})


def test_changing_part_order_and_repeat():
    a = track([[4.,6.,42,59],[19.988,20.040,60,65],[20.014,20.07,60,80],[21.,22.,55,76]])
    b = track([[2.,3.,76,100],[19.,20.04,60,30],[20.9,21.20,79,50]])
    x = track([[3.,4.04,60,30],[4.90,5.20,79,50],[9.,10.,82,55]])
    y = track([[3.991,4.04,60,65],[4.018,4.07,60,80],[5.,6.,55,76],[8.,9.,40,55]])
    s = Stitcher(40.)
    s.add(result(a,b),0.,0.,20.)
    s.add(result(x,y),16.,20.,40.)
    merged=s.finish(Result,None)
    assert [t.notes[:,2].tolist() for t in merged.tracks]==[[42,60,60,55,40],[76,60,79,82]]
    assert merged.tracks[0].notes[2,0]==pytest.approx(20.018)


def test_sustain_across_three_seams_and_late_drum():
    s=Stitcher(80.)
    s.add(result(track([[6.,24.,50,52]]),track([[20.005,20.1,36,80]],True)),0.,0.,20.)
    s.add(result(track([[0.,28.,50,53]]),track([[3.996,4.1,36,80]],True)),16.,20.,40.)
    s.add(result(track([[0.,28.,50,56]])),36.,40.,60.)
    s.add(result(track([[0.,15.,50,54],[15.1,17.,50,53]])),56.,60.,80.)
    a,b=s.finish(Result,None).tracks
    assert a.notes.tolist()==[[6.,71.,50.,52.],[71.1,73.,50.,53.]]
    assert b.notes.tolist()==[[20.005,20.1,36.,80.]]


def test_same_drum_seen_on_each_side_not_doubled():
    s=Stitcher(40.)
    s.add(result(track([[19.998,20.04,42,70],[20.023,20.10,42,90]],True)),0.,0.,20.)
    s.add(result(track([[4.002,4.04,42,70],[4.024,4.1,42,90]],True)),16.,20.,40.)
    assert [r[3] for r in s.finish(Result,None).tracks[0].notes]==[70,90]


def test_resume_only_uncached_cores_and_never_trust_another_source(tmp_path,monkeypatch):
    monkeypatch.setenv("FUFUMIDI_DATA_ROOT", str(tmp_path))
    wav=tmp_path/"音频 sample.wav"
    audio=np.arange(1000,dtype=np.float32)/1000
    sf.write(wav,audio,10,subtype="FLOAT")
    jid="e9"*16
    def new(id_=jid,mode="adaptive",version="abc"):
        return journal.Journal.open(id_,wav,10,len(audio),mode,version)
    def run(store,callback):
        with patch.object(d,"_load",return_value="cpu"), \
             patch.object(d,"_transcribe_parts",side_effect=callback), \
             patch.object(d,"_segment_seconds",return_value=20), \
             patch.object(engine_memory,"trim"):
            return d._bounded_transcription(wav,"cpu","adaptive",journal=store)
    def infer(device,x,rate,mode):
        left=round(x[0]*len(audio))/rate
        calls.append(left)
        if len(calls)==4 and fail:
            raise PermissionError("permission")
        return result(track([[1 if not left else 5,6,61,70]]))
    calls,fail=[],True
    original=new()
    assert not new("../other")
    with pytest.raises(PermissionError):
        run(original,infer)
    assert calls==[0,16,36,56]
    assert len(list(original.folder.glob("*.json")))==3
    for store in [new("ef"*16),new(mode="official"),new(version="abc-2")]:
        assert store.read(0) is None
    original_bytes = wav.read_bytes()
    sf.write(wav,audio[::-1],10,subtype="FLOAT")
    assert new().read(0) is None
    # Re-encoding FLOAT can change the PEAK timestamp on a second boundary.
    wav.write_bytes(original_bytes)
    broken=original.folder/"200.json"
    broken.write_bytes(broken.read_bytes()[:120])
    calls.clear()
    fail=False
    merged=run(new(),infer)
    assert calls==[16,56,76]
    assert merged.tracks[0].notes[:,0].tolist()==[1,21,41,61,81]
    calls.clear()
    saved=new()
    with patch.object(d,"_restored_result",side_effect=Result):
        restored=run(saved,infer)
    assert not calls
    assert restored.tracks[0].notes.tolist()==merged.tracks[0].notes.tolist()
    assert engine_perf.execution_result()["execution"]["cached"] is True
    saved.finish()
    assert not saved.folder.exists()


@pytest.mark.parametrize("error_stage",["load","notes","evidence","instruments","drums"])
def test_budget_retry_and_final_core_preserved(tmp_path,error_stage,monkeypatch):
    monkeypatch.setenv("FUFUMIDI_DATA_ROOT",str(tmp_path))
    wav=tmp_path/"synthetic.wav"
    sf.write(wav,np.arange(450,dtype=np.float32)/450,10,subtype="FLOAT")
    store=journal.Journal.open("cd"*16,wav,10,450,"short","pin")
    seen=[]
    def load(root,device):
        if device=="cuda" and error_stage=="load":
            seen.append("load")
            raise RuntimeError("CUDA out of memory")
        return device
    def infer(device,x,rate,mode):
        a=round(x[0]*450)
        seen.append(a)
        if device=="cuda" and a>=360:
            with engine_perf.execution_stage(error_stage,device):
                raise RuntimeError("CUDA out of memory")
        return result(track([[.1 if not a else 4.1, 4.5, 60, 64]]))
    with patch.object(d,"_load",side_effect=load), \
         patch.object(d,"_transcribe_parts",side_effect=infer), \
         patch.object(d,"_segment_seconds",return_value=20), \
         patch.object(engine_memory,"trim"):
        with engine_memory.attempt('first',{}):
            with pytest.raises(RuntimeError,match="CUDA out of memory"):
                d._bounded_transcription(wav,"cuda","short",journal=store)
        if error_stage=="load":
            assert seen==["load","load"]
        else:
            assert seen==[0,160,360,360]
        seen.clear()
        with engine_memory.attempt('cpu',{}):
            out=d._bounded_transcription(wav,"cpu","short",journal=store)
        assert seen==([0,160,360] if error_stage=="load" else [360])
        assert len(out.tracks[0].notes)==3


def test_aggregate_repeated_timings_keep_final_write():
    engine_perf.reset_execution()
    for _ in range(80):
        with engine_perf.execution_stage("notes","cuda"):
            pass
    with engine_perf.execution_stage("write","cpu"):
        pass
    stages=engine_perf.execution_result()["stage_times"]
    assert stages[0]["calls"]==80 and stages[-1]["name"]=="write"
