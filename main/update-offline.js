'use strict';

// The 7.8.5 worker can only replace application files. Deliver a *fixed*
// supplement through its signed, journalled app.asar.unpacked tree. Never
// accept a destination, executable, package, or digest from the update index.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const semver = require('semver');
const extras = require('./update-offline-lock.json');
const PREFIX = 'resources/app.asar.unpacked/offline-786';
const MODEL = 'models/dettato';
const PY = 'python/Lib/site-packages/';
const GROUPS = [MODEL, PY + 'moduleconf', PY + 'moduleconf-0.1.4.dist-info'];
const MIN = '7.8.6';

function fail(reason) {
  throw Object.assign(Error('离线运行库校验失败，请使用完整安装包覆盖安装。' + reason), { code: 'RUNTIME_MISMATCH' });
}

function applicable(version) {
  return !!semver.valid(version) && semver.gte(version, MIN);
}

function inventory() {
  const weights = require('../engine/dettato-lock.json');
  // engine is unpacked. Pin its path + digest table inside app.asar.
  if (crypto.createHash('sha256').update(JSON.stringify(weights)).digest('hex') !==
    '5903a241e3c42037a1c9ab9209916715d501060af229b129d0e81885e12bb96d') fail('Dettato 2.0.1');
  return GROUPS.map(group => {
    const stage = PREFIX + '/' + path.posix.basename(group);
    const dest = 'resources/' + group;
    const files = [...extras[group], ...(group === MODEL ? weights : [])];
    return { dest, stage, files };
  });
}

function plain(root, entry, file = false) {
  let cursor = root;
  const parts = entry.split('/');
  for (const part of parts) {
    cursor = path.join(cursor, part);
    const stat = fs.lstatSync(cursor, { throwIfNoEntry: false });
    if (!stat) return;
    if (stat.isSymbolicLink() || (cursor === path.join(root, entry) && file ?
      !stat.isFile() : !stat.isDirectory())) fail('路径已被占用 ' + entry);
  }
  return cursor;
}

function digest(file, expected, isolated = false) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || (isolated && stat.nlink !== 1) || stat.size !== expected.size ||
    require('./update-transaction').hashFile(file) !== expected.sha256) fail(expected.path);
}

function canonical(root, group) {
  if (!plain(root, group.dest)) return false;
  for (const item of group.files) {
    const file = plain(root, group.dest + '/' + item.path, true);
    if (!file) fail('已有文件夹不完整 ' + group.dest);
    digest(file, item);
  }
  return true;
}

// Check every entry, including unused directories, before allowing a rename.
// A partial *duplicate* is possible after interruption during post-commit cleanup.
function staged(root, group, installed) {
  const dir = plain(root, group.stage);
  if (!dir) {
    if (!installed) fail('缺少 ' + group.dest);
    return;
  }
  const known = new Map(group.files.map(f => [f.path, f]));
  const files = [], dirs = [];
  function visit(base, prefix) {
    for (const e of fs.readdirSync(base, { withFileTypes: true })) {
      const child = path.join(base, e.name);
      const rel = prefix + e.name;
      if (e.isDirectory() && group.files.some(f => f.path.startsWith(rel + '/'))) {
        if (fs.lstatSync(child).isSymbolicLink()) fail(rel);
        visit(child, rel + '/');
      } else {
        if (!e.isFile() || !known.has(rel)) fail('未知文件 ' + rel);
        digest(child, known.get(rel), true);
        files.push(child);
        known.delete(rel);
      }
    }
    dirs.push(base);
  }
  visit(dir, '');
  if (!installed && known.size) fail('补件不完整 ' + group.stage);
  return { dir, files, dirs };
}

function overlap(a, b) {
  const one = path.resolve(a).toLowerCase() + path.sep;
  const two = path.resolve(b).toLowerCase() + path.sep;
  return one.startsWith(two) || two.startsWith(one);
}

function plan(root, dataRoot) {
  const groups = inventory();
  const base = plain(root, PREFIX);
  if (base) {
    if (overlap(base, dataRoot)) fail('临时文件与用户目录重叠');
    for (const entry of fs.readdirSync(base)) {
      if (!groups.some(g => g.stage === PREFIX + '/' + entry)) fail('未知补件 ' + entry);
    }
  }
  // 7.8.5 already has these components. A damaged/foreign runtime must use
  // the full installer rather than accepting an app-only upgrade.
  for (const name of ['python.exe', 'python312.dll', 'vcruntime140.dll',
    ...['torch/lib/torch_cpu.dll', 'torchaudio/__init__.py', 'onnxruntime/__init__.py',
      'safetensors/torch.py', 'transkun/transcribe.py', 'pypdf/__init__.py', 'pypdfium2_raw/pdfium.dll',
      'py7zr/__init__.py'].map(n => 'Lib/site-packages/' + n)]) {
    const file = plain(root, 'resources/python/' + name, true);
    if (!file || !fs.statSync(file).size) fail('缺少 ' + name);
  }
  return groups.map(g => {
    const dest = path.join(root, g.dest);
    if (overlap(dest, dataRoot)) fail('目标与用户目录重叠');
    const installed = canonical(root, g);
    const source = staged(root, g, installed);
    if (!installed) {
      const parent = plain(root, path.posix.dirname(g.dest));
      if (!parent) fail('缺少运行库目录 ' + g.dest);
      fs.accessSync(parent, fs.constants.W_OK);
      if (fs.statSync(parent).dev !== fs.statSync(source.dir).dev) fail('跨卷更新');
    }
    return { group: g, source, dest, installed };
  });
}

// Called only after a committed transaction (or on the next normal launch).
// Each group is published with a same-volume rename. Existing folders are
// never replaced. On interruption, validated remaining groups are resumable.
function promote(root, dataRoot) {
  if (!plain(root, PREFIX)) return false;
  const changes = plan(root, dataRoot);
  for (const { group, source, dest, installed } of changes) {
    if (!source) continue;
    if (!installed) {
      if (plain(root, group.dest)) fail('并发写入 ' + group.dest);
      fs.renameSync(source.dir, dest);
      if (!canonical(root, group)) fail(group.dest);
    } else {
      for (const file of source.files) fs.unlinkSync(file);
      for (const dir of source.dirs) fs.rmdirSync(dir);
    }
  }
  fs.rmdirSync(path.join(root, PREFIX));
  return true;
}

function resume(root, resolveDataRoot) {
  try {
    if (fs.existsSync(path.join(root, PREFIX))) promote(root, resolveDataRoot());
  } catch (error) {
    // Never request rollback after the worker committed. A locked component
    // remains available for retry on launch; no user data is removed.
    console.error('[update] 离线组件将在下次启动重试。若持续失败，请使用完整安装包覆盖安装。', error);
    return error.message;
  }
}

module.exports = { PREFIX, MIN, applicable, inventory, canonical, preflight: plan, promote, resume };
