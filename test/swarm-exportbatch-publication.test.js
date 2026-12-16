// swarm-exportbatch: checklist L80/L82 — audio export publication failure cleanup,
// sidecar manifest backup retention and process-termination windows (main/export.js).
'use strict';
const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
// Isolate main/paths.js so any temp files written by audio-encode stay in this test's tmp root.
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-swarm-export-data-'));
process.env.FUFUMIDI_E2E_DATA_ROOT = dataRoot;
const E = require('../main/export.js');
const Paths = require('../main/paths.js');
assert.equal(path.resolve(Paths.dataRoot()), path.resolve(dataRoot), 'test must use the isolated data root');

const dirs = [];
function tmpDir(prefix = 'fufumidi-swarm-export-') {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(d);
  return d;
}
after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  fs.rmSync(dataRoot, { recursive: true, force: true });
});

function seedPair(dir, audio = 'old-audio', manifest = 'old-manifest') {
  const target = path.join(dir, 'paired.wav');
  const manifestPath = path.join(dir, 'paired.manifest.json');
  fs.writeFileSync(target, audio);
  fs.writeFileSync(manifestPath, manifest);
  return { target, manifestPath };
}

// Everything that must not be left behind after an ordinary failure / success.
function hiddenResidue(dir) {
  return fs.readdirSync(dir).filter((n) => n.startsWith('.') && (n.includes('.tmp'))).sort();
}

function namesEnding(dir, suffix) {
  return fs.readdirSync(dir).filter((n) => n.endsWith(suffix));
}

function snapshot(dir) {
  const out = {};
  for (const n of fs.readdirSync(dir).sort()) out[n] = E.sha256(fs.readFileSync(path.join(dir, n)));
  return out;
}

function runNode(code) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  return spawnSync(process.execPath, ['-e', code], { cwd: ROOT, encoding: 'utf8', env });
}

test('writeExport creates both backups before replacing files and removes them on success', () => {
  const dir = tmpDir();
  const { target, manifestPath } = seedPair(dir);
  const origRename = fs.renameSync;
  let backupsBeforeTargetPublish = 0;
  let backupStateBeforeManifestPublish = null;
  fs.renameSync = function (src, dst) {
    const d = path.resolve(String(dst));
    if (d === path.resolve(target) && !String(src).endsWith('.manifest')) {
      backupsBeforeTargetPublish = namesEnding(dir, '.tmp.bak').length + namesEnding(dir, '.tmp.mbak').length;
    }
    if (d === path.resolve(manifestPath)) {
      const bak = namesEnding(dir, '.tmp.bak');
      const mbak = namesEnding(dir, '.tmp.mbak');
      backupStateBeforeManifestPublish = { bak, mbak };
      assert.equal(bak.length, 1);
      assert.equal(mbak.length, 1);
      assert.equal(fs.readFileSync(path.join(dir, bak[0]), 'utf8'), 'old-audio');
      assert.equal(fs.readFileSync(path.join(dir, mbak[0]), 'utf8'), 'old-manifest');
      assert.equal(fs.readFileSync(target, 'utf8'), 'new-audio', 'target has been published, manifest has not');
      assert.equal(fs.readFileSync(manifestPath, 'utf8'), 'old-manifest');
    }
    return origRename.apply(fs, arguments);
  };
  let res;
  try { res = E.writeExport({ dir, fileName: 'paired.wav', bytes: Buffer.from('new-audio') }); }
  finally { fs.renameSync = origRename; }
  assert.equal(res.ok, true, res.error);
  assert.equal(backupsBeforeTargetPublish, 2, 'backups must exist before the target rename');
  assert.ok(backupStateBeforeManifestPublish && backupStateBeforeManifestPublish.bak.length === 1);
  assert.equal(fs.readFileSync(target, 'utf8'), 'new-audio');
  const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(m.file.sha256, E.sha256(Buffer.from('new-audio')));
  assert.equal(m.file.size, 9);
  assert.equal(m.file.path, target);
  assert.deepEqual(hiddenResidue(dir), [], 'successful publish must not leave temp/backup files');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['paired.manifest.json', 'paired.wav']);
});

test('hard-link failure falls back to exclusive copies and manifest publish failure restores them', () => {
  const dir = tmpDir();
  const { target, manifestPath } = seedPair(dir);
  const origLink = fs.linkSync, origCopy = fs.copyFileSync, origRename = fs.renameSync;
  let links = 0, copies = 0;
  fs.linkSync = function () { links++; const e = new Error('injected link EPERM'); e.code = 'EPERM'; throw e; };
  fs.copyFileSync = function () { copies++; return origCopy.apply(fs, arguments); };
  fs.renameSync = function (src) {
    if (String(src).endsWith('.manifest')) throw new Error('injected manifest publish failure');
    return origRename.apply(fs, arguments);
  };
  let res;
  try { res = E.writeExport({ dir, fileName: 'paired.wav', bytes: Buffer.from('new-audio') }); }
  finally { fs.linkSync = origLink; fs.copyFileSync = origCopy; fs.renameSync = origRename; }
  assert.equal(res.ok, false);
  assert.match(res.error, /injected manifest publish failure/);
  assert.equal(links, 2, 'target and manifest both tried hard links first');
  assert.equal(copies, 2, 'both backups were made as copies after link failure');
  assert.equal(fs.readFileSync(target, 'utf8'), 'old-audio');
  assert.equal(fs.readFileSync(manifestPath, 'utf8'), 'old-manifest');
  assert.deepEqual(res.recoveryBackups, []);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['paired.manifest.json', 'paired.wav']);
  assert.deepEqual(hiddenResidue(dir), []);
});

test('failure while copying the second backup leaves the old pair intact and removes temp files', () => {
  const dir = tmpDir();
  const { target, manifestPath } = seedPair(dir);
  const origLink = fs.linkSync, origCopy = fs.copyFileSync;
  let copies = 0;
  fs.linkSync = function () { const e = new Error('injected link EPERM'); e.code = 'EPERM'; throw e; };
  fs.copyFileSync = function () {
    copies++;
    if (copies === 2) throw new Error('injected manifest backup copy failure');
    return origCopy.apply(fs, arguments);
  };
  let res;
  try { res = E.writeExport({ dir, fileName: 'paired.wav', bytes: Buffer.from('new-audio') }); }
  finally { fs.linkSync = origLink; fs.copyFileSync = origCopy; }
  assert.equal(res.ok, false);
  assert.match(res.error, /injected manifest backup copy failure/);
  assert.equal(fs.readFileSync(target, 'utf8'), 'old-audio');
  assert.equal(fs.readFileSync(manifestPath, 'utf8'), 'old-manifest');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['paired.manifest.json', 'paired.wav']);
  assert.deepEqual(hiddenResidue(dir), []);
});

test('a directory at the export target is rejected without touching the manifest or leaving temp files', () => {
  const dir = tmpDir();
  const targetDir = path.join(dir, 'blocked.wav');
  fs.mkdirSync(targetDir);
  const manifestPath = path.join(dir, 'blocked.manifest.json');
  fs.writeFileSync(manifestPath, 'old-manifest');
  const res = E.writeExport({ dir, fileName: 'blocked.wav', bytes: Buffer.from('new-audio') });
  assert.equal(res.ok, false);
  assert.match(res.error, /导出目标不是普通文件/);
  assert.ok(fs.statSync(targetDir).isDirectory());
  assert.equal(fs.readFileSync(manifestPath, 'utf8'), 'old-manifest');
  assert.deepEqual(hiddenResidue(dir), []);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['blocked.manifest.json', 'blocked.wav']);
});

test('backup cleanup failure after a successful publish preserves the old copies', () => {
  const dir = tmpDir();
  const { target, manifestPath } = seedPair(dir);
  const origRm = fs.rmSync;
  fs.rmSync = function (p) {
    if (/\.tmp\.(bak|mbak)$/.test(String(p))) throw new Error('injected backup cleanup failure');
    return origRm.apply(fs, arguments);
  };
  let res;
  try { res = E.writeExport({ dir, fileName: 'paired.wav', bytes: Buffer.from('new-audio') }); }
  finally { fs.rmSync = origRm; }
  assert.equal(res.ok, true, res.error);
  assert.equal(fs.readFileSync(target, 'utf8'), 'new-audio');
  const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(m.file.sha256, E.sha256(Buffer.from('new-audio')));
  const bak = namesEnding(dir, '.tmp.bak');
  const mbak = namesEnding(dir, '.tmp.mbak');
  assert.equal(bak.length, 1, 'last old audio backup must not be deleted when cleanup fails');
  assert.equal(mbak.length, 1, 'last old manifest backup must not be deleted when cleanup fails');
  assert.equal(fs.readFileSync(path.join(dir, bak[0]), 'utf8'), 'old-audio');
  assert.equal(fs.readFileSync(path.join(dir, mbak[0]), 'utf8'), 'old-manifest');
  assert.ok(bak[0].startsWith('.'));
  assert.ok(mbak[0].startsWith('.'));
  assert.deepEqual(namesEnding(dir, '.tmp.manifest'), []);
  assert.equal(Array.isArray(res.cleanupWarnings) && res.cleanupWarnings.length, 2, 'both failed backup cleanups must be reported');
  assert.deepEqual(res.cleanupWarnings.map((w) => w.kind), ['backup-cleanup', 'backup-cleanup']);
  assert.match(res.cleanupWarnings[0].path, /\.tmp\.bak$/);
  assert.match(res.cleanupWarnings[1].path, /\.tmp\.mbak$/);
  assert.match(res.cleanupWarnings[0].error, /injected backup cleanup failure/);
});

test('a failed restore of the audio backup keeps that backup and reports its path', () => {
  const dir = tmpDir();
  const { target, manifestPath } = seedPair(dir);
  const origRename = fs.renameSync;
  fs.renameSync = function (src, dst) {
    if (String(src).endsWith('.manifest')) throw new Error('injected manifest publish failure');
    if (String(src).endsWith('.tmp.bak') && path.resolve(String(dst)) === path.resolve(target)) {
      throw new Error('injected restore rename failure');
    }
    return origRename.apply(fs, arguments);
  };
  let res;
  try { res = E.writeExport({ dir, fileName: 'paired.wav', bytes: Buffer.from('new-audio') }); }
  finally { fs.renameSync = origRename; }
  assert.equal(res.ok, false);
  assert.match(res.error, /injected manifest publish failure/);
  assert.match(res.error, /旧文件备份保留在/);
  const bak = namesEnding(dir, '.tmp.bak');
  assert.equal(bak.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, bak[0]), 'utf8'), 'old-audio');
  assert.equal(fs.readFileSync(manifestPath, 'utf8'), 'old-manifest');
  assert.ok(res.recoveryBackups.some((p) => p.endsWith('.tmp.bak')));
  assert.deepEqual(namesEnding(dir, '.tmp.manifest'), []);
  assert.deepEqual(namesEnding(dir, '.tmp.mbak'), []);
  assert.ok(Array.isArray(res.cleanupWarnings) && res.cleanupWarnings.some((w) => w.kind === 'rollback-restore-target' && w.path === res.recoveryBackups[0]), 'failed backup restore must be reported as a cleanup warning');
});

function crashScript(dir, mode) {
  const mod = JSON.stringify(path.join(ROOT, 'main', 'export.js'));
  const lines = [
    "'use strict';",
    "const fs=require('fs'), path=require('path');",
    "const E=require(" + mod + ");",
    "const dir=" + JSON.stringify(dir) + ";",
    "const target=path.join(dir,'paired.wav');",
    "const manifestPath=path.join(dir,'paired.manifest.json');",
    "const realRename=fs.renameSync;",
  ];
  if (mode === 'before-target') {
    lines.push("fs.renameSync=function(src,dst){ if(path.resolve(String(dst))===path.resolve(target)) process.exit(71); return realRename.apply(fs, arguments); };");
  } else if (mode === 'before-manifest') {
    lines.push("fs.renameSync=function(src,dst){ if(path.resolve(String(dst))===path.resolve(manifestPath)) process.exit(72); return realRename.apply(fs, arguments); };");
  } else if (mode === 'before-cleanup') {
    lines.push("const realRm=fs.rmSync;");
    lines.push("fs.rmSync=function(p){ if(/\\.tmp\\.bak$/.test(String(p))) process.exit(73); return realRm.apply(fs, arguments); };");
  }
  lines.push("E.writeExport({ dir, fileName: 'paired.wav', bytes: Buffer.from('new-audio') });");
  lines.push("process.stdout.write('NO_CRASH');");
  return lines.join('\n');
}

function assertNoAutoRecovery(dir) {
  const before = snapshot(dir);
  const mod = JSON.stringify(path.join(ROOT, 'main', 'export.js'));
  const probe = runNode("require(" + mod + "); process.stdout.write('loaded');");
  assert.equal(probe.status, 0, probe.stderr);
  assert.equal(probe.stdout, 'loaded');
  assert.deepEqual(snapshot(dir), before, 'loading main/export.js must not auto-recover or clean crash leftovers');
}

test('crash before target rename: old pair stays live and hidden temp/backups remain', () => {
  const dir = tmpDir();
  const { target, manifestPath } = seedPair(dir);
  const r = runNode(crashScript(dir, 'before-target'));
  assert.equal(r.status, 71, 'stdout=' + r.stdout + ' stderr=' + r.stderr);
  assert.equal(fs.readFileSync(target, 'utf8'), 'old-audio');
  assert.equal(fs.readFileSync(manifestPath, 'utf8'), 'old-manifest');
  const names = fs.readdirSync(dir);
  assert.equal(names.length, 6);
  assert.equal(namesEnding(dir, '.tmp.bak').length, 1);
  assert.equal(namesEnding(dir, '.tmp.mbak').length, 1);
  assert.equal(namesEnding(dir, '.tmp.manifest').length, 1);
  const plainTmp = names.filter((n) => n.endsWith('.tmp'));
  assert.equal(plainTmp.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, plainTmp[0]), 'utf8'), 'new-audio');
  assert.ok(names.filter((n) => n.startsWith('.')).every((n) => n.startsWith('.')));
  assertNoAutoRecovery(dir);
});

test('crash after target publish only: target/manifest mismatch plus hidden backups remain', () => {
  const dir = tmpDir();
  const { target, manifestPath } = seedPair(dir);
  const r = runNode(crashScript(dir, 'before-manifest'));
  assert.equal(r.status, 72, 'stdout=' + r.stdout + ' stderr=' + r.stderr);
  assert.equal(fs.readFileSync(target, 'utf8'), 'new-audio');
  assert.equal(fs.readFileSync(manifestPath, 'utf8'), 'old-manifest');
  const names = fs.readdirSync(dir);
  assert.equal(names.length, 5);
  const bak = namesEnding(dir, '.tmp.bak');
  const mbak = namesEnding(dir, '.tmp.mbak');
  const mt = namesEnding(dir, '.tmp.manifest');
  assert.equal(bak.length, 1); assert.equal(mbak.length, 1); assert.equal(mt.length, 1);
  assert.equal(names.filter((n) => n.endsWith('.tmp')).length, 0);
  assert.equal(fs.readFileSync(path.join(dir, bak[0]), 'utf8'), 'old-audio');
  assert.equal(fs.readFileSync(path.join(dir, mbak[0]), 'utf8'), 'old-manifest');
  const m = JSON.parse(fs.readFileSync(path.join(dir, mt[0]), 'utf8'));
  assert.equal(m.file.sha256, E.sha256(Buffer.from('new-audio')));
  assertNoAutoRecovery(dir);
});

test('crash after both files are published but before backup cleanup leaves new pair + old backups', () => {
  const dir = tmpDir();
  const { target, manifestPath } = seedPair(dir);
  const r = runNode(crashScript(dir, 'before-cleanup'));
  assert.equal(r.status, 73, 'stdout=' + r.stdout + ' stderr=' + r.stderr);
  assert.equal(fs.readFileSync(target, 'utf8'), 'new-audio');
  const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(m.file.sha256, E.sha256(Buffer.from('new-audio')));
  const names = fs.readdirSync(dir);
  assert.equal(names.length, 4);
  const bak = namesEnding(dir, '.tmp.bak');
  const mbak = namesEnding(dir, '.tmp.mbak');
  assert.equal(bak.length, 1); assert.equal(mbak.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, bak[0]), 'utf8'), 'old-audio');
  assert.equal(fs.readFileSync(path.join(dir, mbak[0]), 'utf8'), 'old-manifest');
  assert.equal(namesEnding(dir, '.tmp.manifest').length, 0);
  assertNoAutoRecovery(dir);
});

// ---- export:audio IPC handler: WAV / compressed sidecar manifest + task center ----
function makeAudioHandler(opts = {}) {
  const handlers = new Map();
  E.registerExportIpc({
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
    dialog: { showSaveDialog: async () => ({ canceled: true }) },
    app: { getVersion: () => '7.0.0' },
    path, center: opts.center || null,
    runEngineInline: opts.runEngineInline, parsePyJson: opts.parsePyJson,
  });
  return handlers.get('export:audio');
}

function stubCenter() {
  const calls = [];
  return {
    calls,
    register(info) {
      const task = {};
      for (const m of ['progress', 'done', 'fail']) task[m] = (...a) => calls.push([m, ...a]);
      return task;
    },
    markCanceled(id) { calls.push(['canceled', id]); },
  };
}

test('export:audio writes bytes + sidecar manifest with digest/size and completes the task', async () => {
  const dir = tmpDir();
  const target = path.join(dir, '导出.wav');
  const bytes = Buffer.from('fake-wav-payload-for-manifest');
  const center = stubCenter();
  const audio = makeAudioHandler({ center });
  const res = await audio(null, {
    name: '导出', targetPath: target, bytes: [...bytes], format: 'wav', ext: 'wav',
    bitDepth: 24, sampleRate: 48000, channels: 2, durationSec: 1.25,
    lufs: -14.2, peakDb: -1.1, targetLufs: -14, sourceName: '来源曲',
  });
  assert.equal(res.ok, true, res.error);
  assert.equal(res.path, target);
  assert.deepEqual(fs.readFileSync(target), bytes);
  assert.equal(res.manifestPath, path.join(dir, '导出.manifest.json'));
  const m = JSON.parse(fs.readFileSync(res.manifestPath, 'utf8'));
  assert.equal(m.format, 'fufumidi-export');
  assert.equal(m.file.name, '导出.wav');
  assert.equal(m.file.size, bytes.length);
  assert.equal(m.file.sha256, E.sha256(bytes));
  assert.equal(m.file.path, target);
  assert.equal(m.audio.format, 'wav');
  assert.equal(m.audio.bitDepth, 24);
  assert.equal(m.audio.sampleRate, 48000);
  assert.equal(m.audio.channels, 2);
  assert.equal(m.audio.durationSec, 1.25);
  assert.equal(m.audio.lufs, -14.2);
  assert.equal(m.audio.peakDb, -1.1);
  assert.equal(m.source.name, '来源曲');
  assert.equal(m.source.app, '7.0.0');
  assert.ok(center.calls.some((c) => c[0] === 'done' && c[1].path === target));
  assert.deepEqual(hiddenResidue(dir), []);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['导出.manifest.json', '导出.wav']);
});

test('export:audio (mp3) manifest hashes the transcoded bytes and cleans encoder temp files', async () => {
  const dir = tmpDir();
  const target = path.join(dir, '曲目.mp3');
  const encodedBytes = Buffer.from('FAKE-MP3-BYTES-from-stub');
  let argsSeen = null;
  const audio = makeAudioHandler({
    center: stubCenter(),
    runEngineInline: async (code) => {
      const match = code.match(/subprocess\.run\(\[ff\] \+ (\[.*?\]), capture_output/);
      assert.ok(match, 'expected ffmpeg args embedded in python stub');
      argsSeen = JSON.parse(match[1]);
      fs.writeFileSync(argsSeen[argsSeen.length - 1], encodedBytes);
      return { out: JSON.stringify({ ok: true, err: '' }) };
    },
    parsePyJson: (s) => JSON.parse(s),
  });
  const res = await audio(null, {
    name: '曲目', targetPath: target, bytes: [...Buffer.from('fake-wav-master')], format: 'mp3',
    bitDepth: 24, sampleRate: 48000, channels: 2, durationSec: 1.5, sourceName: '源曲',
  });
  assert.equal(res.ok, true, res.error);
  assert.equal(res.path, target);
  assert.deepEqual(fs.readFileSync(target), encodedBytes);
  assert.ok(argsSeen.includes('-c:a') && argsSeen.includes('libmp3lame'));
  const m = JSON.parse(fs.readFileSync(res.manifestPath, 'utf8'));
  assert.equal(m.file.name, '曲目.mp3');
  assert.equal(m.file.size, encodedBytes.length);
  assert.equal(m.file.sha256, E.sha256(encodedBytes));
  assert.notEqual(m.file.sha256, E.sha256(Buffer.from('fake-wav-master')));
  assert.equal(m.audio.format, 'mp3');
  assert.equal(m.audio.sampleRate, 48000);
  const encDir = path.join(dataRoot, 'temp', 'fufumidi-audio-encode');
  assert.ok(fs.existsSync(encDir));
  assert.deepEqual(fs.readdirSync(encDir), [], 'encoder input/output temp files must be cleaned');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['曲目.manifest.json', '曲目.mp3']);
});

test('export:audio transcoding failure writes neither audio nor manifest and leaves no temp files', async () => {
  const dir = tmpDir();
  const target = path.join(dir, 'bad.flac');
  const center = stubCenter();
  const audio = makeAudioHandler({
    center,
    runEngineInline: async () => ({ out: JSON.stringify({ ok: false, err: 'stub ffmpeg failure' }) }),
    parsePyJson: (s) => JSON.parse(s),
  });
  const res = await audio(null, { name: 'bad', targetPath: target, bytes: [1, 2, 3], format: 'flac' });
  assert.equal(res.ok, false);
  assert.match(res.error, /stub ffmpeg failure/);
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.ok(center.calls.some((c) => c[0] === 'fail'));
  const encDir = path.join(dataRoot, 'temp', 'fufumidi-audio-encode');
  if (fs.existsSync(encDir)) assert.deepEqual(fs.readdirSync(encDir), []);
});

test('export:audio manifest publish failure rolls back the pair and reports failure to task center', async () => {
  const dir = tmpDir();
  const target = path.join(dir, 'rollback.wav');
  const manifestPath = path.join(dir, 'rollback.manifest.json');
  fs.writeFileSync(target, 'old-audio');
  fs.writeFileSync(manifestPath, 'old-manifest');
  const center = stubCenter();
  const audio = makeAudioHandler({ center });
  const origRename = fs.renameSync;
  fs.renameSync = function (src) {
    if (String(src).endsWith('.manifest')) throw new Error('injected manifest publish failure');
    return origRename.apply(fs, arguments);
  };
  let res;
  try {
    res = await audio(null, {
      name: 'rollback', targetPath: target, bytes: [1, 2, 3, 4], format: 'wav', ext: 'wav',
      bitDepth: 16, sampleRate: 44100, channels: 2, durationSec: 0.1,
    });
  } finally { fs.renameSync = origRename; }
  assert.equal(res.ok, false);
  assert.match(res.error, /injected manifest publish failure/);
  assert.equal(fs.readFileSync(target, 'utf8'), 'old-audio');
  assert.equal(fs.readFileSync(manifestPath, 'utf8'), 'old-manifest');
  assert.ok(center.calls.some((c) => c[0] === 'fail'));
  assert.deepEqual(fs.readdirSync(dir).sort(), ['rollback.manifest.json', 'rollback.wav']);
  assert.deepEqual(hiddenResidue(dir), []);
});
