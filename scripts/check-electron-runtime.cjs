'use strict';
// electron-builder can report the configured version while copying another local distribution.
const fs = require('node:fs');
const path = require('node:path');
const { verifyVersionInfo } = require('./check-windows-artwork.cjs');
const pe = require('resedit');

function validateRuntime(locked, configured, marker, details) {
  if (!locked || configured !== locked || marker !== locked) {
    throw Error('Electron version mismatch. Lockfile ' + locked + ', builder ' + configured + ', distribution ' + marker + '. Run npm ci in the Windows build tree.');
  }
  if (!details.length) throw Error('electron.exe has no version information');
  for (const info of details) {
    try { verifyVersionInfo(info.fixedInfo, locked); }
    catch (cause) { throw Error('electron.exe does not match locked Electron ' + locked, { cause }); }
  }
  return locked;
}

function checkRuntime(root) {
  const read = name => fs.readFileSync(path.join(root, name), 'utf8').trim();
  const config = read('electron-builder.yml');
  const locked = JSON.parse(read('package-lock.json')).packages['node_modules/electron'].version;
  const configured = config.match(/^electronVersion:\s*['"]?(\d+\.\d+\.\d+)['"]?\s*(?:#.*)?$/m)?.[1];
  const dir = config.match(/^electronDist:\s*['"]?([\w./-]+)['"]?\s*(?:#.*)?$/m)?.[1];
  if (dir !== 'node_modules/electron/dist') throw Error('Review local electronDist before packaging');
  const marker = read(dir + '/version');
  const binary = fs.readFileSync(path.join(root, dir, 'electron.exe'));
  const exe = pe.NtExecutable.from(binary, { ignoreCert: true });
  const details = pe.Resource.VersionInfo.fromEntries(pe.NtExecutableResource.from(exe).entries);
  return validateRuntime(locked, configured, marker, details);
}

if (require.main === module) {
  const root = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(__dirname, '..');
  console.log('Verified Windows Electron runtime ' + checkRuntime(root));
}
module.exports = { validateRuntime, checkRuntime };
