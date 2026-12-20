'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const asar = require('@electron/asar');
const release = require('../scripts/release-updates.cjs');
const { sourceFiles } = require('../build.js');

function temp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'fufu-release-test-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));
  return root;
}

test('NSIS original and published names are accepted, conflicting candidates never guessed', t=>{
  const dir=temp(t), version='7.1.0-alpha.1';
  const original='FuFumidi Setup '+version+'.exe', publicName='FuFumidi-Setup-'+version+'.exe';
  const find=()=>release.installerName(dir,version);
  assert.throws(find,/Missing installer/);
  for (const file of [original,original+'.blockmap']) fs.writeFileSync(path.join(dir,file),'local');
  assert.equal(find(),original);
  fs.writeFileSync(path.join(dir,publicName),'different');
  assert.throws(find,/Ambiguous/);
  fs.renameSync(path.join(dir,original+'.blockmap'),path.join(dir,publicName+'.blockmap'));
  assert.throws(find,/Ambiguous/);
  fs.unlinkSync(path.join(dir,original));
  assert.equal(find(),publicName);
  fs.unlinkSync(path.join(dir,publicName+'.blockmap'));
  assert.throws(find,/blockmap/);
});

test('7.5 and 7.6 require the 7.0.0 differential baseline even without configured bases', () => {
  assert.deepEqual(release.releaseBases('7.5.1'), ['7.0.0','7.5.0']);
  assert.deepEqual(release.releaseBases('7.5.1-beta.1','7.5.0=fixture'), ['7.0.0','7.5.0']);
  assert.throws(() => release.checkReleaseBases('7.5.1', ''), /7\.5\.0/);
  for (const version of ['7.6.0', '7.6.0-beta.1', '7.5.0', '7.5.0-beta.1', '7.1.0']) {
    assert.throws(() => release.checkReleaseBases(version, ''), /7\.0\.0/);
    assert.deepEqual(release.releaseBases(version, '6.7.16=fixture'), ['7.0.0', '6.7.16']);
    assert.deepEqual(release.releaseBases(version, '7.0.0=fixture'), ['7.0.0']);
  }
  assert.deepEqual(release.releaseBases('7.6.0', '7.5.0=old;7.5.4=stable;7.0.0=base'), ['7.0.0','7.5.0','7.5.4']);
  assert.deepEqual(release.releaseBases('7.0.0'), []);
});

test('7.1 public builds require a real 7.0.0 differential baseline before packaging',async t=>{
  const root=temp(t), version='7.1.0-alpha.1';
  const src=path.join(root,'src');
  fs.mkdirSync(src);
  fs.mkdirSync(path.join(root,'resources'));
  fs.writeFileSync(path.join(src,'package.json'),JSON.stringify({version:'7.0.0'}));
  fs.writeFileSync(path.join(root,'FuFumidi.exe'),'fixture');
  const archive=path.join(root,'resources/app.asar');
  await asar.createPackage(src,archive);
  t.after(()=>asar.uncache(archive));
  const base='7.0.0='+root;
  assert.throws(()=>release.checkReleaseBases(version,''),/7.0.0/);
  assert.throws(()=>release.checkReleaseBases(version,'6.8.0='+root),/version mismatch/);
  assert.throws(()=>release.checkReleaseBases(version,base+';'+base),/duplicate/);
  release.checkReleaseBases(version,base);
});

test('voice rights are explicit for public packaging; missing or empty clips cannot act as text-only mode',async t=>{
  const root=temp(t);
  const check=async (id,silent,voice)=>{
    const stage=path.join(root,id), dist=path.join(stage,'renderer/dist');
    fs.mkdirSync(dist,{recursive:true});
    fs.writeFileSync(path.join(dist,'index.html'),silent?'<meta name="fufumidi-guide" content="text-only">':'<html/>');
    if (voice) {
      fs.cpSync(path.join(__dirname,'../frontend/public/guide-voice'),path.join(dist,'guide-voice'),{recursive:true});
      if (voice==='empty') fs.writeFileSync(path.join(dist,'guide-voice/welcome.ogg'),'');
    }
    const file=path.join(root,id+'.asar');
    await asar.createPackage(stage,file);
    t.after(()=>asar.uncache(file));
    return options=>release.checkGuideVoice(file,options);
  };
  const publish={publishing:true}, confirm={...publish,confirmed:true};
  const text=await check('text',true,false);
  text({...publish,withoutVoice:true});
  assert.throws(()=>text(confirm),/text-only/);
  const absent=await check('missing',false,false);
  assert.throws(()=>absent(confirm),/Incomplete/);
  assert.throws(()=>absent({...publish,withoutVoice:true}),/Rebuild/);
  if (!fs.existsSync(path.join(__dirname,'../frontend/public/guide-voice'))) return;
  const voice=await check('withvoice',false,true);
  voice();
  assert.throws(()=>voice(publish),/rights/);
  voice(confirm);
  const empty=await check('empty',false,'empty');
  assert.throws(()=>empty(confirm),/Invalid guide voice/);
  const mixed=await check('leaked',true,true);
  assert.throws(()=>mixed({...publish,withoutVoice:true}),/Unexpected guide voice/);
});

test('text-only source distribution retains workflows, courses and handbook generator',()=>{
  const files=new Set(sourceFiles(true));
  for (const name of ['.github/workflows/ci.yml','.github/workflows/build.yml','frontend/src/components/LearningCenter.vue','scripts/build-guide-710.mjs',
    'frontend/src/core/workspace_tabs.js','docs/AI-ACCESS.md','docs/RHYTHM.md','community/rhythm/index.json','scripts/examples/ai-midi-demo.py']) assert.ok(files.has(name),name);
  assert.equal([...files].some(f=>f.includes('/guide-voice/')),false);
});
