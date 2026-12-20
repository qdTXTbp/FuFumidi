'use strict';
const path = require('node:path');
const asar = require('@electron/asar');

function verifyVersion(file,expected=require('../package.json').version) {
  const read = name => asar.extractFile(file,path.normalize(name)).toString('utf8');
  const version = JSON.parse(read('package.json')).version;
  if (!version || version !== expected) throw Error('Unexpected ASAR version: '+version+' (expected '+expected+')');
  // Read the entry that index.html loads, not another chunk containing a
  // historical changelog or a stale asset left over from a prior build.
  const html = read('renderer/dist/index.html');
  const entry = html.match(/<script\b[^>]*\bsrc=["']\.\/(assets\/index-[\w-]+\.js)["']/i)?.[1];
  if (!entry) throw Error('Renderer entry missing from index.html');
  const js = read('renderer/dist/'+entry);
  if (!js.includes(JSON.stringify('v'+version)) && !js.includes("'v"+version+"'")) {
    throw Error('Renderer version mismatch. Rebuild the frontend for '+version);
  }
  return version;
}

if (require.main===module) {
  const file=path.resolve(process.argv[2] || 'release/win-unpacked/resources/app.asar');
  console.log('[verified] renderer and ASAR',verifyVersion(file));
}
module.exports={verifyVersion};
