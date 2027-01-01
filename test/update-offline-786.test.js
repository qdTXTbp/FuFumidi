'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const tx = require('../main/update-transaction');
const offline = require('../main/update-offline');
const {entries} = require('../scripts/update-offline.cjs');
const policy = require('../scripts/runtime-policy786.cjs');
const audit = require('../scripts/audit-runtime786.cjs');

test('7.8.6 supplement can only replace its fixed 19 application entries through an old worker', ()=>{
  const paths = offline.inventory().flatMap(g=>g.files.map(f=>g.stage+'/'+f.path));
  assert.equal(new Set(paths).size,19);
  for(const entry of paths) {
    assert.ok(tx.allowedFile(entry));
    assert.ok(!tx.allowedFile(entry+'.old'));
    assert.ok(!tx.allowedFile(entry.toUpperCase()));
  }
  for (const entry of ['resources/python/python.exe','resources/models/dettato/config.json',
      'FuFumidiData/settings.json', offline.PREFIX+'/new.dll',offline.PREFIX+'/../old.dll',
      offline.PREFIX+'/moduleconf/__init__.py:ads']) assert.equal(tx.allowedFile(entry),false,entry);
  assert.equal(entries('never-read','7.8.7','7.8.6').size,0);
});

test('missing or conflicting CPU resources stop preflight before any writes',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fu-offline786-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const dataRoot=path.join(root,'FuFumidiData');
  const put=(name,bytes='x')=>{
    const dst=path.join(root,name);
    fs.mkdirSync(path.dirname(dst),{recursive:true});
    fs.writeFileSync(dst,bytes,{flag:'wx'});
  };
  put('FuFumidiData/settings.json','keep');
  assert.throws(()=>offline.preflight(root,dataRoot),/完整安装包/);
  put(offline.PREFIX+'/unknown.bin');
  assert.throws(()=>offline.promote(root,dataRoot),/未知补件/);
  assert.throws(()=>offline.promote(root,path.join(root,'resources')),/重叠/);
  assert.equal(fs.readFileSync(path.join(dataRoot,'settings.json'),'utf8'),'keep');
  assert.ok(!fs.existsSync(path.join(root,'resources/models')));
  assert.ok(fs.existsSync(path.join(root,offline.PREFIX,'unknown.bin')));
  const group=offline.inventory()[0];
  put(group.dest+'/LICENSE');
  assert.throws(()=>offline.canonical(root,group),/完整安装包/);
  assert.equal(fs.readFileSync(path.join(root,group.dest,'LICENSE'),'utf8'),'x');
});

test('release policy rejects test data, legacy weights, unknown binaries, GPUs and personal media',()=>{
  for (const name of ['resources/app.asar.unpacked/engine/nmp.onnx','resources/models/basic_pitch_quant.onnx',
    'resources/python/Lib/site-packages/payload/secret.pt','resources/python/Lib/site-packages/torch/lib/torch_cuda.dll',
    'resources/python/Lib/site-packages/moduleconf-0.1.4.dist-info/direct_url.json','resources/app.asar.unpacked/engine/tests/record.py',
    'resources/app.asar.unpacked/engine/singing/openutau/native/win-arm64/worldline.dll',
    'resources/private.key','resources/default_app.asar','resources/python/Lib/site-packages/user.mp3',
    'resources/python/Lib/site-packages/my.ogg','resources/python/Lib/site-packages/test/dump.bin',
    'FuFumidiData/files/song.mid','release/win-unpacked/resources/app.asar','models/foreign.ckpt','backups/previous.pth',
    'resources/app.asar.unpacked/offline-786/dettato/LICENSE']) {
      assert.ok(policy.physicalViolation(name),name);
    }
  for (const name of ['resources/python/Lib/site-packages/certifi/cacert.pem',
    'resources/python/Lib/site-packages/pip/_vendor/certifi/cacert.pem',
    'resources/python/Lib/site-packages/transkun/pretrained/2.0.pt',
    'resources/app.asar.unpacked/engine/singing/openutau/classic/data/mel.onnx',
    'resources/python/Lib/site-packages/onnxruntime/capi/onnxruntime.dll',
    'resources/models/dettato/dettato/config.json','resources/python/Lib/venv/scripts/nt/python.exe']) {
      assert.equal(policy.physicalViolation(name),undefined,name);
    }
  const rows=Array.from(policy.pinned, ([name,spec])=>({name,...spec}));
  const model = rows.find(r=>r.name.endsWith('/2.0.pt'));
  model.sha256='a'.repeat(64);
  assert.ok(policy.verifyPhysical(rows).some(([n])=>n===model.name));
  const problems=[];
  assert.equal(audit.duplicateReport([model,{...model,name:'asar/engine/duplicate.pt'}],problems).length,1);
  assert.match(problems[0][1],/duplicate/);
});

test('comparison measures retained copies by digest rather than filename',()=>{
  const size=2**20, first={name:'first',sha256:'a',bytes:size};
  const base={bytes:2*size,version:'7.8.5',total:{python:2*size},ledger:[first,{...first,name:'second'}]};
  const delta=audit.diffReport([first],base,size,{python:size});
  assert.equal(delta.retainedSingleCopyBytes,size);
  assert.equal(delta.netBytes,-size);
  assert.equal(delta.changedUncompressedBytes,0);
});

test('retired inventory never nominates user files, caches or shared bytes',()=>{
  const p='resources/python/Lib/site-packages/basic_pitch/';
  const ledger=['resources/models/basic_pitch_quant.onnx','resources/app.asar.unpacked/engine/engine_basic.py',
    p+'__init__.py',p+'__pycache__/sample.pyc','FuFumidiData/models/basic_pitch_quant.onnx',
    'resources/models/other.onnx',p+'../unknown.py'].map((name,i)=>({name,sha256:String(i).repeat(64),bytes:100+i}));
  const baseline={version:'7.8.5',total:{},bytes:721,ledger};
  const remaining=[{...ledger[2],name:'resources/python/Lib/site-packages/helper.py'}];
  const delta=audit.diffReport(remaining,baseline,102,{});
  assert.deepEqual(delta.retiredReviewOnly,ledger.slice(0,2));
  assert.equal(delta.retiredReviewBytes,201);
});
