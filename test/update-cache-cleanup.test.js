'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const transaction = require('../main/update-transaction');
const { removeObsoleteUpdates } = require('../main/update-cache-cleanup');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fu-cache-test-'));
  const tempDir = path.join(root, 'data', 'temp');
  const cache = path.join(tempDir, 'fufumidi-update');
  const journal = path.join(root, '.fufumidi-update-result.json');
  const env = ['FUFUMIDI_INSTALL_ROOT', 'FUFUMIDI_UPDATE_WORK', 'FUFUMIDI_UPDATE_TOKEN'];
  const prior = env.map(key => process.env[key]);
  t.after(() => {
    env.forEach((key, i) => {
      if (prior[i] === undefined) delete process.env[key];
      else process.env[key] = prior[i];
    });
    fs.rmSync(root, { recursive: true, force: true });
  });
  for (const key of env) delete process.env[key];
  process.env.FUFUMIDI_INSTALL_ROOT = root;
  const put = (dir, name = transaction.FILE) => {
    const file = path.join(cache, dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'test');
    return file;
  };
  const run = options => removeObsoleteUpdates({ tempDir, version: '7.8.2', ...options });
  return { root, cache, tempDir, put, run, journal };
}

test('only installed and obsolete transaction archives and their exact scratch formats are reclaimed', async t => {
  const { root, cache, run, put, journal } = fixture(t);
  const full = transaction.FILE;
  const delta = 'FuFumidi.Update.from-7.7.0.zip';
  const removed = [put('7.8.2'), put('7.7.1', delta), put('7.8.1', full + '.part'),
    put('7.8.2-beta.1', delta + '.fs5'), put('7.8.1', full + '.fs0.aabbccddeeff0011.1420.part'),
    put('7.8.1', delta + '.fs2.mabcpq12.tmp')];
  const kept = [put('7.10.0'), put('7.8.3-alpha.1', full + '.part'), put('v7.8.1'),
    put('7.8.2', 'FuFumidi.Update.from-unknown.zip'), put('7.8.2', full + '.fs0.mine.tmp'),
    put('7.7.0', delta), put('7.8.1', 'mine.zip'), put('7.8.1', full + '.bak'),
    put('7.8.2', 'FuFumidi-7.8.2-win-x64-unpacked.zip'), put('', 'FuFumidi.Install.exe'),
    put('7.8.2', 'nested/' + full), put(path.relative(cache, path.join(root, '.fufumidi-update-test', 'backup')))];
  fs.writeFileSync(journal, '\ufeff{"phase":"complete"}');
  assert.deepEqual(await run(), { bytes: removed.length * 4, files: removed.length, skipped: 0 });
  for (const file of removed) assert.ok(!fs.existsSync(file), file);
  for (const file of kept) assert.equal(fs.readFileSync(file, 'utf8'), 'test', file);
  assert.ok(fs.existsSync(journal));
  assert.equal((await run()).files, 0);
});

test('pre-release builds preserve the future stable package and reject untrusted input', async t => {
  const { run, put } = fixture(t);
  const stable = put('7.8.2');
  const beta = put('7.8.2-beta.1');
  for (const options of [{ version: 'bad' }, { tempDir: '..' }, { busy: () => true }]) {
    assert.equal((await run(options)).files, 0);
  }
  assert.equal((await run({ version: '7.8.2-rc.1' })).files, 1);
  assert.ok(fs.existsSync(stable));
  assert.ok(!fs.existsSync(beta));
});

test('updater lock, startup handshake, live worker and unfinished recovery block cleanup', async t => {
  const { run, put, journal } = fixture(t);
  const old = put('7.8.1');
  const release = transaction.acquire();
  try { assert.equal((await run()).files, 0); }
  finally { release(); }
  for (const key of ['FUFUMIDI_UPDATE_WORK', 'FUFUMIDI_UPDATE_TOKEN']) {
    process.env[key] = 'active';
    assert.equal((await run()).files, 0);
    delete process.env[key];
  }
  for (const phase of ['waiting', 'replacing', 'verifying', 'rollbackFailed', 'unknown']) {
    fs.writeFileSync(journal, JSON.stringify({ phase }));
    assert.equal((await run()).files, 0);
  }
  fs.writeFileSync(journal, JSON.stringify({ phase: 'complete', runnerPid: process.pid }));
  assert.equal((await run()).files, 0);
  fs.writeFileSync(journal, '{');
  assert.equal((await run()).files, 0);
  assert.ok(fs.existsSync(old));
  fs.writeFileSync(journal, '{"phase":"rolledBack"}');
  assert.equal((await run()).files, 1);
});

test('update cache refuses linked parents, version folders and hard links', async t => {
  const { root, run, put, cache } = fixture(t);
  const external = path.join(root, 'elsewhere');
  fs.mkdirSync(external);
  const file = path.join(external, transaction.FILE);
  fs.writeFileSync(file, 'keep');
  const hard = put('7.7.0', 'other');
  fs.linkSync(file, path.join(path.dirname(hard), transaction.FILE));
  fs.symlinkSync(external, path.join(cache, '7.7.1'), 'junction');
  assert.equal((await run()).files, 0);
  fs.renameSync(cache, cache + '-hold');
  fs.symlinkSync(cache + '-hold', cache, 'junction');
  const linked = put('7.8.0');
  assert.equal((await run()).files, 0);
  assert.ok(fs.existsSync(linked));
  assert.equal(fs.readFileSync(file, 'utf8'), 'keep');
});

test('cleanup yields to a new task and releases its lock', async t => {
  const { run, put } = fixture(t);
  const file = put('7.8.1');
  let checks = 0;
  assert.equal((await run({ busy: () => ++checks === 3 })).files, 0);
  assert.ok(fs.existsSync(file));
  assert.equal((await run()).files, 1);
});

test('a file changed after inspection is not removed', async t => {
  const { run, put } = fixture(t);
  const file = put('7.8.1');
  let checks = 0;
  const busy = () => {
    if (++checks === 3) fs.appendFileSync(file, '-changed');
    return false;
  };
  assert.equal((await run({ busy })).files, 0);
  assert.equal(fs.readFileSync(file, 'utf8'), 'test-changed');
});
