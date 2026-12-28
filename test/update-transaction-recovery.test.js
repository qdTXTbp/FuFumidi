'use strict';

// Independent recovery-matrix coverage for validation checklist line 26 (update transaction).
// Checklist line 80 (export manifest backup) is reviewed separately in the report.
// All filesystem state is under os.tmpdir().
// Run on Windows with ELECTRON_RUN_AS_NODE unset, for example:
//   env -u ELECTRON_RUN_AS_NODE node --test test/update-transaction-recovery.test.js

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const AdmZip = require('adm-zip');
const Transaction = require('../main/update-transaction');

const WIN = process.platform === 'win32';
const SYSTEM_ROOT = process.env.SystemRoot || 'C:\\Windows';
const POWERSHELL = path.join(SYSTEM_ROOT, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const WHERE_EXE = path.join(SYSTEM_ROOT, 'System32', 'where.exe');
const PRODUCTION_SCRIPT = path.join(__dirname, '../main/update-transaction.ps1');
const FAKE_OLD_PID = 2147483647;

function sleep(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (typeof timer.unref === 'function') timer.unref();
  });
}

function childEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  delete env.FUFUMIDI_UPDATE_WORK;
  delete env.FUFUMIDI_UPDATE_TOKEN;
  return env;
}

function psQuote(value) {
  return "'" + String(value).replace(/'/g, "''") + "'";
}

function snapshotTree(root) {
  const out = Object.create(null);
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isFile()) out[path.relative(root, full).replace(/\\/g, '/')] = Transaction.hashFile(full);
      else if (entry.isDirectory()) walk(full);
    }
  })(root);
  return out;
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-recovery-'));
  const dataRoot = path.join(root, 'FuFumidiData');
  const cleanup = [];
  t.after(async () => {
    for (const fn of cleanup.reverse()) { try { await fn(); } catch (_) { /* best-effort cleanup */ } }
    await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 30, retryDelay: 150 });
  });
  const dirs = [
    path.join(root, 'resources', 'python'), path.join(root, 'locales'), path.join(dataRoot, 'projects'),
    path.join(dataRoot, 'library'), path.join(dataRoot, 'models', 'voice'), path.join(dataRoot, 'plugins', 'sample'),
    path.join(dataRoot, 'fufumidi'),
  ];
  for (const dir of dirs) fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(WHERE_EXE, path.join(root, 'FuFumidi.exe'));
  fs.writeFileSync(path.join(root, 'resources/app.asar'), 'old archive');
  fs.writeFileSync(path.join(root, 'resources/python/python.exe'), 'stub python');
  fs.writeFileSync(path.join(root, 'resources/python/python312.dll'), 'stub python dll');
  fs.writeFileSync(path.join(root, 'locales/en-US.pak'), 'old locale');
  fs.writeFileSync(path.join(root, 'version'), '6.7.16');
  fs.writeFileSync(path.join(dataRoot, 'projects', 'nocturne.mid'), 'user project bytes');
  fs.writeFileSync(path.join(dataRoot, 'projects', '演奏草稿.json'), JSON.stringify({ name: 'user project', tracks: [1, 2, 3] }));
  fs.writeFileSync(path.join(dataRoot, 'library', 'library.json'), JSON.stringify({ songs: ['user-song'], playlists: ['user-list'] }));
  fs.writeFileSync(path.join(dataRoot, 'models', 'voice', 'model.bin'), Buffer.alloc(32768, 0x5a));
  fs.writeFileSync(path.join(dataRoot, 'plugins', 'sample', 'plugin.json'), JSON.stringify({ id: 'sample', enabled: true }));
  fs.writeFileSync(path.join(dataRoot, 'plugins', 'sample', 'index.js'), 'module.exports = { name: "user plugin" };');
  const database = path.join(dataRoot, 'fufumidi', 'fufumidi.sqlite');
  fs.writeFileSync(database, Buffer.from('old library bytes 曲库 fixture \x00\x01\x02', 'utf8'));
  const ctx = { root, dataRoot, database, version: '6.8.0', cleanup };
  ctx.expected = {
    exe: fs.readFileSync(path.join(root, 'FuFumidi.exe')),
    archive: fs.readFileSync(path.join(root, 'resources/app.asar')),
    locale: fs.readFileSync(path.join(root, 'locales/en-US.pak')),
    database: fs.readFileSync(database),
    user: snapshotTree(dataRoot),
  };
  return ctx;
}

function userFilesUnchanged(ctx, skip = []) {
  const now = snapshotTree(ctx.dataRoot);
  for (const [relative, digest] of Object.entries(ctx.expected.user)) {
    if (skip.includes(relative)) continue;
    assert.equal(now[relative], digest, 'user data must remain byte-identical: ' + relative);
  }
}

function oldPrograms(ctx) {
  assert.deepEqual(fs.readFileSync(path.join(ctx.root, 'FuFumidi.exe')), ctx.expected.exe, 'old FuFumidi.exe must be restored');
  assert.deepEqual(fs.readFileSync(path.join(ctx.root, 'resources/app.asar')), ctx.expected.archive, 'old app.asar must be restored');
  assert.deepEqual(fs.readFileSync(path.join(ctx.root, 'locales/en-US.pak')), ctx.expected.locale, 'old locale must be restored');
}

function updateEntries(extra = {}) {
  return {
    'FuFumidi.exe': 'new exe',
    'resources/app.asar': 'new archive',
    'locales/en-US.pak': 'new locale',
    ...extra,
  };
}

let archiveSequence = 0;
function makeArchive(root, entries) {
  const zip = new AdmZip();
  for (const [name, value] of Object.entries(entries)) zip.addFile(name, Buffer.isBuffer(value) ? value : Buffer.from(value));
  const file = path.join(root, '.recovery-fixture-' + (++archiveSequence) + '.zip');
  zip.writeZip(file);
  return file;
}

function prepareState(ctx, entries, opts = {}) {
  const archive = makeArchive(ctx.root, entries);
  const state = Transaction.prepare({
    root: ctx.root, dataRoot: ctx.dataRoot, version: ctx.version, database: ctx.database,
    previousDbMode: 'sqlite', archive, ...opts,
  });
  if (state.database) {
    fs.writeFileSync(path.join(state.work, 'database.sha256'), Transaction.hashFile(state.database));
  }
  fs.writeFileSync(path.join(state.work, 'transaction.json'), JSON.stringify({ ...state, pid: FAKE_OLD_PID }));
  return state;
}

function installScript(state, transform) {
  let script = fs.readFileSync(PRODUCTION_SCRIPT, 'utf8');
  if (transform) {
    const changed = transform(script);
    assert.notEqual(changed, script, 'test-only script instrumentation must apply');
    script = changed;
  }
  const file = path.join(state.work, 'apply.ps1');
  fs.writeFileSync(file, script, 'utf8');
  return file;
}

function runApply(state, script, timeout = 30000) {
  return spawnSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
    { cwd: state.work, timeout, windowsHide: true, encoding: 'utf8', env: childEnv() });
}

function runRecover(state, script, timeout = 30000) {
  return spawnSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Recover'],
    { cwd: state.work, timeout, windowsHide: true, encoding: 'utf8', env: childEnv() });
}

function record(ctx) {
  return JSON.parse(fs.readFileSync(path.join(ctx.root, '.fufumidi-update-result.json'), 'utf8').replace(/^\uFEFF/, ''));
}

function startApply(ctx, state, script) {
  const child = spawn(POWERSHELL, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
    { cwd: state.work, windowsHide: true, stdio: 'ignore', env: childEnv() });
  const exit = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  ctx.cleanup.push(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await Promise.race([exit, sleep(3000)]);
    }
  });
  return { child, exit };
}

async function waitFor(predicate, { timeout = 15000, interval = 20, child = null, label = 'condition' } = {}) {
  const started = Date.now();
  for (;;) {
    let value = false;
    try { value = await predicate(); } catch (_) { value = false; }
    if (value) return value;
    if (child && child.exitCode !== null) throw new Error('process exited early while waiting for ' + label);
    if (Date.now() - started > timeout) throw new Error('timed out waiting for ' + label);
    await sleep(interval);
  }
}

// Test-only pause points injected into a copy of update-transaction.ps1 under
// the temporary work directory. The production script in main/** is never edited.
function pauseAfterReplacing(source) {
  return source.replace(/(Write-Result 'replacing'[ \t]*\r?\n)/, (match) => match +
    "    [IO.File]::WriteAllText((Join-Path $PSScriptRoot 'test.pause'), 'paused')\r\n" +
    "    while ([IO.File]::Exists((Join-Path $PSScriptRoot 'test.pause'))) { Start-Sleep -Milliseconds 25 }\r\n");
}
function pauseAfterFirstReplacement(source) {
  return source.replace(/([ \t]*\$changed\.Add\(\$file\)[ \t]*\r?\n)/, (match) => match +
    "        if (-not [IO.File]::Exists((Join-Path $PSScriptRoot 'test.after-first'))) {\r\n" +
    "            [IO.File]::WriteAllText((Join-Path $PSScriptRoot 'test.after-first'), '1')\r\n" +
    "            [IO.File]::WriteAllText((Join-Path $PSScriptRoot 'test.pause'), 'paused')\r\n" +
    "            while ([IO.File]::Exists((Join-Path $PSScriptRoot 'test.pause'))) { Start-Sleep -Milliseconds 25 }\r\n" +
    "        }\r\n");
}
function shortenStartupTimeout(source, seconds) {
  assert.ok(source.includes('AddSeconds(90)'), 'startup timeout seam must exist');
  const changed = source.replace('AddSeconds(90)', 'AddSeconds(' + seconds + ')');
  return changed === source ? source + '\r\n' : changed;
}
function testStartupTimeout(defaultSeconds) {
  const configured = Number(process.env.FUFUMIDI_RECOVERY_TIMEOUT_SECONDS);
  return Number.isFinite(configured) && configured >= 1 ? configured : defaultSeconds;
}

async function lockFile(ctx, target, share = 'Read') {
  const helperDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-recovery-lock-'));
  const ready = path.join(helperDir, 'ready');
  const release = path.join(helperDir, 'release');
  const command = [
    '$share = [System.IO.FileShare]::' + share,
    '$handle = [System.IO.File]::Open(' + psQuote(target) + ', [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, $share)',
    '[System.IO.File]::WriteAllText(' + psQuote(ready) + ", '1')",
    'while (-not [System.IO.File]::Exists(' + psQuote(release) + ')) { Start-Sleep -Milliseconds 20 }',
    '$handle.Dispose()',
  ].join('; ');
  const encoded = Buffer.from(command, 'utf16le').toString('base64');
  const child = spawn(POWERSHELL, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env: childEnv() });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const exit = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  let released = false;
  async function unlock() {
    if (released) return;
    released = true;
    try { fs.writeFileSync(release, '1'); } catch (_) { /* helper temp already gone */ }
    await Promise.race([exit, sleep(5000)]);
    if (child.exitCode === null) { child.kill(); await Promise.race([exit, sleep(3000)]); }
    await fs.promises.rm(helperDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(() => {});
  }
  ctx.cleanup.push(unlock);
  try {
    await waitFor(() => fs.existsSync(ready) || child.exitCode !== null, { timeout: 10000, label: 'file lock helper' });
  } catch (error) {
    await unlock();
    throw error;
  }
  if (!fs.existsSync(ready)) {
    await unlock();
    throw new Error('file lock helper exited before ready: ' + stderr);
  }
  return { release: unlock, child };
}

function processQuery(ctx, action) {
  const where = 'Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith(' + psQuote(ctx.root) +
    ', [System.StringComparison]::OrdinalIgnoreCase) }';
  const command = action === 'list'
    ? '@(Get-CimInstance Win32_Process | ' + where + ' | Select-Object -ExpandProperty ProcessId) -join ","'
    : 'Get-CimInstance Win32_Process | ' + where + ' | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }';
  const result = spawnSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', command],
    { windowsHide: true, encoding: 'utf8', timeout: 15000, env: childEnv() });
  if (result.status !== 0) throw new Error('process query failed: ' + (result.stderr || String(result.error)));
  return result.stdout.trim();
}

test('interrupt before replacement: recovery keeps old program, library and user data',
  { skip: !WIN }, async (t) => {
    const ctx = fixture(t);
    const state = prepareState(ctx, updateEntries());
    const script = installScript(state, pauseAfterReplacing);
    const running = startApply(ctx, state, script);
    const pause = path.join(state.work, 'test.pause');
    await waitFor(() => fs.existsSync(pause), { label: 'pre-replacement pause', child: running.child });
    assert.equal(record(ctx).phase, 'replacing');
    assert.equal(fs.existsSync(path.join(state.work, 'applied.log')), false, 'no file may be journaled yet');
    oldPrograms(ctx);
    running.child.kill();
    await running.exit;

    // It was stopped after Save-Library but before any replacement or applied.log entry.
    assert.equal(record(ctx).phase, 'replacing');
    const recovered = runRecover(state, script);
    assert.equal(recovered.status, 0, recovered.stderr || recovered.stdout);
    assert.equal(record(ctx).phase, 'rolledBack');
    assert.match(record(ctx).detail, /interrupted/);
    oldPrograms(ctx);
    assert.deepEqual(fs.readFileSync(ctx.database), ctx.expected.database);
    userFilesUnchanged(ctx);
  });

test('interrupt mid-replacement: applied journal restores already replaced program files',
  { skip: !WIN }, async (t) => {
    const ctx = fixture(t);
    const state = prepareState(ctx, updateEntries());
    const script = installScript(state, pauseAfterFirstReplacement);
    const running = startApply(ctx, state, script);
    const pause = path.join(state.work, 'test.pause');
    await waitFor(() => fs.existsSync(pause), { label: 'mid-replacement pause', child: running.child });
    // Exactly one file (FuFumidi.exe) is new, its staged source is gone, and it is journaled.
    assert.equal(fs.readFileSync(path.join(ctx.root, 'FuFumidi.exe'), 'utf8'), 'new exe');
    assert.equal(fs.readFileSync(path.join(ctx.root, 'resources/app.asar'), 'utf8'), 'old archive');
    assert.equal(fs.existsSync(path.join(state.work, 'stage/FuFumidi.exe')), false);
    assert.match(fs.readFileSync(path.join(state.work, 'applied.log'), 'utf8'), /FuFumidi\.exe/);
    assert.equal(record(ctx).phase, 'replacing');
    running.child.kill();
    await running.exit;

    const recovered = runRecover(state, script);
    assert.equal(recovered.status, 0, recovered.stderr || recovered.stdout);
    assert.equal(record(ctx).phase, 'rolledBack');
    assert.match(record(ctx).detail, /interrupted/);
    oldPrograms(ctx);
    assert.deepEqual(fs.readFileSync(ctx.database), ctx.expected.database);
    userFilesUnchanged(ctx);
  });

test('occupied target during replacement aborts and restores the files already replaced',
  { skip: !WIN }, async (t) => {
    const ctx = fixture(t);
    const state = prepareState(ctx, updateEntries());
    const script = installScript(state);
    // FileShare.Read permits the backup read, but denies the DELETE access Replace needs.
    const lock = await lockFile(ctx, path.join(ctx.root, 'resources/app.asar'), 'Read');
    let result;
    try { result = runApply(state, script); } finally { await lock.release(); }
    assert.equal(result.status, 1, result.stderr || result.stdout);
    const rec = record(ctx);
    assert.equal(rec.phase, 'rolledBack');
    assert.ok(rec.detail && rec.detail.length > 0, 'failure detail must be recorded');
    // Both entries reached the journal, but only the first staged file was consumed.
    const journal = fs.readFileSync(path.join(state.work, 'applied.log'), 'utf8');
    assert.match(journal, /FuFumidi\.exe/);
    assert.match(journal, /resources[\\/]app\.asar/);
    assert.equal(fs.existsSync(path.join(state.work, 'stage/FuFumidi.exe')), false);
    assert.equal(fs.existsSync(path.join(state.work, 'stage/resources/app.asar')), true);
    oldPrograms(ctx);
    assert.equal(fs.readFileSync(path.join(state.work, 'backup/resources/app.asar'), 'utf8'), 'old archive');
    assert.deepEqual(fs.readFileSync(ctx.database), ctx.expected.database);
    userFilesUnchanged(ctx);
  });

test('exclusive lock at backup time aborts before changing the old program',
  { skip: !WIN }, async (t) => {
    const ctx = fixture(t);
    const state = prepareState(ctx, updateEntries());
    const script = installScript(state);
    const lock = await lockFile(ctx, path.join(ctx.root, 'resources/app.asar'), 'None');
    let result;
    try { result = runApply(state, script); } finally { await lock.release(); }
    assert.equal(result.status, 1, result.stderr || result.stdout);
    const rec = record(ctx);
    assert.equal(rec.phase, 'rolledBack');
    assert.equal(fs.existsSync(path.join(state.work, 'applied.log')), false);
    oldPrograms(ctx);
    assert.deepEqual(fs.readFileSync(ctx.database), ctx.expected.database);
    userFilesUnchanged(ctx);
  });

test('Windows waits for an exclusively held readiness file and the exact startup token',
  { skip: !WIN, timeout: 30000 }, t => {
    const ctx = fixture(t);
    const state = prepareState(ctx, updateEntries());
    const script = installScript(state, source => source
      .replace(/[$]newProcess = Start-Process [^\r\n]+/, [
        '$newProcess = [pscustomobject]@{ HasExited = $false }',
        "        $held = [IO.File]::Create((Join-Path $PSScriptRoot 'ready'))",
        '        $poll = 0',
      ].join('\n'))
      .replace('        Start-Sleep -Milliseconds 250', [
        '        $poll++',
        '        if ($poll -eq 1) { $held.Dispose(); [IO.File]::WriteAllText($ready, "wrong") }',
        '        if ($poll -eq 2) { [IO.File]::WriteAllText($ready, $state.token) }',
        '        if ($poll -gt 2) { throw "Expected commit after lock release" }',
      ].join('\n')));
    const result = runApply(state, script);
    assert.equal(result.status, 0, result.stderr || JSON.stringify(record(ctx)));
    assert.equal(record(ctx).phase, 'complete');
    assert.equal(fs.readFileSync(path.join(state.work, 'ready'), 'utf8'), state.token);
  });

test('first startup timeout: a live process that never becomes ready is killed and old version restored',
  { skip: !WIN, get timeout() { return Math.max(60000, testStartupTimeout(2) * 1000 + 30000); } }, (t) => {
    const ctx = fixture(t);
    const powershellBytes = fs.readFileSync(POWERSHELL);
    const state = prepareState(ctx, updateEntries({ 'FuFumidi.exe': powershellBytes }));
    // Keep the same PS1; by default only the wait constant in this temp copy changes 90 -> 2 s.
    // Setting FUFUMIDI_RECOVERY_TIMEOUT_SECONDS=90 exercises the unshortened deadline once.
    const timeoutSeconds = testStartupTimeout(2);
    const script = installScript(state, (source) => shortenStartupTimeout(source, timeoutSeconds));
    ctx.cleanup.push(async () => { try { processQuery(ctx, 'kill'); } catch (_) { /* cleanup */ } });
    const started = Date.now();
    const result = runApply(state, script, timeoutSeconds * 1000 + 20000);
    const elapsed = Date.now() - started;
    assert.equal(result.status, 1, result.stderr || result.stdout);
    const rec = record(ctx);
    assert.equal(rec.phase, 'rolledBack');
    assert.match(rec.detail, /did not confirm startup/);
    assert.ok(elapsed >= Math.max(1800, timeoutSeconds * 1000 - 200), 'the real wait loop must have run: ' + elapsed + 'ms');
    oldPrograms(ctx);
    assert.deepEqual(fs.readFileSync(ctx.database), ctx.expected.database);
    userFilesUnchanged(ctx);
    assert.equal(processQuery(ctx, 'list'), '', 'the unready new process must have been terminated');
  });

test('database changed after prepare aborts before backup/replacement and keeps old program intact',
  { skip: !WIN }, (t) => {
    const ctx = fixture(t);
    const state = prepareState(ctx, updateEntries());
    const script = installScript(state);
    const changedDatabase = Buffer.from('old client final write after prepare');
    fs.writeFileSync(ctx.database, changedDatabase);
    const result = runApply(state, script);
    assert.equal(result.status, 1, result.stderr || result.stdout);
    const rec = record(ctx);
    assert.equal(rec.phase, 'rolledBack');
    assert.match(rec.detail, /Library changed before backup/);
    assert.equal(fs.existsSync(path.join(state.work, 'applied.log')), false);
    assert.equal(fs.existsSync(ctx.database + '.' + state.token + '.backup'), false);
    oldPrograms(ctx);
    assert.deepEqual(fs.readFileSync(ctx.database), changedDatabase, 'the old version write must not be clobbered');
    userFilesUnchanged(ctx, ['fufumidi/fufumidi.sqlite']);
  });

test('failed migration during new startup is rolled back with the original library and program files',
  { skip: !WIN, timeout: 60000 }, async (t) => {
    const ctx = fixture(t);
    const powershellBytes = fs.readFileSync(POWERSHELL);
    const state = prepareState(ctx, updateEntries({ 'FuFumidi.exe': powershellBytes }));
    const script = installScript(state, (source) => shortenStartupTimeout(source, testStartupTimeout(2)));
    ctx.cleanup.push(async () => { try { processQuery(ctx, 'kill'); } catch (_) { /* cleanup */ } });
    const running = startApply(ctx, state, script);
    await waitFor(() => { try { return record(ctx).phase === 'verifying'; } catch (_) { return false; } },
      { timeout: 15000, label: 'new-version verification phase', child: running.child });
    const failedMigration = Buffer.from('corrupted by failed database migration');
    fs.writeFileSync(ctx.database, failedMigration);
    const { code } = await Promise.race([
      running.exit,
      sleep(30000).then(() => ({ code: 'timeout' })),
    ]);
    assert.equal(code, 1);
    const rec = record(ctx);
    assert.equal(rec.phase, 'rolledBack');
    assert.match(rec.detail, /did not confirm startup/);
    assert.deepEqual(fs.readFileSync(ctx.database), ctx.expected.database, 'verified library backup must be restored');
    assert.deepEqual(fs.readFileSync(ctx.database + '.' + state.token + '.backup.failed'), failedMigration,
      'the failed migration bytes must be retained as the replaced backup');
    oldPrograms(ctx);
    userFilesUnchanged(ctx);
  });

test('startup verifier rejects wrong database digest and schema loss without changing the library',
  { skip: !WIN }, async (t) => {
    const { createDbService } = require('../main/db');
    const ctx = fixture(t);
    const SQL = await require('sql.js')();
    const initial = new SQL.Database();
    initial.run('CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT)');
    initial.run('CREATE TABLE songs (id TEXT PRIMARY KEY, name TEXT, data TEXT, meta TEXT, updated_at INTEGER)');
    initial.run('CREATE TABLE playlists (id TEXT PRIMARY KEY, name TEXT, song_ids TEXT)');
    initial.run("INSERT INTO songs(id,name,data,meta,updated_at) VALUES('1','旧曲','{}','{}',1)");
    fs.writeFileSync(ctx.database, Buffer.from(initial.export()));
    initial.close();

    const work = fs.mkdtempSync(path.join(ctx.root, '.fufumidi-update-'));
    const appDir = path.join(ctx.root, 'verification-app');
    fs.mkdirSync(appDir);
    fs.copyFileSync(path.join(__dirname, '../runtime-requirements.json'), path.join(appDir, 'runtime-requirements.json'));
    const token = 'recovery-startup-token';
    const state = { token, version: ctx.version, dataRoot: ctx.dataRoot, database: ctx.database, previousDbMode: 'sqlite' };
    fs.writeFileSync(path.join(work, 'transaction.json'), JSON.stringify(state));
    const digestFile = path.join(work, 'database.sha256');
    fs.writeFileSync(digestFile, Transaction.hashFile(ctx.database));
    const previousToken = process.env.FUFUMIDI_UPDATE_TOKEN;
    const previousWork = process.env.FUFUMIDI_UPDATE_WORK;
    const realExecPath = process.execPath;
    process.env.FUFUMIDI_UPDATE_TOKEN = token;
    process.env.FUFUMIDI_UPDATE_WORK = work;
    // verifyStartup derives the install root from process.execPath, which in
    // tests is node.exe rather than the fixture's FuFumidi.exe.
    process.execPath = path.join(ctx.root, 'node.exe');
    t.after(() => {
      if (previousToken === undefined) delete process.env.FUFUMIDI_UPDATE_TOKEN;
      else process.env.FUFUMIDI_UPDATE_TOKEN = previousToken;
      if (previousWork === undefined) delete process.env.FUFUMIDI_UPDATE_WORK;
      else process.env.FUFUMIDI_UPDATE_WORK = previousWork;
      process.execPath = realExecPath;
    });
    const app = { getVersion: () => ctx.version, getAppPath: () => appDir };
    const open = () => createDbService({ app: { getPath: () => ctx.dataRoot }, path, fs });

    const good = open();
    const startup = await Transaction.verifyStartup({ app, dataRoot: ctx.dataRoot, db: good });
    assert.equal(startup.work, work);
    await good.close();

    fs.writeFileSync(digestFile, '0'.repeat(64));
    const wrongDigest = open();
    await assert.rejects(Transaction.verifyStartup({ app, dataRoot: ctx.dataRoot, db: wrongDigest }), /identity mismatch/);
    await wrongDigest.close();

    const invalid = new SQL.Database();
    invalid.run('CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT)');
    fs.writeFileSync(ctx.database, Buffer.from(invalid.export()));
    invalid.close();
    const badDigest = Transaction.hashFile(ctx.database);
    fs.writeFileSync(digestFile, badDigest);
    const schemaLoss = open();
    await assert.rejects(Transaction.verifyStartup({ app, dataRoot: ctx.dataRoot, db: schemaLoss }), /no such table/);
    await schemaLoss.close();
    assert.equal(Transaction.hashFile(ctx.database), badDigest, 'failed verifier must not rewrite the database');
  });

test('low disk space aborts before staging, leaves no update directory and preserves user data', (t) => {
  const ctx = fixture(t);
  const archive = makeArchive(ctx.root, updateEntries());
  t.mock.method(fs, 'statfsSync', () => ({ bavail: 1024, bsize: 4096 }));
  let thrown;
  try {
    Transaction.prepare({ root: ctx.root, dataRoot: ctx.dataRoot, version: ctx.version, database: ctx.database, archive });
  } catch (error) { thrown = error; }
  assert.ok(thrown, 'prepare must throw when free space is below the staging budget');
  assert.equal(thrown.code, 'ENOSPC');
  assert.ok(thrown.required >= 32 * 1024 * 1024);
  assert.equal(fs.readdirSync(ctx.root).filter((name) => name.startsWith('.fufumidi-update-')).length, 0);
  oldPrograms(ctx);
  assert.deepEqual(fs.readFileSync(ctx.database), ctx.expected.database);
  userFilesUnchanged(ctx);
});


test('update archive cannot target user data paths and is rejected before staging', (t) => {
  const ctx = fixture(t);
  const archive = makeArchive(ctx.root, updateEntries({ 'FuFumidiData/projects/hijacked.mid': 'must not overwrite' }));
  assert.throws(() => Transaction.prepare({
    root: ctx.root, dataRoot: ctx.dataRoot, version: ctx.version, database: ctx.database, archive,
  }), /Unexpected update entry/);
  assert.equal(fs.readdirSync(ctx.root).filter((name) => name.startsWith('.fufumidi-update-')).length, 0);
  oldPrograms(ctx);
  assert.deepEqual(fs.readFileSync(ctx.database), ctx.expected.database);
  userFilesUnchanged(ctx);
});

test('rollbackFailed is retried on next startup after the file lock is released',
  { skip: !WIN, timeout: 60000 }, async (t) => {
    const ctx = fixture(t);
    const state = prepareState(ctx, updateEntries());
    const script = installScript(state, pauseAfterFirstReplacement);
    const running = startApply(ctx, state, script);
    const pause = path.join(state.work, 'test.pause');
    await waitFor(() => fs.existsSync(pause), { label: 'mid-replacement pause', child: running.child });
    running.child.kill();
    await running.exit;
    // First recovery attempt collides with a reader that denies delete/write.
    const lock = await lockFile(ctx, path.join(ctx.root, 'FuFumidi.exe'), 'Read');
    let failed;
    try { failed = runRecover(state, script); } finally { await lock.release(); }
    assert.equal(failed.status, 1, failed.stderr || failed.stdout);
    assert.equal(record(ctx).phase, 'rollbackFailed');
    assert.equal(fs.readFileSync(path.join(ctx.root, 'FuFumidi.exe'), 'utf8'), 'new exe');
    // Next app launch: recoverInterrupted must accept rollbackFailed, spawn the WMI
    // recovery worker, then quit so -Recover can restore the journaled old files.
    const modulePath = path.join(__dirname, '..', 'main', 'update-transaction.js');
    const childCode = [
      'const T=require(' + JSON.stringify(modulePath) + ');',
      'process.execPath=' + JSON.stringify(path.join(ctx.root, 'FuFumidi.exe')) + ';',
      'T.recoverInterrupted({isPackaged:true, quit(){process.exit(0);}}).then(ok=>{if(!ok)process.exit(2);}).catch(e=>{console.error(e);process.exit(1);});',
    ].join(' ');
    const launched = spawnSync(process.execPath, ['-e', childCode], {
      env: childEnv(), encoding: 'utf8', timeout: 30000, windowsHide: true,
    });
    assert.equal(launched.status, 0, launched.stderr || launched.stdout);
    await waitFor(() => record(ctx).phase === 'rolledBack', { timeout: 20000, label: 'retried rollback completion' });
    oldPrograms(ctx);
    assert.deepEqual(fs.readFileSync(ctx.database), ctx.expected.database);
    userFilesUnchanged(ctx);
    try { processQuery(ctx, 'kill'); } catch (_) { /* launched old stub may already have exited */ }
  });

// Exercise the real Windows argument construction before any files are replaced.
test('custom profile survives update, rollback and recovery without inheriting other switches',
  { skip: !WIN, timeout: 30000 }, (t) => {
    const ctx = fixture(t);
    const custom = path.join(ctx.dataRoot, "Singer's profile 中文 & MIDI");
    const state = prepareState(ctx, updateEntries(), { customProfile: true });
    assert.equal(state.customProfile, true);
    const out = path.join(state.work, 'profile-options.json');
    const script = installScript(state, (source) => {
      const starts = source.split(/\r?\n/).filter(line => line.includes('Start-' + 'Process -FilePath $mainExe'));
      assert.equal(starts.length, 3);
      for (const line of starts) assert.match(line, /@profileOptions/);
      return source.replace('function Write-Result', [
        "[IO.File]::WriteAllText((Join-Path $PSScriptRoot 'profile-options.json'), ($profileOptions | ConvertTo-Json -Compress))",
        'exit 0',
        'function Write-Result',
      ].join('\n'));
    });
    for (const [file, customProfile] of [['fufumidi.sqlite', true], ['fufumidi-db.json', true], ['fufumidi.sqlite', false]]) {
      const txn = { ...state, database: path.join(custom, 'fufumidi', file) };
      if (!customProfile) delete txn.customProfile;
      fs.writeFileSync(path.join(state.work, 'transaction.json'), JSON.stringify(txn));
      const result = runApply(state, script);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), customProfile
        ? { ArgumentList: '"--user-data-dir=' + custom + '"' } : {});
      fs.unlinkSync(out);
    }
    const malformed = { ...state, database: path.join(custom + '" --unexpected', 'fufumidi', 'fufumidi.sqlite') };
    fs.writeFileSync(path.join(state.work, 'transaction.json'), JSON.stringify(malformed));
    assert.notEqual(runApply(state, script).status, 0);
    assert.equal(fs.existsSync(out), false);
    userFilesUnchanged(ctx);
  });
