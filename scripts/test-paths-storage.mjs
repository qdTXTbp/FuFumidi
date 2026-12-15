// P1-9 存储治理：分类报告 / 清理计划 / 安全清理（不依赖 Electron）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const S = require('../main/storage.js');

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-storage-')); }
function writeFile(dir, name, bytes) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), Buffer.alloc(bytes, 1));
}
function makeAreas() {
  const root = tmp();
  const dirs = {};
  for (const id of ['models', 'soundfonts', 'cache', 'temp', 'logs', 'midi']) dirs[id] = path.join(root, id);
  writeFile(dirs.models, 'm.bin', 1000);
  writeFile(dirs.soundfonts, 's.sf2', 500);
  writeFile(dirs.cache, 'c.bin', 200);
  writeFile(dirs.temp, 't.bin', 300);
  writeFile(dirs.midi, 'song.mid', 400);
  for (let i = 0; i < 8; i++) writeFile(dirs.logs, 'log' + i + '.txt', 10 + i);
  return { root, areas: Object.entries(dirs).map(([id, dir]) => ({ id, dir })) };
}

test('P1-9 reportStorage：按类别统计字节/文件数/kind，曲库 protected', async () => {
  const { areas } = makeAreas();
  const rep = await S.reportStorage(areas);
  assert.equal(rep.areas.length, 6);
  const get = (id) => rep.areas.find((a) => a.id === id);
  assert.equal(get('models').bytes, 1000);
  assert.equal(get('models').kind, 'asset');
  assert.equal(get('cache').kind, 'safe');
  assert.equal(get('midi').protected, true);
  assert.ok(rep.totalBytes >= 1000 + 500 + 200 + 300 + 400);
  assert.equal(get('models').exists, true);
});

test('P1-9 cleanupPlan：默认只清 safe，资产/曲库排除；includeAssets 才含资产', async () => {
  const { areas } = makeAreas();
  const rep = await S.reportStorage(areas);
  const plan = S.cleanupPlan(rep);
  const ids = plan.items.map((x) => x.id).sort();
  assert.deepEqual(ids, ['cache', 'logs', 'temp']);
  assert.ok(!ids.includes('midi'), '曲库永不清理');
  const plan2 = S.cleanupPlan(rep, { includeAssets: true });
  assert.ok(plan2.items.some((x) => x.id === 'models'));
  assert.ok(!plan2.items.some((x) => x.id === 'midi'), '即使 includeAssets 也不清曲库');
});

test('P1-9 runCleanup：只删 safe；日志保留最近 5 份；资产需显式允许', async () => {
  const { areas } = makeAreas();
  const rep = await S.reportStorage(areas);
  const r = S.runCleanup(areas, rep, {});
  assert.equal(r.ok, true);
  assert.ok(r.freedBytes >= 500 + 10 + 11 + 12);
  const cacheDir = areas.find((a) => a.id === 'cache').dir;
  assert.equal(fs.readdirSync(cacheDir).length, 0, '缓存清空');
  const logsDir = areas.find((a) => a.id === 'logs').dir;
  assert.equal(fs.readdirSync(logsDir).length, 5, '日志保留 5 份');
  const modelsDir = areas.find((a) => a.id === 'models').dir;
  assert.equal(fs.readdirSync(modelsDir).length, 1, '默认不动资产');
  const midiDir = areas.find((a) => a.id === 'midi').dir;
  assert.equal(fs.readdirSync(midiDir).length, 1, '曲库不动');
});

test('P1-9 runCleanup includeAssets：资产被清，曲库仍安全', async () => {
  const { areas } = makeAreas();
  const rep = await S.reportStorage(areas);
  const r = S.runCleanup(areas, rep, { includeAssets: true });
  assert.ok(r.freedBytes >= 1000 + 500);
  assert.equal(fs.readdirSync(areas.find((a) => a.id === 'models').dir).length, 0);
  assert.equal(fs.readdirSync(areas.find((a) => a.id === 'midi').dir).length, 1);
});

test('P1-9 不存在的目录/空目录：报告安全、计划不列', async () => {
  const root = tmp();
  const rep = await S.reportStorage([{ id: 'cache', dir: path.join(root, 'nope') }]);
  assert.equal(rep.areas[0].exists, false);
  assert.equal(rep.areas[0].bytes, 0);
  const plan = S.cleanupPlan(rep);
  assert.deepEqual(plan.items, []);
  const r = S.runCleanup([{ id: 'cache', dir: path.join(root, 'nope') }], rep, {});
  assert.equal(r.freedBytes, 0);
});

// 7.0 · IPC preview contract. Run with the existing test:storage entry.
function previewFixture(t) {
  const root = fs.mkdtempSync(path.join(process.cwd(), '.storage-case-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const temp = path.join(root, 'temp');
  const score = path.join(temp, 'fufumidi-score-png');
  const handlers = new Map();
  const event = { sender: { isDestroyed: () => false } };
  let running = false;
  S.registerStorageIpc({
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    areas: () => [{ id: 'temp', dir: temp }, { id: 'models', dir: path.join(root, 'models') }],
    busy: () => running,
  });
  const old = new Date(Date.now() - 2 * 86400000);
  const add = (dir, name) => {
    writeFile(dir, name, 64);
    const file = path.join(dir, name);
    fs.utimesSync(file, old, old);
    return file;
  };
  const file = add(score, 'score-001.png');
  return {
    root, temp, score, add, file, old,
    busy: value => { running = value; },
    preview: () => handlers.get('storage:preview')(event, 'safe'),
    apply: token => handlers.get('storage:cleanup')(event, { token, includeAssets: true }),
    legacy: token => handlers.get('system:cleanTemp')(event, token),
  };
}

test('C01 · 预览只包含可重建文件，草稿、历史和资产不参与清理', async t => {
  const f = previewFixture(t);
  const keep = [
    f.add(path.join(f.temp, 'autosave'), 'song.json'),
    f.add(path.join(f.temp, 'autosave', '.history', 'doc-song'), 'history.json'),
    f.add(path.join(f.root, 'models'), 'weights.bin'),
    f.add(f.temp, 'song.mid'),
    f.add(path.join(f.temp, 'fufumidi-update'), 'package.zip'),
  ];
  const plan = await f.preview();
  assert.equal(plan.items.length, 1);
  assert.equal(plan.totalBytes, 64);
  assert.equal((await f.legacy()).code, 'STALE');
  assert.equal((await f.apply(plan.token)).freedBytes, 64);
  assert.ok(!fs.existsSync(f.file));
  for (const file of keep) assert.deepEqual(fs.readFileSync(file), Buffer.alloc(64, 1));
  assert.equal((await f.apply(plan.token)).code, 'STALE');
});

test('C02 · 替换同名等长文件后保留新内容，其余预览项继续清理', async t => {
  const f = previewFixture(t);
  const untouched = f.add(f.score, 'score-002.png');
  const plan = await f.preview();
  fs.renameSync(f.file, f.file + '.old');
  const replacement = Buffer.alloc(64, 2);
  fs.writeFileSync(f.file, replacement);
  fs.utimesSync(f.file, f.old, f.old);
  const extra = f.add(f.score, 'score-003.png');
  const result = await f.apply(plan.token);
  assert.equal(result.skipped, 1);
  assert.deepEqual(fs.readFileSync(f.file), replacement);
  assert.ok(fs.existsSync(extra));
  assert.ok(!fs.existsSync(untouched));
});

test('C03 · 确认前启动任务，旧预览失效且无删除', async t => {
  const f = previewFixture(t);
  const plan = await f.preview();
  f.busy(true);
  assert.equal((await f.apply(plan.token)).code, 'BUSY');
  assert.ok(fs.existsSync(f.file));
  f.busy(false);
  assert.equal((await f.apply(plan.token)).code, 'STALE');
  assert.ok((await f.apply((await f.preview()).token)).ok);
  assert.ok(!fs.existsSync(f.file));
});

// 7.0 · JSON fallback -> SQLite migration and update-verification mode.
const { createDbService } = require('../main/db.js');
function dbFixture(t) {
  const userData = tmp();
  const dir = path.join(userData, 'fufumidi');
  fs.mkdirSync(dir, { recursive: true });
  const jsonPath = path.join(dir, 'fufumidi-db.json');
  const data = { kv: { theme: 'dark' }, songs: { s1: { id: 's1', name: 'Song One', notes: [60] } },
    playlists: { p1: { id: 'p1', name: 'List', songIds: ['s1'] } } };
  fs.writeFileSync(jsonPath, JSON.stringify(data));
  t.after(() => fs.rmSync(userData, { recursive: true, force: true }));
  return { userData, jsonPath, data };
}
const dbApp = (userData) => ({ getPath: () => userData });

test('7.0 DB: JSON-only library is imported into SQLite and JSON is kept', async (t) => {
  const f = dbFixture(t);
  const db = createDbService({ app: dbApp(f.userData), path, fs });
  try {
    const status = await db.status();
    assert.equal(status.mode, 'sqlite');
    assert.equal(await db.kvGet('theme'), 'dark');
    const songs = await db.songsAll();
    assert.equal(songs.length, 1);
    assert.equal(songs[0].name, 'Song One');
    const lists = await db.playlistsAll();
    assert.deepEqual(lists[0].songIds, ['s1']);
    const page = await db.songPage(0, 0);
    assert.equal(page.rows.length, 1);
    assert.equal(page.rows[0].id, 's1');
    assert.ok(fs.existsSync(f.jsonPath), 'old JSON stays as a backup');
  } finally { await db.close(); }
});

test('7.0 DB: update verification keeps JSON mode instead of creating an empty DB', async (t) => {
  const f = dbFixture(t);
  const old = process.env.FUFUMIDI_UPDATE_TOKEN;
  process.env.FUFUMIDI_UPDATE_TOKEN = 'db-test-token';
  t.after(() => { if (old === undefined) delete process.env.FUFUMIDI_UPDATE_TOKEN; else process.env.FUFUMIDI_UPDATE_TOKEN = old; });
  const db = createDbService({ app: dbApp(f.userData), path, fs });
  try {
    const status = await db.status();
    assert.equal(status.mode, 'json');
    const digest = (await import('node:crypto')).createHash('sha256').update(fs.readFileSync(f.jsonPath)).digest('hex');
    await db.verifyUpdateDatabase(f.jsonPath, digest);
    assert.equal(await db.kvGet('theme'), 'dark');
  } finally { await db.close(); }
});

test('7.0 DB: fresh library is persisted before an update snapshots it', async (t) => {
  const userData = tmp();
  t.after(() => fs.rmSync(userData, { recursive: true, force: true }));
  const db = createDbService({ app: dbApp(userData), path, fs });
  try {
    const status = await db.status();
    assert.equal(status.mode, 'sqlite');
    assert.equal(fs.existsSync(status.dbPath), false, 'no disk file before first write');
    assert.equal(db.ensurePersisted(), true);
    assert.ok(fs.existsSync(status.dbPath), 'snapshot target now exists');
  } finally { await db.close(); }
});
