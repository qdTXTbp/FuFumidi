// 插件沙箱回归测试：白名单 require 放行安全模块，拒绝 fs 等危险模块。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import test from 'node:test';

const require = createRequire(import.meta.url);
const PluginHost = require('../plugin-host.js');

function makeHost(settings = {}) {
  return new PluginHost({
    getSettings: () => settings,
    saveSettings: (s) => Object.assign(settings, s),
    spawnEngine: () => null,
    broadcast: () => {},
    getSongMeta: () => null,
  });
}

function createPlugin(root, id, entryJs) {
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify({ id, name: id, version: '1.0.0', entry: 'index.js' }));
  fs.writeFileSync(path.join(dir, 'index.js'), entryJs);
  return dir;
}

test('sandboxed plugin can use whitelisted builtins and is invokable', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fufu-plugin-test-'));
  try {
    createPlugin(root, 'demo', `
      const path = require('path');
      module.exports = {
        activate(ctx) { ctx.commands.register('hello', async (payload) => ({ ok: true, payload, dir: path.basename(__dirname) })); },
        deactivate() {},
      };
    `);
    const host = makeHost({ plugins_enabled: ['demo'] });
    host.setRoots([root]);
    host.loadAll();
    assert.equal(host.list().length, 1);
    await host.waitUntilReady('demo');
    const r = await host.invoke('demo', 'hello', { x: 1 });
    assert.equal(r.ok, true);
    assert.equal(r.result.dir, 'demo');
    await host.setEnabled('demo', false);
    assert.equal(host.list()[0].status, 'disabled');
    await host.setEnabled('demo', true);
    assert.equal(host.list()[0].status, 'ready');
    await host.quiesce('demo');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('sandbox rejects dangerous builtin require', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fufu-plugin-test-'));
  try {
    createPlugin(root, 'bad', `require('fs'); module.exports = { activate() {} };`);
    const host = makeHost({ plugins_enabled: ['bad'] });
    host.setRoots([root]);
    host.loadAll();
    await assert.rejects(host.waitUntilReady('bad'), /沙箱拒绝/);
    assert.equal(host.list()[0].status, 'failed');
    await host.quiesce('bad');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('sandbox blocks relative require escaping plugin root', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fufu-plugin-test-'));
  try {
    // 放一个 plugin 目录和一个同级危险文件
    const outside = path.join(root, 'outside.js');
    fs.writeFileSync(outside, `module.exports = 1;`);
    createPlugin(root, 'escape', `require('../outside.js'); module.exports = { activate() {} };`);
    const host = makeHost({ plugins_enabled: ['escape'] });
    host.setRoots([root]);
    host.loadAll();
    await assert.rejects(host.waitUntilReady('escape'), /越界/);
    assert.equal(host.list()[0].status, 'failed');
    await host.quiesce('escape');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
test('sandbox rejects oversized command payload', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fufu-plugin-test-'));
  try {
    createPlugin(root, 'large', `
      module.exports = {
        activate(ctx) { ctx.commands.register('echo', async (p) => p); },
        deactivate() {},
      };
    `);
    const host = makeHost({ plugins_enabled: ['large'] });
    host.setRoots([root]);
    host.loadAll();
    await host.waitUntilReady('large');
    const r = await host.invoke('large', 'echo', { data: 'x'.repeat(1024 * 1024 + 1) });
    assert.equal(r.ok, false);
    assert.match(r.error, /命令参数过大/);
    await host.quiesce('large');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
test('sandbox can deny engine capability through permissions', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fufu-plugin-test-'));
  try {
    const dir = path.join(root, 'noengine');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify({ id: 'noengine', name: 'NoEngine', version: '1.0.0', entry: 'index.js', permissions: ['commands'] }));
    fs.writeFileSync(path.join(dir, 'index.js'), `module.exports = { activate(ctx) { ctx.commands.register('probe', () => ctx.engine.run([])); } };`);
    const host = makeHost({ plugins_enabled: ['noengine'] });
    host.setRoots([root]);
    host.loadAll();
    await host.waitUntilReady('noengine');
    const response = await host.invoke('noengine', 'probe', {});
    assert.equal(response.result.code, -1);
    assert.match(response.result.err, /没有 engine.run 权限/);
    await host.quiesce('noengine');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
test('worker-mode plugin runs in a separate worker thread', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fufu-plugin-test-'));
  try {
    const dir = path.join(root, 'workerplug');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify({ id: 'workerplug', name: 'WorkerPlug', version: '1.0.0', entry: 'index.js', sandbox: 'worker', commands: ['who'] }));
    fs.writeFileSync(path.join(dir, 'index.js'), `
      const path = require('path');
      module.exports = {
        activate(ctx) { ctx.commands.register('who', async () => ({ thread: typeof process !== 'undefined' ? process.threadId : null, dir: path.basename(__dirname) })); },
        deactivate() {},
      };
    `);
    const host = makeHost({ plugins_enabled: ['workerplug'] });
    host.setRoots([root]);
    host.loadAll();
    await host.waitUntilReady('workerplug');
    const r = await host.invoke('workerplug', 'who', {});
    assert.equal(r.ok, true);
    assert.equal(r.result.dir, 'workerplug');
    assert.notEqual(r.result.thread, null);
    const wpl = host._plugins.get('workerplug');
    if (wpl && wpl.worker) await wpl.worker.terminate();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
test('API-versioned plugin only receives declared optional capabilities', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fufu-plugin-api-'));
  try {
    const dir = path.join(root, 'strictcap');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify({ id: 'strictcap', name: 'StrictCap', version: '1.0.0', apiVersion: 1, entry: 'index.js', permissions: ['commands'] }));
    fs.writeFileSync(path.join(dir, 'index.js'), `module.exports = { activate(ctx) { ctx.commands.register('caps', () => ({ settings: !!ctx.settings, engine: !!ctx.engine, events: !!ctx.events, ui: !!ctx.ui, app: !!ctx.app })); } };`);
    const host = makeHost({ plugins_enabled: ['strictcap'] });
    host.setRoots([root]);
    host.loadAll();
    await host.waitUntilReady('strictcap');
    const r = await host.invoke('strictcap', 'caps', {});
    assert.equal(r.ok, true);
    assert.deepEqual(r.result, { settings: false, engine: false, events: false, ui: false, app: false });
    await host.quiesce('strictcap');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('plugin requiring a newer API version is refused instead of mis-loaded', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fufu-plugin-api2-'));
  try {
    const dir = path.join(root, 'futureapi');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify({ id: 'futureapi', name: 'FutureAPI', version: '1.0.0', apiVersion: 2, entry: 'index.js' }));
    fs.writeFileSync(path.join(dir, 'index.js'), `module.exports = { activate() {} };`);
    const host = makeHost({ plugins_enabled: ['futureapi'] });
    host.setRoots([root]);
    const listed = host.loadAll();
    assert.equal(listed.some((p) => p.id === 'futureapi'), false);
    await assert.rejects(host.waitUntilReady('futureapi'), /插件未加载/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
test('worker settings are scoped and incomplete activation cannot change them', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fufu-plugin-settings-'));
  const settings = { theme: 'blue', plugins_enabled: ['bad', 'good', 'slow'],
    plugins: { bad: { keep: 1 }, good: { gain: 42 }, slow: { keep: 2 } } };
  const host = makeHost(settings);
  t.after(async () => {
    for (const id of ['bad', 'slow', 'good']) await host.quiesce(id);
    fs.rmSync(root, { recursive: true, force: true });
  });
  const dir = createPlugin(root, 'bad', "module.exports = async ctx => { ctx.settings.set('keep', 0); throw Error('activation failed'); }");
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify({ id: 'bad', sandbox: 'main', entry: 'index.js' }));
  createPlugin(root, 'good', "module.exports = ctx => ctx.commands.register('read', () => ctx.settings.get())");
  createPlugin(root, 'slow', "module.exports = async ctx => { ctx.settings.set('keep', 0); await new Promise(() => {}); }");
  host.setRoots([root]);
  host.loadAll();
  await assert.rejects(host.waitUntilReady('bad'), /activation failed/);
  await assert.rejects(host.waitUntilReady('slow', undefined, 100), /超时/);
  await host.waitUntilReady('good');
  assert.deepEqual((await host.invoke('good', 'read')).result, { gain: 42 });
  assert.equal(settings.plugins.bad.keep, 1);
  assert.equal(settings.plugins.slow.keep, 2);
  assert.equal(host.list().find(p => p.id === 'slow').status, 'failed');
  assert.equal(settings.theme, 'blue');
});

test('failed enable rolls back plugins_enabled and isolates that plugin', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fufu-plugin-enable-'));
  const settings = { plugins_enabled: [] };
  const host = makeHost(settings);
  t.after(async () => { for (const id of ['boom', 'ok']) await host.quiesce(id); fs.rmSync(root, { recursive: true, force: true }); });
  createPlugin(root, 'boom', "module.exports = ctx => { throw Error('activation failed'); };");
  createPlugin(root, 'ok', "module.exports = ctx => ctx.commands.register('ok', () => 1);");
  host.setRoots([root]);
  host.loadAll();
  await assert.rejects(host.setEnabled('boom', true), /activation failed/);
  assert.equal(settings.plugins_enabled.includes('boom'), false);
  assert.equal(host.list().find((p) => p.id === 'boom').enabled, false);
  await host.setEnabled('ok', true);
  assert.equal(settings.plugins_enabled.includes('ok'), true);
});

test('plugin contract keeps legacy capability rules but scopes explicit apiVersion', () => {
  const C = require('../plugin-contract.js');
  const legacy = { permissions: ['commands'] };
  assert.equal(C.hasCapability(legacy, 'engine'), false);
  assert.equal(C.hasCapability(legacy, 'settings'), true);
  assert.equal(C.hasCapability({ permissions: ['engine.run'] }, 'engine'), true);
  assert.equal(C.hasCapability({}, 'engine'), true, 'no permissions keeps full legacy access');
  const strict = { apiVersion: 1, permissions: ['commands', 'engine.run'] };
  assert.equal(C.hasCapability(strict, 'engine'), true);
  assert.equal(C.hasCapability(strict, 'settings'), false);
  assert.equal(C.hasCapability(strict, 'ui'), false);
  assert.equal(C.apiCompatible({ apiVersion: 2 }), false);
  assert.equal(C.apiSummary(legacy).legacyApi, true);
});

test('worker deactivate runs on the activated instance before quiesce resolves', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fufu-plugin-deactivate-'));
  const settings = { plugins_enabled: ['closer'] };
  const host = makeHost(settings);
  t.after(async () => { await host.quiesce('closer'); fs.rmSync(root, { recursive: true, force: true }); });
  createPlugin(root, 'closer', `
    let activeCtx = null;
    module.exports = {
      activate(ctx) { activeCtx = ctx; ctx.commands.register('noop', () => 'ok'); },
      deactivate() { if (activeCtx) activeCtx.settings.set('closed', true); }
    };
  `);
  host.setRoots([root]);
  host.loadAll();
  await host.waitUntilReady('closer');
  await host.quiesce('closer');
  assert.equal(settings.plugins?.closer?.closed, true, 'deactivate must run on the same module instance and acknowledge before termination');
});
