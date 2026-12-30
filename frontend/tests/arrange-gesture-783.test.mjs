import test from 'node:test';
import assert from 'node:assert/strict';
import {createArrangeState,copyClips,dragClips,resizeClip,clipSelection,findClip} from '../src/core/arrange.js';

const lane=(id,locked=false)=>({id,locked});
const layout=()=>createArrangeState({
  tracks:[lane('t0'),lane('t1'),lane('t2'),lane('t3',true),lane('t4')],
  clips:[
    {id:'a',trackId:'t0',startTick:30,endTick:100,offsetTick:10,groupId:'g'},
    {id:'b',trackId:'t1',startTick:100,endTick:340,offsetTick:60,groupId:'g'},
    {id:'c',trackId:'t3',startTick:300,endTick:800},
  ],
});
test('invalid rows, partial drops and locked destinations reject horizontal edits too',()=>{
  const base=layout();
  const before=structuredClone(base);
  assert.equal(dragClips(base,['a'],30,-1),null);
  assert.equal(dragClips(base,['a'],30,2),null);
  assert.equal(dragClips(base,['a'],30,4),null);
  assert.equal(dragClips(base,['c'],50,1),null);
  assert.equal(dragClips(base,['b'],0,0),base);
  assert.deepEqual(base,before);
});
test('valid grouped drag projects from source positions and clips the entire selection at time zero',()=>{
  const base=layout(), moved=dragClips(base,['b'],-200,1);
  assert.deepEqual(moved.clips.slice(0,2).map(c=>[c.startTick,c.endTick,c.trackId,c.sourceTrackId]),[
    [0,70,'t1','t0'],[70,310,'t2','t1'],
  ]);
  assert.equal(base.clips[0].startTick,30);
});
test('copy preview retains source identity or detaches without disturbing original groups',()=>{
  for(const tracks of [null,[{index:5},{index:6}]]){
    const base=layout(),batch=copyClips(base,['a'],tracks);
    const moved=dragClips(base,['a'],580,1,batch);
    const selection=clipSelection(moved,[batch.ids[0]]);
    assert.deepEqual(selection.map(c=>c.id),batch.ids);
    assert.deepEqual(selection.map(c=>c.sourceTrackId),tracks?['t5','t6']:['t0','t1']);
    assert.deepEqual(selection.map(c=>[c.startTick,c.endTick,c.trackId]),[[610,680,'t1'],[680,920,'t2']]);
    assert.equal(moved.tracks.length,tracks?7:5);
    assert.equal(findClip(moved,'a').startTick,30);
    assert.equal(dragClips(base,['a'],580,2,batch),null);
  }
});
test('left edge never extends past source zero, never shifts source content and can be restored',()=>{
  const base=layout();
  const early=resizeClip(base,'a','start',-200);
  assert.equal(early.clips[0].startTick,20);
  assert.equal(early.clips[0].offsetTick,0);
  assert.equal(resizeClip(early,'a','start',10),early);
  const back=resizeClip(resizeClip(base,'a','start',75),'a','start',30);
  assert.deepEqual(back,base);
});
