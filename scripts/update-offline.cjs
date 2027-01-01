'use strict';

// Keep NSIS + portable installs canonical. Only an application-only update
// from a pre-7.8.6 runtime needs aliases in its signed application payload.
const fs = require('node:fs');
const path = require('node:path');
const offline = require('../main/update-offline');
function entries(root, version, baseVersion = '') {
  const entries = new Map();
  if (version !== offline.MIN || offline.applicable(baseVersion)) return entries;
  for (const group of offline.inventory()) {
    if (!offline.canonical(root, group)) throw Error('Missing release files: ' + group.dest);
    for (const e of group.files) {
      entries.set(group.stage + '/' + e.path, {
        file: path.join(root, group.dest, e.path), size: e.size, digest: e.sha256
      });
    }
  }
  return entries;
}
function copyToStaging(root, dir, version) {
  if (path.resolve(root) === path.resolve(dir)) throw Error('Cannot stage into an installation');
  const files = entries(root, version);
  for (const [name, source] of files) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), {recursive:true});
    fs.copyFileSync(source.file, file, fs.constants.COPYFILE_EXCL);
  }
  return files.size;
}
if (require.main === module) {
  const [root, dir, version] = process.argv.slice(2);
  if (!root || !dir || !version) throw Error('Expected: unpacked-dir staging-dir version');
  console.log('Offline supplement:', copyToStaging(root, dir, version), 'files');
}
module.exports = { entries, copyToStaging };
