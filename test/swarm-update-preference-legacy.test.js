'use strict';

// Swarm coverage for checklist lines 32 and 34 (plus offline/same-version
// responses for line 23): preferred update source persistence/whitelist/restart,
// channel-switch fallback, and legacy update:download fail-closed behaviour.
// Uses injected fetch + a temp data root; no real network or user data.
// Run with: env -u ELECTRON_RUN_AS_NODE node --test test/swarm-update-preference-legacy.test.js

const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const e2eRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-swarm-pref-'));
fs.mkdirSync(path.join(e2eRoot, 'temp'), { recursive: true });
process.env.FUFUMIDI_E2E_DATA_ROOT = e2eRoot;
delete process.env.FUFUMIDI_UPDATE_TOKEN;

const { registerUpdateIpc } = require('../main/update.js');
const { FORMAT } = require('../main/update_sign.js');
const Paths = require('../main/paths.js');

after(() => { fs.rmSync(e2eRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });

function harness({ settings = { update_channel: 'stable' }, net, appVersion = '6.7.16' } = {}) {
  const handlers = {};
  const calls = [];
  const netStub = net || { fetch: async (url) => { calls.push(String(url)); return { ok: false, status: 404 }; } };
  registerUpdateIpc({
    ipcMain: { handle: (name, fn) => { handlers[name] = fn; }, on() {}, removeListener() {} },
    shell: {},
    BrowserWindow: { fromWebContents: () => null },
    app: { isPackaged: true, getVersion: () => appVersion, quit() {} },
    path, fs, net: { fetch: async (u, o) => { calls.push(String(u)); return netStub.fetch(u, o); } },
    readSettings: () => settings,
    writeSettings: (next) => Object.assign(settings, next),
    getDb: () => null,
  });
  return { handlers, settings, calls };
}

const releaseNet = (version) => ({
  fetch: async (url) => {
    const s = String(url);
    if (s.includes('latest.yml')) return { ok: true, text: async () => 'version: ' + version + '\nfiles:\n' };
    if (s.includes('releases/latest')) return { ok: true, json: async () => ({ tag_name: 'v' + version, prerelease: false, assets: [], body: '' }) };
    return { ok: false, status: 404 };
  },
});

test('L32 preferred source is validated against the current channel, persisted and ordered first after restart', async () => {
  const settings = { update_channel: 'stable', keep: 1 };
  const h = harness({ settings });
  const set = h.handlers['update:setPreferredSource'];
  const sources = (channel) => h.handlers['update:sources'](null, channel);

  assert.equal(await set(null, 'ghproxy'), 'ghproxy');
  assert.equal(settings.update_preferred_source, 'ghproxy');
  assert.equal(settings.keep, 1, 'unrelated settings survive the handler write');
  assert.equal((await sources('stable'))[0].id, 'ghproxy', 'preferred line is promoted to first');

  // Simulated restart: a fresh registration reading the same persisted settings.
  const restarted = harness({ settings });
  assert.equal((await restarted.handlers['update:sources'](null, 'stable'))[0].id, 'ghproxy');

  // Channel switch keeps the stale stable id in settings (not overwritten by a
  // read path) but the beta ordering falls back to its default instead of failing.
  settings.update_channel = 'beta';
  const beta = await restarted.handlers['update:sources'](null, 'beta');
  assert.equal(beta.some((s) => s.id === 'ghproxy'), false, 'beta ids carry the -beta suffix');
  assert.equal(beta[0].id, 'cnb-beta', 'stale stable id is ignored, default order stands');
  assert.notEqual(beta[0].id, 'ghproxy-beta');

  const setBeta = restarted.handlers['update:setPreferredSource'];
  assert.equal(await setBeta(null, 'ghproxy'), '', 'stable-only id is rejected on beta');
  assert.equal(settings.update_preferred_source, '', 'invalid preference is cleared');
  assert.equal(await setBeta(null, 'ghproxy-beta'), 'ghproxy-beta');
  assert.equal(settings.update_preferred_source, 'ghproxy-beta');
  assert.equal((await restarted.handlers['update:sources'](null, 'beta'))[0].id, 'ghproxy-beta');
  assert.equal(await setBeta(null, '../bad'), '');
  assert.equal(settings.update_preferred_source, '');
  assert.equal(await setBeta(null, 12345), '');
  assert.equal(settings.update_preferred_source, '');
});

test('L23 update:check offline returns ok:false without throwing', async (t) => {
  // fetchChannelRelease arms a 12s abort timer per failed mirror and only clears
  // it on success; use mock timers so the offline path doesn't keep the test
  // process alive for 12 seconds.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const offline = { fetch: async () => { throw new Error('network offline'); } };
  const h = harness({ settings: { update_channel: 'stable' }, net: offline });
  const result = await h.handlers['update:check'](null, 'stable');
  assert.equal(result.ok, false);
  assert.match(result.error, /没有可用版本|无法访问|offline/);
  assert.equal(result.latest, undefined);
  t.mock.timers.tick(13000);
  t.mock.timers.reset();
});

test('L23 update:check reports latest == current for an already up-to-date install', async () => {
  const h = harness({ settings: { update_channel: 'stable' }, net: releaseNet('7.0.0'), appVersion: '7.0.0' });
  const result = await h.handlers['update:check'](null, 'stable');
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.latest, '7.0.0');
  assert.equal(result.current, '7.0.0');
  assert.equal(result.channel, 'stable');
});

test('L24/L33 update:check reports Kachina plan with updater installer size when updater is present', async () => {
  const installRoot = path.join(e2eRoot, 'install-with-updater');
  fs.mkdirSync(installRoot, { recursive: true });
  fs.writeFileSync(path.join(installRoot, 'FuFumidi.update.exe'), 'stub');
  process.env.FUFUMIDI_INSTALL_ROOT = installRoot;
  try {
    const assets = [
      { name: 'FuFumidi.Install.exe', browser_download_url: 'https://github.com/x/install', size: 178471934 },
      { name: 'FuFumidi.Update.from-6.7.16.zip', browser_download_url: 'https://github.com/x/a', size: 129451413 },
    ];
    const rel = { tag_name: 'v7.0.1', prerelease: false, assets, body: 'notes' };
    const net = { fetch: async (url) => {
      const s = String(url);
      if (s.includes('latest.yml')) return { ok: true, text: async () => 'version: 7.0.1\nfiles://n' };
      if (s.includes('releases/latest')) return { ok: true, json: async () => rel };
      return { ok: false, status: 404 };
    } };
    const h = harness({ settings: { update_channel: 'stable' }, net, appVersion: '6.7.16' });
    const result = await h.handlers['update:check'](null, 'stable');
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.latest, '7.0.1');
    assert.equal(result.current, '6.7.16');
    assert.deepEqual(result.plan, { kind: 'kachina', bytes: 178471934 });
  } finally { delete process.env.FUFUMIDI_INSTALL_ROOT; }
});

test('L24 missing transaction packages fall back to the installer plan from update:check', async () => {
  const assets = [{ name: 'FuFumidi.Install.exe', browser_download_url: 'https://github.com/x/FuFumidi.Install.exe', size: 769647638 }];
  const rel = { tag_name: 'v7.0.1', prerelease: false, assets, body: '' };
  const net = { fetch: async (url) => {
    const s = String(url);
    if (s.includes('latest.yml')) return { ok: true, text: async () => 'version: 7.0.1\nfiles:\n' };
    if (s.includes('releases/latest')) return { ok: true, json: async () => rel };
    return { ok: false, status: 404 };
  } };
  const h = harness({ settings: { update_channel: 'stable' }, net, appVersion: '6.7.16' });
  const result = await h.handlers['update:check'](null, 'stable');
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.plan.kind, 'installer');
  assert.equal(result.plan.bytes, 769647638);
  assert.equal(result.name, 'FuFumidi.Install.exe');
});

function manifestFor(body, overrides = {}) {
  return {
    format: FORMAT, version: '7.0.1', file: 'FuFumidi.Install.exe',
    size: body.length, sha256: crypto.createHash('sha256').update(body).digest('hex'),
    sig: Buffer.alloc(64, 7).toString('base64'), ...overrides,
  };
}

function downloaderFetch(body, manifest) {
  const calls = [];
  const fetchFn = async (url) => {
    const s = String(url);
    calls.push(s);
    if (s.includes('update-manifest.json')) {
      if (!manifest) return new Response('not found', { status: 404 });
      return new Response(JSON.stringify(manifest), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(body, { status: 200, headers: { 'content-length': String(body.length) } });
  };
  return { fetchFn, calls };
}

const INSTALLER_URL = 'https://github.com/qdTXTbp/FuFumidi/releases/download/latest/FuFumidi.Install.exe';
const INSTALLER_DEST = () => path.join(Paths.tempDir(), 'fufumidi-update', 'FuFumidi.Install.exe');
const EVENT = { sender: { isDestroyed: () => true, send() {} } };

async function withDownloader(body, manifest, fn) {
  const originalFetch = globalThis.fetch;
  const { fetchFn, calls } = downloaderFetch(body, manifest);
  globalThis.fetch = fetchFn;
  try {
    const h = harness({ settings: { update_channel: 'stable', download_source: 'github' }, net: { fetch: fetchFn } });
    return await fn(h, calls);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test('L34 legacy update:download rejects and deletes an installer when update-manifest.json is missing', async () => {
  const body = Buffer.alloc(10 * 1024 * 1024 + 32, 0x4d);
  await withDownloader(body, null, async (h) => {
    const result = await h.handlers['update:download'](EVENT, INSTALLER_URL, 'stable');
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.equal(result.verified, false);
    assert.match(result.error, /缺少更新签名清单/);
    assert.equal(fs.existsSync(INSTALLER_DEST()), false, 'unverified installer is removed from disk');
  });
  assert.equal(fs.existsSync(INSTALLER_DEST()), false);
});

test('L34 legacy update:download rejects a bad-signature manifest and deletes the installer', async () => {
  const body = Buffer.alloc(10 * 1024 * 1024 + 32, 0x4d);
  const manifest = manifestFor(body);
  await withDownloader(body, manifest, async (h) => {
    const result = await h.handlers['update:download'](EVENT, INSTALLER_URL, 'stable');
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.equal(result.verified, false);
    assert.match(result.error, /安装包签名校验失败/);
    assert.match(result.error, /签名验证失败/);
    assert.equal(fs.existsSync(INSTALLER_DEST()), false, 'bad-signature installer is removed from disk');
  });
  assert.equal(fs.existsSync(INSTALLER_DEST()), false);
});

test('L34 legacy update:download rejects a manifest whose sha256 does not match the installer', async () => {
  const body = Buffer.alloc(10 * 1024 * 1024 + 32, 0x4d);
  const manifest = manifestFor(body, { sha256: '0'.repeat(64) });
  await withDownloader(body, manifest, async (h) => {
    const result = await h.handlers['update:download'](EVENT, INSTALLER_URL, 'stable');
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.equal(result.verified, false);
    assert.match(result.error, /安装包签名校验失败/);
    assert.match(result.error, /sha256 不符/);
    assert.equal(fs.existsSync(INSTALLER_DEST()), false);
  });
});

test('国内源覆盖旧版测速固定的海外线路，重新手选线路同时同步偏好', async () => {
  const settings = { update_channel:'stable', download_source:'cnb', update_preferred_source:'github' };
  const { handlers } = harness({settings, net:releaseNet('7.5.4')});
  assert.equal((await handlers['update:sources'](null, 'stable'))[0].id,'cnb');
  assert.equal((await handlers['update:check'](null, 'stable')).webSource, 'cnb');
  await handlers['update:setPreferredSource'](null, 'github');
  assert.equal(settings.download_source,'github');
  assert.equal((await handlers['update:check'](null, 'stable')).webSource, 'github');
  await handlers['update:setPreferredSource'](null, 'ghfast');
  assert.equal(settings.download_source,'auto');
  assert.equal((await handlers['update:sources'](null, 'stable'))[0].id,'ghfast');
  await handlers['update:setPreferredSource'](null, 'cnb');
  assert.equal(settings.download_source,'cnb');
});

test('仅 CNB 发布了新版本时，手动安装仍指向可用的发布页', async () => {
  const settings = { update_channel:'stable', download_source:'github' };
  const h = harness({ settings, net: { fetch: async url => String(url).includes('latest.yml')
    ? { ok:true, text:async () => 'version: 7.5.4\nfiles:\n' }
    : { ok:false, status:404 } } });
  const r = await h.handlers['update:check'](null, 'stable');
  assert.equal(r.ok,true);
  assert.equal(r.webSource,'cnb');
});
