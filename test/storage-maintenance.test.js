'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { sweep, createMaintenance, registerMaintenance } = require('../main/storage-maintenance');
const DAY = 86400000;
function fixture(t) {
  const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'fu-clean-')));
  const root=path.join(dir,'data'),systemTemp=path.join(dir,'temp2'),stateDir=path.join(dir,'state');
  const now=Date.now()+45*DAY;
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const put=(name,age=30,base=root)=>{
    const file=path.join(base,name);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,'1234567890');
    const when=new Date(now-age*DAY);
    fs.utimesSync(file,when,when);
    return file;
  };
  return {put,root,systemTemp,stateDir,now,started:now-90000};
}
test('maintenance sweeps only old scratch and never traverses assets, archives for playback or user exports', async t=>{
  const f=fixture(t);
  const keep=[
    'temp/autosave/old.fufumidi','temp/fufumidi/保留.mid','temp/fufumidi/保留.wav',
    'temp/fufumidi-score-pdf/notes.pdf','temp/fufumidi-stems-1700000000000/vocals.wav',
    'temp/audiveris-personal.msi','temp/dialogue-unknown/take.wav',
    'temp/fufumidi-update/99.0.0/FuFumidi.Update.zip','temp/engine-pause.flag',
    'cache/huggingface/hub/model.onnx','cache/omr/run-1/pages/page-123.png','cache/chromium/cookies',
    'cache/rhythm/'+'c'.repeat(64)+'.wav','cache/rhythm-scenes/bg.jpg','cache/pip/personal.whl','cache/numba/music.wav',
    'logs/main.log.1','logs/main.log','logs/custom.log','studio/take.wav','midi/source.mid',
    'models/rvc/assets/rmvpe.pt','gpu-enhancements/cuda/test.whl','soundfonts/test.sf2',
    'voicebanks/raw.wav','diffsinger-voicebanks/singer/dsconfig.yaml',
    'temp/diffsinger-dl/unknown.zip','temp/audition-123456/keep.wav',
  ].map(p=>f.put(p));
  keep.push(f.put('temp/diffsinger-dl/alpha-bank.zip.fs1',5),f.put('temp/fufumidi-score-pdf/page-11.png',0.5));
  const old=[
    'cache/rhythm/'+'d'.repeat(64)+'.fs3','cache/rhythm/'+'e'.repeat(64)+'.part',
    'temp/fufumidi-score-pdf/page-153.png','temp/fufumidi/ustx_import_123_456.json',
    'temp/fufumidi/utau_tempo_11111111-abcd-abcd-abcd-112233445566.json',
    'temp/audition-123456/sample.wav','temp/fufumidi-seg-m_3xr2jq.wav',
    'temp/fufumidi-denoise-x3x4k_44/noise.wav','temp/fufumidi-audio-encode/1700000000000-128-abcdef45.flac',
    'temp/diffsinger-dl/alpha-bank.zip.fs2.aabaaabbaabaaabb.48032046.part',
    'temp/audiveris-1700000000000.msi','temp/audiveris-0123456789abcdef.msi.fs4',
    'cache/wallpaper-thumbs/0123456789abcdef0123.jpg','cache/numba/sample.1.nbi','logs/main.log.2',
  ].map(p=>f.put(p));
  old.push(f.put('fufumidi-feedback-ABC123/bundle.zip',5,f.systemTemp));
  keep.push(f.put('fufumidi-feedback-ABC123/my.zip',30,f.systemTemp));
  const result=await sweep(f);
  assert.equal(result.files,old.length);
  assert.equal(result.bytes,old.length*10);
  for(const file of old) assert.ok(!fs.existsSync(file),file);
  for(const file of keep) assert.ok(fs.existsSync(file),file);
  assert.equal((await sweep(f)).bytes,0);
});
test('current-session, changed and hardlinked files plus linked directories survive a sweep', async t=>{
  const f=fixture(t);
  const original=f.put('cache/numba/hard.nbc');
  fs.linkSync(original,path.join(f.root,'temp-hardlink'));
  const target=f.put('elsewhere/page-555.png');
  fs.mkdirSync(path.join(f.root,'temp'));
  fs.symlinkSync(path.dirname(target),path.join(f.root,'temp','fufumidi-score-pdf'),'junction');
  const changed=f.put('cache/numba/update.nbc');
  const result=await sweep({...f,beforeRemove:file=>{
    if(file===changed) fs.writeFileSync(changed,'new content');
  }});
  assert.equal(result.files,0);
  assert.ok(fs.existsSync(target)&&fs.existsSync(original));
  assert.equal(fs.readFileSync(changed,'utf8'),'new content');
  assert.equal((await sweep({...f,started:Date.now()-1000})).files,0);
  assert.equal((await sweep({...f,root:path.parse(f.root).root})).code,'LOCATION');
});
test('busy gate interrupts running pass before touching the next file', async t=>{
  const f=fixture(t),file=f.put('temp/fufumidi-score-png/score-123.png');
  let paused=false;
  const res=await sweep({...f,busy:()=>paused,beforeRemove:()=>{paused=true;}});
  assert.ok(res.interrupted);
  assert.ok(fs.existsSync(file));
});
test('one pass per interval, respects idle, persists policy and status, prevents concurrent runs', async t=>{
  const f=fixture(t);
  let now=f.now, working=true, idle=false, runs=0;
  const opts={...f,now:()=>now,root:()=>f.root,busy:()=>working,idle:()=>idle,
    perform:async()=>{runs++;return {files:2,bytes:64,skipped:0}}};
  const app=createMaintenance(opts);
  assert.equal((await app.run(true)).code,'BUSY');
  working=false;
  assert.equal((await app.run()).code,'BUSY');
  idle=true;
  const pending=app.run();
  assert.equal((await app.run()).code,'BUSY');
  await pending;
  await app.run();
  assert.equal(runs,1);
  assert.equal(app.configure({intervalDays:2,keepDays:14}).code,'INVALID');
  assert.equal(app.configure({intervalDays:3,keepDays:7,path:'bad'}).code,'INVALID');
  assert.equal(app.configure({intervalDays:3,keepDays:14}).ok,true);
  const restarted=createMaintenance(opts);
  assert.equal(restarted.status().last.bytes,64);
  assert.equal(restarted.status().keepDays,14);
  now+=DAY;
  await restarted.run();
  assert.equal(runs,1);
  now+=2*DAY;
  await restarted.run();
  assert.equal(runs,2);
  restarted.configure({intervalDays:0,keepDays:7});
  now+=30*DAY;
  await restarted.run();
  assert.equal(runs,2);
  await restarted.run(true);
  assert.equal(runs,3);
});
test('maintenance starts after launch, skips background pages and never runs after the app closes', async t=>{
  const f=fixture(t);
  const handlers={},ticks=[];
  let close,count=0;
  const ui=registerMaintenance({...f,root:()=>f.root,busy:()=>false,now:()=>f.now,
    perform:async()=>{count++;return {files:1,bytes:10,skipped:0};},
    ipcMain:{handle:(k,v)=>{handlers[k]=v;}},app:{once:(_name,cb)=>{close=cb;}},
    schedule:(fn,ms)=>{ticks.push({fn,ms});return 1;},cancel:()=>{}});
  assert.equal(handlers['storage:cleanExpired']({sender:{isDestroyed:()=>false,mainFrame:1},senderFrame:2}).code,'INVALID');
  assert.equal(ticks[0].ms,60000);
  await ticks[0].fn();
  assert.equal(count,1);
  assert.equal(ticks[1].ms,900000);
  close();
  assert.equal((await ui.run(true)).code,'BUSY');
});
