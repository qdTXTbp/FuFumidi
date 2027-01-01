'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {batchJobs,createWindow}=require('../main/download-window');
test('small configs scheduled first, exact duplicates coalesced without changing indices',()=>{
  const item={dest:'model.bin',urls:['https://unit.invalid/m'],resumeKey:'e'.repeat(64)};
  assert.deepEqual(batchJobs([item,{dest:'config.json'},{...item}]).map(j=>j.indices),[[1],[0,2]]);
  for(const patch of [{resumeKey:'new'}, {headers:{Authorization:'other'}}, {ctrl:{}}, {urls:['https://other.invalid/']}]){
    assert.throws(()=>batchJobs([item,{...item,...patch}]),/不同下载请求/);
  }
});
test('write stalls, long first byte, reduced throughput and throttling affect only the source and expire',()=>{
  let t=0;
  const w=createWindow(()=>t), good={firstByte:10,elapsed:1000,bytes:8*1024**2,writeMs:12};
  w.observe('a',good);
  w.observe('a',{...good,elapsed:4000});
  assert.equal(w.limit('a',8),4);
  w.observe('a',{...good,writeMs:850});
  assert.equal(w.limit('a',8),3);
  w.observe('b',{...good,elapsed:4000,bytes:512*1024,firstByte:3300});
  assert.equal(w.limit('b',8),4);
  w.observe('a',{error:Error('HTTP 429')});
  assert.equal(w.limit('a',8),1);
  assert.equal(w.limit('other',8),8);
  t=121000;
  assert.equal(w.limit('a',8),8);
});
