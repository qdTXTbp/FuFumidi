import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import {createRequire} from 'node:module';
import {setActivePinia,createPinia} from 'pinia';
import {useFormatStore} from '../src/stores/format.js';
import {initialParams,groupOptions,paramsFor,validateQueue,transferTypes} from '../src/core/format-model.js';
import {sendConversion,takeConversion,stageBlob} from '../src/core/format-handoff.js';
const {publish,grants,identify,cleanStem}=createRequire(import.meta.url)('../../main/format.js');
const temporary=async(t)=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'ff-format-test-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  return dir;
};
test('multi-file publication never overwrites an existing volume, validates every relative file',async t=>{
  const dir=await temporary(t);
  const stage=path.join(dir,'stage');await fs.mkdir(stage);
  const parts=[1,2,3].map(x=>({name:'result.zip.00'+x,suffix:'',sha256:'a'.repeat(64),size:4}));
  for(const f of parts)await fs.writeFile(path.join(stage,f.name),'test');
  await fs.writeFile(path.join(dir,'文稿.zip.002'),'existing');
  const skipped=await publish(stage,dir,'文稿',parts,'zip','skip');
  assert(skipped.skipped);
  const result=await publish(stage,dir,'文稿',parts,'zip','number');
  assert.deepEqual(result.files.map(f=>f.name),['文稿 (2).zip.001','文稿 (2).zip.002','文稿 (2).zip.003']);
  assert.equal(await fs.readFile(path.join(dir,'文稿.zip.002'),'utf8'),'existing');
  await assert.rejects(publish(stage,dir,'x',[{...parts[0],name:'../fake.zip'}],'zip','number'));
  assert.equal(cleanStem('first.zip.001'),'first');
  assert.equal(cleanStem('nul.zip'),'output');
});
test('file and directory grants are isolated, bounded to a source and expire when source changes',async t=>{
  const dir=await temporary(t), file=path.join(dir,'input.png');
  await fs.writeFile(file,'1');
  const first=grants(), second=grants(), token=first.add(await identify(file));
  // Windows hosted runners can expose a short 8.3 alias in os.tmpdir().
  assert.equal((await first.use(token.id)).path,await fs.realpath(file));
  await assert.rejects(second.use(token.id));
  await assert.rejects(first.use(token.id,true));
  await fs.appendFile(file,'2');
  await assert.rejects(first.use(token.id),/changed/);
  first.clear();await assert.rejects(first.use(token.id),/expired/);
});
test('job queue continues after errors, retries only failed formats, releases event listeners',async t=>{
  const before=globalThis.window;
  t.after(()=>{if(before===undefined)delete globalThis.window;else globalThis.window=before;});
  const runs=[];let listeners=0;
  const formats={
    choose:async()=>({ok:true,files:[{name:'A',id:'1',path:'/a'},{name:'B',id:'2',path:'/b'}]}),
    inspect:async()=>({ok:true,info:{kind:'audio',formats:['wav','mp3']}}),
    folder:async()=>({ok:true,folder:{id:'out'}}),
    onProgress:()=>{listeners++;return ()=>listeners--;},
    run:async r=>{
      runs.push(r.ids[0]+r.format);
      return runs.length===1?{ok:false,error:'space'}:{ok:true,files:[{name:'out.'+r.format}]};
    },
  };
  globalThis.window={fuBridge:{formats}};
  setActivePinia(createPinia());
  const q=useFormatStore();await q.add();
  q.toggleFormat(q.active,'mp3');
  await q.run();
  assert.deepEqual(runs,['1wav','1mp3','2wav']);
  assert.deepEqual(q.rows.map(x=>x.status),['error','done']);
  await q.run(q.rows[0],true);
  assert.deepEqual(runs,['1wav','1mp3','2wav','1wav']);
  assert.equal(q.rows[0].outputs.length,2);
  assert.equal(listeners,0);
});
test('group order, stream copy and lossless/split requests remain independent',()=>{
  const v={info:{kind:'video',formats:['mp4','webm','gif','mp3'],duration:140,audio:[{}]},formats:['gif'],params:initialParams()};
  assert.equal(validateQueue(v),'gifRange');
  v.params.end=30;v.params.copy=true;
  assert.equal(validateQueue(v),'');
  assert.deepEqual(groupOptions([v,{info:{kind:'subtitle'}}]).subtitle,['mp4','webm']);
  assert(!groupOptions([{info:{kind:'subtitle'}},v]).subtitle);
  assert.equal(paramsFor(v,'mp4').end,0);
  assert.equal(paramsFor(v,'mp3').end,30);
  assert.equal(paramsFor(v,'mp4','mux').operation,'mux');
  assert.equal(paramsFor(v,'wav','join').end,0);
  assert.deepEqual(transferTypes({name:'preview.exe'}),[]);
});
test('hand-offs are one-shot and bounded to the chosen output',async()=>{
  sendConversion('transcribe',['p']);
  assert.equal(takeConversion('score'),null);
  assert.deepEqual(takeConversion('transcribe'),['p']);
  assert.equal(takeConversion('transcribe'),null);
  const blob=await stageBlob({media:async()=>({ok:true,bytes:new Uint8Array([1,2]),size:4})},{name:'clip.webm',size:4});
  assert.equal(blob.size,4);
  assert.equal(blob.type,'video/webm');
  await assert.rejects(stageBlob({}, {name:'large.mp4',size:257*1024*1024}));
});
