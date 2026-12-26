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
  t.after(() => fs.promises.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 }));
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
  const database = path.join(opts.dataRoot, '曲库 示例.sqlite');
  fs.writeFileSync(database, 'original contents');
  const state = Transaction.prepare({ ...opts, archive: zipPath, database });
  fs.writeFileSync(path.join(state.work, 'database.sha256'), Transaction.hashFile(database));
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
  assert.equal(fs.readFileSync(database + '.' + state.token + '.backup', 'utf8'), 'original contents');
  fs.writeFileSync(database, 'failed migration');
  const recovered = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', script, '-Recover'], { cwd: state.work, timeout: 30000, windowsHide: true, encoding: 'utf8' });
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.equal(fs.readFileSync(database, 'utf8'), 'original contents');
  assert.equal(fs.readFileSync(database + '.' + state.token + '.backup.failed', 'utf8'), 'failed migration');
  assert.equal(fs.readFileSync(path.join(opts.root, 'resources/app.asar'), 'utf8'), 'before archive');
  assert.equal(fs.readFileSync(path.join(opts.dataRoot, 'models.marker'), 'utf8'), 'keep');
});

test('database receipt covers final queued writes and commit gates persistence', async (t) => {
  const { createDbService } = require('../main/db');
  const { root, dataRoot } = fixture(t);
  const work = fs.mkdtempSync(path.join(root, '.fufumidi-update-'));
  const open = () => createDbService({ app: { getPath: () => dataRoot }, path, fs });
  const old = open();
  const { dbPath, mode } = await old.status();
  assert.equal(mode, 'sqlite');
  await old.songPut({ id: '1', name: '旧曲' });
  old.expectUpdateExit(work);
  const write = old.playlistPut({ id: 'mix', name: 'list', songIds: ['1'] });
  await old.close();
  await write;
  const digest = fs.readFileSync(path.join(work, 'database.sha256'), 'utf8');
  assert.equal(Transaction.hashFile(dbPath), digest);

  process.env.FUFUMIDI_UPDATE_TOKEN = 'test';
  t.after(() => { delete process.env.FUFUMIDI_UPDATE_TOKEN; });
  const pending = open();
  await assert.rejects(pending.verifyUpdateDatabase(dbPath, 'wrong'), /identity mismatch/);
  await assert.rejects(pending.verifyUpdateDatabase(dbPath + '.other', digest), /identity mismatch/);
  await pending.verifyUpdateDatabase(dbPath, digest);
  assert.deepEqual((await pending.playlistsAll())[0].songIds, ['1']);
  await pending.songDelete('1');
  await pending.close();
  assert.equal(Transaction.hashFile(dbPath), digest);
  const next = open();
  await next.verifyUpdateDatabase(dbPath, digest);
  assert.equal((await next.songsAll())[0].name, '旧曲');
  await next.songPut({ id: '2', name: 'new' });
  const ack = Transaction.acknowledge({ work, token: 'test', db: next });
  assert.equal(fs.readFileSync(path.join(work, 'ready'), 'utf8'), 'test');
  fs.writeFileSync(path.join(root, '.fufumidi-update-result.json'), JSON.stringify({ work, phase: 'complete' }));
  await ack;
  await next.close();
  const reopened = open();
  assert.equal((await reopened.songsAll()).length, 2);
  await reopened.close();
});

test('schema loss cannot be hidden by automatically creating empty tables', async (t) => {
  const { createDbService } = require('../main/db');
  const { dataRoot } = fixture(t);
  const SQL = await require('sql.js')();
  const invalid = new SQL.Database();
  invalid.run('CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT)');
  const file = path.join(dataRoot, 'fufumidi', 'fufumidi.sqlite');
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, invalid.export());
  invalid.close();
  process.env.FUFUMIDI_UPDATE_TOKEN = 'test';
  t.after(() => { delete process.env.FUFUMIDI_UPDATE_TOKEN; });
  const pending = createDbService({ app: { getPath: () => dataRoot }, path, fs });
  const digest = Transaction.hashFile(file);
  await assert.rejects(pending.verifyUpdateDatabase(file, digest), /no such table/);
  await pending.close();
  assert.equal(Transaction.hashFile(file), digest);
});

test('acknowledgement survives replacement races and ignores completion of another transaction', async t => {
  const { root } = fixture(t);
  const work = fs.mkdtempSync(path.join(root, '.fufumidi-update-'));
  const result = path.join(root, '.fufumidi-update-result.json');
  const read = fs.readFileSync;
  let commits = 0;
  const pending = ['ENOENT', 'EBUSY', 'EPERM', 'EACCES', 'other', 'verifying', 'complete'];
  t.mock.method(fs, 'readFileSync', function (file, ...args) {
    if (file !== result) return read.call(this, file, ...args);
    const step = pending.shift();
    if (step.startsWith('E')) throw Object.assign(new Error(step), { code: step });
    if (step === 'other') return JSON.stringify({ work: work + '-old', phase: 'complete' });
    return '\uFEFF' + JSON.stringify({ work, phase: step });
  });
  await Transaction.acknowledge({ work, token: 'sample', db: { commitUpdate() { commits++; } } });
  assert.equal(commits, 1);
  assert.deepEqual(pending, []);
});

test('acknowledgement never commits on rollback or an invalid result', async t => {
  const { root } = fixture(t);
  for (const phase of ['rolledBack', 'rollbackFailed', 'invalid']) {
    const work = fs.mkdtempSync(path.join(root, '.fufumidi-update-'));
    fs.writeFileSync(path.join(root, '.fufumidi-update-result.json'),
      phase === 'invalid' ? '{' : JSON.stringify({ work, phase }));
    await assert.rejects(Transaction.acknowledge({ work, token: 'sample', db: {
      commitUpdate() { assert.fail('unexpected database commit'); },
    } }), phase === 'invalid' ? SyntaxError : new RegExp(phase));
  }
});

test('Windows differential commits only after a real Electron process opens the same SQLite library',
  { skip: process.platform !== 'win32', timeout: 60000 }, async (t) => {
    const { root, dataRoot, version } = fixture(t);
    const { createDbService } = require('../main/db');
    const { spawnSync } = require('node:child_process');
    const electron = require('electron');
    fs.cpSync(path.dirname(electron), root, { recursive: true });
    fs.copyFileSync(path.join(root, 'electron.exe'), path.join(root, 'FuFumidi.exe'));
    const old = createDbService({ app: { getPath: () => dataRoot }, path, fs });
    await old.songPut({ id: 'song', name: 'test' });
    const database = (await old.status()).dbPath;
    const appDir = path.join(root, 'source');
    fs.mkdirSync(appDir);
    fs.writeFileSync(path.join(appDir, 'runtime-requirements.json'), fs.readFileSync(path.join(__dirname, '../runtime-requirements.json')));
    fs.mkdirSync(path.join(root, 'resources', 'python'), { recursive: true });
    fs.writeFileSync(path.join(root, 'resources', 'python', 'python.exe'), 'stub');
    fs.writeFileSync(path.join(root, 'resources', 'python', 'python312.dll'), 'stub');
    fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({ name: 'update-test', version, main: 'index.js' }));
    fs.writeFileSync(path.join(appDir, 'index.js'), [
      "const { app } = require('electron');",
      "const fs = require('fs'), path = require('path');",
      "const dataRoot = " + JSON.stringify(dataRoot) + ";",
      "app.setPath('userData', dataRoot);",
      "app.whenReady().then(async () => {",
      "  const tx = require(" + JSON.stringify(require.resolve('../main/update-transaction')) + ");",
      "  const db = require(" + JSON.stringify(require.resolve('../main/db')) + ").createDbService({ app, path, fs });",
      "  const startup = await tx.verifyStartup({ app, dataRoot, db });",
      "  if ((await db.songsAll())[0].id !== 'song') throw new Error('Library mismatch');",
      "  await tx.acknowledge({ ...startup, db });",
      "  await db.close();",
      "  fs.writeFileSync(path.join(dataRoot, 'verified'), 'ok');",
      "  app.exit(0);",
      "}).catch(e => { fs.writeFileSync(path.join(dataRoot, 'error'), e.stack); app.exit(1); });",
    ].join('\n'));
    const target = path.join(root, 'new.asar');
    await require('@electron/asar').createPackage(appDir, target);
    const baseVersion = '6.8.0-beta.1';
    const unchanged = { 'FuFumidi.exe': Transaction.hashFile(path.join(root, 'FuFumidi.exe')) };
    const zip = archive(root, {
      [Transaction.DELTA_INDEX]: JSON.stringify({ baseVersion, version, unchanged }),
      'resources/app.asar': fs.readFileSync(target),
    });
    const state = Transaction.prepare({ root, dataRoot, version, database, previousDbMode: 'sqlite', baseVersion, archive: zip });
    old.expectUpdateExit(state.work);
    await old.close();
    fs.writeFileSync(path.join(state.work, 'transaction.json'), JSON.stringify({ ...state, pid: 2147483647 }));
    const script = path.join(state.work, 'apply.ps1');
    fs.copyFileSync(path.join(__dirname, '../main/update-transaction.ps1'), script);
    const ps = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const result = spawnSync(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
      { cwd: state.work, timeout: 35000, windowsHide: true, stdio: 'ignore' });
    const failure = path.join(dataRoot, 'error');
    assert.equal(result.status, 0, fs.existsSync(failure) ? fs.readFileSync(failure, 'utf8')
      : fs.readFileSync(path.join(root, '.fufumidi-update-result.json'), 'utf8'));
    const verified = path.join(dataRoot, 'verified');
    // A successful worker exit precedes the app's final read and SQLite close.
    // Surface the actual child error even if it arrives after the worker exits.
    const deadline = Date.now() + 20000;
    while (!fs.existsSync(verified) && !fs.existsSync(failure) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (fs.existsSync(failure)) assert.fail(fs.readFileSync(failure, 'utf8'));
    assert.ok(fs.existsSync(verified), 'Electron did not finish the acknowledgement and library close');
    assert.equal(fs.readFileSync(verified, 'utf8'), 'ok');
    assert.equal(fs.existsSync(database + '.' + state.token + '.backup'), false);
    assert.equal(Transaction.hashFile(path.join(root, 'resources/app.asar')), Transaction.hashFile(target));
  });

test('Windows package selection pairs manifests and uses only the actual baseline', () => {
  const assets = [
    'FuFumidi.Update.zip', 'update-transaction-manifest.json',
    'FuFumidi.Update.from-6.7.16.zip', 'update-transaction-from-6.7.16.json',
  ].map(name => ({ name, browser_download_url: 'https://example.invalid/' + name }));
  const select = (list, current = '6.7.16') => Transaction.packagesFor(list, current, 'win32', 'x64');
  assert.deepEqual(select(assets).map(pkg => pkg.file), [assets[2].name, assets[0].name]);
  assert.equal(select(assets, '6.7.15')[0].file, assets[0].name);
  assert.equal(select(assets.slice(0, 3))[0].file, assets[0].name);
  assert.deepEqual(select(assets.slice(0, 1)), []);
  assert.deepEqual(Transaction.packagesFor(assets, '6.7.16', 'win32', 'arm64'), []);
  assert.deepEqual(Transaction.packagesFor(assets, '6.7.16', 'linux', 'x64'), []);
});

test('restart scripts only read approved path and startup options, even on recovery', () => {
  const env = {
    FUFUMIDI_E2E_DATA_ROOT: "D:\\曲库's\\分组",
    FUFUMIDI_PLUGIN_DIRS: 'plugins;external',
    FUFUMIDI_AI_CMD: 'private-command',
    FUFUMIDI_UPDATE_TOKEN: 'old-session',
    FUFUMIDI_FUTURE_OPTION: 'unknown',
    get FUFUMIDI_AI_API_KEY() { throw new Error('must never be accessed'); },
  };
  for (const recover of [true, false]) {
    const entry = Transaction.workerEntry("D:\\work's\\apply.ps1", recover, env);
    assert.ok(entry.startsWith('\uFEFF'));
    assert.ok(entry.includes("$env:FUFUMIDI_E2E_DATA_ROOT = 'D:\\曲库''s\\分组'"));
    assert.ok(entry.includes("$env:FUFUMIDI_PLUGIN_DIRS = 'plugins;external'"));
    assert.equal(entry.includes('-Recover -ParentPid'), recover);
    assert.doesNotMatch(entry, /private-command|old-session|unknown|FUFUMIDI_AI_|TOKEN/);
    assert.ok(entry.includes("& 'D:\\work''s\\apply.ps1'"));
  }
});

test('WMI worker uses -Command; -ExecutionPolicy on that line exits before the engine starts', () => {
  const entryPath = "D:\\work's\\worker-entry.ps1";
  const args = Transaction.workerArgs(entryPath);
  assert.deepEqual(args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-Command']);
  assert.equal(args.includes('-ExecutionPolicy'), false);
  assert.equal(args.includes('-File'), false);
  assert.equal(args[3], "& 'D:\\work''s\\worker-entry.ps1'");

  const entry = Transaction.workerEntry("D:\\work's\\apply.ps1", false, {});
  assert.ok(entry.includes('Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass'));
  assert.ok(entry.indexOf('Set-ExecutionPolicy') < entry.indexOf("& 'D:\\work''s\\apply.ps1'"));
});

test('rollback budget includes database backup and restore copies on a shared drive', t => {
  const opts = fixture(t);
  const database = path.join(opts.dataRoot, 'library.sqlite');
  fs.writeFileSync(database, Buffer.alloc(1024));
  const zip = archive(opts.root, { 'FuFumidi.exe': 'new', 'resources/app.asar': 'new' });
  const base = Transaction.prepare({ ...opts, archive: zip });
  const expected = base.stagingBytes + 2048;
  t.mock.method(fs, 'statfsSync', () => ({ bavail: expected - 1, bsize: 1 }));
  assert.throws(() => Transaction.prepare({ ...opts, database, archive: zip }),
    { code: 'ENOSPC', required: expected });
  assert.equal(fs.statSync(database).size, 1024);
});

test('a full library drive fails before staging even with room on the program drive', t => {
  const opts = fixture(t);
  const database = path.join(opts.dataRoot, 'fufumidi.sqlite');
  fs.writeFileSync(database, Buffer.alloc(4096));
  const zip = archive(opts.root, { 'FuFumidi.exe': 'new', 'resources/app.asar': 'new' });
  const stat = fs.statSync;
  t.mock.method(fs, 'statSync', (file, ...args) => {
    const value = stat(file, ...args);
    if (file === database) value.dev += 1;
    return value;
  });
  t.mock.method(fs, 'statfsSync', dir => ({ bavail: dir === opts.dataRoot ? 1 : 1e9, bsize: 4096 }));
  assert.throws(() => Transaction.prepare({ ...opts, database, archive: zip }),
    { code: 'ENOSPC', volume: 'library', required: 32 * 1024 * 1024 + 8192 });
  assert.equal(fs.readdirSync(opts.root).some(name => name.startsWith('.fufumidi-update-')), false);
  assert.equal(fs.statSync(database).size, 4096);
});

test('low disk space aborts before staging or modifying the old program', (t) => {
  const opts = fixture(t);
  const zip = archive(opts.root, { 'FuFumidi.exe': 'new', 'resources/app.asar': 'new' });
  t.mock.method(fs, 'statfsSync', () => ({ bavail: 0, bsize: 4096 }));
  assert.throws(() => Transaction.prepare({ ...opts, archive: zip }), { code: 'ENOSPC' });
  assert.equal(fs.readdirSync(opts.root).some(name => name.startsWith('.fufumidi-update-')), false);
  assert.equal(fs.readFileSync(path.join(opts.root, 'FuFumidi.exe'), 'utf8'), 'before exe');
});

test('hotpatch IPC cannot mutate program files while the updater owns them', async (t) => {
  const { root, dataRoot } = fixture(t);
  const handlers = {};
  require('../main/hotpatch').registerHotpatchIpc({
    ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
    BrowserWindow: { getAllWindows: () => [] },
    targetRoot: root, stateRoot: dataRoot, appVersion: '6.8.0', autoCheck: false,
  });
  const release = Transaction.acquire();
  try {
    assert.equal((await handlers['hotpatch:check']()).code, 'BUSY');
    assert.equal((await handlers['hotpatch:rollback']()).code, 'BUSY');
  } finally { release(); }
  const rollback = handlers['hotpatch:rollback']();
  assert.equal(Transaction.acquire(), null);
  await rollback;
  const next = Transaction.acquire();
  assert.equal(typeof next, 'function');
  release();
  assert.equal(Transaction.acquire(), null);
  next();
});

test('Windows rejects a modified stage or changed base after preparation',
  { skip: process.platform !== 'win32' }, t => {
    const { spawnSync } = require('node:child_process');
    for (const change of ['stage', 'base']) {
      const opts = fixture(t);
      const exe = 'FuFumidi.exe';
      fs.copyFileSync(path.join(process.env.SystemRoot, 'System32/where.exe'), path.join(opts.root, exe));
      const baseVersion = '6.7.16';
      fs.writeFileSync(path.join(opts.root, 'version'), 'original');
      const unchanged = { [exe]: Transaction.hashFile(path.join(opts.root, exe)),
        version: Transaction.hashFile(path.join(opts.root, 'version')) };
      const zip = archive(opts.root, {
        [Transaction.DELTA_INDEX]: JSON.stringify({ baseVersion, version: opts.version, unchanged }),
        'resources/app.asar': 'next',
      });
      const state = Transaction.prepare({ ...opts, archive: zip, baseVersion });
      fs.writeFileSync(path.join(state.work, 'transaction.json'), JSON.stringify({ ...state, pid: 2147483647 }));
      const script = path.join(state.work, 'apply.ps1');
      fs.copyFileSync(path.join(__dirname, '../main/update-transaction.ps1'), script);
      const file = change === 'stage' ? path.join(state.work, 'stage/resources/app.asar') : path.join(opts.root, 'version');
      fs.writeFileSync(file, 'modified');
      const ps = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
      const result = spawnSync(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
        { cwd: state.work, timeout: 30000, windowsHide: true, encoding: 'utf8' });
      assert.equal(result.status, 1, result.stderr);
      const record = JSON.parse(fs.readFileSync(path.join(opts.root, '.fufumidi-update-result.json'), 'utf8').replace(/^\uFEFF/, ''));
      assert.equal(record.phase, 'rolledBack');
      assert.match(record.detail, /checksum mismatch/);
      assert.equal(fs.readFileSync(path.join(opts.root, 'resources/app.asar'), 'utf8'), 'before archive');
    }
  });

test('differential update rejects malformed, missing and truncated archives before staging', (t) => {
  const opts = fixture(t);
  const baseVersion = '6.7.16';
  const exe = path.join(opts.root, 'FuFumidi.exe');
  const unchanged = { 'FuFumidi.exe': Transaction.hashFile(exe) };
  const full = archive(opts.root, { 'FuFumidi.exe': 'after exe', 'resources/app.asar': 'after archive' });
  assert.throws(() => Transaction.prepare({ ...opts, archive: full, baseVersion }), /Invalid update package type/);
  const malformed = archive(opts.root, { [Transaction.DELTA_INDEX]: '{broken', 'resources/app.asar': 'after' });
  assert.throws(() => Transaction.prepare({ ...opts, archive: malformed, baseVersion }));
  const missingRequired = archive(opts.root, { [Transaction.DELTA_INDEX]: JSON.stringify({ baseVersion, version: opts.version, unchanged }) });
  assert.throws(() => Transaction.prepare({ ...opts, archive: missingRequired, baseVersion }), /Missing update entry: resources\/app.asar/);
  const missingBase = archive(opts.root, {
    [Transaction.DELTA_INDEX]: JSON.stringify({ baseVersion, version: opts.version, unchanged: { 'FuFumidi.exe': unchanged['FuFumidi.exe'], 'locales/en-US.pak': '0'.repeat(64) } }),
    'resources/app.asar': 'after',
  });
  assert.throws(() => Transaction.prepare({ ...opts, archive: missingBase, baseVersion }), /ENOENT/);
  const good = archive(opts.root, {
    [Transaction.DELTA_INDEX]: JSON.stringify({ baseVersion, version: opts.version, unchanged }),
    'resources/app.asar': 'after',
  });
  const bytes = fs.readFileSync(good);
  const truncated = path.join(opts.root, 'truncated.zip');
  fs.writeFileSync(truncated, bytes.subarray(0, Math.floor(bytes.length / 2)));
  assert.throws(() => Transaction.prepare({ ...opts, archive: truncated, baseVersion }));
  assert.equal(fs.readFileSync(exe, 'utf8'), 'before exe');
  assert.equal(fs.readFileSync(path.join(opts.root, 'resources/app.asar'), 'utf8'), 'before archive');
  assert.equal(fs.readdirSync(opts.root).filter((name) => name.startsWith('.fufumidi-update-')).length, 0);
});

test('build-update-transaction emits a real diff bundle that prepare accepts against the base', async (t) => {
  const { spawnSync } = require('node:child_process');
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-bundle-test-'));
  t.after(() => fs.promises.rm(outer, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 }));
  const root = path.join(outer, 'root');
  const baseRoot = path.join(outer, 'base');
  const dataRoot = path.join(root, 'FuFumidiData');
  fs.mkdirSync(dataRoot, { recursive: true });
  fs.mkdirSync(path.join(root, 'resources', 'python'), { recursive: true });
  fs.writeFileSync(path.join(root, 'FuFumidi.exe'), 'same launcher');
  fs.writeFileSync(path.join(root, 'resources', 'python', 'python.exe'), 'stub');
  fs.writeFileSync(path.join(root, 'resources', 'python', 'python312.dll'), 'stub');
  const appDir = path.join(outer, 'app');
  fs.mkdirSync(appDir);
  fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({ name: 'bundle-test', version: '7.0.0' }));
  fs.copyFileSync(path.join(__dirname, '../runtime-requirements.json'), path.join(appDir, 'runtime-requirements.json'));
  await require('@electron/asar').createPackage(appDir, path.join(root, 'resources', 'app.asar'));
  fs.mkdirSync(path.join(baseRoot, 'resources'), { recursive: true });
  fs.writeFileSync(path.join(baseRoot, 'FuFumidi.exe'), 'same launcher');
  fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({name:'bundle-test',version:'6.7.16'}));
  await require('@electron/asar').createPackage(appDir, path.join(baseRoot, 'resources', 'app.asar'));
  const out = path.join(outer, 'bundle');
  const env = { ...process.env, FUFUMIDI_UPDATE_KEY: '' };
  const built = spawnSync(process.execPath, [path.join(__dirname, '../scripts/build-update-transaction.cjs'),
    root, out, '7.0.0', '6.7.16=' + baseRoot], { encoding: 'utf8', env });
  assert.equal(built.status, 0, built.stderr || built.stdout);
  const delta = path.join(out, 'FuFumidi.Update.from-6.7.16.zip');
  assert.equal(fs.existsSync(path.join(out, 'FuFumidi.Update.zip')), true);
  assert.equal(fs.existsSync(delta), true);
  const zip = new AdmZip(delta);
  assert.deepEqual(zip.getEntries().map((entry) => entry.entryName).sort(), [Transaction.DELTA_INDEX, 'resources/app.asar']);
  const index = JSON.parse(zip.readAsText(Transaction.DELTA_INDEX));
  assert.equal(index.baseVersion, '6.7.16');
  assert.equal(index.version, '7.0.0');
  assert.deepEqual(Object.keys(index.unchanged), ['FuFumidi.exe']);
  const state = Transaction.prepare({ root, dataRoot, version: '7.0.0', previousDbMode: 'sqlite',
    database: path.join(dataRoot, 'library.sqlite'), baseVersion: '6.7.16', archive: delta });
  assert.deepEqual(state.files, ['resources/app.asar']);
  assert.equal(state.hashes['FuFumidi.exe'], Transaction.hashFile(path.join(root, 'FuFumidi.exe')));
  assert.equal(fs.readFileSync(path.join(root, 'FuFumidi.exe'), 'utf8'), 'same launcher');
});

test('update packager refuses a root whose asar or Python runtime misses the runtime gate', async (t) => {
  const { spawnSync } = require('node:child_process');
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-runtime-build-test-'));
  t.after(() => fs.promises.rm(outer, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 }));
  const root = path.join(outer, 'root');
  const out = path.join(outer, 'out');
  const appDir = path.join(outer, 'app');
  fs.mkdirSync(path.join(root, 'resources', 'python'), { recursive: true });
  fs.mkdirSync(appDir, { recursive: true });
  fs.writeFileSync(path.join(root, 'FuFumidi.exe'), 'exe');
  fs.writeFileSync(path.join(root, 'resources', 'python', 'python.exe'), 'stub');
  fs.writeFileSync(path.join(root, 'resources', 'python', 'python312.dll'), 'stub');
  fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({ name: 'runtime-build-test', version: '7.0.0' }));
  const asarPath = path.join(root, 'resources', 'app.asar');
  const run = () => spawnSync(process.execPath, [path.join(__dirname, '../scripts/build-update-transaction.cjs'), root, out, '7.0.0'], { encoding: 'utf8', env: { ...process.env, FUFUMIDI_UPDATE_KEY: '' } });
  await require('@electron/asar').createPackage(appDir, asarPath);
  let result = run();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr || result.stdout, /app\.asar is missing runtime-requirements\.json/);
  fs.copyFileSync(path.join(__dirname, '../runtime-requirements.json'), path.join(appDir, 'runtime-requirements.json'));
  await require('@electron/asar').createPackage(appDir, asarPath);
  fs.rmSync(path.join(root, 'resources', 'python', 'python312.dll'));
  result = run();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr || result.stdout, /Unpacked Python runtime does not match runtime-requirements\.json/);
});

test('bundle preflight rejects wrong source and base versions before replacing a previous archive',async t=>{
  const {spawnSync}=require('node:child_process');
  const outer=fs.mkdtempSync(path.join(os.tmpdir(),'fu-preflight-'));
  t.after(()=>fs.promises.rm(outer,{recursive:true,force:true,maxRetries:5}));
  const root=path.join(outer,'new'),base=path.join(outer,'base'),output=path.join(outer,'out');
  fs.mkdirSync(output);
  const previous=path.join(output,'FuFumidi.Update.zip');
  fs.writeFileSync(previous,'prior');
  const requirements=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../runtime-requirements.json'),'utf8'));
  async function make(dir,version,req) {
    const src=path.join(dir,'content');
    fs.mkdirSync(src,{recursive:true});
    fs.mkdirSync(path.join(dir,'resources/python'),{recursive:true});
    fs.writeFileSync(path.join(dir,'FuFumidi.exe'),'fixture');
    for (const file of ['python.exe',requirements.python.dll]) fs.writeFileSync(path.join(dir,'resources/python',file),'fixture');
    fs.writeFileSync(path.join(src,'package.json'),JSON.stringify({name:'fixture',version}));
    fs.writeFileSync(path.join(src,'runtime-requirements.json'),JSON.stringify(req));
    await require('@electron/asar').createPackage(src,path.join(dir,'resources/app.asar'));
  }
  const refuses=(version,bases,reason)=>{
    const result=spawnSync(process.execPath,[path.resolve(__dirname,'../scripts/build-update-transaction.cjs'),
      root,output,version,...bases.map(v=>v+'='+base)],{encoding:'utf8',env:{...process.env,FUFUMIDI_UPDATE_KEY:''}});
    assert.notEqual(result.status,0);
    assert.match(result.stderr,reason);
    assert.equal(fs.readFileSync(previous,'utf8'),'prior');
  };
  await make(root,'7.1.0',requirements);
  await make(base,'7.0.0',requirements);
  refuses('7.1.1',[],/version does not match/);
  refuses('7.1.0',['6.8.0'],/version does not match/);
  refuses('7.1.0',['7.0.0','7.0.0'],/unique, older/);
  refuses('7.1.0',['7.1.0'],/unique, older/);
  await make(root,'7.1.0',{...requirements,runtimeApi:2});
  refuses('7.1.0',[],/differs from the current build/);
});
