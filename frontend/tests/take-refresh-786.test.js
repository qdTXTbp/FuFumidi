import {test} from 'node:test';
import assert from 'node:assert/strict';
import {arrangedDocument,generateTakes} from '../src/core/creation/takes.js';
import {appendTake} from '../src/core/media-library/midi-versions.js';
import {voiceDifference,adoptVoice} from '../src/core/creation/review.js';
import {dettatoSettings,readDettatoSettings,saveRun} from '../src/core/native-dettato.js';
import {convertRecoverable} from '../src/core/transcribe-recovery.js';

const track=(id,program)=>({id,program,ch:4,events:[],ccs:[],notes:[0,1,2,3].map(i=>({
  id:'n'+i,midi:60+2*i,start:500*i+24,end:500*i+307,vel:88,
}))});
const document=program=>({tpb:500,tempos:[{tick:0,us:500000}],meters:[{tick:0,num:4,den:4}],tracks:[track('a',program)],source:{model:'muscriptor'}});
test('append does not change the active take or an edited sibling and is idempotent',()=>{
  const original={fp:'p'},arranged={bytes:new Uint8Array([2]),fp:'b',step:4,strength:80};
  const spec={id:'song',taskId:'job',primary:'performance',primaryFp:'p',original,arranged};
  const row=appendTake(null,spec);
  row.active='arranged';
  row.takes.arranged.edited=true;
  const next=appendTake(row,spec);
  assert.equal(next.active,'arranged');
  assert.equal(next.takes.arranged.edited,true);
  assert.deepEqual(next.takes.arranged_2,arranged);
  assert.deepEqual(appendTake(next,spec),next);
  assert.throws(()=>appendTake(next,{...spec,taskId:'other'}));
});
test('regional arrangement leaves unselected parts, edge notes and pedal events alone',()=>{
  const base=document(12);base.tracks.push(track('b',20));
  base.tracks[0].ccs=[{cc:64,tick:1010,cv:127}];
  const next=arrangedDocument(base,{arrangement_strength:100},{trackId:'a',region:{start:400,end:1600}});
  assert.deepEqual(base.tracks[1],next.tracks[1]);
  assert.deepEqual(next.tracks[0].notes.map(n=>n.start),[24,500,1024,1524]);
  assert.deepEqual(next.tracks[0].ccs,base.tracks[0].ccs);
});
test('partial range, bank selection and duplicated candidates never change the instrument',()=>{
  const a=document(24),b=document(0);
  const align={region:{from:0,to:1.5,start:0,end:1500},trackId:'a'};
  const diff=()=>voiceDifference(a,b,align,'a',{matched:3,f1:1});
  assert.equal(diff().partial,true);
  assert.throws(()=>adoptVoice(a,b,align,'a'));
  align.region={from:0,to:2,start:0,end:2000};
  a.tracks[0].ccs=[{cc:32,cv:3,tick:0}];
  assert.equal(diff().specialBank,true);
  assert.throws(()=>adoptVoice(a,b,align,'a'));
  a.tracks[0].ccs=[];
  b.tracks.push(track('b',41));
  assert.equal(diff().ambiguous,true);
  assert.throws(()=>adoptVoice(a,b,align,'a'));
});
test('replaced baseline aborts without overwriting an editable local version',async()=>{
  const item={delivery:{sourceDigest:'previous'},out:'take.mid'};
  await assert.rejects(generateTakes({item,checked:{checkedMidi:{bytes:new Uint8Array([3])}},cfg:{},bridge:{}}),/已被替换/);
});
test('Vulkan presets and receipts are isolated from stock Python inference',async()=>{
  const config={model:'dettato',...dettatoSettings('vulkan','f32','1')};
  assert.deepEqual(readDettatoSettings(config),{program:'vulkan',precision:'f32',index:'1'});
  const records=[];
  saveRun(config,{dettato_native:'exe',dettato_f32:'gguf'},()=>{throw Error('python');},id=>records.push(id),{device:'vulkan'});
  assert.deepEqual(records,['exe','gguf']);
  const used=[];
  const result=await convertRecoverable(config,{run:async job=>{
    used.push(job.dettato_native);
    return job.dettato_native==='cpu'?{ok:true}:{issue:'GPU_RUNTIME'};
  },cancel:()=>false,ask:async r=>({choice:r.vulkan?'cpu':'cancel'}),repair:()=>{throw Error('CUDA');}});
  assert.equal(result.ok,true);
  assert.deepEqual(used,['vulkan:1','vulkan:1','cpu']);
});
