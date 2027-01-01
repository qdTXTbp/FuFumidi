const test=require('node:test');
const assert=require('node:assert/strict');
const {safeStages,describe,installMetrics}=require('../main/task-metrics');
test('time actual installation phases only, include errors and strip arbitrary content',()=>{
  let clock=2;
  const m=installMetrics(()=>clock);
  m.progress({phase:'verify'}); clock+=3;
  m.progress({phase:'download'}); clock+=15;
  m.progress({received:145}); clock+=2;
  m.progress({phase:'verify'});clock+=5;
  assert.deepEqual(m.finish(false),[{name:'verify',ms:8,ok:false},{name:'download',ms:17,ok:true}]);
  const rows=[{name:'infer',device:'cuda',ms:10.7,path:'private-key'},{name:'__proto__',ms:2},
    {name:'load',device:'private-key',ms:1},{name:'private-key',ms:1}];
  assert.equal(safeStages(rows).length,2);
  assert.doesNotMatch(JSON.stringify(safeStages(rows))+describe(rows),/private-key|proto/);
});

test('native Vulkan timings keep the actual backend without adapter or private path',()=>{
  const rows=[{name:'infer',ms:7.7,device:'vulkan',adapter:'private',source:'private'}];
  assert.deepEqual(safeStages(rows),[{name:'infer',ms:8,device:'vulkan',ok:true}]);
  assert.match(describe(rows),/VULKAN 8 ms/);
});
