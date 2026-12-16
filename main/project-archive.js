'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const { inspectEntries } = require('./zip-safe');

const limits = { maxEntries: 4096, maxTotalBytes: 4 * 1024 ** 3 };
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

// Kept separate from the song schema so existing readers can still open new files.
function revision(file) {
  const s = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
  if (!s) return '';
  return digest([s.dev, s.ino, s.size, s.ctimeNs, s.mtimeNs].join(':'));
}

function sameFile(a, b) {
  if (!a || !b) return false;
  if (!path.relative(a, b)) return true;
  const original = fs.statSync(a, { bigint: true, throwIfNoEntry: false });
  const target = fs.statSync(b, { bigint: true, throwIfNoEntry: false });
  return !!(original && target && original.dev === target.dev && original.ino === target.ino);
}

function validAudio(bytes, record) {
  return record?.bytes === bytes.length && record.sha256 === digest(bytes);
}

function commitArchive(target, zip, json, expected, original) {
  const AdmZip = require('adm-zip');
  const dir = path.dirname(target);
  const temp = path.join(dir, '.fufumidi-' + crypto.randomUUID() + '.tmp');
  const manifest = Buffer.from(JSON.stringify(json, null, 2), 'utf8');
  zip.addFile('project.json', manifest);
  fs.mkdirSync(dir, { recursive: true });
  const fd = fs.openSync(temp, 'wx');
  let published = false;
  try {
    try {
      fs.writeFileSync(fd, zip.toBuffer());
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    try {
      const check = new AdmZip(temp);
      if (!inspectEntries(check, dir, limits).ok || !check.readFile('project.json')?.equals(manifest)) {
        return { ok: false, code: 'VERIFY_FAILED' };
      }
      for (const asset of Object.values(json.assets)) {
        const data = check.readFile(asset.entry);
        if (!data || !validAudio(data, asset)) return { ok: false, code: 'VERIFY_FAILED' };
      }
    } catch (error) {
      return { ok: false, code: 'VERIFY_FAILED', error: error.message };
    }
    if (sameFile(original, target)) return { ok: false, code: 'COPY_REQUIRED' };
    if (revision(target) !== expected) return { ok: false, code: 'CHANGED' };
    fs.renameSync(temp, target);
    published = true;
    return { ok: true, filePath: target, revision: revision(target) };
  } finally {
    if (!published) fs.rmSync(temp, { force: true });
  }
}

module.exports = { limits, digest, revision, sameFile, validAudio, commitArchive };
