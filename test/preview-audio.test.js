'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {previewAudio} = require('../main/review-clip');

function wav(n = 16) {
  const bytes = Buffer.alloc(56+n);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length-8,4); bytes.write('WAVEfmt ',8);
  bytes.writeUInt32LE(16,16); bytes.writeUInt16LE(1,20); bytes.writeUInt16LE(2,22);
  bytes.writeUInt32LE(48000,24); bytes.writeUInt32LE(192000,28);
  bytes.writeUInt16LE(4,32); bytes.writeUInt16LE(16,34);
  bytes.write('LIST',36); bytes.writeUInt32LE(3,40); bytes.write('tag',44);
  bytes.write('data',48); bytes.writeUInt32LE(n,52);
  return bytes;
}
function setup(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fu-audio-'));
  const file=path.join(root,'本地 录音.flac');
  fs.writeFileSync(file,'original');
  t.after(()=>{
    assert.equal(fs.readFileSync(file,'utf8'),'original');
    assert.deepEqual(fs.readdirSync(root),[path.basename(file)]);
    fs.unlinkSync(file);
    fs.rmdirSync(root);
  });
  return {root,file};
}

test('audition decodes the chosen offset into unique scratch folders',async t=>{
  const {file,root}=setup(t), folders=new Set();
  const results=await Promise.all([.125,5000].map(start=>previewAudio(file,start,root,(args,opts)=>{
    assert.equal(opts.script,'audio_probe.py');
    assert.deepEqual(args,['--preview',file,args[2],String(start)]);
    const dir=path.dirname(args[2]);
    assert.equal(path.dirname(dir),root);
    folders.add(dir);
    fs.writeFileSync(args[2],wav());
    opts.onDone(0,{result:{ok:true}});
  })));
  assert.equal(folders.size,2);
  for(const result of results)assert.deepEqual(result,wav());
});

test('audition rejects bad source or time before starting a worker',async t=>{
  const {file,root}=setup(t);
  let invocations=0;
  for(const [p,s] of [[file,NaN],[file,-1],[file,86401],[file,'2'],[file+'.js',1],['file.wav',0],[file+'missing.wav',0]])
    assert.equal(await previewAudio(p,s,root,()=>{invocations++;throw Error('invalid');}),null);
  assert.equal(invocations,0);
});

test('audition rejects failed, truncated, empty and overlong PCM, then releases scratch files',async t=>{
  const {file,root}=setup(t);
  for(const value of ['fail','error','missing',wav(0),wav(3),wav(192000*15+4),wav().subarray(0,61)]) {
    const out=await previewAudio(file,4,root,(args,opts)=>{
      if(value==='error')return opts.onError(Error('test'));
      if(value!=='missing')fs.writeFileSync(args[2],value==='fail'?wav():value);
      opts.onDone(value==='fail'?1:0,{result:{ok:true}});
    });
    assert.equal(out,null);
  }
});
