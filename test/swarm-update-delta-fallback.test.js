'use strict';

// Kachina 自动更新交接（update:launchKachina）：
// 应用不再自己下载/暂存/替换文件，只负责门禁检查、准备状态目录与曲库备份清单，
// 然后以 `-I --source <id> --auto-relaunch --state-dir <dir> --backup-file <file>...`
// 拉起随包的 FuFumidi.update.exe，并在短暂延迟后退出释放文件占用。
// 下载、验签、替换、重启确认与回滚都发生在更新器内部（native/session/relaunch.rs）。
// Run with: env -u ELECTRON_RUN_AS_NODE node --test test/swarm-update-delta-fallback.test.js

const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const e2eRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-swarm-kachina-'));
fs.mkdirSync(path.join(e2eRoot, 'temp'), { recursive: true });
process.env.FUFUMIDI_E2E_DATA_ROOT = e2eRoot;
delete process.env.FUFUMIDI_UPDATE_TOKEN;

const Transaction = require('../main/update-transaction.js');
const { registerUpdateIpc } = require('../main/update.js');

after(() => { fs.rmSync(e2eRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });

const VERSION = '7.0.1';
const CURRENT = '6.7.16';

let seq = 0;
function fixture(t, { settings: overrides = {}, ensurePersisted = () => true, withExe = true } = {}) {
  const root = path.join(e2eRoot, 'case-' + (++seq));
  const installRoot = path.join(root, 'install');
  const userData = path.join(root, 'userdata');
  fs.mkdirSync(installRoot, { recursive: true });
  fs.mkdirSync(userData, { recursive: true });
  if (withExe) fs.writeFileSync(path.join(installRoot, 'FuFumidi.update.exe'), 'stub-updater');
  const settings = { update_channel: 'stable', download_source: 'auto', ...overrides };
  const prevRoot = process.env.FUFUMIDI_INSTALL_ROOT;
  process.env.FUFUMIDI_INSTALL_ROOT = installRoot;
  t.after(() => {
    if (prevRoot === undefined) delete process.env.FUFUMIDI_INSTALL_ROOT;
    else process.env.FUFUMIDI_INSTALL_ROOT = prevRoot;
  });
  const dbPath = path.join(root, 'library.sqlite');
  const jsonPath = path.join(root, 'library.json');
  const db = {
    status: async () => ({ ok: true, mode: 'sqlite', dbPath, jsonPath }),
    ensurePersisted: () => { const r = ensurePersisted(); if (r && typeof r.then === 'function') return r; return r; },
    expectUpdateExit() {},
  };
  const handlers = {};
  const quits = [];
  registerUpdateIpc({
    ipcMain: { handle: (name, fn) => { handlers[name] = fn; }, on() {}, removeListener() {} },
    shell: {},
    BrowserWindow: { fromWebContents: () => null },
    app: { isPackaged: true, getVersion: () => CURRENT, getPath: () => userData, quit: () => quits.push(Date.now()) },
    path, fs,
    net: { fetch: async () => ({ ok: false, status: 404 }) },
    readSettings: () => settings,
    writeSettings: (next) => Object.assign(settings, next),
    getDb: () => db,
  });
  // 更新锁在进程内是单例；测试用独立计数模拟，避免一个用例占住后续用例的锁。
  let locked = false;
  t.mock.method(Transaction, 'acquire', () => {
    if (locked) return null;
    locked = true;
    return () => { locked = false; };
  });
  const stateDir = path.join(userData, 'kachina-update');
  const spawns = [];
  const spawnMode = { value: 'ok' };
  t.mock.method(require('node:child_process'), 'spawn', (exe, args, options) => {
    spawns.push({ exe, args, options });
    if (spawnMode.value === 'throw') throw new Error('spawn exploded');
    const child = new EventEmitter();
    child.unref = () => {};
    process.nextTick(() => {
      if (spawnMode.value === 'error') child.emit('error', new Error('ENOENT'));
      else child.emit('spawn');
    });
    return child;
  });
  return {
    handlers, installRoot, userData, stateDir, dbPath, jsonPath, spawns, quits, spawnMode,
    launch: (channel = 'stable', version = VERSION) => handlers['update:launchKachina'](null, channel, version),
    writeResult: (value) => {
      fs.mkdirSync(stateDir, { recursive: true });
      fs.writeFileSync(path.join(stateDir, 'result.json'), JSON.stringify(value));
    },
    writeBadVersions: (list) => {
      fs.mkdirSync(stateDir, { recursive: true });
      fs.writeFileSync(path.join(stateDir, 'bad-versions.json'), JSON.stringify(list));
    },
  };
}

function assertLockReleased() {
  const release = Transaction.acquire();
  assert.equal(typeof release, 'function', 'update lock must be released when the launch fails');
  release();
}

test('launch spawns the bundled Kachina updater with auto-relaunch state and library backups, then quits', async (t) => {
  const f = fixture(t);
  const result = await f.launch('stable', VERSION);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.launching, true);
  assert.equal(result.source, 'cnb', 'auto download preference starts with CNB');
  assert.equal(result.stateDir, f.stateDir);
  assert.equal(f.spawns.length, 1);
  const [call] = f.spawns;
  assert.equal(call.exe, path.join(f.installRoot, 'FuFumidi.update.exe'));
  assert.equal(call.options.cwd, f.installRoot);
  assert.equal(call.options.detached, true);
  const args = call.args;
  assert.deepEqual(args.slice(0, 2), ['-I', '--source']);
  assert.equal(args[2], 'cnb');
  const idx = (flag) => args.indexOf(flag);
  assert.ok(idx('--auto-relaunch') > 0);
  assert.equal(args[idx('--state-dir') + 1], f.stateDir);
  assert.equal(args[idx('--confirm-timeout') + 1], '90');
  const backups = args.reduce((out, a, i) => (a === '--backup-file' ? [...out, args[i + 1]] : out), []);
  assert.deepEqual(backups, [f.dbPath, f.jsonPath], 'library SQLite and JSON are handed to the updater for backup/rollback');
  assert.equal(fs.existsSync(f.stateDir), true);
  assert.equal(f.quits.length, 0, 'the app must stay alive while the updater starts');
  await new Promise((r) => setTimeout(r, 650));
  assert.equal(f.quits.length, 1, 'the app quits shortly after the updater takes over');
});

test('beta channel and GitHub-first preference map to the beta source id', async (t) => {
  const f = fixture(t, { settings: { update_channel: 'beta', download_source: 'github' } });
  const result = await f.launch('beta', VERSION);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.source, 'github-beta');
  const args = f.spawns[0].args;
  assert.equal(args[args.indexOf('--source') + 1], 'github-beta');
});

test('missing Kachina updater reports COMPAT_MISSING without spawning or holding the lock', async (t) => {
  const f = fixture(t, { withExe: false });
  const result = await f.launch('stable', VERSION);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'COMPAT_MISSING');
  assert.equal(f.spawns.length, 0);
  assert.equal(f.quits.length, 0);
  assertLockReleased();
});

test('a previous failed rollback blocks any further auto update with RECOVERY_REQUIRED', async (t) => {
  const f = fixture(t);
  f.writeResult({ phase: 'rollbackFailed', version: VERSION });
  const result = await f.launch('stable', VERSION);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'RECOVERY_REQUIRED');
  assert.equal(f.spawns.length, 0);
  assertLockReleased();
});

test('a version that was rolled back is not offered again, but a newer version can launch', async (t) => {
  const f = fixture(t);
  f.writeResult({ phase: 'rolledBack', version: VERSION });
  const blocked = await f.launch('stable', VERSION);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'ROLLED_BACK_VERSION');
  assert.equal(f.spawns.length, 0);
  assertLockReleased();
  const newer = await f.launch('stable', '7.0.2');
  assert.equal(newer.ok, true, JSON.stringify(newer));
  assert.equal(f.spawns.length, 1);
});

test('bad-versions.json also blocks re-offering a version that failed confirmation', async (t) => {
  const f = fixture(t);
  f.writeBadVersions(['7.0.0', VERSION]);
  const result = await f.launch('stable', VERSION);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'ROLLED_BACK_VERSION');
  assert.equal(f.spawns.length, 0);
  assertLockReleased();
});

test('spawn throw or spawn error surfaces UPDATE_FAILED and releases the lock', async (t) => {
  const thrower = fixture(t);
  thrower.spawnMode.value = 'throw';
  const thrown = await thrower.launch('stable', VERSION);
  assert.equal(thrown.ok, false);
  assert.equal(thrown.code, 'UPDATE_FAILED');
  assert.match(thrown.error, /spawn exploded/);
  assert.equal(thrower.quits.length, 0);
  assertLockReleased();

  const erroring = fixture(t);
  erroring.spawnMode.value = 'error';
  const errored = await erroring.launch('stable', VERSION);
  assert.equal(errored.ok, false);
  assert.equal(errored.code, 'UPDATE_FAILED');
  assert.equal(errored.error, 'Failed to launch Kachina updater');
  assert.equal(erroring.quits.length, 0);
  assertLockReleased();
});

test('a second launch while one is in flight reports BUSY', async (t) => {
  const f = fixture(t);
  const first = await f.launch('stable', VERSION);
  assert.equal(first.ok, true);
  const second = await f.launch('stable', VERSION);
  assert.equal(second.ok, false);
  assert.equal(second.code, 'BUSY');
  await new Promise((r) => setTimeout(r, 650));
});
