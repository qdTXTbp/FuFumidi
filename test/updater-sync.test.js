'use strict';

// 随包更新器副本的同步（主程序自愈安装根的 FuFumidi.update.exe）。
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const KachinaUpdate = require('../main/kachina-update');

function fixture(t, { blob = Buffer.from('NEW-UPDATER-BYTES'), corrupt = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-updater-sync-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  const resourcesRoot = path.join(root, 'resources');
  const installRoot = path.join(root, 'install');
  const blobPath = path.join(resourcesRoot, KachinaUpdate.UPDATER_BLOB_REL);
  fs.mkdirSync(path.dirname(blobPath), { recursive: true });
  fs.mkdirSync(installRoot, { recursive: true });
  if (blob) fs.writeFileSync(blobPath, corrupt ? Buffer.from('not a gzip stream') : zlib.gzipSync(blob));
  const target = path.join(installRoot, 'FuFumidi.update.exe');
  const opts = { app: { isPackaged: true }, platform: 'win32', resourcesRoot, installRoot, env: {} };
  return { root, resourcesRoot, installRoot, blobPath, target, opts, blob };
}

test('updater sync is skipped for unpackaged / non-Windows / non-update-session environments', (t) => {
  const f = fixture(t);
  assert.equal(KachinaUpdate.syncBundledUpdater({ ...f.opts, app: { isPackaged: false } }).skipped, 'unpackaged');
  assert.equal(KachinaUpdate.syncBundledUpdater({ ...f.opts, platform: 'darwin' }).skipped, 'non-win32');
  assert.equal(KachinaUpdate.syncBundledUpdater({ ...f.opts, env: { FUFUMIDI_KACHINA_TOKEN: 'tok' } }).skipped, 'update-session');
  assert.equal(KachinaUpdate.syncBundledUpdater({ ...f.opts, env: { FUFUMIDI_UPDATE_TOKEN: 'tok' } }).skipped, 'update-session');
  assert.equal(fs.existsSync(f.target), false, 'skipped syncs never create the target');
});

test('missing bundled blob is a no-op and leaves the existing updater untouched', (t) => {
  const f = fixture(t, { blob: null });
  fs.writeFileSync(f.target, 'OLD-UPDATER');
  const res = KachinaUpdate.syncBundledUpdater(f.opts);
  assert.equal(res.ok, true);
  assert.equal(res.skipped, 'no-bundled-updater');
  assert.equal(fs.readFileSync(f.target, 'utf8'), 'OLD-UPDATER');
});

test('missing target is restored from the bundled gzip copy', (t) => {
  const f = fixture(t);
  const res = KachinaUpdate.syncBundledUpdater(f.opts);
  assert.equal(res.ok, true);
  assert.equal(res.updated, true);
  assert.equal(res.target, f.target);
  assert.deepEqual(fs.readFileSync(f.target), f.blob);
  const leftovers = fs.readdirSync(f.installRoot).filter((n) => n.includes('.tmp'));
  assert.deepEqual(leftovers, []);
});

test('a different updater (old transaction-updated install) is replaced atomically', (t) => {
  const f = fixture(t);
  fs.writeFileSync(f.target, 'OLD-UPDATER-2.0.1');
  const res = KachinaUpdate.syncBundledUpdater(f.opts);
  assert.equal(res.ok, true);
  assert.equal(res.updated, true);
  assert.deepEqual(fs.readFileSync(f.target), f.blob);
  assert.deepEqual(fs.readdirSync(f.installRoot), ['FuFumidi.update.exe']);
});

test('an up-to-date updater is not rewritten', (t) => {
  const f = fixture(t);
  fs.writeFileSync(f.target, f.blob);
  const res = KachinaUpdate.syncBundledUpdater(f.opts);
  assert.equal(res.ok, true);
  assert.equal(res.updated, false);
  assert.deepEqual(fs.readFileSync(f.target), f.blob);
});

test('a corrupted bundled blob fails closed without touching the current updater', (t) => {
  const f = fixture(t, { corrupt: true });
  fs.writeFileSync(f.target, 'OLD-UPDATER');
  const res = KachinaUpdate.syncBundledUpdater(f.opts);
  assert.equal(res.ok, false);
  assert.match(res.error, /损坏/);
  assert.equal(fs.readFileSync(f.target, 'utf8'), 'OLD-UPDATER');
});

test('a write failure reports an error, keeps the old updater and removes the temp file', (t) => {
  const f = fixture(t);
  fs.writeFileSync(f.target, 'OLD-UPDATER');
  t.mock.method(fs, 'renameSync', () => {
    const error = new Error('EPERM: operation not permitted');
    error.code = 'EPERM';
    throw error;
  });
  const res = KachinaUpdate.syncBundledUpdater(f.opts);
  assert.equal(res.ok, false);
  assert.match(res.error, /EPERM/);
  assert.equal(fs.readFileSync(f.target, 'utf8'), 'OLD-UPDATER');
  assert.deepEqual(fs.readdirSync(f.installRoot), ['FuFumidi.update.exe']);
});
