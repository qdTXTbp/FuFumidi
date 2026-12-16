'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

// Only known, reproducible artifacts. Never walk arbitrary user or model directories.
const rules = [
  ['temp', 'fufumidi-score-png', /^score-\d{3,}\.png$/],
  ['temp', 'fufumidi-score-pdf', /^page-\d{3,}\.png$/],
  ['temp', 'fufumidi', /^ustx_(?:import|export)_\d+_\d+\.json$/],
  ['cache', 'matplotlib', /^fontlist-v\d+\.json$/],
  ['cache', 'numba', /^[\w.-]+\.nb[ic]$/],
  ['logs', '', /^main\.log(?:\.\d+)?$/],
];
const MAX_FILES = 100;
const DAY = 86400000;

function stamp(stat) {
  return [stat.dev, stat.ino, stat.size, stat.ctimeMs, stat.mtimeMs].join(':');
}

function plainDir(root, dir) {
  return fs.lstatSync(root).isDirectory() && fs.lstatSync(dir).isDirectory() &&
    !path.relative(dir, fs.realpathSync(dir));
}

async function candidates(areas, scope) {
  const files = [];
  const cutoff = Date.now() - DAY;
  for (const [id, folder, pattern] of rules) {
    if (scope === 'temp' && id !== 'temp') continue;
    const root = areas.find(area => area.id === id)?.dir;
    if (!root) continue;
    const dir = path.join(root, folder);
    let names;
    try {
      if (!plainDir(root, dir)) continue;
      names = await fs.promises.readdir(dir);
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    const group = [];
    for (const name of names) {
      if (!pattern.test(name)) continue;
      const file = path.join(dir, name);
      const st = await fs.promises.lstat(file).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (!st?.isFile() || st.nlink !== 1) continue;
      group.push({ id, root, dir, file, label: path.join(id, folder, name),
        bytes: st.size, mtime: st.mtimeMs, stamp: stamp(st) });
    }
    group.sort((a, b) => b.mtime - a.mtime);
    for (const item of group.slice(id === 'logs' ? 5 : 0)) {
      if (item.mtime >= cutoff || path.basename(item.file) === 'main.log') continue;
      files.push(item);
      if (files.length === MAX_FILES) return files;
    }
  }
  return files;
}

function registerCleanup({ ipcMain, areas, busy }) {
  const pending = new WeakMap();
  ipcMain.handle('storage:preview', async ({ sender }, scope) => {
    pending.delete(sender);
    if (busy()) return { ok: false, code: 'BUSY' };
    const files = await candidates(areas(), scope);
    if (busy()) return { ok: false, code: 'BUSY' };
    const token = randomUUID();
    pending.set(sender, { token, files, scope, expires: Date.now() + 300000 });
    return { ok: true, token, items: files.map(({ label, bytes }) => ({ label, bytes })),
      totalBytes: files.reduce((n, f) => n + f.bytes, 0) };
  });

  async function execute(sender, token, tempOnly) {
    const plan = pending.get(sender);
    const result = { ok: false, freedBytes: 0, removed: [], skipped: 0, errors: [] };
    if (!plan || plan.token !== token || (tempOnly && plan.scope !== 'temp') || plan.expires <= Date.now()) {
      return { ...result, code: 'STALE' };
    }
    pending.delete(sender);
    if (busy()) return { ...result, code: 'BUSY', skipped: plan.files.length };
    const current = areas();
    const removed = new Map();
    for (const [i, item] of plan.files.entries()) {
      if (i % 8 === 0) await new Promise(resolve => setImmediate(resolve));
      if (busy() || sender.isDestroyed()) {
        result.code = 'BUSY';
        result.skipped += plan.files.length - i;
        break;
      }
      try {
        if (!current.some(a => a.id === item.id && a.dir === item.root) || !plainDir(item.root, item.dir)) {
          result.skipped++;
          continue;
        }
        const st = fs.lstatSync(item.file);
        if (!st.isFile() || st.nlink !== 1 || stamp(st) !== item.stamp) {
          result.skipped++;
          continue;
        }
        fs.unlinkSync(item.file);
        result.freedBytes += item.bytes;
        const row = removed.get(item.id) || { id: item.id, files: 0, bytes: 0 };
        row.files++;
        row.bytes += item.bytes;
        removed.set(item.id, row);
      } catch (error) {
        result.skipped++;
        if (error.code !== 'ENOENT') result.errors.push(error.code || 'IO_ERROR');
      }
    }
    result.removed = [...removed.values()];
    result.ok = !result.code && !result.skipped;
    return result;
  }

  ipcMain.handle('storage:cleanup', ({ sender }, payload) => execute(sender, payload?.token, false));
  ipcMain.handle('system:cleanTemp', async ({ sender }, token) => {
    const result = await execute(sender, token, true);
    return { ...result, freed: result.freedBytes, error: result.code || result.errors[0] };
  });
}

module.exports = { registerCleanup };
