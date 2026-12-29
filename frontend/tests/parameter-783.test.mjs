import {test} from 'node:test';
import assert from 'node:assert/strict';
import {numericRange,sliderAxis,wheelTicks} from '../src/core/parameter.js';

test('empty drafts and malformed numbers never wipe a value',()=>{
  const r=numericRange({min:-1,max:1,step:.05});
  for (const t of [' ','','-','1e',undefined,null,NaN,Infinity])assert.equal(r.parse(t,-.6),-.6);
  assert.equal(r.parse('-.63'),-.65);
  assert.equal(r.parse('-.625'),-.6);
  assert.equal(r.parse('15.5'),1);
});
test('integer, fractional, offset and exponential steps remain on the native grid',()=>{
  for(const [min,max,step]of [[.15,.88,.2],[-12,12,.5],[.001,.1,1e-5],[5,5,1],[30,1,1],[150,1500,50]]){
    const r=numericRange({min,max,step});
    for(let i=-1;i<=r.ticks+1;i++){
      const v=r.at(i);
      assert.ok(v>=r.lo&&v<=r.hi);
      assert.equal(r.parse(String(v)),v);
    }
  }
  assert.equal(numericRange({min:.15,max:.88,step:.2}).parse('1'),.75);
});
test('inverse vertical EQ and horizontal sliders share bounds, including the thumb radius',()=>{
  const b={top:20,left:100,width:116,height:216};
  const x=sliderAxis(b,false,false),y=sliderAxis(b,true,true);
  for(const ratio of [0,.5,1]){
    const e={clientX:108+ratio*100,clientY:228-ratio*200};
    assert.equal(x.ratio(e),ratio);
    assert.equal(y.ratio(e),ratio);
  }
  assert.equal(y.unit,-.005);
  assert.equal(x.hit,.08);
});
test('a high-resolution scroll accumulates only in its current direction',()=>{
  let s=wheelTicks(-12,0);
  assert.equal(s.steps,0);
  s=wheelTicks(26,0,s.rest);assert.deepEqual(s,{steps:0,rest:-26});
  assert.deepEqual(wheelTicks(25,0,s.rest),{steps:-1,rest:0});
  assert.equal(wheelTicks(-120,0).steps,1);
  assert.equal(wheelTicks(1,1).steps,-1);
});
