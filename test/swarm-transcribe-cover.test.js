'use strict';
// L70: cover cancel (queued + running), RVC device evidence in UI/task center, and result metadata.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { REPO, delay, waitFor } = require('./swarm-transcribe-harness.js');
// harness already installed paths/log doubles before any main module was required
const { registerCoverIpc } = require('../main/cover.js');
const { createTaskCenter } = require('../main/taskcenter.js');

function makeCoverHarness(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-swarm-cover-'));
  const audio = path.join(root, 'song.wav');
  const outdir = path.join(root, 'out');
  fs.writeFileSync(audio, 'fake-audio');
  fs.mkdirSync(outdir, { recursive: true });
  const { state, setRoot } = require('./swarm-transcribe-harness.js');
  setRoot(root);
  const spawned = [];
  const spawnEngine = (args, opts) => {
    const rec = { args, opts, killTreeCalls: 0, killCalls: 0 };
    rec.child = {
      killTree() { rec.killTreeCalls += 1; },
      kill() { rec.killCalls += 1; },
    };
    spawned.push(rec);
    return rec.child;
  };
  const center = createTaskCenter({ emit() {}, emitIntervalMs: 100000 });
  const handlers = new Map();
  const ipcMain = { handle(channel, fn) { handlers.set(channel, fn); } };
  const progress = [];
  const win = { isDestroyed: () => false, webContents: { send: (channel, payload) => { if (channel === 'cover:progress') progress.push(payload); } } };
  registerCoverIpc({
    ipcMain,
    BrowserWindow: { fromWebContents: () => win },
    path, fs, dialog: {}, shell: {},
    spawnEngine,
    modelsService: { resolveSeparateModel: key => key === 'sep' ? {exists:true,modelPath:audio} : null },
    engineEnv: () => ({}),
    readSettings: () => ({}),
    center,
  });
  const run = (extra = {}) => handlers.get('cover:run')({ sender: {} }, {
    audio, outdir, singer: { kind: 'rvc', id: 'singer1' }, device: 'auto', ...extra,
  });
  const cancel = () => handlers.get('cover:cancel')({});
  t.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {} });
  return { root, audio, outdir, spawned, center, progress, run, cancel, handlers };
}

test('separation only needs an installed separator and never runs a voice model', async t => {
  const h = makeCoverHarness(t);
  const opts = {separateOnly:true,singer:undefined,sepModel:{id:'sep'}};
  for (const invalid of [{sepModel:undefined},{previewStart:0},{sepMode:'off'},{segments:[]}])
    assert.equal((await h.run({...opts,...invalid})).ok,false);
  assert.equal((await h.run(opts)).ok,true);
  const {args,opts:engine} = h.spawned[0];
  assert.equal(args[0],'analyze');
  assert.ok(args.includes('--save-stems') && !args.includes('--rvc-model'));
  const vocals = path.join(h.outdir,'voice.wav');
  const instrumental = path.join(h.outdir,'inst.wav');
  fs.writeFileSync(vocals,'v');
  fs.writeFileSync(instrumental,'i');
  engine.onDone(0,{result:{ok:true,stage:'analyze',vocals,instrumental}});
  assert.equal(h.progress.at(-1).ok,true);
});

test('preview at zero is explicit, optional mix parameters are bounded', async t => {
  const h = makeCoverHarness(t);
  for (const bad of [{previewSeconds:1},{previewStart:0,previewSeconds:0},{previewStart:0,previewSeconds:16},
    {voiceMix:-.01},{voiceMix:1.01},{ previewStart: -1 }, { reverbWet: Infinity }, { vocalPan: -2 }, { backingDb: 13 }, { compression: 1.2 }, { ceilingDb: 0 }]) {
    assert.equal((await h.run(bad)).ok, false);
  }
  assert.equal(h.spawned.length, 0);
  const run = await h.run({ previewStart: 0, previewSeconds: 1.25, voiceMix: 0, reverbWet: 0, vocalPan: -0.5, backingDb: -6, doubling: true, ceilingDb: -3, compression: 0, autoLevel: false });
  assert.equal(run.ok, true);
  const { args, opts } = h.spawned[0];
  for (const [key, expected] of [['--preview-start', '0'], ['--preview-seconds','1.25'], ['--voice-mix','0'], ['--reverb-wet', '0'], ['--vocal-pan', '-0.5'], ['--backing-db', '-6']]) {
    assert.equal(args[args.indexOf(key) + 1], expected);
  }
  assert.ok(args.includes('--doubling'));
  assert.ok(args.includes('--no-auto-level'));
  assert.equal(args[args.indexOf('--compression') + 1], '0');
  assert.equal(args[args.indexOf('--ceiling-db') + 1], '-3');
  opts.onDone(1, { err: 'test cleanup' });
});

test('cover sends ordered regions and rejects invalid or overlapping model requests', async t => {
  const h = makeCoverHarness(t);
  const first = { start: 0, end: 2, model: 'alpha', harmony: 'beta', harmonyDb: -7.5, transpose: -2 };
  for (const bad of [[first, first], [{ ...first, model: '../other' }], [{ ...first, transpose: 1.2 }]]) {
    assert.equal((await h.run({ segments: bad })).ok, false);
  }
  const last = { start: 2, end: 4, model: 'beta', harmony: '', transpose: 0 };
  assert.equal((await h.run({ segments: [last, first] })).ok, true);
  const { args, opts } = h.spawned[0];
  assert.deepEqual(JSON.parse(args[args.indexOf('--segments') + 1]), [first, last]);
  opts.onDone(1, { err: 'test cleanup' });
});

test('cover validates voice settings before starting a job and preserves zero values', async t => {
  const h = makeCoverHarness(t);
  for (const bad of [{ transpose: -25 }, { transpose: 0.1 }, { f0Method: 'invalid' }, { f0Method: 'harvest' },
    { f0Method: 'crepe' }, { chunkSec: 0 },
    { indexRate: NaN }, { protect: 0.51 }, { rmsMixRate: 1.01 }]) {
    assert.equal((await h.run(bad)).ok, false);
  }
  assert.equal(h.spawned.length, 0);
  assert.equal((await h.run({ transpose: 0, indexRate: 0, protect: 0, rmsMixRate: 0 })).ok, true);
  const { args, opts } = h.spawned[0];
  for (const key of ['--transpose', '--index-rate', '--protect', '--rms-mix-rate']) {
    assert.equal(args[args.indexOf(key) + 1], '0');
  }
  opts.onDone(1, { err: 'test cleanup' });
});

test('cover ignores stale cancel, progress and duplicate completion during a later job', async t => {
  const h = makeCoverHarness(t);
  const first = await h.run({ previewStart: 0 });
  const old = h.spawned[0].opts;
  old.onDone(1, { err: 'model unavailable' });
  const second = await h.run();
  const cancel = id => h.handlers.get('cover:cancel')({}, id);
  assert.equal((await cancel(first.id)).canceled, false);
  const count = h.progress.length;
  old.onProgress({ percent: 88 });
  old.onLog('late');
  old.onDone(0, {});
  assert.equal(h.progress.length, count);
  assert.equal((await cancel(second.id)).canceled, true);
  assert.equal((await cancel(second.id)).canceled, false);
  assert.equal(h.spawned[1].killTreeCalls, 1);
  h.spawned[1].opts.onDone(1, {});
  assert.equal(h.progress.at(-1).id, second.id);
  assert.equal(h.progress.at(-1).aborted, true);
});

async function runToDone(h, info) {
  const r = await h.run();
  assert.equal(r.ok, true);
  const rec = h.spawned[h.spawned.length - 1];
  const taskId = h.center.list().find((x) => x.kind === 'cover' && x.status === 'running').id;
  const out = path.join(h.outdir, 'result-' + h.spawned.length + '.wav');
  fs.writeFileSync(out, 'wave-bytes');
  rec.opts.onDone(0, { result: { ok: true, stage: 'all', out, info }, err: '', out: '' });
  await delay(0);
  return { rec, task: h.center.get(taskId), out, doneEvent: h.progress.filter((p) => p.done).at(-1) };
}

test('L70 cover queued cancel: no process spawn, task canceled, gate/queue released for next run', async (t) => {
  const h = makeCoverHarness(t);
  const hold = h.center.requestInference('separate');
  assert.equal(await hold.ready, true);
  const p = h.run({ requestId:'queued-duet-1' });
  await waitFor(() => h.progress.some((x) => x.text === '等待推理资源'), 1500, 'queued cover progress');
  assert.equal(h.spawned.length, 0);
  const task = h.center.list().find((x) => x.kind === 'cover');
  assert.equal(task.status, 'running');
  const c = await h.cancel();
  assert.deepEqual(c, { ok: true, canceled: true });
  const r = await p;
  assert.equal(r.ok, true, 'canceled cover:run returns the established {ok,id} shape and finishes via progress event');
  assert.equal(h.spawned.length, 0, 'queued cancel must not spawn engine_cover.py');
  assert.equal(h.center.get(task.id).status, 'canceled');
  const done = h.progress.filter((x) => x.done).at(-1);
  assert.equal(done.done, true);
  assert.ok(h.progress.every(item => item.requestId === 'queued-duet-1'));
  assert.equal(done.aborted, true);
  assert.equal(done.ok, false);
  assert.equal(done.error, '已取消');
  hold.release();
  // Gate is free and current job was cleared: a subsequent cover runs normally.
  const res = await runToDone(h, { device: 'cpu', requested_device: 'cpu', rvc_reused: false });
  assert.equal(h.spawned.length, 1);
  assert.equal(res.task.status, 'done');
});

test('L70 cover running cancel: kills tree, ignores late success, task stays canceled; next run is unaffected', async (t) => {
  const h = makeCoverHarness(t);
  const r = await h.run();
  assert.equal(r.ok, true);
  assert.equal(h.spawned.length, 1);
  const rec = h.spawned[0];
  const task = h.center.list().find((x) => x.kind === 'cover' && x.status === 'running');
  const dup = await h.run();
  assert.equal(dup.ok, false);
  assert.match(dup.error, /已有一个翻唱任务在跑/);
  assert.equal(h.spawned.length, 1, 'duplicate cover run must not launch a second engine');
  const c = await h.cancel();
  assert.deepEqual(c, { ok: true, canceled: true });
  assert.equal(rec.killTreeCalls, 1, 'running cancel kills the engine process tree');
  assert.equal(h.center.get(task.id).status, 'canceled');
  // Late success arriving after cancel must not revive the task or overwrite canceled status.
  const lateOut = path.join(h.outdir, 'late.wav');
  fs.writeFileSync(lateOut, 'late');
  rec.opts.onDone(0, { result: { ok: true, stage: 'all', out: lateOut, info: { device: 'cuda', requested_device: 'cuda', rvc_reused: false } }, err: '', out: '' });
  assert.equal(h.center.get(task.id).status, 'canceled');
  assert.equal(h.center.get(task.id).result, undefined);
  const done = h.progress.filter((x) => x.done).at(-1);
  assert.equal(done.aborted, true);
  assert.equal(done.ok, false);
  assert.equal((await h.cancel()).canceled, false, 'finished/canceled cover cannot be canceled again');
  const res2 = await runToDone(h, { device: 'cpu', requested_device: 'cpu', rvc_reused: false });
  assert.equal(h.spawned.length, 2, 'new run launches its own engine');
  assert.equal(rec.killTreeCalls, 1);
  assert.equal(res2.task.status, 'done');
});

test('L70 RVC device: UI execution label and task-center payload agree for GPU, GPU->CPU fallback and cached runs', async (t) => {
  const hint = await import(pathToFileURL(path.join(REPO, 'frontend/src/core/engineHint.js')).href);
  const h = makeCoverHarness(t);
  // ViewCover's computed rvcExecution equivalent.
  const uiLabel = (info) => (!info?.device || info.rvc_reused) ? '' : hint.executionLabel({ engine: 'RVC', device: info.device, fallback: info.rvc_fallback || null });

  const gpuInfo = { device: 'cuda:0', requested_device: 'cuda', rvc_fallback: null, rvc_reused: false };
  const gpu = await runToDone(h, gpuInfo);
  assert.deepEqual(gpu.task.result.execution, { engine: 'RVC', device: 'cuda:0', requested: 'cuda', fallback: null });
  assert.equal(hint.executionLabel(gpu.task.result.execution), 'RVC · CUDA:0');
  assert.equal(uiLabel(gpuInfo), hint.executionLabel(gpu.task.result.execution));
  assert.equal(gpu.doneEvent.result.info.requested_device, 'cuda');
  assert.equal(gpu.doneEvent.result.info.device, 'cuda:0');

  const fbInfo = { device: 'cpu', requested_device: 'cuda', rvc_fallback: 'GPU_INIT', rvc_reused: false };
  const fb = await runToDone(h, fbInfo);
  assert.deepEqual(fb.task.result.execution, { engine: 'RVC', device: 'cpu', requested: 'cuda', fallback: 'GPU_INIT' });
  assert.equal(hint.executionLabel(fb.task.result.execution), 'RVC · CPU · GPU 初始化失败');
  assert.equal(uiLabel(fbInfo), hint.executionLabel(fb.task.result.execution));
  assert.equal(fb.doneEvent.result.info.requested_device, 'cuda');
  assert.equal(fb.doneEvent.result.info.device, 'cpu');
  assert.equal(fb.doneEvent.result.info.rvc_fallback, 'GPU_INIT');

  const cacheInfo = { device: 'cpu', requested_device: 'cuda', rvc_fallback: 'GPU_INIT', rvc_reused: true };
  const cached = await runToDone(h, cacheInfo);
  assert.equal(cached.task.result.execution, undefined,
    'cached RVC reuse must not report cached device as this run execution');
  assert.equal(uiLabel(cacheInfo), '');
  assert.equal(cached.doneEvent.result.info.rvc_reused, true);
  assert.equal(cached.doneEvent.result.info.device, 'cpu');
  assert.equal(cached.doneEvent.result.info.requested_device, 'cuda');

  // Static UI wiring evidence: ViewCover renders requested/actual/fallback; TaskCenter uses the shared label.
  const viewCover = fs.readFileSync(path.join(REPO, 'frontend/src/views/ViewCover.vue'), 'utf8');
  assert.match(viewCover, /if \(!info\?\.device \|\| info\.rvc_reused\) return '';/);
  assert.match(viewCover, /result\.info\.rvc_reused \? t\('缓存生成设备'\) : t\('变声设备'\)/);
  assert.match(viewCover, /result\.info\.requested_device/);
  assert.match(viewCover, /deviceLabel\(result\.info\.requested_device\)/);
  const taskCenter = fs.readFileSync(path.join(REPO, 'frontend/src/components/TaskCenter.vue'), 'utf8');
  assert.match(taskCenter, /executionLabel\(it\.result\.execution\)/);
  // TaskCenter renders actual device + fallback and the requested device separately.
  assert.ok(hint.executionRequestedLabel, 'executionRequestedLabel helper must exist');
  assert.equal(hint.executionRequestedLabel({ engine: 'RVC', device: 'cpu', requested: 'cuda', fallback: 'GPU_INIT' }), '请求设备：CUDA');
  assert.equal(hint.executionRequestedLabel({ engine: 'RVC', device: 'cuda', requested: 'cuda' }), '');
  assert.match(taskCenter, /executionRequestedLabel\(it\.result\.execution\)/);
});

test('L69 cover preconditions and GPU failure do not spawn or duplicate engines; issue reaches UI/task center', async (t) => {
  const hint = await import(pathToFileURL(path.join(REPO, 'frontend/src/core/engineHint.js')).href);
  const h = makeCoverHarness(t);
  const missing = await h.run({ audio: path.join(h.root, 'missing.wav') });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /请先选择源音频/);
  assert.equal(h.spawned.length, 0, 'missing cover input is rejected before spawn');
  const noSinger = await h.run({ singer: {} });
  assert.equal(noSinger.ok, false);
  assert.match(noSinger.error, /请选择一个导入的翻唱模型/);
  assert.equal(h.spawned.length, 0, 'missing cover model selection is rejected before spawn');

  const r = await h.run();
  assert.equal(r.ok, true);
  const rec = h.spawned[0];
  const task = h.center.list().find((x) => x.kind === 'cover' && x.status === 'running');
  rec.opts.onDone(1, { result: { ok: false, error: 'CUDA out of memory during RVC' }, err: '', out: '' });
  assert.equal(h.spawned.length, 1, 'failed cover does not relaunch automatically');
  const snap = h.center.get(task.id);
  assert.equal(snap.status, 'error');
  assert.equal(snap.issue, 'GPU_MEMORY');
  assert.match(hint.engineHint(snap.issue), /显存不足/);
  const done = h.progress.filter((x) => x.done).at(-1);
  assert.equal(done.ok, false);
  assert.equal(done.issue, 'GPU_MEMORY');
  assert.equal(done.percent, 0);
  assert.match(hint.engineHint(done.issue), /显存不足/);
});

test('cover accepts a local encoder only for the requested job', async t => {
  const h = makeCoverHarness(t);
  const dir = path.join(h.root, 'resources');
  assert.equal((await h.run({ rvcAssets: dir })).ok, false);
  assert.equal(h.spawned.length, 0);
  fs.mkdirSync(path.join(dir, 'hubert_base'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'hubert_base', 'config.json'), '{}');
  assert.equal((await h.run({ rvcAssets: dir, f0Method: 'pm' })).ok, true);
  assert.equal(h.spawned[0].opts.env.FUFUMIDI_RVC_ASSETS, dir);
  h.spawned[0].opts.onDone(1, { err: 'test cleanup' });
  assert.equal((await h.run()).ok, true);
  assert.equal(h.spawned[1].opts.env.FUFUMIDI_RVC_ASSETS, undefined);
  h.spawned[1].opts.onDone(1, { err: 'test cleanup' });
});

test('RVC installation retains local weights and exposes only inference dependencies', async t => {
  const h = makeCoverHarness(t);
  const paths = require('../main/paths');
  const old = paths.gpuEnhanceRoot;
  paths.gpuEnhanceRoot = () => path.join(h.root, 'packs');
  t.after(() => { paths.gpuEnhanceRoot = old; });
  const gpu = require('../main/gpu');
  const src = path.join(h.root, 'zip');
  const site = path.join(src, 'site-packages');
  const assets = path.join(src, 'assets');
  for (const name of ['transformers', 'faiss', 'faiss_cpu.libs', 'huggingface_hub', 'numpy', 'scipy']) {
    fs.mkdirSync(path.join(site, name), { recursive: true });
  }
  fs.writeFileSync(path.join(site, 'parselmouth.cp312-win_amd64.pyd'), '');
  fs.mkdirSync(path.join(assets, 'hubert_base'), { recursive: true });
  for (const file of ['config.json', 'model.safetensors', 'unrelated.py']) {
    fs.writeFileSync(path.join(assets, 'hubert_base', file), file);
  }
  fs.writeFileSync(path.join(assets, 'rmvpe.pt'), 'pitch');
  await gpu.installGpuSite('rvc', site, {});
  const pack = gpu.gpuEnhanceDir('rvc');
  assert.deepEqual(fs.readdirSync(path.join(pack, 'assets', 'hubert_base')).sort(),
    ['config.json', 'model.safetensors']);
  assert.equal(fs.readFileSync(path.join(pack, 'assets', 'rmvpe.pt'), 'utf8'), 'pitch');
  const view = gpu.gpuEnhanceView('rvc');
  assert.notEqual(view, gpu.gpuEnhanceSite('rvc'));
  for (const file of ['transformers', 'faiss', 'faiss_cpu.libs', 'huggingface_hub', 'parselmouth.cp312-win_amd64.pyd']) {
    assert.ok(fs.existsSync(path.join(view, file)), file);
  }
  assert.equal(fs.existsSync(path.join(view, 'numpy')), false);
  assert.equal(fs.existsSync(path.join(view, 'scipy')), false);
});

test('cover uses the restored data root for local models and keeps external references', t => {
  const h = makeCoverHarness(t);
  const root = path.join(h.root, 'models', 'rvc');
  const dir = path.join(root, 'moved');
  fs.mkdirSync(dir, { recursive: true });
  const m = { id: 'moved', name: 'voice', engine: 'rvc', files: { model: 'singer.pth' },
    dir: path.join(h.root, 'old-root') };
  fs.writeFileSync(path.join(dir, 'model.json'), JSON.stringify(m));
  fs.writeFileSync(path.join(dir, 'singer.pth'), 'weights');
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({ models: { ext: { ...m, id: 'ext' } } }));
  const models = require('../main/rvc').list();
  assert.equal(models.find(x => x.id === 'moved').ready, true);
  assert.equal(models.find(x => x.id === 'ext').ready, false);
});
