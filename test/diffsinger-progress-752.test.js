'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

function loadIpc(t, deps) {
  function substitute(name, exports) {
    const id = require.resolve('../main/' + name);
    const old = require.cache[id];
    t.after(() => { if (old) require.cache[id] = old; else delete require.cache[id]; });
    if (exports) require.cache[id] = { id, filename: id, loaded: true, exports };
    else delete require.cache[id];
  }
  for (const [name, exports] of Object.entries(deps)) substitute(name, exports);
  substitute('diffsinger');
  return require('../main/diffsinger');
}

// Replay the download events at the real IPC boundary. The captured app used
// "auto" (CNB first) but fast-download selected gh-proxy.com after probing.
test('vocoder progress follows the selected host and mirror changes, not candidate order', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-progress-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const rows = [];
  const routes = new Map();
  let first;
  const progress = [
    { phase: 'probe', host: '', text: '测速中' },
    { phase: 'ranked', host: 'gh-proxy.com' },
    { received: 1024, total: 52893206, host: 'gh-proxy.com' },
    { phase: 'retry', host: 'gh-proxy.com', error: '尝试其他源' },
    { received: 4096, total: 52893206, host: 'github.com' },
    { received: 8192, total: 52893206, host: 'cnb.cool' },
    { received: 16384, total: 52893206, host: '' },
  ];
  const { registerDiffsingerIpc } = loadIpc(t, {
    paths: { tempDir: () => root, diffsingerRoot: () => root },
    'fast-download': () => ({
      async downloadFast({ urls, onProgress }) {
        first = new URL(urls[0]).hostname;
        progress.forEach(onProgress);
        throw Object.assign(new Error('end of recorded events'), { cancelled: true });
      },
    }),
  });
  const win = {
    isDestroyed: () => false,
    webContents: { send: (channel, payload) => {
      if (channel === 'diffsinger:runtimeProgress' && payload.phase === 'vocoder' &&
          Object.hasOwn(payload, 'host')) rows.push(payload);
    } },
  };
  registerDiffsingerIpc({
    ipcMain: { handle: (key, fn) => routes.set(key, fn) }, fs, path, os,
    BrowserWindow: { fromWebContents: () => win },
    spawnEngine: (_args, opts) => opts.onDone(0, { result: { ok: true } }),
    readSettings: () => ({ download_source: 'auto' }),
  });
  const result = await routes.get('diffsinger:installRuntime')({ sender: {} });
  assert.equal(result.canceled, true);
  assert.equal(first, 'cnb.cool');
  assert.deepEqual(rows.map(p => p.host), progress.map(p => p.host));
  assert.deepEqual(rows.map(p => p.text), [
    '测速中', '当前源：gh-proxy.com', '当前源：gh-proxy.com', '尝试其他源',
    '当前源：github.com', '当前源：cnb.cool', '',
  ]);
});

test('Ria-style import reports configured acoustic and variance weights, not a linguistic sibling', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-summary-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'Ria');
  const target = path.join(root, 'installed');
  const put = (name, value) => {
    const file = path.join(source, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, value);
  };
  put('dsconfig.yaml', 'acoustic: "ria-multi-dict.onnx"\n');
  put('ria-multi-dict.onnx', 'weights');
  put('old.acoustic.onnx', 'not configured');
  put('dsvariance/dsconfig.yaml', 'linguistic: vari.linguistic.onnx\nvariance: vari.variance.onnx\n');
  put('dsvariance/vari.linguistic.onnx', 'linguistic');
  put('dsvariance/vari.variance.onnx', 'variance');
  put('dsdur/dsconfig.yaml', 'linguistic: d.linguistic.onnx\ndur: d.dur.onnx\n');
  put('dsdur/d.linguistic.onnx', 'linguistic');
  put('dsdur/d.dur.onnx', 'dur');

  const routes = new Map();
  const { registerDiffsingerIpc } = loadIpc(t, {
    paths: { tempDir: () => root, diffsingerVoicebanksDir: () => target },
  });
  registerDiffsingerIpc({ ipcMain: { handle: (key, fn) => routes.set(key, fn) }, fs, path, os });
  const install = () => routes.get('diffsinger:importVoicebankZip')({}, source);
  const first = await install();
  assert.equal(first.ok, true);
  assert.equal(first.models.acoustic, 'ria-multi-dict.onnx');
  assert.equal(first.models.variance, 'dsvariance/vari.variance.onnx');
  assert.equal(first.models.dur, 'dsdur/d.dur.onnx');
  assert.equal(first.models.linguistic, 'dsdur/d.linguistic.onnx');

  // Don't silently report a similarly named older model for a broken declaration.
  put('dsconfig.yaml', 'acoustic: ../other.onnx\n');
  put('dsvariance/dsconfig.yaml', 'variance: absent.onnx\n');
  const next = await install();
  assert.equal(next.ok, true);
  assert.equal(next.models.acoustic, '');
  assert.equal(next.models.variance, '');
  assert.notEqual(first.dir, next.dir);
  assert.equal(fs.readFileSync(path.join(first.dir, 'dsconfig.yaml'), 'utf8'), 'acoustic: "ria-multi-dict.onnx"\n');
});
