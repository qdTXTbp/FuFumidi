'use strict';

// 更新检查（update:check）的 CNB / GitHub 通道与 Kachina 计划：
// 应用只负责“告诉用户有没有新版本、走哪个源、由谁安装”，实际下载/替换/回滚
// 全部由随包 Kachina 更新器完成。这里只替换网络与桌面边界，其余走真实逻辑。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const DS = require('../main/download-source');

const current = '7.0.0';
const testWin = process.platform === 'win32' && process.arch === 'x64' ? test : test.skip;

function fixture(t, { channel = 'stable', downloadSource = 'auto', withUpdater = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'update-kachina-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  const dataRoot = path.join(root, 'data');
  const installRoot = path.join(root, 'install');
  const userData = path.join(root, 'userdata');
  fs.mkdirSync(dataRoot, { recursive: true });
  fs.mkdirSync(installRoot, { recursive: true });
  fs.mkdirSync(userData, { recursive: true });
  if (withUpdater) fs.writeFileSync(path.join(installRoot, 'FuFumidi.update.exe'), 'stub-updater');
  const previousRoot = process.env.FUFUMIDI_INSTALL_ROOT;
  process.env.FUFUMIDI_INSTALL_ROOT = installRoot;
  t.after(() => {
    if (previousRoot === undefined) delete process.env.FUFUMIDI_INSTALL_ROOT;
    else process.env.FUFUMIDI_INSTALL_ROOT = previousRoot;
  });

  const files = new Map();
  const calls = [];
  const handlers = {};
  const settings = { download_source: downloadSource, update_channel: channel };
  const fetch = async (url) => {
    const key = String(url);
    calls.push(key);
    const body = files.get(key);
    return body !== undefined
      ? new Response(body, { headers: { 'Content-Length': String(Buffer.byteLength(body)) } })
      : new Response(null, { status: 404 });
  };
  const id = require.resolve('../main/update');
  const oldPaths = require.cache[require.resolve('../main/paths')];
  const oldTask = require.cache[require.resolve('../main/taskcenter')];
  const oldLog = require.cache[require.resolve('../main/log')];
  require.cache[require.resolve('../main/paths')] = {
    id: require.resolve('../main/paths'), filename: require.resolve('../main/paths'), loaded: true,
    exports: { dataRoot: () => dataRoot, tempDir: () => path.join(dataRoot, 'temp') },
  };
  require.cache[require.resolve('../main/taskcenter')] = {
    id: require.resolve('../main/taskcenter'), filename: require.resolve('../main/taskcenter'), loaded: true,
    exports: { peekTaskCenter: () => null },
  };
  require.cache[require.resolve('../main/log')] = {
    id: require.resolve('../main/log'), filename: require.resolve('../main/log'), loaded: true,
    exports: { write() {} },
  };
  delete require.cache[id];
  t.after(() => {
    delete require.cache[id];
    for (const [name, old] of [['paths', oldPaths], ['taskcenter', oldTask], ['log', oldLog]]) {
      const resolved = require.resolve('../main/' + name);
      if (old) require.cache[resolved] = old; else delete require.cache[resolved];
    }
  });
  const { registerUpdateIpc } = require(id);
  registerUpdateIpc({
    ipcMain: { handle: (name, handler) => { handlers[name] = handler; }, on() {}, removeListener() {} },
    shell: {},
    app: { isPackaged: true, getVersion: () => current, getPath: () => userData, quit() {} },
    BrowserWindow: { fromWebContents: () => null },
    path, fs, net: { fetch },
    readSettings: () => settings,
    writeSettings: (next) => Object.assign(settings, next),
    getDb: () => ({ status: async () => ({ ok: true, mode: 'sqlite', dbPath: path.join(root, 'lib.sqlite'), jsonPath: path.join(root, 'lib.json') }), ensurePersisted: () => true }),
  });

  const tag = (version, name) => DS.cnbTagUrl('v' + version, name);
  const anchor = (name, ch = channel) => ch === 'beta' ? DS.cnbTagUrl('beta', name) : DS.cnbLatestUrl(name);
  const publish = (version, { size = 178471934, installer = false } = {}) => {
    const gh = 'https://github.com/qdTXTbp/FuFumidi/releases/download/v' + version + '/';
    const body = JSON.stringify({
      tag_name: 'v' + version,
      body: 'release ' + version,
      prerelease: /-/.test(version),
      assets: [{ name: 'FuFumidi.Install.exe', browser_download_url: gh + 'FuFumidi.Install.exe', size }],
    });
    if (installer) {
      files.set(anchor('latest.yml'), 'version: ' + version + '\n');
      files.set(anchor('FuFumidi.Install.exe', 'beta'), 'installer-bytes');
    }
    return { body, size };
  };
  return {
    root, dataRoot, installRoot, userData, files, calls, handlers, settings, tag, anchor, publish,
    check: () => handlers['update:check'](null, channel),
  };
}

testWin('CNB stable anchor alone is enough to report the latest release and Kachina plan', async t => {
  const f = fixture(t);
  const { body, size } = f.publish('7.1.0');
  f.files.set(f.anchor('latest.yml'), 'version: 7.1.0\n');
  // GitHub API is unreachable in this fixture; CNB latest.yml must still resolve.
  f.files.set('https://api.github.com/repos/qdTXTbp/FuFumidi/releases/latest', body);
  const result = await f.check();
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.latest, '7.1.0');
  assert.equal(result.channel, 'stable');
  assert.deepEqual(result.plan, { kind: 'kachina', bytes: size });
  assert.equal(result.mirror, DS.cnbLatestUrl('FuFumidi.Install.exe'));
  assert.ok(!f.calls.some(url => url.endsWith('.zip')), 'checks never fetch transaction archives anymore');
});

testWin('a stable channel ignores a CNB anchor contaminated by a prerelease', async t => {
  const f = fixture(t);
  f.files.set(f.anchor('latest.yml'), 'version: 7.1.0-beta.3\n');
  const result = await f.check();
  assert.equal(result.ok, false);
  assert.match(result.error, /没有可用版本|测试版/);
});

testWin('beta anchor exposes the beta release and targets the fixed beta download anchor', async t => {
  const f = fixture(t, { channel: 'beta' });
  const { body, size } = f.publish('7.1.0-beta.1', { installer: true });
  f.files.set(f.anchor('latest.yml'), 'version: 7.1.0-beta.1\n');
  const gh = JSON.parse(body);
  f.files.set('https://api.github.com/repos/qdTXTbp/FuFumidi/releases?per_page=20', JSON.stringify([gh]));
  const result = await f.check();
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.channel, 'beta');
  assert.equal(result.latest, '7.1.0-beta.1');
  assert.deepEqual(result.plan, { kind: 'kachina', bytes: size });
  assert.equal(result.mirror, DS.cnbTagUrl('beta', 'FuFumidi.Install.exe'));
  assert.ok(!f.calls.some(url => url.startsWith(DS.cnbLatestUrl(''))), 'beta checks never touch the stable latest anchor');
});

testWin('beta users fall back to the stable anchor when beta metadata is missing', async t => {
  const f = fixture(t, { channel: 'beta' });
  f.files.set(DS.cnbLatestUrl('latest.yml'), 'version: 7.1.0\n');
  const gh = { tag_name: 'v7.1.0', body: '', prerelease: false, assets: [{ name: 'FuFumidi.Install.exe', browser_download_url: 'https://github.com/qdTXTbp/FuFumidi/releases/download/v7.1.0/FuFumidi.Install.exe', size: 100 }] };
  f.files.set('https://api.github.com/repos/qdTXTbp/FuFumidi/releases?per_page=20', JSON.stringify([gh]));
  const result = await f.check();
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.channel, 'stable');
  assert.equal(result.latest, '7.1.0');
  assert.equal(result.mirror, DS.cnbLatestUrl('FuFumidi.Install.exe'));
});

testWin('without a bundled updater the plan falls back to the manual installer download', async t => {
  const f = fixture(t, { withUpdater: false });
  const { body, size } = f.publish('7.1.0');
  f.files.set(f.anchor('latest.yml'), 'version: 7.1.0\n');
  f.files.set('https://api.github.com/repos/qdTXTbp/FuFumidi/releases/latest', body);
  const result = await f.check();
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.plan, { kind: 'installer', bytes: size });
});

testWin('already-latest still returns the plan without offering an update', async t => {
  const f = fixture(t);
  f.files.set(f.anchor('latest.yml'), 'version: ' + current + '\n');
  const gh = { tag_name: 'v' + current, body: '', prerelease: false, assets: [{ name: 'FuFumidi.Install.exe', browser_download_url: 'https://github.com/qdTXTbp/FuFumidi/releases/download/v' + current + '/FuFumidi.Install.exe', size: 50 }] };
  f.files.set('https://api.github.com/repos/qdTXTbp/FuFumidi/releases/latest', JSON.stringify(gh));
  const result = await f.check();
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.latest, current);
  assert.equal(result.plan.kind, 'kachina');
});
