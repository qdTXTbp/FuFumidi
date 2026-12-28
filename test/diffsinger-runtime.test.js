'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {
  developmentVoicePython, dependencyStatus, packagesToInstall,
} = require('../main/diffsinger-runtime');

const root = 'checkout';
const env = path.join(root, 'resources', 'python');
const exe = path.join(env, 'python.exe');
const site = path.join(env, 'Lib', 'site-packages');
const requiredFiles = [
  exe,
  ...['onnxruntime', 'yaml', 'numpy', 'pypinyin'].map(name => path.join(site, name, '__init__.py')),
  path.join(site, 'pypinyin', 'pinyin_dict.json'),
  path.join(site, 'pypinyin', 'phrases_dict.json'),
];
const ds = 'engine_diffsinger.py';

test('development voice engine requires a complete Windows runtime', () => {
  const files = new Set(requiredFiles);
  const hasFile = name => files.has(name);
  assert.equal(developmentVoicePython(root, ds, false, 'win32', hasFile), exe);
  for (const missing of requiredFiles) {
    files.delete(missing);
    assert.equal(developmentVoicePython(root, ds, false, 'win32', hasFile), null, missing);
    files.add(missing);
  }
  files.delete(path.join(site, 'onnxruntime', '__init__.py'));
  assert.equal(developmentVoicePython(root, 'engine_pinyin.py', false, 'win32', hasFile), exe);
});

test('other engines, installed builds and non-Windows hosts skip development files', () => {
  const unexpected = () => assert.fail('unexpected file probe');
  assert.equal(developmentVoicePython(root, ds, true, 'win32', unexpected), null);
  assert.equal(developmentVoicePython(root, ds, false, 'linux', unexpected), null);
  for (const script of [undefined, 'music2midi.py', 'engine_cover.py', 'engine_utau.py']) {
    assert.equal(developmentVoicePython(root, script, false, 'win32', unexpected), null);
  }
});

test('a successful probe can report an incomplete Mandarin environment', () => {
  const report = { ok: true, installed: ['numpy', 'yaml', 'onnxruntime'],
    missing: ['pypinyin'], gpu: { device: 'cpu' } };
  const status = dependencyStatus(report);
  assert.equal(status.ok, false);
  assert.deepEqual(status.gpu, report.gpu);
  assert.deepEqual(status.missing, ['pypinyin']);
  assert.deepEqual(packagesToInstall(status), ['pypinyin']);
  assert.equal(dependencyStatus({ ...report, missing: [] }).ok, false);
});

test('repair maps module names to known pip packages and preserves installed modules', () => {
  const installed = ['numpy', 'pypinyin', 'onnxruntime'];
  assert.deepEqual(packagesToInstall({ installed, missing: ['yaml', 'unknown'] }), ['pyyaml']);
  assert.deepEqual(packagesToInstall(), ['onnxruntime', 'pyyaml', 'numpy', 'pypinyin']);
  const good = { ok: true, installed: [...installed, 'yaml'], missing: [] };
  assert.deepEqual(packagesToInstall(good), []);
  assert.equal(dependencyStatus(good).ok, true);
  assert.equal(dependencyStatus({ ...good, ok: false }).ok, false);
  assert.equal(dependencyStatus({ ok: true }).ok, false);
});
