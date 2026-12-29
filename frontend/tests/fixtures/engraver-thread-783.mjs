// Node transport for the shipped worker. Only the bundled UMD/WASM file may
// be loaded here, and the normal worker owns the actual Verovio toolkit.
import { parentPort } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { readFileSync } from 'node:fs';
import Module, { createRequire } from 'node:module';
import { runInThisContext } from 'node:vm';

if (parentPort) {
  globalThis.self = { postMessage:data => parentPort.postMessage(data) };
  globalThis.importScripts = url => {
    const vendor = new URL('../../public/vendor/verovio-toolkit-wasm.js',import.meta.url);
    if (url !== vendor.href) throw new Error('Unexpected worker URL');
    const file = fileURLToPath(vendor), mod = { exports:{} };
    runInThisContext(Module.wrap(readFileSync(file,'utf8')), { filename:file })(
      mod.exports,createRequire(import.meta.url),mod,file,dirname(file));
    self.verovio = mod.exports;
  };
  await import('../../src/core/viz/score-video/engraver-worker.js');
  parentPort.on('message', data => self.onmessage({ data }));
}
