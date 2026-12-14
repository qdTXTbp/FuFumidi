'use strict';

const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const http = require('node:http');
const AdmZip = require('adm-zip');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-plugin-test-'));
const originalLoad = Module._load;
Module._load = function (id, ...args) {
  if (id === 'electron') return { app: { getPath: () => root, isPackaged: false } };
  return originalLoad.call(this, id, ...args);
};
const Installer = require('../main/plugin-install');
const Registry = require('../main/plugin-registry');
Module._load = originalLoad;
after(() => fs.rmSync(root, { recursive: true, force: true }));

function createPackage(version, opts = {}) {
  const zip = new AdmZip();
  const manifest = { id: 'test-plugin', version, entry: 'index.js', ...opts.manifest };
  zip.addFile('plugin.json', Buffer.from(JSON.stringify(manifest)));
  if (!opts.noEntry) zip.addFile('index.js', Buffer.from('module.exports = () => {}'));
  return zip.toBuffer();
}

function local(version, userPluginsDir, opts) {
  const filePath = path.join(root, 'plugin-' + version + '.zip');
  fs.writeFileSync(filePath, createPackage(version, opts));
  return Installer.importLocal({ filePath, userPluginsDir });
}

test('download, local ZIP, compatibility, confirmation and failed activation rollback', async (t) => {
  const current = path.join(root, 'plugins');
  const server = http.createServer((req, res) => {
    if (!req.url.startsWith('/api/store/plugins/test-plugin/download')) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
      return;
    }
    const buf = createPackage('1.0.0');
    res.writeHead(200, { 'Content-Type': 'application/zip', 'X-Plugin-Version': '1.0.0', 'Content-Length': buf.length });
    res.end(buf);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  const download = await Installer.download({ baseUrl, slug: 'test-plugin', userPluginsDir: current });
  assert.equal(download.ok, true, download.error);
  const installed = await Installer.install({ token: download.token, userPluginsDir: current });
  assert.equal(installed.ok, true, installed.error);
  assert.ok(fs.existsSync(path.join(installed.dir, 'index.js')));
  assert.equal((await Installer.install({ token: download.token, userPluginsDir: current })).ok, false);
  const nonexistent = await Installer.download({ baseUrl, slug: 'missing', userPluginsDir: current });
  assert.equal(nonexistent.ok, false);
  assert.match(nonexistent.error, /not found/);

  const beta = local('2.0.0-beta.1', current, { manifest: { appVersionRange: '>=6.8.0' } });
  assert.equal(beta.ok, true, beta.error);
  const opts = { token: beta.token, userPluginsDir: current };
  assert.equal((await Installer.install({ ...opts, overwrite: true, appVersion: '6.7.16' })).code, 'INCOMPATIBLE');
  assert.equal((await Installer.install({ ...opts, appVersion: '6.8.0' })).needsConfirm, true);
  const failed = await Installer.install({
    ...opts, overwrite: true, appVersion: '6.8.0',
    verifyInstalled: () => { throw new Error('startup failed'); },
  });
  assert.equal(failed.code, 'INSTALL_FAILED');
  assert.equal(Installer.listInstalled(current)[0].dir, installed.dir);

  const downgrade = local('0.9.0', current);
  const down = { token: downgrade.token, userPluginsDir: current, overwrite: true };
  assert.equal((await Installer.install(down)).code, 'DOWNGRADE');
  assert.equal((await Installer.install({ ...down, allowDowngrade: true })).ok, true);
  const missingEntry = local('1.1.0', current, { noEntry: true });
  assert.equal((await Installer.install({ token: missingEntry.token, userPluginsDir: current, overwrite: true })).ok, false);
  assert.equal(Installer.listInstalled(current)[0].version, '0.9.0');

  const old = Registry.get(current, 'test-plugin');
  Registry.markInstalled(current, { id: old.id, dir: installed.dir, version: '1.0.0', pendingActivation: { previous: old } });
  Registry.recover(current);
  assert.equal(Registry.get(current, old.id).version, '0.9.0');
});

test('manual rollback and interrupted installation restore matching plugin settings', async () => {
  const userPluginsDir = path.join(root, 'versions');
  const id = 'test-plugin';
  let settings = { gain: 1 };
  const hooks = {
    userPluginsDir, id, appVersion: '6.8.0', overwrite: true,
    snapshotSettings: () => structuredClone(settings),
    restoreSettings: (_, snapshot) => { settings = snapshot; },
    beforeReplace: async () => {}, reload: async () => {},
    verifyInstalled: async () => {},
  };
  const install = version => Installer.install({ ...hooks, token: local(version, userPluginsDir).token });
  assert.equal((await install('1.0.0')).ok, true);
  assert.equal((await install('2.0.0')).ok, true);
  settings = { gain: 2 };
  assert.equal((await Installer.rollback({ ...hooks, expectedVersion: '0.9.0' })).code, 'NO_ROLLBACK');
  const fail = await Installer.rollback({ ...hooks, expectedVersion: '1.0.0', verifyInstalled: () => { throw Error('broken'); } });
  assert.equal(fail.ok, false);
  assert.equal(Registry.get(userPluginsDir, id).version, '2.0.0');
  assert.equal(settings.gain, 2);
  assert.equal((await Installer.rollback({ ...hooks, expectedVersion: '1.0.0' })).ok, true);
  assert.equal(settings.gain, 1);
  const previous = Registry.get(userPluginsDir, id);
  assert.equal(previous.rollback.version, '2.0.0');
  Registry.markInstalled(userPluginsDir, { id, version: '3.0.0', pendingActivation: { previous, settings } });
  settings = { gain: 3 };
  Registry.recover(userPluginsDir, hooks.restoreSettings);
  assert.equal(settings.gain, 1);
  assert.equal(Registry.get(userPluginsDir, id).version, '1.0.0');
});
