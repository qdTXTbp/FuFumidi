import test from 'node:test';
import assert from 'node:assert/strict';
import {currentSlot,queueStep,moveCursor} from '../src/core/media-library/queue.js';
import {memberKeys,songId} from '../src/core/media-library/order.js';
import {reorderVisible} from '../src/core/list-reorder.js';

const ids=['a','b','a','a','c'];
const slots=memberKeys(ids);
const at=i=>({id:ids[i],slot:slots[i]});
const advance=(cursor,dir=1,mode='order',ended=false)=>queueStep(slots,cursor.id,cursor,mode,dir,ended);
test('queue navigation respects the clicked occurrence, including adjacent copies',()=>{
  assert.deepEqual(advance(at(2),-1),at(1));
  assert.deepEqual(advance(at(2)),at(3));
  assert.deepEqual(advance(at(3)),at(4));
  assert.deepEqual(advance(at(2),1,'repeatOne',true),at(2));
  assert.deepEqual(advance(at(0),-1,'loopAll'),at(4));
  assert.deepEqual(advance(at(4),1,'loopAll',true),at(0));
  assert.equal(advance(at(2),1,'once',true),null);
  assert.equal(advance(at(4),1,'order',true),null);
  assert.equal(queueStep([],null,null,'order',1),null);
  assert.notEqual(advance(at(3),1,'shuffle').id,'a');
  assert.equal(currentSlot(slots,'a',at(1)),'1:a');
  assert.equal(currentSlot(slots,'a',JSON.parse(JSON.stringify(at(3)))),'3:a');
});
test('moving repeated entries across each other preserves which one plays, also on undo',()=>{
  const shuffled=reorderVisible(slots,slots,[slots[2]],slots[0],true);
  const next=shuffled.map(songId);
  const cursor=moveCursor(at(2),ids,next,shuffled);
  assert.deepEqual(next,['a','a','b','a','c']);
  assert.deepEqual(cursor,{id:'a',slot:'1:a'});
  assert.deepEqual(moveCursor(cursor,next,ids,shuffled,true),at(2));
  assert.deepEqual(moveCursor({id:'a',slot:'2:a'},next,ids,shuffled,true),at(0));
  const identical=reorderVisible(slots,slots,[slots[3]],slots[2],true);
  assert.deepEqual(moveCursor(at(2),ids,ids,identical),at(3));
});
test('removing an earlier duplicate keeps the current copy. Removing the current one preserves its successor',()=>{
  const order=slots.slice(1);
  const cursor=moveCursor(at(2),ids,order.map(songId),order);
  assert.deepEqual(cursor,at(0));
  const without=slots.filter(key=>key!==slots[2]);
  const remaining=without.map(songId);
  const detached=moveCursor(at(2),ids,remaining,without);
  assert.equal(currentSlot(memberKeys(remaining),'a',detached),'');
  assert.deepEqual(queueStep(memberKeys(remaining),'a',detached,'order',1,true),{id:'a',slot:'2:a'});
  assert.deepEqual(queueStep(memberKeys(remaining),'a',detached,'order',-1),at(1));
  const tail=slots.slice(0,-1);
  const end=moveCursor(at(4),ids,tail.map(songId),tail);
  assert.equal(queueStep(tail,'c',end,'order',1,true),null);
  assert.deepEqual(queueStep(tail,'c',end,'loopAll',1,true),at(0));
});
test('a filtered move ignores hidden slots and retains the current recording across a changed queue',()=>{
  const visible=slots.filter(key=>songId(key)==='a');
  const reordered=reorderVisible(slots,visible,[slots[3]],slots[0],true);
  const next=reordered.map(songId);
  const moved=moveCursor(at(0),ids,next,reordered);
  assert.deepEqual(moved,at(2));
  const restored=moveCursor(moved,next,ids,reordered,true);
  assert.deepEqual(restored,at(0));
  assert.deepEqual(queueStep(memberKeys(next),'a',moved,'order',-1),at(1));
});

test('a detached tail cannot step backward on Next, and a later append becomes its successor',()=>{
  const before=['a','b'],after=['a'];
  const removed=moveCursor(at(1),before,after,memberKeys(after));
  assert.equal(queueStep(memberKeys(after),'b',removed,'order',1),null);
  assert.deepEqual(queueStep(memberKeys(after),'b',removed,'order',-1),at(0));
  const later=['a','c'];
  const appended=moveCursor(removed,after,later,memberKeys(later));
  assert.deepEqual(queueStep(memberKeys(later),'b',appended,'order',1,true),{id:'c',slot:'1:c'});
  const lostFirst=moveCursor(at(0),before,['b'],['1:b']);
  assert.equal(queueStep(['1:b'],'a',lostFirst,'order',-1),null);
  assert.deepEqual(queueStep(['1:b'],'a',lostFirst,'order',1),at(1));
});
