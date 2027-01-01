'use strict';
// electronDist copies Electron's demo ASAR even though our application has
// its own ASAR. Remove only a byte-identical, non-linked build output.
const fs = require('node:fs');
const path = require('node:path');
module.exports = async function afterPack({appOutDir,electronPlatformName}) {
  if (electronPlatformName !== 'win32') return;
  const packaged = path.resolve(appOutDir,'resources');
  const stale = path.join(packaged,'default_app.asar');
  const stat = fs.lstatSync(stale,{throwIfNoEntry:false});
  if (!stat) return;
  const demo = path.resolve(__dirname,'../node_modules/electron/dist/resources/default_app.asar');
  if (!stat.isFile() || stat.nlink!==1 || path.relative(packaged,fs.realpathSync(packaged)) ||
      path.resolve(stale).toLowerCase()===fs.realpathSync(demo).toLowerCase() ||
      !fs.lstatSync(path.join(packaged,'app.asar')).isFile() ||
      !fs.readFileSync(demo).equals(fs.readFileSync(stale))) throw Error('Unexpected Electron demo payload');
  fs.unlinkSync(stale);
};
