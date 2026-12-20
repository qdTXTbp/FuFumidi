import test from 'node:test';
import assert from 'node:assert/strict';
import { eventRows, eventRamp, selectedPressure, editMidiPoints } from '../src/core/midi_events750.js';
import { parseMidi, encodeMidi } from '../src/core/midi.js';

test('sorted event removal uses identity and rejects a stale row', () => {
  const cc = { tick:200, cc:10, cv:48 };
  const track = { ch:3, ccs:[cc,{ tick:0, cc:2, cv:44 }], events:[] };
  const row = eventRows(track)[0];
  assert.equal(row.ch,3);
  const patch = editMidiPoints(track,[],row);
  assert.deepEqual(patch.ccs,[cc]);
  assert.equal(track.ccs.length,2);
  Object.assign(track,patch);
  assert.throws(() => editMidiPoints(track,[],row),/stale-midi-row/);
});

test('replacing a controller with channel pressure preserves meta and other channels', () => {
  const marker = { type:'marker', tick:2, text:'A' };
  const track = { events:[marker], ccs:[{tick:0,ch:1,cc:64,cv:127},{tick:0,ch:2,cc:64,cv:90}] };
  const patch = editMidiPoints(track,[{kind:'chaintouch',ch:7,tick:20,value:50}],eventRows(track)[0]);
  assert.deepEqual(patch.events,[marker,{type:'chaintouch',ch:7,tick:20,val:50}]);
  assert.deepEqual(patch.ccs,[track.ccs[1]]);
});

test('controller ramps preserve 14-bit extremes and pedal edges without duplicate ticks', () => {
  const p = {kind:'bend',tick:4,ch:2,value:0};
  assert.deepEqual(eventRamp(p,6,16383,32).map(r=>r.value),[0,8192,16383]);
  const pair = eventRamp({...p,kind:'pedal',value:127},144,0,32);
  assert.deepEqual(editMidiPoints({},pair).ccs,[{tick:4,ch:2,cc:64,cv:127},{tick:144,ch:2,cc:64,cv:0}]);
  assert.throws(()=>eventRamp(p,4,0,8),/invalid-midi-value/);
  assert.throws(()=>editMidiPoints({},[{...p,value:16384}]),/invalid-midi-value/);
  assert.throws(()=>editMidiPoints({},[{...p,kind:'cc',cc:128}]),/invalid-midi-value/);
});

test('selected-note pressure respects original channel, key, note length and track', () => {
  const a = {start:0,end:5,midi:60,ch:7}, b = {start:0,end:1,midi:64}, other = {...a};
  const track = {ch:1,notes:[a,b]};
  const points = selectedPressure(track,[a,b,other],120,0,3);
  assert.deepEqual(points.map(p=>[p.ch,p.note,p.tick,p.value]),[[7,60,0,120],[7,60,2,60],[7,60,4,0],[1,64,0,120]]);
});

test('SMF export orders same-tick key pressure after note-on and preserves all five lanes', () => {
  const track = { ch:1, notes:[{start:0,end:480,midi:60,vel:96}] };
  const points = [
    {kind:'polytouch',note:60,ch:1,tick:0,value:71},
    {kind:'chaintouch',ch:2,tick:2,value:21},
    {kind:'bend',ch:3,tick:3,value:16383},
    {kind:'cc',cc:74,ch:4,tick:4,value:91},
    {kind:'pedal',ch:5,tick:5,value:127},
  ];
  Object.assign(track,editMidiPoints(track,points));
  const bytes = encodeMidi([track]);
  assert.ok(bytes.indexOf(0x91)>0 && bytes.indexOf(0x91)<bytes.indexOf(0xa1));
  const out = parseMidi(bytes,{strict:true}).tracks[0];
  assert.deepEqual(eventRows(out).map(r => [r.kind,r.ch,r.tick,r.value]),
    points.map(p=>[p.kind,p.ch,p.tick,p.value]));
  assert.equal(out.ccs[0].cc,74);
  assert.equal(out.events[0].note,60);
});
