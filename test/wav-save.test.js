'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { EventEmitter } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const { registerWavSave } = require('../main/wav-save');
const settings = require.resolve('../main/settings');
require.cache[settings] = { loaded: true, exports: { readSettings: () => ({}) } };

function setup(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(),'mix-'));
  t.after(() => fs.rmSync(folder, { recursive:true, force:true }));
  const dest = path.join(folder,'current.wav');
  fs.writeFileSync(dest, 'prior');
  const owner = new EventEmitter();
  owner.isDestroyed = () => false;
  let handle;
  const ipcMain = { handle: (_, fn) => { handle = fn; } };
  const dialog = { showSaveDialog: async () => ({ filePath:dest }) };
  registerWavSave({ipcMain, dialog, app:{getPath:() => folder}});
  const send = (msg, sender = owner) => handle({sender},msg);
  return {dest, folder, owner, send, dialog};
}

function audio(length) {
  const left = new Float32Array(length).fill(-.75);
  const right = new Float32Array(length).fill(.25);
  left[0] = -2; right[length-1] = 2;
  return { length, sampleRate:48000, numberOfChannels:2, getChannelData:c => c ? right : left };
}

test('streaming mix export writes exact bounded interleaved stereo and preserves old file until finish', async t => {
  const { wavSource, saveWavBlocks } = await import('../frontend/src/core/wav_export.js');
  const {dest, folder, send, owner} = setup(t);
  const chunks = [], source = wavSource(audio(655361));
  const result = await saveWavBlocks(msg => {
    assert.equal(fs.readFileSync(dest,'utf8'),'prior');
    if (msg.bytes) chunks.push(msg.bytes.buffer.byteLength);
    return send(msg);
  },'test.wav',source);
  assert.equal(result.path,dest);
  assert.deepEqual(chunks,[44,1048576,1048576,524292]);
  const bytes = fs.readFileSync(dest);
  assert.equal(bytes.length,source.size);
  assert.equal(bytes.readUInt32LE(24),48000);
  assert.equal(bytes.readInt16LE(44),-32768);
  assert.equal(bytes.readInt16LE(44+1048576),-24576);
  assert.equal(bytes.readInt16LE(46+1048576),8191);
  assert.equal(bytes.readInt16LE(bytes.length-2),32767);
  assert.deepEqual(fs.readdirSync(folder),['current.wav']);
  assert.equal(owner.listenerCount('destroyed'),0);
});

test('direct voice path copies only the bounded byte view and handles canceled dialog', async t => {
  const { wavSource, saveWavBlocks } = await import('../frontend/src/core/wav_export.js');
  const {dest, send, dialog} = setup(t);
  const bytes = Buffer.concat(Array.from(wavSource(audio(300000)).blocks()));
  const source = wavSource(Buffer.concat([Buffer.alloc(300),bytes]).subarray(300));
  for (const chunk of source.blocks()) assert.equal(chunk.length,chunk.buffer.byteLength);
  assert.equal((await saveWavBlocks(send,'test.wav',source)).ok,true);
  assert.deepEqual(fs.readFileSync(dest),bytes);
  dialog.showSaveDialog = async () => ({canceled:true});
  assert.equal((await saveWavBlocks(send,'cancel.wav',source)).canceled,true);
});

for (const scenario of ['offset','oversize','truncated','changed','invalid','cancel']) {
  test('staged WAV does not overwrite destination on ' + scenario, async t => {
    const { wavSource } = await import('../frontend/src/core/wav_export.js');
    const {dest, folder, send} = setup(t);
    const source = wavSource(audio(30));
    const {id} = await send({op:'begin',name:'test.wav',size:source.size});
    const bytes = Buffer.concat([...source.blocks()]);
    const bad = await send({op:'write',id,offset:0,bytes},new EventEmitter());
    assert.equal(bad.ok,false);
    if (scenario === 'invalid') bytes.fill(0);
    const r = await send({op:'write',id,offset:scenario === 'offset' ? 1 : 0,
      bytes:scenario==='oversize'?new Uint8Array(1048577):scenario==='truncated'?bytes.subarray(0,40):bytes});
    if (scenario === 'changed') fs.writeFileSync(dest,'external edit');
    const end = r.ok ? await send({op:scenario==='cancel'?'cancel':'finish',id}) : r;
    assert.equal(end.ok,false);
    assert.equal(fs.readFileSync(dest,'utf8'),scenario==='changed'?'external edit':'prior');
    assert.deepEqual(fs.readdirSync(folder),['current.wav']);
  });
}

test('interrupted renderer cleans temporary files and discards token', async t => {
  const {folder,owner,send} = setup(t);
  const {id} = await send({op:'begin', name:'test.wav',size:1300});
  owner.emit('destroyed');
  for (let i=0;i<100 && fs.readdirSync(folder).length>1;i++) await wait(10);
  assert.deepEqual(fs.readdirSync(folder),['current.wav']);
  assert.equal((await send({op:'finish',id})).ok,false);
});

test('encoder error cancels before publishing partial data', async t => {
  const { wavSource, saveWavBlocks } = await import('../frontend/src/core/wav_export.js');
  const {folder,send} = setup(t);
  const input = audio(300000);
  input.getChannelData(0)[290000] = NaN;
  await assert.rejects(saveWavBlocks(send,'test.wav',wavSource(input)),/无效/);
  assert.deepEqual(fs.readdirSync(folder),['current.wav']);
});
