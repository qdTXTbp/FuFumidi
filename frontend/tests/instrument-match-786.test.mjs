import {test} from 'node:test';
import assert from 'node:assert/strict';
import {instrumentPairs} from '../src/core/creation/instrument-match.js';

const track = (id, pitches, attrs={},shift=0,step=.17) => ({
  id, ch:0, name:'Piano', program:0,
  notes:pitches.map((midi,i)=>({midi,start:shift+i*step,end:shift+i*step+.15})),
  ...attrs,
});
const opt={firstSec:x=>x,secondSec:x=>x,region:{from:0,to:5}};
test('reordered polyphony uses time, pitch and duration, never a shared program or name',()=>{
  const a=track('a',[60,61,62,63]), b=track('b',[75,76,77,78]);
  const c=track('c',[75,76,77,78]), d=track('d',[60,61,62,63],{program:40});
  const pair=instrumentPairs([a,b],[c,d],opt);
  assert.equal(pair.get('a').source,d);
  assert.equal(pair.get('b').source,c);
  assert.equal(pair.get('a').margin,1);
  assert.equal(pair.get('a').ambiguous,false);
  assert.equal(pair.get('a').wholeTrack,true);
});

test('near a former rounding boundary and at a separate clip clock, retriggers remain distinct',()=>{
  const a=track('a',[60,60,60,60],{},1.049,.025);
  const b=track('b',[60,60,60,60],{},.051,.025);
  const src=structuredClone(a);
  for(const n of b.notes){n.start*=2;n.end*=2;}
  const match=instrumentPairs([a],[b],{...opt,offset:1,secondSec:x=>x/2}).get('a');
  assert.equal(match.matched,4);
  assert.ok(match.overlap>.96);
  assert.equal(match.f1,1);
  assert.deepEqual(a,src);
});

test('same pitches in simultaneous voices are ambiguous and cannot be reused',()=>{
  const parts=['a','b','c','d'].map(id=>track(id,[50,50,50]));
  const pairs=instrumentPairs(parts.slice(0,2),parts.slice(2),opt);
  assert.equal(pairs.size,2);
  assert.equal(new Set([...pairs.values()].map(x=>x.source)).size,2);
  assert.ok([...pairs.values()].every(x=>x.ambiguous && !x.margin));
  assert.equal(instrumentPairs(parts.slice(0,2),parts.slice(3),opt).size,1);
});

test('no note match on same pitch percussion, carried notes or non-overlapping source',()=>{
  const a=track('a',[38,38,38]), b=track('b',[38,38,38],{ch:9});
  assert.equal(instrumentPairs([a],[b],opt).size,0);
  b.ch=0;
  for(const n of b.notes)n.carried=true;
  assert.equal(instrumentPairs([a],[b],opt).size,0);
  assert.equal(instrumentPairs([a],[track('c',[38,38,38],{},2)],opt).size,0);
});

test('region excludes outside notes and short overlap cannot serve as evidence',()=>{
  const a=track('a',[60,63,68,90,100],{},0,1);
  const b=track('b',[60,63,68],{},0,1);
  for(const n of b.notes)n.end=n.start+.01;
  const m=instrumentPairs([a],[b],{...opt,region:{from:0,to:3}}).get('a');
  assert.equal(m.wholeTrack,false);
  assert.equal(m.ambiguous,true);
  assert.equal(m.f1,1);
  assert.ok(m.overlap<.1);
});

test('one-to-one assignment avoids the greedy collision of a partially combined source',()=>{
  const a=track('a',[61,62,63,64,65,66]), b=track('b',[72,73,74,75,76,77]);
  const x=track('x',[]), y=track('y',[61,62,63]);
  x.notes=a.notes.concat(b.notes.slice(0,4));
  const pairs=instrumentPairs([a,b],[x,y],opt);
  assert.equal(pairs.get('a').source,y);
  assert.equal(pairs.get('b').source,x);
  assert.ok(pairs.get('a').ambiguous);
});

test('large track counts retain only mutually supported pairings',()=>{
  const targets=Array.from({length:128},(_,p)=>track('a'+p,[p,p,p]));
  const candidates=targets.map((x,p)=>track('b'+p,[p,p,p])).reverse();
  const pairs=instrumentPairs(targets,candidates,opt);
  assert.equal(pairs.size,128);
  assert.ok([...pairs.values()].every(x=>x.matched===3&&!x.ambiguous));
});
