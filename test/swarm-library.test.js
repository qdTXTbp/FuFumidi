'use strict';
// L58 · 曲库修复（main/library.js + main/db.js 真实 IPC 处理器 + 隔离数据根/SQLite）
// 运行：node --test test/swarm-library.test.js
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

// 隔离数据根：Paths.midiDir() 落在临时目录，绝不触碰真实曲库。
const DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-swarm-library-root-'));
process.env.FUFUMIDI_E2E_DATA_ROOT = DATA_ROOT;
const Paths = require('../main/paths.js');
const { registerLibraryIpc } = require('../main/library.js');
const { createDbService } = require('../main/db.js');

after(() => { try { fs.rmSync(DATA_ROOT, { recursive: true, force: true }); } catch (_) {} });

function tmpDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-swarm-' + prefix + '-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} });
  return dir;
}
function cleanMidiRoot() {
  const root = Paths.midiDir();
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
  return root;
}
function midiBytes(tag, extra = 24) {
  const head = Buffer.from('MThd\x00\x00\x00\x06\x00\x01\x00\x01\x01\xe0', 'latin1');
  const fill = Buffer.alloc(extra); for (let i = 0; i < extra; i++) fill[i] = (tag.charCodeAt(i % tag.length) + i * 7) & 0xff;
  return Buffer.concat([head, fill]);
}
function wrapFs(promisesOverride = {}) {
  const p = Object.create(fs.promises);
  Object.assign(p, promisesOverride);
  return new Proxy(fs, {
    get(target, prop) {
      if (prop === 'promises') return p;
      const v = Reflect.get(target, prop);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}
function setup(t, fsLike = fs) {
  const userData = tmpDir(t, 'userdata');
  const db = createDbService({ app: { getPath: () => userData }, path, fs });
  const handlers = new Map();
  const root = cleanMidiRoot();
  registerLibraryIpc({
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    path, fs: fsLike, db,
    shell: { showItemInFolder() {}, openPath: async () => '' },
    rustInvoke: undefined,
  });
  const call = (name, ...args) => handlers.get(name)({}, ...args);
  return { db, call, root, userData };
}
const bytesHash = (b) => crypto.createHash('sha256').update(b).digest('hex');

/* ---------------------------------------------------------------------- */
test('曲库修复：备份恢复成功，写入真实 .mid 并把曲目记录更新到实际路径', async (t) => {
  const { db, call, root } = setup(t);
  try {
    const oldBytes = midiBytes('old');
    await db.songPut({ id: 's1', name: '恢复测试曲', size: oldBytes.length, time: 111, dur: 12, fp: 'old-fp', path: '', bytes: Array.from(oldBytes) });
    const backup = midiBytes('backup-new', 40);
    const r = await call('library:restoreMidi', {
      id: 's1', name: '恢复测试曲', expected: { path: '', fp: 'old-fp', time: 111, missing: true },
      bytes: new Uint8Array(backup), fp: 'new-fp', dur: 12, time: 111,
    });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.ok(r.path.startsWith(root), '落点必须在曲库 midi/ 内：' + r.path);
    assert.equal(path.basename(r.path), '恢复测试曲.mid');
    assert.equal(bytesHash(fs.readFileSync(r.path)), bytesHash(backup));
    const rows = await db.songsAll();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].path, r.path, '歌曲记录更新为实际文件路径');
    assert.equal(rows[0].fp, 'new-fp');
    assert.deepEqual(rows[0].bytes, Array.from(backup));
    assert.equal((await call('library:hasMidi', r.path)).exists, true);
    // 同一 expected 再次请求应 STALE（状态已经变化，不能重复重建）
    const stale = await call('library:restoreMidi', {
      id: 's1', name: '恢复测试曲', expected: { path: '', fp: 'old-fp', time: 111, missing: true },
      bytes: new Uint8Array(backup), fp: 'new-fp', dur: 12, time: 111,
    });
    assert.equal(stale.ok, false);
    assert.equal(stale.code, 'STALE');
  } finally { await db.close(); }
});

/* ---------------------------------------------------------------------- */
test('曲库修复：写盘抛错 → WRITE_FAILED，删除半成品，曲目原记录保留', async (t) => {
  const root = cleanMidiRoot();
  const target = path.join(root, '失败曲.mid');
  const open = async (p, flags) => {
    const h = await fs.promises.open(p, flags);
    if (path.resolve(String(p)) !== path.resolve(target)) return h;
    return {
      writeFile: async (bytes) => { await fs.promises.writeFile(p, Buffer.from(bytes).subarray(0, 5)); throw new Error('EIO injected'); },
      sync: async () => { try { await h.sync(); } catch (_) {} },
      close: async () => { try { await h.close(); } catch (_) {} },
    };
  };
  const userData = tmpDir(t, 'userdata');
  const db = createDbService({ app: { getPath: () => userData }, path, fs });
  const handlers = new Map();
  registerLibraryIpc({
    ipcMain: { handle: (n, fn) => handlers.set(n, fn) }, path, fs: wrapFs({ open }), db,
    shell: { showItemInFolder() {}, openPath: async () => '' }, rustInvoke: undefined,
  });
  const call = (n, ...a) => handlers.get(n)({}, ...a);
  try {
    const oldBytes = midiBytes('orig');
    await db.songPut({ id: 'fail', name: '失败曲', size: oldBytes.length, time: 7, dur: 3, fp: 'fp-fail', path: '', bytes: Array.from(oldBytes) });
    const backup = midiBytes('newfail', 30);
    const r = await call('library:restoreMidi', {
      id: 'fail', name: '失败曲', expected: { path: '', fp: 'fp-fail', time: 7, missing: true },
      bytes: new Uint8Array(backup), fp: 'fp2', dur: 3, time: 7,
    });
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.equal(r.code, 'WRITE_FAILED');
    assert.equal(fs.existsSync(target), false, '写入失败后不得留下半成品 MIDI');
    const rows = await db.songsAll();
    assert.equal(rows.length, 1, '曲目不丢');
    assert.equal(rows[0].path, '', '原记录保留（未更新为坏路径）');
    assert.equal(rows[0].fp, 'fp-fail');
    assert.equal(rows[0].time, 7);
  } finally { await db.close(); }
});

/* ---------------------------------------------------------------------- */
test('曲库修复：写入后校验不一致 → WRITE_FAILED 并删除半成品，原记录保留', async (t) => {
  const root = cleanMidiRoot();
  const target = path.join(root, '校验曲.mid');
  const open = async (p, flags) => {
    if (path.resolve(String(p)) !== path.resolve(target)) return fs.promises.open(p, flags);
    const h = await fs.promises.open(p, flags);
    return {
      writeFile: async (bytes) => {
        const b = Buffer.from(bytes); b[b.length - 1] ^= 0xff; // 同长度但内容不同 → sameContent 校验失败
        await h.writeFile(b);
      },
      sync: async () => h.sync(),
      close: async () => { try { await h.close(); } catch (_) {} },
    };
  };
  const userData = tmpDir(t, 'userdata');
  const db = createDbService({ app: { getPath: () => userData }, path, fs });
  const handlers = new Map();
  registerLibraryIpc({
    ipcMain: { handle: (n, fn) => handlers.set(n, fn) }, path, fs: wrapFs({ open }), db,
    shell: { showItemInFolder() {}, openPath: async () => '' }, rustInvoke: undefined,
  });
  const call = (n, ...a) => handlers.get(n)({}, ...a);
  try {
    const oldBytes = midiBytes('orig2');
    await db.songPut({ id: 'verify', name: '校验曲', size: oldBytes.length, time: 9, dur: 3, fp: 'fp-verify', path: '', bytes: Array.from(oldBytes) });
    const backup = midiBytes('verifynew', 28);
    const r = await call('library:restoreMidi', {
      id: 'verify', name: '校验曲', expected: { path: '', fp: 'fp-verify', time: 9, missing: true },
      bytes: new Uint8Array(backup), fp: 'fp-verify-new', dur: 3, time: 9,
    });
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.equal(r.code, 'WRITE_FAILED');
    assert.equal(fs.existsSync(target), false, '校验失败必须删除刚创建的半成品 MIDI');
    const rows = await db.songsAll();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].path, '');
    assert.equal(rows[0].fp, 'fp-verify');
  } finally { await db.close(); }
});

/* ---------------------------------------------------------------------- */
test('只读磁盘/EACCES：WRITE_FAILED 且原记录保留；checkMidi 区分 missing 与 inaccessible', async (t) => {
  const root = cleanMidiRoot();
  const deniedTarget = path.join(root, '只读曲.mid');
  const open = async (p, flags) => {
    if (path.resolve(String(p)) === path.resolve(deniedTarget)) {
      const e = new Error('EACCES: permission denied (injected readonly)'); e.code = 'EACCES'; throw e;
    }
    return fs.promises.open(p, flags);
  };
  const userData = tmpDir(t, 'userdata');
  const db = createDbService({ app: { getPath: () => userData }, path, fs });
  const handlers = new Map();
  const existing = path.join(root, '可读曲.mid');
  const inaccessiblePath = path.join(root, '暂不可访问曲.mid');
  const missingPath = path.join(root, '已丢失曲.mid');
  fs.writeFileSync(existing, midiBytes('readable'));
  fs.writeFileSync(inaccessiblePath, midiBytes('locked'));
  const stat = async (p) => {
    const rp = path.resolve(String(p));
    if (rp === path.resolve(inaccessiblePath)) { const e = new Error('EPERM injected'); e.code = 'EPERM'; throw e; }
    if (rp === path.resolve(missingPath)) { const e = new Error('ENOENT injected'); e.code = 'ENOENT'; throw e; }
    return fs.promises.stat(p);
  };
  registerLibraryIpc({
    ipcMain: { handle: (n, fn) => handlers.set(n, fn) }, path, fs: wrapFs({ open, stat }), db,
    shell: { showItemInFolder() {}, openPath: async () => '' }, rustInvoke: undefined,
  });
  const call = (n, ...a) => handlers.get(n)({}, ...a);
  try {
    const oldBytes = midiBytes('orig3');
    await db.songPut({ id: 'ro', name: '只读曲', size: oldBytes.length, time: 5, dur: 3, fp: 'fp-ro', path: '', bytes: Array.from(oldBytes) });
    const backup = midiBytes('ro-backup', 26);
    const r = await call('library:restoreMidi', {
      id: 'ro', name: '只读曲', expected: { path: '', fp: 'fp-ro', time: 5, missing: true },
      bytes: new Uint8Array(backup), fp: 'fp-ro2', dur: 3, time: 5,
    });
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.equal(r.code, 'WRITE_FAILED');
    assert.equal(fs.existsSync(deniedTarget), false);
    const rows = await db.songsAll();
    assert.equal(rows.length, 1, '只读失败后曲目仍在曲库');
    assert.equal(rows[0].fp, 'fp-ro');
    assert.equal(rows[0].path, '');

    const check = await call('library:checkMidi', [
      { id: 'ok', name: '可读', path: existing },
      { id: 'locked', name: '暂不可访问', path: inaccessiblePath },
      { id: 'gone', name: '已丢失', path: missingPath },
      { id: 'outside', name: '库外', path: path.join(os.tmpdir(), 'not-in-library.mid') },
    ]);
    assert.equal(check.ok, true);
    assert.deepEqual(check.missing.map(x => x.id).sort(), ['gone', 'outside'], '只有 ENOENT/库外才算 missing');
    assert.deepEqual(check.inaccessible.map(x => x.id), ['locked'], 'EACCES/EPERM 不得判成丢失');
  } finally { await db.close(); }
});

/* ---------------------------------------------------------------------- */
test('目标已占用不覆盖：原路径重新出现返回 STALE；同名不同内容自动加序号', async (t) => {
  const { db, call, root } = setup(t);
  try {
    const oldBytes = midiBytes('stale-old');
    // 情况 A：expected.missing=true，但预期路径上的文件又出现了（别的进程恢复/用户放回）→ STALE
    const reappeared = path.join(root, '重新出现曲.mid');
    fs.writeFileSync(reappeared, midiBytes('reappeared-other'));
    const reappearedBytes = fs.readFileSync(reappeared);
    await db.songPut({ id: 'stale', name: '重新出现曲', size: oldBytes.length, time: 21, dur: 4, fp: 'fp-stale', path: reappeared, bytes: Array.from(oldBytes) });
    const r1 = await call('library:restoreMidi', {
      id: 'stale', name: '重新出现曲', expected: { path: reappeared, fp: 'fp-stale', time: 21, missing: true },
      bytes: new Uint8Array(midiBytes('should-not-write')), fp: 'fp-stale2', dur: 4, time: 21,
    });
    assert.equal(r1.ok, false, JSON.stringify(r1));
    assert.equal(r1.code, 'STALE');
    assert.equal(bytesHash(fs.readFileSync(reappeared)), bytesHash(reappearedBytes), '目标已占用时不得覆盖');
    let rows = await db.songsAll();
    assert.equal(rows.find(x => x.id === 'stale').path, reappeared);

    // 情况 B：同名文件已被另一个曲目占用 → 新文件用 "(1)" 序号，不覆盖已有文件
    const occupied = path.join(root, '同名曲.mid');
    fs.writeFileSync(occupied, midiBytes('other-owner'));
    const occupiedBytes = fs.readFileSync(occupied);
    await db.songPut({ id: 'occ', name: '同名曲', size: 10, time: 22, dur: 4, fp: 'fp-occ', path: '', bytes: Array.from(oldBytes) });
    const mine = midiBytes('my-backup', 44);
    const r2 = await call('library:restoreMidi', {
      id: 'occ', name: '同名曲', expected: { path: '', fp: 'fp-occ', time: 22, missing: true },
      bytes: new Uint8Array(mine), fp: 'fp-occ2', dur: 4, time: 22,
    });
    assert.equal(r2.ok, true, JSON.stringify(r2));
    assert.notEqual(path.resolve(r2.path), path.resolve(occupied), '不得覆盖已被占用的目标文件');
    assert.equal(path.basename(r2.path), '同名曲 (1).mid');
    assert.equal(bytesHash(fs.readFileSync(occupied)), bytesHash(occupiedBytes), '原有占用文件字节不变');
    assert.equal(bytesHash(fs.readFileSync(r2.path)), bytesHash(mine));
    rows = await db.songsAll();
    assert.equal(rows.find(x => x.id === 'occ').path, r2.path);
    assert.equal(rows.find(x => x.id === 'occ').fp, 'fp-occ2');
  } finally { await db.close(); }
});
