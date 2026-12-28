'use strict';

const fs = require('node:fs');
const path = require('node:path');
const semver = require('semver');
const { installRoot } = require('./paths');
const transaction = require('./update-transaction');

// Only files produced by transactionArchives and FastDL. Legacy installers,
// arbitrary ZIPs, portable exports and the install-root recovery journal stay put.
const archive = /^FuFumidi\.Update(?:\.from-(.+))?\.zip(?:\.part|\.fs\d+(?:\.[a-z0-9]{6,14}\.tmp|\.[0-9a-f]{16}\.\d+\.part)?)?$/;
const versionOf = s => typeof s === 'string' && semver.valid(s) === s;
const singleFile = st => st?.isFile() && st.nlink === 1;
const plainDir = dir => fs.lstatSync(dir).isDirectory() && !path.relative(dir, fs.realpathSync(dir));

function updaterIdle() {
  // acquire() covers in-process ownership and FUFUMIDI_UPDATE_TOKEN.
  // The Windows worker can outlive its parent, even after writing 'complete'.
  if (process.env.FUFUMIDI_UPDATE_WORK) return false;
  const file = path.join(installRoot(), '.fufumidi-update-result.json');
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!st) return true;
  if (!singleFile(st) || st.size > 65536) return false;
  const result = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  if (!['complete', 'rolledBack'].includes(result?.phase)) return false;
  if (result.runnerPid === undefined) return true;
  if (!Number.isSafeInteger(result.runnerPid) || result.runnerPid <= 0) return false;
  try { process.kill(result.runnerPid, 0); return false; }
  catch (err) { return err.code === 'ESRCH'; }
}

async function removeObsoleteUpdates({ tempDir, version, busy = () => false }) {
  const result = { bytes: 0, files: 0, skipped: 0 };
  const skip = () => { result.skipped++; return result; };
  if (!versionOf(version) || typeof tempDir !== 'string' || !path.isAbsolute(tempDir) || path.resolve(tempDir) !== tempDir ||
      path.basename(tempDir) !== 'temp' || busy()) return skip();
  const release = transaction.acquire();
  if (!release) return skip();
  try {
    const cache = path.join(tempDir, 'fufumidi-update');
    if (!fs.lstatSync(cache, { throwIfNoEntry: false })) return result;
    if (!updaterIdle() || !plainDir(tempDir) || !plainDir(cache)) return skip();
    for (const target of await fs.promises.readdir(cache)) {
      if (busy()) return skip();
      // launchUpdater only accepts a strictly newer target. Keep every future
      // version, including canceled restarts, disk-space failures and resumes.
      if (!versionOf(target) || semver.gt(target, version)) continue;
      const dir = path.join(cache, target);
      try {
        if (!plainDir(dir)) { skip(); continue; }
        const entries = await fs.promises.readdir(dir);
        for (const name of entries) {
          const match = archive.exec(name);
          if (!match || (match[1] && (!versionOf(match[1]) || !semver.lt(match[1], target)))) continue;
          const file = path.join(dir, name);
          try {
            const before = await fs.promises.lstat(file);
            if (busy()) return skip();
            if (!singleFile(before) || !plainDir(dir)) { skip(); continue; }
            const now = fs.lstatSync(file);
            if (!singleFile(now) || before.dev !== now.dev || before.ino !== now.ino ||
                before.ctimeMs !== now.ctimeMs || before.mtimeMs !== now.mtimeMs || before.size !== now.size) {
              skip(); continue;
            }
            fs.unlinkSync(file);
            result.bytes += now.size;
            result.files++;
          } catch { skip(); }
        }
        // Never recursively remove a version folder. An unrelated file, link or
        // new download appearing since the scan keeps the directory intact.
        if (busy()) return skip();
        if (plainDir(dir)) fs.rmdirSync(dir);
      } catch (err) {
        if (err.code !== 'ENOTEMPTY' && err.code !== 'ENOENT') skip();
      }
    }
  } catch (err) {
    if (err.code !== 'ENOENT') skip();
  } finally { release(); }
  return result;
}

module.exports = { removeObsoleteUpdates };
