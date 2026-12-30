import assert from 'node:assert/strict';
import test from 'node:test';
import { chartShift, laneFor, moveItems, nudgeTime } from '../src/core/rhythm/edit.js';

const music={length:4000,notes:[],bars:[
  {at:0,end:2000,num:4,beat:500},{at:2000,end:4000,num:5,beat:400}
]};
const cue={type:'caption',at:350,value:'cue'};
const note={kind:'hold',at:750,end:1800,extra:true,lane:1};

test('the six playable rows are followed by stage and logic even without layout props',()=>{
  assert.equal(laneFor({...note,lane:5}),5);
  assert.equal(laneFor(cue),6);
  assert.equal(laneFor({type:'branch'}),7);
  assert.deepEqual(chartShift([cue],music,20,3),{dt:20,dy:0});
  assert.deepEqual(chartShift([],music,20,3),{dt:0,dy:0});
});

test('the ghost and commit share a bounded shift for a chord, hold and stage cue',()=>{
  const items=[cue,note,{...note,lane:4,at:2100,end:3980}];
  const original=structuredClone(items);
  for(const [time,lane,expected] of [[210,3,{dt:20,dy:1}],[-800,-4,{dt:-350,dy:-1}]]){
    const shift=chartShift(items,music,time,lane);
    assert.deepEqual(shift,expected);
    const moved=moveItems(items,music,time,lane);
    assert.deepEqual(moved,items.map(x=>x.type?{...x,at:x.at+shift.dt}:
      {...x,at:x.at+shift.dt,end:x.end+shift.dt,lane:x.lane+shift.dy}));
  }
  assert.deepEqual(items,original);
  assert.equal(chartShift([{...note,lane:0},{...note,lane:5}],music,12,1).dy,0);
  const tap={...note,kind:'tap',end:note.at};
  assert.equal(moveItems([tap],music,4000)[0].at,3999);
});

test('nudge crosses a meter and tempo change and respects grid-off, song start and end',()=>{
  assert.equal(nudgeTime(music,2000,-1,2),1750);
  assert.equal(nudgeTime(music,2000,1,2),2200);
  assert.equal(nudgeTime(music,1750,1,2),2000);
  assert.equal(nudgeTime(music,2169,-1,2),2000);
  assert.equal(nudgeTime(music,2100,1,0),2101);
  assert.equal(nudgeTime(music,0,-1,2),0);
  assert.equal(nudgeTime(music,3999,1,2),3999);
});

test('within-bar tempo changes and rounded triplets advance, never landing on the same millisecond',()=>{
  const bar={at:0,end:2000,num:4,beat:500,ramp:[{at:0,unit:0},{at:500,unit:1},{at:1100,unit:2},{at:2000,unit:4}]};
  const song={...music,bars:[bar,music.bars[1]]};
  assert.equal(nudgeTime(song,500,1,2),800);
  assert.equal(nudgeTime(song,1100,-1,2),800);
  assert.equal(nudgeTime(song,167,1,3),333);
  assert.equal(nudgeTime(song,333,-1,3),167);
  assert.equal(nudgeTime(song,167,-1,3),0);
  assert.equal(nudgeTime(song,333,1,3),500);
});
