'use strict';
// L41/L42: 激活超时、命令超时隔离、命令并发与 engine.run 不挂死。
const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const PluginHost = require('../plugin-host');
const roots = [];
const live = new Set();
after(async () => {
  for (const { host, id } of live) { try { await host.quiesce(id); } catch (_) {} }
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});
function makeRoot() { const r = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-swarm-plugin-life-')); roots.push(r); return r; }
function createPlugin(root, id, source, extra = {}) {
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify({ id, name: id, version: '1.0.0', entry: 'index.js', apiVersion: 1, permissions: ['commands'], ...extra }));
  fs.writeFileSync(path.join(dir, 'index.js'), source);
}
function makeHost(settings, extra = {}) {
  return new PluginHost({
    getSettings: () => settings,
    saveSettings: (s) => Object.assign(settings, s),
    spawnEngine: extra.spawnEngine || (() => null),
    broadcast: () => {},
    getSongMeta: () => null,
  });
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

test('only the worker owning an invocation can settle it', () => {
  const host = makeHost({});
  const a = { id: 'a' }, b = { id: 'b' };
  host._plugins.set(a.id, a);
  host._plugins.set(b.id, b);
  const replies = [];
  host._workerRequests.set(42, { pl: a, resolve: value => replies.push(value) });
  const msg = { type: 'invoke:result', requestId: 42, ok: true, result: 'ok' };
  host._handleWorkerMessage(b, msg);
  assert.equal(replies.length, 0);
  host._handleWorkerMessage(a, msg);
  assert.equal(replies[0].result, 'ok');
  assert.equal(host._workerRequests.size, 0);
});

test('late deactivation leaves the replacement instance registered', async () => {
  const host = makeHost({});
  const replacement = { id: 'reload' };
  host._plugins.set('reload', { id: 'reload', ctx: {}, module: {
    deactivate() { host._plugins.set('reload', replacement); },
  } });
  await host.quiesce('reload');
  assert.equal(host._plugins.get('reload'), replacement);
});

test('activation timeout through setEnabled rolls back only that plugin and sibling stays usable', async (t) => {
  const root = makeRoot();
  const settings = { plugins_enabled: ['good-life'], plugins: {} };
  const host = makeHost(settings);
  t.after(async () => { await host.quiesce('good-life').catch(() => {}); await host.quiesce('hang-life').catch(() => {}); });
  createPlugin(root, 'good-life', "module.exports = ctx => { ctx.commands.register('ping', () => 'pong'); };");
  createPlugin(root, 'hang-life', "module.exports = ctx => { ctx.settings.set('poison', true); return new Promise(() => {}); };", { permissions: ['commands', 'settings'] });
  host.setRoots([root]);
  host.loadAll();
  await host.waitUntilReady('good-life');
  await assert.rejects(host.setEnabled('hang-life', true), /超时/);
  assert.equal(settings.plugins_enabled.includes('hang-life'), false, '超时插件的 enable 标记必须回滚');
  assert.equal(settings.plugins_enabled.includes('good-life'), true);
  assert.equal(settings.plugins?.['hang-life'], undefined, '未完成激活的临时设置不应落盘');
  const listed = host.list();
  assert.equal(listed.find((p) => p.id === 'hang-life').enabled, false);
  assert.equal(listed.find((p) => p.id === 'hang-life').status, 'failed');
  assert.equal(listed.find((p) => p.id === 'good-life').status, 'ready');
  const ping = await host.invoke('good-life', 'ping', {});
  assert.equal(ping.ok, true, JSON.stringify(ping));
  assert.equal(ping.result, 'pong');
});

test('worker command timeout terminates/disables only offending plugin and other plugin stays callable', async (t) => {
  const root = makeRoot();
  const settings = { plugins_enabled: ['hangcmd', 'okcmd'], plugins: {} };
  const host = makeHost(settings);
  t.after(async () => { await host.quiesce('okcmd').catch(() => {}); await host.quiesce('hangcmd').catch(() => {}); });
  createPlugin(root, 'hangcmd', "module.exports = ctx => { ctx.commands.register('forever', () => new Promise(() => {})); };");
  createPlugin(root, 'okcmd', "module.exports = ctx => { ctx.commands.register('ping', () => 'still-ok'); };");
  host.setRoots([root]);
  host.loadAll();
  await host.waitUntilReady('hangcmd');
  await host.waitUntilReady('okcmd');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let res;
  try {
    const pending = host.invoke('hangcmd', 'forever', {});
    await new Promise((r) => setImmediate(r));
    t.mock.timers.tick(5 * 60 * 1000 + 50);
    res = await pending;
  } finally { t.mock.timers.reset(); }
  assert.equal(res.ok, false);
  assert.match(res.error, /超时/);
  assert.equal(settings.plugins_enabled.includes('hangcmd'), false, '命令超时插件从启用列表移除');
  assert.equal(settings.plugins_enabled.includes('okcmd'), true);
  const listed = host.list();
  assert.equal(listed.find((p) => p.id === 'hangcmd').enabled, false);
  assert.equal(listed.find((p) => p.id === 'hangcmd').status, 'failed');
  const ping = await host.invoke('okcmd', 'ping', {});
  assert.equal(ping.ok, true, JSON.stringify(ping));
  assert.equal(ping.result, 'still-ok');
});

test('concurrent commands and engine.run calls resolve without blocking each other or hanging', async (t) => {
  const root = makeRoot();
  const settings = { plugins_enabled: ['eng-life'], plugins: {} };
  const engineCalls = [];
  const host = makeHost(settings, {
    spawnEngine: (args, opts) => { const call = { args, opts }; engineCalls.push(call); return {}; },
  });
  t.after(async () => { await host.quiesce('eng-life').catch(() => {}); });
  const source = [
    'module.exports = {',
    '  activate(ctx) {',
    "    ctx.commands.register('slow', async () => { await new Promise((r) => setTimeout(r, 90)); return 'slow-done'; });",
    "    ctx.commands.register('fast', () => 'fast-done');",
    "    ctx.commands.register('engine', (p) => ctx.engine.run((p && p.args) || ['x'], { script: 'x.py', timeoutMs: 4321 }));",
    '  },',
    '};',
  ].join('\n');
  createPlugin(root, 'eng-life', source, { permissions: ['commands', 'engine.run'] });
  host.setRoots([root]);
  host.loadAll();
  await host.waitUntilReady('eng-life');
  // 并发命令：慢命令等待期间，快命令先返回。
  let slowDone = false;
  const slowP = host.invoke('eng-life', 'slow', {}).then((r) => { slowDone = true; return r; });
  const fast = await host.invoke('eng-life', 'fast', {});
  assert.equal(fast.ok, true, JSON.stringify(fast));
  assert.equal(fast.result, 'fast-done');
  assert.equal(slowDone, false, '快命令不应等待慢命令');
  const slow = await slowP;
  assert.equal(slow.ok, true, JSON.stringify(slow));
  assert.equal(slow.result, 'slow-done');
  // engine.run 进行中：快命令仍可运行；同 worker 第二次 engine.run 返回明确错误而不是挂死。
  const engP = host.invoke('eng-life', 'engine', { args: ['one'] });
  const deadline = Date.now() + 2000;
  while (!engineCalls.length && Date.now() < deadline) await delay(10);
  assert.equal(engineCalls.length, 1, 'engine.run 应调用 spawnEngine');
  assert.deepEqual(engineCalls[0].args, ['one']);
  assert.equal(engineCalls[0].opts.script, 'x.py');
  assert.equal(engineCalls[0].opts.timeoutMs, 4321);
  const fastDuring = await host.invoke('eng-life', 'fast', {});
  assert.equal(fastDuring.result, 'fast-done');
  const second = await host.invoke('eng-life', 'engine', { args: ['two'] });
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(second.result.code, -1);
  assert.match(second.result.err, /engine\.run 正在运行/);
  assert.equal(engineCalls.length, 1, '并发 engine.run 不应排入第二个引擎进程');
  engineCalls[0].opts.onDone(0, { result: { ok: 1 }, out: 'engine-out', err: '' });
  const first = await engP;
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.deepEqual(first.result, { code: 0, result: { ok: 1 }, out: 'engine-out', err: '' });
  // 引擎完成后可再次运行。
  const eng2P = host.invoke('eng-life', 'engine', { args: ['three'] });
  const d2 = Date.now() + 2000;
  while (engineCalls.length < 2 && Date.now() < d2) await delay(10);
  assert.equal(engineCalls.length, 2);
  engineCalls[1].opts.onDone(0, { result: { ok: 2 }, out: '', err: '' });
  const eng2 = await eng2P;
  assert.deepEqual(eng2.result, { code: 0, result: { ok: 2 }, out: '', err: '' });
});

test('pending worker command settles when the plugin is disabled instead of hanging until the 5 minute timeout', async (t) => {
  const root = makeRoot();
  const settings = { plugins_enabled: ['pending-stop'], plugins: {} };
  const host = makeHost(settings);
  t.after(async () => { await host.quiesce('pending-stop').catch(() => {}); });
  createPlugin(root, 'pending-stop', "module.exports = ctx => { ctx.commands.register('forever', () => new Promise(() => {})); };");
  host.setRoots([root]);
  host.loadAll();
  await host.waitUntilReady('pending-stop');
  const pending = host.invoke('pending-stop', 'forever', {});
  await delay(60);
  const disabling = host.setEnabled('pending-stop', false);
  const outcome = await Promise.race([pending, delay(2500).then(() => ({ timedOut: true }))]);
  await disabling;
  assert.equal(outcome.timedOut, undefined, '已停用插件的挂起命令必须及时结束，不能等 5 分钟超时');
  assert.equal(outcome.ok, false);
  assert.match(outcome.error, /停用|停止/);
  assert.equal(settings.plugins_enabled.includes('pending-stop'), false);
  const listed = host.list().find((p) => p.id === 'pending-stop');
  assert.equal(listed.status, 'disabled');
  assert.equal(listed.enabled, false);
});

test('worker crash rejects in-flight commands promptly and sibling stays callable', async (t) => {
  const root = makeRoot();
  const settings = { plugins_enabled: ['crashcmd', 'okcrash'], plugins: {} };
  const host = makeHost(settings);
  t.after(async () => {
    for (const id of ['crashcmd', 'okcrash']) {
      const p = host.list().find((x) => x.id === id);
      if (p && p.status !== 'failed') await host.quiesce(id).catch(() => {});
    }
  });
  createPlugin(root, 'crashcmd', "module.exports = ctx => { ctx.commands.register('crash', () => { setTimeout(() => { throw new Error('boom-worker'); }, 30); return new Promise(() => {}); }); };");
  createPlugin(root, 'okcrash', "module.exports = ctx => { ctx.commands.register('ping', () => 'still-ok'); };");
  host.setRoots([root]);
  host.loadAll();
  await host.waitUntilReady('crashcmd');
  await host.waitUntilReady('okcrash');
  const started = Date.now();
  const pending = host.invoke('crashcmd', 'crash', {});
  const outcome = await Promise.race([pending, delay(2500).then(() => ({ timedOut: true }))]);
  assert.equal(outcome.timedOut, undefined, 'Worker 异常退出后挂起命令必须结束，不能等 5 分钟超时');
  assert.equal(outcome.ok, false);
  assert.ok(Date.now() - started < 2500);
  assert.equal(host.list().find((p) => p.id === 'crashcmd').status, 'failed');
  const ping = await host.invoke('okcrash', 'ping', {});
  assert.equal(ping.ok, true, JSON.stringify(ping));
  assert.equal(ping.result, 'still-ok');
});
