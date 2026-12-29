import assert from 'node:assert/strict';
import test from 'node:test';
import {clipEdge,moveController,projectNotes,samePose} from '../src/core/editor_gesture.js';

const notes = [
  Object.freeze({midi:2,start:10,end:13,vel:1,ch:3}),
  Object.freeze({midi:104,start:25,end:311,vel:100,ch:4}),
  Object.freeze({midi:127,start:25,end:310,vel:120,ch:5}),
];
test('roll and timeline edges keep the center of short notes available',()=>{
  assert.equal(clipEdge(4,0,8),'');
  assert.equal(clipEdge(1,0,8),'start');
  assert.equal(clipEdge(7,0,8),'end');
  assert.equal(clipEdge(2,0,4),'');
  assert.equal(clipEdge(7.1,0,60),'');
});
test('moving a group across a boundary preserves all durations, pitch intervals and offsets',()=>{
  const next=projectNotes(notes,'move',-500,-10);
  assert.deepEqual(next.map(n=>[n.midi,n.start,n.end]),[[0,0,3],[102,15,301],[125,15,300]]);
  const copy=projectNotes(notes,'copy',120.4,70);
  assert.deepEqual(copy.map(n=>n.midi),[2,104,127]);
  assert.equal(copy[1].ch,4);
  assert.notEqual(copy[0],notes[0]);
  assert.equal(copy[0].start,130);
  assert.equal(notes[0].start,10);
  assert.ok(projectNotes(notes,'move',-.1,.1).every((p,i)=>samePose(p,notes[i])));
});
test('absolute gesture projections respect one-tick minimum, original left/right edge, velocity and scale',()=>{
  assert.equal(projectNotes(notes,'resize',-500,0)[0].end,11);
  assert.equal(projectNotes(notes,'resize-left',500,0)[0].start,12);
  assert.equal(projectNotes(notes,'resize-left',-41,0)[0].start,0);
  assert.equal(projectNotes(notes,'vel',0,0,-300)[0].vel,1);
  assert.equal(projectNotes(notes,'vel',0,0,300)[1].vel,127);
  assert.equal(projectNotes(notes,'move',7,0,0,(m,t)=>t===17?m+1:m)[0].midi,3);
});
test('moving a CC node preserves hidden fields, unrelated channels and overwritten nodes on reverse drag',()=>{
  const source=[{tick:11,cc:64,cv:1,ch:2,id:'a'},{tick:17,cc:64,cv:3,ch:2,id:'b'},
    {tick:17,cc:64,cv:127,ch:1},{tick:17,cc:1,cv:9,ch:2}].map(Object.freeze);
  const match=p=>p.cc===64 && p.ch===2;
  const next=moveController(source,source[0],17,10,match,false);
  assert.equal(next.length,3);
  assert.equal(next.find(p=>p.id==='a').cv,10);
  assert.equal(next.find(p=>p.ch===1).cv,127);
  assert.equal(next.find(p=>p.cc===1).cv,9);
  assert.equal(moveController(source,source[0],30,11,match,false).length,4);
  assert.equal(source[0].tick,11);
  const bend=Object.freeze({tick:5,ch:2,val:8001,type:'bend'});
  const moved=moveController([bend,{tick:8,ch:2,type:'lyric'}],bend,8,8001,p=>p.type==='bend',true);
  assert.equal(moved.length,2);
  assert.equal(moved[1].val,8001);
});
