import test from 'node:test';
import assert from 'node:assert/strict';
import {convertRecoverable, recoveryInbox, readCpuChoice,saveCpuChoice} from '../src/core/transcribe-recovery.js';
const OK={ok:true,execution:{device:'cuda'}}, OOM={issue:'GPU_MEMORY'}, DRIVER={issue:'GPU_RUNTIME'};
const config={id:3,model:'muscriptor',model_size:'large',muscriptor_instruments:'drums,bass',muscriptor_batch:3};
function setup(results){
  const calls=[],repairs=[],prompts=[],prefs=new Map();
  const hooks={
    run:async cfg=>{calls.push(cfg);return results.shift();},
    cancel:()=>false,repair:async k=>{repairs.push(k);return true;},
    store:{getItem:k=>prefs.get(k),setItem:(k,v)=>prefs.set(k,v),removeItem:k=>prefs.delete(k)},
    ask:async p=>{prompts.push(p);return {choice:'skip'};},batch:true,
  };
  return {hooks,calls,repairs,prompts};
}
test('a third-song OOM leaves the original model, selected parts and next-song accelerator intact',async()=>{
  const {hooks,calls,prompts}=setup([OK,OK,OOM,OOM,{ok:true,execution:{device:'cpu'}},OK]);
  for(let id=1;id<=4;id++){
    const res=await convertRecoverable({...config,id},hooks);
    if(id===3){assert.equal(res.execution.device,'cpu');assert.equal(res.execution.fallback,'GPU_MEMORY');}
  }
  assert.deepEqual(calls.map(x=>x.gpu_attempt),['first','first','first','compact','cpu','first']);
  assert.equal(calls[3].muscriptor_batch,1);assert.equal(calls[4].forceSpawn,true);
  assert.equal(calls[5].muscriptor_batch,3);assert.equal(calls[5].device,undefined);
  assert.ok(calls.every(c=>c.model_size==='large'&&c.muscriptor_instruments==='drums,bass'));
  assert.deepEqual(prompts,[]);
});
test('an explicit CPU selection is never retried as a GPU failure',async()=>{
  const {calls,hooks}=setup([DRIVER]);
  await convertRecoverable({...config,device:'cpu'},hooks);
  assert.deepEqual(calls.map(c=>c.gpu_attempt),['cpu']);
});
test('single song consent can be remembered and reset; batch memory errors ignore that preference',async()=>{
  const {hooks,calls}=setup([OOM,OOM,OK,OOM,OOM,OK]);
  let questions=0;hooks.batch=false;
  hooks.ask=async()=>{questions++;return {choice:'cpu',remember:true};};
  await convertRecoverable(config,hooks);await convertRecoverable(config,hooks);
  assert.equal(questions,1);assert.equal(calls.length,6);
  assert.equal(readCpuChoice(hooks.store),'cpu');saveCpuChoice(hooks.store,'');
  assert.equal(readCpuChoice(hooks.store),'');
});
test('repair waits for an explicit decision, then retries; cancellation and non-GPU errors never trigger fallback',async()=>{
  const {hooks,calls,repairs}=setup([DRIVER,DRIVER,OK]);
  hooks.ask=async()=>({choice:'repair'});
  assert.equal((await convertRecoverable(config,hooks)).ok,true);
  assert.deepEqual(repairs,['probe','install']);assert.equal(calls.length,3);
  for(const error of [{canceled:true,issue:'GPU_MEMORY'}, {issue:'IMPORT_FAILED'}, {issue:'INVALID_INPUT'}, {issue:'MODEL_MISSING'}, {issue:'NO_SPACE'}, {issue:'OUTPUT_INVALID'}]){
    const {hooks,calls}=setup([error]);
    assert.equal(await convertRecoverable(config,hooks),error);
    assert.equal(calls.length,1);
  }
});
test('dependency failure keeps queue pending until fixed, resumed or skipped',async()=>{
  const {hooks,calls,prompts}=setup([{issue:'RUNTIME_MISSING'}]);
  const res=await convertRecoverable(config,hooks);
  assert.equal(prompts[0].canCpu,false);assert.equal(res.skipped,true);assert.equal(calls.length,1);
});
test('concurrent worker prompts are isolated; close settles waiters and duplicate probes run once',async()=>{
  const seen=[];
  const inbox=recoveryInbox(item=>seen.push(item?.id||null));
  const a=inbox.ask({id:1}),b=inbox.ask({id:2});
  inbox.reply(1,{choice:'cpu'});inbox.close();
  assert.equal((await a).choice,'cpu');assert.equal((await b).choice,'cancel');assert.equal(seen.at(-1),null);
  let probes=0;
  await Promise.all([1,2].map(()=>inbox.once('probe',()=>++probes)));
  assert.equal(probes,1);
});
