// Isolated files and injected samples. Never poll a real GPU or touch app data.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {setImmediate as tick} from 'node:timers/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Paths from '../../main/paths.js';
import {gpuBudget, diskFree} from '../../main/runtime-budget.js';
import {createTaskCenter} from '../../main/taskcenter.js';
import {registerVideoIpc} from '../../main/video.js';
import {createMaintenance,sweep} from '../../main/storage-maintenance.js';

const MiB=1024**2, DAY=86400000;
const sample=free=>({total:12288,free});

function sandbox(t) {
  const root=fs.realpathSync.native(os.tmpdir());
  const folder=fs.mkdtempSync(path.join(root,'fu-budget-'));
  t.after(()=>{
    assert.equal(path.dirname(fs.realpathSync.native(folder)),root);
    assert.match(path.basename(folder),/^fu-budget-[\w-]{6}$/);
    fs.rmSync(folder,{recursive:true,force:true,maxRetries:3});
  });
  return folder;
}

test('GPU policy scales for 12 GiB with reserve, clamps and ignores unreliable samples',()=>{
  assert.deepEqual(gpuBudget(sample(12288),4,50),{sampledAt:50,gpuFreeMiB:12288,gpuTotalMiB:12288,
    gpuReserveMiB:1536,pressure:'normal',gpuSharedLimit:4});
  assert.equal(gpuBudget(sample(12288),2).gpuSharedLimit,2);
  assert.equal(gpuBudget(sample(6750),4).gpuSharedLimit,2);
  assert.equal(gpuBudget(sample(2048),4).pressure,'low');
  assert.equal(gpuBudget(sample(1536),4).pressure,'critical');
  assert.equal(gpuBudget(sample(0),4).gpuSharedLimit,1);
  for(const s of [undefined,{},sample(99999),sample(-1),sample('1024'),sample(NaN)])assert.equal(gpuBudget(s,4),null);
  assert.equal(diskFree(null,{statfsSync(){throw Error('not available');}}),null);
});

test('sampling starts with eligible work. FIFO respects the measured share, exclusive jobs and cancellation',async()=>{
  let calls=0,resolve;
  const center=createTaskCenter({now:()=>700,readGpu(){calls++;return new Promise(r=>{resolve=r;});}});
  const download=center.register({kind:'download'});
  assert.equal(calls,0);
  const task=center.register({kind:'transcribe'});
  const [a,b,c,train,later]=['transcribe','transcribe','transcribe','dsStudio','transcribe'].map(center.requestInference);
  assert.equal(calls,1);
  assert.equal(await a.ready,true);
  assert.ok(b.queued);
  assert.equal(task.snapshot().resources,undefined);
  resolve(sample(6750));
  await tick();
  assert.equal(await b.ready,true);
  assert.ok(c.queued);
  assert.deepEqual(task.snapshot().resources,{...gpuBudget(sample(6750),4,700),activeInference:2,queuedInference:3});
  assert.equal(download.snapshot().resources,undefined);
  a.release();
  assert.equal(await c.ready,true);
  b.release();
  assert.ok(train.queued && later.queued);
  c.release();
  assert.equal(await train.ready,true);
  assert.ok(later.queued);
  assert.ok(later.cancelWaiting());
  assert.equal(await later.ready,false);
  train.release();
  assert.equal(task.snapshot().resources.activeInference,0);
  task.done();
  assert.equal(task.snapshot().resources,undefined);
  assert.equal(calls,1);
  const exportTask=center.register({kind:'export'});
  assert.equal(calls,2);
  exportTask.done();
  resolve(sample(1000));
  await tick();
  assert.equal(exportTask.snapshot().resources,undefined);
  download.done();
});

test('unavailable or failed driver restores original four shared admissions',async()=>{
  for(const readGpu of [()=>null,async()=>{throw Error('driver');}]) {
    const center=createTaskCenter({readGpu});
    const task=center.register({kind:'transcribe'});
    const slots=Array.from({length:5},()=>center.requestInference('transcribe'));
    await tick();
    assert.deepEqual(slots.map(s=>s.queued),[false,false,false,false,true]);
    assert.equal(task.snapshot().resources,undefined);
    slots.forEach(s=>s.release());
    task.done();
  }
});

function video(t,extra={}) {
  const base=sandbox(t), previous=Paths.tempDir;
  Paths.tempDir=()=>base;
  t.after(()=>{Paths.tempDir=previous;});
  const main=new EventEmitter(),owner=new EventEmitter();
  const handlers=new Map(),center=createTaskCenter();
  const free={input:2048,output:2048};
  const io={...fs,statfsSync(folder){
    return {bsize:MiB,bavail:folder===base?free.output:free.input};
  }};
  const api=registerVideoIpc({ipcMain:{handle:(name,fn)=>handlers.set(name,fn)},app:main,
    path,fs:io,taskCenter:center,runEngineInline:async()=>assert.fail('no mux expected'),...extra});
  const call=(method,opts={},sender=owner)=>handlers.get('video:export'+method)({sender},opts);
  const dir=path.join(base,'fufumidi-video');
  return {base,call,center,api,main,owner,free,dir};
}

test('fifth stream cannot evict live exports. Owner, cancel, navigation and quit clean up only their streams',async t=>{
  const {call,api,center,owner,main,dir}=video(t);
  const rows=Array.from({length:4},()=>call('Begin',{estimatedBytes:1000}));
  assert.equal(call('Begin').ok,false);
  assert.equal(center.size(),4);
  assert.ok(api.busy());
  const [a,b]=rows;
  const foreign=new EventEmitter();
  const write={id:a.id,data:new Uint8Array(400)};
  assert.equal(call('Abort',{id:a.id},foreign).ok,false);
  assert.equal(call('Write',write,foreign).ok,false);
  assert.equal((await call('End',{id:a.id},foreign)).ok,false);
  assert.equal(call('Write',write).bytes,400);
  assert.equal(center.get(a.id).progress,.36);
  assert.equal(center.get(a.id).title,'MP4');
  assert.ok(center.cancel(a.id).ok);
  assert.ok(call('Write',write).canceled);
  assert.ok((await call('End',{id:a.id})).canceled);
  assert.ok(!fs.existsSync(a.path) && fs.existsSync(b.path));
  const other=call('Begin',{},foreign);
  owner.emit('did-navigate');
  assert.ok(rows.every(s=>!fs.existsSync(s.path)));
  assert.ok(fs.existsSync(other.path));
  assert.ok(api.busy());
  main.emit('before-quit');
  assert.equal(api.busy(),false);
  assert.ok(center.list().every(item=>item.status==='canceled'));
  assert.deepEqual(fs.readdirSync(dir),[]);
});

test('low temporary or destination space never publishes, leaves input or user files intact',async t=>{
  const {call,center,base,dir,free,api}=video(t);
  free.input=200;
  assert.equal(call('Begin',{estimatedBytes:128*MiB}).code,'NO_SPACE');
  assert.equal(center.size(),0);
  const a=call('Begin');
  free.input=100;
  assert.equal(call('Write',{id:a.id,data:Buffer.alloc(128)}).code,'NO_SPACE');
  assert.equal(center.get(a.id).error,'NO_SPACE');
  free.input=512;
  const b=call('Begin');
  const target=path.join(base,'existing.mp4');
  fs.writeFileSync(target,'do not replace');
  call('Write',{id:b.id,data:Buffer.alloc(128)});
  free.output=128;
  const result=await call('End',{id:b.id,targetPath:target,duration:30,fps:60,audio:Buffer.alloc(128)});
  assert.equal(result.code,'NO_SPACE');
  assert.equal(center.get(b.id).status,'error');
  assert.equal(fs.readFileSync(target,'utf8'),'do not replace');
  assert.deepEqual(fs.readdirSync(dir),[]);
  assert.equal(api.busy(),false);
});

test('cancel during mux via task center holds temporary stream until process closes',async t=>{
  let started,close;
  const launched=new Promise(resolve=>{started=resolve;});
  const {call,center,api,dir,base}=video(t,{runEngineInline:async(_code,_gpu,_site,signal)=>{
    started(signal);
    await new Promise(resolve=>{close=resolve;});
    signal.throwIfAborted();
  }});
  const row=call('Begin');
  call('Write',{id:row.id,data:Buffer.alloc(64)});
  const result=call('End',{id:row.id,targetPath:path.join(base,'movie.mp4')});
  const signal=await launched;
  assert.ok(center.cancel(row.id).ok);
  assert.ok(signal.aborted);
  assert.ok(api.busy() && fs.existsSync(row.path));
  close();
  assert.ok((await result).canceled);
  assert.equal(center.get(row.id).status,'canceled');
  assert.equal(api.busy(),false);
  assert.deepEqual(fs.readdirSync(dir),[]);
});

test('disk pressure during a long transcode stops the encoder and reports NO_SPACE, not user cancellation',
  {timeout:5000},async t=>{
    const {call,center,api,dir,base,free}=video(t,{runEngineInline:async(_code,_gpu,_site,signal)=>{
      free.output=64;
      await new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error('not stopped')),3000);
        signal.addEventListener('abort',()=>{clearTimeout(timer);resolve();},{once:true});
      });
      return {out:'{}'};
    }});
    const row=call('Begin',{container:'webm'});
    call('Write',{id:row.id,data:Buffer.alloc(64)});
    const targetPath=path.join(base,'movie.mp4');
    const result=await call('End',{id:row.id,targetPath});
    assert.equal(result.code,'NO_SPACE');
    assert.equal(center.get(row.id).status,'error');
    assert.equal(api.busy(),false);
    assert.equal(fs.existsSync(targetPath),false);
    assert.deepEqual(fs.readdirSync(dir),[]);
  });

test('changed export input is not muxed or unlinked, and stale non-job filenames survive',async t=>{
  const {call,base,dir}=video(t);
  const row=call('Begin');
  call('Write',{id:row.id,data:Buffer.alloc(64)});
  // Keep the old inode live so it cannot be reassigned when creating the replacement.
  fs.linkSync(row.path,path.join(base,'other-file'));
  fs.unlinkSync(row.path);
  fs.writeFileSync(row.path,'replacement');
  const targetPath=path.join(base,'movie.mp4');
  const result=await call('End',{id:row.id,targetPath});
  assert.equal(result.error,'视频缓存已变更');
  assert.equal(fs.readFileSync(row.path,'utf8'),'replacement');
  const other=path.join(dir,'vacation.webm');
  fs.writeFileSync(other,'user');
  const stale=new Date(Date.now()-30*DAY);
  fs.utimesSync(other,stale,stale);
  const next=call('Begin');
  assert.ok(next.ok);
  call('Abort',{id:next.id});
  assert.ok(fs.existsSync(other));
});

test('committing tasks reject late cancellation and hold the final status',()=>{
  const center=createTaskCenter();
  const job=center.register({kind:'export',cancelable:true});
  job.beginCommit();
  assert.equal(center.cancel(job.id).ok,false);
  job.done({bytes:500});
  assert.equal(job.snapshot().status,'done');
});

test('clean only expired, owned IPC envelopes. Protect checkpoints, recordings, links and update free-space observations',async t=>{
  const parent=sandbox(t),root=path.join(parent,'data'),stateDir=path.join(parent,'settings');
  const now=Date.now()+7*DAY,started=now-1000;
  function envelope(id,opts={}) {
    const dir=path.join(root,'temp','ds-studio-'+id);
    fs.mkdirSync(dir,{recursive:true});
    const marker=path.join(dir,'cancel'),file=path.join(dir,'request.json');
    fs.writeFileSync(file,JSON.stringify({action:'train',cancelFile:marker,...opts}));
    fs.writeFileSync(marker,'');
    return {dir,marker,file};
  }
  const stale=envelope('abc123'),foreign=envelope('abc124',{cancelFile:'elsewhere'}),wrong=envelope('abc125',{action:'other'});
  const recent=envelope('abc126'),linked=envelope('abc127'),withData=envelope('abc128');
  fs.utimesSync(recent.file,new Date(now),new Date(now));
  fs.linkSync(linked.file,path.join(parent,'sibling'));
  const unknown=path.join(withData.dir,'voice.wav');
  fs.writeFileSync(unknown,'source');
  const userVideo=path.join(root,'temp','fufumidi-video','vacation.webm');
  fs.mkdirSync(path.dirname(userVideo),{recursive:true});
  fs.writeFileSync(userVideo,'user');
  const saved=path.join(root,'workspace','checkpoints','model.ckpt');
  fs.mkdirSync(path.dirname(saved),{recursive:true});
  fs.writeFileSync(saved,'retained');
  const args={root:()=>root,stateDir,now:()=>now,started,busy:()=>false};
  const result=await createMaintenance(args).run(true);
  assert.ok(result.ok);
  assert.equal(result.last.files,4);
  assert.ok(Number.isSafeInteger(result.last.freeBeforeBytes));
  assert.ok(Number.isSafeInteger(result.last.freeAfterBytes));
  assert.deepEqual(createMaintenance(args).status().last,result.last);
  assert.ok(!fs.existsSync(stale.dir));
  assert.ok(!fs.existsSync(withData.file));
  for(const f of [foreign,wrong,recent,linked])assert.ok(fs.existsSync(f.file)&&fs.existsSync(f.marker));
  assert.equal(fs.readFileSync(saved,'utf8'),'retained');
  assert.equal(fs.readFileSync(userVideo,'utf8'),'user');
  assert.equal(fs.readFileSync(unknown,'utf8'),'source');
  const changed=envelope('abc129');
  await sweep({root,now,started,beforeRemove(file){if(file===changed.file)fs.appendFileSync(file,'\n');}});
  assert.ok(fs.existsSync(changed.file));
});
