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
  paths: { bundledModelsDir: () => path.join(root, 'bundled'), tempDir: () => root, diffsingerRoot: () => root, diffsingerVoicebanksDir: () => root, voicebanksDir: () => root },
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

test('new vocal edition offers verified packages, retaining local data and explicit terms', async t => {
  const { run } = setup(t);
  const manual = put('Ria/readme.txt', 'keep');
  put('CHiAKi-1.8.3_2/dsconfig.yaml', 'acoustic: files/acoustic.onnx\nphonemes: files/ph.txt\nvocoder: dsvocoder');
  put('CHiAKi-1.8.3_2/files/ph.txt', 'a\nSP\nAP\n');
  put('CHiAKi-1.8.3_2/dsdur/dsdict.yaml', 'symbols: []\nentries: []');
  put('CHiAKi-1.8.3_2/files/acoustic.onnx');
  put('CHiAKi-1.8.3_2/dsdur/dsconfig.yaml', 'linguistic: ../files/linguistic.onnx\ndur: ../files/dur.onnx\nphonemes: ../files/ph.txt');
  put('CHiAKi-1.8.3_2/files/linguistic.onnx');
  put('CHiAKi-1.8.3_2/files/dur.onnx');
  put('CHiAKi-1.8.3_2/dsvocoder/vocoder.yaml', 'model: vocoder.onnx');
  put('CHiAKi-1.8.3_2/dsvocoder/vocoder.onnx');
  // A manual installation whose acoustic and duration models survived a
  // missing bundled vocoder must not shadow the repaired suffixed copy.
  fs.cpSync(path.join(root, 'CHiAKi-1.8.3_2'), path.join(root, 'CHiAKi-1.8.3'), { recursive:true });
  put('CHiAKi-1.8.3/dsvocoder/vocoder.onnx', '');
  const catalog = await run('diffsinger:msCatalog');
  assert.equal(catalog.ok, true, catalog.error);
  const banks = catalog.works.flatMap(w => w.categories.flatMap(c => c.models));
  assert.equal(new Set(banks.map(b=>b.registryId)).size, banks.length);
  assert.equal(catalog.stats.total, banks.length);
  assert.equal(catalog.stats.available, banks.length);
  assert.equal(catalog.stats.installed, 1);
  assert.ok(banks.every(b=>b.license && b.terms && b.url && b.size > 4096));
  assert.equal(banks.filter(b=>b.workId === 'genshin').length, 89);
  assert.equal(banks.filter(b=>b.workId === 'starrail').length, 71);
  assert.ok(banks.some(b=>b.name === '芙宁娜' && b.category === '枫丹廷'));
  assert.ok(!banks.some(b=>['昔涟','帕姆','可可利亚'].includes(b.name)));
  const voice = banks.find(b=>b.registryId === 'chiaki_183');
  assert.equal(voice.url, 'https://huggingface.co/chiakic/chiaki-diffsinger');
  assert.match(voice.license, /署名/);
  assert.equal(voice.dir, path.join(root, 'CHiAKi-1.8.3_2'));
  const result = await run('diffsinger:downloadVoicebank', voice.registryId);
  assert.equal(result.existed, true);
  assert.equal(result.dir, voice.dir);
  assert.equal((await run('diffsinger:downloadVoicebank', 'ria_multi_dict')).ok, false);
  assert.equal((await run('diffsinger:msDownload', { path: 'old', name: '..' })).ok, false);
  assert.equal(fs.readFileSync(manual, 'utf8'), 'keep');
});

test('retiring the Worldline v11 model leaves installed user files alone', async t => {
  const { run } = setup(t);
  const file = put('hnsep/hnsep_240512/hnsep.yaml', 'model: old.onnx');
  assert.equal((await run('model:list')).some(m => m.runtime === 'worldline-r11'), false);
  assert.equal((await run('model:download', 'hnsep_240512')).ok, false);
  assert.equal(fs.readFileSync(file, 'utf8'), 'model: old.onnx');
});
