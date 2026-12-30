// Real local SQLite pages and media protocol. Never point at the installed
// profile. Optional benchmarks reuse the hidden large-library QA's own
// generated index and sparse pulse. No Electron or network service required.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createIndex} from '../../main/audio-library.js';
import {probeWave} from '../../main/audio-wave-info.js';
import {createMediaService} from '../../main/audio-media.js';
import {inspect} from '../../main/audio-probe.js';

const probe={probe:probeWave};
const dbFiles=['tracks-v1.sqlite','tracks-v1.sqlite-wal','tracks-v1.sqlite-shm'];
const ms=n=>+n.toFixed(3);
const mb=n=>+(n/1048576).toFixed(2);
function workspace(t) {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'qa-audio-cold-'));
  let db;
  const close=()=>{db?.close();db=null;};
  t.after(()=>{
    close();
    for(const name of dbFiles)fs.rmSync(path.join(directory,name),{force:true});
    fs.rmdirSync(directory);
  });
  return {directory,open(){close();db=createIndex({directory,probe});return db;},close};
}
function range(url,offset,count,signal) {
  return new Request(url,{headers:{Range:'bytes='+offset+'-'+(offset+count-1)},signal});
}
function pulse(amplitude){
  const b=Buffer.alloc(4044);
  b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);
  b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);
  b.writeUInt32LE(8000,24);b.writeUInt32LE(16000,28);b.writeUInt16LE(2,32);
  b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(b.length-44,40);
  b.writeInt16LE(amplitude,240);
  return b;
}

test('simulate a missing removable volume, replace a same-name source, then restore and relocate across cold opens',async t=>{
  const box=workspace(t),media=createMediaService(),root=box.directory;
  const volume=path.join(root,'可移除卷'),parked=path.join(root,'暂离');
  const name='脉冲 空格.wav',other='改名.wav';
  const file=path.join(volume,name),renamed=path.join(volume,other);
  fs.mkdirSync(volume);
  try{
    fs.writeFileSync(file,pulse(50),{flag:'wx'});
    let db=box.open();
    const id=(await db.add(file)).row.id;
    db.updateLabels(id,{title:'仅索引',tags:'收藏,备份'});
    const url=media.issue(1,await db.usable(id));
    const request=()=>media.handle(range(url,240,2));
    assert.equal(Buffer.from(await (await request()).arrayBuffer()).readInt16LE(0),50);
    fs.renameSync(volume,parked);
    db=box.open();
    assert.equal((await request()).status,404);
    await assert.rejects(db.usable(id),/AUDIO_RELOCATE/);
    assert.equal(db.page().rows[0].title,'仅索引');
    fs.mkdirSync(volume);
    fs.writeFileSync(file,pulse(200),{flag:'wx'});
    assert.equal((await request()).status,410);
    await assert.rejects(db.usable(id),/AUDIO_RELOCATE/);
    await assert.rejects(db.add(file,{replaceId:id}),/AUDIO_CHANGED/);
    const newId=(await db.add(file)).row.id;
    assert.notEqual(newId,id);
    fs.renameSync(path.join(parked,name),renamed);
    const relink=await db.add(renamed,{replaceId:id});
    assert.equal(relink.row.id,id);
    assert.equal((await request()).status,410);
    db=box.open();
    const recovered=await db.usable(id);
    assert.equal(recovered.path,renamed);
    const row=db.page().rows.find(r=>r.id===id);
    assert.equal(row.tags,'收藏,备份');assert.equal(row.title,'仅索引');
    assert.equal((await db.usable(newId)).path,file);
    assert.deepEqual(fs.readFileSync(file),pulse(200));
    assert.deepEqual(fs.readFileSync(renamed),pulse(50));
    media.close(1);
    assert.equal((await request()).status,404);
  }finally{
    media.close(1);
    for(const folder of [volume,parked])if(fs.existsSync(folder)){
      for(const entry of [name,other])fs.rmSync(path.join(folder,entry),{force:true});
      fs.rmdirSync(folder);
    }
  }
});

test('a surviving hard link beyond the first alias page repairs both the active path and the next cold open',async t=>{
  const box=workspace(t),db=box.open(),main=path.join(box.directory,'main.wav');
  const copies=Array.from({length:40},(_,i)=>path.join(box.directory,'copy-'+i+'.wav'));
  try{
    fs.writeFileSync(main,pulse(135),{flag:'wx'});
    const {id}= (await db.add(main)).row;
    db.updateLabels(id,{title:'Local label'});
    for(const copy of copies){
      fs.linkSync(main,copy);
      assert.equal((await db.add(copy)).row.id,id);
    }
    fs.unlinkSync(main);
    for(const file of copies.slice(1))fs.unlinkSync(file);
    const active=await db.usable(id);
    assert.equal(active.path,copies[0]);
    assert.equal(fs.readFileSync(active.path).readInt16LE(240),135);
    const cold=box.open().page().rows[0];
    assert.equal(cold.path,copies[0]);assert.equal(cold.title,'Local label');
  }finally{
    for(const file of [main,...copies])fs.rmSync(file,{force:true});
  }
});

test('a cancelled fingerprint and a source changed during verification cannot update the saved stamp',async t=>{
  const box=workspace(t),db=box.open(),file=path.join(box.directory,'pending.wav');
  try{
    fs.writeFileSync(file,pulse(41),{flag:'wx'});
    const {row}=await db.add(file);
    fs.utimesSync(file,1000000000,1000000000);
    const abort=new AbortController(),open=fs.createReadStream;
    const intercept=t.mock.method(fs,'createReadStream',function(name,...args){
      const stream=open.call(this,name,...args);
      if(name===file){
        if(!abort.signal.aborted)abort.abort();
        else stream.once('end',()=>fs.utimesSync(file,1100000000,1100000000));
      }
      return stream;
    });
    await assert.rejects(db.usable(row.id,abort.signal),{name:'AbortError'});
    await assert.rejects(db.usable(row.id),/AUDIO_RELOCATE/);
    assert.equal(db.get(row.id).mtimeMs,row.mtimeMs);
    intercept.mock.restore();
    assert.equal((await db.usable(row.id)).mtimeMs,1100000000000);
  }finally{fs.rmSync(file,{force:true});}
});

const report=process.env.FU_AUDIO_QA_REPORT;
test('cold process index projection on a copy of the isolated 10k scan',{skip:!report},t=>{
  const result=JSON.parse(fs.readFileSync(report,'utf8'));
  assert.equal(result.amount,10000);
  assert.equal(result.scan.count,10000);
  assert.ok(Number.isSafeInteger(result.port));
  const isolated=path.resolve(path.dirname(report),'..','artifacts','data-'+result.port);
  assert.equal(path.resolve(result.profile),isolated);
  const box=workspace(t);
  for(const name of dbFiles.slice(0,2)){
    const src=path.join(isolated,'audio-library',name);
    if(!fs.existsSync(src)&&name.endsWith('-wal'))continue;
    assert.ok(fs.lstatSync(src).isFile());assert.ok(fs.statSync(src).size<64*1048576);
    fs.copyFileSync(src,path.join(box.directory,name),fs.constants.COPYFILE_EXCL);
  }
  global.gc?.();
  const initial=process.memoryUsage(),cpu=process.cpuUsage(),begin=performance.now();
  const db=box.open();
  const retained=new Map();
  let cursor=0,pages=0,first=0,peak=initial.rss;
  for(;;){
    const batch=db.page(cursor);
    if(!pages)first=performance.now()-begin;
    pages++;assert.ok(batch.rows.length<=128);
    for(const row of batch.rows){
      assert.match(row.id,/^audio:/);assert(!row.bytes);assert.equal(row.size,4044);
      retained.set(row.id,row);
    }
    peak=Math.max(peak,process.memoryUsage().rss);
    if(!batch.more)break;
    assert.ok(batch.next>cursor);cursor=batch.next;
  }
  const finish=performance.now(),spent=process.cpuUsage(cpu),heap=process.memoryUsage().heapUsed;
  assert.equal(retained.size,10000);assert.equal(pages,79);
  t.diagnostic(JSON.stringify({items:retained.size,pages,firstPageMs:ms(first),totalMs:ms(finish-begin),
    nodeCpuMs:ms((spent.user+spent.system)/1000),initialRssMiB:mb(initial.rss),peakRssMiB:mb(peak),
    heapDeltaMiB:mb(heap-initial.heapUsed),runtime:process.version}));
});

const wav=process.env.FU_AUDIO_LONG_WAV;
test('one hour synthetic source, nonsequential 64 KiB ranges and revocation',{skip:!wav},async t=>{
  assert.equal(path.basename(wav),'一小时范围读取.wav');
  assert.match(path.basename(path.dirname(wav)),/^long-\d+$/);
  assert.equal(path.basename(path.dirname(path.dirname(wav))),'large-783');
  const row=await inspect(wav);assert.equal(row.size,691200044);
  const media=createMediaService(),owner=21,url=media.issue(owner,{...row,mime:'audio/wav'});
  try{
    global.gc?.();
    const mem=process.memoryUsage();
    const work=[],size=65536;
    let peak=mem.rss,total=0;
    const cpu=process.cpuUsage(),begin=performance.now();
    for(let i=0;i<240;i++){
      const pos=i===0?0:i===1?row.size-size:44+(i*10973%(Math.floor((row.size-44)/size)))*size;
      const tic=performance.now();
      const response=await media.handle(range(url,pos,size));
      const bytes=await response.arrayBuffer();
      work.push(performance.now()-tic);
      assert.equal(response.status,206);assert.equal(bytes.byteLength,size);
      assert.equal(response.headers.get('content-range'),'bytes '+pos+'-'+(pos+size-1)+'/'+row.size);
      total+=size;
      peak=Math.max(peak,process.memoryUsage().rss);
    }
    const spent=process.cpuUsage(cpu),wall=performance.now()-begin;
    const first=work[0];
    work.sort((a,b)=>a-b);
    const controller=new AbortController();controller.abort();
    assert.equal((await media.handle(range(url,0,size,controller.signal))).status,408);
    media.release(owner+1,url);assert(media.holds(row.path));
    media.close(owner);assert(!media.holds(row.path));
    assert.equal((await media.handle(range(url,0,size))).status,404);
    global.gc?.();
    t.diagnostic(JSON.stringify({size:row.size,reads:work.length,totalBytes:total,firstMs:ms(first),
      p50Ms:ms(work[119]),p95Ms:ms(work[227]),maxMs:ms(work.at(-1)),elapsedMs:ms(wall),
      nodeCpuMs:ms((spent.user+spent.system)/1000),rssDeltaPeakMiB:mb(peak-mem.rss),
      heapRetainedMiB:mb(process.memoryUsage().heapUsed-mem.heapUsed)}));
  }finally{media.close(owner);}
});
