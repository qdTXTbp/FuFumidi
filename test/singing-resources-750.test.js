'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const AdmZip = require('adm-zip');
const { vocoders } = require('../main/singing-resources');

let root;
for (const [name, exports] of Object.entries({
  paths: { tempDir: () => root, diffsingerRoot: () => root, diffsingerVoicebanksDir: () => root, voicebanksDir: () => root },
  settings: { readSettings: () => ({}) },
  log: { write() {} },
  rvc: { list: () => [] },
})) {
  const filename = require.resolve('../main/' + name);
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
}
const { registerUtauIpc } = require('../main/utau');
const { registerDiffsingerIpc } = require('../main/diffsinger');
const { registerModelsIpc } = require('../main/models');

function setup(t) {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'sing-resources-'));
  const folder = root;
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const calls = [];
  const routes = new Map();
  const env = {
    ipcMain: { handle: (key, fn) => routes.set(key, fn) }, fs, os, path,
    app: { getVersion: () => 'test' }, BrowserWindow: { fromWebContents: () => null },
    net: { fetch: async () => ({ ok: false }) },
    modelsDir: () => folder, engineDir: () => folder, readSettings: () => ({}),
    spawnEngine: (args, options) => {
      calls.push(args);
      options.onDone(1, { result: { ok: false, error: 'test-only' } });
    },
  };
  registerUtauIpc(env);
  registerDiffsingerIpc(env);
  registerModelsIpc(env);
  return { calls, run: (key, cfg) => routes.get(key)({}, cfg) };
}

function put(name, data = 'test') {
  const file = path.join(root, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  return file;
}

test('probe, inspect and render agree on the installed shared vocoder and overrides', async t => {
  const { calls, run } = setup(t);
  const voicebank = path.dirname(put('bank/dsconfig.yaml', 'vocoder: preferred'));
  const cfg = { voicebank, engine: 'diffsinger', notes: [{ pitch: 60 }] };
  put('vocoder/vocoder.yaml', 'model: correct.onnx');
  put('vocoder/aaa.onnx');
  put('Dependency/bad/vocoder.yaml', 'model: missing.onnx');
  put('Dependency/empty/vocoder.yaml', 'model: weight.onnx');
  put('Dependency/empty/weight.onnx', '');
  assert.equal(vocoders(root).length, 0);
  const primary = put('vocoder/correct.onnx');
  async function check(expected, selection) {
    calls.length = 0;
    await run('sing:probeVoicebank', { ...cfg, vocoder: selection });
    await run('diffsinger:inspectVoicebank', { ...cfg, vocoder: selection });
    await run('diffsinger:render', { ...cfg, params: { vocoder: selection } });
    assert.equal(calls.length, 3);
    for (const args of calls) {
      const at = args.indexOf('--vocoder');
      assert.equal(at === -1 ? undefined : args[at + 1], expected);
    }
  }
  await check(primary);
  put('Dependency/preferred/vocoder.yaml', 'model: nested/voice.onnx');
  put('Dependency/preferred/nested/voice.onnx');
  const extra = path.join(root, 'Dependency/preferred');
  assert.deepEqual((await run('diffsinger:vocoders')).items.map(item => item.path), [primary, extra]);
  await check(extra);
  put('Dependency/preferred/vocoder.yaml', 'model: nested/voice.onnx\nsample_rate: 48000');
  await check(primary);
  put('bank/dsconfig.yaml', 'vocoder: alternate\nsample_rate: 48000');
  await check(extra);
  await check(primary, primary);
  put('bank/dsvocoder/vocoder.yaml', 'model: onboard.onnx');
  put('bank/dsvocoder/onboard.onnx');
  await check(undefined, primary);
});

test('a broken dependency never replaces the old vocoder, valid alternatives coexist', async t => {
  const { run } = setup(t);
  put('vocoder/vocoder.yaml', 'model: correct.onnx');
  const old = put('vocoder/correct.onnx');
  async function install(config) {
    const zip = new AdmZip();
    zip.addFile('pack/vocoder.yaml', Buffer.from(config));
    zip.addFile('pack/foo.onnx', Buffer.from('other'));
    zip.addFile('pack/NOTICE.txt', Buffer.from('credit'));
    return run('diffsinger:importVoicebankZip', put('new.oudep', zip.toBuffer()));
  }
  assert.equal((await install('model: missing.onnx')).ok, false);
  assert.deepEqual(vocoders(root).map(i => i.path), [old]);
  const valid = await install('model: foo.onnx');
  assert.equal(valid.ok, true, valid.error);
  assert.equal(fs.readFileSync(path.join(valid.dir, 'NOTICE.txt'), 'utf8'), 'credit');
  assert.deepEqual(vocoders(root).map(i => i.path), [old, valid.dir]);
  assert.equal(fs.readFileSync(old, 'utf8'), 'test');
});

test('author downloads retain rights information, installed paths and the complete ModelScope list', async t => {
  const { run } = setup(t);
  const src = require('../main/diffsinger-ms-catalog');
  const manual = put('Ria/readme.txt', 'keep');
  put('Ria_2/dsconfig.yaml', 'acoustic: ria.onnx');
  put('Ria_2/ria.onnx');
  const catalog = await run('diffsinger:msCatalog');
  assert.equal(catalog.ok, true, catalog.error);
  const banks = catalog.works.flatMap(w => w.categories.flatMap(c => c.models));
  const ria = banks.find(m => m.registryId === 'ria_multi_dict');
  const original = banks.filter(m => !m.registryId);
  assert.equal(original.length, src.STATS.total);
  assert.equal(catalog.stats.total, banks.length);
  assert.equal(catalog.stats.available, src.STATS.available + 1);
  assert.equal(catalog.stats.placeholder, src.STATS.placeholder);
  assert.equal(ria.url, 'https://github.com/RibosomeK/RiaDiffSinger');
  assert.match(ria.license, /RVC/);
  assert.match(ria.lang, /粤语/);
  assert.equal(ria.dir, path.join(root, 'Ria_2'));
  const result = await run('diffsinger:downloadVoicebank', ria.registryId);
  assert.equal(result.existed, true);
  assert.equal(result.dir, ria.dir);
  assert.equal(fs.readFileSync(manual, 'utf8'), 'keep');
  assert.equal((await run('diffsinger:msDownload', { path: original[0].path, name: '..' })).ok, false);
});

test('Worldline v11 readiness requires its configured ONNX, not a marker or unrelated bytes', async t => {
  const { run } = setup(t);
  const item = async () => (await run('model:list')).find(m => m.runtime === 'worldline-r11');
  const dir = 'hnsep/hnsep_240512/';
  const initial = await item();
  assert.equal(initial.exists, false);
  assert.equal(initial.needsRepair, undefined);
  put(dir + 'hnsep.yaml', 'model: "nested/quality.onnx"');
  fs.truncateSync(put(dir + 'other.onnx'), 55000000);
  assert.equal((await item()).needsRepair, true);
  const weight = put(dir + 'nested/quality.onnx');
  assert.equal((await item()).exists, false);
  fs.truncateSync(weight, 55000000);
  assert.equal((await item()).exists, true);
  const res = await run('model:download', 'hnsep_240512');
  assert.equal(res.existed, true);
  put(dir + 'hnsep.yaml', 'model: ../outside.onnx');
  fs.truncateSync(put('hnsep/outside.onnx'), 55000000);
  assert.equal((await item()).exists, false);
});
