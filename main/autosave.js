// ============================================================
// 自动保存草稿（P0-2 的主进程存储层）
// ============================================================
// 只做「字节落盘」这一件事：前端给 docId + 可序列化模型，这里原子写入数据根的
// temp/autosave/<safeId>.json，并提供 list/read/clear 给崩溃恢复 UI。
//
// 约定：
//   · **不覆盖用户工程文件**：草稿永远在 temp/autosave 下，恢复与否由用户决定；
//   · 原子写：先写 .tmp 再 rename，进程被杀不会留下半个 JSON 被当成有效草稿；
//   · 大小上限 32MB：超过说明存错对象了（例如把音频字节塞进来），直接拒绝；
//   · docId 可以是任意字符串，文件名用安全化后的 id（不可打印字符走 sha1 前缀）。
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_BYTES = 32 * 1024 * 1024;
const SAFE_RE = /^[A-Za-z0-9._-]{1,120}$/;

function safeId(docId) {
  const s = String(docId == null ? "" : docId);
  if (SAFE_RE.test(s)) return s;
  return "h_" + crypto.createHash("sha1").update(s).digest("hex").slice(0, 16);
}
function autosaveDir(root) { return path.join(root, "autosave"); }
function ensureDir(dir) { fs.mkdirSync(dir, { recursive: true }); return dir; }

function writeAutosave(root, docId, model, meta) {
  const dir = ensureDir(autosaveDir(root));
  const id = safeId(docId);
  let payload;
  try {
    const ts = Date.now();
    payload = JSON.stringify({ format: "fufumidi-autosave", version: 1, docId: String(docId), ts, meta: meta || {}, data: model });
  } catch (e) { return { ok: false, error: "草稿无法序列化：" + String((e && e.message) || e) }; }
  const bytes = Buffer.byteLength(payload, "utf8");
  if (bytes > MAX_BYTES) return { ok: false, error: "草稿过大（" + (bytes / 1048576).toFixed(1) + "MB > 32MB），已拒绝写入" };
  const file = path.join(dir, id + ".json");
  const tmp = file + ".tmp";
  try {
    fs.writeFileSync(tmp, payload, "utf8");
    fs.renameSync(tmp, file);
    return { ok: true, path: file, ts: JSON.parse(payload).ts, bytes };
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
    return { ok: false, error: String((e && e.message) || e) };
  }
}

/** 异步版本：JSON 序列化仍在主线程，但 32MB 写盘挪到 libuv，不再同步阻塞 IPC。 */
const queues = new Map();
function serialize(root, docId, action) {
  const key = path.join(autosaveDir(root), safeId(docId)).toLowerCase();
  const job = (queues.get(key) || Promise.resolve()).then(action, action);
  queues.set(key, job);
  return job.finally(() => { if (queues.get(key) === job) queues.delete(key); });
}

function historyDir(root, docId) {
  return path.join(autosaveDir(root), '.history', 'doc-' + safeId(docId));
}
const REVISION = /^\d{13}-[a-f0-9]{12}\.json$/;
async function revisions(root, docId) {
  try {
    const names = await fs.promises.readdir(historyDir(root, docId));
    return names.filter(name => REVISION.test(name)).sort().reverse();
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}
async function archiveCurrent(root, docId, file) {
  const dir = historyDir(root, docId);
  const name = Date.now() + '-' + crypto.randomBytes(6).toString('hex') + '.json';
  await fs.promises.mkdir(dir, { recursive: true });
  try { await fs.promises.copyFile(file, path.join(dir, name), fs.constants.COPYFILE_EXCL); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  for (const old of (await revisions(root, docId)).slice(5)) {
    await fs.promises.unlink(path.join(dir, old));
  }
}
async function readRevision(root, docId, name) {
  if (!name) return readAutosave(root, docId);
  if (!REVISION.test(name)) return { ok: false, error: 'Invalid revision' };
  try {
    const file = path.join(historyDir(root, docId), name);
    const j = JSON.parse(await fs.promises.readFile(file, 'utf8'));
    if (j.format !== 'fufumidi-autosave' || j.docId !== docId || j.version !== 1) throw Error('Invalid draft');
    return { ok: true, data: j.data, ts: j.ts, meta: j.meta, docId };
  } catch (error) { return { ok: false, error: error.message }; }
}
async function listRevisions(root, docId) {
  const out = [];
  for (const name of await revisions(root, docId)) {
    const item = await readRevision(root, docId, name);
    if (item.ok) out.push({ name, ts: item.ts, meta: item.meta });
  }
  return out;
}
function writeAutosaveAsync(root, docId, model, meta) {
  return serialize(root, docId, () => saveQueued(root, docId, model, meta));
}
async function saveQueued(root, docId, model, meta) {
  const dir = ensureDir(autosaveDir(root));
  const id = safeId(docId);
  let payload;
  try {
    const ts = Date.now();
    payload = JSON.stringify({ format: "fufumidi-autosave", version: 1, docId: String(docId), ts, meta: meta || {}, data: model });
  } catch (e) { return { ok: false, error: "草稿无法序列化：" + String((e && e.message) || e) }; }
  const bytes = Buffer.byteLength(payload, "utf8");
  if (bytes > MAX_BYTES) return { ok: false, error: "草稿过大（" + (bytes / 1048576).toFixed(1) + "MB > 32MB），已拒绝写入" };
  const file = path.join(dir, id + ".json");
  const tmp = file + ".tmp";
  try {
    await fs.promises.writeFile(tmp, payload, "utf8");
    await archiveCurrent(root, docId, file);
    await fs.promises.rename(tmp, file);
    return { ok: true, path: file, ts: JSON.parse(payload).ts, bytes };
  } catch (e) {
    try { await fs.promises.unlink(tmp); } catch (_) { try { require('./log').write('WARN', 'optional failure', String((_ && _.stack) || _)); } catch (_) { /* log failure ignored */ } }
    return { ok: false, error: String((e && e.message) || e) };
  }
}

function listAutosaves(root) {
  const dir = autosaveDir(root);
  let names = [];
  try { names = fs.readdirSync(dir); } catch (_) { return []; }
  const out = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const fp = path.join(dir, name);
    try {
      const st = fs.statSync(fp);
      const raw = fs.readFileSync(fp, "utf8");
      const j = JSON.parse(raw);
      if (!j || j.format !== "fufumidi-autosave") continue;
      out.push({
        docId: j.docId,
        id: name.slice(0, -5),
        ts: j.ts || st.mtimeMs,
        meta: j.meta || {},
        bytes: st.size,
        path: fp,
      });
    } catch (_) { /* 坏草稿跳过，不让一份损坏文件拖垮恢复列表 */ }
  }
  out.sort((a, b) => b.ts - a.ts);
  return out;
}

function readAutosave(root, docId) {
  const fp = path.join(autosaveDir(root), safeId(docId) + ".json");
  try {
    const j = JSON.parse(fs.readFileSync(fp, "utf8"));
    if (!j || j.format !== "fufumidi-autosave") return { ok: false, error: "不是自动保存草稿" };
    return { ok: true, docId: j.docId, ts: j.ts, meta: j.meta || {}, data: j.data, path: fp };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}

function clearAutosave(root, docId) {
  const fp = path.join(autosaveDir(root), safeId(docId) + ".json");
  try { fs.unlinkSync(fp); return { ok: true, removed: true }; }
  catch (e) { return { ok: true, removed: false }; }
}

/** 注册 IPC（由 main/project.js 调用；root 一般是 Paths.tempDir()） */
function registerAutosaveIpc({ ipcMain, root }) {
  if (!ipcMain || !root) return;
  ipcMain.handle("autosave:write", (_e, payload) => {
    const p = payload || {};
    if (p.docId == null) return { ok: false, error: "缺少 docId" };
    return writeAutosaveAsync(root, p.docId, p.model, p.meta);
  });
  ipcMain.handle("autosave:list", () => listAutosaves(root));
  ipcMain.handle("autosave:history", (_e, docId) => serialize(root, docId, () => listRevisions(root, docId)));
  ipcMain.handle("autosave:read", (_e, docId, name) => serialize(root, docId, () => readRevision(root, docId, name)));
  ipcMain.handle("autosave:clear", (_e, docId) => serialize(root, docId, async () => {
    for (const name of await revisions(root, docId)) await fs.promises.unlink(path.join(historyDir(root, docId), name));
    return clearAutosave(root, docId);
  }));
}

module.exports = { writeAutosave, writeAutosaveAsync, listAutosaves, readAutosave, clearAutosave, registerAutosaveIpc, autosaveDir, safeId, MAX_BYTES };