'use strict';

// This self-contained launcher is copied next to the private desktop grant.
// It runs as Node, including in an installed Electron build. Only stdio and
// a local authenticated pipe are used. Do not put secrets in the MCP config.
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const os = require('node:os');

function endpoint(id) {
  if (!/^[a-f0-9]{32}$/.test(id)) throw new Error('Invalid local endpoint');
  const name = 'fufumidi-mcp-' + id;
  return process.platform === 'win32' ? '\\\\.\\pipe\\' + name : path.join(os.tmpdir(), name + '.sock');
}

function proof(key, purpose, challenge) {
  return crypto.createHmac('sha256', Buffer.from(key, 'hex')).update(purpose + ':' + challenge).digest('hex');
}

function authentic(value, expected) {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) &&
    crypto.timingSafeEqual(Buffer.from(value, 'hex'), Buffer.from(expected, 'hex'));
}

function launch() {
  let peer;
  let connected = false;
  let closed = false;
  function exit(failed) {
    if (closed) return;
    closed = true;
    if (failed) {
      process.stderr.write('FuFumidi MCP is unavailable. Open FuFumidi and check local access.\n');
      process.exitCode = 1;
    }
    peer?.destroy();
    process.stdin.destroy();
  }
  process.stdout.on('error', () => exit(false));
  process.stdin.on('error', () => exit(false));
  try {
    const state = JSON.parse(fs.readFileSync(path.join(__dirname, 'access.json'), 'utf8'));
    if (state.enabled !== true || state.id !== process.env.FUFUMIDI_MCP_PROFILE ||
        !/^[0-9a-f]{32}$/.test(state.id) || !/^[0-9a-f]{64}$/.test(state.key)) return exit(true);
    peer = net.createConnection({ path: endpoint(state.pipe) });
    peer.setTimeout(4000, () => exit(true));
    peer.on('error', () => exit(!connected));
    peer.on('close', () => exit(!connected));
    let greeting = '';
    function receive(chunk) {
      greeting += chunk.toString('ascii');
      if (greeting.length > 140) return exit(true);
      if (!greeting.endsWith('\n')) return;
      const [nonce, mac] = greeting.trimEnd().split(' ');
      if (!/^[0-9a-f]{64}$/.test(nonce) || !authentic(mac, proof(state.key, 'server', nonce))) return exit(true);
      peer.off('data', receive);
      peer.setTimeout(0);
      peer.write(proof(state.key, 'client', nonce) + '\n');
      connected = true;
      peer.pipe(process.stdout, { end: false });
      process.stdin.pipe(peer);
    }
    peer.on('data', receive);
  } catch { exit(true); }
}

if (require.main === module) launch();
module.exports = { endpoint, proof, authentic };
