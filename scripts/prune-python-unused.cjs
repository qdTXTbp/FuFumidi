#!/usr/bin/env node
/**
 * 裁剪内置 Python 运行时里**引擎从不导入**的顶层包（2026-10-29 审计 §2.3 实测）。
 * 只移动、不删除：备份到 release/python-site-backup-<id>/<name>，可手工移回。
 * 默认只处理明确不在默认转录链路上的包；每个包都有审计依据。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const out = path.resolve(__dirname, '..', 'release');
const ROOT = path.join(out, 'win-unpacked', 'resources', 'python');
if (!process.env.FUFUMIDI_PY || path.resolve(process.env.FUFUMIDI_PY) !== ROOT)
  throw Error('Expected FUFUMIDI_PY to name the packaged Python runtime');
const SITE = path.join(ROOT, 'Lib', 'site-packages');
let BACKUP;
const DRY = process.argv.includes('--dry-run');
// GPU and DiffSinger installers invoke python -m pip. Keep the package and its metadata together.
// MIROS imports torch._dynamo (sympy, networkx) and torchmetrics (matplotlib,
// fontTools). Leaving dist-info without its import target breaks optional
// dependency checks and makes pip think that the module is still installed.
const PACKAGES = ['pandas', 'tensorboard', 'grpc', 'seaborn', 'narwhals', 'hf_xet'];
if (!fs.existsSync(SITE)) { console.error('site-packages 不存在: ' + SITE); process.exit(1); }
for (let dir = SITE; dir !== path.dirname(out); dir = path.dirname(dir)) {
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Unsafe package directory: ' + dir);
}
let moved = 0, bytes = 0;
for (const name of PACKAGES) {
  const src = path.join(SITE, name);
  if (!fs.existsSync(src)) continue;
  if (fs.lstatSync(src).isSymbolicLink()) throw Error('Unexpected package link: ' + name);
  let size = 0;
  try { for (const e of fs.readdirSync(src, { withFileTypes: true, recursive: true })) { if (e.isFile()) { try { size += fs.statSync(path.join(e.parentPath || src, e.name)).size; } catch (err) {} } } } catch (err) {}
  if (DRY) { console.log(name, Math.round(size / 1048576) + ' MB'); continue; }
  BACKUP ||= fs.mkdtempSync(path.join(out, 'python-site-backup-'));
  const dst = path.join(BACKUP, name);
  try {
    fs.renameSync(src, dst);
    moved += size;
    console.log('moved ' + name + '  ' + Math.round(size / 1048576) + ' MB');
  } catch (err) { console.error('skip ' + name + ': ' + err.message); }
}
console.log('合计移出 ' + Math.round(moved / 1048576) + ' MB；备份 ' + (BACKUP || '-'));
