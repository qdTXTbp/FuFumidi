'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {publish,sourceFiles} = require('../build');
const {copyTree,verifyArchive} = require('../scripts/package-asar.cjs');
const asar = require('@electron/asar');

function fixture(t) {
  const dest=fs.mkdtempSync(path.join(os.tmpdir(),'fu-pack-'));
  t.after(()=>fs.rmSync(dest,{recursive:true,force:true}));
  const temp=fs.mkdtempSync(path.join(dest,'stage-'));
  const names=['app.asar','app.asar.unpacked'];
  fs.writeFileSync(path.join(dest,'preview.png'),'untouched');
  for (const [folder,value] of [[dest,'old'],[temp,'new']]) {
    fs.writeFileSync(path.join(folder,names[0]),value);
    fs.mkdirSync(path.join(folder,names[1]));
    fs.writeFileSync(path.join(folder,names[1],'engine.py'),value);
  }
  const check=value=>{
    assert.equal(fs.readFileSync(path.join(dest,names[0]),'utf8'),value);
    assert.equal(fs.readFileSync(path.join(dest,names[1],'engine.py'),'utf8'),value);
    assert.equal(fs.readFileSync(path.join(dest,'preview.png'),'utf8'),'untouched');
  };
  return {dest,temp,names,check};
}

test('build replaces only the archive and matching unpacked directory',t=>{
  const {dest,temp,names,check}=fixture(t);
  publish(temp,dest,names);
  check('new');
});

test('failed second move restores the previous complete package',t=>{
  const {dest,temp,names,check}=fixture(t);
  fs.renameSync(path.join(temp,names[1]),path.join(temp,'absent'));
  assert.throws(()=>publish(temp,dest,names),{code:'ENOENT'});
  check('old');
});

test('runtime staging drops cache files, dotfiles and logs without moving inputs',t=>{
  const {dest,temp}=fixture(t);
  const src=path.join(dest,'engine');
  fs.mkdirSync(src);
  for (const name of ['.env','build.log','old.pyc','music2midi.py']) fs.writeFileSync(path.join(src,name),'fixture');
  const output=path.join(temp,'engine');
  copyTree(src,output);
  assert.deepEqual(fs.readdirSync(output),['music2midi.py']);
  assert.equal(fs.readdirSync(src).length,4);
});

test('partial archives cannot pass by listing just main.js',async t=>{
  const {temp}=fixture(t);
  const tiny=path.join(temp,'tiny'), out=path.join(temp,'tiny.asar');
  fs.mkdirSync(tiny);
  fs.writeFileSync(path.join(tiny,'main.js'),'stub');
  await asar.createPackage(tiny,out);
  assert.throws(()=>verifyArchive(out),/Missing ASAR entry/);
  asar.uncache(out);
});

test('source file selection includes packaging scripts but excludes local output, data and dependency trees',()=>{
  const files=new Set(sourceFiles());
  for (const name of ['main.js','scripts/package-asar.cjs','scripts/check-rvc-bundle.cjs','frontend/src/components/AiStudio.vue']) assert.ok(files.has(name),name);
  for (const name of files) assert.doesNotMatch(name,/(^|\/)(?:_artifacts|node_modules|FuFumidiData|\.git|__pycache__|\.env)(\/|$)|^(?:dist|release-[^/]+|gpu-package[^/]*)\//i);
});

test('renderer verification checks the loaded chunk even when another asset has the intended version',async t=>{
  const {verifyVersion}=require('../scripts/check-asar-version.js');
  const {temp}=fixture(t);
  const src=path.join(temp,'version'), ui=path.join(src,'renderer/dist');
  fs.mkdirSync(path.join(ui,'assets'),{recursive:true});
  fs.writeFileSync(path.join(src,'package.json'),JSON.stringify({version:'1.2.3'}));
  fs.writeFileSync(path.join(ui,'index.html'),'<script src="./assets/index-first.js"></script>');
  fs.writeFileSync(path.join(ui,'assets/index-other.js'),'"v1.2.3"');
  fs.writeFileSync(path.join(ui,'assets/index-first.js'),'"v1.2.3-alpha.1"');
  const out=path.join(temp,'stale.asar');
  await asar.createPackage(src,out);
  assert.throws(()=>verifyVersion(out,'1.2.3'),/Renderer version mismatch/);
  assert.throws(()=>verifyVersion(out,'2.0.0'),/Unexpected ASAR version/);
  asar.uncache(out);
});

test('both Windows file and product versions must match the archive release line',()=>{
  const {verifyVersionInfo}=require('../scripts/check-windows-artwork.cjs');
  const version='7.1.2-alpha.1';
  const ms=(7<<16)+1, ls=(2<<16)+13;
  const info={fileVersionMS:ms,fileVersionLS:ls,productVersionMS:ms,productVersionLS:ls};
  verifyVersionInfo(info,version);
  assert.throws(()=>verifyVersionInfo({...info,fileVersionMS:7<<16},version),/fileVersion/);
  assert.throws(()=>verifyVersionInfo({...info,productVersionLS:0},version),/productVersion/);
  assert.throws(()=>verifyVersionInfo(null,version),/Missing Windows version/);
});
