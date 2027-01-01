// No application profile, real GPU, FFmpeg process, or downloaded assets needed.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {setImmediate as tick} from 'node:timers/promises';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Paths from '../../main/paths.js';
import {createTaskCenter} from '../../main/taskcenter.js';
import {registerVideoIpc} from '../../main/video.js';
import {createVideoSpaceBudget,diskFree,gpuBudget} from '../../main/runtime-budget.js';
import {taskResources} from '../../frontend/src/core/task-resources.js';

const MiB=1024**2;
test('a restarted queue cannot dispatch against an earlier in-flight GPU sample',async()=>{
  const reads=[];
  const center=createTaskCenter({readGpu:()=>new Promise(resolve=>reads.push(resolve))});
  const first=center.requestInference('transcribe');
  await first.ready;
  first.release();
  const next=Array.from({length:4},()=>center.requestInference('transcribe'));
  try {
    assert.equal(reads.length,1,'no overlapping GPU queries');
    reads[0]({total:12288,free:12288});
    await tick();
    assert.deepEqual(next.map(x=>x.queued),[false,true,true,true]);
    assert.equal(reads.length,2);
    reads[1]({total:12288,free:7750});
    await tick();
    assert.deepEqual(next.map(x=>x.queued),[false,false,true,true]);
  } finally {next.forEach(x=>x.release());}
});

test('the fallback admission cap is integral, even with a fractional setting',async()=>{
  const center=createTaskCenter({maxSharedInference:1.5});
  const a=center.requestInference('transcribe'),b=center.requestInference('transcribe');
  try {assert.equal(b.queued,true);} finally {a.release();b.release();}
});

test('a queue waking from sleep or a clock rollback cannot reuse a pre-sleep admission',async()=>{
  for (const jump of [60_000,-1800]) {
    let now=60_000;
    const reads=[];
    const center=createTaskCenter({now:()=>now,readGpu:()=>new Promise(resolve=>reads.push(resolve))});
    const a=center.requestInference('transcribe');
    reads[0]({total:12288,free:12288});
    await tick();
    now+=jump;
    const b=center.requestInference('transcribe');
    try {
      assert.equal(b.queued,true);
      assert.equal(reads.length,2);
      reads[1]({total:12288,free:1376});
      await tick();
      assert.ok(b.queued);
      a.release();
      assert.equal(await b.ready,true);
    } finally { a.release();b.release(); }
  }
});

test('a driver reply spanning standby must be resampled without admitting pending work',async()=>{
  let now=100;
  const reads=[];
  const center=createTaskCenter({now:()=>now,readGpu:()=>new Promise(resolve=>reads.push(resolve))});
  const a=center.requestInference('transcribe'),b=center.requestInference('transcribe');
  try {
    now+=3_600_000;
    reads[0]({total:12288,free:12288});
    await tick();
    assert.ok(b.queued);
    assert.equal(reads.length,2);
    reads[1]({total:12288,free:7750});
    assert.equal(await b.ready,true);
  } finally { a.release();b.release(); }
});

test('disk observations reject invalid counters before multiplying them',()=>{
  for(const [bsize,bavail] of [[-1,-1],[0,380],[.5,400],[512,-1],[512,NaN]]) {
    assert.equal(diskFree('.', {statfsSync:()=>({bsize,bavail})}),null);
  }
});

test('task drawer reads one live resource snapshot and hides unsupported or stale samples',()=>{
  const sample=(free,at)=>({status:'running',resources:{
    ...gpuBudget({total:12288,free},4,at),activeInference:1,queuedInference:2,
  }});
  const old=sample(12288,5000),critical=sample(768,10000);
  assert.equal(taskResources([],10000),null);
  assert.equal(taskResources([{},old,critical],26000),null);
  assert.equal(taskResources([{...critical,status:'done'}],10000),null);
  assert.equal(taskResources([critical],0),null);
  const invalid=sample(12288,11000);
  invalid.resources.gpuFreeMiB=13000;
  const data=taskResources([invalid,critical,old,critical],10500);
  assert.deepEqual(data,{...critical.resources,freeRatio:1/16,reserveRatio:2560/12288});
  assert.equal(data.pressure,'critical');
  assert.equal(data.queuedInference,2);
  assert.equal(taskResources([sample(2600,14000)],14500).pressure,'low');
});

test('task center snapshots track genuine queue changes and clear when work stops',async()=>{
  const center=createTaskCenter({now:()=>4520,readGpu:()=>({total:12288,free:1800})});
  const job=center.register({kind:'transcribe'});
  const a=center.requestInference('transcribe'),b=center.requestInference('cover');
  await tick();
  let reading=taskResources(center.list(),4700);
  assert.equal(reading.gpuFreeMiB,1800);
  assert.equal(reading.activeInference,1);
  assert.equal(reading.queuedInference,1);
  assert.ok(b.cancelWaiting());
  a.release();
  reading=taskResources(center.list(),4700);
  assert.equal(reading.queuedInference,0);
  assert.equal(reading.activeInference,0);
  job.done();
  assert.equal(taskResources(center.list(),4700),null);
});

function isolated(t,extra={}) {
  const root=fs.realpathSync.native(os.tmpdir());
  const base=fs.mkdtempSync(path.join(root,'fu-concurrent-'));
  const original=Paths.tempDir;
  Paths.tempDir=()=>base;
  const app=new EventEmitter(),sender=new EventEmitter(),handlers={};
  const space={available:256*MiB};
  const io={...fs,statfsSync:()=>({bsize:1,bavail:space.available})};
  const api=registerVideoIpc({ipcMain:{handle:(name,fn)=>{handlers[name]=fn;}},app,path,fs:io,
    runEngineInline:async()=>{throw Error('mux must not run');},...extra});
  t.after(()=>{
    app.emit('before-quit');
    Paths.tempDir=original;
    assert.equal(path.dirname(fs.realpathSync.native(base)),root);
    assert.match(path.basename(base),/^fu-concurrent-[\w-]{6}$/);
    fs.rmSync(base,{recursive:true,force:true,maxRetries:3});
  });
  const call=(method,opts={})=>handlers['video:export'+method]({sender},opts);
  const begin=(bytes,container='h264')=>call('Begin',{estimatedBytes:bytes,container});
  const append=(row,length)=>call('Write',{id:row.id,data:Buffer.alloc(length)});
  const end=(row,opts={})=>call('End',{id:row.id,targetPath:path.join(base,row.id+'.mp4'),...opts});
  return {space,io,base,api,call,begin,append,end};
}

test('reservations share one volume and release on abort. Written bytes are not charged twice',t=>{
  const {begin,space,append,call,api}=isolated(t);
  const a=begin(96*MiB);
  assert.ok(a.ok);
  assert.equal(begin(33*MiB).code,'NO_SPACE');
  assert.equal(append(a,MiB).bytes,MiB);
  space.available-=MiB;
  const b=begin(32*MiB);
  assert.ok(b.ok);
  assert.ok(call('Abort',{id:a.id}).ok);
  space.available+=MiB;
  assert.ok(begin(96*MiB).ok);
  assert.equal(begin(1).code,'NO_SPACE');
  assert.ok(api.busy());
});

test('an older stream cannot use cached headroom consumed by a new task',t=>{
  const {begin,append,space}=isolated(t);
  const a=begin(0);
  assert.ok(append(a,128).ok);
  space.available-=128;
  const b=begin(128*MiB-128);
  assert.ok(b.ok);
  assert.equal(append(a,256).code,'NO_SPACE');
  assert.ok(append(b,256).ok);
});

test('a paused writer checks external disk pressure again even for a tiny next chunk',t=>{
  const {begin,append,space,api}=isolated(t);
  t.mock.timers.enable({apis:['Date'],now:1_800_000_000_000});
  const stream=begin(2*MiB);
  assert.ok(append(stream,256).ok);
  space.available=127*MiB;
  t.mock.timers.tick(1500);
  assert.equal(append(stream,16).code,'NO_SPACE');
  assert.equal(api.busy(),false);
  assert.equal(fs.existsSync(stream.path),false);
  space.available=256*MiB;
  assert.ok(begin(128*MiB).ok,'failed writer released its reservation');
});

test('actual statfs and volume identity agree for separate cache and export folders',t=>{
  const {base}=isolated(t);
  const cache=path.join(base,'缓存'),target=path.join(base,'目的 · 1');
  fs.mkdirSync(cache);fs.mkdirSync(target);
  const before=diskFree(cache);
  assert.ok(Number.isSafeInteger(before)&&before>=0);
  assert.throws(()=>createVideoSpaceBudget()(target,Number.MAX_SAFE_INTEGER),{code:'NO_SPACE'});
  // Keep device discovery real, but freeze only the counters to avoid
  // asserting that other processes haven't changed free space meantime.
  const snapshot=fs.statfsSync(target);
  const reserve=createVideoSpaceBudget({...fs,statfsSync:()=>snapshot});
  const free=diskFree(target,{statfsSync:()=>snapshot});
  if (free>128*MiB) {
    const request=free-128*MiB;
    const a=reserve(cache,request);
    assert.throws(()=>reserve(target,1),{code:'NO_SPACE'});
    a.release();
    reserve(target,request).release();
  }
  const after=diskFree(target);
  assert.ok(Number.isSafeInteger(after)&&after>=0);
  assert.deepEqual(fs.readdirSync(target),[]);
  t.diagnostic(JSON.stringify({before,after,allocatedBytes:0}));
});

test('an overestimate is released before mux. Pending WAV and output space still count',async t=>{
  const {begin,append,end,api,space,call}=isolated(t);
  const a=begin(96*MiB);
  assert.ok(append(a,1024).ok);
  const b=begin(32*MiB);
  space.available=160*MiB+512;
  assert.equal((await end(a,{audio:Buffer.alloc(1024)})).code,'NO_SPACE');
  assert.ok(call('Abort',{id:b.id}).ok);
  assert.equal(api.busy(),false);
  const c=begin(32*MiB);
  assert.ok(append(c,1024).ok);
  assert.match((await end(c)).error,/mux must not run/);
  assert.equal(api.busy(),false);
});

test('WebM and MJPEG transcoding must check pending video output space',async t=>{
  const {begin,append,end,space}=isolated(t);
  for(const type of ['webm','mjpeg']) {
    space.available=200*MiB;
    const a=begin(0,type);
    assert.ok(append(a,1024).ok);
    space.available=128*MiB;
    assert.equal((await end(a)).code,'NO_SPACE');
  }
});

test('a mux in a different folder on the same volume remains reserved until cancellation',async t=>{
  let start;
  const running=new Promise(resolve=>{start=resolve;});
  const {begin,append,end,space,call}=isolated(t,{runEngineInline:async(_source,_gpu,_ctx,signal)=>{
    start();
    await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
    signal.throwIfAborted();
  }});
  const a=begin(96*MiB);
  assert.ok(append(a,2048).ok);
  space.available=128*MiB+4096;
  const result=end(a);
  try {
    assert.equal(await Promise.race([running,result]),undefined,'expected mux to start');
    assert.equal(begin(3000).code,'NO_SPACE');
    assert.ok(begin(2048).ok);
  } finally {
    assert.ok(call('Abort',{id:a.id}).ok);
    assert.ok((await result).canceled);
  }
  assert.ok(begin(2048).ok);
});

test('target space is independent when the cache and output are on separate volumes',async t=>{
  const {io,base,begin,append,end}=isolated(t);
  io.statSync=folder=>({dev:folder===base?2:1});
  const a=begin(0);
  assert.ok(append(a,2048).ok);
  assert.ok(begin(128*MiB).ok);
  assert.match((await end(a)).error,/mux must not run/);
});

test('a failed file creation or short write returns its entire reservation',t=>{
  const {io,begin,append}=isolated(t);
  io.openSync=()=>{throw Object.assign(Error('full'),{code:'ENOSPC'});};
  assert.equal(begin(128*MiB).code,'NO_SPACE');
  io.openSync=fs.openSync;
  const a=begin(128*MiB);
  assert.ok(a.ok);
  io.writeSync=()=>0;
  assert.equal(append(a,256).ok,false);
  assert.ok(begin(128*MiB).ok);
});

test('an in-flight audio sidecar is charged during open and released after abort',async t=>{
  let resume;
  const gate=new Promise(resolve=>{resume=resolve;});
  const {io,api,begin,append,end,call}=isolated(t);
  io.promises={...fs.promises,async open(...args){await gate;return fs.promises.open(...args);}};
  const a=begin(0);
  assert.ok(append(a,64).ok);
  const result=end(a,{audio:Buffer.alloc(1024)});
  await tick();
  try { assert.equal(begin(128*MiB).code,'NO_SPACE'); }
  finally {
    assert.ok(call('Abort',{id:a.id}).ok);
    resume();
    assert.ok((await result).canceled);
  }
  assert.equal(api.busy(),false);
  assert.ok(begin(128*MiB).ok);
});

test('a replaced WAV sidecar is neither muxed nor unlinked',async t=>{
  let replacement;
  const {base,api,begin,append,end}=isolated(t,{getAudioLibrary:()=>({probe:{getExe(){
    const dir=path.join(base,'fufumidi-video');
    replacement=path.join(dir,fs.readdirSync(dir).find(item=>item.endsWith('.wav')));
    fs.renameSync(replacement,path.join(base,'original.wav'));
    fs.writeFileSync(replacement,'preserve');
  }}})});
  const a=begin(0);
  assert.ok(append(a,64).ok);
  const result=await end(a,{audio:Buffer.alloc(8)});
  assert.ok(fs.existsSync(replacement),'preserve the unrelated file');
  assert.equal(fs.readFileSync(replacement,'utf8'),'preserve');
  assert.equal(result.error,'视频缓存已变更');
  assert.equal(api.busy(),false);
});

test('the encoded source is rechecked after awaiting the file dialog or executable',async t=>{
  const {base,begin,append,end}=isolated(t,{getAudioLibrary:()=>({probe:{getExe(){
    fs.renameSync(a.path,path.join(base,'original.h264'));
    fs.writeFileSync(a.path,'preserve');
  }}})});
  const a=begin(0);
  assert.ok(append(a,8).ok);
  const result=await end(a);
  assert.equal(fs.readFileSync(a.path,'utf8'),'preserve');
  assert.equal(result.error,'视频缓存已变更');
});

test('space lost during decoder lookup stops mux before FFmpeg starts',async t=>{
  let starts=0;
  const {space,begin,append,end,api,base}=isolated(t,{
    getAudioLibrary:()=>({probe:{getExe(){space.available=128*MiB;}}}),
    runEngineInline:async()=>{starts++;throw Error('unexpected mux');},
  });
  const a=begin(0);
  assert.ok(append(a,1024).ok);
  assert.equal((await end(a)).code,'NO_SPACE');
  assert.equal(starts,0);
  assert.equal(api.busy(),false);
  assert.deepEqual(fs.readdirSync(base),['fufumidi-video']);
  space.available=256*MiB;
  assert.ok(begin(128*MiB).ok);
});

const muxArgs=code=>JSON.parse(code.match(/\[ff\] \+ (.+), capture_output=True/)[1]);

test('a file already occupying the chosen or random staging name never reaches FFmpeg',async t=>{
  let collision,starts=0;
  const {io,base,begin,append,end}=isolated(t,{runEngineInline:async()=>{
    starts++;throw Error('unexpected mux');
  }});
  const targetPath=path.join(base,'occupied.mp4');
  fs.writeFileSync(targetPath,'keep');
  const a=begin(0);
  assert.ok(append(a,64).ok);
  assert.equal((await end(a,{targetPath})).code,'FILE_EXISTS');
  assert.equal(fs.readFileSync(targetPath,'utf8'),'keep');
  const b=begin(0);
  assert.ok(append(b,64).ok);
  io.openSync=(file,...rest)=>{
    if (file.endsWith('.mp4')) {
      collision=file;
      fs.writeFileSync(file,'not owned',{flag:'wx'});
    }
    return fs.openSync(file,...rest);
  };
  assert.equal((await end(b)).code,'FILE_EXISTS');
  assert.equal(starts,0);
  assert.equal(fs.readFileSync(collision,'utf8'),'not owned');
});

for(const mode of ['failure','cancel','success']) {
  test('a replaced staging MP4 is never cleaned or published after '+mode,async t=>{
    let replacement;
    const {base,begin,append,end,call,api}=isolated(t,{
      parsePyJson:JSON.parse,
      runEngineInline:async code=>{
        replacement=muxArgs(code).at(-1);
        fs.writeFileSync(replacement,'job output');
        fs.renameSync(replacement,path.join(base,'original.mp4'));
        fs.writeFileSync(replacement,'preserve');
        if (mode==='failure') throw Error('mux failed');
        if (mode==='cancel') call('Abort',{id:a.id});
        return {out:'{"ok":true}'};
      },
    });
    const a=begin(0);
    assert.ok(append(a,64).ok);
    const result=await end(a);
    if (mode==='success') assert.equal(result.error,'视频缓存已变更');
    if (mode==='cancel') assert.equal(result.canceled,true);
    if (mode==='failure') assert.equal(result.error,'mux failed');
    assert.equal(fs.readFileSync(replacement,'utf8'),'preserve');
    assert.equal(fs.existsSync(path.join(base,a.id+'.mp4')),false);
    assert.equal(api.busy(),false);
  });
}

test('plain MIDI cannot replace a destination claimed during mux, including copy fallback',
  {skip:!process.env.FU_AUDIO_FFMPEG},async t=>{
    const run=(...args)=>execFileSync(process.env.FU_AUDIO_FFMPEG,args,{windowsHide:true,timeout:15000});
    const bytes=run('-v','error','-f','lavfi','-i','color=c=black:s=160x90:r=30','-an','-threads','1',
      '-frames:v','12','-c:v','libx264','-bf','0','-f','h264','pipe:1');
    let target,claim=true;
    const {base,io,space,begin,call,end}=isolated(t,{
      parsePyJson:JSON.parse,
      runEngineInline:async code=>{
        run(...muxArgs(code));
        if(claim)fs.writeFileSync(target,'claimed while muxing',{flag:'wx'});
        return {out:'{"ok":true}'};
      },
    });
    for (const kind of ['link','copy','low','ok']) {
      target=path.join(base,kind+'.mp4');
      claim=kind==='link'||kind==='copy';
      space.available=256*MiB;
      if(kind!=='link')io.promises={...fs.promises,async link(){
        if(kind==='low')space.available=128*MiB;
        throw Object.assign(Error('unsupported'),{code:'ENOTSUP'});
      }};
      const a=begin(bytes.length);
      assert.ok(call('Write',{id:a.id,data:bytes}).ok);
      const result=await end(a,{targetPath:target,duration:.4,fps:30});
      if(claim) {
        assert.equal(result.code,'FILE_EXISTS');
        assert.equal(fs.readFileSync(target,'utf8'),'claimed while muxing');
      } else if(kind==='low') {
        assert.equal(result.code,'NO_SPACE');
        assert.equal(fs.existsSync(target),false);
      } else {
        assert.ok(result.ok,result.error);
        assert.equal(fs.statSync(target).size,result.bytes);
      }
      assert.ok(!fs.readdirSync(base).some(x=>x.startsWith('.')));
    }
  });
