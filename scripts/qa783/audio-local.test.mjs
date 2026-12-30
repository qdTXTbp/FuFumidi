import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {createIndex,importAudio} from '../../main/audio-library.js';
import {createMediaService,byteRange} from '../../main/audio-media.js';
import {inspect,fingerprint,createAudioProbe} from '../../main/audio-probe.js';

test('media cancellation propagates after headers even if only the response is retained', {timeout:5000},async t=>{
  const dir=await scratch(t),file=path.join(dir,'reader.wav');
  await fs.writeFile(file,Buffer.alloc(100));
  const api=createMediaService(),ctl=new AbortController();
  const pending=Promise.withResolvers(),opened=Promise.withResolvers();
  const wave={size:100,read(_offset,_bytes,signal){opened.resolve(signal);return pending.promise;}};
  const url=api.issue(11,{...await inspect(file),mime:'audio/wav',wave});
  try{
    const res=await api.handle(new Request(url,{signal:ctl.signal}));
    assert.equal(res.status,200);
    const body=res.arrayBuffer().then(b=>b.byteLength,()=>0);
    const decoding=await opened.promise;
    // Run this suite with --expose-gc to exercise collection between headers
    // and the first decoded block. No reference to the Request on the caller.
    for(let i=0;i<5;i++){
      await new Promise(resolve=>setImmediate(resolve));
      globalThis.gc?.();
    }
    ctl.abort();
    pending.resolve(Buffer.alloc(100));
    assert.equal(decoding.aborted,true,'the decoder still owns a cancelled read');
    assert.equal(await body,0);
  }finally{pending.resolve(Buffer.alloc(100));api.close(11);}
});

async function scratch(t) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'fu-media-'));
  t.after(async()=>{if(path.dirname(dir)===path.resolve(os.tmpdir()) && path.basename(dir).startsWith('fu-media-'))
    await fs.rm(dir,{recursive:true,force:true,maxRetries:4});});
  return dir;
}
test('bounded single-range requests: inclusive bytes, suffixes, overshoot, zero and invalid input',()=>{
  assert.deepEqual(byteRange(null,10),{status:200,start:0,end:9});
  assert.deepEqual(byteRange('bytes=2-',10),{status:206,start:2,end:9});
  assert.deepEqual(byteRange('bytes=-2',10),{status:206,start:8,end:9});
  assert.deepEqual(byteRange('bytes=3-20',10),{status:206,start:3,end:9});
  for(const input of ['bytes=-0','bytes=', 'bytes=-','bytes=8-7','bytes=12-','bytes=1-2,4-8','items=0-2'])assert.equal(byteRange(input,10),null,input);
});
test('stream tickets do not disclose paths, tolerate seek/HEAD and expire on close or replacement',async t=>{
  const dir=await scratch(t),file=path.join(dir,'定位.wav');
  await fs.writeFile(file,'abcdefghijklmnopqrst');
  const api=createMediaService(),ticket=api.issue(1,{...await inspect(file),mime:'audio/wav'});
  assert.equal(ticket.includes('.wav'),false);
  const request=(url,range,method='GET')=>api.handle(new Request(url,{method,headers:range?{range}:{}}));
  const head=await request(ticket,null,'HEAD');assert.equal(head.headers.get('content-length'),'20');assert.equal(head.body,null);
  const part=await request(ticket,'bytes=2-6');assert.equal(part.status,206);
  assert.equal(part.headers.get('content-range'),'bytes 2-6/20');assert.equal(await part.text(),'cdefg');
  assert.equal(await (await request(ticket,'bytes=-4')).text(),'qrst');
  assert.equal((await request(ticket,'bytes=20-')).status,416);
  assert.equal((await request(ticket,undefined,'POST')).status,405);
  assert.equal((await request(ticket+'/../../secret')).status,404);
  api.release(2,ticket);assert.equal(await (await request(ticket)).text(),'abcdefghijklmnopqrst');
  await fs.writeFile(file,'other');assert.equal((await request(ticket)).status,410);
  api.close(1);assert.equal((await request(ticket)).status,404);
});
test('a sparse source larger than 4 GiB can seek directly to the tail and cancel immediately',async t=>{
  const dir=await scratch(t),file=path.join(dir,'long.flac');
  // Avoid allocating a large Windows file on volumes without sparse-file support.
  await fs.writeFile(file,'',{flag:'wx'});
  if(process.platform==='win32'){
    const flag=spawnSync('fsutil.exe',['sparse','setflag',file],{windowsHide:true});
    if(flag.status!==0){t.skip('This volume cannot create a sparse test file');return;}
  }
  const f=await fs.open(file,'r+');await f.write('tail',2**32);await f.close();
  const api=createMediaService(),url=api.issue(34,{...await inspect(file),mime:'audio/flac'});
  const res=await api.handle(new Request(url,{headers:{Range:'bytes=4294967296-'}}));
  assert.equal(await res.text(),'tail');
  const all=await api.handle(new Request(url));await all.body.cancel();api.close();
});
test('range readers count pending opens, release malformed requests and leave other tickets usable',async t=>{
  const dir=await scratch(t),file=path.join(dir,'ranges.wav');
  await fs.writeFile(file,Buffer.alloc(1024*1024));
  const api=createMediaService(),source={...await inspect(file),mime:'audio/wav'};
  const first=api.issue(1,source),other=api.issue(2,source);
  const get=(url,range)=>api.handle(new Request(url,{headers:{Range:range}}));
  try{
    for(let i=0;i<10;i++)assert.equal((await get(first,'bytes=8000000-')).status,416);
    const pending=Array.from({length:8},()=>get(first,'bytes=0-'));
    assert.equal((await get(first,'bytes=8-')).status,429);
    const streams=await Promise.all(pending);
    assert.ok(streams.every(r=>r.status===206));
    const tail=await get(other,'bytes=-4');
    assert.equal(tail.status,206);
    assert.equal((await tail.arrayBuffer()).byteLength,4);
    await Promise.all(streams.map(r=>r.body.cancel()));
    // A cancelled read closes its descriptor asynchronously.
    let retry;
    for(let i=0;i<100;i++){
      retry=await get(first,'bytes=-4');
      if(retry.status!==429)break;
      await new Promise(r=>setTimeout(r,5));
    }
    assert.equal(retry.status,206);
    assert.equal((await retry.arrayBuffer()).byteLength,4);
  }finally{api.close();}
});
test('cold cache writers cannot reserve the same free space, and waiting requests are cancellable',async t=>{
  const dir=await scratch(t),file=path.join(dir,'source.wav');
  await fs.writeFile(file,Buffer.alloc(32));
  const row={...await inspect(file),sampleRate:48000,channels:2,dur:5,fp:'first'};
  const api=createAudioProbe({cacheDir:()=>dir});
  const entered=Promise.withResolvers(),gate=Promise.withResolvers(),queued=Promise.withResolvers();
  const lstat=fs.lstat;
  let checks=0,waiting=false;
  t.mock.method(fs,'statfs',async()=>{
    if(++checks===1){entered.resolve();await gate.promise;}
    return {bsize:1,bavail:0};
  });
  t.mock.method(fs,'lstat',async(p,...args)=>{
    try{return await lstat(p,...args);}
    finally{if(waiting&&typeof p==='string'&&p.endsWith('.flac'))queued.resolve();}
  });
  const first=assert.rejects(api.fallback(row),/AUDIO_SPACE/);
  await entered.promise;
  const control=new AbortController();
  waiting=true;
  const second=assert.rejects(api.fallback({...row,fp:'second'},control.signal),e=>e.name==='AbortError');
  try{
    await queued.promise;
    await new Promise(setImmediate);
    control.abort();
    await second;
    assert.equal(checks,1);
  }finally{gate.resolve();}
  await first;
  await assert.rejects(api.fallback({...row,fp:'third'}),/AUDIO_SPACE/);
  assert.equal(checks,2);
  await assert.rejects(api.fallback({...row,fp:'over-limit',dur:10800,sampleRate:192000}),/AUDIO_LONG/);
  assert.deepEqual(await fs.readdir(dir),['source.wav']);
});
test('local index protects files, handles mixed lists, incremental retry, duplicate versions, relocation and restart',async t=>{
  let db;
  t.after(()=>db?.close());
  const dir=await scratch(t),music=path.join(dir,'音频'),folder=path.join(dir,'副本');
  await fs.mkdir(music);await fs.mkdir(folder);
  const a=path.join(music,'版本.wav'),b=path.join(music,'另存.wav'),newFile=path.join(music,'移动.wav');
  const content=Buffer.alloc(128,57);
  await fs.writeFile(a,content);await fs.copyFile(a,b);
  let calls=0;
  const probe={probe:async()=>{calls++;return {dur:12,mime:'audio/wav',title:'same',lyrics:'syllable'};}};
  const config={directory:path.join(dir,'db'),probe};
  db=createIndex(config);
  const first=await db.add(a),id=first.row.id;
  assert.equal((await db.add(a)).duplicate,true);assert.equal(calls,1);
  assert.equal((await db.add(b)).row.id,id);assert.equal(calls,1);
  const split=await db.add(a,{startSec:2,endSec:5});
  assert.notEqual(split.row.id,id);assert.equal(split.row.duration,3);
  const before=await fingerprint(a);
  db.updateLabels(id,{title:'override',path:'illegal',fp:'unsafe',tags:'测试'});
  db.close();db=createIndex(config);
  assert.equal(db.page().rows[0].title,'override');assert.equal(db.get(id).path,a);assert.equal(db.get(id).fp,before);
  await fs.rename(a,newFile);
  assert.equal((await db.usable(id)).path,b);
  await fs.writeFile(a,Buffer.alloc(130,7));
  await assert.rejects(db.add(a,{replaceId:id}),/CHANGED/);
  const other=await db.add(a);assert.notEqual(other.row.id,id);
  assert.equal((await db.add(newFile,{replaceId:id})).row.title,'override');
  assert.equal((await db.usable(id)).path,newFile);
  const copy=await db.add(newFile,{folder});
  assert.equal(path.dirname(copy.row.path),folder);assert.equal(await fingerprint(copy.row.path),before);
  db.hide(id);assert.throws(()=>db.get(id),/MISSING/);
  assert.equal(await fingerprint(newFile),before);assert.equal(await fingerprint(copy.row.path),before);
  assert.equal((await db.add(newFile)).row.id,id);
  const cue=path.join(music,'list.cue');
  await fs.writeFile(cue,'FILE "移动.wav" WAVE\n  TRACK 01 AUDIO\n    INDEX 01 00:00:00\n  TRACK 02 AUDIO\n    INDEX 01 00:03:15');
  const controller=new AbortController();
  const batches=[];
  const result=await importAudio(db,[cue],{signal:controller.signal,emit:p=>batches.push(p)});
  assert.equal(result.lists[0].songIds.length,2);assert.equal(batches[0].rows[0].duration,3.2);
  controller.abort();assert.equal((await importAudio(db,[music],{signal:controller.signal,emit:()=>{}})).cancelled,true);
});
if(process.env.FU_AUDIO_FIXTURES && process.env.FU_AUDIO_FFMPEG) {
  test('verified fixture matrix, covers, packet duration, real lossless fallbacks and invalid input rejection',async t=>{
    const folder=process.env.FU_AUDIO_FIXTURES,dir=await scratch(t);
    const data=JSON.parse(await fs.readFile(path.join(folder,'manifest.json'),'utf8'));
    assert.equal(data.generation,'Local test chirps, no recorded music');
    const api=createAudioProbe({ffmpeg:process.env.FU_AUDIO_FFMPEG,cacheDir:()=>dir});
    const nativeCandidates=new Set(),losslessFallbacks=new Set();
    for(const r of data.media){
      const source=await inspect(path.resolve(folder,r.file)),row=await api.probe(source.path);
      assert.equal(row.codec,r.codec);assert.equal(row.sampleRate,r.sampleRateHz);assert.equal(row.channels,r.channels);
      assert.equal(row.embedded,r.hasCover);if(row.embedded)assert.match(await api.art(source.path),/^data:image\/jpeg;base64,/);
      if(row.container==='aac')assert.ok(Math.abs(row.dur-r.decoderDurationMs/1000)<0.03);
      (row.mime?nativeCandidates:losslessFallbacks).add(row.container+'/'+row.codec);
      if(!row.mime){
        const result=await api.fallback({...source,...row,fp:r.sha256});
        assert.equal((await api.probe(result.path)).codec,'flac');
        await api.trim(0);await fs.access(result.path);result.done();
        await api.trim(0);await assert.rejects(fs.access(result.path));
      }
    }
    const bad=data.sidecars.filter(x=>x.file.startsWith('bad/'));
    for(const r of bad)await assert.rejects(api.probe(path.resolve(folder,r.file)));
    t.diagnostic(JSON.stringify({probed:data.media.length,rejected:bad.length,
      nativeCandidates:[...nativeCandidates].sort(),losslessFallbacks:[...losslessFallbacks].sort()}));
  });
}
