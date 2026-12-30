import test from 'node:test';
import assert from 'node:assert/strict';
import {clipEdge,previewVocal,previewAutomation} from '../src/core/vocal_arrangement_gesture.js';
import {normalizeAutomationClip} from '../src/core/automation_clip.js';

const tracks=[{id:'v1',kind:'voice'},{id:'mix',kind:'audio'},{id:'v2',kind:'voice'},{id:'v3',kind:'voice',locked:true}];
const from={trackId:'v1',trackIdx:0,from:1.25,to:4};

test('a vertical-only vocal transfer keeps timing and targets the actual voice beyond an audio lane',()=>{
  const result=previewVocal(tracks,from,2,0);
  assert.deepEqual(result,{...from,dBeat:0,dTrack:2,toTrackId:'v2',moved:true});
  assert.equal(previewVocal(tracks,from,1,4),null);
  assert.equal(previewVocal(tracks,from,-1,8),null);
  assert.equal(previewVocal(tracks,from,4,8),null);
  assert.equal(previewVocal(tracks,from,3,8),null);
  assert.equal(previewVocal(tracks,{...from,trackId:'stale'},2,0),null);
});
test('minimum beat, quantization, fine movement and no-op each keep a whole phrase together',()=>{
  assert.equal(previewVocal(tracks,from,0,-8).dBeat,-1.25);
  assert.equal(previewVocal(tracks,from,0,.2).moved,false);
  assert.equal(previewVocal(tracks,from,0,.8).dBeat,1);
  assert.equal(previewVocal(tracks,from,0,.2,true).dBeat,.2);
  assert.equal(previewVocal(tracks,from,0,NaN),null);
});
test('short automation clips retain both handles and a body',()=>{
  for(const width of [3,8,24,120]) {
    assert.equal(clipEdge(3,3,3+width),'start');
    assert.equal(clipEdge(3+width*.5,3,3+width),'');
    assert.equal(clipEdge(3+width,3,3+width),'end');
    assert.equal(clipEdge(2,3,3+width),null);
  }
});
test('automation trim previews are derived from the original curve and cannot mutate on cancel',()=>{
  const raw=normalizeAutomationClip({id:'automation',trackId:'a',parameterId:'track.gain',startBeat:4,endBeat:8,
    points:[{beat:0,value:-4},{beat:.5,value:1},{beat:2,value:2},{beat:4,value:0}]});
  const initial=JSON.stringify(raw);
  const a=previewAutomation(raw,'start',1.01);
  assert.equal(a.startBeat,5);
  assert.equal(a.endBeat,8);
  assert.equal(previewAutomation(raw,'start',0).startBeat,4);
  assert.equal(previewAutomation(raw,'end',-2).endBeat,6);
  const b=previewAutomation(raw,'',-9);
  assert.deepEqual([b.startBeat,b.endBeat],[0,4]);
  assert.equal(previewAutomation(raw,'',.19,true).startBeat,4.19);
  assert.equal(JSON.stringify(raw),initial);
});
