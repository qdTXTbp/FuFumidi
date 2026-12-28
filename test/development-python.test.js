'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { developmentPython } = require('../main/development-python');

const root = 'workspace';
const dir = path.join(root, 'resources', 'python');
const exe = path.join(dir, 'python.exe');
const site = path.join(dir, 'Lib', 'site-packages');
const audio = [
  exe, path.join(dir, 'python312.dll'), path.join(dir, '.fufumidi-engine-ready'),
  ...['torch', 'torchaudio', 'numpy', 'scipy', 'librosa', 'soxr', 'pymss', 'mido', 'yaml']
    .map(module => path.join(site, module, '__init__.py')),
  ...['soundfile.py', '_soundfile_data/libsndfile_x64.dll',
    'torch/_C.cp312-win_amd64.pyd', 'torch/lib/torch_cpu.dll'].map(file => path.join(site, file)),
];

test('cover, separation and their diagnostics share the complete audio runtime', () => {
  const files = new Set(audio);
  const hasFile = file => files.has(file);
  for (const script of ['engine_cover.py', 'engine_rvc.py', 'music2midi.py',
    'audio_probe.py', 'health.py', 'deps.py', 'diag.py']) {
    assert.equal(developmentPython(root, script, false, 'win32', hasFile), exe);
    for (const file of audio) {
      files.delete(file);
      assert.equal(developmentPython(root, script, false, 'win32', hasFile), null, file);
      files.add(file);
    }
  }
});

test('development lookup leaves unrelated tools, packaged and non-Windows environments alone', () => {
  const unexpected = () => assert.fail('unexpected access to development files');
  for (const script of [undefined, 'unknown.py', 'engine_utau.py', 'engine_server.py']) {
    assert.equal(developmentPython(root, script, false, 'win32', unexpected), null);
  }
  assert.equal(developmentPython(root, 'engine_cover.py', true, 'win32', unexpected), null);
  assert.equal(developmentPython(root, 'engine_cover.py', false, 'linux', unexpected), null);
  const dict = ['__init__.py', 'pinyin_dict.json', 'phrases_dict.json'];
  const files = new Set([exe, ...dict.map(file => path.join(site, 'pypinyin', file))]);
  assert.equal(developmentPython(root, 'engine_pinyin.py', false, 'win32', file => files.has(file)), exe);
  assert.equal(developmentPython(root, 'engine_cover.py', false, 'win32', file => files.has(file)), null);
});
