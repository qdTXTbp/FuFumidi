'use strict';

// Swarm coverage for the L33 staging-space display. `stagingBytes` is the
// required-space budget computed by checkSpace() before extraction (32 MiB
// headroom + staged entry sizes + backup of overwritten target files), not a
// count of bytes already written. These tests pin that contract and the
// ENOSPC boundary so the SettingsPanel label does not drift back to a euphemism.
// Run with: env -u ELECTRON_RUN_AS_NODE node --test test/swarm-update-staging-budget.test.js

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const AdmZip = require('adm-zip');
const Transaction = require('../main/update-transaction');

const HEADROOM = 32 * 1024 * 1024;

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-swarm-space-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  const dataRoot = path.join(root, 'FuFumidiData');
  fs.mkdirSync(path.join(root, 'resources'));
  fs.mkdirSync(dataRoot);
  fs.writeFileSync(path.join(root, 'FuFumidi.exe'), 'before exe');
  fs.writeFileSync(path.join(root, 'resources/app.asar'), 'before archive');
  return { root, dataRoot, version: '7.0.1' };
}

function archive(root, entries) {
  const zip = new AdmZip();
  for (const [name, value] of Object.entries(entries)) zip.addFile(name, Buffer.from(value));
  const file = path.join(root, 'fixture.zip');
  zip.writeZip(file);
  return { file, zip };
}

test('L33 stagingBytes is the required budget (headroom + new payload + rollback backup), not bytes already staged', (t) => {
  const opts = fixture(t);
  const afterExe = Buffer.alloc(1000, 1);
  const afterAsar = Buffer.alloc(4096, 2);
  const { file, zip } = archive(opts.root, { 'FuFumidi.exe': afterExe, 'resources/app.asar': afterAsar });
  const existingExe = fs.statSync(path.join(opts.root, 'FuFumidi.exe')).size;
  const existingAsar = fs.statSync(path.join(opts.root, 'resources/app.asar')).size;
  const expected = zip.getEntries().filter((e) => !e.isDirectory).reduce((sum, e) => sum + e.header.size, 0)
    + existingExe + existingAsar + HEADROOM;
  const state = Transaction.prepare({ ...opts, archive: file });
  const written = fs.readdirSync(path.join(state.work, 'stage'), { recursive: true })
    .map((name) => path.join(state.work, 'stage', String(name)))
    .filter((p) => fs.statSync(p).isFile())
    .reduce((sum, p) => sum + fs.statSync(p).size, 0);
  assert.equal(written, afterExe.length + afterAsar.length, 'fixture stages only the two new program files');
  assert.equal(state.stagingBytes, expected);
  assert.equal(state.stagingBytes, written + existingExe + existingAsar + HEADROOM);
  assert.ok(state.stagingBytes > written, 'the label reports the required budget, not the bytes written so far');
  assert.equal(JSON.parse(fs.readFileSync(path.join(state.work, 'transaction.json'), 'utf8')).stagingBytes, expected);
});

test('L33 ENOSPC boundary uses the same required budget and leaves no partial work directory', (t) => {
  const opts = fixture(t);
  const { file, zip } = archive(opts.root, { 'FuFumidi.exe': 'new exe payload', 'resources/app.asar': 'new archive payload' });
  const expected = zip.getEntries().filter((e) => !e.isDirectory).reduce((sum, e) => sum + e.header.size, 0)
    + fs.statSync(path.join(opts.root, 'FuFumidi.exe')).size
    + fs.statSync(path.join(opts.root, 'resources/app.asar')).size + HEADROOM;
  let available = expected - 1;
  t.mock.method(fs, 'statfsSync', () => ({ bavail: 1, bsize: available }));
  let error = null;
  try { Transaction.prepare({ ...opts, archive: file }); } catch (e) { error = e; }
  assert.ok(error, 'one byte short must fail closed');
  assert.equal(error.code, 'ENOSPC');
  assert.equal(error.required, expected, 'NO_SPACE.required is the staging budget shown after success');
  assert.equal(fs.readdirSync(opts.root).some((name) => name.startsWith('.fufumidi-update-')), false, 'no work directory is created before the space check passes');
  assert.equal(fs.readFileSync(path.join(opts.root, 'FuFumidi.exe'), 'utf8'), 'before exe');
  assert.equal(fs.readFileSync(path.join(opts.root, 'resources/app.asar'), 'utf8'), 'before archive');

  available = expected;
  const state = Transaction.prepare({ ...opts, archive: file });
  assert.equal(state.stagingBytes, expected, 'exactly enough space succeeds and stores the sentinel budget');
});

test('L33 delta staging budget measures changed payload plus its rollback backup', (t) => {
  const opts = fixture(t);
  const baseVersion = '7.0.0';
  const unchangedExe = fs.readFileSync(path.join(opts.root, 'FuFumidi.exe'));
  const afterAsar = Buffer.alloc(2048, 7);
  const index = { baseVersion, version: opts.version, unchanged: { 'FuFumidi.exe': Transaction.hashFile(path.join(opts.root, 'FuFumidi.exe')) } };
  const { file, zip } = archive(opts.root, {
    [Transaction.DELTA_INDEX]: JSON.stringify(index),
    'resources/app.asar': afterAsar,
  });
  const existingAsar = fs.statSync(path.join(opts.root, 'resources/app.asar')).size;
  const expected = zip.getEntries().filter((e) => !e.isDirectory).reduce((sum, e) => sum + e.header.size, 0)
    + existingAsar + HEADROOM;
  const state = Transaction.prepare({ ...opts, archive: file, baseVersion });
  assert.equal(state.stagingBytes, expected);
  assert.ok(state.stagingBytes > unchangedExe.length, 'sanity: fixture exists');
  assert.equal(fs.readFileSync(path.join(state.work, 'stage/resources/app.asar')).length, afterAsar.length);
});

