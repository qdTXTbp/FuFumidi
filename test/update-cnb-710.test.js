'use strict';

// Fully offline. Only the two HTTP transports and desktop boundaries are
// substituted. Exercise the real downloader, signatures and transaction staging.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const Zip = require('adm-zip');
const sign = require('../main/update_sign');
const tx = require('../main/update-transaction');
const DS = require('../main/download-source');
const current = '7.0.0';
const full = tx.FILE, delta = 'FuFumidi.Update.from-' + current + '.zip';
const deltaManifest = 'update-transaction-from-' + current + '.json';
const testWin = process.platform === 'win32' && process.arch === 'x64' ? test : test.skip;

function fixture(t, channel = 'stable') {
  const version = channel === 'beta' ? '7.1.0-beta.1' : '7.1.0';
  const tag = name => DS.cnbTagUrl('v' + version, name);
  const anchor = name => channel === 'beta' ? DS.cnbTagUrl('beta', name) : DS.cnbLatestUrl(name);
  const files = new Map([[anchor('latest.yml'), 'version: ' + version + '\n']]);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'update-cnb-'));
  const dataRoot = path.join(root, 'data');
  const temp = path.join(dataRoot, 'temp');
  fs.mkdirSync(temp, { recursive: true });
  fs.writeFileSync(path.join(root, 'FuFumidi.exe'), 'unchanged');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const publicKeyB64 = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const calls = [], prepared = [], progress = [], handlers = {};
  const fetch = async url => {
    calls.push(String(url));
    const body = files.get(String(url));
    return body ? new Response(body, { headers: { 'Content-Length': String(Buffer.byteLength(body)) } })
      : new Response(null, { status: 404 });
  };
  t.mock.method(globalThis, 'fetch', fetch);
  const replace = (name, value) => {
    const id = require.resolve('../main/' + name);
    const old = require.cache[id];
    require.cache[id] = { id, filename: id, loaded: true, exports: value };
    t.after(() => { if (old) require.cache[id] = old; else delete require.cache[id]; });
  };
  replace('paths', { dataRoot: () => dataRoot, tempDir: () => temp });
  replace('taskcenter', { peekTaskCenter: () => null });
  replace('log', { write() {} });
  replace('update_sign', { ...sign, verifyManifest: opts => sign.verifyManifest({ ...opts, publicKeyB64 }) });
  const id = require.resolve('../main/update');
  delete require.cache[id];
  t.after(() => { delete require.cache[id]; });
  const { registerUpdateIpc } = require(id);
  const prepare = tx.prepare;
  t.mock.method(tx, 'prepare', opts => {
    assert.equal(opts.root, fs.realpathSync(root));
    const state = prepare(opts);
    prepared.push({ base: opts.baseVersion, files: state.files });
    return state;
  });
  registerUpdateIpc({
    ipcMain: { handle: (name, handler) => { handlers[name] = handler; } },
    app: { isPackaged: true, getVersion: () => current },
    BrowserWindow: { fromWebContents: () => null },
    path: { ...path, dirname: file => file === process.execPath ? root : path.dirname(file) },
    fs, net: { fetch },
    readSettings: () => ({ download_source: 'cnb', update_channel: channel }),
    getDb: () => ({ status: () => ({ mode: 'json', jsonPath: path.join(dataRoot, 'library.json') }) }),
  });
  const evt = { sender: { isDestroyed: () => false, send: (_, msg) => progress.push(msg.phase) } };
  function publish(file, link = tag, overrides = {}) {
    const zip = new Zip();
    zip.addFile('resources/app.asar', crypto.randomBytes(210000));
    if (file === delta) {
      const unchanged = { 'FuFumidi.exe': tx.hashFile(path.join(root, 'FuFumidi.exe')) };
      zip.addFile(tx.DELTA_INDEX, Buffer.from(JSON.stringify({ baseVersion: current, version, unchanged })));
    } else zip.addFile('FuFumidi.exe', Buffer.from('updated'));
    const bytes = zip.toBuffer();
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    const sig = crypto.sign(null, Buffer.from(sign.canonicalPayload(version, file, sha256)), privateKey).toString('base64');
    files.set(link(file), bytes);
    files.set(link(file === delta ? deltaManifest : tx.MANIFEST), JSON.stringify({
      format: sign.FORMAT, version, file, size: bytes.length, sha256, sig, ...overrides,
    }));
    return bytes.length;
  }
  const archive = file => path.join(temp, 'fufumidi-update', version, file);
  return { root, tag, anchor, files, calls, prepared, progress, publish, version, archive,
    check: () => handlers['update:check'](evt, channel),
    launch: () => handlers['update:launchUpdater'](evt, channel, version) };
}

testWin('CNB alone discovers a tagged signed delta and stages it without fetching the full ZIP', async t => {
  const f = fixture(t);
  const bytes = f.publish(delta);
  const fallbackBytes = f.publish(full);
  assert.deepEqual((await f.check()).plan, { kind: 'delta', bytes, fallbackBytes });
  assert.ok(!f.calls.some(url => url.endsWith('.zip')));
  // No desktop window in this harness: the restart guard must close after staging.
  assert.equal((await f.launch()).code, 'CHECK_FAILED');
  assert.deepEqual(f.prepared, [{ base: current, files: ['resources/app.asar'] }]);
  assert.ok(f.calls.includes(f.tag(delta)));
  assert.ok(!f.calls.includes(f.anchor(deltaManifest)) && !f.calls.includes(f.tag(full)));
});

testWin('CNB alone discards a corrupted delta and stages the independently signed full ZIP', async t => {
  const f = fixture(t);
  f.publish(delta);
  f.files.get(f.tag(delta))[0] ^= 1;
  f.publish(full);
  assert.equal((await f.launch()).code, 'CHECK_FAILED');
  assert.ok(f.progress.includes('fallback'));
  assert.deepEqual(f.prepared.map(x => x.base), [undefined]);
  assert.ok(f.calls.includes(f.tag(full)));
});

testWin('CNB beta anchor supports a full-only release without crossing to latest', async t => {
  const f = fixture(t, 'beta');
  const bytes = f.publish(full, f.anchor);
  const result = await f.check();
  assert.equal(result.channel, 'beta');
  assert.deepEqual(result.plan, { kind: 'full', bytes, fallbackBytes: undefined });
  assert.equal((await f.launch()).code, 'CHECK_FAILED');
  assert.deepEqual(f.prepared.map(x => x.base), [undefined]);
  assert.ok(f.calls.indexOf(f.tag(tx.MANIFEST)) < f.calls.indexOf(f.anchor(tx.MANIFEST)));
  assert.ok(f.calls.includes(f.anchor(full)));
  assert.ok(!f.calls.some(url => url.startsWith(DS.cnbLatestUrl(''))));
});

testWin('CNB rejects wrong target, missing signature, stale release and contaminated stable anchor', async t => {
  const f = fixture(t);
  f.publish(delta, f.tag, { version: '7.1.1' });
  f.publish(full, f.anchor, { sig: '' });
  assert.equal((await f.check()).plan.kind, 'installer');
  assert.equal((await f.launch()).code, 'MANUAL_INSTALL');
  f.files.set(f.anchor('latest.yml'), 'version: 7.1.0-beta.3');
  assert.equal((await f.check()).ok, false);
  f.files.set(f.anchor('latest.yml'), 'version: 7.1.1');
  assert.equal((await f.launch()).code, 'MANUAL_INSTALL');
  assert.ok(!f.calls.some(url => url.endsWith('.zip')));
  assert.equal(f.prepared.length, 0);
});

testWin('CNB full package with a correct digest and forged signature cannot be staged', async t => {
  const f = fixture(t);
  f.publish(full, f.tag, { sig: Buffer.alloc(64).toString('base64') });
  const response = await f.launch();
  assert.equal(response.code, 'UPDATE_FAILED');
  assert.match(response.error, /签名/);
  assert.equal(f.prepared.length, 0);
});

testWin('matching GitHub metadata does not strand a user who can only download from CNB', async t => {
  const f = fixture(t);
  const bytes = f.publish(full);
  const assets = [full, tx.MANIFEST].map(name => ({
    name, browser_download_url: 'https://github.com/qdTXTbp/FuFumidi/releases/download/v' + f.version + '/' + name, size: bytes,
  }));
  f.files.set('https://api.github.com/repos/qdTXTbp/FuFumidi/releases/latest',
    JSON.stringify({ tag_name: 'v' + f.version, assets, body: 'GitHub release' }));
  const result = await f.check();
  assert.equal(result.notes, 'GitHub release');
  assert.equal(result.plan.kind, 'full');
  assert.equal((await f.launch()).code, 'CHECK_FAILED');
  assert.equal(f.prepared.length, 1);
  assert.ok(f.calls.includes(f.tag(full)));
});

testWin('CNB beta users can fall back to the stable anchor when beta metadata is missing', async t => {
  const f = fixture(t, 'beta');
  f.files.delete(f.anchor('latest.yml'));
  f.files.set(DS.cnbLatestUrl('latest.yml'), 'version: 7.1.0');
  const result = await f.check();
  assert.equal(result.channel, 'stable');
  assert.equal(result.latest, '7.1.0');
  assert.equal(result.url, DS.cnbLatestUrl('FuFumidi.Install.exe'));
  assert.ok(f.calls.includes(DS.cnbLatestUrl(tx.MANIFEST)));
  assert.ok(!f.calls.includes(f.anchor(tx.MANIFEST)));
});

testWin('CNB falls back to the full ZIP when the signed delta does not match local files', async t => {
  const f = fixture(t);
  f.publish(delta);
  f.publish(full);
  fs.writeFileSync(path.join(f.root, 'FuFumidi.exe'), 'different local base');
  assert.equal((await f.launch()).code, 'CHECK_FAILED');
  assert.ok(f.progress.includes('fallback'));
  assert.deepEqual(f.prepared.map(x => x.base), [undefined]);
  assert.equal(fs.readFileSync(path.join(f.root, 'FuFumidi.exe'), 'utf8'), 'different local base');
});

testWin('restart retry revalidates the signed delta without another ZIP or download space', async t => {
  const f = fixture(t);
  f.publish(delta);
  f.publish(full);
  assert.equal((await f.launch()).code, 'CHECK_FAILED');
  f.calls.length = f.progress.length = 0;
  const stat = fs.statfsSync;
  const cache = path.dirname(f.archive(delta));
  t.mock.method(fs, 'statfsSync', (folder, ...opts) => folder === cache ? { bavail: 0, bsize: 1 } : stat(folder, ...opts));
  assert.equal((await f.launch()).code, 'CHECK_FAILED');
  assert.ok(f.calls.includes(f.tag(deltaManifest)));
  assert.ok(!f.calls.some(url => url.endsWith('.zip')));
  assert.deepEqual(f.progress, ['validating', 'preparing', 'staged']);
  assert.deepEqual(f.prepared.map(item => item.base), [current, current]);

  // Same name and size, different bytes. A rejected cache no longer bypasses space checks.
  const bytes = fs.readFileSync(f.archive(delta));
  bytes[50] ^= 1;
  fs.writeFileSync(f.archive(delta), bytes);
  assert.equal((await f.launch()).code, 'DOWNLOAD_SPACE');
  assert.equal(f.prepared.length, 2);
});

testWin('retry after rejected delta uses the verified full archive even when the delta was discarded', async t => {
  const f = fixture(t);
  f.publish(delta);
  f.files.get(f.tag(delta))[0] ^= 1;
  f.publish(full);
  assert.equal((await f.launch()).code, 'CHECK_FAILED');
  assert.ok(!fs.existsSync(f.archive(delta)));
  f.calls.length = f.progress.length = 0;
  assert.equal((await f.launch()).code, 'CHECK_FAILED');
  assert.ok(!f.calls.some(url => url.endsWith('.zip')));
  assert.deepEqual(f.prepared.map(item => item.base), [undefined, undefined]);
  assert.deepEqual(f.progress, ['validating', 'preparing', 'staged']);
});

testWin('cached delta rejected by staging falls through to the cached full ZIP without a download', async t => {
  const f = fixture(t);
  f.publish(delta);
  f.publish(full);
  fs.writeFileSync(path.join(f.root, 'FuFumidi.exe'), 'different local base');
  assert.equal((await f.launch()).code, 'CHECK_FAILED');
  f.calls.length = f.progress.length = 0;
  assert.equal((await f.launch()).code, 'CHECK_FAILED');
  assert.ok(!f.calls.some(url => url.endsWith('.zip')));
  assert.ok(f.progress.includes('fallback'));
  assert.deepEqual(f.prepared.map(item => item.base), [undefined, undefined]);
});

testWin('truncated, changed and hard-linked files trigger a fresh download, leaving link targets intact', async t => {
  const f = fixture(t);
  f.publish(full);
  const file = f.archive(full);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const original = f.files.get(f.tag(full));
  const changed = Buffer.from(original);
  changed[8] ^= 1;
  const other = path.join(f.root, 'external.zip');
  fs.writeFileSync(other, original);
  for (const bytes of [original.subarray(0, 8), changed, null]) {
    f.calls.length = 0;
    fs.rmSync(file, { force: true });
    if (bytes) fs.writeFileSync(file, bytes);
    else fs.linkSync(other, file);
    assert.equal((await f.launch()).code, 'CHECK_FAILED');
    assert.ok(f.calls.includes(f.tag(full)));
    assert.deepEqual(fs.readFileSync(file), original);
    assert.equal(fs.lstatSync(file).nlink, 1);
    assert.deepEqual(fs.readFileSync(other), original);
  }
});

testWin('a trusted cache cannot bypass a newly rejected signature or redirected version directory', async t => {
  const f = fixture(t);
  f.publish(full);
  const file = f.archive(full);
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, f.files.get(f.tag(full)));
  const original = f.files.get(f.tag(tx.MANIFEST));
  f.files.set(f.tag(tx.MANIFEST), JSON.stringify({ ...JSON.parse(original), sig: Buffer.alloc(64).toString('base64') }));
  assert.equal((await f.launch()).code, 'UPDATE_FAILED');
  assert.ok(f.calls.includes(f.tag(full)));
  assert.equal(f.prepared.length, 0);
  f.files.set(f.tag(tx.MANIFEST), original);
  f.calls.length = 0;
  const external = path.join(f.root, 'external');
  fs.renameSync(dir, external);
  fs.writeFileSync(path.join(external, full), f.files.get(f.tag(full)));
  fs.symlinkSync(external, dir, 'junction');
  assert.equal((await f.launch()).code, 'UPDATE_FAILED');
  assert.ok(!f.calls.some(url => url.endsWith('.zip')));
  assert.equal(f.prepared.length, 0);
  assert.deepEqual(fs.readFileSync(path.join(external, full)), f.files.get(f.tag(full)));
});
