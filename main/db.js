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
  let initializing;
  let indexRevision = 0;
  let jsonKeys;
  function invalidateIndex() {
    indexRevision++;
    jsonKeys = undefined;
  }
  let jsonData = { kv: {}, songs: {}, playlists: {} };
  // 写入队列：串行化 SQLite 写入 + persist 导出，close() 前先冲刷，避免退出丢数据
  let writeQ = Promise.resolve();
  let persistTimer = null;
  let dirty = false;
  let holdPersistence = Boolean(process.env.FUFUMIDI_UPDATE_TOKEN || process.env.FUFUMIDI_KACHINA_TOKEN);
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
    if (!initializing) initializing = openDatabase().finally(() => { initializing = null; });
    return initializing;
  }

  async function openDatabase() {
    try {
      f.mkdirSync(dbDir, { recursive: true });
      const initSqlJs = require('sql.js');
      const SQL = await initSqlJs({
        locateFile: (file) => p.join(__dirname, '..', 'node_modules', 'sql.js', 'dist', file),
      });
      const bytes = f.existsSync(dbPath) ? f.readFileSync(dbPath) : null;
      // During update verification from an old JSON-only library, keep using that
      // JSON file. Creating an empty SQLite DB here would make verifyUpdateDatabase
      // report a storage-mode change and roll back a perfectly valid update.
      if (!bytes && holdPersistence && f.existsSync(jsonPath)) {
        mode = 'json';
        try { jsonData = JSON.parse(f.readFileSync(jsonPath, 'utf8')); }
        catch (e2) { try { require('./log').write('WARN', 'optional failure', String((e2 && e2.stack) || e2)); } catch (_) { /* log failure ignored */ } }
        return null;
      }
      db = bytes ? new SQL.Database(bytes) : new SQL.Database();
      db.run('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT)');
      db.run('CREATE TABLE IF NOT EXISTS songs (id TEXT PRIMARY KEY, name TEXT, data TEXT, meta TEXT, updated_at INTEGER)');
      db.run('CREATE TABLE IF NOT EXISTS playlists (id TEXT PRIMARY KEY, name TEXT, song_ids TEXT)');
      db.run('CREATE INDEX IF NOT EXISTS songs_recent ON songs(updated_at DESC, id DESC)');
      // 之前 SQLite 打不开时写入的是 fufumidi-db.json；现在 SQLite 恢复可用，
      // 不能悄悄新建一个空库把用户曲库从眼前抹掉。仅在无 SQLite 文件时导入这份
      // JSON，旧 JSON 原样保留作为备份；更新验证会话（holdPersistence）不迁移，
      // 让 verifyUpdateDatabase 仍按更新前的 jsonPath 校验，提交后下次启动再迁移。
      if (!bytes && !holdPersistence && f.existsSync(jsonPath)) {
        let old = null;
        try { old = JSON.parse(f.readFileSync(jsonPath, 'utf8')); } catch (e) { old = null; }
        const valid = old && typeof old === 'object' && ['kv', 'songs', 'playlists'].every((key) =>
          old[key] && typeof old[key] === 'object' && !Array.isArray(old[key]));
        if (valid) {
          const baseTime = Date.now();
          let order = 0;
          db.run('BEGIN');
          try {
            for (const [key, value] of Object.entries(old.kv)) {
              db.run('INSERT INTO kv(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', [key, JSON.stringify(value)]);
            }
            for (const [id, item] of Object.entries(old.songs)) {
              if (!item || typeof item !== 'object') continue;
              const updated = Number.isFinite(Number(item.time)) ? Number(item.time) : baseTime + (++order);
              const normalized = item.id ? item : { ...item, id };
              db.run('INSERT INTO songs(id,name,data,meta,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,data=excluded.data,meta=excluded.meta,updated_at=excluded.updated_at',
                [id, String(normalized.name || ''), JSON.stringify(normalized), JSON.stringify({ _libraryIndexV1: { updated, row: indexRow(normalized) } }), updated]);
            }
            for (const [id, item] of Object.entries(old.playlists)) {
              if (!item || typeof item !== 'object') continue;
              db.run('INSERT INTO playlists(id,name,song_ids) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,song_ids=excluded.song_ids',
                [id, String(item.name || ''), JSON.stringify(item.songIds || [])]);
            }
            db.run('COMMIT');
          } catch (e) {
            try { db.run('ROLLBACK'); } catch (_) { /* rollback best effort; original error rethrown */ }
            throw e;
          }
          try { atomicWrite(dbPath, Buffer.from(db.export())); } catch (e) {
            try { require('./log').write('WARN', 'db migration persist', String((e && e.stack) || e)); } catch (_) { /* logging is best-effort */ }
          }
        }
      }
      mode = 'sqlite';
      return db;
    } catch (e) {
      db = null;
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
  /** Ensure the on-disk library exists before an update snapshots it (fresh install
   *  may only have the in-memory SQLite schema until the first write). */
  function ensurePersisted() {
    if (holdPersistence) return false;
    if (mode === 'sqlite' && db) {
      if (!f.existsSync(dbPath)) atomicWrite(dbPath, Buffer.from(db.export()), true);
      return f.existsSync(dbPath);
    }
    if (mode === 'json') {
      if (!f.existsSync(jsonPath)) saveJson();
      return f.existsSync(jsonPath);
    }
    return false;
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

  function songById(id) {
    let old;
    if (mode === 'sqlite' && db) {
      const stmt = db.prepare('SELECT data FROM songs WHERE id = ?');
      try {
        stmt.bind([id]);
        if (stmt.step()) old = JSON.parse(stmt.get()[0]);
      } finally { stmt.free(); }
    } else if (Object.hasOwn(jsonData.songs, id)) old = jsonData.songs[id];
    return old;
  }

  function indexRow(item) {
    const { id, name, kind, size, time, dur, fp, path } = item;
    return { id, name, kind, size, time, dur, fp, path, hasBytes: !!item.bytes?.length };
  }

  function metaWithIndex(item, updated, previous = item.meta) {
    return JSON.stringify({ ...previous, _libraryIndexV1: { updated, row: indexRow(item) } });
  }

  // 版本变化时丢弃整次分页读取，避免在两页之间插入或删除后漏掉曲目。
  async function songPage(offset, revision) {
    await init();
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid song page');
    if (offset && revision !== indexRevision) return { stale: true };
    const limit = 128;
    if (mode !== 'sqlite') {
      if (!jsonKeys) jsonKeys = Object.keys(jsonData.songs);
      const rows = jsonKeys.slice(offset, offset + limit).map(id => indexRow(jsonData.songs[id]));
      return { rows, revision: indexRevision, next: offset + limit, more: offset + limit < jsonKeys.length };
    }
    const stmt = db.prepare('SELECT id, meta, updated_at FROM songs ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?');
    const items = [];
    try {
      stmt.bind([limit + 1, offset]);
      while (stmt.step()) items.push(stmt.get());
    } finally { stmt.free(); }
    const rows = [];
    let filled = false;
    for (const [id, raw, updated] of items.slice(0, limit)) {
      let meta;
      try { meta = JSON.parse(raw || '{}'); } catch (_) { meta = null; }
      const cached = meta?._libraryIndexV1;
      if (cached?.row?.id === id && cached.updated === updated) {
        rows.push(cached.row);
        continue;
      }
      // 旧数据库首读时逐条补齐摘要，不改原始 data、排序时间或损坏的记录。
      let item;
      try { item = songById(id); } catch (_) { continue; }
      if (!item?.id) continue;
      rows.push(indexRow(item));
      if (meta && typeof meta === 'object' && !Array.isArray(meta)) {
        db.run('UPDATE songs SET meta=? WHERE id=?', [metaWithIndex(item, updated, meta), id]);
        filled = true;
      }
    }
    if (filled) schedulePersist();
    return { rows, revision: indexRevision, next: offset + limit, more: items.length > limit };
  }

  async function songPut(item, backfill = false) {
    // Renderer sends compact bytes through IPC. Preserve the pre-existing
    // on-disk array format for the rollback version and JSON fallback.
    if(item?.bytes instanceof Uint8Array)item={...item,bytes:Array.from(item.bytes)};
    if (!item || !item.id) return false;
    let written = false;
    await enqueueWrite(async () => {
      await init();
      if (backfill) {
        const old = songById(item.id);
        if (old) {
          if (old.bytes?.length || !item.bytes?.length || (old.fp && old.fp !== item.fp)) return;
          item = { ...old, bytes: item.bytes };
        }
      }
      const row = JSON.stringify(item);
      const updated = Date.now();
      if (mode === 'sqlite' && db) {
        db.run('INSERT INTO songs(id,name,data,meta,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,data=excluded.data,meta=excluded.meta,updated_at=excluded.updated_at', [item.id, item.name || '', row, metaWithIndex(item, updated), updated]);
      } else {
        jsonData.songs[item.id] = item;
      }
      invalidateIndex();
      schedulePersist();
      written = true;
    });
    return written;
  }

  // Run the identity check and the write in one queue turn. A stale repair
  // must never recreate a song removed during a file picker or cloud sync.
  async function repairSong(id, expected, createPatch) {
    let outcome = { ok: false, code: 'INDEX_FAILED' };
    await enqueueWrite(async () => {
      await init();
      if (holdPersistence || exitReceipt) return;
      const old = songById(id);
      if (!old || old.id !== id || (old.kind && old.kind !== 'midi') ||
          (old.path || '') !== expected.path || (old.fp || '') !== expected.fp ||
          (old.time || 0) !== expected.time) {
        outcome = { ok: false, code: 'STALE' };
        return;
      }
      const patch = await createPatch();
      if (!patch.ok) { outcome = patch; return; }
      const next = { ...old, ...patch.fields };
      if (mode === 'sqlite' && db) {
        const updated = Date.now();
        db.run('UPDATE songs SET data=?,meta=?,updated_at=? WHERE id=?',
          [JSON.stringify(next), metaWithIndex(next, updated), updated, id]);
      } else jsonData.songs[id] = next;
      invalidateIndex();
      schedulePersist();
      outcome = { ok: true, path: next.path };
    });
    return outcome;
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

  // Drop only rows whose exact managed mirror was moved and is still absent.
  // No file operation here. Shared external sources, other types and newer
  // imports survive. Query the paged summary rather than all MIDI byte arrays.
  async function removeLibraryMirrors(paths) {
    const normalize = file => process.platform==='win32'?path.resolve(file).toLowerCase():path.resolve(file);
    const moved = new Set(paths.map(normalize));
    const deleted=[];
    if(!moved.size)return deleted;
    await enqueueWrite(async()=>{
      await init();
      if(holdPersistence||exitReceipt)throw Error('busy');
      let offset=0,revision;
      while(true){
        const page=await songPage(offset,revision);
        if(page.stale)throw Error('stale');
        for(const row of page.rows){
          if(!row.path||(row.kind&&row.kind!=='midi')||!moved.has(normalize(row.path)))continue;
          if(!fs.existsSync(row.path))deleted.push(row.id);
        }
        if(!page.more)break;
        revision=page.revision;offset=page.next;
      }
      if(!deleted.length)return;
      if(mode==='sqlite'&&db){
        db.run('BEGIN');
        try{
          for(const id of deleted)db.run('DELETE FROM songs WHERE id = ?', [id]);
          db.run('COMMIT');
        }catch(error){db.run('ROLLBACK');throw error;}
      }else for(const id of deleted)delete jsonData.songs[id];
      invalidateIndex();schedulePersist();
    });
    return deleted;
  }

  async function songDelete(id) {
    await enqueueWrite(async () => {
      await init();
      if (mode === 'sqlite' && db) {
        db.run('DELETE FROM songs WHERE id = ?', [id]);
      } else {
        delete jsonData.songs[id];
      }
      invalidateIndex();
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
    ipcMain.handle('db:songs:page', (_e, offset, revision) => songPage(offset, revision));
    ipcMain.handle('db:songs:get', async (_e, id) => {
      await init();
      return typeof id === 'string' ? songById(id) || null : null;
    });
    ipcMain.handle('db:songs:put', (_e, item, backfill) => songPut(item, backfill === true));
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

  return { expectUpdateExit, verifyUpdateDatabase, commitUpdate, ensurePersisted, init, status, kvGet, kvSet, songPut, repairSong, songsAll, songPage, songDelete, removeLibraryMirrors, playlistPut, playlistsAll, registerDbIpc, close, cloudSongPut, cloudSongsDirPath };
}

module.exports = { createDbService };
