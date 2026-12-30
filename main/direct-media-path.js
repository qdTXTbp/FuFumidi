'use strict';
const fs = require('node:fs');
const path = require('node:path');

// A Windows TEMP path can contain an 8.3 alias (e.g. RUNNER~1). realpath
// expands those aliases as well as links. Accept only an expansion at the
// same depth, on the same local drive, with identical non-link file IDs.
// Keep the usual path free of extra filesystem calls, including large scans.
function directMediaPath(input, real) {
  const local = path.resolve(input);
  if (path.relative(local, real) === '') return true;
  if (process.platform !== 'win32' || !/^[a-z]:\\/i.test(local)) return false;
  const short = local.split('\\');
  const full = real.split('\\');
  if (short.length !== full.length || short[0].toLowerCase() !== full[0].toLowerCase()) return false;
  for (let i = 1; i < short.length; i++) {
    if (short[i].toLowerCase() === full[i].toLowerCase()) continue;
    if (!/^[^\\.: ]{1,6}~\d+(?:\.[^\\.: ]{1,3})?$/.test(short[i]) ||
        short[i].split('.')[0].length > 8) return false;
    const a = fs.lstatSync(short.slice(0, i + 1).join('\\'), {bigint:true});
    const b = fs.lstatSync(full.slice(0, i + 1).join('\\'), {bigint:true});
    if (a.isSymbolicLink() || b.isSymbolicLink() || !a.ino ||
        a.dev !== b.dev || a.ino !== b.ino) return false;
  }
  return true;
}
module.exports = {directMediaPath};
