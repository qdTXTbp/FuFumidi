import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {createRangeDecoder,fallbackPlan} from '../../main/audio-ranges.js';
import {createMediaService} from '../../main/audio-media.js';
import {createAudioProbe,inspect,unchanged,fingerprint} from '../../main/audio-probe.js';

const hour=3600,rate=48000;
const long={container:'aiff',codec:'pcm_s24be',sampleRate:rate,bits:24,channels:2,dur:3*hour};
const match=/atrim=start_sample=(\d+):end_sample=(\d+),asetpts=N\/SR\/TB/;
// A sparse, byte-only stand-in for FFmpeg. Never allocate the full timeline.
function fake(total,calls){
  return async (_path,args,{signal,seekSec,max,timeout})=>{
    signal?.throwIfAborted();
    const [,skip,stop]=match.exec(args[args.indexOf('-af')+1]);
    const hz=Number(args[args.indexOf('-ar')+1]);
    const step=Number(args[args.indexOf('-ac')+1])*(args.at(-2)==='s16le'?2:3);
    const first=seekSec*hz+Number(skip),count=Number(stop)-Number(skip);
    calls.push({first,count,seekSec,max});
    assert.equal(args.at(-1),'pipe:1');
    assert.equal(max,count*step);assert.ok(max<=2*1024**2);
    assert.ok(+skip<2*hz);assert.ok(timeout<=10000);
    const bytes=Buffer.alloc(Math.max(0,Math.min(count,total-first))*step);
    if(bytes.length){bytes[0]=0x41;bytes[bytes.length-1]=0x42;}
    return {bytes};
  };
}
async function source(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'fu-ranges-'));
  const file=path.join(dir,'source.aiff');
  await fs.writeFile(file,Buffer.alloc(64),{flag:'wx'});
  t.after(async()=>{await fs.unlink(file);await fs.rmdir(dir);});
  return {...long,...await inspect(file)};
}

test('CUE capacity uses output span, while unsafe long seeks and RIFF overflow stop before touching cache or decoder',async()=>{
  const short=fallbackPlan({...long,duration:long.dur,startSec:1,endSec:2});
  assert.equal(short.span,1);
  assert.equal(short.upper,8*1024**2+Math.ceil(rate*2*3.1));
  assert.ok(!short.wave);
  assert.equal(fallbackPlan({...long,channels:1,bits:16}).wave.bytes,2);
  assert.ok(fallbackPlan({...long,codec:'alac',container:'mov'}).wave);
  const api=createAudioProbe({cacheDir:()=>assert.fail('cache touched'),resolvePython:()=>assert.fail('decoder started')});
  for(const row of [
    {...long,codec:'aac',container:'aac'}, {...long,channels:6},
    {...long,codec:'pcm_bluray',container:'wav'},
    {...long,codec:'alac',container:'mov',codecStart:.02},
    {...long,sampleRate:96000}, {...long,sampleRate:384000},
    {...long,codec:'mp3',container:'mp3',startSec:7200,endSec:7201},
  ])await assert.rejects(api.fallback(row),/AUDIO_LONG/);
  assert.throws(()=>fallbackPlan({...long,startSec:2,endSec:1}),/AUDIO_CUE/);
});

test('a three-hour seekable fallback reports sample-accurate WAV ranges without decoding the intervening hours',async t=>{
  const row=await source(t),calls=[],actual=rate*row.dur+3;
  const open=createRangeDecoder(fake(actual,calls),async r=>assert.ok(unchanged(r,await inspect(r.path))));
  const wave=await open(row,fallbackPlan(row));
  const media=createMediaService();
  const url=media.issue(1,{...row,wave,mime:'audio/wav'},wave.done);
  t.after(()=>media.close());
  const get=(range,method='GET')=>media.handle(new Request(url,{method,headers:range?{range}:{}}));
  const total=44+actual*6;
  assert.ok(total>2**31);assert.equal(wave.duration,actual/rate);
  const head=await get(null,'HEAD');
  assert.equal(head.headers.get('content-length'),String(total));
  const start=await get('bytes=0-43'),header=Buffer.from(await start.arrayBuffer());
  assert.equal(header.toString('ascii',0,4),'RIFF');
  assert.equal(header.readUInt32LE(4),total-8);
  assert.equal(header.readUInt32LE(24),rate);
  assert.equal(header.readUInt16LE(34),24);
  assert.equal(header.readUInt32LE(40),actual*6);
  assert.equal(calls.length,2);
  assert.equal(calls[0].seekSec,row.dur-2);
  assert.equal(calls[1].first,0);
  const boundary=44+calls[1].count*6;
  const cross=await get('bytes='+(boundary-2)+'-'+(boundary+1));
  assert.deepEqual([...new Uint8Array(await cross.arrayBuffer())],[0,0x42,0x41,0]);
  const tail=await get('bytes=-3');
  assert.equal(tail.headers.get('content-range'),'bytes '+(total-3)+'-'+(total-1)+'/'+total);
  assert.deepEqual([...new Uint8Array(await tail.arrayBuffer())],[0,0,0x42]);
  assert.ok(calls.at(-1).seekSec>row.dur-10);
  assert.ok(calls.reduce((n,c)=>n+c.count,0)<rate*30);
  assert.equal((await get('bytes='+total+'-')).status,416);
  await fs.appendFile(row.path,'X');
  assert.equal((await get('bytes=0-43')).status,410);
  media.release(1,url);
  await assert.rejects(wave.read(44,4),/AUDIO_CANCELLED/);
});

test('a late CUE segment starts on its own sample, handles odd mono data and never scans a three-hour prefix',async()=>{
  const calls=[],startSec=3*hour+1/75;
  const row={...long,channels:1,dur:4*hour,startSec,endSec:startSec+48001/rate};
  const open=createRangeDecoder(fake(rate*row.dur,calls),async()=>{});
  const wave=await open(row,fallbackPlan(row));
  assert.equal(calls.length,1);assert.equal(calls[0].first,Math.round(startSec*rate));
  assert.equal(calls[0].count,48001);
  assert.equal(calls[0].seekSec,3*hour-1);
  assert.equal(wave.size,44+48001*3+1);
  assert.equal((await wave.read(0,44)).readUInt32LE(40),48001*3);
  assert.deepEqual([...(await wave.read(wave.size-1,1))],[0]);
  wave.done();
});

test('eight overlapping reads share one block and only eight decoded blocks stay cached',async()=>{
  const calls=[],row={...long,dur:4*hour,channels:1,bits:16};
  const step=8*rate*2;
  const open=createRangeDecoder(fake(row.dur*rate,calls),async()=>{});
  const wave=await open(row,fallbackPlan(row));
  assert.equal(calls.length,2);
  await Promise.all(Array.from({length:8},(_,i)=>wave.read(44+step+i,20)));
  assert.equal(calls.length,3);
  for(let i=2;i<=8;i++)await wave.read(44+i*step,1);
  assert.equal(calls.length,10);
  await wave.read(44,1);
  assert.equal(calls.length,11);
  await assert.rejects(wave.read(wave.size,1),/AUDIO_RANGE/);
  wave.done();
});

test('a truncated probe, an incomplete block and cancellation never become a successful long recording',async()=>{
  const row={...long,codec:'flac',container:'flac'};
  const stop=new AbortController();
  const cancelled=createRangeDecoder(()=>assert.fail('cancelled during source verification'),async()=>stop.abort());
  await assert.rejects(cancelled(row,fallbackPlan(row),stop.signal),e=>e.name==='AbortError');
  const badTail=createRangeDecoder(fake(rate*row.dur-rate,[]),async()=>{});
  await assert.rejects(badTail(row,fallbackPlan(row)),/AUDIO_LONG/);
  const cue={...row,startSec:4000,endSec:4002};
  const short=createRangeDecoder(fake(4001*rate,[]),async()=>{});
  await assert.rejects(short(cue,fallbackPlan(cue)),/AUDIO_INCOMPLETE/);
  const wrongOrigin=createRangeDecoder(async(...args)=>({
    ...await fake(rate*row.dur,[])(...args),stderr:'Could not seek to position 3999.000',
  }),async()=>{});
  await assert.rejects(wrongOrigin(cue,fallbackPlan(cue)),/AUDIO_LONG/);
  const entered=Promise.withResolvers(),gate=Promise.withResolvers();
  let active=0,highest=0;
  const open=createRangeDecoder(async (...args)=>{
    active++;highest=Math.max(highest,active);
    if(active===2)entered.resolve();
    await gate.promise;active--;
    return fake(rate*row.dur,[])(...args);
  },async()=>{});
  const pair=[open(cue,fallbackPlan(cue)),open(cue,fallbackPlan(cue))];
  await entered.promise;
  const controller=new AbortController();
  const third=open(cue,fallbackPlan(cue),controller.signal);
  controller.abort();
  try{await assert.rejects(third,e=>e.name==='AbortError');}
  finally{gate.resolve();}
  for(const wave of await Promise.all(pair))wave.done();
  assert.equal(highest,2);
});

test('cancelling an open-ended range aborts its in-flight decoder and a new seek still works',async t=>{
  const row=await source(t),media=createMediaService();
  let started=Promise.withResolvers(),cancelled=Promise.withResolvers();
  const calls=[],decode=fake(row.dur*rate,calls);
  let stall=false;
  const open=createRangeDecoder(async(...args)=>{
    if(!stall)return decode(...args);
    const {signal}=args[2];
    started.resolve();
    return new Promise((_,reject)=>signal.addEventListener('abort',()=>{
      cancelled.resolve();reject(signal.reason);
    },{once:true}));
  },async()=>{});
  const wave=await open(row,fallbackPlan(row));
  const url=media.issue(2,{...row,mime:'audio/wav',wave},wave.done);
  t.after(()=>media.close());
  stall=true;
  const response=await media.handle(new Request(url,{headers:{range:'bytes=3000000-'}}));
  await started.promise;
  await response.body.cancel();await cancelled.promise;
  stall=false;
  const replacement=await media.handle(new Request(url,{headers:{range:'bytes=-1'}}));
  assert.deepEqual([...new Uint8Array(await replacement.arrayBuffer())],[0x42]);
  stall=true;
  started=Promise.withResolvers();cancelled=Promise.withResolvers();
  const duringClose=await media.handle(new Request(url,{headers:{range:'bytes=6000000-'}}));
  const pending=duringClose.body.getReader().read().catch(()=>null);
  await started.promise;
  media.close(2);await cancelled.promise;
  assert.ok(!(await pending)?.value);
  assert.equal(media.holds(row.path),false);
  assert.equal((await media.handle(new Request(url))).status,404);
  await assert.rejects(wave.read(44,1),/AUDIO_CANCELLED/);
});

test('revoking the WAV lease cancels all queued and active reads, even without a request signal',async()=>{
  const started=Promise.withResolvers(),calls=[];
  const decode=fake(long.dur*rate,calls);
  const open=createRangeDecoder(async(...args)=>{
    if(calls.length<2)return decode(...args);
    const {signal}=args[2];
    started.resolve();
    return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
  },async()=>{});
  const wave=await open(long,fallbackPlan(long));
  const pending=Array.from({length:8},(_,i)=>
    assert.rejects(wave.read(3000000+i,1),e=>e.name==='AbortError'));
  await started.promise;
  wave.done();wave.done();
  await Promise.all(pending);
  await assert.rejects(wave.read(44,1),/AUDIO_CANCELLED/);
});

const {FU_AUDIO_FIXTURES:folder,FU_AUDIO_FFMPEG:exe}=process.env;
test('64 simultaneous opens across different media leases are bounded and released',async t=>{
  const media=createMediaService(),row=await source(t);
  t.after(()=>media.close());
  const tickets=Array.from({length:9},()=>media.issue(1,{...row,mime:'audio/wav'}));
  const request=url=>media.handle(new Request(url,{method:'HEAD'}));
  const batch=Array.from({length:64},(_,i)=>request(tickets[i%8]));
  assert.equal((await request(tickets[8])).status,429);
  assert.ok((await Promise.all(batch)).every(r=>r.status===200));
  assert.equal((await request(tickets[8])).status,200);
});

// A real RIFF file with >3 hours of silence and a few one-sample markers.
// No sequential writing or hashing. Refuse to expand it on a dense volume.
async function sparseWave(t) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'fu-sparse-wave-'));
  const file=path.join(dir,'seek.wav');
  await fs.writeFile(file,'',{flag:'wx'});
  t.after(async()=>{await fs.unlink(file);await fs.rmdir(dir);});
  const windows=process.platform==='win32';
  if(windows){
    const flag=spawnSync('fsutil.exe',['sparse','setflag',file],{windowsHide:true});
    if(flag.status!==0)return null;
  }
  const frames=rate*(3*hour+2)+17,align=6,size=44+align*frames;
  const boundary=Math.floor(2*1024**2/align);
  const positions=[1,boundary-1,boundary,Math.ceil(2**31/align)+123,rate*3*hour,frames-1];
  const markers=[];
  const handle=await fs.open(file,'r+');
  try{
    if(!windows){
      await handle.write(Buffer.alloc(1),0,1,1024**2-1);
      await handle.sync();
      const probe=await handle.stat();
      if(!Number.isSafeInteger(probe.blocks)||probe.blocks*512>128*1024)return null;
      await handle.truncate(0);
    }
    const head=Buffer.alloc(44);
    head.write('RIFF');head.writeUInt32LE(size-8,4);head.write('WAVEfmt ',8);
    head.writeUInt32LE(16,16);head.writeUInt16LE(1,20);head.writeUInt16LE(2,22);
    head.writeUInt32LE(rate,24);head.writeUInt32LE(rate*align,28);
    head.writeUInt16LE(align,32);head.writeUInt16LE(24,34);
    head.write('data',36);head.writeUInt32LE(size-44,40);
    await handle.write(head,0,head.length,0);
    for(const [index,frame] of positions.entries()){
      const bytes=Buffer.alloc(align),at=44+frame*align;
      bytes.writeIntLE(256+index,0,3);bytes.writeIntLE(-256-index,3,3);
      await handle.write(bytes,0,align,at);
      markers.push({at,bytes});
    }
    await handle.sync();
    const stat=await handle.stat();
    assert.equal(stat.size,size);assert.ok(stat.size>2**31);
    let allocated=windows?null:stat.blocks*512;
    if(windows){
      const result=spawnSync('fsutil.exe',['sparse','queryrange',file],{windowsHide:true,encoding:'utf8'});
      const fields=result.stdout?.replaceAll('\0','').match(/0x[0-9a-f]+/ig);
      if(result.status===0&&fields?.length&&fields.length%2===0)
        allocated=fields.reduce((n,x,i)=>n+(i%2?Number(x):0),0);
    }
    if(allocated!=null)assert.ok(allocated<4*1024**2,'unexpected sparse allocation '+allocated);
    t.diagnostic(JSON.stringify({logicalBytes:size,allocatedBytes:allocated,writtenBytes:44+markers.length*align,frames,rate}));
  }finally{await handle.close();}
  return {file,markers,frames};
}

test('sparse 24-bit WAV beyond 2 GiB supports native and forced FFmpeg seeks, revocation and a late CUE',async t=>{
  const fixture=await sparseWave(t);
  if(!fixture){t.skip('Sparse file support not verified on the temporary volume');return;}
  const {file,markers,frames}=fixture;
  const api=createAudioProbe({ffmpeg:exe,cacheDir:()=>assert.fail('no whole-file fallback cache')});
  const row={...await inspect(file),...await api.probe(file)};
  assert.equal(row.dur,frames/rate);assert.equal(row.channels,2);assert.equal(row.bits,24);
  const media=createMediaService();
  async function check(item,points){
    const url=media.issue(7,item,item.done);
    try{
      for(const {at,bytes} of points){
        const range='bytes='+at+'-'+(at+bytes.length-1);
        const response=await media.handle(new Request(url,{headers:{range}}));
        assert.equal(response.status,206);
        assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes,'marker at byte '+at);
      }
    }finally{media.close(7);}
    assert.equal(media.holds(file),false);
    assert.equal((await media.handle(new Request(url))).status,404);
  }
  const random=[markers[5],markers[0],markers[2],markers[3],markers[1],markers[4]];
  await check(row,random);
  await t.test('forced FFmpeg source and a CUE after three hours match raw sample markers',{skip:!exe},async()=>{
    const start=performance.now();
    const item=await api.fallback(row);
    const opened=performance.now();
    assert.equal(item.wave.size,row.size);
    await check(item,random);
    const late=await api.fallback({...row,startSec:3*hour,endSec:3*hour+1});
    assert.equal(late.wave.size,44+rate*6);
    await check(late,[{at:44,bytes:markers[4].bytes}]);
    t.diagnostic(JSON.stringify({openMs:opened-start,allMs:performance.now()-start}));
  });
  await t.test('real FFmpeg stops mid-pipe on rapid seeks and revocation, and overlapping reads reuse one decode',
    {skip:!exe,timeout:30000},async t=>{
      let interrupt=null,running=0,peak=0,jobs=0;
      const abortTimes=[];
      const open=createRangeDecoder(async(file,args,options)=>{
        const pending=interrupt;
        interrupt=null;
        peak=Math.max(peak,++running);jobs++;
        try{
          if(!pending)return await api.processAudio(file,args,options);
          // Interrupt only after the real decoder has delivered PCM. Waiting
          // for processAudio's rejection also waits for the child's close.
          return await api.processAudio(file,args,{...options,onData(chunk){
            if(!chunk.length||pending.start!=null)return;
            pending.start=performance.now();
            pending.cancel();
          }});
        }catch(error){
          if(pending)pending.error=error;
          throw error;
        }finally{
          running--;
          pending?.settled.resolve();
        }
      },async source=>assert.ok(unchanged(source,await inspect(source.path))));
      const wave=await open(row,fallbackPlan(row));
      const url=media.issue(8,{...row,wave,mime:'audio/wav'},wave.done);
      const read=(at,signal)=>media.handle(new Request(url,{signal,headers:{range:'bytes='+at+'-'+(at+5)}}));
      async function cancelRead(at,revoke){
        const control=new AbortController();
        const pending=interrupt={settled:Promise.withResolvers(),cancel:()=>revoke?media.close(8):control.abort()};
        const response=await read(at,control.signal);
        assert.equal(response.status,206);
        const body=response.arrayBuffer().then(bytes=>bytes.byteLength,()=>0);
        await pending.settled.promise;
        assert.ok(pending.start!=null);
        assert.equal(pending.error?.name,'AbortError');
        abortTimes.push(performance.now()-pending.start);
        assert.equal(await body,0);
        assert.equal(running,0);
      }
      try{
        for(const point of [markers[2],markers[4],markers[0]]){
          await cancelRead(markers[3].at,false);
          const replacement=await read(point.at);
          assert.deepEqual(Buffer.from(await replacement.arrayBuffer()),point.bytes);
        }
        const before=jobs;
        const batch=Array.from({length:8},()=>read(markers[3].at));
        assert.equal((await read(markers[3].at)).status,429);
        for(const response of await Promise.all(batch)){
          assert.equal(response.status,206);
          assert.deepEqual(Buffer.from(await response.arrayBuffer()),markers[3].bytes);
        }
        assert.equal(jobs-before,1);
        await cancelRead(1500000044,true);
        assert.equal((await read(44)).status,404);
        assert.equal(media.holds(file),false);
        assert.equal(peak,1);
        t.diagnostic(JSON.stringify({abortToProcessCloseMs:abortTimes,peakDecoders:peak,remaining:running}));
      }finally{media.close(8);}
    });
});

if(folder&&exe)test('FFmpeg seek blocks and unaligned CUE boundaries match sequential local chirp decoding byte for byte',async t=>{
  const manifest=JSON.parse(await fs.readFile(path.resolve(folder,'manifest.json'),'utf8'));
  assert.equal(manifest.generation,'Local test chirps, no recorded music');
  const api=createAudioProbe({ffmpeg:exe});
  const open=createRangeDecoder(api.processAudio,async r=>assert.ok(unchanged(r,await inspect(r.path))));
  const checked=[];
  for(const file of ['pair/pulse.wav','matrix/mono-22k.wav','matrix/pcm.aiff','matrix/core.caf','matrix/lossless.m4a','tags/高解析.flac']){
    const item=manifest.media.find(x=>x.file===file);
    if(!item)continue;
    const stat=await inspect(path.resolve(folder,file));
    assert.equal(await fingerprint(stat.path),item.sha256);
    const row={...stat,...await api.probe(stat.path),startSec:1/75};
    const hz=row.sampleRate,channels=row.channels,bytes=row.bits>0&&row.bits<=16?2:3,align=channels*bytes;
    const first=Math.round(row.startSec*hz),frames=Math.round(row.dur*hz)-first;
    assert.ok(row.dur>9&&row.dur<14,file);
    const fmt=bytes===2?'s16le':'s24le';
    const baseline=await api.processAudio(stat.path,['-map','0:a:0','-vn','-sn','-dn',
      '-ar',String(hz),'-ac',String(channels),'-c:a','pcm_'+fmt,'-f',fmt,'pipe:1'],{max:16*1024**2});
    const expected=baseline.bytes.subarray(first*align);
    const wave=await open(row,{hz,wave:{first,frames,channels,bytes,align}});
    try{
      assert.equal(wave.size,44+expected.length+(expected.length%2),file);
      const step=Math.min(8*hz,Math.floor(2*1024**2/align))*align;
      for(const at of [0,expected.length-83,step-19,Math.floor(hz*1.2)*align+1]){
        const end=Math.min(expected.length,at+8192);
        for(let pos=at;pos<end;){
          const part=await wave.read(44+pos,end-pos);
          assert.ok(part.length>0&&part.equals(expected.subarray(pos,pos+part.length)),file+' at byte '+pos);
          pos+=part.length;
        }
      }
      checked.push(file);
    }finally{wave.done();}
  }
  assert.ok(checked.includes('pair/pulse.wav'));
  t.diagnostic('Checked '+checked.join(', '));
});
