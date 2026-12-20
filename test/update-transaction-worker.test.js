'use strict';

// Real Windows PowerShell file replacement. Substitute only the app launch
// so no executable, shortcut, profile or real installation is touched.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');

const win = { skip: process.platform !== 'win32' };

function worker(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fu-update-worker-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const work = path.join(root, '.fufumidi-update-unit');
  fs.mkdirSync(path.join(work, 'stage'), { recursive: true });
  const script = path.join(work, 'apply.ps1');
  const source = fs.readFileSync(path.join(__dirname, '../main/update-transaction.ps1'), 'utf8');
  const probe = [
    'function Invoke-UpdateLaunchProbe([string]$FilePath, [string]$WorkingDirectory, [string]$WindowStyle, [switch]$PassThru) {',
    '    if ($PassThru) { throw "Synthetic launch failure" }',
    '    $clean = -not $env:FUFUMIDI_UPDATE_TOKEN -and -not $env:FUFUMIDI_UPDATE_WORK',
    '    [IO.File]::WriteAllText((Join-Path $PSScriptRoot "old-app-launch"), [string]$clean)',
    '}',
  ].join('\n');
  const instrumented = source.replace('function Write-Result', probe + '\nfunction Write-Result')
    .replaceAll('Start-Process -FilePath $mainExe', 'Invoke-UpdateLaunchProbe -FilePath $mainExe');
  assert.ok(!instrumented.includes('Start-Process'));
  fs.writeFileSync(script, instrumented);
  const app = path.join(root, 'resources.pak');
  const extra = path.join(root, 'chrome_100_percent.pak');
  const original = 'original application';
  const files = [path.basename(app), path.basename(extra)];
  const hashes = {};
  fs.writeFileSync(app, original);
  for (const file of files) {
    const bytes = 'replacement ' + file;
    fs.writeFileSync(path.join(work, 'stage', file), bytes);
    hashes[file] = createHash('sha256').update(bytes).digest('hex');
  }
  const state = { root, files, hashes, pid: 2147483647, token: 'unit', version: '7.1.0' };
  fs.writeFileSync(path.join(work, 'transaction.json'), JSON.stringify(state));

  const run = (recover = false) => {
    const ps = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script];
    if (recover) args.push('-Recover');
    // Use the same Windows environment as the installed worker. A hand-built
    // PATH and PSModulePath can stall Windows PowerShell on hosted runners.
    // Keep writes in this fixture and never inherit a real update handoff.
    const env = { ...process.env, TEMP: root, TMP: root, USERPROFILE: root,
      APPDATA: root, LOCALAPPDATA: root, HOME: root };
    for (const key of Object.keys(env)) {
      if (/^(FUFUMIDI_|GITHUB_|ACTIONS_|GH_)|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_KEY/i.test(key)) delete env[key];
    }
    const child = spawnSync(ps, args, {
      cwd: work, env, stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8', timeout: 30000, windowsHide: true,
    });
    if (child.error) {
      const last = path.join(root, '.fufumidi-update-result.json');
      const phase = fs.existsSync(last) ? JSON.parse(fs.readFileSync(last, 'utf8').replace(/^\uFEFF/, '')).phase : 'startup';
      assert.fail(`PowerShell ${recover ? 'recovery' : 'update'} failed at ${phase}: ${child.error.message}`);
    }
    const result = path.join(root, '.fufumidi-update-result.json');
    assert.ok(fs.existsSync(result), child.stderr || child.stdout);
    const record = JSON.parse(fs.readFileSync(result, 'utf8').replace(/^\uFEFF/, ''));
    assert.equal(child.status, record.phase === 'rolledBack' && recover ? 0 : 1, child.stderr);
    return record;
  };
  return { root, work, app, extra, original, files, run };
}

test('failed launch rolls back without passing verification mode to the original executable', win, t => {
  const { app, extra, original, work, run } = worker(t);
  const record = run();
  assert.equal(record.phase, 'rolledBack');
  assert.match(record.detail, /Synthetic launch failure/);
  assert.equal(fs.readFileSync(app, 'utf8'), original);
  assert.equal(fs.existsSync(extra), false);
  assert.equal(fs.readFileSync(path.join(work, 'old-app-launch'), 'utf8'), 'True');
});

test('interrupted rollback never treats a missing backup as proof that a file is new', win, t => {
  const { app, work, files, run } = worker(t);
  fs.renameSync(path.join(work, 'stage', files[0]), app);
  fs.writeFileSync(path.join(work, 'applied.log'), files[0] + '\n');
  const before = fs.readFileSync(app);
  const record = run(true);
  assert.equal(record.phase, 'rollbackFailed');
  assert.match(record.detail, /backup/i);
  assert.deepEqual(fs.readFileSync(app), before);
  assert.equal(fs.existsSync(path.join(work, 'old-app-launch')), false);
});

test('differential base mismatch restores the application and removes only newly introduced files', win, t => {
  const { root, app, extra, original, work, run } = worker(t);
  const stateFile = path.join(work, 'transaction.json');
  const state = JSON.parse(fs.readFileSync(stateFile));
  state.hashes.version = createHash('sha256').update('previous-version').digest('hex');
  fs.writeFileSync(stateFile, JSON.stringify(state));
  const versionFile = path.join(root, 'version');
  fs.writeFileSync(versionFile, 'changed-after-staging');
  const record = run();
  assert.equal(record.phase, 'rolledBack');
  assert.match(record.detail, /checksum mismatch: version/);
  assert.equal(fs.readFileSync(app, 'utf8'), original);
  assert.equal(fs.existsSync(extra), false);
  assert.equal(fs.readFileSync(versionFile, 'utf8'), 'changed-after-staging');
  assert.equal(fs.readFileSync(path.join(work, 'old-app-launch'), 'utf8'), 'True');
});

test('interrupted recovery restores independent library backup when a program backup was lost', win, t => {
  const { root, work, files, app, run } = worker(t);
  const stateFile = path.join(work, 'transaction.json');
  const state = JSON.parse(fs.readFileSync(stateFile));
  state.database = path.join(root, 'unit.sqlite');
  fs.writeFileSync(stateFile, JSON.stringify(state));
  const original = Buffer.from('library before migration');
  const bad = Buffer.from('failed migration');
  const saved = state.database + '.' + state.token + '.backup';
  fs.writeFileSync(state.database, bad);
  fs.writeFileSync(saved, original);
  fs.writeFileSync(path.join(work, 'library.saved'), createHash('sha256').update(original).digest('hex'));
  fs.renameSync(path.join(work, 'stage', files[0]), app);
  fs.writeFileSync(path.join(work, 'applied.log'), files[0] + '\n');
  assert.equal(run(true).phase, 'rollbackFailed');
  assert.deepEqual(fs.readFileSync(state.database), original);
  assert.deepEqual(fs.readFileSync(saved + '.failed'), bad);
  assert.equal(fs.existsSync(path.join(work, 'old-app-launch')), false);
});

function interruptedWorker(t) {
  const ctx = worker(t);
  const { work, app, extra, files } = ctx;
  const tx = path.join(work, 'transaction.json');
  const state = JSON.parse(fs.readFileSync(tx));
  state.rollbackFormat = 2;
  fs.writeFileSync(tx, JSON.stringify(state));
  // The launch failure normally runs recovery. Stop just after the last
  // atomic move instead, retaining production backup receipts and files.
  const script = path.join(work, 'apply.ps1');
  const original = fs.readFileSync(script, 'utf8');
  const stop = original.replace("Write-Result 'verifying'", "Write-Result 'verifying'\n    exit 1");
  assert.notEqual(original, stop);
  fs.writeFileSync(script, stop);
  assert.equal(ctx.run().phase, 'verifying');
  assert.equal(fs.readFileSync(app,'utf8'),'replacement ' + files[0]);
  assert.equal(fs.readFileSync(extra,'utf8'),'replacement ' + files[1]);
  fs.writeFileSync(script, original);
  return ctx;
}

test('recovery consults all consumed stage entries after a torn journal and missing library marker', win, t => {
  const { root, work, app, extra, files, original, run } = interruptedWorker(t);
  fs.writeFileSync(path.join(work,'applied.log'),files[0] + '\nchro');
  const tx = path.join(work,'transaction.json');
  const state = JSON.parse(fs.readFileSync(tx));
  state.database = path.join(root,'library.json');
  const saved = '{"songs":{"example":{}}}';
  fs.writeFileSync(tx,JSON.stringify(state));
  fs.writeFileSync(path.join(work,'database.sha256'),createHash('sha256').update(saved).digest('hex'));
  fs.writeFileSync(state.database + '.' + state.token + '.backup',saved);
  fs.writeFileSync(state.database,'unfinished migration');
  assert.equal(run(true).phase,'rolledBack');
  assert.equal(fs.readFileSync(app,'utf8'),original);
  assert.equal(fs.readFileSync(state.database,'utf8'),saved);
  assert.equal(fs.existsSync(extra),false);
  assert.equal(fs.readFileSync(path.join(work,'recovered-additions',files[1]),'utf8'),'replacement ' + files[1]);
  fs.unlinkSync(path.join(work,'applied.log'));
  assert.equal(run(true).phase,'rolledBack', 'an interrupted rollback is idempotent');
});

test('a corrupted program backup cannot silently overwrite a working binary', win, t => {
  const { work, app, files, run } = interruptedWorker(t);
  fs.writeFileSync(path.join(work,'backup',files[0]),'truncated backup');
  const result = run(true);
  assert.equal(result.phase,'rollbackFailed');
  assert.match(result.detail,/Damaged program backup/);
  assert.equal(fs.readFileSync(app,'utf8'),'replacement ' + files[0]);
  assert.equal(fs.existsSync(path.join(work,'old-app-launch')),false);
});

test('recovery does not remove an added file modified after interruption', win, t => {
  const { extra, run } = interruptedWorker(t);
  fs.writeFileSync(extra,'changed after replacement');
  const result = run(true);
  assert.equal(result.phase,'rollbackFailed');
  assert.match(result.detail,/Added file changed/);
  assert.equal(fs.readFileSync(extra,'utf8'),'changed after replacement');
});

test('a legacy engine filename alone is not evidence of a new file', win, t => {
  const { root, work, run } = worker(t);
  const tx = path.join(work,'transaction.json');
  const state = JSON.parse(fs.readFileSync(tx));
  const entry = 'resources/app.asar.unpacked/engine/basic_stream.py';
  state.files = [entry];
  state.hashes[entry] = createHash('sha256').update('current').digest('hex');
  fs.writeFileSync(tx,JSON.stringify(state));
  const target = path.join(root,entry);
  fs.mkdirSync(path.dirname(target),{recursive:true});
  fs.writeFileSync(target,'current');
  fs.mkdirSync(path.join(work,'backup','resources'),{recursive:true});
  fs.writeFileSync(path.join(work,'backup','resources','app.asar'),'unknown archive');
  assert.equal(run(true).phase,'rollbackFailed');
  assert.equal(fs.readFileSync(target,'utf8'),'current');
});

test('loss of stage and journal never overwrites an unrelated edit or a previous failed library', win, t => {
  const { work,root,app,extra,run,files,original } = interruptedWorker(t);
  fs.rmdirSync(path.join(work,'stage')); // empty after both moves
  fs.unlinkSync(path.join(work,'applied.log'));
  fs.writeFileSync(app,'locally repaired program');
  const tx = path.join(work,'transaction.json');
  const state = JSON.parse(fs.readFileSync(tx));
  state.database = path.join(root,'library.json');
  const saved = state.database + '.' + state.token + '.backup';
  fs.writeFileSync(saved,'saved library');
  fs.writeFileSync(tx,JSON.stringify(state));
  fs.writeFileSync(path.join(work,'library.saved'),createHash('sha256').update('saved library').digest('hex'));
  fs.writeFileSync(state.database,'next failed migration');
  fs.writeFileSync(saved+'.failed','first failed migration');
  const result = run(true);
  assert.equal(result.phase,'rollbackFailed');
  assert.match(result.detail,/changed after interruption/);
  assert.equal(fs.readFileSync(app,'utf8'),'locally repaired program');
  assert.equal(fs.readFileSync(extra,'utf8'),'replacement ' + files[1]);
  assert.equal(fs.readFileSync(state.database,'utf8'),'saved library');
  assert.equal(fs.readFileSync(saved+'.failed','utf8'),'first failed migration');
  const retained = fs.readdirSync(root).find(f=>f.startsWith(path.basename(saved)+'.failed.'));
  assert.equal(fs.readFileSync(path.join(root,retained),'utf8'),'next failed migration');
  fs.writeFileSync(app,'replacement ' + files[0]);
  assert.equal(run(true).phase,'rolledBack');
  assert.equal(fs.readFileSync(app,'utf8'),original);
});
