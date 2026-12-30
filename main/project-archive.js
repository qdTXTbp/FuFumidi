'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const { inspectEntries } = require('./zip-safe');

const limits = { maxEntries: 4096, maxTotalBytes: 4 * 1024 ** 3 };
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

// The portable envelope is independent from the editor's in-memory song schema.
// Check both fields; changing a JSON or previous ZIP's extension is insufficient.
const packageFormat = 'fufu';
const packageRevision = 2;
function isCurrentPackage(doc) {
  return doc?.packageFormat === packageFormat && doc.packageRevision === packageRevision;
}

function nativePath(file) {
  return typeof file === 'string' && path.isAbsolute(file) &&
    !file.includes('\0') && path.extname(file).toLowerCase() === '.fufu';
}

function hasZipHeader(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size < 22 || stat.size > limits.maxTotalBytes) return false;
  const fd = fs.openSync(file, 'r'), head = Buffer.alloc(4);
  try { return fs.readSync(fd, head, 0, 4, 0) === 4 && head.readUInt32LE(0) === 0x04034b50; }
  finally { fs.closeSync(fd); }
}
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

function commitArchive(target, zip, json, expected) {
  if (!nativePath(target) || !isCurrentPackage(json)) return { ok: false, code: 'UNSUPPORTED_PROJECT' };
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
    if (revision(target) !== expected) return { ok: false, code: 'CHANGED' };
    fs.renameSync(temp, target);
    published = true;
    return { ok: true, filePath: target, revision: revision(target) };
  } finally {
    if (!published) fs.rmSync(temp, { force: true });
  }
}

module.exports = { isCurrentPackage, nativePath, hasZipHeader, limits, digest, revision, sameFile, validAudio, commitArchive };
