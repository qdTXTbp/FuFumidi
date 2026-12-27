'use strict';

// Exercise the real IPC, installer, hash validation and FastDL without
// downloading or redistributing model files. Only the HTTP bodies are tiny.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { packs, COMMUNITY } = require('../main/rvc-packs');
const digest = data => crypto.createHash('sha256').update(data).digest('hex');

let data;
const filename = require.resolve('../main/paths');
require.cache[filename] = { id: filename, filename, loaded: true, exports: {
  dataRoot: () => data,
  modelsDir: () => path.join(data, 'models'),
} };
const { registerRvcIpc } = require('../main/rvc');

function fixture(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'fufu-rvc-'));
  data = folder;
  const root = path.join(folder, 'models', 'rvc');
  const originals = packs.slice();
  t.after(() => {
    packs.splice(0, packs.length, ...originals);
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const payloads = new Map(), transfers = [], events = [], pages = [], routes = new Map();
  for (const [i, spec] of originals.entries()) {
    const components = spec.components.map(part => {
      const bytes = Buffer.alloc(8192, i + part.path.length);
      payloads.set(part.url, bytes);
      return { ...part, sha256: digest(bytes), size: bytes.length };
    });
    packs[i] = { ...spec, components, size: components.reduce((s, c) => s + c.size, 0) };
  }
  const fetch = async url => {
    const bytes = payloads.get(url.replace('https://hf-mirror.com/', 'https://huggingface.co/'));
    assert.ok(bytes, 'unexpected request ' + url);
    transfers.push(url);
    return new Response(bytes, { headers: { 'content-length': String(bytes.length) } });
  };
  t.mock.method(globalThis, 'fetch', fetch);
  const webContents = { isDestroyed: () => false, send(channel, e) {
    if (channel === 'rvc:downloadProgress') events.push(e);
  } };
  registerRvcIpc({
    ipcMain: { handle: (key, fn) => routes.set(key, fn) }, net: { fetch },
    shell: { openExternal: url => pages.push(url) },
    BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false, webContents }] },
    sha256File: async file => digest(fs.readFileSync(file)),
  });
  const run = (key, ...args) => routes.get('rvc:' + key)({}, ...args);
  const item = async id => (await run('downloadStatus')).items.find(row => row.id === id);
  return { root, run, item, transfers, payloads, events, pages, webContents, folder };
}

test('RVC downloads only accept pinned releases, restrict links and check upstream terms', async t => {
  assert.ok(packs.some(p => p.kind === 'voice' && p.f0));
  assert.ok(packs.some(p => p.kind === 'voice' && p.f0 === false));
  assert.equal(new Set(packs.map(p => p.id)).size, packs.length);
  for (const spec of packs) {
    assert.ok(spec.source && spec.license && spec.credit && spec.terms);
    assert.equal(spec.size, spec.components.reduce((n, p) => n + p.size, 0));
    for (const part of spec.components) {
      assert.match(part.sha256, /^[a-f0-9]{64}$/);
      assert.match(part.url, /^https:\/\/huggingface\.co\/[^/]+\/[^/]+\/resolve\/[a-f0-9]{40}\//);
    }
  }
  const { run, folder, pages, transfers } = fixture(t);
  const unknown = 'https://invalid.example/test.pth';
  fs.writeFileSync(path.join(folder, 'rvc-catalog.json'), JSON.stringify({
    generated: '2999', models: [
      { id: 'rvc:community', engine: 'rvc', url: unknown },
      { id: 'disabled', engine: 'rvc', supported: false }, { id: 'other', engine: 'ddsp' },
    ],
  }));
  assert.deepEqual((await run('catalog')).catalog.models.map(m => m.id), ['rvc:community']);
  for (const id of ['rvc:community', unknown, '../rvc', { url: unknown }]) {
    assert.equal((await run('download', id, true)).ok, false);
  }
  for (const consent of [false, 'true', 1, undefined]) {
    assert.equal((await run('download', 'rvc-hubert', consent)).ok, false);
  }
  assert.equal((await run('openCatalogPage', unknown)).ok, false);
  assert.ok((await run('openCatalogPage', COMMUNITY)).ok);
  assert.deepEqual(pages, [COMMUNITY]);
  assert.deepEqual(transfers, []);
});

test('RVC dependencies go to the engine paths, voices activate atomically and can be removed', async t => {
  const { run, item, root, transfers, events } = fixture(t);
  const status = await run('downloadStatus');
  assert.equal(status.items.length, packs.length);
  assert.ok(status.items.every(s => s.state === 'missing' && !s.components));
  await Promise.all(['rvc-hubert', 'rvc-rmvpe'].map(async id => {
    assert.ok((await run('download', id, true)).ok);
    assert.equal((await item(id)).state, 'ready');
  }));
  assert.equal(transfers.length, 4);
  assert.ok(transfers.every(url => new URL(url).hostname === 'hf-mirror.com'));
  for (const file of ['hubert_base/pytorch_model.bin', 'hubert_base/config.json', 'hubert_base/preprocessor_config.json', 'rmvpe.pt']) {
    assert.ok(fs.statSync(path.join(root, 'assets', file)).isFile());
  }
  assert.deepEqual((await run('list')).models, []);
  for (const id of ['vctk-all-f-rmvpe', 'aiso-howatto']) {
    const spec = packs.find(s => s.id === id);
    const first = run('download', id);
    assert.ok((await run('download', id)).active);
    assert.ok((await first).ok);
    assert.ok(events.at(-1).done && events.at(-1).percent === 100);
    const model = (await run('list')).models[0];
    assert.ok(model.ready && !model.external);
    assert.equal(model.f0, spec.f0);
    assert.equal(model.catalogId, id);
    assert.equal(model.defaults.indexRate, 0);
    assert.equal(model.license, spec.license);
    assert.equal(digest(fs.readFileSync(path.join(model.dir, model.files.model))), spec.components[0].sha256);
    transfers.length = 0;
    assert.equal((await run('download', id)).existed, true);
    assert.deepEqual(transfers, []);
    assert.equal((await run('remove', id)).removedPhysical, true);
    assert.equal((await item(id)).state, 'missing');
  }
  assert.equal((await item('rvc-hubert')).state, 'ready');
});

test('RVC cancellation and invalid hashes leave no active or partial model, retry succeeds', async t => {
  const { run, item, root, webContents, payloads, events } = fixture(t);
  const id = 'vctk-all-f-harvest';
  const send = webContents.send;
  webContents.send = (channel, e) => {
    send(channel, e);
    if (e.received > 0 && !e.done) {
      webContents.send = send;
      void run('cancelDownload', id);
    }
  };
  assert.ok((await run('download', id)).canceled);
  assert.ok(events.at(-1).canceled && events.at(-1).done);
  assert.equal((await item(id)).state, 'missing');
  assert.deepEqual(fs.readdirSync(root), []);
  const part = packs.find(p => p.id === id).components[0];
  const expected = payloads.get(part.url);
  payloads.set(part.url, Buffer.alloc(part.size));
  assert.match((await run('download', id)).error, /校验失败/);
  assert.deepEqual((await run('list')).models, []);
  assert.deepEqual(fs.readdirSync(root), []);
  payloads.set(part.url, expected);
  assert.ok((await run('download', id)).ok);
  assert.equal((await item(id)).state, 'ready');
});

test('RVC installation never overwrites an occupied directory or a referenced local model', async t => {
  const { run, item, root, transfers, folder } = fixture(t);
  const id = 'aiso-kakkoii';
  const userDir = path.join(folder, 'my-voice');
  fs.mkdirSync(userDir);
  const original = path.join(userDir, 'model.pth');
  fs.writeFileSync(original, 'owned by user');
  assert.ok((await run('importFolder', userDir, { id })).ok);
  assert.equal((await item(id)).state, 'occupied');
  assert.equal((await run('download', id)).ok, false);
  assert.equal((await run('remove', id)).removedPhysical, false);
  assert.equal(fs.readFileSync(original, 'utf8'), 'owned by user');
  fs.mkdirSync(path.join(root, 'assets'));
  const local = path.join(root, 'assets', 'rmvpe.pt');
  fs.writeFileSync(local, 'local file');
  assert.equal((await item('rvc-rmvpe')).state, 'occupied');
  assert.equal((await run('download', 'rvc-rmvpe', true)).ok, false);
  assert.equal(fs.readFileSync(local, 'utf8'), 'local file');
  assert.deepEqual(transfers, []);
});

test('RVC ignores TTS and DDSP imports, keeps dependencies out of voice folders and survives window closure', async t => {
  const { run, root, folder, webContents } = fixture(t);
  const voice = path.join(folder, 'assets');
  fs.mkdirSync(voice);
  fs.writeFileSync(path.join(voice, 'sovits.pth'), 'sovits');
  fs.writeFileSync(path.join(voice, 'gpt.ckpt'), 'gpt');
  assert.match((await run('importFolder', voice)).error, /GPT-SoVITS/);
  const ddsp = path.join(folder, 'ddsp');
  fs.mkdirSync(ddsp);
  fs.writeFileSync(path.join(ddsp, 'config.yaml'), 'config');
  fs.writeFileSync(path.join(ddsp, 'model.pt'), 'ddsp');
  assert.equal((await run('importFolder', ddsp)).ok, false);
  const model = path.join(folder, 'assets.pth');
  fs.writeFileSync(model, 'fixture');
  const imported = await run('importFiles', { model });
  assert.ok(imported.ok);
  assert.notEqual(imported.model.id, 'assets');
  webContents.send = () => { throw new Error('renderer gone'); };
  assert.ok((await run('download', 'rvc-rmvpe', true)).ok);
  assert.ok((await run('remove', imported.model.id)).removedPhysical);
  assert.ok(fs.statSync(path.join(root, 'assets', 'rmvpe.pt')).isFile());
});
