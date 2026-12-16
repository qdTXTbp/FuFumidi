'use strict';
// L41: 升级激活失败回退到上一个可用版本并恢复设置；手动回滚同样恢复旧版本设置。
const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const AdmZip = require('adm-zip');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-swarm-plugin-upgrade-'));
const userPluginsDir = path.join(root, 'user-plugins');
fs.mkdirSync(userPluginsDir, { recursive: true });
process.env.FUFUMIDI_E2E_DATA_ROOT = root;
const fakeElectron = { app: { getPath: () => root, getVersion: () => '7.0.0', isPackaged: false } };
const originalLoad = Module._load;
Module._load = function (id, ...args) { if (id === 'electron') return fakeElectron; return originalLoad.call(this, id, ...args); };
const PluginHost = require('../plugin-host');
const Installer = require('../main/plugin-install');
const Registry = require('../main/plugin-registry');
const settings = { plugins_enabled: [], plugins: {} };
const host = new PluginHost({
  getSettings: () => settings,
  saveSettings: (s) => Object.assign(settings, s),
  spawnEngine: () => null,
  broadcast: () => {},
  getSongMeta: () => null,
});
host.setRoots([userPluginsDir]);
const hooks = {
  userPluginsDir, appVersion: '7.0.0',
  snapshotSettings: (id) => structuredClone(settings.plugins?.[id] ?? null),
  restoreSettings: (id, snapshot) => {
    const plugins = { ...(settings.plugins || {}) };
    if (snapshot === null) delete plugins[id]; else plugins[id] = snapshot;
    settings.plugins = plugins;
  },
  beforeReplace: (id) => host.quiesce(id),
  reload: async () => { host.loadAll(); },
  verifyInstalled: async (id, dir) => { host.loadAll(); await host.waitUntilReady(id, dir); },
};
after(async () => {
  try { await host.quiesce('upg'); } catch (_) {}
  Module._load = originalLoad;
  fs.rmSync(root, { recursive: true, force: true });
});
function stage(id, version, source) {
  const zip = new AdmZip();
  zip.addFile('plugin.json', Buffer.from(JSON.stringify({ id, name: 'Upgrade Fixture', version, entry: 'index.js', apiVersion: 1, permissions: ['commands', 'settings'] })));
  zip.addFile('index.js', Buffer.from(source));
  const file = path.join(root, id + '-' + version + '-' + Math.random().toString(16).slice(2) + '.zip');
  fs.writeFileSync(file, zip.toBuffer());
  const preview = Installer.importLocal({ filePath: file, userPluginsDir });
  assert.equal(preview.ok, true, preview.error);
  return preview.token;
}
test('failed upgrade activation restores previous version/settings; manual rollback restores old settings', async () => {
  const v1Source = [
    'module.exports = ctx => {',
    '  ctx.commands.register("version", () => "v1");',
    '  ctx.commands.register("set", (p) => { ctx.settings.set("preset", p); return ctx.settings.get("preset"); });',
    '  ctx.commands.register("get", () => ctx.settings.get("preset"));',
    '};',
  ].join('\n');
  const v2BadSource = "module.exports = ctx => { ctx.settings.set('poison', true); throw new Error('v2 activation failed'); };";
  const v2GoodSource = [
    'module.exports = ctx => {',
    '  ctx.commands.register("version", () => "v2");',
    '  ctx.commands.register("set", (p) => { ctx.settings.set("preset", p); return ctx.settings.get("preset"); });',
    '  ctx.commands.register("get", () => ctx.settings.get("preset"));',
    '};',
  ].join('\n');
  const first = await Installer.install({ ...hooks, token: stage('upg', '1.0.0', v1Source), overwrite: true });
  assert.equal(first.ok, true, first.error);
  await host.setEnabled('upg', true);
  assert.deepEqual(settings.plugins_enabled, ['upg']);
  assert.equal((await host.invoke('upg', 'version', {})).result, 'v1');
  assert.equal((await host.invoke('upg', 'set', 'v1-value')).result, 'v1-value');
  assert.deepEqual(settings.plugins.upg, { preset: 'v1-value' });
  // 升级到会激活失败的 2.0.0：回滚版本、设置与目录，旧版恢复可用。
  const failed = await Installer.install({ ...hooks, token: stage('upg', '2.0.0', v2BadSource), overwrite: true });
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 'INSTALL_FAILED');
  assert.match(failed.error, /v2 activation failed/);
  assert.equal(Registry.get(userPluginsDir, 'upg').version, '1.0.0');
  assert.equal(Registry.get(userPluginsDir, 'upg').pendingActivation, null);
  assert.deepEqual(settings.plugins.upg, { preset: 'v1-value' }, '失败升级中的临时设置必须回滚');
  assert.deepEqual(settings.plugins_enabled, ['upg']);
  await host.waitUntilReady('upg');
  assert.equal((await host.invoke('upg', 'version', {})).result, 'v1');
  assert.equal((await host.invoke('upg', 'get', {})).result, 'v1-value');
  assert.equal(fs.existsSync(path.join(userPluginsDir, '.store', 'upg')).toString(), 'true');
  // 升级到正常的 2.0.0，然后修改设置并手动回滚到 1.0.0。
  const good = await Installer.install({ ...hooks, token: stage('upg', '2.0.0', v2GoodSource), overwrite: true });
  assert.equal(good.ok, true, good.error);
  assert.equal(good.isUpgrade, true);
  await host.waitUntilReady('upg');
  assert.equal((await host.invoke('upg', 'version', {})).result, 'v2');
  assert.equal((await host.invoke('upg', 'get', {})).result, 'v1-value');
  assert.equal((await host.invoke('upg', 'set', 'v2-value')).result, 'v2-value');
  const rolled = await Installer.rollback({ ...hooks, id: 'upg', expectedVersion: '1.0.0' });
  assert.equal(rolled.ok, true, JSON.stringify(rolled));
  assert.equal(Registry.get(userPluginsDir, 'upg').version, '1.0.0');
  assert.equal(Registry.get(userPluginsDir, 'upg').rollback.version, '2.0.0');
  assert.equal(Registry.get(userPluginsDir, 'upg').pendingActivation, null);
  assert.deepEqual(settings.plugins.upg, { preset: 'v1-value' }, '回滚应恢复升级前保存的设置');
  await host.waitUntilReady('upg');
  assert.equal((await host.invoke('upg', 'version', {})).result, 'v1');
  assert.equal(settings.plugins_enabled.includes('upg'), true);
});
