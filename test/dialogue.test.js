'use strict';
const { test }=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const { EventEmitter }=require('node:events');
const { PassThrough }=require('node:stream');
const audio=require('../main/dialogue-audio');
const rt=require('../main/dialogue-runtime');
const { register }=require('../main/dialogue');
const { registry, installed }=require('../main/gpt-character-packs');
const { profiles }=require('../main/gpt-packs');
const sources=require('../frontend/src/core/voice_sources.json');

function root(t) {
  const r=fs.mkdtempSync(path.join(os.tmpdir(),'fufu-dialogue-'));
  t.after(()=>fs.rmSync(r,{recursive:true,force:true}));
  return r;
}
function put(file,data='1'){
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,data);
  return file;
}
function mono(file,rate,frames,value=7000) {
  const pcm=Buffer.alloc(frames*2);
  for(let i=0;i<frames;i++) pcm.writeInt16LE(value,i*2);
  return put(file,Buffer.concat([audio.header(rate,frames),pcm]));
}
const opts={voice:'',version:'v5turbo',reference:'ref',prompt:'早上好。',promptLanguage:'zh',language:'zh',
  seed:0,speed:1,steps:4,consent:true,lines:[{id:'1',text:'台词。'}]};

test('all linked speech profiles pin one matched pair, no code, audio or dataset', t=>{
  const packs=sources.gpt.flatMap(row=>row.packs||[]);
  assert.equal(sources.gpt.length,26);
  assert.equal(sources.rvc.filter(row=>row.kind!=='indexes').length,16);
  assert.equal(packs.length,13);
  assert.deepEqual(packs.sort(),Object.keys(registry).sort());
  const metadata=require('../main/gpt-characters.json');
  for(const entry of metadata){
    assert.ok(Object.hasOwn(profiles,entry.version));
    const item=registry[entry.id];
    assert.equal(item.termsRequired,true);
    assert.deepEqual(item.components.map(f=>f.path),['gpt.ckpt','sovits.pth']);
    assert.ok(item.components.every(f=>/^https:\/\/huggingface\.co\/[^/]+\/[^/]+\/resolve\/[a-f0-9]{40}\/.+\.(ckpt|pth)$/.test(f.url)));
    assert.ok(item.components.every(f=>/^[a-f0-9]{64}$/.test(f.sha256)&&f.size>1024*1024));
  }
  const dir=root(t);
  put(path.join(dir,registry[packs[0]].dest,'gpt.ckpt'));
  assert.deepEqual(installed(dir),[]);
});
test('reject invalid synthesis options before starting a worker',()=>{
  const result=rt.prepare({...opts,path:'c:/bogus',lines:[{id:'1',text:'  你好。  ',name:'../evil'}]});
  assert.deepEqual(result.lines,[{id:'1',text:'你好。'}]);
  assert.equal(result.path,undefined);
  for(const bad of [{consent:false},{version:'constructor'},{language:'other'},{prompt:''},
    {steps:null},{speed:1.7},{steps:65},{seed:-1},{lines:[]},{lines:[...opts.lines,...opts.lines]},
    {lines:[{id:'x',text:'一'.repeat(301)}]},{lines:[{id:'../file',text:'1'}]},
    {lines:Array.from({length:101},(_,i)=>({id:String(i),text:'1'}))}]) {
    assert.throws(()=>rt.prepare({...opts,...bad}));
  }
});
test('only valid 3–10 s PCM references inside the role are listed',t=>{
  const dir=root(t),role=path.join(dir,'voice'),dataset=path.join(role,'dataset');
  mono(path.join(dataset,'audio','valid.wav'),8000,24000);
  mono(path.join(dataset,'long.wav'),8000,80001);
  mono(path.join(dataset,'short.wav'),8000,23999);
  mono(path.join(dir,'private','out.wav'),8000,80000);
  fs.symlinkSync(path.join(dir,'private'),path.join(dataset,'link'),'junction');
  put(path.join(dataset,'reference.list'),['audio/valid.wav|me|ZH|早上好。','audio/valid.wav|again|en|dup',
    '../../private/out.wav|p|en|out','link/out.wav|p|en|link','long.wav|p|en|long','short.wav|p|en|short',
    path.join(dir,'private','out.wav')+'|p|en|absolute'].join('\n'));
  const items=rt.references({dir:role,resolved:fs.realpathSync(role)},()=>({lists:[{file:'../other.list'}]}),
    (clip,lang,text)=>[clip.durationMs,lang,text]);
  assert.deepEqual(items,[[3000,'zh','早上好。']]);
});
test('WAV validation checks size, actual format, duration and repeated chunks',t=>{
  const dir=root(t), file=path.join(dir,'invalid.wav');
  const h=audio.header(48000,240000);
  assert.throws(()=>audio.inspect(put(file,h)));
  assert.throws(()=>audio.inspect(put(file,Buffer.alloc(44))));
  assert.throws(()=>audio.inspect(mono(file,48000,144000-1),true));
  assert.equal(audio.inspect(mono(file,48000,480000),true).durationMs,10000);
  const header=audio.header(44100,10);header.writeUInt32LE(40,4);
  assert.throws(()=>audio.inspect(put(file,Buffer.concat([header,Buffer.alloc(20)]))));
});
test('join is sample-exact at equal rates, excludes trailing gap, and never edits source takes',async t=>{
  const dir=root(t),a=mono(path.join(dir,'a.wav'),48000,4801),
    b=mono(path.join(dir,'b.wav'),48000,4799,-28),out=path.join(dir,'out.wav');
  const clips=[audio.inspect(a),audio.inspect(b)], first=fs.readFileSync(a);
  const result=await audio.save(clips,125,out);
  const actual=fs.readFileSync(out);
  assert.equal(result.durationMs,325);
  assert.equal(audio.inspect(out).frames,15600);
  assert.deepEqual(actual.subarray(44),Buffer.concat([first.subarray(44),Buffer.alloc(12000),fs.readFileSync(b).subarray(44)]));
  await assert.rejects(()=>audio.save(clips,125,a,true));
  await assert.rejects(()=>audio.save(clips,5001,out,true));
  assert.deepEqual(fs.readFileSync(a),first);
  await assert.rejects(()=>audio.save(clips,125,out,true,()=>{throw Error('stop');}));
  assert.deepEqual(fs.readFileSync(out),actual);
  assert.ok(!fs.readdirSync(dir).some(n=>n.endsWith('.part')));
});
test('a script may mix V2 32 kHz with V4/V5 48 kHz without changing durations',async t=>{
  const dir=root(t),a=mono(path.join(dir,'l.wav'),32000,32000),
    b=mono(path.join(dir,'h.wav'),48000,14400,-1),out=path.join(dir,'out.wav');
  const clips=[audio.inspect(a),audio.inspect(b)];
  const result=await audio.save(clips,350,out);
  assert.equal(result.durationMs,1650);
  const info=audio.inspect(out);
  assert.equal(info.frames,79200);assert.equal(info.rate,48000);
  assert.equal(fs.readFileSync(out).readInt16LE(44+1250*2),7000);
  mono(a,32000,32002);
  await assert.rejects(()=>audio.readClip(clips[0]));
});
test('warm worker sends init once, enforces ordered completions and handles a closed pipe',async()=>{
  const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stdin:new PassThrough(),kill(){this.emit('close');}});
  let writes='';
  child.stdin.on('data',b=>writes+=b.toString());
  const worker=rt.createWorker({base:'/base',exe:'/base/python'},'worker.py',{directory:'/test'},()=>child);
  const event=phase=>child.stdout.write('@@FUFU '+JSON.stringify({phase,index:0})+'\n');
  const run=()=>worker.run(opts,()=>{});
  for(let n=0;n<2;n++){
    const p=run();
    child.stdout.write('ignored\n');
    event('running');event('ready');event('done');
    await p;
  }
  assert.equal(writes.trim().split('\n').length,3);
  const last=run();
  child.stdin.emit('error',Object.assign(Error('pipe'),{code:'EPIPE'}));
  await assert.rejects(last);
  assert.equal(worker.stopped,true);
  await worker.closed;
});
test('cancellation interrupts pending speech and prevents reuse',async()=>{
  const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stdin:new PassThrough(),kill(){this.emit('close');}});
  const worker=rt.createWorker({base:'/base',exe:'/base/python'},'worker.py',{directory:'/test'},()=>child);
  const result=worker.run(opts,()=>{});
  worker.cancel();
  await assert.rejects(result,{canceled:true});
  await worker.closed;
  await assert.rejects(worker.run(opts,()=>{}));
});
test('reference handles belong to their window and renderer paths are ignored',async t=>{
  const dir=root(t),pcm=mono(path.join(dir,'test.wav'),16000,48000);
  const ipc={},app=new EventEmitter();
  register({ipcMain:{handle(k,v){ipc[k]=v;}},app,dialog:{showOpenDialog:async()=>({filePaths:[pcm]})},
    getVoice:()=>null,modelsDir:()=>dir,detect:()=>null});
  const sender=new EventEmitter(),other=new EventEmitter();
  const {item}=await ipc['dialogue:pick']({sender},'../path.wav');
  assert.equal(item.name,'test.wav');
  assert.equal(item.file,undefined);
  for(const [o,k] of [[sender,pcm],[other,item.key]])assert.ok((await ipc['dialogue:listen']({sender:o},k)).error);
  assert.ok((await ipc['dialogue:listen']({sender},item.key)).bytes.length>0);
  assert.ok((await ipc['dialogue:run']({sender},{...opts,reference:item.key})).error);
  app.emit('before-quit');
});
