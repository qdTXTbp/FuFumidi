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

test('downloads only the pinned author URL, transfers progress and rejects a mismatched digest', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-progress-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const rows = [];
  const routes = new Map();
  let spec;
  const { registerDiffsingerIpc } = loadIpc(t, {
    paths: { tempDir: () => root, diffsingerRoot: () => root, diffsingerVoicebanksDir: () => root },
    'fast-download': Object.assign(() => ({
      async downloadFast(opts) {
        spec = opts;
        opts.onProgress({ received: 1024, total: opts.expectSize, host: 'huggingface.co' });
        fs.writeFileSync(opts.dest, 'corrupt');
      },
    }), { pure: require('../main/fast-download').pure }),
  });
  const win = {
    isDestroyed: () => false,
    webContents: { send: (channel, payload) => {
      if (channel === 'diffsinger:voicebankProgress') rows.push(payload);
    } },
  };
  registerDiffsingerIpc({
    ipcMain: { handle: (key, fn) => routes.set(key, fn) }, fs, path, os,
    BrowserWindow: { fromWebContents: () => win },
    spawnEngine: (_args, opts) => opts.onDone(0, { result: { ok: true } }),
    readSettings: () => ({ download_source: 'cnb' }),
  });
  const result = await routes.get('diffsinger:downloadVoicebank')({ sender: {} }, 'chiaki_183');
  assert.equal(result.ok, false);
  assert.match(result.error, /校验失败/);
  assert.deepEqual(spec.urls, ['https://huggingface.co/chiakic/chiaki-diffsinger/resolve/v1.8.3/Chiaki.zip']);
  assert.equal(spec.expectSize, 451352979);
  assert.equal(rows[0].host, 'huggingface.co');
  assert.equal(rows[0].received, 1024);
  assert.equal(rows.at(-1).done, true);
  assert.equal(fs.existsSync(spec.dest), false);
  assert.equal(fs.existsSync(path.join(root, 'CHiAKi-1.8.3')), false);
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
