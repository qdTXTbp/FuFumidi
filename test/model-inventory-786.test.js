'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {inventory} = require('../scripts/model-inventory.cjs');
const {buildModelRegistry} = require('../main/models');

test('all resource and transcription choices have a traceable acquisition record', async () => {
  const {catalog,catalogId} = await import('../frontend/src/core/transcribe-models.js');
  const rows = inventory();
  assert.equal(rows.length, new Set(rows.map(r=>r.key)).size);
  const ids = new Set(rows.filter(r=>r.key.startsWith('transcribe/')).map(r=>r.id));
  for (const [model] of [...catalog.universal,...catalog.piano]) {
    for (const size of ['small','medium','large']) assert.ok(ids.has(catalogId(model,size)), model);
  }
  for (const spec of Object.values(buildModelRegistry()))
    assert.ok(rows.some(r=>r.id===spec.id && r.key===spec.kind+'/'+spec.id));
  assert.equal(rows.find(r=>r.id==='dettato').bytes,112835037);
  assert.equal(rows.find(r=>r.id==='dettato').files.length,9);
  assert.ok(rows.every(r=>!r.tested));
  assert.ok(rows.filter(r=>r.delivery==='external').every(r=>r.verification==='unverified'));
  assert.ok(rows.filter(r=>r.key.startsWith('rvc/')).length>0);
});

test('a dynamic catalog does not silently omit unlisted files or discard static records',()=>{
  const rows=inventory({vocal:{'a-vocal':{model:'a.ckpt',size:123,sha256:'2'.repeat(64)}}});
  assert.equal(rows.find(r=>r.key==='msst/a-vocal').bytes,123);
  assert.ok(rows.some(r=>r.delivery==='needs-manifest'));
  assert.throws(()=>inventory({multi:{broken:{}}}),/Missing MSST/);
});

test('MIROS volumes have individual digest identities in the original archive order',()=>{
  const m=buildModelRegistry().miros;
  assert.equal(m.parts.length,6);
  assert.equal(new Set(m.partDigests).size,m.parts.length);
  assert.equal(m.partSizes.reduce((x,y)=>x+y,0),m.size);
  for (const [i,url] of m.parts.entries()) {
    assert.ok(url.endsWith('.z0'+(i+1)));
    assert.match(m.partDigests[i],/^[0-9a-f]{64}$/);
  }
});

test('pinned member bytes, imported native CLI and separate device candidates are auditable',()=>{
  const rows = Object.fromEntries(inventory().map(r=>[r.key,r]));
  const native=rows['transcribe/dettato_native'];
  assert.equal(native.delivery,'archive');
  assert.deepEqual(native.devices,['cpu','vulkan']);
  assert.equal(native.version,require('../engine/dettato-native-lock.json').commit);
  assert.equal(rows['transcribe/transkun'].bytes,56409760);
  assert.equal(rows['transcribe/aria_amt'].files[0].name,'piano-medium-double-1.0.safetensors');
  const miros=rows['transcribe/miros'];
  assert.equal(miros.files.length,6);
  assert.equal(miros.bytes,5364504192);
  assert.ok(miros.files.every((f,i)=>f.sha256===buildModelRegistry().miros.partDigests[i]));
  const pt=rows['transcribe/piano_transcription'];
  const lock=require('../scripts/runtime-weights-lock.json')['resources/models/piano_transcription/note_F1=0.9677_pedal_F1=0.9186.pth'];
  assert.equal(pt.files[0].sha256,lock.sha256);
  assert.equal(pt.bytes,lock.bytes);
  assert.equal(rows['transcribe/dettato'].version,'2.0.1');
  assert.equal(rows['transcribe/tsumugi_chords'].files.length,55);
  assert.deepEqual(rows['transcribe/audio_tagger'].devices,['cpu']);
  assert.equal(rows['transcribe/beat_this'].devices,null);
});

test('runtime artifacts use install pins and upstream terms remain visible through mirrors',()=>{
  const rows = Object.fromEntries(inventory().map(r=>[r.key,r]));
  assert.equal(rows['runtime/cuda'].files.length,4);
  assert.equal(rows['runtime/cuda-legacy'].files.length,4);
  assert.ok(rows['runtime/cuda'].files.some(f=>f.name.includes('+cu128-')));
  assert.equal(rows['runtime/dml'].verification,'sha256');
  assert.equal(rows['runtime/ds-studio'].verification,'sha256');
  assert.equal(rows['omr/audiveris'].bytes,85062430);
  for(const id of ['muscriptor_small','muscriptor_medium','muscriptor_large','aria_amt','tsumugi_chords']){
    const spec=rows['transcribe/'+id];
    assert.equal(spec.requiresConfirmation,true,id);
    assert.match(spec.terms,/^https:\/\/huggingface\.co\//);
    assert.match(spec.authorization,/CC BY-NC/);
  }
});

test('release inventory separates bundled weights from repair packages and lists ROCm', () => {
  const rows = Object.fromEntries(inventory().map(row => [row.key, row]));
  const rocm = rows['runtime/rocm'];
  assert.equal(rocm.delivery, 'installer');
  assert.deepEqual(rocm.devices, ['rocm']);
  assert.equal(rocm.tested, false);
  const tagger = rows['transcribe/audio_tagger'];
  assert.equal(tagger.delivery, 'archive');
  assert.equal(tagger.files.length, 1);
  assert.deepEqual(tagger.bundledFiles.map(f => f.name).sort(), [
    'resources/models/audio-tagger-ced/model.int8.onnx',
    'resources/models/audio-tagger/model.int8.onnx',
  ]);
  for (const file of tagger.bundledFiles) {
    assert.match(file.sha256, /^[0-9a-f]{64}$/);
    assert.ok(file.bytes > 0);
  }
  const piano = rows['transcribe/piano_transcription'];
  assert.equal(piano.bundledFiles.length, 1);
  assert.equal(piano.bundledFiles[0].sha256, piano.files[0].sha256);
  assert.equal(piano.bundledFiles[0].bytes, piano.bytes);
});
