import test from 'node:test';
import assert from 'node:assert/strict';
import {appendReferences,memberKeys,songId,manualOrder,stepTarget,moveMembers,editHistory,restorable} from '../src/core/media-library/order.js';
import {audioRecord,localAudioIds,midiForSync} from '../src/core/media-library/split.js';
import {selectionFor} from '../src/core/list-reorder.js';

test('manual library order starts at old newest-first order and retains additions',()=>{
  const records=[{id:'a',added:1},{id:'b',added:3},{id:'c',added:2}];
  assert.deepEqual(manualOrder(records),['b','c','a']);
  assert.deepEqual(manualOrder(records,['a','c','a','offline']),['b','a','c']);
  assert.deepEqual(records.map(r=>r.id),['a','b','c']);
});
test('occurrence keys distinguish repeated imported playlist entries and preserve invisible positions',()=>{
  const all=['audio:x','hidden','a','audio:x','b','unavailable'];
  const visible=memberKeys(['audio:x','a','audio:x','b']);
  const slots=memberKeys(all);
  assert.deepEqual(slots.map(songId),all);
  assert.equal(new Set(slots).size,slots.length);
  assert.deepEqual(moveMembers(all,visible,[visible[2]],visible[3],false),
    ['audio:x','hidden','a','b','audio:x','unavailable']);
  assert.deepEqual(moveMembers(all,visible,[visible[3],visible[1]],visible[0],true),
    ['a','hidden','b','audio:x','audio:x','unavailable']);
  assert.equal(moveMembers(all,visible,[visible[2]],visible[2],false),all);
  assert.equal(moveMembers(all,[...visible].reverse(),[visible[2]],null),all);
  assert.equal(moveMembers(all,visible,['lost'],null),all);
});
test('shift and additive selection move relative to the visible group only',()=>{
  const all=memberKeys(['a','b','c','d','e']);
  const range=selectionFor(all,[all[0]],all[1],all[3],{range:true,additive:true});
  assert.deepEqual(range,all.slice(0,4));
  assert.equal(stepTarget(all,range,-1),undefined);
  assert.equal(stepTarget(all,range,1),all[4]);
  const ctrl=selectionFor(all,range,all[1],all[0],{additive:true});
  assert.equal(stepTarget(all,ctrl,-1),all[0]);
  assert.deepEqual(moveMembers(all.map(songId),all,ctrl,all[4],false),['a','e','b','c','d']);
});
test('copy references only from local audio, preserve target, reject stale undo/redo',()=>{
  const rows=new Map([['a',{}],['b',{}]]);
  const before=['offline','a','a'];
  const after=appendReferences(before,['midi','a','b','b'],rows);
  assert.deepEqual(after,['offline','a','a','b']);
  assert.deepEqual(before,['offline','a','a']);
  assert.equal(appendReferences(after,['a','b'],rows),after);
  const edit={before,after};
  assert.equal(restorable(after,edit,false),true);
  assert.equal(restorable(before,edit,true),true);
  assert.equal(restorable([...after,'new'],edit,false),false);
  assert.equal(restorable(undefined,edit,true),false);
  let history=[];
  for(let i=0;i<36;i++)history=editHistory(history,edit);
  assert.equal(history.length,24);
});
test('ten thousand rows keep every filtered-out slot and the history count is bounded',()=>{
  const all=Array.from({length:10000},(_,i)=>'audio:'+i),visible=memberKeys(all.filter((_,i)=>i%10===0));
  const group=visible.slice(0,80);
  const after=moveMembers(all,visible,group,null);
  assert.deepEqual(all.filter((_,i)=>i%10),after.filter((_,i)=>i%10));
  assert.deepEqual(after.filter((_,i)=>i%10===0).slice(-80),group.map(songId));
  let history=[];
  for(let i=0;i<20;i++)history=editHistory(history,{before:all,after});
  assert.equal(history.length,8);
});

test('manual library order protects legacy local IDs even outside any playlist',()=>{
  const ids=localAudioIds({libraryOrder:['old-raw-key'],favorites:[],playlists:[]},null);
  assert.ok(ids.has('old-raw-key'));
  assert.ok(audioRecord({id:'old-raw-key',name:'original.WAVPACK'}));
  assert.equal(midiForSync({id:'old-raw-key',name:'score.mid',path:'private.WAVPACK'}),false);
});
