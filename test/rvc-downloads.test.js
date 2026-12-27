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

test('community voices only reference the reviewed, matching model/index pair', () => {
  const {repos} = require('../scripts/build-rvc-voices.cjs');
  const roles = packs.filter(p => p.termsRequired);
  assert.equal(roles.length,111);
  assert.deepEqual(roles.reduce((n,p) => {n[p.author] = (n[p.author] || 0)+1;return n;},{}),
    { Moear:50, Cinnamomo:9, Richopera:4, mrmocciai:48 });
  const urls = new Set();
  for (const spec of roles) {
    const repo = new URL(spec.source).pathname.slice(1);
    assert.equal(repos[repo],spec.revision);
    assert.ok(spec.character && spec.family && spec.lang && spec.credit && spec.terms);
    assert.ok(spec.hasIndex && spec.f0 && spec.version === 'v2');
    assert.match(spec.id,/^[a-z0-9-]{1,100}$/);
    assert.deepEqual(spec.components.map(p=>p.path),['voice.pth','voice.index']);
    const [model,index] = spec.components.map(part => {
      const url = new URL(part.url);
      assert.equal(url.origin,'https://huggingface.co');
      assert.ok(part.url.startsWith(spec.source+'/resolve/'+spec.revision+'/'));
      assert.ok(Number.isSafeInteger(part.size) && part.size > 0);
      assert.ok(!urls.has(part.url));
      urls.add(part.url);
      return decodeURIComponent(url.pathname.split('/').pop());
    });
    if (spec.author === 'Moear') {
      assert.equal(model,spec.character+'.pth');
      assert.equal(index,spec.character+'.index');
      assert.match(spec.license,/未声明许可/);
    } else if (spec.author === 'Cinnamomo') {
      assert.match(model,/_e\d+_s\d+\.pth$/);
      assert.equal(index,model.split('_')[0]+'_pitch.index');
      assert.equal(spec.license,'CC BY-NC-SA 4.0');
    } else if (spec.author === 'mrmocciai') {
      const stem = model.replace(/\.pth$/,'');
      assert.match(index,/^added_IVF\d+_Flat_nprobe_1_.+_v2\.index$/);
      assert.equal(new URL(spec.components[1].url).pathname.split('/').at(-2),
        stem==='candez' ? 'candez-v2' : stem);
      assert.equal(spec.license,'MIT');
      assert.ok(!['kaveh_v2','raiden-v2','mualani-jp','xianyun-jp'].includes(stem));
    } else {
      assert.match(model,/_200e_\d+s\.pth$/);
      assert.equal(index,model.split('_')[0]+'.index');
      assert.match(spec.terms,/\/LICENSE\.md$/);
      assert.match(spec.credit,/Character voice actor:.+Voice model trained by: Richopera/);
    }
  }
});

test('role installs require explicit consent, go straight to the publisher and do not run models', async t => {
  const {run,root,item,transfers,pages} = fixture(t);
  for (const role of ['大凤','Lisa','弗洛洛','芙宁娜']) {
    const spec = packs.find(s => s.character === role);
    const {id} = spec;
    for (const answer of [false,undefined,1,'true',{}]) assert.equal((await run('download',id,answer)).ok,false);
    assert.deepEqual(transfers,[]);
    assert.ok((await run('openCatalogPage',spec.terms)).ok);
    assert.equal(pages.at(-1),spec.terms);
    assert.equal((await run('openCatalogPage',spec.components[0].url)).ok,false);
    const row = await item(id);
    assert.ok(row.termsRequired && row.hasIndex && !row.components);
    assert.ok((await run('download',id,true)).ok);
    assert.deepEqual(transfers.sort(),spec.components.map(p=>p.url).sort());
    transfers.length = 0;
    const model = (await run('list')).models.find(m=>m.id===id);
    assert.ok(model.ready && !model.external && model.defaults.indexRate > 0);
    assert.equal(model.license,spec.license);
    assert.equal(model.termsUrl,spec.terms);
    assert.equal(model.credit,spec.credit);
    assert.equal(model.revision,spec.revision);
    assert.ok(Date.parse(model.termsAcceptedAt));
    assert.deepEqual(fs.readdirSync(path.join(root,id)).sort(),['model.json','voice.index','voice.pth']);
    assert.equal(digest(fs.readFileSync(path.join(model.dir, model.files.model))), model.sha256);
    assert.equal(digest(fs.readFileSync(path.join(model.dir, model.files.index))), model.indexSha256);
    assert.equal((await item(id)).state,'ready');
    assert.equal((await run('remove',id)).removedPhysical,true);
  }
});

test('a bad paired index never activates a partial role; retry keeps only validated files', async t => {
  const {run,root,item,payloads,transfers} = fixture(t);
  const spec = packs.find(s=>s.id==='richopera-denia');
  const index = spec.components[1];
  const expected = payloads.get(index.url);
  payloads.set(index.url,Buffer.alloc(index.size));
  const failed = await run('download',spec.id,true);
  assert.equal(failed.ok,false);
  assert.match(failed.error,/校验失败.*voice\.index/);
  assert.deepEqual(fs.readdirSync(root),[]);
  assert.deepEqual((await run('list')).models,[]);
  payloads.set(index.url,expected);
  assert.ok((await run('download',spec.id,true)).ok);
  assert.equal((await item(spec.id)).state,'ready');
  assert.ok(transfers.every(url=>url.startsWith(spec.source+'/resolve/')));
});

test('only selected application downloads pass pinned pairs to cover; probe refuses damaged files', async t => {
  const { downloadPins, noteLabel } = require('../main/rvc');
  const {run,root,item,folder,payloads} = fixture(t);
  const spec = packs.find(s => s.character === '芙宁娜');
  const {id} = spec;
  assert.ok((await run('download', id, true)).ok);
  const dir = path.join(root, id);
  const file = path.join(dir, 'model.json');
  const m = JSON.parse(fs.readFileSync(file, 'utf8'));
  const [weights, index] = spec.components;
  const local = path.join(dir, index.path);
  assert.deepEqual(downloadPins(['other']), {});
  assert.deepEqual(downloadPins([id,id]), { [id]:{ 'voice.pth':weights.sha256, 'voice.index':index.sha256 } });
  async function blocked() {
    const row = (await run('list')).models.find(s => s.id === id);
    assert.ok(row.invalidDownload && !row.ready);
    assert.match(noteLabel(row), /重新下载/);
    assert.throws(() => downloadPins([id]), /索引.*重新下载/);
    assert.equal((await item(id)).state, 'occupied');
    assert.match((await run('probe', id)).error, /重新下载/);
  }
  for (const patch of [{indexSha256:m.sha256}, {sha256:m.indexSha256}, {revision:'other'},
      {files:{model:'voice.pth',index:'../voice.index'}}, {termsAcceptedAt:''}]) {
    fs.writeFileSync(file, JSON.stringify({...m,...patch}));
    await blocked();
  }
  fs.writeFileSync(file, JSON.stringify(m));
  const shadow = path.join(dir, '0000.index');
  fs.renameSync(local, shadow);
  await blocked();
  fs.copyFileSync(shadow, local);
  await blocked();
  fs.rmSync(shadow);
  fs.writeFileSync(local, Buffer.alloc(index.size));
  assert.match((await run('probe', id)).error, /重新下载/);
  assert.equal((await item(id)).state, 'occupied');
  fs.writeFileSync(local,payloads.get(index.url));
  assert.equal((await item(id)).state, 'ready');
  assert.ok((await run('remove', id)).ok);
  assert.deepEqual(downloadPins([id]), {});
  assert.match((await run('probe', id)).error, /不存在/);
  const mine = path.join(folder,'local');
  fs.mkdirSync(mine);
  fs.writeFileSync(path.join(mine,'own.pth'),'own');
  fs.writeFileSync(path.join(mine,'own.index'),'local');
  const imported = await run('importFolder', mine, { id });
  assert.ok(imported.ok && imported.model.id === id);
  assert.deepEqual(downloadPins([id]), {});
  assert.ok((await run('list')).models[0].ready);
});

test('cover IPC pins only in-range leads and harmonies; damaged downloads never start a worker', async t => {
  const { registerCoverIpc } = require('../main/cover');
  const {run,root,folder} = fixture(t);
  const roles = packs.filter(p=>p.termsRequired).slice(0,3);
  for (const {id} of roles) assert.ok((await run('download', id, true)).ok);
  const [a,b,c] = roles.map(p=>p.id);
  const routes = new Map();
  const spawned = [];
  registerCoverIpc({
    ipcMain:{handle:(route,fn)=>routes.set(route,fn)}, path, fs,
    BrowserWindow:{fromWebContents:()=>null}, engineEnv:()=>({}),
    spawnEngine(args,opts) { spawned.push(opts); return {}; },
  });
  const audio = path.join(folder,'fixture.wav');
  fs.writeFileSync(audio, 'fixture');
  const start = extra => routes.get('cover:run')({}, {
    audio, outdir:folder, singer:{id:c}, previewStart:0, previewSeconds:5, ...extra,
  });
  fs.rmSync(path.join(root,c,'voice.index'));
  const segments = [{start:0,end:5,model:a,harmony:b,transpose:0},
    {start:5,end:10,model:c,transpose:0}];
  assert.ok((await start({segments})).ok);
  const expected = Object.fromEntries(roles.slice(0,2).map(p => [
    p.id,Object.fromEntries(p.components.map(part=>[part.path,part.sha256])),
  ]));
  assert.deepEqual(JSON.parse(spawned[0].env.FUFUMIDI_RVC_PINS),expected);
  spawned[0].onDone(1,{err:'end of stub'});
  assert.match((await start({segments,previewStart:5})).error,/重新下载/);
  assert.match((await start({})).error,/重新下载/);
  assert.equal(spawned.length,1);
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
