'use strict';
// Read-only fixtures. No release tree, installed application or Electron needed.
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const yaml=require('js-yaml');
const {hash,root}=require('./candidate-gate.cjs');
const {pythonEntry,portableSha256,readPython}=require('./candidate-python.cjs');
const {projectResources,locations,requireModules,inventoryOfFiles,describe,verifyFiles,modules,runtimeFiles,checkEntryGraph}
  =require('./candidate-local.cjs');

test('local QA reads only CPython files from the pinned portable distribution',()=>{
  assert.match(portableSha256,/^[0-9a-f]{64}$/);
  const select=fileName=>pythonEntry({fileName});
  for(const name of ['resources/app.asar','resources/app.asar.unpacked/engine/old.py','FuFumidi.exe',
    'resources/default_app.asar','resources/python-old/python.exe','resources/python/','FuFumidiData/project.fufu',
    'resources/models/old.onnx','FuFumidi.update.exe','renderer/dist/index.html'])assert.equal(select(name),null);
  for(const part of ['python.exe','Lib/site-packages/pip/__main__.py','Lib/venv/scripts/nt/python.exe',
    'Lib/site-packages/torch/lib/torch_cpu.dll','.fufumidi-engine-ready']) {
    const name='resources/python/'+part;
    assert.equal(select(name),name);
  }
  for(const part of ['../app.asar','/file','C:/other','x\\file','x:stream','nul.py','file.','a//b','a/./b',
    'app.asar.unpacked/engine/x.py','renderer/dist/app.js','FuFumidi.exe','FuFumidiData/cache','old.asar','song.fufu'])
    assert.throws(()=>select('resources/python/'+part),/Invalid bundled Python/);
  assert.throws(()=>pythonEntry({fileName:'resources/python/link',versionMadeBy:3<<8,
    externalFileAttributes:0xa000<<16}),/Invalid bundled Python/);
});

test('project resources mirror the current builder categories without copying a whole resources directory',()=>{
  const base=yaml.load(fs.readFileSync(path.join(root,'electron-builder.yml'),'utf8'));
  const assets=projectResources(base);
  assert.equal(assets.length,new Set(assets).size);
  assert.equal(assets.filter(n=>n.startsWith('resources/g2p/')).length,13);
  assert.equal(assets.filter(n=>n.startsWith('resources/vcredist/')).length,11);
  for(const name of ['resources/models/dettato/dettato/config.json','resources/models/audio-tagger-ced/model.int8.onnx',
    'resources/rust-core/fufumidi-core.exe','resources/elevate.exe'])assert.ok(assets.includes(name));
  for(const name of assets)assert.match(name,/^resources\/(?:models\/|vcredist\/|g2p\/|rust-core\/|elevate\.exe$)/);
  base.extraResources.push({from:'release/update',to:'update'});
  assert.throws(()=>projectResources(base),/Review changed/);
});

test('a fresh JS candidate and new sibling output are mandatory',()=>{
  assert.throws(()=>locations('relative','full',true),/absolute/);
  assert.throws(()=>locations(root,root,true),/sibling/);
  assert.throws(()=>locations(root,path.join(root,'local'),true),/sibling/);
  assert.throws(()=>locations(path.join(root,'main'),path.join(root,'engine'),true),/checkout/);
  const external=path.join(path.dirname(root),'candidate-code');
  assert.throws(()=>locations(external,path.join(path.dirname(external),'FuFumidiData'),true),/data directory/);
});

test('require the actual guide, local project and training modules in addition to the existing six-key gate',()=>{
  const manifest=new Set([...modules,...['GuideOverlay','RhythmGuide','dsStudioRequest','singer_training']
    .map(part=>'renderer/dist/assets/'+part+'-abcdefgh.js')]);
  requireModules(manifest);
  const live=new Set(manifest);
  live.delete('renderer/dist/assets/GuideOverlay-abcdefgh.js');
  assert.throws(()=>requireModules(manifest,live),/Unreachable UI module: GuideOverlay/);
  for(const name of ['main/window-close.js','main/audio-ranges.js','main/project-archive.js','main/diffsinger-studio-cpu.json',
    'engine/diffsinger/studio/cli.py','engine/diffsinger/studio/training.py','renderer/dist/assets/RhythmGuide-abcdefgh.js']) {
    const missing=new Set(manifest);
    missing.delete(name);
    assert.throws(()=>requireModules(missing),/Missing/);
  }
  manifest.add('renderer/dist/assets/GuideOverlay-stale.js');
  assert.throws(()=>requireModules(manifest),/duplicate UI/);
});

test('candidate inventory is deterministic and fails closed for casing, ABI and archive mismatches',()=>{
  const {reserve,files}=inventoryOfFiles();
  reserve('resources/python/python.exe');
  assert.throws(()=>reserve('Resources/Python/PYTHON.EXE'),/Duplicate/);
  for(const part of runtimeFiles)files.set('resources/python/'+part,[1,hash(part)]);
  const result={asarSha256:hash('new app'),rhythm:{lanes:6}};
  files.set('resources/app.asar',[7,result.asarSha256]);
  const built=describe(files,'38.8.6',result);
  assert.deepEqual(built,describe(new Map([...files].reverse()),'38.8.6',result));
  assert.equal(built.proof.manifestSha256,hash(built.manifest));
  assert.ok(built.proof.packagedPython&&!built.proof.signed&&!built.proof.updater);
  assert.throws(()=>describe(files,'38.8.6',{...result,asarSha256:hash('previous app')}),/Changed application/);
  files.delete('resources/python/Lib/venv/scripts/nt/python.exe');
  assert.throws(()=>describe(files,'38.8.6',result),/Missing CPython/);
});

test('verify rehashes every file and rejects added, missing, changed and linked output',t=>{
  const entry={name:'app.asar',isFile:()=>true,isDirectory:()=>false,isSymbolicLink:()=>false};
  const bytes=Buffer.from('current');
  const files=new Map([[entry.name,[bytes.length,hash(bytes)]]]);
  let entries=[entry];
  t.mock.method(fs,'readdirSync',()=>entries);
  t.mock.method(fs,'statSync',()=>({size:bytes.length}));
  t.mock.method(fs,'readFileSync',()=>bytes);
  verifyFiles('fixture',files);
  assert.throws(()=>verifyFiles('fixture',new Map([[entry.name,[bytes.length,hash('changed')]]])),/differs/);
  entries=[];
  assert.throws(()=>verifyFiles('fixture',files),/Missing/);
  entries=[entry,{...entry,name:'FuFumidi.update.exe'}];
  assert.throws(()=>verifyFiles('fixture',files),/Unexpected/);
  entries=[{...entry,isSymbolicLink:()=>true}];
  assert.throws(()=>verifyFiles('fixture',files),/Unexpected/);
});

test('local assembler never invokes an application, installer, network or cleanup',()=>{
  const code=['candidate-local.cjs','candidate-python.cjs'].map(n=>fs.readFileSync(path.join(__dirname,n),'utf8')).join('\n');
  assert.doesNotMatch(code,/\b(?:taskkill|child_process|execSync|execFileSync|spawn|spawnSync|fetch|rmSync|unlinkSync|renameSync)\b/);
  assert.match(code,/COPYFILE_EXCL/);
  assert.match(code,/fs\.openSync\(output\(name\),'wx'\)/);
  assert.match(code,/sourceManifest\(base\)/);
  assert.match(code,/verifyCandidate\(app,manifest\)/);
});

// Optional read-only checks in a release worktree. Never assemble a candidate
// or launch an installer, even when the full portable archive is present.
if(process.env.FUFUMIDI_QA783_READ_PORTABLE==='1') {
  test('current renderer reaches guide, training and six-key code from index.html',t=>{
    const dir='renderer/dist/assets';
    const manifest=new Set(modules);
    for(const name of fs.readdirSync(path.join(root,dir)))manifest.add(dir+'/'+name);
    for(const name of modules)assert.ok(fs.statSync(path.join(root,name)).isFile(),name);
    const result=checkEntryGraph(manifest,name=>fs.readFileSync(path.join(root,name),'utf8'));
    assert.equal(result.lanes,6);
    const base=yaml.load(fs.readFileSync(path.join(root,'electron-builder.yml'),'utf8'));
    const resources=projectResources(base);
    for(const name of resources) {
      const src=path.join(root,name);
      assert.equal(path.relative(src,fs.realpathSync.native(src)),'',name);
      assert.ok(fs.lstatSync(src).isFile()&&fs.statSync(src).size>0,name);
    }
    t.diagnostic(result.entry+' reaches '+result.reachableScripts+' scripts, '+resources.length+' current runtime resources');
  });
  test('7.8.3 accepts exactly the prior 7.8.2 release and its pinned local installer',t=>{
    const baselines=require('../release-baselines.cjs');
    const {checkReleaseBases}=require('../release-updates.cjs');
    const {hashFile}=require('../../main/update-transaction.js');
    const version='7.8.3',prior=baselines.previousStable(version);
    assert.equal(prior.version,'7.8.2');
    assert.deepEqual(baselines(version),['7.8.2']);
    assert.throws(()=>baselines.checkSelection(version,['7.8.1','7.8.2']),/previous stable/);
    assert.throws(()=>checkReleaseBases(version,''),/FUFUMIDI_UPDATE_BASES/);
    const installer=path.join(root,'release/publish-7.8.2/FuFumidi-Setup-7.8.2.exe');
    assert.equal(hashFile(installer),prior.installerSHA256);
    t.diagnostic('7.8.2 setup sha256 '+prior.installerSHA256);
  });
  test('previous release passes the installer, blockmap and signed update gates without using a signing key',async t=>{
    const {checkInstaller,installerName,signedPair}=require('../release-updates.cjs');
    const folder=path.join(root,'release/publish-7.8.2'),previous='7.8.2';
    await checkInstaller(folder,previous,installerName(folder,previous));
    for(const [file,manifest] of [['FuFumidi.Install.exe','update-manifest.json'],
      ['FuFumidi.Update.zip','update-transaction-manifest.json'],
      ['FuFumidi.Update.from-7.8.1.zip','update-transaction-from-7.8.1.json']]) {
      const digest=await signedPair(folder,previous,file,manifest);
      t.diagnostic('7.8.2 '+file+' signed sha256 '+digest);
      await assert.rejects(signedPair(folder,'7.8.3',file,manifest),/Wrong release file/);
    }
  });
  test('the actual portable ZIP yields only CPython and every required offline component',async t=>{
    const inventory=inventoryOfFiles();
    await readPython(root,inventory,null);
    let bytes=0;
    for(const [name,[size]] of inventory.files) {
      assert.ok(name.startsWith('resources/python/'),name);
      bytes+=size;
    }
    for(const name of runtimeFiles)assert.ok(inventory.files.get('resources/python/'+name)?.[0],name);
    t.diagnostic(inventory.files.size+' Python files, '+bytes+' bytes, portable sha256 '+portableSha256);
  });
}
