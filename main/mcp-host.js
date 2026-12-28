'use strict';

const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { endpoint, proof, authentic } = require('./mcp-stdio.cjs');
const { profiles, catalog, record } = require('./mcp-tools');
const { createSession } = require('./mcp-protocol');

const random = bytes => crypto.randomBytes(bytes).toString('hex');
const disabled = profile => ({ enabled: false, profile: profile === 'full' ? 'readonly' : profile });
const rejected = code => Object.assign(new Error(code), { code });

function readAccess(file) {
  try {
    const stat = fs.lstatSync(file);
    if (stat.isFile() && stat.size < 2048) {
      const state = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (state.schema === 1 && profiles.includes(state.profile)) {
        if (state.enabled === true && typeof state.id === 'string' && /^[0-9a-f]{32}$/.test(state.id) &&
            (state.profile !== 'full' || state.fullApproved === true)) {
          return { enabled: true, profile: state.profile, id: state.id };
        }
        return disabled(state.profile);
      }
    }
  } catch { /* Missing or corrupt grants never enable access. */ }
  return disabled('readonly');
}

function writePrivate(file, content) {
  const temp = file + '.' + random(8) + '.tmp';
  try {
    fs.writeFileSync(temp, content, { mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, file);
  } finally {
    try { fs.unlinkSync(temp); } catch { /* Already promoted. */ }
  }
}

function createMcpHost({ directory, execPath, version, request, modules }) {
  const accessFile = path.join(directory, 'access.json');
  const launcher = path.join(directory, 'stdio.cjs');
  let access = readAccess(accessFile);
  let instance = null;
  let disposed = false;
  let changing = Promise.resolve();
  let mutating = false;
  let pending = 0;

  function status(error) {
    const running = !!instance?.server.listening;
    return { ok: !error, enabled: access.enabled, profile: access.profile, running,
      connections: running ? instance.connected.size : 0, ...(error && { error }) };
  }

  function save(next) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (!fs.lstatSync(directory).isDirectory()) throw new Error('Invalid directory');
    writePrivate(accessFile, JSON.stringify({ schema: 1, ...next,
      ...(next.profile === 'full' && next.enabled && { fullApproved: true }) }));
  }

  function stop() {
    const old = instance;
    instance = null;
    if (!old) return;
    for (const [socket, close] of old.peers) { close(); socket.destroy(); }
    old.peers.clear();
    old.connected.clear();
    old.server.close();
  }

  // The profile ID survives a restart. A running instance's private key and
  // pipe name do not need to outlive it, even when the grant remains enabled.
  function clearSession() {
    if (!instance) return;
    stop();
    try {
      if (access.enabled && readAccess(accessFile).id === access.id) save(access);
    } catch { /* The closed pipe and previous session key are already invalid. */ }
  }

  function accept(current, socket) {
    if (instance !== current || current.peers.size >= 8) return socket.destroy();
    const nonce = random(32);
    // Opaque per-connection scope for temporary renderer references. Neither
    // the JSON-RPC caller nor the copied config can select or reuse it.
    const clientId = random(16);
    let authenticated = false;
    let buffer = Buffer.alloc(0);
    let allowance = 80;
    let lastRefill = Date.now();
    const valid = () => !disposed && instance === current && !socket.destroyed;
    const session = createSession({
      tools: current.tools, version,
      disconnect: () => socket.destroy(),
      send(message) {
        if (!valid()) return;
        if (socket.writableLength > 512 * 1024) return socket.destroy();
        socket.write(JSON.stringify(message) + '\n');
      },
      async dispatch(tool, args, signal) {
        if (!valid() || !authenticated || current.tools.get(tool.spec.name) !== tool) throw rejected('UNAVAILABLE');
        const edit = !tool.readOnly;
        if (pending >= 12 || (edit && mutating)) throw rejected('BUSY');
        if (edit) mutating = true;
        pending++;
        try {
          const output = await request({ group: tool.group, name: tool.spec.name, args, clientId }, signal);
          if (!valid() || signal.aborted) throw rejected('UNAVAILABLE');
          return output;
        } finally {
          pending--;
          if (edit) mutating = false;
        }
      },
    });
    current.peers.set(socket, session.close);
    socket.setTimeout(4000, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.once('close', () => {
      session.close();
      current.peers.delete(socket);
      current.connected.delete(socket);
    });
    socket.write(nonce + ' ' + proof(current.key, 'server', nonce) + '\n');
    socket.on('data', chunk => {
      if (!valid()) return socket.destroy();
      const bytes = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
      let start = 0;
      for (;;) {
        const end = bytes.indexOf(10, start);
        if (end < 0) break;
        if (end - start > 65536 || !valid()) return socket.destroy();
        const line = bytes.toString('utf8', start, end);
        start = end + 1;
        if (!authenticated) {
          if (!authentic(line, proof(current.key, 'client', nonce))) return socket.destroy();
          authenticated = true;
          current.connected.add(socket);
          socket.setTimeout(0);
          continue;
        }
        const now = Date.now();
        allowance = Math.min(80, allowance + Math.max(0, now - lastRefill) * 0.02);
        lastRefill = now;
        if (--allowance < 0) return socket.destroy();
        session.receive(line);
      }
      if (bytes.length - start > (authenticated ? 65536 : 64)) return socket.destroy();
      buffer = Buffer.from(bytes.subarray(start));
    });
  }

  async function start() {
    if (disposed || !access.enabled || instance) return status();
    try {
      const current = { peers: new Map(), connected: new Set(), key: random(32), pipe: random(16),
        tools: catalog(access.profile, modules) };
      const server = net.createServer(socket => accept(current, socket));
      current.server = server;
      instance = current;
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen({ path: endpoint(current.pipe), exclusive: true }, () => {
          server.off('error', reject);
          server.on('error', () => { if (instance === current) clearSession(); });
          resolve();
        });
      });
      if (disposed || instance !== current) { server.close(); return status('UNAVAILABLE'); }
      // A fixed, dependency-free launcher works outside ASAR and does not
      // rely on a system Node installation or shell quoting on Windows.
      writePrivate(launcher, fs.readFileSync(path.join(__dirname, 'mcp-stdio.cjs')));
      save({ ...access, pipe: current.pipe, key: current.key });
      return status();
    } catch {
      stop();
      return status('UNAVAILABLE');
    }
  }

  function queue(action) {
    const run = changing.then(() => disposed ? status('UNAVAILABLE') : action());
    changing = run.catch(() => status('UNAVAILABLE'));
    return changing;
  }

  function setAccess(next) {
    return queue(async () => {
      if (!record(next) || typeof next.enabled !== 'boolean' || !profiles.includes(next.profile))
        return status('INVALID_ACCESS');
      const same = access.enabled === next.enabled && access.profile === next.profile;
      if (same) return access.enabled ? start() : status();
      if (next.enabled && next.profile === 'full' && next.confirmed !== true)
        return status('CONFIRM_REQUIRED');
      const changed = next.enabled ? { enabled: true, profile: next.profile, id: random(16) } : disabled(next.profile);
      stop();
      try {
        save(changed);
        access = changed;
      } catch {
        // A failed atomic replacement must not revive the old permission
        // on restart if this profile still allows deleting our grant.
        if (access.enabled) {
          try {
            if (readAccess(accessFile).id === access.id) fs.unlinkSync(accessFile);
            access = disabled('readonly');
          } catch { /* Report the persisted grant as stopped and retryable. */ }
        }
        return status('SAVE_FAILED');
      }
      return start();
    });
  }

  function clientConfig() {
    if (!access.enabled) return status('DISABLED');
    if (!instance?.server.listening) return status('UNAVAILABLE');
    const client = { command: execPath, args: [launcher],
      env: { ELECTRON_RUN_AS_NODE: '1', FUFUMIDI_MCP_PROFILE: access.id } };
    return { ...status(), config: { mcpServers: { fufumidi: client } } };
  }

  function dispose() {
    disposed = true;
    clearSession();
  }

  return { start: () => queue(start), setAccess, status: () => status(), clientConfig, dispose };
}

module.exports = { createMcpHost };
