// ============================================================
// P0-4 导出落盘服务（main/export.js）
// ============================================================
// 职责：把渲染进程编码好的字节 + 元数据落盘，写同名 .manifest.json 供核对/复现。
//   · 原子写：先写 .tmp 再 rename（导出一半被杀不会留下半个 WAV）；
//   · 命名安全化：去掉 Windows 非法字符、控制字符、结尾点空格；
//   · 纯函数（sanitizeName / buildManifest / writeExport）不 require electron，
//     方便 scripts/test-export.mjs 直接单测；electron 只在 registerExportIpc 里用。
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { writeVerifiedZip } = require('./export-archive');
const { exportDefaultDir } = require('./export-dir');
const { isCompressedFormat, extFor, encodeAudio } = require('./audio-encode');

const MAX_BYTES = 2 * 1024 * 1024 * 1024;   // 内存导出上限，时长取决于采样率、声道数和位深

function exportBytes(value, limit = MAX_BYTES, error = '文件过大（> 2GB）') {
  // Reject oversized IPC arrays before making another copy in the main process.
  if ((Array.isArray(value) ? value.length : value?.byteLength) > limit) throw new Error(error);
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value || []);
  if (bytes.length > limit) throw new Error(error);
  return bytes;
}

/** Windows 文件名安全化：非法字符替换为 _，去控制字符，压缩空白，去结尾点/空格 */
function sanitizeName(name, ext) {
  let base = String(name == null ? '' : name).replace(/\.[^.\\/]+$/, '');   // 去掉自带扩展名
  base = base.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim();
  base = base.replace(/[. ]+$/, '');
  if (!base) base = 'export';
  if (base.length > 120) base = base.slice(0, 120);
  const e = String(ext || 'wav').replace(/^\./, '').replace(/[^a-zA-Z0-9]/g, '') || 'wav';
  return base + '.' + e;
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/** 构造 manifest（纯函数；不含时间戳以外的环境信息） */
function buildManifest(o = {}) {
  const bytes = o.bytes || Buffer.alloc(0);
  const fileName = o.fileName || sanitizeName(o.name, o.ext);
  return {
    format: 'fufumidi-export',
    version: 1,
    createdAt: new Date(o.now == null ? Date.now() : o.now).toISOString(),
    file: { name: fileName, size: bytes.length, sha256: sha256(bytes) },
    audio: {
      format: o.format || 'wav',
      bitDepth: o.bitDepth == null ? 16 : o.bitDepth,
      sampleRate: o.sampleRate == null ? 44100 : o.sampleRate,
      channels: o.channels == null ? 2 : o.channels,
      durationSec: o.durationSec == null ? null : Math.round(o.durationSec * 1000) / 1000,
      lufs: o.lufs == null ? null : Math.round(o.lufs * 10) / 10,
      peakDb: o.peakDb == null ? null : Math.round(o.peakDb * 100) / 100,
      targetLufs: o.targetLufs == null ? null : o.targetLufs,
    },
    source: { name: o.sourceName || '', app: o.appVersion || '' },
  };
}

/** Make a last-good copy without removing the live file. Hard links are free on
 * NTFS; other filesystems fall back to an exclusive full copy. */
function backupExistingFile(src, dst) {
  try { fs.linkSync(src, dst); return; } catch (e) { /* unsupported filesystem or denied */ }
  fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL);
}

/** 记录一条非致命的清理告警：进入返回值，并写主进程日志（日志失败不得影响导出）。 */
function noteCleanupWarning(warnings, kind, file, err) {
  const item = { kind: kind, path: file, error: String((err && err.message) || err) };
  warnings.push(item);
  try { require('./log').write('WARN', 'export cleanup: ' + kind, JSON.stringify(item)); }
  catch (_) { /* logging must never throw or break an export */ }
  return item;
}

/**
 * 原子写导出文件 + sidecar manifest。
 * @param {{dir:string, name:string, ext?:string, bytes:Buffer|Uint8Array, manifest:object}} o
 * @returns {{ok:boolean, path?:string, manifestPath?:string, error?:string, recoveryBackups?:string[], cleanupWarnings?:Array<{kind:string,path:string,error:string}>}}
 */

function writeExport(o = {}) {
  const dir = o.dir;
  if (!dir) return { ok: false, error: '缺少导出目录' };
  const buf = exportBytes(o.bytes);
  if (!buf.length) return { ok: false, error: '没有可写出的音频数据' };
  const fileName = o.fileName ? path.basename(o.fileName) : sanitizeName(o.name, o.ext);
  const target = path.join(dir, fileName);
  const tmp = path.join(dir, '.' + crypto.randomUUID() + '.tmp');
  const mt = tmp + '.manifest';
  const manifestPath = target.replace(/\.[^.]+$/, '') + '.manifest.json';
  const backupTarget = tmp + '.bak';
  const backupManifest = tmp + '.mbak';
  let backedTarget = false, backedManifest = false, publishedTarget = false, publishedManifest = false;
  const cleanupWarnings = [];
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmp, buf);
    const manifest = o.manifest || buildManifest({ bytes: buf, fileName, name: o.name, ext: o.ext });
    manifest.file = manifest.file || { name: fileName, size: buf.length, sha256: sha256(buf) };
    manifest.file.path = target;
    manifest.file.name = fileName;
    fs.writeFileSync(mt, JSON.stringify(manifest, null, 2), 'utf8');
    const oldTarget = fs.lstatSync(target, { throwIfNoEntry: false });
    const oldManifest = fs.lstatSync(manifestPath, { throwIfNoEntry: false });
    if (oldTarget && !oldTarget.isFile()) throw new Error('导出目标不是普通文件');
    if (oldManifest && !oldManifest.isFile()) throw new Error('导出清单目标不是普通文件');
    // Keep the old pair recoverable without removing it first. The backup is a
    // hard link where possible (or an exclusive copy), so a crash between backup
    // and publication still leaves the live target/manifest in place.
    if (oldTarget) { backupExistingFile(target, backupTarget); backedTarget = true; }
    if (oldManifest) { backupExistingFile(manifestPath, backupManifest); backedManifest = true; }
    fs.renameSync(tmp, target);
    publishedTarget = true;
    fs.renameSync(mt, manifestPath);
    publishedManifest = true;
    // Only remove last-good backups after BOTH new files are published. Cleanup
    // failures keep the backup on disk and are reported in the result + main log,
    // never silently swallowed.
    for (const old of [backedTarget ? backupTarget : '', backedManifest ? backupManifest : '']) {
      if (!old) continue;
      try { fs.rmSync(old, { force: true }); }
      catch (cleanupErr) { noteCleanupWarning(cleanupWarnings, 'backup-cleanup', old, cleanupErr); }
    }
    return { ok: true, path: target, manifestPath, manifest, cleanupWarnings };
  } catch (e) {
    // Roll back each half independently. If restoring either backup fails, leave
    // that backup in place: it is the last good copy and deleting it would turn a
    // recoverable publication failure into permanent data loss.
    try { if (publishedTarget) fs.rmSync(target, { force: true }); }
    catch (cleanupErr) { noteCleanupWarning(cleanupWarnings, 'rollback-remove-target', target, cleanupErr); }
    try { if (publishedManifest) fs.rmSync(manifestPath, { force: true }); }
    catch (cleanupErr) { noteCleanupWarning(cleanupWarnings, 'rollback-remove-manifest', manifestPath, cleanupErr); }
    try {
      if (backedTarget && fs.existsSync(backupTarget)) {
        if (publishedTarget) fs.renameSync(backupTarget, target);
        // Never delete the only remaining copy if the live target vanished.
        else if (fs.existsSync(target)) fs.rmSync(backupTarget, { force: true });
      }
    } catch (cleanupErr) { noteCleanupWarning(cleanupWarnings, 'rollback-restore-target', backupTarget, cleanupErr); }
    try {
      if (backedManifest && fs.existsSync(backupManifest)) {
        if (publishedManifest) fs.renameSync(backupManifest, manifestPath);
        else if (fs.existsSync(manifestPath)) fs.rmSync(backupManifest, { force: true });
      }
    } catch (cleanupErr) { noteCleanupWarning(cleanupWarnings, 'rollback-restore-manifest', backupManifest, cleanupErr); }
    // Clean both temp files independently: one failure must not skip the other.
    for (const leftover of [mt, tmp]) {
      try { fs.rmSync(leftover, { force: true }); }
      catch (cleanupErr) { noteCleanupWarning(cleanupWarnings, 'temp-cleanup', leftover, cleanupErr); }
    }
    const recoveryBackups = [];
    if (backedTarget && fs.existsSync(backupTarget)) recoveryBackups.push(backupTarget);
    if (backedManifest && fs.existsSync(backupManifest)) recoveryBackups.push(backupManifest);
    const message = String((e && e.message) || e) + (recoveryBackups.length
      ? '（旧文件备份保留在：' + recoveryBackups.join('、') + '）' : '');
    return { ok: false, error: message, recoveryBackups, cleanupWarnings };
  }
}

/** 注册 IPC（由 main.js 调用；electron 依赖只在这里出现） */
function registerExportIpc({ ipcMain, dialog, app, path: nodePath, center, runEngineInline, parsePyJson } = {}) {
  if (!ipcMain) return;
  ipcMain.handle('export:audio', async (_e, payload) => {
    const p = payload || {};
    // C2：导出属于“长任务必须登记”的范畴（这里写盘很快，但链路/取消/跳转语义先接上）
    const task = center ? center.register({ kind: 'export', title: '导出音频：' + String(p.name || '未命名') }) : null;
    try {
      let bytes = exportBytes(p.bytes);
      if (!bytes.length) throw new Error('没有可导出的音频数据');
      const fmt = String(p.format || 'wav24');
      let ext = String(p.ext || (isCompressedFormat(fmt) ? extFor(fmt) : 'wav')).replace(/^\./, '');
      // V0.2：压缩格式把 WAV 母版交给包内 ffmpeg 转码，之后仍走同一套原子落盘 + manifest。
      if (isCompressedFormat(fmt)) {
        const enc = await encodeAudio({ bytes, format: fmt, maxBytes:MAX_BYTES, runEngineInline, parsePyJson });
        if (!enc.ok) {
          if (task) task.fail(enc.error);
          return { ok: false, error: enc.error };
        }
        bytes = enc.bytes;
        ext = extFor(fmt);
      }
      let target = p.targetPath ? String(p.targetPath) : '';
      if (!target) {
        const downloads = (app && exportDefaultDir(app)) || process.cwd();
        const def = nodePath ? nodePath.join(downloads, sanitizeName(p.name, ext)) : sanitizeName(p.name, ext);
        const r = await dialog.showSaveDialog({
          title: '导出音频',
          defaultPath: def,
          filters: [{ name: ext.toUpperCase() + ' 音频', extensions: [ext] }],
        });
        if (r.canceled || !r.filePath) {
          if (task) center.markCanceled(task.id);
          return { ok: false, canceled: true };
        }
        target = r.filePath;
      }
      const dir = nodePath ? nodePath.dirname(target) : '.';
      const base = nodePath ? nodePath.basename(target).replace(/\.[^.]+$/, '') : 'export';
      const res = writeExport({
        dir, name: base, fileName: path.basename(target), ext,
        bytes,
        manifest: buildManifest({
          bytes, name: base, ext, format: p.format || 'wav', bitDepth: p.bitDepth,
          sampleRate: p.sampleRate, channels: p.channels, durationSec: p.durationSec,
          lufs: p.lufs, peakDb: p.peakDb, targetLufs: p.targetLufs, sourceName: p.sourceName,
          appVersion: (() => { try { return app.getVersion(); } catch (e) { return ''; } })(),
        }),
      });
      if (task) {
        if (res && res.ok) { task.progress(1, '已写出 ' + (res.path || '')); task.done({ path: res.path, manifestPath: res.manifestPath, cleanupWarnings: res.cleanupWarnings || [] }); }
        else task.fail((res && res.error) || '导出失败');
      }
      return res;
    } catch (e) {
      if (task) task.fail(e);
      return { ok: false, error: String((e && e.message) || e) };
    }
  });

  // P0-4c：分轨导出打包为单个 ZIP（避免 N 次保存对话框，并保持文件名与曲名一致）
  ipcMain.handle('export:stems-zip', async (_e, payload) => {
    const p = payload || {};
    const task = center ? center.register({ kind: 'export', title: '打包分轨：' + String(p.suggestedName || 'stems.zip') }) : null;
    try {
      const filesIn = Array.isArray(p.files) ? p.files : [];
      if (!filesIn.length) throw new Error('没有可打包的分轨文件');
      if (filesIn.length > 100) throw new Error('分轨数量过多（>100）');
      const items = [];
      const names = new Set();
      let total = 0;
      for (const f of filesIn) {
        const buf = exportBytes(f?.bytes, MAX_BYTES - total, '分轨总大小超过 2GB');
        if (!buf.length) throw new Error('分轨文件为空');
        total += buf.length;
        const format = String(f.format || '');
        const ext = isCompressedFormat(format) ? extFor(format) : 'wav';
        const original = sanitizeName(f.name, ext);
        let name = original;
        for (let i = 2; names.has(name.toLowerCase()); i++) {
          name = path.parse(original).name + ' (' + i + ').' + ext;
        }
        names.add(name.toLowerCase());
        items.push({ name, bytes: buf, format });
      }
      if (!items.length) throw new Error('没有可打包的音频数据');
      const suggested = sanitizeName(p.suggestedName || 'stems', 'zip');
      let target = process.env.FUFUMIDI_E2E === '1' && p.targetPath ? String(p.targetPath) : '';
      if (!target) {
        const downloads = (app && exportDefaultDir(app)) || process.cwd();
        const def = nodePath ? nodePath.join(downloads, suggested) : suggested;
        const r = await dialog.showSaveDialog({
          title: '分轨打包导出',
          defaultPath: def,
          filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }],
        });
        if (r.canceled || !r.filePath) {
          if (task) center.markCanceled(task.id);
          return { ok: false, canceled: true };
        }
        target = r.filePath;
      }
      for (const [index, item] of items.entries()) {
        if (!isCompressedFormat(item.format)) continue;
        if (task) task.progress(index / items.length, item.name);
        const enc = await encodeAudio({ bytes: item.bytes, format: item.format, maxBytes:MAX_BYTES, runEngineInline, parsePyJson });
        if (!enc.ok || !enc.bytes?.length) throw new Error(item.name + ' · ' + (enc.error || '转码失败'));
        item.bytes = Buffer.from(enc.bytes);
      }
      const size = await writeVerifiedZip(target, items);
      if (task) { task.progress(1, '已写出 ' + target); task.done({ path: target, count: items.length }); }
      return { ok: true, path: target, count: items.length, bytes: size };
    } catch (e) {
      if (task) task.fail(e);
      return { ok: false, error: String((e && e.message) || e) };
    }
  });
}

module.exports = { registerExportIpc, writeExport, buildManifest, sanitizeName, sha256, MAX_BYTES };
