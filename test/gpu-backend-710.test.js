'use strict';
// No desktop state, GPU drivers, downloads or actual engine processes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const Module = require('node:module');
const paths = {};
const filename = require.resolve('../main/paths.js');
require.cache[filename] = { id: filename, filename, loaded: true, exports: paths };
const load = Module._load;
let gpu, registerGpuIpc;
try {
  Module._load = function (id, ...args) {
    if (id === 'electron') return { app: {} };
    return load.call(this, id, ...args);
  };
  gpu = require('../main/gpu.js');
  ({ registerGpuIpc } = require('../main/gpu-ipc.js'));
} finally {
  Module._load = load;
}

test('GPU release cleanup preserves unrelated, swapped and resumable files', t => {
  setup(t);
  const { cleanupGpuVolumes } = require('../main/gpu-ipc.js');
  const dir = path.join(paths.tempDir(),'fufumidi-gpu-dl');
  fs.mkdirSync(dir);
  function file(name) {
    const outPath = path.join(dir,name);
    fs.writeFileSync(outPath, 'archive');
    return {outPath, owned:fs.lstatSync(outPath)};
  }
  const used = file('cuda.zip'), other = file('unrelated.zip'), partial = file('dml.zip.part');
  const outside = file('../offline.zip'), changed = file('xpu.zip'), linked = file('linked.zip');
  fs.appendFileSync(changed.outPath, 'new version');
  fs.linkSync(linked.outPath, path.join(dir,'copy.zip'));
  const cleaned = [];
  cleanupGpuVolumes(dir, [used, outside, changed, linked, {outPath:other.outPath}],
    {cleanDownloadParts:f => cleaned.push(f)});
  assert.deepEqual(cleaned,[used.outPath]);
  assert.ok(!fs.existsSync(used.outPath));
  for (const job of [other,partial,outside,changed,linked]) assert.ok(fs.existsSync(job.outPath));
});

test('RVC status releases only verified cached wheels and only when the encoder is active', async t => {
  const { install, ipc } = setup(t);
  const wheels = require('../main/rvc-wheels.json');
  const original = wheels[0];
  t.after(()=>{ wheels[0] = original; delete paths.pipCacheDir; });
  const bytes = Buffer.from('cached wheel');
  wheels[0] = {...original, size: bytes.length,
    sha256: require('node:crypto').createHash('sha256').update(bytes).digest('hex')};
  paths.pipCacheDir = () => path.join(paths.tempDir(),'pip-cache');
  const cache = path.join(paths.pipCacheDir(),'rvc-cp312');
  fs.mkdirSync(cache,{recursive:true});
  const used = path.join(cache,path.basename(original.url)), keep = path.join(cache,'mine.whl');
  fs.writeFileSync(used,bytes);
  fs.writeFileSync(keep,bytes);
  const call = ipc();
  const site = install('rvc');
  assert.ok(!(await call('status')).rvcActive);
  assert.ok(fs.existsSync(used));
  for (const file of ['transformers/__init__.py','transformers/models/hubert/modeling_hubert.py',
    'tokenizers/__init__.py','tokenizers/tokenizers.pyd','huggingface_hub/__init__.py',
    'regex/__init__.py','regex/_regex.cp312-win_amd64.pyd']) {
    fs.mkdirSync(path.dirname(path.join(site,file)),{recursive:true});
    fs.writeFileSync(path.join(site,file), 'stub');
  }
  const results = await Promise.all([call('status'),call('status')]);
  assert.ok(results.every(result=>result.ok && result.rvcActive));
  assert.ok(!fs.existsSync(used));
  assert.deepEqual(fs.readFileSync(keep),bytes);
  assert.ok(fs.existsSync(path.join(site,'tokenizers/tokenizers.pyd')));
});

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gpu-backend-'));
  paths.gpuEnhanceRoot = paths.tempDir = () => root;
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  function install(kind, abi = '312', extras = []) {
    const site = gpu.gpuEnhanceSite(kind);
    for (const folder of ['torch/lib', 'onnxruntime', 'numpy', 'transformers', ...extras]) {
      fs.mkdirSync(path.join(site, folder), { recursive: true });
    }
    fs.writeFileSync(path.join(site, 'torch', '_C.cp' + abi + '-win_amd64.pyd'), '');
    gpu.writeGpuManifest(kind, { source: 'local' });
    return site;
  }
  function env(candidate) {
    const result = { Path: 'base', PYTHONPATH: 'do-not-inherit', FUFUMIDI_GPU_KINDS: 'foreign', FUFUMIDI_DISABLE_GPU: '1' };
    gpu.applyGpuEnv(result, '3.12', candidate);
    return result;
  }
  function ipc(probe, overrides = {}) {
    const handlers = new Map();
    registerGpuIpc({
      ...gpu, path, fs, currentPythonMinor: () => '3.12', pythonForMinor: () => true,
      ipcMain: { handle: (k, fn) => handlers.set(k, fn) },
      stopEngineWorker: async () => {},
      runEngineInline: async (code, kind) => ({
        ok: true, out: '###BACKEND ' + JSON.stringify(probe(kind, code)),
      }),
      ...overrides,
    });
    return (method, ...args) => handlers.get('gpu:' + method)({}, ...args);
  }
  return { install, env, ipc };
}

test('ROCm view rebuilds stale views with SDK modules but excludes host scientific packages', t => {
  const { install, env } = setup(t);
  const sdk = ['rocm_sdk', '_rocm_sdk_core', '_rocm_sdk_libraries_custom',
    'rocm_sdk_core-7.2.0.dev0.dist-info', 'rocm_sdk_libraries_custom-7.2.0.dev0.dist-info'];
  const site = install('rocm', '312', sdk);
  const view = path.join(gpu.gpuEnhanceDir('rocm'), 'engine-view');
  fs.mkdirSync(view);
  fs.writeFileSync(path.join(view, '.fufumidi-view'), 'v1|' + site);
  const result = env('rocm');
  assert.equal(result.PYTHONPATH, view);
  const entries = fs.readdirSync(view);
  for (const name of sdk) assert.ok(entries.includes(name), name);
  for (const name of ['numpy', 'transformers']) assert.ok(!entries.includes(name));
});

test('Candidate verification isolates the XPU runtime even when CUDA is already selected', t => {
  const { install, env } = setup(t);
  install('cuda');
  install('rvc');
  gpu.recordGpuCheck('cuda', { ok: true });
  const site = install('xpu', '312', ['Library/bin', 'bin']);
  const result = env('xpu');
  assert.equal(result.FUFUMIDI_GPU_KINDS, 'xpu');
  assert.equal(result.FUFUMIDI_DISABLE_GPU, undefined);
  assert.equal(result.PYTHONPATH, gpu.gpuEnhanceView('xpu'));
  assert.ok(result.Path.split(path.delimiter).includes(path.join(site, 'Library', 'bin')));
  assert.equal(env().FUFUMIDI_GPU_KINDS, 'cuda');
  assert.equal(env('rvc').FUFUMIDI_DISABLE_GPU, '1');
});

test('DirectML provides ONNX only and does not expose a bundled torch or numpy', t => {
  const { install, env } = setup(t);
  install('dml', '312', ['onnxruntime_directml-1.24.4.dist-info']);
  const view = env('dml').PYTHONPATH;
  assert.ok(fs.existsSync(path.join(view, 'onnxruntime')));
  assert.ok(!fs.existsSync(path.join(view, 'torch')));
  assert.ok(!fs.existsSync(path.join(view, 'numpy')));
});

test('CPU environment clears stale backend flags when the last GPU check fails', t => {
  const { install, env } = setup(t);
  install('rocm');
  gpu.recordGpuCheck('rocm', { ok: false, error: 'unsupported' });
  const cpu = env();
  assert.equal(cpu.FUFUMIDI_DISABLE_GPU, '1');
  assert.equal(cpu.PYTHONPATH, undefined);
  assert.equal(cpu.FUFUMIDI_GPU_KINDS, undefined);
  assert.equal(env('rocm').FUFUMIDI_GPU_KINDS, 'rocm');
});

test('IPC status separates installed, verified and selected across repeated backend switches', async t => {
  const { install, env, ipc } = setup(t);
  for (const kind of ['cuda', 'rocm', 'xpu']) install(kind);
  t.mock.method(Date, 'now', () => 100);
  const calls = [];
  let success = true;
  const invoke = ipc(kind => {
    calls.push(kind);
    return { ok: success, compute_ok: success, error: success ? '' : 'device operation failed' };
  });
  const before = await invoke('status');
  assert.equal(before.cudaActive, false);
  assert.equal(before.xpuActive, false);
  for (const kind of ['cuda', 'rocm', 'xpu']) {
    assert.equal((await invoke('activate', kind)).ok, true);
    const status = await invoke('status');
    assert.equal(status.active, kind);
    assert.deepEqual(status.kinds.filter(k => status[k + 'Active']), [kind]);
    assert.equal(env().FUFUMIDI_GPU_KINDS, kind);
  }
  success = false;
  assert.equal((await invoke('activate', 'xpu')).ok, false);
  const status = await invoke('status');
  assert.equal(status.active, 'rocm');
  assert.equal(status.packs.find(p => p.kind === 'xpu').error, 'device operation failed');
  // The independent ORT child has no valid probe response in this fixture.
  // Torch must remain selected and the failed secondary capability visible.
  const cuda = status.packs.find(p => p.kind === 'cuda');
  assert.equal(cuda.passed, true);
  assert.equal(cuda.acceleration.issue, 'ONNX_PROBE');
  assert.deepEqual(calls, ['cuda', 'cuda', 'rocm', 'xpu', 'xpu']);
});

test('ABI mismatch and unknown package never start an interpreter', async t => {
  const { install, env, ipc } = setup(t);
  install('xpu', '311');
  const invoke = ipc(() => assert.fail('should not launch'));
  assert.equal((await invoke('activate', 'xpu')).ok, false);
  assert.equal((await invoke('activate', 'unknown')).ok, false);
  assert.equal((await invoke('status')).packs[0].abi, '3.11');
  assert.equal(env('xpu').FUFUMIDI_DISABLE_GPU, '1');
});

test('DirectML validates DXGI adapter numbers, persists the selected device, and clears stale selection', async t => {
  const { install, env, ipc } = setup(t);
  install('dml');
  install('cuda');
  const probes = [];
  const invoke = ipc((kind, code) => {
    probes.push([kind, code]);
    return { ok: true, adapter: 2, adapters: [{ id: 2, name: 'Adapter' }] };
  });
  for (const id of [-1, 1.5, '1', 64]) {
    assert.equal((await invoke('activate', 'dml', id)).ok, false);
  }
  assert.deepEqual(probes, []);
  assert.equal((await invoke('activate', 'dml', 2)).ok, true);
  assert.equal(probes[0][0], 'dml');
  assert.match(probes[0][1], /idx = 2\b/);
  assert.equal(env().FUFUMIDI_DML_DEVICE, '2');
  const status = await invoke('status');
  assert.equal(status.packs.find(p => p.kind === 'dml').adapter, 2);
  const inherited = { FUFUMIDI_DML_DEVICE: '2' };
  gpu.applyGpuEnv(inherited, '3.12', 'cuda');
  assert.equal(inherited.FUFUMIDI_DML_DEVICE, undefined);
});

test('runtime views repair missing or misdirected junctions without touching the other package', t => {
  const { install } = setup(t);
  for (const kind of ['cuda', 'rocm', 'xpu']) {
    const site = install(kind, '312', ['_rocm_sdk_core']);
    const view = gpu.gpuEnhanceView(kind);
    const unrelated = path.join(site, 'numpy');
    fs.writeFileSync(path.join(unrelated, 'sentinel'), 'keep');
    const expected = ['torch', 'onnxruntime'];
    if (kind === 'rocm') expected.push('_rocm_sdk_core');
    for (const name of expected) {
      const link = path.join(view, name);
      fs.unlinkSync(link);
      if (name !== 'torch') fs.symlinkSync(unrelated, link, 'junction');
      assert.equal(gpu.gpuEnhanceView(kind), view);
      assert.equal(fs.realpathSync(link), fs.realpathSync(path.join(site, name)));
      assert.equal(fs.readFileSync(path.join(unrelated, 'sentinel'), 'utf8'), 'keep');
    }
  }
});

test('DirectML repairs a missing runtime junction even when the view stamp survived', t => {
  const { install, env } = setup(t);
  const site = install('dml');
  gpu.recordGpuCheck('dml', { ok: true, adapter: 1 });
  const view = env().PYTHONPATH;
  const link = path.join(view, 'onnxruntime');
  fs.unlinkSync(link);
  const restored = env();
  assert.equal(restored.FUFUMIDI_DML_DEVICE, '1');
  assert.equal(fs.realpathSync(path.join(restored.PYTHONPATH, 'onnxruntime')),
    fs.realpathSync(path.join(site, 'onnxruntime')));
  assert.ok(!fs.existsSync(path.join(restored.PYTHONPATH, 'numpy')));
});

test('DirectML package upgrades validate the selected adapter and roll back if it fails', async t => {
  const { install, env, ipc } = setup(t);
  const site = install('dml');
  gpu.recordGpuCheck('dml', { ok: true, adapter: 1 });
  const file = path.join(paths.gpuEnhanceRoot(), 'fufumidi-gpu-dml-710.zip');
  fs.writeFileSync(file, 'fixture');
  let generation = 0;
  const probes = [];
  const invoke = ipc((kind, code) => {
    probes.push([kind, code.match(/^idx = (.*)$/m)[1]]);
    return { ok: generation === 1, adapter: 1, error: generation === 1 ? '' : 'probe failed' };
  }, {
    resolvePython: () => 'fake-python',
    engineDir: paths.tempDir,
    spawn: (_py, args) => {
      const child = new (require('node:events').EventEmitter)();
      child.stderr = new (require('node:stream').PassThrough)();
      const dir = path.join(args.at(-1), 'site-packages', 'onnxruntime');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'generation'), String(++generation));
      setImmediate(() => child.emit('close', 0));
      return child;
    },
  });
  const update = await invoke('importLocal', file);
  assert.ok(update.ok, update.error);
  assert.equal(env().FUFUMIDI_DML_DEVICE, '1');
  const rejected = await invoke('importLocal', file);
  assert.equal(rejected.ok, false);
  assert.equal(rejected.restored, true);
  assert.deepEqual(probes, [['dml', '1'], ['dml', '1']]);
  assert.equal(fs.readFileSync(path.join(site, 'onnxruntime', 'generation'), 'utf8'), '1');
  assert.equal(env().FUFUMIDI_DML_DEVICE, '1');
});

function makeEngine(t) {
  const { state, makeFakeChild, waitFor } = require('./swarm-transcribe-harness.js');
  const { createEngineService } = require('../main/engine.js');
  const children = [];
  let backend = 'rocm';
  state.spawnImpl = (_, args, options) => {
    const child = makeFakeChild(args);
    child.env = options.env;
    const write = child.stdin.write.bind(child.stdin);
    child.stdin.write = data => {
      write(data);
      if (JSON.parse(data).cmd === 'exit') setImmediate(() => child.closeWith());
    };
    children.push(child);
    return child;
  };
  const service = createEngineService({
    engineDir: () => os.tmpdir(), resolvePython: () => 'fake-python',
    engineEnv: (_, candidate) => ({ backend: candidate ?? backend }),
  });
  t.after(async () => {
    await service.stopEngineWorker();
    for (const child of children) if (child.exitCode === null) child.closeWith();
    state.spawnImpl = null;
  });
  return { service, children, waitFor, switchTo: kind => { backend = kind; } };
}

test('GPU switch rejects busy sessions, then retires idle ones and reuses the same handle', async t => {
  const { service, children, switchTo } = makeEngine(t);
  const session = service.createEngineSession('engine_diffsinger.py', ['serve']);
  const first = session.request(['render']);
  const old = children[0];
  assert.equal(old.env.backend, 'rocm');
  await assert.rejects(service.prepareGpuChange(), /任务/);
  assert.equal(old.stdin.writes.length, 1);
  assert.equal(old.killed, false);
  old.emitOut('###RESULT {"id":1,"ok":true}\n');
  assert.equal((await first).ok, true);
  await service.prepareGpuChange();
  assert.equal(old.exitCode, 0);
  assert.equal(service.activeChildren.size, 0);
  switchTo('xpu');
  const second = session.request(['render']);
  assert.equal(children[1].env.backend, 'xpu');
  children[1].emitOut('###RESULT {"id":2,"ok":true}\n');
  assert.equal((await second).ok, true);

  // A new request can arrive before the old process has closed. The stale
  // close event must not reject that request or orphan the new session.
  const preparing = service.prepareGpuChange();
  const third = session.request(['render']);
  await assert.rejects(preparing, /任务/);
  assert.equal(children[2].killed, false);
  children[2].emitOut('###RESULT {"id":3,"ok":true}\n');
  assert.equal((await third).ok, true);
  await service.prepareGpuChange();
  assert.equal(service.activeChildren.size, 0);
});

test('GPU switch protects workers while starting and processing, and drains the idle pool', async t => {
  const { service, children, waitFor } = makeEngine(t);
  const result = service.engineWorkerConvert({ audio: 'a.wav', out: 'a.mid' });
  await assert.rejects(service.prepareGpuChange(), /任务/);
  await waitFor(() => children.length === 1);
  const worker = children[0];
  assert.equal(worker.killed, false);
  worker.emitOut('###READY\n');
  await waitFor(() => worker.stdin.writes.length);
  await assert.rejects(service.prepareGpuChange(), /任务/);
  worker.emitOut('###RESULT {"_id":"w1","ok":true}\n');
  assert.equal((await result).ok, true);
  await service.prepareGpuChange();
  assert.equal(worker.killed, true);
  assert.equal(service.activeChildren.size, 0);
});

test('One-shot engine tasks cannot be interrupted by switching GPU packages', async t => {
  const { service, children } = makeEngine(t);
  service.spawnEngine(['convert'], { timeoutMs: 10000 });
  await assert.rejects(service.prepareGpuChange(), /任务/);
  assert.equal(children[0].killed, false);
  children[0].closeWith();
  await service.prepareGpuChange();
});

test('Inline probe receives the requested candidate without changing the active backend', async t => {
  const { service, children } = makeEngine(t);
  for (const candidate of ['xpu', undefined]) {
    const probe = service.runEngineInline('pass', candidate);
    const child = children.at(-1);
    assert.equal(child.env.backend, candidate || 'rocm');
    child.closeWith();
    assert.equal((await probe).ok, true);
  }
});

test('7.1 GPU volumes are selected only after publishing the checksum and cannot mix with old volumes', async t => {
  const { gpuAssetsFor, verifyDownloaded } = require('../main/gpu-ipc.js');
  const sha = 'sha256:' + require('node:crypto').createHash('sha256').update('1234').digest('hex');
  const entry = suffix => ({ name: 'fufumidi-gpu-cuda' + suffix, size: 4, digest: sha });
  const one = entry('-710.zip.001'), two = entry('-710.zip.002'), sum = entry('-710.zip.sha256');
  assert.deepEqual(gpuAssetsFor([two, one], 'cuda'), []);
  assert.deepEqual(gpuAssetsFor([one, sum, entry('.zip.002')], 'cuda'), []);
  assert.deepEqual(gpuAssetsFor([two, sum, one, entry('.zip.001')], 'cuda'), [one, two]);
  assert.deepEqual(gpuAssetsFor([entry('-710.zip'), sum], 'cuda'), [entry('-710.zip')]);
  assert.equal(gpu.inferGpuKind('C:\\cuda\\fufumidi-gpu-dml-710.zip'), 'dml');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'volume-'));
  const file = path.join(root, one.name);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(file, '1234');
  await verifyDownloaded(file, sha, 4);
  await assert.rejects(verifyDownloaded(file, sha, 5));
  fs.writeFileSync(file, '4321');
  await assert.rejects(verifyDownloaded(file, sha, 4), /SHA-256/);
});

test('a replacement that fails compute validation restores the same-brand installation', async t => {
  const { install } = setup(t);
  const old = install('xpu');
  fs.writeFileSync(path.join(old, 'retained'), 'ok');
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'new-xpu-'));
  t.after(() => fs.rmSync(src, { recursive: true, force: true }));
  fs.writeFileSync(path.join(src, 'candidate'), 'new');
  const r = await gpu.installGpuSite('xpu', src, {}, async () => ({ ok: false }));
  assert.equal(r.restored, true);
  assert.equal(fs.readFileSync(path.join(old, 'retained'), 'utf8'), 'ok');
  assert.ok(!fs.existsSync(path.join(old, 'candidate')));
});

test('GPU operations cannot race an in-flight validation or delete its files', async t => {
  const { ipc, install } = setup(t);
  const site = install('cuda');
  const run = ipc(() => ({ ok: true, name: 'test' }));
  const check = run('activate', 'cuda');
  const other = await run('uninstall', 'cuda');
  assert.equal(other.ok, false);
  assert.match(other.error, /稍后重试/);
  assert.equal((await check).ok, true);
  assert.equal(fs.existsSync(site), true);
  assert.equal((await run('activate', 'cuda')).ok, true);
});

test('local single archive validates its checksum before extracting', async t => {
  const { ipc } = setup(t);
  const root = paths.gpuEnhanceRoot();
  const file = path.join(root, 'fufumidi-gpu-dml-710.zip');
  fs.writeFileSync(file, 'bad');
  fs.writeFileSync(file + '.sha256', '0'.repeat(64) + '  ' + path.basename(file) + '\n');
  const result = await ipc()('importLocal', file);
  assert.equal(result.ok, false);
  assert.match(result.error, /SHA-256/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'bad');
});
