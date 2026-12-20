'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

// Project paths are untrusted. Only inspect fixed markers on local absolute paths.
// A structural match doesn't imply the samples, vocoder or model are usable.
async function inspectBank({ dir, engine } = {}) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir) || /^[\\/]{2}/.test(dir) ||
      dir.includes('\0') || !['utau', 'diffsinger'].includes(engine) ||
      (process.platform === 'win32' && !/^[A-Za-z]:[\\/]/.test(dir))) return { status: 'unchecked' };
  try {
    const root = await fs.stat(dir);
    if (!root.isDirectory()) return { status: 'invalid' };
    const markers = await Promise.all(['oto.ini', 'character.txt', 'character.yaml', 'dsconfig.yaml'].map(async name => {
      try {
        const st = await fs.stat(path.join(dir, name));
        return st.isFile() ? [st.ino, st.size, st.mtimeMs] : null;
      } catch (e) {
        if (e.code === 'ENOENT') return null;
        throw e;
      }
    }));
    const [oto, txt, yaml, ds] = markers;
    const utau = oto || (!ds && (txt || yaml));
    if (!utau && !ds) return { status: 'invalid' };
    if (!(engine === 'utau' ? utau : ds)) return { status: 'mismatch' };
    return { status: 'ready', stamp: JSON.stringify([root.ino, root.mtimeMs, ...markers]) };
  } catch (e) {
    return { status: ['ENOENT', 'ENOTDIR'].includes(e.code) ? 'missing' : 'unchecked' };
  }
}

async function checkVoicebanks(items) {
  if (!Array.isArray(items) || items.length > 64) throw new Error('Invalid voicebank batch');
  const results = [];
  for (let i = 0; i < items.length; i += 4) {
    results.push(...await Promise.all(items.slice(i, i + 4).map(item => inspectBank(item || {}))));
  }
  return results;
}

module.exports = { checkVoicebanks };
