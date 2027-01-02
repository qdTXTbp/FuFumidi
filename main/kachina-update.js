'use strict';

// ============================================================
// Kachina 更新器交接（应用侧）：启动前准备、启动确认、就绪应答
// ============================================================
// 应用内更新全部交给随包携带的 Kachina（FuFumidi.update.exe）：
//   spawn: -I --source <id> --auto-relaunch --state-dir <dir> --backup-file <db>
// Kachina 在提交前把将被替换的程序文件和曲库备份到 <stateDir>/backup，
// 更新完成后以环境变量 FUFUMIDI_KACHINA_TOKEN / STATE / VERSION 启动新版本；
// 新版本在这里完成启动校验，UI 就绪后写 <stateDir>/ready（内容为 token），
// Kachina 确认成功后清理备份并写 result.json {phase:"complete"}；
// 新版本提前退出/报告失败/超时，则回滚程序与曲库并重启旧版本，写 rolledBack。
// ============================================================

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { checkRuntimeRequirements } = require('./update-transaction');
const Offline = require('./update-offline');

const STATE_DIR_NAME = 'kachina-update';
const RESULT_FILE = 'result.json';
const READY_FILE = 'ready';
const FAILED_FILE = 'failed';
const MANIFEST_REL = path.join('backup', 'manifest.json');
// 随包携带的更新器副本（gzip）：位于 resources/app.asar.unpacked/updater/。
// 由 scripts/build-kachina.ps1 在 gen 之前生成并进入元数据 hashed，每次更新都会同步。
const UPDATER_BLOB_REL = path.join('app.asar.unpacked', 'updater', 'FuFumidi.update.exe.gz');

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function stateDir(app) {
  return path.join(app.getPath('userData'), STATE_DIR_NAME);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (_) {
    return null;
  }
}

function readResult(app) {
  return readJson(path.join(stateDir(app), RESULT_FILE));
}

function readManifest(app) {
  return readJson(path.join(stateDir(app), MANIFEST_REL));
}

function samePath(a, b) {
  const norm = (p) => {
    try { return path.resolve(String(p || '')).toLowerCase(); }
    catch (_) { return String(p || '').toLowerCase(); }
  };
  return norm(a) === norm(b);
}

/**
 * 把安装根目录的 FuFumidi.update.exe 与随包携带的更新器副本同步。
 * 旧事务更新（≤7.9.1 升级）不会替换根部更新器；主程序在启动与拉更新前以此自愈，
 * 确保本机更新器始终与当前应用随包的二进制一致（新协议/验签/自动重启能力）。
 * 返回 { ok, updated?, skipped?, error?, target? }；任何失败都不会删除旧更新器。
 */
function syncBundledUpdater(options = {}) {
  const { app } = options;
  const platform = options.platform || process.platform;
  if (platform !== 'win32') return { ok: true, skipped: 'non-win32' };
  if (!app || !app.isPackaged) return { ok: true, skipped: 'unpackaged' };
  const env = options.env || process.env;
  // 更新会话启动确认期间更新器仍在运行，且它刚替换过自身，不要覆盖。
  if (env.FUFUMIDI_KACHINA_TOKEN || env.FUFUMIDI_UPDATE_TOKEN) return { ok: true, skipped: 'update-session' };
  const resourcesRoot = options.resourcesRoot || env.FUFUMIDI_RESOURCES_ROOT
    || (typeof process.resourcesPath === 'string' ? process.resourcesPath : '');
  if (!resourcesRoot) return { ok: true, skipped: 'no-resources-root' };
  const installRoot = options.installRoot || env.FUFUMIDI_INSTALL_ROOT || path.dirname(process.execPath);
  const blobPath = path.join(resourcesRoot, UPDATER_BLOB_REL);
  let packed;
  try { packed = fs.readFileSync(blobPath); }
  catch (_) { return { ok: true, skipped: 'no-bundled-updater' }; }
  let bundled;
  try { bundled = zlib.gunzipSync(packed); }
  catch (error) {
    return { ok: false, error: '随包更新器副本损坏：' + String((error && error.message) || error) };
  }
  const target = path.join(installRoot, 'FuFumidi.update.exe');
  let current = null;
  try { current = fs.readFileSync(target); } catch (_) { current = null; }
  if (current && current.length === bundled.length && sha256(current) === sha256(bundled)) {
    return { ok: true, updated: false, target };
  }
  const tmp = target + '.sync-' + process.pid + '-' + Date.now() + '.tmp';
  try {
    fs.mkdirSync(installRoot, { recursive: true });
    fs.writeFileSync(tmp, bundled);
    fs.renameSync(tmp, target);
    return { ok: true, updated: true, target };
  } catch (error) {
    try { fs.unlinkSync(tmp); } catch (_) { /* 临时文件不存在即可 */ }
    return { ok: false, error: String((error && error.message) || error), target };
  }
}

/** 启动 Kachina 前由主进程调用：返回状态目录、备份文件列表（曲库 SQLite/JSON）。 */
async function prepareLaunch({ app, db }) {
  const dir = stateDir(app);
  fs.mkdirSync(dir, { recursive: true });
  for (const name of [READY_FILE, FAILED_FILE]) {
    try { fs.unlinkSync(path.join(dir, name)); } catch (_) { /* 不存在即可 */ }
  }
  const files = [];
  // 曲库无法写盘时中止更新：更新器需要在提交前备份曲库，磁盘只读/满会让
  // 回滚失去数据保障（与原事务更新的 ensurePersisted 保护一致）。
  if (db && typeof db.ensurePersisted === 'function') {
    const writable = await db.ensurePersisted();
    if (writable === false) throw new Error('当前曲库无法写入磁盘，已中止更新');
  }
  try {
    const status = db && typeof db.status === 'function' ? await db.status() : null;
    for (const p of [status && status.dbPath, status && status.jsonPath]) {
      if (p && !files.some((f) => samePath(f, p))) files.push(p);
    }
  } catch (_) { /* 曲库尚未初始化时不备份数据库，仅更新程序 */ }
  return { stateDir: dir, backupFiles: files };
}

/** 新版本启动校验（在 Kachina 自动更新启动确认阶段由主进程调用）。 */
async function verifyStartup({ app, dataRoot, db, token, stateDir: stateArg }) {
  if (!token || !stateArg) throw new Error('Missing Kachina update credentials');
  const dir = path.resolve(stateArg);
  const manifest = readJson(path.join(dir, MANIFEST_REL));
  if (!manifest || manifest.token !== token) throw new Error('Update confirmation token mismatch');
  if (String(manifest.version) !== String(app.getVersion())) throw new Error('Update version mismatch');
  const root = path.dirname(process.execPath);
  checkRuntimeRequirements(root, app.getAppPath ? app.getAppPath() : path.join(root, 'resources', 'app.asar'));
  const offline = Offline.applicable(app.getVersion());
  if (offline) Offline.preflight(root, dataRoot);
  fs.accessSync(dataRoot, fs.constants.R_OK);
  const status = await db.status();
  if (!status || !status.ok) throw new Error('Unable to open library');
  const dbFile = status.mode === 'sqlite' ? status.dbPath : status.jsonPath;
  const entry = (Array.isArray(manifest.data_files) ? manifest.data_files : [])
    .find((item) => item && samePath(item.original, dbFile));
  if (entry && entry.existed) {
    if (!entry.sha256) throw new Error('Missing library digest in update manifest');
    await db.verifyUpdateDatabase(dbFile, entry.sha256);
  }
  return { kachina: true, token, stateDir: dir, dataRoot, offlineDataRoot: offline ? dataRoot : undefined, version: manifest.version };
}

/** UI 就绪后由主进程调用：写 ready 令牌，释放数据库更新锁，恢复离线补件。 */
function acknowledge({ stateDir: stateArg, token, db, dataRoot, offlineDataRoot }) {
  const dir = path.resolve(stateArg);
  fs.mkdirSync(dir, { recursive: true });
  const ready = path.join(dir, READY_FILE);
  const tmp = path.join(dir, READY_FILE + '.tmp-' + process.pid);
  fs.writeFileSync(tmp, String(token), 'utf8');
  try { fs.renameSync(tmp, ready); }
  catch (_) {
    try { fs.unlinkSync(ready); } catch (__) { /* 不存在即可 */ }
    fs.renameSync(tmp, ready);
  }
  try { if (db && typeof db.commitUpdate === 'function') db.commitUpdate(); } catch (_) { /* 不影响就绪回执 */ }
  if (offlineDataRoot) {
    try { Offline.resume(path.dirname(process.execPath), () => offlineDataRoot); } catch (_) { /* 下次启动重试 */ }
  }
}

/** 启动校验失败时通知 Kachina 立即回滚。 */
function reportFailure({ stateDir: stateArg, token, error }) {
  if (!stateArg) return;
  try {
    const dir = path.resolve(stateArg);
    fs.mkdirSync(dir, { recursive: true });
    const message = String((error && (error.stack || error.message)) || error || 'startup verification failed');
    fs.writeFileSync(path.join(dir, FAILED_FILE), String(token || '') + '\n' + message, 'utf8');
  } catch (_) { /* 写失败时进程退出也会触发回滚 */ }
}

module.exports = {
  STATE_DIR_NAME,
  UPDATER_BLOB_REL,
  stateDir,
  readResult,
  readManifest,
  syncBundledUpdater,
  prepareLaunch,
  verifyStartup,
  acknowledge,
  reportFailure,
};
