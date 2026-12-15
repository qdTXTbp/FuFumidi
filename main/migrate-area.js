'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const io = fs.promises;

function includesPath(parent, child) {
  const rel = path.relative(parent, child);
  return !rel || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep));
}

async function inventory(root) {
  const entries = new Map();
  let size = 0;
  async function walk(dir) {
    for (const name of await io.readdir(dir)) {
      const file = path.join(dir, name);
      const st = await io.lstat(file);
      const key = path.relative(root, file);
      if (st.isSymbolicLink() || (!st.isDirectory() && !st.isFile())) {
        throw Error('UNSUPPORTED_LINK');
      }
      entries.set(key, { directory: st.isDirectory(), size: st.size, mtime: st.mtimeMs, ino: st.ino });
      if (st.isDirectory()) await walk(file);
      else size += st.size;
    }
  }
  await walk(root);
  return { entries, size };
}

async function digest(file) {
  const hash = crypto.createHash('sha256');
  for await (const block of fs.createReadStream(file)) hash.update(block);
  return hash.digest('hex');
}

async function emptyTarget(target) {
  // Never recursively clear a conflicting destination, even if a legacy marker exists.
  try { await io.rmdir(target); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function migrateArea(item, readyMark, progress) {
  if (item.conflict) throw Error('TARGET_OCCUPIED');
  const parent = path.dirname(item.to);
  await io.mkdir(parent, { recursive: true });
  const src = await io.realpath(item.from);
  const dest = path.join(await io.realpath(parent), path.basename(item.to));
  const sourceStat = await io.lstat(item.from);
  if (!sourceStat.isDirectory() || includesPath(src, dest) || includesPath(dest, src)) {
    throw Error('INVALID_MIGRATION_PATH');
  }
  const target = await io.lstat(dest).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (target && (!target.isDirectory() || (await io.readdir(dest)).length)) throw Error('TARGET_OCCUPIED');

  if (sourceStat.dev === (await io.stat(parent)).dev) {
    await emptyTarget(dest);
    try {
      await io.rename(src, dest);
      // A completed rename is authoritative even if the marker cannot be created.
      try { await io.writeFile(path.join(dest, readyMark), new Date().toISOString(), { flag: 'wx' }); }
      catch (error) { if (error.code !== 'EEXIST') console.warn('[migration] ready marker', error.code); }
      return { method: 'rename' };
    } catch (error) {
      if (error.code !== 'EXDEV') throw error;
    }
  }

  const before = await inventory(src);
  item.size = before.size;
  const space = await io.statfs(parent);
  const required = before.size + Math.max(16 * 1024 ** 2, Math.ceil(before.size * 0.05));
  if (space.bavail * space.bsize < required) {
    throw Object.assign(Error('NO_SPACE'), { required });
  }
  const stage = await io.mkdtemp(path.join(parent, '.fufumidi-stage-'));
  let published = false;
  try {
    let copied = 0;
    for (const [key, entry] of before.entries) {
      const to = path.join(stage, key);
      if (entry.directory) await io.mkdir(to);
      else {
        await io.copyFile(path.join(src, key), to, fs.constants.COPYFILE_EXCL);
        copied += entry.size;
        progress('copy', copied);
      }
    }
    let verified = 0;
    for (const [key, entry] of before.entries) {
      if (entry.directory) continue;
      const [original, copy] = await Promise.all([digest(path.join(src, key)), digest(path.join(stage, key))]);
      if (original !== copy) throw Error('VERIFY_FAILED');
      verified += entry.size;
      progress('verify', verified);
    }
    const after = await inventory(src);
    if (before.entries.size !== after.entries.size) throw Error('SOURCE_CHANGED');
    for (const [key, a] of before.entries) {
      const b = after.entries.get(key);
      if (!b || a.directory !== b.directory || a.size !== b.size || a.mtime !== b.mtime || a.ino !== b.ino) {
        throw Error('SOURCE_CHANGED');
      }
    }
    if (!before.entries.has(readyMark)) {
      await io.writeFile(path.join(stage, readyMark), new Date().toISOString(), { flag: 'wx' });
    }
    await emptyTarget(dest);
    await io.rename(stage, dest);
    published = true;
    return { method: 'copy', retained: src, verified };
  } finally {
    if (!published) await io.rm(stage, { recursive: true, force: true });
  }
}

module.exports = { migrateArea };
