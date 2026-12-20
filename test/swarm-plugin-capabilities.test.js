'use strict';
// L39: API v1 按声明裁剪 settings/engine/events/ui/app；旧版无 apiVersion 兼容并保留旧能力规则。
const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const PluginHost = require('../plugin-host');
const C = require('../plugin-contract');
const roots = [];
after(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }); });
function makeRoot() { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-swarm-plugin-cap-')); roots.push(root); return root; }
function createPlugin(root, id, manifestExtra, source) {
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true });
  const manifest = { id, name: id, version: '1.0.0', entry: 'index.js', ...manifestExtra };
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(manifest));
  fs.writeFileSync(path.join(dir, 'index.js'), source);
  return dir;
}
function makeHost(settings, extra = {}) {
  const broadcasts = [];
  const host = new PluginHost({
    getSettings: () => settings,
    saveSettings: (s) => Object.assign(settings, s),
    spawnEngine: extra.spawnEngine || (() => null),
    broadcast: (channel, payload) => broadcasts.push({ channel, payload }),
    getSongMeta: extra.getSongMeta || (() => null),
  });
  return { host, broadcasts };
}
async function waitTick(ms = 80) { await new Promise((r) => setTimeout(r, ms)); }

test('API v1 worker receives only declared optional capabilities', async (t) => {
  const root = makeRoot();
  const settings = { plugins_enabled: ['strict'], plugins: {} };
  const { host, broadcasts } = makeHost(settings, { getSongMeta: () => ({ title: 'Mine' }) });
  t.after(async () => { await host.quiesce('strict').catch(() => {}); });
  const source = [
    'let heard = null;',
    'module.exports = {',
    '  activate(ctx) {',
    "    ctx.events.on('ping', (p) => { heard = p; ctx.settings.set('heard', p); });",
    "    ctx.commands.register('caps', () => ({",
    "      settings: !!ctx.settings, engine: !!ctx.engine, events: !!ctx.events, ui: !!ctx.ui, app: !!ctx.app,",
    "      engineNull: ctx.engine === null, uiNull: ctx.ui === null, appNull: ctx.app === null,",
    '    }));',
    "    ctx.commands.register('set', (p) => { ctx.settings.set('x', p); return ctx.settings.get('x'); });",
    "    ctx.commands.register('heard', () => heard);",
    '  },',
    '};',
  ].join('\n');
  createPlugin(root, 'strict', { apiVersion: 1, permissions: ['commands', 'settings', 'events'] }, source);
  host.setRoots([root]);
  host.loadAll();
  await host.waitUntilReady('strict');
  const caps = await host.invoke('strict', 'caps', {});
  assert.equal(caps.ok, true, JSON.stringify(caps));
  assert.equal(caps.result.settings, true);
  assert.equal(caps.result.events, true);
  assert.equal(caps.result.engine, false);
  assert.equal(caps.result.ui, false);
  assert.equal(caps.result.app, false);
  assert.equal(caps.result.engineNull, true);
  assert.equal(caps.result.uiNull, true);
  assert.equal(caps.result.appNull, true);
  const set = await host.invoke('strict', 'set', 'value-1');
  assert.equal(set.ok, true, JSON.stringify(set));
  assert.equal(set.result, 'value-1');
  assert.equal(settings.plugins.strict.x, 'value-1');
  host.emit('ping', { n: 9 });
  await waitTick(100);
  const heard = await host.invoke('strict', 'heard', {});
  assert.equal(heard.ok, true, JSON.stringify(heard));
  assert.deepEqual(heard.result, { n: 9 });
  assert.deepEqual(settings.plugins.strict.heard, { n: 9 });
  assert.equal(broadcasts.some((b) => b.channel === 'plugins:ui'), false, '未声明 ui 不应广播 UI 消息');
});

test('API v1 full capability plugin can actually call settings/engine/events/ui/app', async (t) => {
  const root = makeRoot();
  const settings = { plugins_enabled: ['full'], plugins: {} };
  const engineCalls = [];
  const { host, broadcasts } = makeHost(settings, {
    getSongMeta: () => ({ title: 'Song 42', key: 'C' }),
    spawnEngine: (args, opts) => {
      engineCalls.push({ args, opts });
      setImmediate(() => opts.onDone(0, { result: { echo: args }, out: 'ok-out', err: '' }));
      return {};
    },
  });
  t.after(async () => { await host.quiesce('full').catch(() => {}); });
  const source = [
    'module.exports = {',
    '  activate(ctx) {',
    "    ctx.events.on('evt', (p) => ctx.settings.set('evt', p));",
    "    ctx.commands.register('caps', () => ({",
    '      settings: !!ctx.settings, engine: !!ctx.engine, events: !!ctx.events, ui: !!ctx.ui, app: !!ctx.app,',
    '    }));',
    "    ctx.commands.register('setget', (p) => { ctx.settings.set('foo', p); return ctx.settings.get('foo'); });",
    "    ctx.commands.register('eng', (p) => ctx.engine.run(p, { script: 'custom.py', timeoutMs: 1234 }));",
    "    ctx.commands.register('ui', () => { ctx.ui.broadcast('hello-ui', { a: 1 }); ctx.ui.notify('note', 'ok'); return true; });",
    "    ctx.commands.register('app', () => ctx.app.getSongMeta());",
    '  },',
    '};',
  ].join('\n');
  createPlugin(root, 'full', { apiVersion: 1, permissions: ['commands', 'settings', 'engine.run', 'events', 'ui', 'app'] }, source);
  host.setRoots([root]);
  host.loadAll();
  await host.waitUntilReady('full');
  const caps = await host.invoke('full', 'caps', {});
  assert.deepEqual(caps.result, { settings: true, engine: true, events: true, ui: true, app: true });
  const sg = await host.invoke('full', 'setget', 'bar');
  assert.equal(sg.result, 'bar');
  assert.equal(settings.plugins.full.foo, 'bar');
  const eng = await host.invoke('full', 'eng', ['--flag']);
  assert.equal(eng.ok, true, JSON.stringify(eng));
  assert.deepEqual(eng.result, { code: 0, result: { echo: ['--flag'] }, out: 'ok-out', err: '' });
  assert.equal(engineCalls.length, 1);
  assert.deepEqual(engineCalls[0].args, ['--flag']);
  assert.equal(engineCalls[0].opts.script, 'custom.py');
  assert.equal(engineCalls[0].opts.timeoutMs, 1234);
  const ui = await host.invoke('full', 'ui', {});
  assert.equal(ui.result, true);
  assert.ok(broadcasts.some((b) => b.channel === 'plugins:ui' && b.payload.id === 'full' && b.payload.name === 'broadcast' && b.payload.eventName === 'hello-ui' && b.payload.payload && b.payload.payload.a === 1));
  assert.ok(broadcasts.some((b) => b.channel === 'plugins:ui' && b.payload.id === 'full' && b.payload.name === '__toast'));
  const appInfo = await host.invoke('full', 'app', {});
  assert.deepEqual(appInfo.result, { title: 'Song 42', key: 'C' });
  host.emit('evt', 42);
  await waitTick(100);
  assert.equal(settings.plugins.full.evt, 42);
});

test('legacy manifest without apiVersion keeps legacy optional capabilities and explicit engine refusal', async (t) => {
  const root = makeRoot();
  const settings = { plugins_enabled: ['legacy'], plugins: {} };
  const { host } = makeHost(settings, { getSongMeta: () => ({ id: 'legacy-song' }) });
  t.after(async () => { await host.quiesce('legacy').catch(() => {}); });
  const source = [
    'module.exports = {',
    '  activate(ctx) {',
    "    ctx.commands.register('caps', () => ({",
    '      settings: !!ctx.settings, engine: !!ctx.engine, events: !!ctx.events, ui: !!ctx.ui, app: !!ctx.app,',
    "      settingsGet: typeof ctx.settings?.get, eventsOn: typeof ctx.events?.on, uiNotify: typeof ctx.ui?.notify, appGet: typeof ctx.app?.getSongMeta,",
    '    }));',
    "    ctx.commands.register('engine', () => ctx.engine.run(['x']));",
    "    ctx.commands.register('meta', () => ctx.app.getSongMeta());",
    '  },',
    '};',
  ].join('\n');
  createPlugin(root, 'legacy', { permissions: ['commands'] }, source);
  host.setRoots([root]);
  host.loadAll();
  await host.waitUntilReady('legacy');
  const caps = await host.invoke('legacy', 'caps', {});
  assert.equal(caps.ok, true, JSON.stringify(caps));
  assert.equal(caps.result.settings, true);
  assert.equal(caps.result.engine, true, '旧清单有拒绝桩，调用会返回权限错误而不是 TypeError');
  assert.equal(caps.result.events, true);
  assert.equal(caps.result.ui, true);
  assert.equal(caps.result.app, true);
  assert.equal(caps.result.settingsGet, 'function');
  assert.equal(caps.result.eventsOn, 'function');
  assert.equal(caps.result.uiNotify, 'function');
  assert.equal(caps.result.appGet, 'function');
  const eng = await host.invoke('legacy', 'engine', {});
  assert.equal(eng.result.code, -1);
  assert.match(eng.result.err, /没有 engine\.run 权限/);
  const meta = await host.invoke('legacy', 'meta', {});
  assert.deepEqual(meta.result, { id: 'legacy-song' });
  const listed = host.list().find((p) => p.id === 'legacy');
  assert.equal(listed.legacyApi, true);
  assert.equal(listed.apiVersion, null);
  assert.equal(listed.apiCompatible, true);
  assert.equal(C.hasCapability({ permissions: ['commands'] }, 'settings'), true);
  assert.equal(C.hasCapability({ permissions: ['commands'] }, 'engine'), false);
  assert.equal(C.hasCapability({}, 'engine'), true);
  assert.equal(C.apiCompatible({ apiVersion: 2 }), false);
  assert.deepEqual(C.capabilitiesFor({ apiVersion: 1, permissions: ['settings'] }), new Set(['commands', 'log', 'settings']));
  for (const [perm, cap] of [['engine', 'engine'], ['engine.run', 'engine'], ['events', 'events'], ['ui', 'ui'], ['app', 'app'], ['settings', 'settings']]) {
    assert.equal(C.hasCapability({ apiVersion: 1, permissions: [perm] }, cap), true, perm + ' grants ' + cap);
    for (const other of ['engine', 'events', 'ui', 'app', 'settings'].filter((x) => x !== cap)) {
      assert.equal(C.hasCapability({ apiVersion: 1, permissions: [perm] }, other), false, perm + ' must not grant ' + other);
    }
  }
});
