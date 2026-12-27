'use strict';

// Match DiffSinger's vocoder.yaml and Worldline v11's hnsep.yaml. Never infer
// readiness from a sibling ONNX file, the archive size or the YAML alone.
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');

function readConfig(file) {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || !stat.size || stat.size > 1024 * 1024) return null;
    const value = yaml.load(fs.readFileSync(file, 'utf8'), { schema: yaml.JSON_SCHEMA });
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch { return null; }
}

function modelFile(dir, configName, minimum = 1, config = readConfig(path.join(dir, configName))) {
  if (!config) return '';
  const file = config.model === undefined ? 'model.onnx' : config.model;
  if (typeof file !== 'string' || !/\.onnx$/i.test(file) || path.isAbsolute(file)) return '';
  try {
    const location = path.resolve(dir, file);
    const rel = path.relative(fs.realpathSync(dir), fs.realpathSync(location));
    if (path.isAbsolute(rel) || rel.startsWith('..' + path.sep) || rel === '..') return '';
    const st = fs.statSync(location);
    return st.isFile() && st.size >= minimum ? location : '';
  } catch { return ''; }
}

function candidates(root) {
  const items = [];
  const add = (dir, folderName) => {
    const config = readConfig(path.join(dir, 'vocoder.yaml'));
    const file = modelFile(dir, 'vocoder.yaml', 1, config);
    if (!file) return;
    // The engine treats the parent directory of a selected file as its
    // configuration root. For nested weights pass the configuration folder.
    const value = (folderName || path.dirname(file) !== dir) ? dir : file;
    const stem = path.basename(file, path.extname(file));
    const name = folderName || stem;
    items.push({ id: value, name, path: value, config, aliases: [name, config.name, stem] });
  };
  const primary = path.join(root, 'vocoder');
  add(primary);
  for (const base of [primary, path.join(root, 'Dependency')]) {
    let folders;
    try { folders = fs.readdirSync(base, { withFileTypes: true }); } catch { continue; }
    for (const d of folders) {
      if (d.isDirectory() && !d.name.startsWith('.')) add(path.join(base, d.name), d.name);
    }
  }
  return items;
}

function vocoders(root) {
  return candidates(root).map(({ id, name, path }) => ({ id, name, path }));
}

// Prefer an installed model compatible with the bank. The engine remains
// authoritative and provides a detailed mismatch when there is no match.
function compatible(acoustic, vocoder) {
  const defaults = { sample_rate: 44100, hop_size: 512, win_size: 2048, fft_size: 2048,
    num_mel_bins: 128, mel_fmin: 40, mel_fmax: 16000 };
  return ['10', 'e'].includes(String(vocoder.mel_base ?? 10)) &&
    (vocoder.mel_scale ?? 'slaney') === (acoustic.mel_scale ?? 'slaney') &&
    Object.entries(defaults).every(([key, fallback]) => {
      const diff = Math.abs(Number(acoustic[key] ?? fallback) - Number(vocoder[key] ?? fallback));
      return diff <= (key === 'mel_fmin' || key === 'mel_fmax' ? 1e-5 : 0);
    });
}

function resolveVocoder(root, bank, selected) {
  // A declared built-in always wins, even if damaged. Checking and rendering
  // must diagnose its missing weight rather than silently switching voices.
  if (fs.existsSync(path.join(bank, 'dsvocoder', 'vocoder.yaml'))) return '';
  if (selected && typeof selected === 'string') return selected;
  const options = candidates(root);
  const acoustic = readConfig(path.join(bank, 'dsconfig.yaml')) || {};
  const usable = options.filter(item => compatible(acoustic, item.config));
  const choices = usable.length ? usable : options;
  const match = typeof acoustic.vocoder === 'string' &&
    choices.find(item => item.aliases.includes(acoustic.vocoder));
  // Some Japanese banks declare the vocoder family without its version.
  // Prefer the installed member of that family over a different acoustic
  // profile with the same mel dimensions, regardless of directory order.
  const family = ['nsf_hifigan', 'pc_nsf_hifigan'].includes(acoustic.vocoder) &&
    choices.find(item => item.aliases.some(name => typeof name === 'string' &&
      name.startsWith(acoustic.vocoder + '_')));
  return (match || family || choices[0])?.path || '';
}

module.exports = { modelFile, vocoders, resolveVocoder, readConfig, compatible };
