'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { hasRvcEncoder, rvcSupported, rvcPipArgs, wheelSources, matchesWheel } = require('../main/rvc-runtime');
const wheels = require('../main/rvc-wheels.json');
const { chooseGpuInstall } = require('../main/gpu-track');

test('RVC works without a GPU and only targets supported Windows wheels', () => {
  assert.deepEqual(chooseGpuInstall('rvc', {}), { kind: 'rvc', requirements: 'rvc' });
  assert.equal(rvcSupported('3.12', 'win32', 'x64'), true);
  for (const args of [['3.11', 'win32', 'x64'], ['3.12', 'win32', 'arm64'], ['3.12', 'linux', 'x64']]) {
    assert.equal(rvcSupported(...args), false);
  }
});

test('RVC resolves only pinned, hash-verified wheels in an isolated target', () => {
  const req = path.join('temporary folder', 'rvc-wheels.txt');
  const args = rvcPipArgs(req, 'site with spaces');
  for (const flag of ['--isolated', '--only-binary=:all:', '--no-deps', '--require-hashes', '--no-input', '--no-index']) {
    assert.ok(args.includes(flag), flag);
  }
  assert.equal(args[args.indexOf('--target') + 1], 'site with spaces');
  assert.equal(args[args.indexOf('-r') + 1], req);
  assert.deepEqual(args.filter(arg => /^https?:/.test(arg)), []);
  assert.deepEqual(wheels.map(w => w.pkg).sort(),
    ['faiss-cpu', 'huggingface-hub', 'praat-parselmouth', 'regex', 'tokenizers', 'transformers']);
  for (const wheel of wheels) {
    assert.match(wheel.sha256, /^[0-9a-f]{64}$/);
    assert.ok(wheel.size > 0 && wheel.size < 14e6);
    assert.match(wheel.url, /^https:\/\/files\.pythonhosted\.org\/packages\/[0-9a-f/]+\/[a-z0-9_.-]+\.whl$/);
    assert.ok(path.basename(wheel.url).startsWith(wheel.pkg.replaceAll('-', '_') + '-'));
    const auto = wheelSources(wheel.url, 'auto');
    assert.deepEqual(auto, wheelSources(wheel.url, 'cnb'));
    assert.equal(wheelSources(wheel.url, 'github')[0], wheel.url);
    assert.equal(auto[2], wheel.url);
    assert.deepEqual(auto.map(src => new URL(src).hostname),
      ['pypi.tuna.tsinghua.edu.cn', 'mirrors.aliyun.com', 'files.pythonhosted.org']);
    assert.ok(auto.every(src => src.endsWith(new URL(wheel.url).pathname)));
  }
});

test('a corrupted cache file or mirror response fails the same size and digest checks', () => {
  const sample = { size: 3, sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' };
  assert.equal(matchesWheel(Buffer.from('abc'), sample), true);
  assert.equal(matchesWheel(Buffer.from('abd'), sample), false);
  assert.equal(matchesWheel(Buffer.from('ab'), sample), false);
});

test('RVC progress has a cancelable task without a second read-only GPU task', async () => {
  const registry = require('../main/download-registry');
  const center = require('../main/taskcenter').getTaskCenter();
  let stopped = 0;
  const spec = { domain: 'runtime', key: 'rvc', title: 'RVC 推理包', onCancel: () => { stopped++; } };
  registry.observe('gpu:progress', { percent: 10 });
  await registry.run(spec, async task => {
    task.progress({ percent: 34 });
    registry.observe('gpu:progress', { kind: 'rvc', percent: 34 });
    const item = center.get(task.id);
    assert.equal(item.title, '运行时 · RVC 推理包');
    assert.equal(item.progress, .34);
    assert.equal(item.cancelable, true);
    assert.equal(center.cancel(item.id).ok, true);
    assert.equal(task.ctrl.signal.aborted, true);
    assert.equal(stopped, 1);
    assert.equal(center.get(item.id).status, 'canceled');
    return { ok: false, canceled: true };
  });
  for (const [expected, result] of [['error', { ok: false, error: 'import failed' }],
    ['canceled', { ok: false, canceled: true }], ['done', { ok: true }]]) {
    let id;
    await registry.run(spec, async task => {
      id = task.id;
      task.progress({ percent: 90 });
      return result;
    });
    assert.equal(center.get(id).status, expected);
  }
  assert.equal(registry.activeCount(), 1);
  registry.observe('gpu:progress', { done: true });
  assert.equal(registry.activeCount(), 0);
});

test('offline checks inspect required files without importing optional code or needing torch', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rvc-pack-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(hasRvcEncoder(dir), false);
  for (const name of ['transformers/__init__.py', 'transformers/models/hubert/modeling_hubert.py',
    'tokenizers/__init__.py', 'tokenizers/tokenizers.pyd', 'huggingface_hub/__init__.py',
    'regex/__init__.py', 'regex/_regex.cp312-win_amd64.pyd']) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'not executable');
  }
  assert.equal(hasRvcEncoder(dir), true);
  fs.truncateSync(path.join(dir, 'tokenizers', 'tokenizers.pyd'));
  assert.equal(hasRvcEncoder(dir), false);
});
