import test from 'node:test';
import assert from 'node:assert/strict';
import { modelBytes, modelStatus, progressAfter, visibleModels } from '../src/core/resource-models.js';

const items=[
  { id:'first', name:'Model 10', arch:'Piano', size:11, use:'弱音', exists:true, downloadBytes:9 },
  { id:'two', name:'Model 2', arch:'DiffSinger', downloadBytes:45, size:4, repo:'openvpi', needsRepair:true },
  { id:'three', name:'Model 1', arch:'Piano', downloadable:false },
  { id:'four', name:'Model 7', note:'外部', external:true },
];
const filter = opts => visibleModels(items, {}, {query:'',state:'all',...opts}).map(m=>m.id);

test('model filters include source, intersect search terms, preserve catalog order',()=>{
  assert.deepEqual(filter({arch:'Piano',query:'  弱音  Piano '}),['first']);
  assert.deepEqual(filter({query:'openVPI 2',state:'repair'}),['two']);
  assert.deepEqual(filter({state:'external'}),['four']);
  assert.deepEqual(filter({state:'missing'}),['three']);
  assert.deepEqual(filter({sort:'name'}),['three','two','four','first']);
  assert.deepEqual(filter({sort:'size'}),['two','first','three','four']);
  assert.deepEqual(filter({}),['first','two','three','four']);
  assert.deepEqual(items.map(modelBytes),[11,45,0,0]);
});
test('progress treats retries and cancellations as distinct transfers',()=>{
  const init=progressAfter(undefined,{percent:34.6,total:200,speed:110});
  assert.equal(init.percent,35);
  assert.equal(modelStatus(items[1],init),'active');
  const stopped=progressAfter(init,{canceled:true});
  assert.equal(stopped.active,false);
  const next=progressAfter(stopped,{percent:-20});
  assert.equal(next.canceled,false);
  assert.equal(next.percent,0);
  assert.equal(next.total,200);
  const failed=progressAfter(next,{error:'invalid'});
  assert.equal(modelStatus(items[0],failed),'repair');
  const final=progressAfter(failed,{done:true,percent:101.3});
  assert.equal(final.speed,0);
  assert.equal(final.error,'');
  assert.equal(final.percent,100);
  assert.equal(modelStatus(items[0],final),'installed');
  assert.equal(progressAfter(init,{active:false}).active,false);
});
test('active download filter combines background tasks in multiple model families',()=>{
  const progress={first:{active:true},two:{active:false},three:{active:true}};
  const visible=visibleModels(items,progress,{query:'',state:'active'});
  assert.deepEqual(visible,[items[0],items[2]]);
});
