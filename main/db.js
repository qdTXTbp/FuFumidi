// ============================================================
// 主进程 SQLite 持久化服务（sql.js WASM，无原生编译）
// 如 sql.js 加载失败则自动回退为 JSON 文件存储，不影响主流程。
// 后续前端可在不破坏现有 IndexedDB 的情况下逐步迁移。
// ============================================================
'use strict';

const path = require('path');
const fs = require('fs');

function createDbService({ app, path: p, fs: f }) {
  const dbDir = p.join(app.getPath('userData'), 'fufumidi');
  const dbPath = p.join(dbDir, 'fufumidi.sqlite');
  const jsonPath = p.join(dbDir, 'fufumidi-db.json');
  let db = null;
  let mode = 'none';
  let jsonData = { kv: {}, songs: {}, playlists: {} };
  // 写入队列：串行化 SQLite 写入 + persist 导出，close() 前先冲刷，避免退出丢数据
  let writeQ = Promise.resolve();
  let persistTimer = null;
  let dirty = false;
  let holdPersistence = Boolean(process.env.FUFUMIDI_UPDATE_TOKEN);
  let exitReceipt = null;
  function enqueueWrite(fn) {
    writeQ = writeQ.then(fn).catch(() => {});
    return writeQ;
  }

  function atomicWrite(file, data, strict = false) {
    try {
      f.mkdirSync(p.dirname(file), { recursive: true });
      const tmp = file + '.tmp-' + process.pid;
      f.writeFileSync(tmp, data);
      f.renameSync(tmp, file);
    } catch (e) { if (strict) throw e; try { require('./log').write('WARN', 'persist', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
  }
  function saveJson() {
    try { atomicWrite(jsonPath, JSON.stringify(jsonData)); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
  }

  async function init() {
    if (db || mode !== 'none') return db;
    try {
      f.mkdirSync(dbDir, { recursive: true });
      const initSqlJs = require('sql.js');
      const SQL = await initSqlJs({
        locateFile: (file) => p.join(__dirname, '..', 'node_modules', 'sql.js', 'dist', file),
      });
      const bytes = f.existsSync(dbPath) ? f.readFileSync(dbPath) : null;
      db = bytes ? new SQL.Database(bytes) : new SQL.Database();
      db.run('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT)');
      db.run('CREATE TABLE IF NOT EXISTS songs (id TEXT PRIMARY KEY, name TEXT, data TEXT, meta TEXT, updated_at INTEGER)');
      db.run('CREATE TABLE IF NOT EXISTS playlists (id TEXT PRIMARY KEY, name TEXT, song_ids TEXT)');
      mode = 'sqlite';
      return db;
    } catch (e) {
      mode = 'json';
      try { jsonData = JSON.parse(f.readFileSync(jsonPath, 'utf8')); } catch (e2) { try { require('./log').write('WARN', 'optional failure', String((e2 && e2.stack) || e2)); } catch (_) { /* log failure ignored */ } }
      return null;
    }
  }

  function persistNow() {
    if (holdPersistence) return;
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
    dirty = false;
    if (mode === 'sqlite' && db) {
      try { atomicWrite(dbPath, Buffer.from(db.export())); } catch (e) { try { require('./log').write('WARN', 'persist', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
    } else if (mode === 'json') {
      saveJson();
    }
  }
  function schedulePersist() {
    dirty = true;
    if (persistTimer) return;
    persistTimer = setTimeout(() => { persistTimer = null; persistNow(); }, 1200);
    if (persistTimer && typeof persistTimer.unref === 'function') persistTimer.unref();
  }

  async function kvGet(key) {
    await init();
    if (mode === 'sqlite' && db) {
      const stmt = db.prepare('SELECT value FROM kv WHERE key = ?');
      stmt.bind([key]);
      if (stmt.step()) { const row = stmt.getAsObject(); stmt.free(); return row.value ? JSON.parse(row.value) : null; }
      stmt.free(); return null;
    }
    return jsonData.kv[key] ?? null;
  }

  async function kvSet(key, value) {
    await enqueueWrite(async () => {
      await init();
      if (mode === 'sqlite' && db) {
        db.run('INSERT INTO kv(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', [key, JSON.stringify(value)]);
      } else {
        jsonData.kv[key] = value;
      }
      schedulePersist();
    });
    return true;
  }

  async function songPut(item) {
    if (!item || !item.id) return false;
    const row = JSON.stringify(item);
    await enqueueWrite(async () => {
      await init();
      if (mode === 'sqlite' && db) {
        db.run('INSERT INTO songs(id,name,data,meta,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,data=excluded.data,meta=excluded.meta,updated_at=excluded.updated_at', [item.id, item.name || '', row, JSON.stringify(item.meta || {}), Date.now()]);
      } else {
        jsonData.songs[item.id] = item;
      }
      schedulePersist();
    });
    return true;
  }

  async function songsAll() {
    await init();
    if (mode === 'sqlite' && db) {
      const rs = db.exec('SELECT data FROM songs ORDER BY updated_at DESC');
      const rows = rs && rs[0] ? rs[0].values : [];
      return rows.map(r => { try { return JSON.parse(r[0]); } catch (e) { return null; } }).filter(Boolean);
    }
    return Object.values(jsonData.songs);
  }

  async function songDelete(id) {
    await enqueueWrite(async () => {
      await init();
      if (mode === 'sqlite' && db) {
        db.run('DELETE FROM songs WHERE id = ?', [id]);
      } else {
        delete jsonData.songs[id];
      }
      schedulePersist();
    });
    return true;
  }

  async function playlistPut(item) {
    if (!item || !item.id) return false;
    await enqueueWrite(async () => {
      await init();
      if (mode === 'sqlite' && db) {
        db.run('INSERT INTO playlists(id,name,song_ids) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,song_ids=excluded.song_ids', [item.id, item.name || '', JSON.stringify(item.songIds || [])]);
      } else {
        jsonData.playlists[item.id] = item;
      }
      schedulePersist();
    });
    return true;
  }

  async function playlistsAll() {
    await init();
    if (mode === 'sqlite' && db) {
      const rs = db.exec('SELECT id,name,song_ids FROM playlists');
      const rows = rs && rs[0] ? rs[0].values : [];
      return rows.map(([id, name, songIds]) => ({ id, name, songIds: JSON.parse(songIds || '[]') }));
    }
    return Object.values(jsonData.playlists);
  }

  async function playlistDelete(id) {
    if (!id) return false;
    await enqueueWrite(async () => {
      await init();
      if (mode === 'sqlite' && db) {
        db.run('DELETE FROM playlists WHERE id = ?', [id]);
      } else {
        delete jsonData.playlists[id];
      }
      schedulePersist();
    });
    return true;
  }

  async function status() {
    await init();
    return { ok: true, mode, dbPath, jsonPath };
  }

  // 云同步曲目落盘目录：与本地曲库分开存放，便于查看、备份与单独清理
  const cloudSongsDir = p.join(dbDir, 'cloud-songs');
  function cloudSongsDirPath() { return cloudSongsDir; }
  async function cloudSongPut(name, bytes) {
    try {
      const file = String(name || '').trim();
      if (!file) return false;
      f.mkdirSync(cloudSongsDir, { recursive: true });
      // 只保留纯文件名，避免云端 id 里的路径分隔符写到目录之外
      const safe = file.replace(/[\\/:*?"<>|]/g, '_');
      f.writeFileSync(p.join(cloudSongsDir, safe), Buffer.from(bytes || []));
      return true;
    } catch (e) {
      return false;
    }
  }

  function registerDbIpc({ ipcMain }) {
    ipcMain.handle('db:status', () => status());
    ipcMain.handle('db:kv:get', (_e, key) => kvGet(key));
    ipcMain.handle('db:kv:set', (_e, key, value) => kvSet(key, value));
    ipcMain.handle('db:songs:list', () => songsAll());
    ipcMain.handle('db:songs:put', (_e, item) => songPut(item));
    ipcMain.handle('db:songs:delete', (_e, id) => songDelete(id));
    ipcMain.handle('db:playlists:list', () => playlistsAll());
    ipcMain.handle('db:playlists:put', (_e, item) => playlistPut(item));
    ipcMain.handle('db:playlists:delete', (_e, id) => playlistDelete(id));
    // 云同步：把下发的曲目落盘到独立目录，并返回该目录路径（界面展示用）
    ipcMain.handle('db:cloud-song:put', (_e, name, bytes) => cloudSongPut(name, bytes));
    ipcMain.handle('db:cloud-song:dir', () => cloudSongsDirPath());
  }

  // Old process: publish the final digest only after all queued writes have drained.
  function expectUpdateExit(work) {
    if (holdPersistence) throw new Error('Another update is pending');
    exitReceipt = p.join(work, 'database.sha256');
  }

  async function verifyUpdateDatabase(file, expected) {
    if (!holdPersistence) throw new Error('Database is not in update mode');
    const { hashFile } = require('./update-transaction');
    if (![dbPath, jsonPath].includes(file) || hashFile(file) !== expected) {
      throw new Error('Update database identity mismatch');
    }
    await init();
    if (mode === 'sqlite' && file === dbPath) {
      if (db.exec('PRAGMA quick_check')[0]?.values[0][0] !== 'ok') throw new Error('Database integrity check failed');
      // Check the original schema too. init() can create missing tables in memory.
      const SQL = await require('sql.js')();
      const original = new SQL.Database(f.readFileSync(file));
      try {
        for (const query of ['SELECT key,value FROM kv', 'SELECT id,name,data,meta,updated_at FROM songs',
          'SELECT id,name,song_ids FROM playlists']) {
          original.exec(query + ' LIMIT 0');
          const count = 'SELECT COUNT(*) FROM (' + query + ')';
          if (original.exec(count)[0].values[0][0] !== db.exec(count)[0].values[0][0]) {
            throw new Error('Update database row count mismatch');
          }
        }
      } finally { original.close(); }
    } else if (mode === 'json' && file === jsonPath) {
      const saved = JSON.parse(f.readFileSync(file, 'utf8'));
      for (const key of ['kv', 'songs', 'playlists']) {
        if (!saved[key] || typeof saved[key] !== 'object' || Array.isArray(saved[key])
          || JSON.stringify(saved[key]) !== JSON.stringify(jsonData[key])) throw new Error('Invalid JSON library');
      }
    } else throw new Error('Database storage mode changed');
  }

  function commitUpdate() {
    holdPersistence = false;
    if (dirty) schedulePersist();
  }

  async function close() {
    try { await writeQ; } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
    // 写入队列排空后再落一次盘，避免队列里最后一次写入没有持久化
    return writeQ.then(() => {
      if (exitReceipt) {
        const bytes = mode === 'sqlite' ? Buffer.from(db.export()) : Buffer.from(JSON.stringify(jsonData));
        atomicWrite(mode === 'sqlite' ? dbPath : jsonPath, bytes, true);
        f.writeFileSync(exitReceipt, require('node:crypto').createHash('sha256').update(bytes).digest('hex'), { flag: 'wx' });
        if (persistTimer) clearTimeout(persistTimer);
        if (db) db.close();
        return;
      }
      try { persistNow(); } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
      try { if (db) { db.close(); db = null; } } catch (e) { try { require('./log').write('WARN', 'optional failure', String((e && e.stack) || e)); } catch (_) { /* log failure ignored */ } }
    });
  }

  return { expectUpdateExit, verifyUpdateDatabase, commitUpdate, init, status, kvGet, kvSet, songPut, songsAll, songDelete, playlistPut, playlistsAll, registerDbIpc, close, cloudSongPut, cloudSongsDirPath };
}

module.exports = { createDbService };
