'use strict';

// Swarm coverage for checklist line 24: after a delta verification failure the
// update transaction must try the independent full program package, and a
// failing full package must surface UPDATE_FAILED without launching anything.
// The downloader is replaced with an in-memory writer so no real network is
// needed; signature verification is real except in the delta-failure case where
// the verification result itself is what we inject. Signature primitives have
// their own coverage in scripts/test-update-sign.mjs.
// Run with: env -u ELECTRON_RUN_AS_NODE node --test test/swarm-update-delta-fallback.test.js

const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const e2eRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-swarm-delta-'));
fs.mkdirSync(path.join(e2eRoot, 'temp'), { recursive: true });
process.env.FUFUMIDI_E2E_DATA_ROOT = e2eRoot;
delete process.env.FUFUMIDI_UPDATE_TOKEN;

let downloads = [];
let downloadMode = 'ok';
const fakeFastDownload = () => ({
  downloadFast: async (opts) => {
    const chosen = (opts.urls || []).find((u) => String(u).includes('.zip'));
    const from = chosen && /from-6\.7\.16\.zip/.test(chosen);
    downloads.push({ label: opts.label, fromDelta: !!from, dest: opts.dest, expectSize: opts.expectSize });
    if (downloadMode === 'throw') throw new Error('simulated download failure');
    const bytes = Buffer.from(from ? 'delta archive bytes' : 'full archive bytes', 'utf8');
    fs.mkdirSync(path.dirname(opts.dest), { recursive: true });
    fs.writeFileSync(opts.dest, bytes);
    if (opts.onProgress) opts.onProgress({ received: bytes.length, total: bytes.length, done: false });
    return { size: bytes.length, total: bytes.length, host: 'fixture', segments: 1 };
  },
});
const fastPath = require.resolve('../main/fast-download');
require.cache[fastPath] = { id: fastPath, filename: fastPath, loaded: true, exports: fakeFastDownload };

const realSign = require('../main/update_sign.js');
let verifyImpl = realSign.verifyManifest;
const signPath = require.resolve('../main/update_sign.js');
require.cache[signPath].exports = { ...realSign, verifyManifest: (opts) => verifyImpl(opts) };

const { registerUpdateIpc } = require('../main/update.js');
const Transaction = require('../main/update-transaction.js');
const Paths = require('../main/paths.js');

after(() => { fs.rmSync(e2eRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });

const VERSION = '7.0.1';
const CURRENT = '6.7.16';
const DELTA_ZIP = 'FuFumidi.Update.from-' + CURRENT + '.zip';
const DELTA_MANIFEST = 'update-transaction-from-' + CURRENT + '.json';
const FULL_ZIP = 'FuFumidi.Update.zip';
const FULL_MANIFEST = 'update-transaction-manifest.json';
const GH = 'https://github.com/qdTXTbp/FuFumidi/releases/download/v' + VERSION + '/';

function asset(name) { return { name, browser_download_url: GH + name, size: 100 }; }

function fullManifest(file, bytes, overrides = {}) {
  return {
    format: realSign.FORMAT, version: VERSION, file,
    size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    sig: Buffer.alloc(64, 2).toString('base64'), ...overrides,
  };
}

function netFor(manifests, assets) {
  const release = { tag_name: 'v' + VERSION, prerelease: false, assets, body: '' };
  return {
    fetch: async (url) => {
      const s = String(url);
      if (s.includes('latest.yml')) return { ok: true, text: async () => 'version: ' + VERSION + '\nfiles:\n' };
      if (s.includes('releases/latest')) return { ok: true, json: async () => release };
      for (const [name, manifest] of Object.entries(manifests)) {
        if (s.includes(name)) {
          if (!manifest) return { ok: false, status: 404 };
          return { ok: true, text: async () => JSON.stringify(manifest) };
        }
      }
      return { ok: false, status: 404 };
    },
  };
}

function handlersFor(net) {
  const handlers = {};
  registerUpdateIpc({
    ipcMain: { handle: (name, fn) => { handlers[name] = fn; }, on() {}, removeListener() {} },
    shell: {},
    BrowserWindow: { fromWebContents: () => null },
    app: { isPackaged: true, getVersion: () => CURRENT, quit() {} },
    path, fs, net,
    readSettings: () => ({ update_channel: 'stable' }),
    writeSettings: () => {},
    getDb: () => ({
      status: async () => ({ ok: true, mode: 'sqlite', dbPath: path.join(e2eRoot, 'lib.sqlite'), jsonPath: path.join(e2eRoot, 'lib.json') }),
      ensurePersisted: () => true,
      expectUpdateExit: () => {},
    }),
  });
  return handlers;
}

function eventAndProgress() {
  const progress = [];
  return { progress, event: { sender: { isDestroyed: () => false, send: (channel, payload) => progress.push([channel, payload]) } } };
}

function assertLockReleased() {
  const release = Transaction.acquire();
  assert.equal(typeof release, 'function', 'update lock must be released when the launch fails');
  release();
}

test('L24 delta verification failure falls through to the independent full package', async (t) => {
  downloads = []; downloadMode = 'ok';
  const deltaBytes = Buffer.from('delta archive bytes');
  const fullBytes = Buffer.from('full archive bytes');
  const assets = [asset(DELTA_ZIP), asset(DELTA_MANIFEST), asset(FULL_ZIP), asset(FULL_MANIFEST)];
  const manifests = {
    [DELTA_MANIFEST]: fullManifest(DELTA_ZIP, deltaBytes),
    [FULL_MANIFEST]: fullManifest(FULL_ZIP, fullBytes),
  };
  verifyImpl = async ({ manifest }) => {
    if (manifest.file === DELTA_ZIP) return { ok: false, error: '签名验证失败' };
    return { ok: true, version: manifest.version };
  };
  const prepared = [];
  t.mock.method(Transaction, 'prepare', (opts) => {
    prepared.push(opts);
    const work = fs.mkdtempSync(path.join(e2eRoot, '.fufumidi-update-'));
    return { work, stagingBytes: 42, token: 'swarm-token', files: ['resources/app.asar'], hashes: {} };
  });
  const handlers = handlersFor(netFor(manifests, assets));
  const { event, progress } = eventAndProgress();
  const result = await handlers['update:launchUpdater'](event, 'stable', VERSION);
  // launchUpdater has no window to answer the restart check, so a staged full
  // package ends in the safe CHECK_FAILED branch (staged work directory removed).
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.code, 'CHECK_FAILED', JSON.stringify(result));
  assert.equal(downloads.length, 2, 'delta then full package both attempted');
  assert.equal(downloads[0].fromDelta, true);
  assert.equal(downloads[1].fromDelta, false);
  assert.equal(prepared.length, 1, 'prepare only gets the passing full package');
  assert.equal(prepared[0].baseVersion, undefined, 'full package is prepared independently of the base');
  assert.equal(prepared[0].version, VERSION);
  assert.equal(fs.existsSync(prepared[0].work), false, 'aborted staged work directory is removed');
  const phases = progress.filter(([channel]) => channel === 'update:protectionProgress').map(([, payload]) => payload.phase)
    .filter((phase, i, all) => i === 0 || phase !== all[i - 1]);
  assert.deepEqual(phases, ['downloading', 'validating', 'fallback', 'downloading', 'validating', 'preparing', 'staged']);
  assertLockReleased();
});

test('L24 full package with a tampered manifest fails closed as UPDATE_FAILED and removes the archive', async (t) => {
  downloads = []; downloadMode = 'ok';
  verifyImpl = realSign.verifyManifest;
  const fullBytes = Buffer.from('full archive bytes');
  const assets = [asset(FULL_ZIP), asset(FULL_MANIFEST)];
  const manifest = fullManifest(FULL_ZIP, fullBytes, { sha256: '0'.repeat(64) });
  const prepared = [];
  const prepareMock = t.mock.method(Transaction, 'prepare', (opts) => { prepared.push(opts); throw new Error('must not prepare'); });
  const handlers = handlersFor(netFor({ [FULL_MANIFEST]: manifest }, assets));
  const { event, progress } = eventAndProgress();
  const result = await handlers['update:launchUpdater'](event, 'stable', VERSION);
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.code, 'UPDATE_FAILED');
  assert.equal(result.phase, 'validating');
  assert.match(result.error, /sha256 不符/);
  assert.equal(prepared.length, 0, 'prepare is never called for an unverified archive');
  assert.equal(prepareMock.mock.callCount(), 0);
  assert.equal(downloads.length, 1, 'there is no delta package for this base, only the full one');
  const dest = path.join(Paths.tempDir(), 'fufumidi-update', VERSION, FULL_ZIP);
  assert.equal(fs.existsSync(dest), false, 'rejected archive is deleted after verification failure');
  assert.ok(progress.some(([, payload]) => payload.phase === 'validating'));
  assertLockReleased();
});

test('L24 full package with a forged signature (matching sha256) fails closed as UPDATE_FAILED', async (t) => {
  downloads = []; downloadMode = 'ok';
  verifyImpl = realSign.verifyManifest;
  const fullBytes = Buffer.from('full archive bytes');
  const assets = [asset(FULL_ZIP), asset(FULL_MANIFEST)];
  const manifest = fullManifest(FULL_ZIP, fullBytes, { sig: Buffer.alloc(64, 9).toString('base64') });
  const prepareMock = t.mock.method(Transaction, 'prepare', () => { throw new Error('must not prepare'); });
  const handlers = handlersFor(netFor({ [FULL_MANIFEST]: manifest }, assets));
  const { event } = eventAndProgress();
  const result = await handlers['update:launchUpdater'](event, 'stable', VERSION);
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.code, 'UPDATE_FAILED');
  assert.equal(result.phase, 'validating');
  assert.match(result.error, /签名验证失败/);
  assert.equal(prepareMock.mock.callCount(), 0);
  const dest = path.join(Paths.tempDir(), 'fufumidi-update', VERSION, FULL_ZIP);
  assert.equal(fs.existsSync(dest), false, 'forged archive is deleted');
  assertLockReleased();
});

test('L24 delta failure plus full-download failure surfaces UPDATE_FAILED after fallback', async (t) => {
  downloads = []; downloadMode = 'throw';
  verifyImpl = async () => ({ ok: true, version: VERSION });
  const assets = [asset(DELTA_ZIP), asset(DELTA_MANIFEST), asset(FULL_ZIP), asset(FULL_MANIFEST)];
  const manifests = {
    [DELTA_MANIFEST]: fullManifest(DELTA_ZIP, Buffer.from('delta archive bytes')),
    [FULL_MANIFEST]: fullManifest(FULL_ZIP, Buffer.from('full archive bytes')),
  };
  const prepareMock = t.mock.method(Transaction, 'prepare', () => { throw new Error('must not prepare'); });
  const handlers = handlersFor(netFor(manifests, assets));
  const { event, progress } = eventAndProgress();
  const result = await handlers['update:launchUpdater'](event, 'stable', VERSION);
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.code, 'UPDATE_FAILED');
  assert.equal(result.phase, 'downloading');
  assert.match(result.error, /simulated download failure/);
  assert.equal(downloads.length, 2, 'downloader is attempted for delta and fallback full package');
  assert.deepEqual(downloads.map((d) => d.fromDelta), [true, false]);
  assert.equal(prepareMock.mock.callCount(), 0);
  const phases = progress.filter(([channel]) => channel === 'update:protectionProgress').map(([, payload]) => payload.phase)
    .filter((phase, i, all) => i === 0 || phase !== all[i - 1]);
  assert.deepEqual(phases, ['downloading', 'fallback', 'downloading']);
  assertLockReleased();
});
