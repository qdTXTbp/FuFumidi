'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');

// Exercise the real IPC closure without an Electron instance, network or user data.
function handlersFor(installer) {
  const handlers = new Map();
  const filename = path.resolve(__dirname, '../main/plugins.js');
  const deps = {
    '../plugin-host': class { setRoots() {} loadAll() {} list() { return []; } },
    '../plugin-contract': {},
    './paths': {},
    './fast-download': () => ({}),
    './plugin-registry': { recover() {} },
    './plugin-install': { cleanupTrash() {}, ...installer },
    semver: { valid: value => value },
    'node:crypto': require('node:crypto'),
  };
  const mod = { exports: {} };
  vm.compileFunction(fs.readFileSync(filename, 'utf8'), ['require', 'module', '__dirname'], { filename })(
    id => deps[id], mod, path.dirname(filename)
  );
  const service = mod.exports.createPluginService({
    app: { getVersion: () => '7.1.0', getPath: () => 'fixture' },
    path, fs: { mkdirSync() {} }, readSettings: () => ({ plugin_signing_pubkey: 'fixture' }),
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler), on() {} },
  });
  service.registerPluginsIpc();
  return (name, sender, ...args) => handlers.get('plugins:' + name)({ sender }, ...args);
}
const preview = token => ({ ok: true, token, manifest: { version: '1.0.0' } });

test('reloading a confirmation page releases its preview and a later install can proceed', async () => {
  const sender = new EventEmitter();
  const discarded = [];
  const call = handlersFor({
    download: ({ slug }) => preview(slug), discard: token => discarded.push(token),
  });
  assert.equal((await call('installFromPlatform', sender, 'first')).ok, true);
  sender.emit('did-navigate');
  assert.deepEqual(discarded, ['first']);
  assert.deepEqual(sender.eventNames(), []);
  assert.equal((await call('installFromPlatform', sender, 'second')).ok, true);
  assert.equal(call('cancelInstall', sender, 'second'), true);
  assert.deepEqual(sender.eventNames(), []);
});

test('late preview from crashed renderer cannot unlock another window’s pending confirmation', async () => {
  const a = new EventEmitter(), b = new EventEmitter();
  const discarded = [];
  let finish;
  const call = handlersFor({
    download: ({ slug }) => slug === 'first' ? new Promise(resolve => { finish = resolve; }) : preview(slug),
    discard: token => discarded.push(token),
  });
  const pending = call('installFromPlatform', a, 'first');
  a.emit('render-process-gone');
  assert.equal((await call('installFromPlatform', b, 'next')).ok, true);
  finish(preview('first'));
  assert.equal((await pending).code, 'CANCELED');
  assert.deepEqual(discarded, ['first']);
  assert.equal((await call('installFromPlatform', a, 'other')).code, 'BUSY');
  assert.equal(call('cancelInstall', b, 'next'), true);
});

test('navigation cannot unlock an active install, including one that ultimately fails', async () => {
  const sender = new EventEmitter();
  let finish;
  const call = handlersFor({
    download: ({ slug }) => preview(slug), discard() {},
    install: () => new Promise(resolve => { finish = resolve; }),
  });
  await call('installFromPlatform', sender, 'current');
  const running = call('confirmInstall', sender, 'current');
  sender.emit('did-navigate');
  sender.emit('render-process-gone');
  assert.equal((await call('installFromPlatform', sender, 'other')).code, 'BUSY');
  finish({ ok: false, code: 'INSTALL_FAILED' });
  assert.equal((await running).code, 'INSTALL_FAILED');
  assert.deepEqual(sender.eventNames(), []);
  assert.equal((await call('installFromPlatform', sender, 'retry')).ok, true);
  assert.equal(call('cancelInstall', sender, 'retry'), true);
});
