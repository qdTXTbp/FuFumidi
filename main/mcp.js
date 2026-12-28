'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const { fileURLToPath } = require('node:url');
const { createMcpHost } = require('./mcp-host');

function registerMcpIpc({ ipcMain, app, win, rootDir }) {
  const contents = win.webContents;
  const expected = path.resolve(rootDir, 'renderer', 'dist', 'index.html');
  const waiting = new Map();
  let disposed = false;
  function trusted(frame) {
    try {
      if (disposed || contents.isDestroyed() || !frame || frame !== contents.mainFrame) return false;
      const url = new URL(frame.url);
      return url.protocol === 'file:' && !url.host && path.resolve(fileURLToPath(url)) === expected;
    } catch { return false; }
  }

  function request(payload, signal) {
    return new Promise((resolve, reject) => {
      const frame = contents.mainFrame;
      const unavailable = code => reject(Object.assign(new Error(code), { code }));
      if (!trusted(frame) || signal.aborted) return unavailable('UNAVAILABLE');
      const id = crypto.randomBytes(16).toString('hex');
      const timer = setTimeout(() => finish('TIMEOUT'), payload.group === 'snapshot' ? 4000 : 15000);
      const abort = () => finish('UNAVAILABLE');
      function finish(code, output) {
        if (!waiting.delete(id)) return;
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        if (code) {
          if (trusted(frame)) {
            try { frame.send('mcp:request', { op: 'cancel', id }); } catch { /* Closing. */ }
          }
          unavailable(code);
        } else resolve(output);
      }
      waiting.set(id, { frame, finish });
      signal.addEventListener('abort', abort, { once: true });
      try { frame.send('mcp:request', { op: 'run', id, ...payload }); }
      catch { abort(); }
    });
  }

  const host = createMcpHost({
    directory: path.join(app.getPath('userData'), 'fufumidi', 'mcp'),
    execPath: process.execPath, version: app.getVersion(), request,
  });
  const channels = { 'mcp:status': host.status, 'mcp:set-access': host.setAccess, 'mcp:client-config': host.clientConfig };
  for (const [channel, fn] of Object.entries(channels)) {
    ipcMain.handle(channel, (event, payload) => {
      if (event.sender !== contents || !trusted(event.senderFrame))
        return { ok: false, enabled: false, profile: 'readonly', running: false, connections: 0, error: 'ACCESS_DENIED' };
      return fn(payload);
    });
  }
  function onResponse(event, id, output) {
    if (event.sender !== contents || !trusted(event.senderFrame) || typeof id !== 'string') return;
    const row = waiting.get(id);
    if (!row || row.frame !== event.senderFrame) return;
    row.finish(output == null ? 'UNAVAILABLE' : null, output);
  }
  function invalidate() {
    for (const row of waiting.values()) row.finish('UNAVAILABLE');
  }
  function onNavigate(details) {
    if (details.isMainFrame && !details.isSameDocument) invalidate();
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    host.dispose();
    invalidate();
    ipcMain.removeListener('mcp:response', onResponse);
    for (const name of Object.keys(channels)) ipcMain.removeHandler(name);
    contents.removeListener('did-start-navigation', onNavigate);
    contents.removeListener('render-process-gone', invalidate);
    app.removeListener('will-quit', dispose);
    win.removeListener('closed', dispose);
  }
  ipcMain.on('mcp:response', onResponse);
  contents.on('did-start-navigation', onNavigate);
  contents.on('render-process-gone', invalidate);
  app.once('will-quit', dispose);
  win.once('closed', dispose);
  void host.start();
  return { dispose };
}

module.exports = { registerMcpIpc };
