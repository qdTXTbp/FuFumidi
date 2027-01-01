'use strict';

// Exercise the main-process IPC handlers and FastDL together. Only the download
// payloads, network and user-data services are replaced. No external downloads.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const packs = require('../main/model-packs');
const separation = require('../main/separation-packs');
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

const paths = {};
for (const [name, exports] of Object.entries({
  paths, settings: { readSettings: () => ({}) }, log: { write() {} }, rvc: { list: () => [] },
})) {
  const filename = require.resolve('../main/' + name);
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
}
const { registerModelsIpc } = require('../main/models');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fufu-pack-ipc-'));
  paths.bundledModelsDir=()=>path.join(root,'bundle');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const handlers = new Map(), payloads = new Map(), transfers = [], progress = [];
  const run = (action, id) => handlers.get('model:' + action)({ sender: {} }, id);
  const item = async id => (await run('list')).find(m => m.id === id);
  for (const spec of Object.values(packs.registry)) {
    const components = spec.components.map((part, i) => {
      const bytes = Buffer.alloc(i === 0 ? 32768 : 400, i + 1);
      payloads.set(part.url, bytes);
      return { ...part, size: bytes.length, sha256: sha256(bytes) };
    });
    const size = components.reduce((sum, f) => sum + f.size, 0);
    const small = { ...spec, components, size, minSize: size };
    for (const registry of [packs.registry, separation.registry]) {
      if (registry[spec.id]) {
        const original = registry[spec.id];
        registry[spec.id] = small;
        t.after(() => { registry[spec.id] = original; });
      }
    }
  }
  async function localFetch(url, { headers = {} } = {}) {
    if (url.endsWith('/manifest.json')) return new Response('{}');
    const bytes = payloads.get(url);
    // 自托管双端候选（CNB / GitHub Release）在测试里没有资产 —— 按 404 回落上游，
    // 与真实场景一致：自托管资产尚未上传时 FastDL 探测到 404 会自动落到兜底上游。
    if (!bytes) return new Response('', { status: 404 });
    const [, a, b] = /^bytes=(\d+)-(\d*)$/.exec(headers.Range || '') || [];
    const start = Number(a || 0), end = b ? Math.min(+b + 1, bytes.length) : bytes.length;
    if (!b) transfers.push({ url, start }); // exclude bounded speed probes
    const responseHeaders = { 'content-length': String(end - start) };
    if (a) responseHeaders['content-range'] = 'bytes ' + start + '-' + (end - 1) + '/' + bytes.length;
    const body = new ReadableStream({
      start(controller) {
        for (let i = start; i < end; i += 4096) controller.enqueue(bytes.subarray(i, Math.min(end, i + 4096)));
        controller.close();
      },
    });
    return new Response(body, { headers: responseHeaders, status: a ? 206 : 200 });
  }
  // FastDL first uses Node's fetch and then Electron's transport.
  t.mock.method(globalThis, 'fetch', localFetch);
  const sender = { send(channel, event) {
    if (channel === 'model:progress') progress.push(event);
  } };
  const service = registerModelsIpc({
    ipcMain: { handle: (key, fn) => handlers.set(key, fn) }, fs, path, net: { fetch: localFetch },
    app: { getVersion: () => 'test' }, readSettings: () => ({}),
    BrowserWindow: { fromWebContents: () => ({ isDestroyed: () => false, webContents: sender }) },
    modelsDir: () => root, engineDir: () => root, sha256File: async p => sha256(fs.readFileSync(p)),
  });
  t.after(() => service.closeAll());
  return { root, run, item, progress, transfers, sender, payloads };
}

test('model:list verifies all five packs, repairs only damaged files and reflects uninstall', async t => {
  const { root, run, item, progress, transfers } = fixture(t);
  for (const id of ['scnet_tran', 'scnet_masked', 'dettato', 'piano_onnx', 'notelia']) {
    const spec = packs.registry[id];
    const before = await item(id);
    assert.equal(before.kind, spec.kind);
    assert.equal(before.path, path.join(root, spec.dest));
    assert.equal(before.downloadBytes, spec.size);
    assert.ok(before.downloadable && !before.exists && !before.active);
    const first = run('download', id);
    const duplicate = await run('download', id);
    assert.ok(!duplicate.ok && duplicate.active);
    assert.ok((await first).ok);
    assert.equal(progress.at(-1).percent, 100);
    assert.equal(progress.at(-1).done, true);
    const ready = await item(id);
    assert.ok(ready.exists && !ready.active && !ready.needsRepair);
    assert.equal(ready.size, spec.size);
    if (spec.kind === 'separate') {
      assert.equal(ready.sepReady, true);
      assert.ok((await run('ensureConfig', id)).ok);
    }
    transfers.length = 0;
    assert.equal((await run('download', id)).existed, true);
    assert.equal(transfers.length, 0);
    const part = spec.components.at(-1), target = path.join(ready.path, part.path);
    fs.writeFileSync(target, Buffer.alloc(part.size, 0xff));
    const earlier = new Date(Date.now() - 5000);
    fs.utimesSync(target, earlier, earlier); // deterministic even on coarse-resolution filesystems
    const damaged = await item(id);
    assert.ok(damaged.needsRepair && !damaged.exists);
    assert.equal(damaged.size, spec.size - part.size);
    if (spec.kind === 'separate') {
      assert.equal(damaged.sepReady, false);
      assert.equal((await run('ensureConfig', id)).ok, false);
    }
    assert.ok((await run('download', id)).ok);
    assert.deepEqual(transfers, [{ url: part.url, start: 0 }]);
    assert.equal(sha256(fs.readFileSync(target)), part.sha256);
    if (spec.builtin) {
      const result = await run('delete', id);
      assert.equal(result.ok, false);
      assert.match(result.error, /不可卸载/);
      assert.equal((await item(id)).exists, true);
      continue;
    }
    assert.ok((await run('delete', id)).ok);
    assert.ok(!fs.existsSync(ready.path));
    const gone = await item(id);
    assert.ok(!gone.exists && !gone.needsRepair && !gone.active);
  }
});

for (const action of ['cancel', 'pause']) {
  test('model:' + action + ' retains partial bytes and resumes through HTTP Range', async t => {
    const { run, item, progress, transfers, sender } = fixture(t);
    const id = 'piano_onnx', spec = packs.registry[id];
    const file = spec.components[0];
    const notify = sender.send;
    sender.send = (channel, p) => {
      notify(channel, p);
      if (p.received > 0 && p.received < spec.size) {
        sender.send = notify;
        void run(action, id);
      }
    };
    const stopped = await run('download', id);
    assert.ok(!stopped.ok);
    assert.equal(stopped.canceled, action === 'cancel');
    assert.equal(stopped.paused, action === 'pause');
    assert.ok(progress.every(p => !p.done && p.percent !== 100));
    const partial = await item(id);
    assert.ok(!partial.active && !partial.exists && partial.needsRepair);
    const final = path.join(partial.path, file.path);
    assert.ok(!fs.existsSync(final));
    const offset = fs.statSync(final + '.pending.part').size;
    assert.ok(offset > 0 && offset < file.size);
    transfers.length = 0;
    assert.ok((await run('download', id)).ok);
    assert.deepEqual(transfers, [{ url: file.url, start: offset }]);
    assert.equal(sha256(fs.readFileSync(final)), file.sha256);
    assert.equal((await item(id)).exists, true);
    assert.equal(progress.at(-1).done, true);
  });
}

test('same-size invalid download does not publish Notelia or report completion', async t => {
  const { run, item, payloads, progress } = fixture(t);
  const id = 'notelia', file = packs.registry[id].components[0];
  payloads.get(file.url)[0] ^= 1;
  const result = await run('download', id);
  assert.equal(result.ok, false);
  assert.match(result.error, /校验失败/);
  assert.ok(progress.every(p => !p.done && p.percent !== 100));
  const row = await item(id);
  assert.ok(!row.active && !row.exists && row.needsRepair);
  assert.ok(!fs.existsSync(path.join(row.path, file.path)));
  assert.ok((await run('delete', id)).ok);
  assert.ok(!fs.existsSync(row.path));
});

for (const extra of [0, 1]) {
  const label = extra ? 'oversized' : 'same-size corrupt';
  test('model:download discards a stale ' + label + ' partial and repairs on the first retry', async t => {
    const { root, run, item, payloads, transfers } = fixture(t);
    const { id, dest, components: [model, vocab] } = packs.registry.notelia;
    const dir = path.join(root, dest);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, model.path), payloads.get(model.url));
    const final = path.join(dir, vocab.path), partial = final + '.pending.part';
    fs.writeFileSync(partial, Buffer.alloc(vocab.size + extra, 0xff));
    const before = await item(id);
    assert.ok(!before.exists && before.needsRepair);
    assert.equal(before.size, model.size);
    const repaired = await run('download', id);
    assert.equal(repaired.ok, true, repaired.error);
    assert.deepEqual(transfers, [{ url: vocab.url, start: 0 }]);
    assert.equal(sha256(fs.readFileSync(final)), vocab.sha256);
    assert.ok(!fs.existsSync(partial));
    assert.equal((await item(id)).exists, true);
  });
}
