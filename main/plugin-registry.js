// 插件安装状态登记：卸载 tombstone + 安装元数据。
// 目录仍在扁平布局时，这个 registry 是“已删除/已安装”的权威记录；
// 后续版本目录迁移可以沿用同一份记录。
'use strict';
const fs = require('fs');
const path = require('path');

const FILE = '.registry.json';

function fileOf(root) { return path.join(String(root || ''), FILE); }

function read(root) {
  try {
    const j = JSON.parse(fs.readFileSync(fileOf(root), 'utf8'));
    if (j && j.schemaVersion === 2 && j.plugins && typeof j.plugins === 'object') return j;
  } catch (e) {}
  return { schemaVersion: 2, plugins: {} };
}

function write(root, data) {
  const file = fileOf(root);
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.copyFileSync(tmp, file); } catch (e2) {}
    try { fs.rmSync(tmp, { force: true }); } catch (e2) {}
  }
}

function markInstalled(root, info) {
  const id = String((info && info.id) || '');
  if (!id) return;
  const j = read(root);
  j.plugins[id] = Object.assign({}, j.plugins[id] || {}, {
    id,
    version: String((info && info.version) || ''),
    dir: String((info && info.dir) || ''),
    legacy: !!(info && info.legacy),
    removed: false,
    removedAt: 0,
    residual: '',
    installedAt: Date.now(),
  });
  write(root, j);
}

function markRemoved(root, id, residual) {
  const key = String(id || '');
  if (!key) return;
  const j = read(root);
  j.plugins[key] = Object.assign({}, j.plugins[key] || {}, {
    id: key,
    removed: true,
    removedAt: Date.now(),
    residual: residual ? String(residual) : '',
  });
  write(root, j);
}

function isRemoved(root, id) {
  const p = read(root).plugins[String(id || '')];
  return !!(p && p.removed);
}

function get(root, id) { return read(root).plugins[String(id || '')] || null; }

module.exports = { read, write, markInstalled, markRemoved, isRemoved, get, fileOf };
