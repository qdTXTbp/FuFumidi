'use strict';
// L42: worker 与主进程沙箱插件停用都调用激活时的原模块实例并等待 deactivate 完成。
const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const PluginHost = require('../plugin-host');
const roots = [];
const live = [];
after(async () => {
  for (const { host, id } of live) { try { await host.quiesce(id); } catch (_) {} }
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});
function tempDir(prefix) { const r = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); roots.push(r); return r; }
function createPlugin(root, id, source, extra = {}) {
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify({ id, name: id, version: '1.0.0', entry: 'index.js', apiVersion: 1, permissions: ['commands', 'settings'], ...extra }));
  fs.writeFileSync(path.join(dir, 'index.js'), source);
}
function makeHost(settings) {
  return new PluginHost({ getSettings: () => settings, saveSettings: (s) => Object.assign(settings, s), spawnEngine: () => null, broadcast: () => {}, getSongMeta: () => null });
}

test('disabling blocks late commands, events and UI while preserving cleanup writes', async (t) => {
  const root = tempDir('fufumidi-swarm-plugin-wdisable-');
  const id = 'closing';
  const settings = { plugins_enabled: [id], plugins: {} };
  const host = makeHost(settings);
  createPlugin(root, id, `
    let active;
    module.exports = {
      activate(ctx) {
        active = ctx;
        ctx.commands.register('touch', () => ctx.settings.set('lateCommand', true));
        ctx.events.on('touch', () => ctx.settings.set('lateEvent', true));
      },
      async deactivate() {
        await new Promise(resolve => setTimeout(resolve, 80));
        active.settings.set('closed', true);
      },
    };
  `, { permissions: ['commands', 'settings', 'events', 'ui'], renderer: 'ui.js' });
  fs.writeFileSync(path.join(root, id, 'ui.js'), 'void 0;');
  host.setRoots([root]);
  host.loadAll();
  t.after(() => host.quiesce(id));
  await host.waitUntilReady(id);
  assert.equal(host.getUi(id).ok, true);
  const stop = host.setEnabled(id, false);
  const invoke = host.invoke(id, 'touch', {});
  const pending = host._workerRequests.size;
  const ui = host.getUi(id);
  const row = host.list().find(p => p.id === id);
  host.emit('touch', {});
  await stop;
  assert.deepEqual(settings.plugins[id], { closed: true });
  assert.equal(pending, 0);
  assert.equal(ui.ok, false);
  assert.equal(row.enabled, false);
  assert.notEqual(row.status, 'ready');
  assert.equal((await invoke).ok, false);
});

test('retry after failed worker activation does not wait for an already exited worker', async () => {
  const host = makeHost({ plugins_enabled: [] });
  const { EventEmitter } = require('node:events');
  let posted = false;
  const worker = Object.assign(new EventEmitter(), {
    threadId: -1, terminate: async () => {}, postMessage() { posted = true; },
  });
  host._plugins.set('failed', { id: 'failed', status: 'failed', worker });
  await host.quiesce('failed');
  assert.equal(posted, false);
  assert.equal(worker.listenerCount('message'), 0);
});

test('worker quiesce awaits deactivate on the activated module instance before terminating', async (t) => {
  const root = tempDir('fufumidi-swarm-plugin-wdeact-');
  const settings = { plugins_enabled: ['worker-closer'], plugins: {} };
  const host = makeHost(settings);
  t.after(async () => { await host.quiesce('worker-closer').catch(() => {}); });
  const source = [
    'let loads = 0;',
    'let activeCtx = null;',
    'module.exports = {',
    '  activate(ctx) { loads += 1; activeCtx = ctx; ctx.commands.register("info", () => ({ loads, active: !!activeCtx })); },',
    '  async deactivate() {',
    '    await new Promise((r) => setTimeout(r, 80));',
    '    activeCtx.settings.set("loadsAtDeactivate", loads);',
    '    activeCtx.settings.set("closedBy", activeCtx.id);',
    '  },',
    '};',
  ].join('\n');
  createPlugin(root, 'worker-closer', source);
  host.setRoots([root]);
  host.loadAll();
  await host.waitUntilReady('worker-closer');
  const before = await host.invoke('worker-closer', 'info', {});
  assert.equal(before.ok, true, JSON.stringify(before));
  assert.deepEqual(before.result, { loads: 1, active: true });
  const started = Date.now();
  const ok = await host.quiesce('worker-closer');
  const elapsed = Date.now() - started;
  assert.equal(ok, true);
  assert.ok(elapsed >= 60, 'quiesce 应等待异步 deactivate 与 deactivated 确认，实际 ' + elapsed + 'ms');
  assert.equal(settings.plugins['worker-closer'].closedBy, 'worker-closer');
  assert.equal(settings.plugins['worker-closer'].loadsAtDeactivate, 1, 'deactivate 必须在原模块实例执行，不能重新加载模块');
  assert.equal(host.list().some((p) => p.id === 'worker-closer'), false);
});

test('main-process sandbox plugin deactivate uses the original instance and is awaited', async () => {
  const root = tempDir('fufumidi-swarm-plugin-mdeact-');
  for (const name of ['plugin-host.js', 'plugin-sandbox-context.js', 'plugin-contract.js', 'plugin-worker.js']) {
    fs.copyFileSync(path.resolve(__dirname, '..', name), path.join(root, name));
  }
  const TmpPluginHost = require(path.join(root, 'plugin-host.js'));
  const pluginsRoot = path.join(root, 'plugins');
  fs.mkdirSync(pluginsRoot, { recursive: true });
  const source = [
    'let loads = 0;',
    'let active = null;',
    'module.exports = {',
    '  activate(ctx) { loads += 1; active = ctx; ctx.commands.register("info", () => ({ loads, active: !!active })); },',
    '  async deactivate() {',
    '    await new Promise((r) => setTimeout(r, 70));',
    '    active.settings.set("closedBy", active.id);',
    '    active.settings.set("loadsAtDeactivate", loads);',
    '  },',
    '};',
  ].join('\n');
  const dir = path.join(pluginsRoot, 'main-builtin-fixture');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify({ id: 'main-fixture', name: 'Main Fixture', version: '1.0.0', entry: 'index.js', sandbox: 'main', apiVersion: 1, permissions: ['commands', 'settings'] }));
  fs.writeFileSync(path.join(dir, 'index.js'), source);
  const settings = { plugins_enabled: ['main-fixture'], plugins: {} };
  const host = new TmpPluginHost({ getSettings: () => settings, saveSettings: (s) => Object.assign(settings, s), spawnEngine: () => null, broadcast: () => {}, getSongMeta: () => null });
  live.push({ host, id: 'main-fixture' });
  host.setRoots([pluginsRoot]);
  host.loadAll();
  const listed = host.list();
  assert.equal(listed.length, 1, '内置目录内的 sandbox:main 插件应按主进程沙箱加载');
  assert.equal(listed[0].status, 'ready');
  const info = await host.invoke('main-fixture', 'info', {});
  assert.equal(info.ok, true, JSON.stringify(info));
  assert.equal(info.result.loads, 1);
  assert.equal(info.result.active, true);
  const started = Date.now();
  const ok = await host.quiesce('main-fixture');
  const elapsed = Date.now() - started;
  assert.equal(ok, true);
  assert.ok(elapsed >= 50, 'quiesce 应等待主进程 deactivate 完成，实际 ' + elapsed + 'ms');
  assert.equal(settings.plugins['main-fixture'].closedBy, 'main-fixture');
  assert.equal(settings.plugins['main-fixture'].loadsAtDeactivate, 1, '必须是激活时的同一个模块实例');
  assert.equal(host.list().some((p) => p.id === 'main-fixture'), false);
});

test('worker setEnabled(false) awaits deactivate on the original instance and persists cleanup settings', async (t) => {
  const root = tempDir('fufumidi-swarm-plugin-wdisable-');
  const settings = { plugins_enabled: ['worker-disable'], plugins: {} };
  const host = makeHost(settings);
  t.after(async () => { await host.quiesce('worker-disable').catch(() => {}); });
  const source = [
    'let loads = 0;',
    'let activeCtx = null;',
    'module.exports = {',
    '  activate(ctx) { loads += 1; activeCtx = ctx; ctx.commands.register("info", () => ({ loads })); },',
    '  async deactivate() {',
    '    await new Promise((r) => setTimeout(r, 60));',
    '    activeCtx.settings.set("closedBy", activeCtx.id);',
    '    activeCtx.settings.set("loadsAtDeactivate", loads);',
    '  },',
    '};',
  ].join('\n');
  createPlugin(root, 'worker-disable', source);
  host.setRoots([root]);
  host.loadAll();
  await host.waitUntilReady('worker-disable');
  const started = Date.now();
  const ok = await host.setEnabled('worker-disable', false);
  const elapsed = Date.now() - started;
  assert.equal(ok, true);
  assert.ok(elapsed >= 45, 'setEnabled(false) 应等待异步 deactivate，实际 ' + elapsed + 'ms');
  assert.equal(settings.plugins['worker-disable'].closedBy, 'worker-disable');
  assert.equal(settings.plugins['worker-disable'].loadsAtDeactivate, 1, '停用必须调用原模块实例的 deactivate');
  assert.equal(settings.plugins_enabled.includes('worker-disable'), false);
  const listed = host.list().find((p) => p.id === 'worker-disable');
  assert.ok(listed);
  assert.equal(listed.status, 'disabled');
  assert.equal(listed.enabled, false);
});

test('quiesce terminates a worker whose deactivate never resolves after a bounded wait', async (t) => {
  const root = tempDir('fufumidi-swarm-plugin-hangdeact-');
  const settings = { plugins_enabled: ['hang-deactivate'], plugins: {} };
  const host = makeHost(settings);
  t.after(async () => { await host.quiesce('hang-deactivate').catch(() => {}); });
  createPlugin(root, 'hang-deactivate', "module.exports = { activate(ctx) { ctx.commands.register('ping', () => 'pong'); }, deactivate() { return new Promise(() => {}); } };");
  host.setRoots([root]);
  host.loadAll();
  await host.waitUntilReady('hang-deactivate');
  const started = Date.now();
  const ok = await host.quiesce('hang-deactivate');
  const elapsed = Date.now() - started;
  assert.equal(ok, true);
  assert.ok(elapsed >= 1000, '应等待 deactivated 确认后再兜底终止，实际 ' + elapsed + 'ms');
  assert.ok(elapsed < 5000, 'deactivate 挂死时 quiesce 也应有界返回，实际 ' + elapsed + 'ms');
  assert.equal(host.list().some((p) => p.id === 'hang-deactivate'), false);
});
