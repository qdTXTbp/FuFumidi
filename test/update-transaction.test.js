'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const AdmZip = require('adm-zip');
const Transaction = require('../main/update-transaction');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-update-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataRoot = path.join(root, 'FuFumidiData');
  fs.mkdirSync(path.join(root, 'resources'));
  fs.mkdirSync(dataRoot);
  fs.writeFileSync(path.join(root, 'FuFumidi.exe'), 'before exe');
  fs.writeFileSync(path.join(root, 'resources/app.asar'), 'before archive');
  fs.writeFileSync(path.join(dataRoot, 'models.marker'), 'keep');
  return { root, dataRoot, version: '6.8.0' };
}

function archive(root, entries) {
  const zip = new AdmZip();
  for (const [name, value] of Object.entries(entries)) zip.addFile(name, Buffer.from(value));
  const file = path.join(root, 'fixture.zip');
  zip.writeZip(file);
  return file;
}

test('full update stages only the signed program file set', (t) => {
  const opts = fixture(t);
  const files = { 'FuFumidi.exe': 'after exe', 'resources/app.asar': 'after archive' };
  const state = Transaction.prepare({ ...opts, archive: archive(opts.root, files) });
  assert.equal(fs.readFileSync(path.join(state.work, 'stage/resources/app.asar'), 'utf8'), 'after archive');
  assert.equal(fs.readFileSync(path.join(opts.root, 'resources/app.asar'), 'utf8'), 'before archive');
  assert.equal(fs.readFileSync(path.join(opts.dataRoot, 'models.marker'), 'utf8'), 'keep');
  const invalid = archive(opts.root, { ...files, 'FuFumidiData/models.marker': 'must not replace' });
  assert.throws(() => Transaction.prepare({ ...opts, archive: invalid }), /Unexpected update entry/);
  assert.throws(() => Transaction.validateFiles([...Object.keys(files), 'FUFUMIDI.EXE']), /Unexpected update entry/);
  assert.throws(() => Transaction.prepare({ ...opts, dataRoot: path.join(opts.root, 'resources'), archive: archive(opts.root, files) }), /overlaps/);
});

test('differential update is bound to the base version and unchanged file hashes', (t) => {
  const opts = fixture(t);
  const baseVersion = '6.7.16';
  const src = path.join(opts.root, 'FuFumidi.exe');
  const index = { baseVersion, version: opts.version, unchanged: { 'FuFumidi.exe': Transaction.hashFile(src) } };
  const delta = archive(opts.root, {
    [Transaction.DELTA_INDEX]: JSON.stringify(index),
    'resources/app.asar': 'after archive',
  });
  const result = Transaction.prepare({ ...opts, archive: delta, baseVersion });
  assert.deepEqual(result.files, ['resources/app.asar']);
  assert.throws(() => Transaction.prepare({ ...opts, archive: delta, baseVersion: '6.7.15' }), /version mismatch/);
  fs.writeFileSync(src, 'locally modified');
  assert.throws(() => Transaction.prepare({ ...opts, archive: delta, baseVersion }), /base mismatch/);
});

test('Windows replacement rolls program files back when the new process exits before ready', { skip: process.platform !== 'win32' }, (t) => {
  const { spawnSync } = require('node:child_process');
  const opts = fixture(t);
  const original = path.join(process.env.SystemRoot, 'System32', 'where.exe');
  fs.copyFileSync(original, path.join(opts.root, 'FuFumidi.exe'));
  const executable = fs.readFileSync(original);
  const zip = new AdmZip();
  zip.addFile('FuFumidi.exe', executable);
  zip.addFile('resources/app.asar', Buffer.from('after archive'));
  const zipPath = path.join(opts.root, 'fixture.zip');
  zip.writeZip(zipPath);
  const state = Transaction.prepare({ ...opts, archive: zipPath });
  fs.writeFileSync(path.join(state.work, 'transaction.json'), JSON.stringify({ ...state, pid: 2147483647 }));
  const script = path.join(state.work, 'apply.ps1');
  fs.copyFileSync(path.join(__dirname, '../main/update-transaction.ps1'), script);
  const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], {
    cwd: state.work, timeout: 30000, windowsHide: true, encoding: 'utf8',
  });
  assert.equal(result.status, 1, result.stderr || String(result.error || ''));
  const record = JSON.parse(fs.readFileSync(path.join(opts.root, '.fufumidi-update-result.json'), 'utf8').replace(/^\uFEFF/, ''));
  assert.equal(record.phase, 'rolledBack', record.detail || result.stderr);
  assert.match(record.detail, /did not confirm startup/);
  assert.equal(fs.readFileSync(path.join(opts.root, 'resources/app.asar'), 'utf8'), 'before archive');
  assert.equal(fs.readFileSync(path.join(opts.dataRoot, 'models.marker'), 'utf8'), 'keep');
});
