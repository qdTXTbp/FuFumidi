'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {relay}=require('../main/inference-log');
const {createTaskCenter}=require('../main/taskcenter');
const {gpuBudget}=require('../main/runtime-budget');

test('log bursts keep bounded IPC and deliver the latest progress and final diagnostic',()=>{
  const calls=[];
  const q=relay({isDestroyed:()=>false,webContents:{send:(_,message)=>calls.push(message)}},'batch1',()=>123);
  for(let n=0;n<5000;n++){
    q.push('###PROG '+JSON.stringify({completed:n}));
    q.push('message'+n);
  }
  q.flush();
  assert.equal(calls.length,5);
  assert.ok(calls[4].lines.length<=66);
  assert.ok(calls[4].lines.includes('message4999'));
  assert.match(calls[4].lines.at(-1),/4999/);
  assert.ok(calls.every(c=>c.id==='batch1'));
});

test('heavy work reserves inference until release and cannot starve a shared job',async()=>{
  const center=createTaskCenter();
  const a=center.requestInference('transcribe',undefined,true);
  const b=center.requestInference('transcribe');
  assert.ok(await a.ready);
  assert.ok(b.queued);
  a.release();
  assert.ok(await b.ready);
  b.release();
  assert.equal(gpuBudget({total:12199,free:6750},4,123).gpuSharedLimit,1);
  assert.equal(gpuBudget({total:12199,free:2200},4,123).pressure,'critical');
});
