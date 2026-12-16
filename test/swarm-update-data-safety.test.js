'use strict';

// Swarm coverage for validation checklist line 30 (old JSON-only library) and
// line 31 (ensurePersisted before update snapshot / safe abort on failure).
// Every file lives under os.tmpdir(); real %APPDATA% and the real install are untouched.
// Run with: env -u ELECTRON_RUN_AS_NODE node --test test/swarm-update-data-safety.test.js

const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const e2eRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-swarm-data-'));
fs.mkdirSync(path.join(e2eRoot, 'temp'), { recursive: true });
process.env.FUFUMIDI_E2E_DATA_ROOT = e2eRoot;
delete process.env.FUFUMIDI_UPDATE_TOKEN;

const { createDbService } = require('../main/db.js');
const Transaction = require('../main/update-transaction.js');
const { registerUpdateIpc } = require('../main/update.js');

after(() => { fs.rmSync(e2eRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });

const appFor = (userData) => ({ getPath: () => userData });

function libraryFixture(t) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-swarm-library-'));
  t.after(() => fs.rmSync(userData, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  const dir = path.join(userData, 'fufumidi');
  fs.mkdirSync(dir, { recursive: true });
  const jsonPath = path.join(dir, 'fufumidi-db.json');
  const data = {
    kv: { theme: 'dark' },
    songs: { s1: { id: 's1', name: 'Song One', notes: [60, 64] } },
    playlists: { p1: { id: 'p1', name: 'List', songIds: ['s1'] } },
  };
  fs.writeFileSync(jsonPath, JSON.stringify(data));
  return { userData, dir, jsonPath, data, dbPath: path.join(dir, 'fufumidi.sqlite') };
}

test('L30 corrupted SQLite falls back to the preserved JSON library and keeps writing JSON', async (t) => {
  const f = libraryFixture(t);
  const garbage = Buffer.from('this is not a sqlite database file');
  fs.writeFileSync(f.dbPath, garbage);
  const db = createDbService({ app: appFor(f.userData), path, fs });
  try {
    const status = await db.status();
    assert.equal(status.mode, 'json', 'corrupt SQLite must not hide the JSON library');
    assert.equal(await db.kvGet('theme'), 'dark');
    const songs = await db.songsAll();
    assert.equal(songs.length, 1);
    assert.equal(songs[0].name, 'Song One');
    assert.deepEqual((await db.playlistsAll())[0].songIds, ['s1']);
    await db.kvSet('theme2', 'light');
    await db.close();
  } finally { await db.close().catch(() => {}); }
  assert.deepEqual(fs.readFileSync(f.dbPath), garbage, 'corrupt SQLite bytes are left untouched');
  const saved = JSON.parse(fs.readFileSync(f.jsonPath, 'utf8'));
  assert.equal(saved.kv.theme2, 'light', 'fallback JSON mode persists new writes to JSON');
  assert.equal(saved.songs.s1.name, 'Song One');
});

test('L30 SQLite-format bytes that fail schema creation also fall back to JSON', async (t) => {
  const f = libraryFixture(t);
  // A syntactically valid but truncated SQLite header: sql.js opens it, then the
  // CREATE TABLE step must throw and drive the same JSON fallback branch.
  const header = Buffer.from('SQLite format 3\0', 'latin1');
  fs.writeFileSync(f.dbPath, Buffer.concat([header, Buffer.alloc(60)]));
  const db = createDbService({ app: appFor(f.userData), path, fs });
  try {
    const status = await db.status();
    assert.equal(status.mode, 'json');
    assert.equal((await db.songsAll())[0].id, 's1');
  } finally { await db.close(); }
});

test('L30/L31 fresh library: ensurePersisted writes the SQLite file and exit digest matches', async (t) => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-swarm-fresh-'));
  t.after(() => fs.rmSync(userData, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  const db = createDbService({ app: appFor(userData), path, fs });
  const status = await db.status();
  assert.equal(status.mode, 'sqlite');
  assert.equal(fs.existsSync(status.dbPath), false, 'in-memory schema has no disk file yet');
  assert.equal(db.ensurePersisted(), true);
  assert.equal(fs.existsSync(status.dbPath), true);
  const work = fs.mkdtempSync(path.join(e2eRoot, '.fufumidi-update-'));
  db.expectUpdateExit(work);
  await db.close();
  const digest = fs.readFileSync(path.join(work, 'database.sha256'), 'utf8');
  assert.equal(Transaction.hashFile(status.dbPath), digest, 'update snapshot digest is the persisted fresh library');
});

test('L31 update-mode verification never writes a disk library from ensurePersisted', async (t) => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-swarm-token-'));
  t.after(() => fs.rmSync(userData, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  const previous = process.env.FUFUMIDI_UPDATE_TOKEN;
  process.env.FUFUMIDI_UPDATE_TOKEN = 'swarm-update-token';
  const db = createDbService({ app: appFor(userData), path, fs });
  try {
    const status = await db.status();
    assert.equal(status.mode, 'sqlite');
    assert.equal(db.ensurePersisted(), false, 'holdPersistence must refuse a second update snapshot');
    assert.equal(fs.existsSync(status.dbPath), false);
  } finally {
    if (previous === undefined) delete process.env.FUFUMIDI_UPDATE_TOKEN; else process.env.FUFUMIDI_UPDATE_TOKEN = previous;
  }
  await db.close();
});

test('L31 read-only write failure propagates out of ensurePersisted without creating a library', async (t) => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-swarm-readonly-'));
  t.after(() => fs.rmSync(userData, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  const readOnlyFs = new Proxy(fs, {
    get(target, key) {
      if (key === 'writeFileSync') return (file, ...rest) => {
        if (String(file).includes('fufumidi.sqlite')) {
          const error = new Error('EPERM: read-only file system');
          error.code = 'EPERM';
          throw error;
        }
        return fs.writeFileSync(file, ...rest);
      };
      const value = target[key];
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const db = createDbService({ app: appFor(userData), path, fs: readOnlyFs });
  const status = await db.status();
  assert.equal(status.mode, 'sqlite');
  assert.equal(fs.existsSync(status.dbPath), false);
  assert.throws(() => db.ensurePersisted(), /read-only file system/);
  assert.equal(fs.existsSync(status.dbPath), false, 'no half-written library file is left behind');
  await db.close();
});

function updateHarness({ db, appVersion = '6.7.16' } = {}) {
  const handlers = {};
  const settings = { update_channel: 'stable' };
  const net = {
    fetch: async (url) => {
      const s = String(url);
      if (s.includes('latest.yml')) return { ok: true, text: async () => 'version: 7.0.1\nfiles:\n' };
      if (s.includes('releases/latest')) return { ok: true, json: async () => ({ tag_name: 'v7.0.1', prerelease: false, assets: [], body: '' }) };
      return { ok: false, status: 404 };
    },
  };
  registerUpdateIpc({
    ipcMain: { handle: (name, fn) => { handlers[name] = fn; }, on() {}, removeListener() {} },
    shell: {},
    BrowserWindow: { fromWebContents: () => null },
    app: { isPackaged: true, getVersion: () => appVersion, quit() {} },
    path, fs, net,
    readSettings: () => settings,
    writeSettings: (next) => Object.assign(settings, next),
    getDb: () => db,
  });
  return { handlers, settings };
}

async function launchExpectingSafeAbort(t, db) {
  const { handlers } = updateHarness({ db });
  const events = [];
  const event = { sender: { isDestroyed: () => false, send: (...args) => events.push(args) } };
  const result = await handlers['update:launchUpdater'](event, 'stable', '7.0.1');
  assert.equal(result.ok, false);
  assert.equal(result.code, 'UPDATE_FAILED');
  assert.equal(result.phase, 'checking');
  // The updater ownership lock must be released on every abort path.
  const release = Transaction.acquire();
  assert.equal(typeof release, 'function', 'update lock must be released after the aborted launch');
  release();
  assert.deepEqual(events, [], 'no update staging/handoff events are emitted after a DB abort');
  return result;
}

test('L31 launchUpdater aborts safely when ensurePersisted reports the library cannot be written', async (t) => {
  const calls = [];
  const db = {
    status: async () => ({ ok: true, mode: 'sqlite', dbPath: path.join(e2eRoot, 'lib.sqlite'), jsonPath: path.join(e2eRoot, 'lib.json') }),
    ensurePersisted: () => { calls.push('ensurePersisted'); return false; },
    expectUpdateExit: () => { calls.push('expectUpdateExit'); },
  };
  const result = await launchExpectingSafeAbort(t, db);
  assert.match(result.error, /无法写入磁盘/);
  assert.deepEqual(calls, ['ensurePersisted'], 'update must stop before arming the exit digest');
});

test('L31 launchUpdater returns UPDATE_FAILED when ensurePersisted throws on a read-only disk', async (t) => {
  const db = {
    status: async () => ({ ok: true, mode: 'sqlite', dbPath: path.join(e2eRoot, 'lib.sqlite'), jsonPath: path.join(e2eRoot, 'lib.json') }),
    ensurePersisted: () => { const error = new Error('EROFS: read-only file system'); error.code = 'EROFS'; throw error; },
    expectUpdateExit: () => { throw new Error('must not arm exit digest'); },
  };
  const result = await launchExpectingSafeAbort(t, db);
  assert.match(result.error, /EROFS: read-only file system/);
});
