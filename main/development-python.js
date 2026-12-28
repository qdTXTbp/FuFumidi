'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { developmentVoicePython } = require('./diffsinger-runtime');

// These jobs use the same bundled audio stack, including the separation
// subprocess spawned by a cover job. RVC's extra packages stay isolated.
const audioScripts = new Set([
  'engine_cover.py', 'engine_rvc.py', 'music2midi.py',
  'audio_probe.py', 'health.py', 'deps.py', 'diag.py',
]);
const audioRequirements = [
  'soundfile.py', '_soundfile_data/libsndfile_x64.dll',
  'torch/_C.cp312-win_amd64.pyd', 'torch/lib/torch_cpu.dll',
  ...['torch', 'torchaudio', 'numpy', 'scipy', 'librosa', 'soxr', 'pymss', 'mido', 'yaml']
    .map(name => name + '/__init__.py'),
];

function isFile(file) {
  try { return !!fs.statSync(file, { throwIfNoEntry: false })?.isFile(); }
  catch { return false; }
}

function developmentPython(root, script, packaged, platform, hasFile = isFile) {
  if (packaged || platform !== 'win32') return null;
  if (!audioScripts.has(script)) return developmentVoicePython(root, script, packaged, platform, hasFile);
  const dir = path.join(root, 'resources', 'python');
  const exe = path.join(dir, 'python.exe');
  if (!hasFile(exe) || !hasFile(path.join(dir, '.fufumidi-engine-ready')) ||
      !hasFile(path.join(dir, 'python312.dll'))) return null;
  const site = path.join(dir, 'Lib', 'site-packages');
  return audioRequirements.every(name => hasFile(path.join(site, name))) ? exe : null;
}

module.exports = { developmentPython };
