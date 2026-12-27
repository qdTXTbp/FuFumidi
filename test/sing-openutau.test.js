'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { registerOpenUtauPackage } = require('../main/openutau-package');

function fixture(t) {
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'fu-ou-local-'));
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  const source=path.join(tmp,'OpenUtau');
  const library=path.join(tmp,'edition-2');
  function put(rel,text='fixture') {
    const file=path.join(source,rel);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,text);
    return file;
  }
  const singer='Singers/中文歌手';
  put(singer+'/dsconfig.yaml','acoustic: model.onnx\nvocoder: voice44\nsample_rate: 44100\n');
  put(singer+'/model.onnx');
  put(singer+'/Terms_of_Use.zh-CN.pdf');
  put(singer+'/dsdur/dsconfig.yaml','dur: dur.onnx\nlinguistic: lang.onnx\n');
  put(singer+'/dsdur/dur.onnx');
  put(singer+'/dsdur/lang.onnx');
  put(singer+'/editor.exe');
  put(singer+'/samples/demo.wav');
  put('Singers/UTAU/oto.ini');
  put('Elsewhere/Singers/not-an-option/dsconfig.yaml');
  for(const [name,rate] of [['voice44',44100],['voice48',48000],['other',44100]]) {
    put('Dependencies/'+name+'/vocoder.yaml','name: '+name+'\nmodel: v.onnx\nsample_rate: '+rate+'\n');
    put('Dependencies/'+name+'/v.onnx',name);
    put('Dependencies/'+name+'/NOTICE.txt');
  }
  const routes = new Map();
  const sender={};
  registerOpenUtauPackage({
    ipcMain:{handle:(name,fn)=>routes.set(name,fn)},
    dialog:{showOpenDialog:async opts=>{
      assert.deepEqual(opts.properties,['openDirectory']);
      return {filePaths:[source]};
    }},
    vbRoot:()=>library,summary:()=>({ acoustic:'model.onnx' }),
  });
  const list=()=>routes.get('diffsinger:chooseOpenUtau')({sender});
  const install=(token,opts={},from=sender)=>routes.get('diffsinger:importOpenUtau')({sender:from},{token,singer:0,vocoder:0,...opts});
  return {source,singer,put,library,list,install};
}

test('OpenUtau picker imports just the selected bank and matching vocoder, preserves terms and never overwrites',async t=>{
  const {list,install,source,singer,library}=fixture(t);
  const {items,token}=await list();
  assert.equal(items.length,1);
  assert.equal(items[0].license,'Terms_of_Use.zh-CN.pdf');
  assert.deepEqual(items[0].vocoders.map(v=>[v.name,v.matched]),[['voice44',true],['other',false]]);
  assert.equal(fs.existsSync(library),false);
  const result=await install(token);
  assert.equal(result.ok,true);
  assert.equal(fs.readFileSync(path.join(result.dir,'dsvocoder/v.onnx'),'utf8'),'voice44');
  assert.ok(fs.existsSync(path.join(result.dir,'Terms_of_Use.zh-CN.pdf')));
  assert.ok(fs.existsSync(path.join(result.dir,'dsvocoder/NOTICE.txt')));
  assert.equal(fs.existsSync(path.join(result.dir,'editor.exe')),false);
  assert.equal(fs.existsSync(path.join(result.dir,'samples/demo.wav')),false);
  assert.ok(fs.existsSync(path.join(source,singer,'editor.exe')));
  assert.equal((await install(token)).ok,false);
  const copy=await install((await list()).token,{vocoder:1});
  assert.notEqual(copy.dir,result.dir);
  assert.equal(fs.readFileSync(path.join(copy.dir,'dsvocoder/v.onnx'),'utf8'),'other');
  assert.equal(fs.readFileSync(path.join(result.dir,'dsvocoder/v.onnx'),'utf8'),'voice44');
});

test('picker rejects another renderer, invalid indexes, changed candidates and missing dependencies',async t=>{
  const {list,install,library,put}=fixture(t);
  const {token}=await list();
  assert.equal((await install(token,{},{})).ok,false);
  assert.equal((await install(token,{singer:'../x'})).ok,false);
  assert.equal((await install(token,{vocoder:12})).ok,false);
  put('Dependencies/voice44/vocoder.yaml','model: ../other/v.onnx');
  assert.equal((await install(token)).ok,false);
  assert.equal(fs.existsSync(library),false);
});

test('shared Dependencies root cannot be copied as one singer dependency',async t=>{
  const {list,put,singer}=fixture(t);
  put('Dependencies/vocoder.yaml','model: shared.onnx');
  put('Dependencies/shared.onnx');
  const picked=await list();
  assert.deepEqual(picked.items[0].vocoders.map(v=>v.name),['voice44','other']);
  put(singer+'/dsvocoder/vocoder.yaml','model: built-in.onnx');
  put(singer+'/dsvocoder/built-in.onnx');
  const builtIn=await list();
  assert.equal(builtIn.items[0].vocoders.length,1);
  assert.equal(builtIn.items[0].vocoders[0].internal,true);
});

test('picker rejects linked directories and incomplete banks before copying',async t=>{
  const {list,install,singer,source,library,put}=fixture(t);
  const external=path.join(source,'Elsewhere');
  const link=path.join(source,singer,'outside');
  fs.symlinkSync(external,link,process.platform==='win32'?'junction':'dir');
  const result=await install((await list()).token);
  assert.equal(result.ok,false);
  assert.equal(fs.existsSync(library),false);
  fs.unlinkSync(link);
  put(singer+'/dsdur/dsconfig.yaml','dur: absent.onnx');
  const broken=await list();
  assert.equal(broken.items[0].duration,false);
  assert.equal((await install(broken.token)).ok,false);
});

test('one note starter and lyric continuation require a connected sung syllable',async()=>{
  const {canExtendLyric,starterVowel}=await import('../frontend/src/core/openutau_lyrics.js');
  assert.equal(starterVowel('zh'),'啊');
  const first={id:'1',lyric:'啊',startBeat:0,durBeat:1};
  const plus={id:'2',lyric:'+',startBeat:1,durBeat:1};
  const end={id:'3',lyric:'',startBeat:2,durBeat:.5};
  assert.ok(canExtendLyric([plus,first,end],end));
  assert.equal(canExtendLyric([first,plus],first),false);
  assert.equal(canExtendLyric([{...first,lyric:'AP'},plus],plus),false);
  assert.equal(canExtendLyric([{...first,durBeat:.8},plus],plus),false);
  assert.equal(canExtendLyric([plus,end],end),false);
});
