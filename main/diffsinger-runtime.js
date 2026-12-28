'use strict';

const fs = require('node:fs');
const path = require('node:path');

// The Python probe reports import names. pip takes distribution names.
const packages = Object.freeze({
  onnxruntime: 'onnxruntime',
  yaml: 'pyyaml',
  numpy: 'numpy',
  pypinyin: 'pypinyin',
});
const modules = Object.freeze(Object.keys(packages));

function isFile(file) {
  try { return !!fs.statSync(file, { throwIfNoEntry: false })?.isFile(); }
  catch { return false; }
}

// Development Electron runs from node_modules/electron/dist. A complete
// build runtime can also be present in the checkout's resources directory.
// Only try it after configured, installed and explicit Python choices.
function developmentVoicePython(root, script, packaged, platform, hasFile = isFile) {
  if (packaged || platform !== 'win32' ||
      (script !== 'engine_diffsinger.py' && script !== 'engine_pinyin.py')) return null;
  const dir = path.join(root, 'resources', 'python');
  const exe = path.join(dir, 'python.exe');
  if (!hasFile(exe)) return null;
  const site = path.join(dir, 'Lib', 'site-packages');
  const required = script === 'engine_pinyin.py' ? ['pypinyin'] : modules;
  for (const name of required) {
    if (!hasFile(path.join(site, name, '__init__.py'))) return null;
  }
  // The packaged pypinyin loader reads both tables during import.
  if (!hasFile(path.join(site, 'pypinyin', 'pinyin_dict.json')) ||
      !hasFile(path.join(site, 'pypinyin', 'phrases_dict.json'))) return null;
  return exe;
}

function dependencyStatus(report) {
  const installed = Array.isArray(report?.installed) ? report.installed : [];
  const missing = new Set(Array.isArray(report?.missing) ? report.missing : []);
  for (const name of modules) {
    if (!installed.includes(name)) missing.add(name);
  }
  // The CLI's ok flag indicates that the probe ran, even if a module
  // couldn't be found. Keep its device diagnostics and missing list.
  return { ...report, installed, missing: [...missing], ok: !!report?.ok && missing.size === 0 };
}

function packagesToInstall(report) {
  const { missing } = dependencyStatus(report);
  return modules.filter(name => missing.includes(name)).map(name => packages[name]);
}

module.exports = { developmentVoicePython, modules, dependencyStatus, packagesToInstall };
