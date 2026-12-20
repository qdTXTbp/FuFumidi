#!/usr/bin/env node
'use strict';
// Build into a fresh staging area. Never install into the app's runtime.
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const base = __dirname;
const kind = process.argv[2];
if (!['cuda', 'xpu', 'dml', 'rocm'].includes(kind)) {
  console.error('node build-gpu-package.js cuda|xpu|dml|rocm');
  process.exit(2);
}
const python = process.env.PY312 || 'python.exe';
const out = path.resolve(process.env.GPU_PACKAGE_OUT || path.join(base, '_artifacts', 'gpu-710'));
const cache = path.resolve(process.env.GPU_WHEELS || process.env[kind.toUpperCase() + '_WHEELS'] || path.join(out, 'wheels'));
fs.mkdirSync(out, { recursive: true });
function run(exe, args) {
  const r = spawnSync(exe, args, { cwd: base, stdio: 'inherit', windowsHide: true,
    env: { ...process.env, GPU_PACKAGE_OUT: out, PY312: python } });
  if (r.error) throw r.error;
  if (r.status !== 0) process.exit(r.status || 1);
}
if (kind === 'rocm') {
  run(process.execPath, ['scripts/build-gpu-package-rocm.js']);
} else {
  const offline = process.env.GPU_OFFLINE === '1' ? ['--offline'] : [];
  const args = ['-I', '-B', 'scripts/gpu-pack-710.py', kind, '--out', out, '--cache', cache, ...offline];
  if (kind === 'xpu') {
    const site = process.env.XPU_SITE || path.join(out, 'intel', 'site-packages');
    if (!process.env.XPU_SITE) run(python, ['-I','-B','scripts/build-xpu-710.py','--site',site,'--cache',cache,...offline]);
    args.push('--site', site);
  }
  run(python, args);
}
