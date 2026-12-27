import test from 'node:test';
import assert from 'node:assert/strict';
import { measures, rangeOf, lastTick } from '../src/core/creation/document.js';
import { recalculateHarmony } from '../src/core/arrange_review.js';
import { changeChord, detectHarmony } from '../src/core/chord_track.js';

const create = () => ({
  tpb:480, pickup:240, length:5040, tempos:[{tick:0,us:500000},{tick:960,us:715000}],
  meters:[{tick:0,num:4,den:4},{tick:2160,num:3,den:4}],
  tracks:[{ch:0,events:[],ccs:[],notes:[60,64,67].map(midi=>({midi,start:0,end:5040,vel:80}))}],
});
const source = doc => ({tpb:doc.tpb,tracks:doc.tracks,totalTicks:lastTick(doc),sigMap:doc.meters});
const recalc = (doc,prior,first,last)=>recalculateHarmony(source(doc),null,prior,rangeOf(doc,first,last),measures(doc));

test('creation harmony respects pickup, meter and tempo changes, including notes held across selection',()=>{
  const doc = create();
  const prior = detectHarmony(source(doc),{bars:measures(doc)}).map(m=>({...m,name:'Am'}));
  const next = recalc(doc,prior,2,3);
  assert.deepEqual(next.map(m=>[m.tick,m.end,m.name]),[
    [0,240,'Am'],[240,2160,'C'],[2160,3600,'C'],[3600,5040,'Am'],
  ]);
  assert.equal(next[0],prior[0]);
  assert.equal(next[3],prior[3]);
  assert.ok(prior.every(m=>m.name==='Am'));
});

test('locked and manual markers remain intact, including intervals overlapping the selection',()=>{
  const doc=create();
  const prior=detectHarmony(source(doc),{bars:measures(doc)});
  const manual=changeChord(prior,240,'rename','D7');
  const locked=changeChord(manual,2160,'lock');
  doc.tracks[0].isDrum=true;
  const next=recalc(doc,locked,2,4);
  assert.equal(next[1],locked[1]);
  assert.equal(next[2],locked[2]);
  assert.equal(next[3].name,'N.C.');
  const spanning=[{...locked[2],tick:0,end:5000}];
  assert.deepEqual(recalc(doc,spanning,2,3),spanning);
});

test('local recalc clips automatic symbols and keeps both outside intervals',()=>{
  const doc=create();
  const prior=[{kind:'chord',tick:0,end:5040,name:'Am',source:'analysis'}];
  assert.deepEqual(recalc(doc,prior,3,3).map(m=>[m.tick,m.end,m.name]),[
    [0,2160,'Am'],[2160,3600,'C'],[3600,5040,'Am'],
  ]);
});
