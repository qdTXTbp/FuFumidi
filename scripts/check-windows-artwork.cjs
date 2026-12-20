'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const pe = require('resedit');
const asar = require('@electron/asar');

function verifyVersionInfo(info,version) {
  const semver = require('semver').parse(version);
  if (!semver || !info) throw Error('Missing Windows version information');
  const expected = [semver.major,semver.minor,semver.patch];
  for (const type of ['fileVersion','productVersion']) {
    const ms = info[type+'MS'], ls = info[type+'LS'];
    const actual = [ms >>> 16,ms & 0xffff,ls >>> 16];
    assert.deepEqual(actual,expected,'FuFumidi.exe '+type+' does not match '+version);
  }
}

function verifyExe(file, ico, version) {
  const exe = pe.NtExecutable.from(fs.readFileSync(file), { ignoreCert: true });
  const entries = pe.NtExecutableResource.from(exe).entries;
  if (version) {
    const details = pe.Resource.VersionInfo.fromEntries(entries);
    assert(details.length,'Missing EXE version');
    for (const entry of details) verifyVersionInfo(entry.fixedInfo,version);
  }
  const group = Buffer.from(entries.find(e => e.type === 14).bin);
  const count = ico.readUInt16LE(4);
  assert.equal(group.readUInt16LE(4), count, file);
  for (let i = 0; i < count; i++) {
    const id = group.readUInt16LE(18 + i * 14);
    const data = entries.find(e => e.type === 3 && e.id === id);
    const start = ico.readUInt32LE(18 + i * 16);
    const size = ico.readUInt32LE(14 + i * 16);
    assert(data && Buffer.from(data.bin).equals(ico.subarray(start, start + size)), file + ' icon ' + i);
  }
}
function verify(unpacked, updater, version = require('../package.json').version) {
  const read = file => fs.readFileSync(path.resolve(__dirname, '..', file));
  const ico = read('build/icon.ico');
  const png = read('build/icon.png');
  verifyExe(path.join(unpacked, 'FuFumidi.exe'), ico, version);
  verifyExe(updater, ico);
  const source = path.join(unpacked, 'resources');
  assert(fs.readFileSync(path.join(source, 'icon.png')).equals(png), 'resources/icon.png');
  const archive = path.join(source, 'app.asar');
  const get = file => asar.extractFile(archive, path.join('renderer', 'dist', file));
  assert(get('app-icon.ico').equals(ico), 'shell icon');
  assert(get('app-icon.png').equals(png), 'window icon');
  for (const name of ['favicon.png', 'splash-logo.png']) {
    assert(get(name).equals(read('frontend/public/' + name)), name);
  }
  const logos = asar.listPackage(archive).map(file => file.split(path.sep).join('/'))
    .filter(file => file.startsWith('/renderer/dist/assets/logo-') && file.endsWith('.png'));
  assert(logos.some(file => get('assets/' + path.basename(file)).equals(read('frontend/src/assets/logo.png'))), 'UI logo');
  console.log('Windows artwork matches source');
}
if (require.main === module) verify(...process.argv.slice(2));
module.exports = { verify, verifyExe, verifyVersionInfo };
