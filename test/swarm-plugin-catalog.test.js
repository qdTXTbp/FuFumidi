'use strict';
// L38/L39: 插件中心目录缓存、冷启动离线回退、不兼容版本安装/更新拦截（隔离数据根，不联网）。
const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const Module = require('node:module');
const AdmZip = require('adm-zip');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-swarm-plugin-catalog-'));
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
const Paths = require('../main/paths');
const harnesses = [];
after(async () => {
  for (const h of harnesses) {
    for (const p of h.service.pluginHost.list()) { try { await h.service.pluginHost.quiesce(p.id); } catch (_) {} }
  }
  Module._load = originalLoad;
  fs.rmSync(root, { recursive: true, force: true });
});

function zipFor(manifest, files = {}) {
  const zip = new AdmZip();
  zip.addFile('plugin.json', Buffer.from(JSON.stringify(manifest)));
  const entry = manifest.entry || 'index.js';
  zip.addFile(entry, Buffer.from(files[entry] || "module.exports = ctx => { ctx.commands.register('hello', () => ctx.settings ? ctx.settings.get('preset') || 'hi' : 'hi'); };"));
  for (const [name, text] of Object.entries(files)) if (name !== entry) zip.addFile(name, Buffer.from(text));
  return zip.toBuffer();
}

function makeHarness(version = '7.0.0') {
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
  const app = { getVersion: () => version, getPath: (n) => n === 'userData' ? userData : path.join(userData, n), isPackaged: false };
  fakeElectron.app = app;
  const handlers = new Map();
  const ipcMain = { handle: (name, fn) => handlers.set(name, fn), on: () => {}, removeHandler: (name) => handlers.delete(name) };
  const opened = [];
  const shell = { openPath: (p) => { opened.push(p); return ''; }, openExternal: (u) => { opened.push(u); return ''; } };
  const BrowserWindow = { getAllWindows: () => [] };
  const spawnEngine = (args, opts) => {
    setImmediate(() => opts.onDone(0, { result: { args }, out: '', err: '' }));
    return {};
  };
  const service = createPluginService({ app, path, fs, shell, ipcMain, BrowserWindow, readSettings, writeSettings, spawnEngine });
  const center = require('../main/taskcenter').createTaskCenter();
  service.registerPluginsIpc({ center });
  const call = (name, ...args) => {
    const fn = handlers.get(name);
    if (!fn) throw new Error('缺少 IPC handler: ' + name);
    return fn(...args);
  };
  const sender = new (require('node:events').EventEmitter)();
  const event = { sender };
  const harness = { service, center, call, sender, event, userData, opened, readSettings, writeSettings, settingsFile, pluginsDir: path.join(userData, 'fufumidi', 'plugins') };
  harnesses.push(harness);
  return harness;
}

async function installLocalZip(h, manifest, files) {
  const zipPath = path.join(h.userData, 'pkg-' + manifest.id + '-' + manifest.version + '.zip');
  fs.writeFileSync(zipPath, zipFor(manifest, files));
  fakeElectron.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [zipPath] });
  const preview = await h.call('plugins:importZip', h.event);
  if (!preview.ok) return preview;
  return h.call('plugins:confirmInstall', h.event, preview.token, !!preview.existing, false);
}

function cacheFileFor(base, channel = 'stable') {
  const url = base.replace(/\/+$/, '') + '/api/store/manifest/' + channel;
  const hash = crypto.createHash('sha256').update(url).digest('hex');
  return { url, file: path.join(root, 'cache', 'plugin-catalog', hash + '.json') };
}

async function withServer(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  try { return await fn(base, server); }
  finally { await new Promise((resolve) => server.close(resolve)); }
}

test('catalog cached online; cold-start offline and old/expired cache still show last successful directory', async () => {
  fs.rmSync(path.join(root, 'cache', 'plugin-catalog'), { recursive: true, force: true });
  let offline = false;
  const plugins = [
    { slug: 'alpha', name: 'Alpha', version: '1.0.0', summary: 'A', manifest: { id: 'alpha', version: '1.0.0' } },
    { slug: 'beta', name: 'Beta', version: '2.0.0', summary: 'B', manifest: { id: 'beta', version: '2.0.0' } },
  ];
  await withServer((req, res) => {
    if (offline) { res.writeHead(503, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'offline' })); return; }
    if (req.url.includes('/api/store/manifest/')) {
      const channel = req.url.split('/').at(-1);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ channel, plugins }));
      return;
    }
    res.writeHead(404); res.end();
  }, async (base) => {
    const h1 = makeHarness();
    h1.writeSettings({ ...h1.readSettings(), plugin_platform_url: base });
    const first = await h1.call('plugins:catalog', null, 'stable');
    assert.equal(first.ok, true, first.error);
    assert.equal(first.stale, false);
    assert.deepEqual(first.plugins.map((p) => p.slug), ['alpha', 'beta']);
    const cache = cacheFileFor(base);
    assert.ok(fs.existsSync(cache.file), '成功目录应写入磁盘缓存');
    // 把缓存时间改成 30 天前，模拟过期缓存。
    const oldTs = Date.now() - 30 * 24 * 3600 * 1000;
    const stored = JSON.parse(fs.readFileSync(cache.file, 'utf8'));
    stored.fetchedAt = oldTs;
    fs.writeFileSync(cache.file, JSON.stringify(stored));
    offline = true;
    // 新的服务实例 = 冷启动；网络 503，应回退磁盘上的上次成功目录。
    const h2 = makeHarness();
    h2.writeSettings({ ...h2.readSettings(), plugin_platform_url: base });
    const cold = await h2.call('plugins:catalog', null, 'stable');
    assert.equal(cold.ok, true, cold.error);
    assert.equal(cold.stale, true);
    assert.equal(cold.fetchedAt, oldTs, '应保留上次成功刷新的时间');
    assert.deepEqual(cold.plugins.map((p) => p.slug), ['alpha', 'beta']);
    // 再次刷新失败仍保留上次成功目录。
    const refresh = await h2.call('plugins:catalog', null, 'stable');
    assert.equal(refresh.ok, true);
    assert.equal(refresh.stale, true);
    assert.deepEqual(refresh.plugins.map((p) => p.slug), ['alpha', 'beta']);
    // 无缓存且断网时如实失败，不伪造空目录。
    fs.rmSync(cache.file, { force: true });
    const h3 = makeHarness();
    h3.writeSettings({ ...h3.readSettings(), plugin_platform_url: base });
    const nocache = await h3.call('plugins:catalog', null, 'stable');
    assert.equal(nocache.ok, false);
    assert.equal(nocache.code, 'CATALOG_UNAVAILABLE');
    // 另一个通道不错误复用 stable 缓存。
    const beta = await h3.call('plugins:catalog', null, 'beta');
    assert.equal(beta.ok, false);
  });
});

test('incompatible app/API versions are marked non-installable and blocked for install and update', async () => {
  fs.rmSync(path.join(root, 'cache', 'plugin-catalog'), { recursive: true, force: true });
  const manifests = {
    appfuture: { id: 'appfuture', name: 'AppFuture', version: '1.0.0', entry: 'index.js', appVersionRange: '>=99.0.0' },
    apifuture: { id: 'apifuture', name: 'ApiFuture', version: '1.0.0', entry: 'index.js', apiVersion: 2 },
    okay: { id: 'okay', name: 'Okay', version: '1.0.0', entry: 'index.js', apiVersion: 1, permissions: ['commands'], appVersionRange: '>=6.0.0' },
    upfuture: { id: 'upfuture', name: 'UpFuture', version: '2.0.0', entry: 'index.js', appVersionRange: '>=99.0.0' },
  };
  await withServer((req, res) => {
    if (req.url.includes('/api/store/manifest/')) {
      const channel = req.url.split('/').at(-1);
      const plugins = channel !== 'stable' ? [] : Object.values(manifests).map((m) => ({
        slug: m.id, name: m.name, version: m.version, summary: m.name, manifest: m,
      }));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ channel, plugins }));
      return;
    }
    const m = /\/api\/store\/plugins\/([^/]+)\/download/.exec(req.url || '');
    if (m) {
      const id = decodeURIComponent(m[1]);
      const q = new URL(req.url, 'http://x').searchParams;
      const version = q.get('version') || manifests[id]?.version;
      const manifest = manifests[id] && { ...manifests[id], version: version || manifests[id].version };
      if (!manifest) { res.writeHead(404); res.end(); return; }
      const buf = zipFor(manifest);
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': buf.length, 'X-Plugin-Version': manifest.version });
      res.end(buf);
      return;
    }
    res.writeHead(404); res.end();
  }, async (base) => {
    const h = makeHarness();
    h.writeSettings({ ...h.readSettings(), plugin_platform_url: base });
    // 先本地安装旧版，作为「更新」候选。
    const oldManifest = { id: 'upfuture', name: 'UpFuture', version: '1.0.0', entry: 'index.js', apiVersion: 1, permissions: ['commands'] };
    const oldInstall = await installLocalZip(h, oldManifest);
    assert.equal(oldInstall.ok, true, oldInstall.error);
    const enable = await h.call('plugins:setEnabled', h.event, 'upfuture', true);
    assert.equal(enable.ok, true, JSON.stringify(enable));
    const before = await h.call('plugins:invoke', null, 'upfuture', 'hello', {});
    assert.equal(before.ok, true, JSON.stringify(before));
    const catalog = await h.call('plugins:catalog', null, 'stable');
    assert.equal(catalog.ok, true, catalog.error);
    const bySlug = new Map(catalog.plugins.map((p) => [p.slug, p]));
    assert.equal(bySlug.get('appfuture').compatible, false);
    assert.equal(bySlug.get('apifuture').compatible, false);
    assert.equal(bySlug.get('okay').compatible, true);
    const up = bySlug.get('upfuture');
    assert.equal(up.update, true);
    assert.equal(up.installedVersion, '1.0.0');
    assert.equal(up.compatible, false, '不兼容的新版本也不可更新');
    // 新版 API 插件：目录下载阶段就拒绝，不落 token。
    const apiDownload = await h.call('plugins:installFromPlatform', h.event, 'apifuture', '1.0.0', 'apifuture');
    assert.equal(apiDownload.ok, false);
    assert.equal(apiDownload.code, 'INCOMPATIBLE');
    // appVersionRange 不兼容：确认安装被 Installer 再拦截一次。
    const appDownload = await h.call('plugins:installFromPlatform', h.event, 'appfuture', '1.0.0', 'appfuture');
    assert.equal(appDownload.ok, true, appDownload.error);
    const appConfirm = await h.call('plugins:confirmInstall', h.event, appDownload.token, false, false);
    assert.equal(appConfirm.ok, false);
    assert.equal(appConfirm.code, 'INCOMPATIBLE');
    // 不兼容的更新（2.0.0）：覆盖安装被拒，旧版 1.0.0 继续可用。
    const upDownload = await h.call('plugins:installFromPlatform', h.event, 'upfuture', '2.0.0', 'upfuture');
    assert.equal(upDownload.ok, true, upDownload.error);
    const upConfirm = await h.call('plugins:confirmInstall', h.event, upDownload.token, true, false);
    assert.equal(upConfirm.ok, false);
    assert.equal(upConfirm.code, 'INCOMPATIBLE');
    const list = await h.call('plugins:installedList');
    assert.equal(list.plugins.find((p) => p.id === 'upfuture').version, '1.0.0');
    const after = await h.call('plugins:invoke', null, 'upfuture', 'hello', {});
    assert.equal(after.ok, true, JSON.stringify(after));
    // 本地 ZIP 也不允许装 API 2 或高版本范围。
    const localApi2 = await installLocalZip(h, { id: 'localapi2', name: 'LocalApi2', version: '1.0.0', entry: 'index.js', apiVersion: 2 });
    assert.equal(localApi2.ok, false);
    assert.equal(localApi2.code, 'INCOMPATIBLE');
    const localRange = await installLocalZip(h, { id: 'localrange', name: 'LocalRange', version: '1.0.0', entry: 'index.js', appVersionRange: '>=99.0.0' });
    assert.equal(localRange.ok, false);
    assert.equal(localRange.code, 'INCOMPATIBLE');
  });
});

test('plugin transfer: abort the live body, release ownership, retry, confirm separately', async () => {
  const pkg = zipFor({ id: 'sample', version: '1.0.0', name: 'Sample', entry: 'index.js', apiVersion: 1, permissions: ['commands'] });
  let attempts = 0, closed = 0;
  await withServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': pkg.length });
    if (++attempts > 2) return res.end(pkg);
    res.write(pkg.subarray(0, Math.floor(pkg.length / 2)));
    res.on('close', () => { closed++; });
    // Bound a failed assertion without allowing a hanging server in CI.
    const timeout = setTimeout(() => res.destroy(), 5000);
    res.on('close', () => clearTimeout(timeout));
  }, async base => {
    const h = makeHarness();
    h.writeSettings({ ...h.readSettings(), plugin_platform_url: base });
    const start = () => h.call('plugins:installFromPlatform', h.event, 'sample', '1.0.0', 'sample');
    const wait = async predicate => {
      for (let n = 0; n < 200; n++) {
        if (predicate()) return;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      assert.fail('missing progress or cancellation');
    };
    for (const reason of ['task', 'did-navigate']) {
      const pending = start();
      const active = () => h.center.list().find(item => item.status === 'running');
      await wait(() => active()?.progress > 0.45);
      const row = active();
      assert.equal(row.kind, 'pluginDownload');
      assert.equal(row.cancelable, true);
      assert.ok(row.progress <= 0.5);
      assert.equal((await start()).code, 'BUSY');
      if (reason === 'task') assert.equal(h.center.cancel(row.id).ok, true);
      else h.sender.emit(reason);
      assert.equal((await pending).code, 'CANCELED');
      assert.equal(h.center.get(row.id).status, 'canceled');
      assert.equal(h.sender.listenerCount('did-navigate'), 0);
      await wait(() => closed === (reason === 'task' ? 1 : 2));
    }
    const preview = await start();
    assert.equal(preview.ok, true, preview.error);
    assert.equal(preview.sourceHost, new URL(base).host);
    assert.equal(h.center.get(preview.taskId).status, 'done');
    assert.equal(JSON.stringify(h.center.list()).includes(preview.token), false);
    assert.equal(h.service.pluginHost.list().some(it => it.id === 'sample'), false);
    assert.equal((await h.call('plugins:confirmInstall', h.event, preview.token, false, false)).ok, true);
    const install = h.center.list().find(it => it.kind === 'pluginInstall');
    assert.equal(install.cancelable, false);
    assert.equal(install.status, 'done');
    assert.equal(attempts, 3);
  });
});
