'use strict';

// A launcher can close either log pipe while a window, export or download
// continues to run. Do not turn that into an Electron main-process dialog.
// File streams, worker IPC and transport errors keep their normal semantics.
function guardOutputPipes(stdout = process.stdout, stderr = process.stderr) {
  for (const stream of new Set([stdout, stderr])) {
    if (!stream || stream.listeners('error').includes(outputError)) continue;
    stream.on('error', outputError);
  }
}
function outputError(error) {
  if (error?.code === 'EPIPE') return;
  if (this.listenerCount('error') === 1) throw error;
}
module.exports = { guardOutputPipes };
