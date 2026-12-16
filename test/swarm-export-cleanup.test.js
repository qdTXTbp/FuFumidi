// swarm-export-cleanup: L80/L82 follow-up — writeExport backup/temp cleanup failures
// are visible (returned cleanupWarnings + main WARN log), independent from each other,
// and never delete the last good backup. No cross-process auto-recovery is implemented.
'use strict';
const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-swarm-cleanup-data-'));
process.env.FUFUMIDI_E2E_DATA_ROOT = dataRoot;
const E = require('../main/export.js');
const log = require('../main/log.js');
const Paths = require('../main/paths.js');
assert.equal(path.resolve(Paths.dataRoot()), path.resolve(dataRoot), 'tests must use an isolated data root');

const dirs = [];
function tmpDir(prefix = 'fufumidi-swarm-cleanup-') {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(d);
  return d;
}
after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  fs.rmSync(dataRoot, { recursive: true, force: true });
});

function seedPair(dir) {
  const target = path.join(dir, 'paired.wav');
  const manifestPath = path.join(dir, 'paired.manifest.json');
  fs.writeFileSync(target, 'old-audio');
  fs.writeFileSync(manifestPath, 'old-manifest');
  return { target, manifestPath };
}
function namesEnding(dir, suffix) { return fs.readdirSync(dir).filter((n) => n.endsWith(suffix)); }

test('successful publish reports backup cleanup failures in cleanupWarnings + WARN log and keeps old backups', () => {
  const dir = tmpDir();
  const { target, manifestPath } = seedPair(dir);
  const logged = [];
  const origWrite = log.write;
  const origRm = fs.rmSync;
  log.write = (...a) => logged.push(a);
  fs.rmSync = function (p, opts) {
    if (/\.tmp\.(bak|mbak)$/.test(String(p))) throw new Error('injected backup cleanup failure');
    return origRm.call(fs, p, opts);
  };
  let res;
  try { res = E.writeExport({ dir, fileName: 'paired.wav', bytes: Buffer.from('new-audio') }); }
  finally { fs.rmSync = origRm; log.write = origWrite; }
  assert.equal(res.ok, true, res.error);
  assert.ok(Array.isArray(res.cleanupWarnings), 'success result must expose cleanupWarnings');
  assert.equal(res.cleanupWarnings.length, 2);
  assert.deepEqual(res.cleanupWarnings.map((w) => w.kind), ['backup-cleanup', 'backup-cleanup']);
  for (const w of res.cleanupWarnings) {
    assert.ok(fs.existsSync(w.path), 'reported warning path must still exist: ' + w.path);
    assert.match(w.error, /injected backup cleanup failure/);
  }
  const bak = namesEnding(dir, '.tmp.bak');
  const mbak = namesEnding(dir, '.tmp.mbak');
  assert.equal(bak.length, 1, 'last old audio backup must be kept');
  assert.equal(mbak.length, 1, 'last old manifest backup must be kept');
  assert.equal(fs.readFileSync(path.join(dir, bak[0]), 'utf8'), 'old-audio');
  assert.equal(fs.readFileSync(path.join(dir, mbak[0]), 'utf8'), 'old-manifest');
  assert.equal(fs.readFileSync(target, 'utf8'), 'new-audio', 'new audio pair stays published');
  assert.match(fs.readFileSync(manifestPath, 'utf8'), /"fufumidi-export"/);
  const warns = logged.filter(([level, msg]) => level === 'WARN' && msg === 'export cleanup: backup-cleanup');
  assert.equal(warns.length, 2, 'each retained backup must also be logged as WARN');
  assert.ok(warns.some(([, , extra]) => String(extra).includes('injected backup cleanup failure')));
});

test('failed publish cleans both temp files independently; first cleanup failure does not skip the second', () => {
  const dir = tmpDir();
  const { target, manifestPath } = seedPair(dir);
  const logged = [];
  const origWrite = log.write;
  const origRename = fs.renameSync;
  const origRm = fs.rmSync;
  let publishTried = false, mtPath = '';
  log.write = (...a) => logged.push(a);
  fs.renameSync = function (src, dst) {
    if (!publishTried && path.resolve(String(dst)) === path.resolve(target)) {
      publishTried = true;
      mtPath = String(src) + '.manifest';
      throw new Error('injected target publish failure');
    }
    return origRename.apply(fs, arguments);
  };
  fs.rmSync = function (p, opts) {
    if (mtPath && String(p) === mtPath) throw new Error('injected temp cleanup failure');
    return origRm.call(fs, p, opts);
  };
  let res;
  try { res = E.writeExport({ dir, fileName: 'paired.wav', bytes: Buffer.from('new-audio') }); }
  finally { fs.renameSync = origRename; fs.rmSync = origRm; log.write = origWrite; }
  assert.equal(publishTried, true);
  assert.equal(res.ok, false);
  assert.match(res.error, /injected target publish failure/);
  assert.deepEqual(res.recoveryBackups, []);
  assert.equal(fs.readFileSync(target, 'utf8'), 'old-audio', 'old target still live and intact');
  assert.equal(fs.readFileSync(manifestPath, 'utf8'), 'old-manifest', 'old manifest still live and intact');
  assert.ok(fs.existsSync(mtPath), 'temp manifest whose removal failed stays on disk and is reported');
  assert.equal(res.cleanupWarnings.length, 1);
  assert.equal(res.cleanupWarnings[0].kind, 'temp-cleanup');
  assert.equal(res.cleanupWarnings[0].path, mtPath);
  assert.match(res.cleanupWarnings[0].error, /injected temp cleanup failure/);
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp') && !n.includes('.manifest')), [],
    'the plain .tmp must still be removed after removing .tmp.manifest threw');
  assert.deepEqual(namesEnding(dir, '.tmp.bak'), [], 'duplicate backup is removed only because live old target exists');
  assert.deepEqual(namesEnding(dir, '.tmp.mbak'), [], 'duplicate manifest backup is removed only because live old manifest exists');
  assert.ok(logged.some(([level, msg]) => level === 'WARN' && msg === 'export cleanup: temp-cleanup'));
});

test('rollback restore failure keeps the last good audio backup and reports it in recoveryBackups + cleanupWarnings + log', () => {
  const dir = tmpDir();
  const { target, manifestPath } = seedPair(dir);
  const logged = [];
  const origWrite = log.write;
  const origRename = fs.renameSync;
  log.write = (...a) => logged.push(a);
  fs.renameSync = function (src, dst) {
    if (String(src).endsWith('.tmp.manifest')) throw new Error('injected manifest publish failure');
    if (String(src).endsWith('.tmp.bak') && path.resolve(String(dst)) === path.resolve(target)) throw new Error('injected restore failure');
    return origRename.apply(fs, arguments);
  };
  let res;
  try { res = E.writeExport({ dir, fileName: 'paired.wav', bytes: Buffer.from('new-audio') }); }
  finally { fs.renameSync = origRename; log.write = origWrite; }
  assert.equal(res.ok, false);
  assert.match(res.error, /injected manifest publish failure/);
  assert.match(res.error, /旧文件备份保留在/);
  assert.equal(res.recoveryBackups.length, 1);
  assert.ok(res.recoveryBackups[0].endsWith('.tmp.bak'));
  assert.equal(fs.readFileSync(res.recoveryBackups[0], 'utf8'), 'old-audio', 'last valid audio copy must not be deleted');
  assert.equal(fs.existsSync(target), false, 'new target was removed before the failed restore');
  assert.equal(fs.readFileSync(manifestPath, 'utf8'), 'old-manifest', 'old manifest still live');
  assert.ok(res.cleanupWarnings.some((w) => w.kind === 'rollback-restore-target' && w.path === res.recoveryBackups[0] && /injected restore failure/.test(w.error)));
  assert.ok(logged.some(([level, msg]) => level === 'WARN' && msg === 'export cleanup: rollback-restore-target'));
  assert.deepEqual(namesEnding(dir, '.tmp.manifest'), [], 'failed temp manifest is still cleaned up');
});

test('rollback keeps the backup instead of deleting it when the live old target is gone', () => {
  const dir = tmpDir();
  const { target, manifestPath } = seedPair(dir);
  const origRename = fs.renameSync;
  const origRm = fs.rmSync;
  fs.renameSync = function (src, dst) {
    if (path.resolve(String(dst)) === path.resolve(target)) {
      origRm.call(fs, target); // simulate the old live target vanishing before rollback
      throw new Error('injected target publish failure after live target vanished');
    }
    return origRename.apply(fs, arguments);
  };
  let res;
  try { res = E.writeExport({ dir, fileName: 'paired.wav', bytes: Buffer.from('new-audio') }); }
  finally { fs.renameSync = origRename; }
  assert.equal(res.ok, false);
  assert.equal(fs.existsSync(target), false);
  assert.equal(res.recoveryBackups.length, 1, 'backup is now the only valid audio copy');
  assert.ok(res.recoveryBackups[0].endsWith('.tmp.bak'));
  assert.equal(fs.readFileSync(res.recoveryBackups[0], 'utf8'), 'old-audio', 'must not delete the last valid backup');
  assert.equal(fs.readFileSync(manifestPath, 'utf8'), 'old-manifest');
  assert.deepEqual(namesEnding(dir, '.tmp.bak'), [path.basename(res.recoveryBackups[0])]);
  assert.deepEqual(namesEnding(dir, '.tmp.mbak'), [], 'duplicate manifest backup is still safe to remove because live manifest exists');
});
test('export:audio task done payload carries cleanupWarnings when backup cleanup fails', async () => {
  const dir = tmpDir();
  const target = path.join(dir, '音频.wav');
  fs.writeFileSync(target, 'old-audio');
  const calls = [];
  const center = {
    register() {
      const task = {};
      for (const m of ['progress', 'done', 'fail']) task[m] = (...a) => calls.push([m, ...a]);
      return task;
    },
    markCanceled() {},
  };
  const handlers = new Map();
  E.registerExportIpc({
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
    dialog: { showSaveDialog: async () => ({ canceled: true }) },
    app: { getVersion: () => '7.0.0' },
    path, center, runEngineInline: async () => ({ ok: false }), parsePyJson: JSON.parse,
  });
  const origRm = fs.rmSync;
  fs.rmSync = function (p, opts) {
    if (/\.tmp\.bak$/.test(String(p))) throw new Error('injected backup cleanup failure');
    return origRm.call(fs, p, opts);
  };
  let res;
  try {
    res = await handlers.get('export:audio')(null, { name: '音频', targetPath: target, bytes: [1, 2, 3, 4], format: 'wav', ext: 'wav' });
  } finally { fs.rmSync = origRm; }
  assert.equal(res.ok, true, res.error);
  assert.equal(res.cleanupWarnings.length, 1);
  const done = calls.find((c) => c[0] === 'done');
  assert.ok(done, 'task must complete');
  assert.equal(done[1].path, target);
  assert.equal(done[1].cleanupWarnings.length, 1, 'task center payload must expose retained-backup warnings');
  assert.equal(done[1].cleanupWarnings[0].kind, 'backup-cleanup');
});
