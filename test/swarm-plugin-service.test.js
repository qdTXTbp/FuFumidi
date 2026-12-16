'use strict';
// L41/L43 service-level: 插件中心 IPC 的启用失败回滚、卸载保留设置、重装后恢复配置。
const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const AdmZip = require('adm-zip');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-swarm-plugin-service-'));
process.env.FUFUMIDI_E2E_DATA_ROOT = root;
const fakeElectron = {
  app: { getVersion: () => '7.0.0', getPath: () => root, isPackaged: false },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
};
const originalLoad = Module._load;
Module._load = function (id, ...args) {
  if (id === 'electron') return fakeElectron;
  return originalLoad.call(this, id, ...args);
};
const { createPluginService } = require('../main/plugins');
const harnesses = [];
after(async () => {
  for (const h of harnesses) {
    for (const p of h.service.pluginHost.list()) { try { await h.service.pluginHost.quiesce(p.id); } catch (_) {} }
  }
  Module._load = originalLoad;
  fs.rmSync(root, { recursive: true, force: true });
});

function zipFor(manifest, source) {
  const zip = new AdmZip();
  zip.addFile('plugin.json', Buffer.from(JSON.stringify(manifest)));
  zip.addFile(manifest.entry || 'index.js', Buffer.from(source || "module.exports = ctx => { ctx.commands.register('hello', () => 'hi'); };"));
  return zip.toBuffer();
}

function makeHarness() {
  const userData = fs.mkdtempSync(path.join(root, 'ud-'));
  const settingsFile = path.join(userData, 'fufumidi', 'settings.json');
  let current = { plugins_enabled: [], plugins: {} };
  const readSettings = () => {
    try { return { ...current, ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')) }; }
    catch { return { ...current }; }
  };
  const writeSettings = (s) => {
    current = s;
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    fs.writeFileSync(settingsFile, JSON.stringify(s, null, 2));
  };
  const app = { getVersion: () => '7.0.0', getPath: (n) => n === 'userData' ? userData : path.join(userData, n), isPackaged: false };
  fakeElectron.app = app;
  const handlers = new Map();
  const ipcMain = { handle: (name, fn) => handlers.set(name, fn), on: () => {}, removeHandler: (name) => handlers.delete(name) };
  const opened = [];
  const shell = { openPath: (p) => { opened.push(p); return ''; }, openExternal: (u) => { opened.push(u); return ''; } };
  const BrowserWindow = { getAllWindows: () => [] };
  const spawnEngine = (args, opts) => { setImmediate(() => opts.onDone(0, { result: {}, out: '', err: '' })); return {}; };
  const service = createPluginService({ app, path, fs, shell, ipcMain, BrowserWindow, readSettings, writeSettings, spawnEngine });
  service.registerPluginsIpc();
  const call = (name, ...args) => {
    const fn = handlers.get(name);
    if (!fn) throw new Error('缺少 IPC handler: ' + name);
    return fn(...args);
  };
  const sender = { once() {}, removeListener() {} };
  const event = { sender };
  const harness = { service, call, event, userData, opened, readSettings, writeSettings, settingsFile, pluginsDir: path.join(userData, 'fufumidi', 'plugins') };
  harnesses.push(harness);
  return harness;
}

async function installLocalZip(h, manifest, source) {
  const zipPath = path.join(h.userData, 'pkg-' + manifest.id + '-' + manifest.version + '-' + Math.random().toString(16).slice(2) + '.zip');
  fs.writeFileSync(zipPath, zipFor(manifest, source));
  fakeElectron.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [zipPath] });
  const preview = await h.call('plugins:importZip', h.event);
  if (!preview.ok) return preview;
  return h.call('plugins:confirmInstall', h.event, preview.token, !!preview.existing, false);
}

test('uninstall with keepSettings preserves plugin settings and reinstall can read them back', async () => {
  const h = makeHarness();
  const manifest = { id: 'keeper', name: 'Keeper', version: '1.0.0', entry: 'index.js', apiVersion: 1, permissions: ['commands', 'settings'] };
  const source = `module.exports = ctx => {
    ctx.commands.register('set', (p) => { ctx.settings.set('preset', p); return ctx.settings.get(); });
    ctx.commands.register('get', () => ctx.settings.get());
  };`;
  const installed = await installLocalZip(h, manifest, source);
  assert.equal(installed.ok, true, installed.error);
  const enabled = await h.call('plugins:setEnabled', h.event, 'keeper', true);
  assert.equal(enabled.ok, true, JSON.stringify(enabled));
  const setRes = await h.call('plugins:invoke', null, 'keeper', 'set', 'keep-me');
  assert.equal(setRes.ok, true, JSON.stringify(setRes));
  assert.equal(h.readSettings().plugins.keeper.preset, 'keep-me');
  const removed = await h.call('plugins:uninstall', null, 'keeper', { keepSettings: true });
  assert.equal(removed.ok, true, JSON.stringify(removed));
  const settingsAfter = h.readSettings();
  assert.equal(settingsAfter.plugins_enabled.includes('keeper'), false);
  assert.deepEqual(settingsAfter.plugins.keeper, { preset: 'keep-me' }, '卸载保留设置');
  assert.equal(h.service.pluginHost.list().some((p) => p.id === 'keeper'), false);
  const listAfter = await h.call('plugins:installedList');
  assert.equal(listAfter.plugins.some((p) => p.id === 'keeper'), false);
  // 重新安装并启用，原设置仍在。
  const reinstalled = await installLocalZip(h, manifest, source);
  assert.equal(reinstalled.ok, true, reinstalled.error);
  assert.equal((await h.call('plugins:setEnabled', h.event, 'keeper', true)).ok, true);
  const got = await h.call('plugins:invoke', null, 'keeper', 'get', {});
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual(got.result, { preset: 'keep-me' });
  // 卸载不保留设置时清除配置。
  const removed2 = await h.call('plugins:uninstall', null, 'keeper', { keepSettings: false });
  assert.equal(removed2.ok, true, JSON.stringify(removed2));
  const final = h.readSettings();
  assert.equal(final.plugins?.keeper, undefined);
  assert.equal(final.plugins_enabled.includes('keeper'), false);
});

test('failed enable through service rolls back only that plugin and keeps sibling plugin usable', async () => {
  const h = makeHarness();
  const goodManifest = { id: 'sibling-good', name: 'Good', version: '1.0.0', entry: 'index.js', apiVersion: 1, permissions: ['commands'] };
  const badManifest = { id: 'sibling-bad', name: 'Bad', version: '1.0.0', entry: 'index.js', apiVersion: 1, permissions: ['commands'] };
  assert.equal((await installLocalZip(h, goodManifest, "module.exports = ctx => { ctx.commands.register('ping', () => 'pong'); };")).ok, true);
  assert.equal((await installLocalZip(h, badManifest, "module.exports = ctx => { throw new Error('activation failed'); };")).ok, true);
  const goodEnabled = await h.call('plugins:setEnabled', h.event, 'sibling-good', true);
  assert.equal(goodEnabled.ok, true, JSON.stringify(goodEnabled));
  const badEnabled = await h.call('plugins:setEnabled', h.event, 'sibling-bad', true);
  assert.equal(badEnabled.ok, false);
  assert.equal(badEnabled.code, 'ACTIVATION_FAILED');
  assert.match(badEnabled.error, /activation failed/);
  const s = h.readSettings();
  assert.equal(s.plugins_enabled.includes('sibling-bad'), false);
  assert.equal(s.plugins_enabled.includes('sibling-good'), true);
  const ping = await h.call('plugins:invoke', null, 'sibling-good', 'ping', {});
  assert.equal(ping.ok, true, JSON.stringify(ping));
  assert.equal(ping.result, 'pong');
  const bad = await h.call('plugins:invoke', null, 'sibling-bad', 'ping', {});
  assert.equal(bad.ok, false);
});

test('service-level upgrade/rollback wiring restores previous version and settings; openDir opens user plugins directory', async () => {
  const h = makeHarness();
  const id = 'svc-upg';
  const v1 = { id, name: 'Service Upgrade', version: '1.0.0', entry: 'index.js', apiVersion: 1, permissions: ['commands', 'settings'] };
  const v2 = { ...v1, version: '2.0.0' };
  const v1Source = `module.exports = ctx => {
    ctx.commands.register('version', () => 'v1');
    ctx.commands.register('set', (p) => { ctx.settings.set('preset', p); return ctx.settings.get('preset'); });
    ctx.commands.register('get', () => ctx.settings.get('preset'));
  };`;
  const v2BadSource = "module.exports = ctx => { ctx.settings.set('poison', true); throw new Error('v2 activation failed'); };";
  const v2GoodSource = v1Source.replace("'v1'", "'v2'");
  const installed = await installLocalZip(h, v1, v1Source);
  assert.equal(installed.ok, true, installed.error);
  assert.equal((await h.call('plugins:setEnabled', h.event, id, true)).ok, true);
  await h.service.pluginHost.waitUntilReady(id);
  assert.equal((await h.call('plugins:invoke', null, id, 'set', 'v1-value')).result, 'v1-value');
  // 升级激活失败：服务实际传入的 hooks 必须恢复旧版本目录/版本与设置，旧版继续可用。
  const failed = await installLocalZip(h, v2, v2BadSource);
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 'INSTALL_FAILED');
  assert.match(failed.error, /v2 activation failed/);
  assert.deepEqual(h.readSettings().plugins[id], { preset: 'v1-value' });
  assert.equal(h.readSettings().plugins_enabled.includes(id), true, '升级失败后启用状态保持');
  await h.service.pluginHost.waitUntilReady(id);
  assert.equal((await h.call('plugins:invoke', null, id, 'version', {})).result, 'v1');
  assert.equal((await h.call('plugins:invoke', null, id, 'get', {})).result, 'v1-value');
  // 正常升级保留原设置；再通过服务 rollback 回到 1.0.0 并恢复升级前设置。
  const upgraded = await installLocalZip(h, v2, v2GoodSource);
  assert.equal(upgraded.ok, true, upgraded.error);
  await h.service.pluginHost.waitUntilReady(id);
  assert.equal((await h.call('plugins:invoke', null, id, 'version', {})).result, 'v2');
  assert.equal((await h.call('plugins:invoke', null, id, 'get', {})).result, 'v1-value');
  assert.equal((await h.call('plugins:invoke', null, id, 'set', 'v2-value')).result, 'v2-value');
  const listBefore = await h.call('plugins:list');
  assert.equal(listBefore.find((p) => p.id === id).previousVersion, '1.0.0');
  const rolled = await h.call('plugins:rollback', h.event, id, '1.0.0');
  assert.equal(rolled.ok, true, JSON.stringify(rolled));
  await h.service.pluginHost.waitUntilReady(id);
  assert.equal((await h.call('plugins:invoke', null, id, 'version', {})).result, 'v1');
  assert.deepEqual(h.readSettings().plugins[id], { preset: 'v1-value' });
  assert.equal(h.readSettings().plugins_enabled.includes(id), true);
  // 目录详情“打开插件目录”的 IPC：shell.openPath 收到用户插件根目录。
  const opened = await h.call('plugins:openDir');
  assert.equal(opened.ok, true, JSON.stringify(opened));
  assert.ok(h.opened.some((p) => path.resolve(p) === path.resolve(h.pluginsDir)), '应打开用户插件目录：' + JSON.stringify(h.opened));
});
