import {test} from 'node:test';
import assert from 'node:assert/strict';
import {catalogMove} from '../src/core/catalog_order.js';

const all=['pin1','pin2','a','b','c','d','e'];
const pinned=id=>id.startsWith('pin');
const subset=['pin1','a','c','e'];
const shift=(from,to,key)=>catalogMove(all,subset,from,to,pinned,key);

test('keyboard and pointer resource sorting keep filtered and pinned slots',()=>{
  assert.deepEqual(shift('e','a'),['pin1','pin2','e','b','a','d','c']);
  assert.deepEqual(shift('e',null,'Home'),shift('e','a'));
  assert.deepEqual(shift('a',null,'End'),shift('a','e'));
  assert.deepEqual(shift('c',null,'ArrowUp'),shift('c','a'));
  assert.deepEqual(shift('c',null,'ArrowDown'),shift('c','e'));
  assert.deepEqual(all,['pin1','pin2','a','b','c','d','e']);
  assert.deepEqual(subset,['pin1','a','c','e']);
});
test('no hidden, stale, cross-group or off-boundary writes',()=>{
  assert.equal(shift('a','pin1'),null);
  assert.equal(shift('pin1','e'),null);
  assert.equal(shift('b','e'),null);
  assert.equal(shift('a','b'),null);
  assert.equal(shift('a',null,'ArrowUp'),null);
  assert.equal(shift('e',null,'ArrowDown'),null);
  assert.equal(catalogMove(all,[...subset,'stale'],'a','e',pinned),null);
  assert.equal(catalogMove(all,subset,'a','a',pinned),null);
});
test('ordering in pin group preserves all other items',()=>{
  assert.deepEqual(catalogMove(all,all,'pin2','pin1',pinned),['pin2','pin1','a','b','c','d','e']);
});
