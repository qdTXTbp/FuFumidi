import test from 'node:test';
import assert from 'node:assert/strict';
import {axisFor,indexParts,inRange,nearestStem,noteDrag,pitchRows,rollLayout,velocityY} from '../src/core/creation/roll-layout.js';
import {clock} from '../src/core/creation/document.js';
import {editNote} from '../src/core/creation/review.js';

const time=clock({tpb:480,tempos:[{tick:0,us:500000},{tick:1920,us:400000}]});
const note=(id,start,end,midi=64)=>({id,start,end,midi,vel:68,ch:1});
const tracks=[
  {id:'p',notes:[note('a',0,1920),note('b',480,520),note('c',1920,2020),note('d',1750,1860)]},
  {id:'d',ch:9,notes:[note('kick',60,70,36),note('hat',180,190,42),note('open',360,370,46)]},
];
test('a single axis keeps chord boundaries, waveform, velocities and notes together after zoom',()=>{
  for(const width of [270,800,1512])for(const height of [192,293,384,490,702]){
    const layout=rollLayout(width,height,70,{wave:true});
    assert.ok(layout.count>=1&&layout.count<=4);
    assert.ok(layout.end-layout.body>=70);
    assert.ok(velocityY(1,layout)<height&&velocityY(127,layout)>layout.end);
    for(const offset of [0,1.25]){
      const a=axisFor(layout,offset,4),x=a.x(time.sec(2100));
      assert.equal(time.tick(a.sec(x)),2100);
      const b=axisFor(layout,a.zoomLeft(x,2,10),2);
      assert.ok(Math.abs(b.x(time.sec(2100))-x)<1e-6);
    }
  }
  const tiny=rollLayout(350,200,0,{velocity:false,overview:false});
  assert.equal(tiny.count+tiny.waveHeight+tiny.velocityHeight,0);
});
test('visibility retains offscreen note tails, stable IDs and original note order',()=>{
  const parts=indexParts(tracks,time);
  assert.deepEqual([...inRange(parts[0].events,1.8,1.95)].map(x=>x.n.id),['a','d']);
  assert.deepEqual(tracks[0].notes.map(n=>n.id),['a','b','c','d']);
  assert.deepEqual(pitchRows(parts,'d'),{drums:true,keys:[46,42,36]});
  const piano=pitchRows(parts,'p');
  assert.equal(piano.drums,false);
  assert.ok(piano.keys.includes(64)&&!piano.keys.includes(36));
  assert.ok(pitchRows(parts,'').keys.includes(36));
});
test('dragging across a tempo change preserves tick duration, handles cannot cross',()=>{
  const layout=rollLayout(840,510,2);
  const axis=axisFor(layout,0,4),n=note('b',1800,1920);
  const d={mode:'move',time,n,row:6,axis,keys:[65,64,63]};
  const dx=axis.x(time.sec(2400))-axis.x(time.sec(1800));
  assert.deepEqual(noteDrag(d,dx,-6),{start:2400,end:2520,midi:65});
  assert.deepEqual(noteDrag(d,-9999,99),{start:0,end:120,midi:63});
  assert.deepEqual(noteDrag({...d,mode:'start'},9999,0),{start:1919});
  assert.deepEqual(noteDrag({...d,mode:'end'},-9999,0),{end:1801});
});
test('a chord stem picks the nearest handle, focus breaks exact ties, distant clicks do nothing',()=>{
  const stems=[{id:'a',x:150,y:70},{id:'b',x:150,y:40},{id:'c',x:150,y:40}];
  assert.equal(nearestStem(stems,150,69,'b').id,'a');
  assert.equal(nearestStem(stems,150,41,'c').id,'c');
  assert.equal(nearestStem(stems,158,70,'a'),undefined);
});
test('consecutive gestures remain editable, inspector approval and existing locks win',()=>{
  const doc={tracks,tpb:480,tempos:[{tick:0,us:500000}]};
  const opts={lockAfter:false};
  const first=editNote(doc,'a',{vel:90},opts),second=editNote(first,'a',{vel:71},opts);
  assert.equal(doc.tracks[0].notes[0].vel,68);
  assert.equal(first.tracks[0].notes[0].vel,90);
  assert.equal(second.tracks[0].notes[0].vel,71);
  const locked=editNote(second,'a',{vel:80});
  assert.throws(()=>editNote(locked,'a',{vel:54},opts),/locked/);
  assert.throws(()=>editNote({...doc,tracks:[{...tracks[0],locked:true}]},'a',{vel:54},opts),/locked/);
});
