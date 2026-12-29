'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const yaml=require('js-yaml');
const {acceptable,checkRhythm,root}=require('./candidate-gate.cjs');
const {qaConfig,freshFolder}=require('./candidate.cjs');

test('the candidate keeps release file selectors but cannot copy the production Python, models or updater',()=>{
  const base=yaml.load(fs.readFileSync(path.join(root,'electron-builder.yml'),'utf8'));
  const copy=structuredClone(base);
  const output=path.join(root,'unused');
  const cfg=qaConfig(base,output);
  assert.equal(cfg.directories.output,output);
  assert.equal(cfg.electronVersion,base.electronVersion);
  assert.deepEqual(cfg.files,base.files);
  assert.deepEqual(cfg.asarUnpack,base.asarUnpack);
  assert.deepEqual(cfg.extraResources.map(r=>r.from),['build/icon.png']);
  assert.deepEqual(cfg.extraFiles,[]);
  assert.ok(base.extraResources.some(r=>r.from==='resources/python'));
  assert.ok(base.extraResources.some(r=>r.from==='resources/models'));
  assert.deepEqual(base,copy);
  for(const option of [{extends:'unknown.yml'},{npmRebuild:true},{files:['**/*','private.txt']}])
    assert.throws(()=>qaConfig({...base,...option},output),/policy/);
  assert.throws(()=>freshFolder('relative'),/absolute/);
  assert.throws(()=>freshFolder(root),/outside/);
  assert.throws(()=>freshFolder(path.join(root,'test-candidate')),/outside/);
  assert.throws(()=>freshFolder(path.dirname(root)),/outside/);
});

test('candidate rejects QA, old release archives, private files and hidden dependency toolchains',()=>{
  for(const name of ['main.js','main/ai-credentials.js','engine/engine_dialogue.py','plugins/plugin-dev.html',
    'main/rhythm.js','renderer/dist/assets/index-12345678.js','renderer/vendor/soundfonts/GeneralUser.sf2',
    'node_modules/sql.js/LICENSE','node_modules/sql.js/AUTHORS','node_modules/sql.js/dist/sql-wasm.wasm'])
    assert.ok(acceptable(name),name);
  for(const name of ['experiments/drums.py','scripts/qa783/fixture.bin','release.old/app.asar','community/rhythm/README.md',
    'patches/hotpatch.zip','renderer/dist/backup.asar','engine/diffsinger/studio/tests/test_studio.py',
    'engine/.pytest_cache/index','renderer/dist/FuFumidiData/notes.txt','main/.env','main/secret.pfx',
    'main/studio.sqlite','renderer/dist/user-midi.mid','node_modules/sql.js/.devcontainer/Dockerfile',
    'main/private.fufu','main/../export.js','engine\\unsafe','C:/app.js','renderer/dist/test-results/log.txt'])
    assert.ok(!acceptable(name),name);
});

test('release selectors exclude legacy payloads without dropping nested runtime patches or licences',()=>{
  const base=yaml.load(fs.readFileSync(path.join(root,'electron-builder.yml'),'utf8'));
  const removed=name=>base.files.slice(1).some(rule=>path.posix.matchesGlob(name,rule.slice(1)));
  for(const name of ['experiments/demo.py','scripts/qa783/log.txt','test-results/log.txt','run-dev.cmd',
    'engine/diffsinger/studio/tests/test_studio.py','patches/hotpatch.zip','electron-builder.unpacked.yml',
    'node_modules/sql.js/.devcontainer/devcontainer.json','node_modules/sql.js/.eslintrc.js',
    'node_modules/sql.js/.jsdoc.config.json','node_modules/sql.js/.nojekyll','node_modules/sql.js/eslint.config.cjs'])
    assert.ok(removed(name),name);
  for(const name of ['plugins/plugin-dev.html','engine/patches/bundle.patch','engine/rvc/vendor/rvc/LICENSE.upstream',
    'node_modules/sql.js/LICENSE','node_modules/sql.js/AUTHORS','node_modules/sql.js/dist/sql-wasm.wasm','LICENSE'])
    assert.ok(!removed(name),name);
});

function fixture() {
  const legacy='a.preferences?.lanes===4&&(delete a.preferences.lanes,c=!0);'+
    'const old=v=>allowed.includes(v?.kind)&&(list.has(v.id)||v.lanes===4);put("submissions",v=>!old(v))';
  const chart='x?.lanes===6;const current={lanes:6,algorithm:2}';
  const view='const keys=["KeyA","KeyS","KeyD","KeyJ","KeyK","KeyL"];'+
    'open("FuFumidi-Rhythm",2);const state={lanes:6};"badReplay";"invalidChart";'+legacy;
  const files={
    'main/rhythm.js':'if(r.lanes!==6)throw Error("badCatalog")',
    'renderer/dist/index.html':'<script src="./assets/index-aaaaaaaa.js"></script>',
    'renderer/dist/assets/index-aaaaaaaa.js':'import("./ViewRhythm-bbbbbbbb.js")',
    'renderer/dist/assets/ViewRhythm-bbbbbbbb.js':view+';import("./RhythmSettings-cccccccc.js");import("./RhythmStudio-dddddddd.js");import("./chart-eeeeeeee.js")',
    'renderer/dist/assets/RhythmStudio-dddddddd.js':'"six"',
    'renderer/dist/assets/RhythmSettings-cccccccc.js':'"six"',
    'renderer/dist/assets/chart-eeeeeeee.js':chart,
  };
  return {files,check:()=>checkRhythm(key=>files[key],Object.keys(files))};
}

test('six-key controls must be reachable from the live entry. Migration checks are not playable chart options',()=>{
  const {files,check}=fixture();
  assert.equal(check().lanes,6);
  files['renderer/dist/assets/index-aaaaaaaa.js']='"six"';
  assert.throws(check,/Missing active/);
});

test('reject old controls, duplicate stale bundles, missing schema gates and retired chart defaults',()=>{
  for(const old of ['const user={lanes:4}','if(settings.lanes===4)run()','"四键"', '["KeyD","KeyF","KeyJ","KeyK"]']) {
    const {files,check}=fixture();
    files['renderer/dist/assets/RhythmSettings-cccccccc.js']=old;
    assert.throws(check,/Retired/);
  }
  for(const [name,text] of [['renderer/dist/assets/ViewRhythm-ffffffff.js','"six"'],
    ['renderer/dist/assets/chart-eeeeeeee.js','{}'],['main/rhythm.js','{}']]) {
    const {files,check}=fixture();
    files[name]=text;
    assert.throws(check);
  }
});
