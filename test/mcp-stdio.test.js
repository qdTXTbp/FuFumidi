'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { once, EventEmitter } = require('node:events');
const { pathToFileURL } = require('node:url');
const { createMcpHost } = require('../main/mcp-host');

// Independent JSON-RPC client. The launched process receives only its public
// client configuration. No application window, profile or file is used.
function client(t, config) {
  const { command, args, env } = config.mcpServers.fufumidi;
  const child = spawn(command, args, { windowsHide: true, shell: false,
    env: { ...process.env, ...env, NODE_OPTIONS: '', ELECTRON_NO_ASAR: '' } });
  const ended = once(child, 'close');
  const output = createInterface({ input: child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
  let errors = '';
  child.stderr.on('data', chunk => { errors += chunk; });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await ended;
  });
  const write = message => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  async function receive() {
    const line = await output.next();
    assert.equal(line.done, false, errors);
    const response = JSON.parse(line.value);
    assert.equal(response.jsonrpc, '2.0');
    return response;
  }
  async function invoke(id, method, params) {
    write({ id, method, params });
    const response = await receive();
    assert.equal(response.id, id);
    return response;
  }
  async function initialize() {
    const params = { clientInfo: { name: 'independent-test-client', version: '1' },
      protocolVersion: '2025-11-25', capabilities: {} };
    const response = await invoke(1, 'initialize', params);
    assert.equal(response.result.protocolVersion, params.protocolVersion);
    assert.deepEqual(response.result.capabilities, { tools: {} });
    write({ method: 'notifications/initialized' });
  }
  return { child, ended, initialize, invoke, receive, write, errors: () => errors };
}

function fixture(t, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'FuFumidi 中文 空格-'));
  const hosts = [];
  const create = () => {
    const host = createMcpHost({ directory, execPath: process.execPath, version: '7.8.2',
      request: async () => ({ loaded: true, trackCount: 2, noteCount: 17, ticksPerQuarter: 480,
        title: 'private song', path: 'C:\\hidden\\test.mid', apiKey: 'private key' }), ...options });
    hosts.push(host);
    return host;
  };
  t.after(() => {
    for (const host of hosts) host.dispose();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return { directory, create, host: create() };
}

const readonly = { enabled: true, profile: 'readonly' };
const full = { enabled: true, profile: 'full', confirmed: true };
const standard = ['project_summary', 'list_tracks', 'selection_notes', 'task_progress'];
const modern = { _meta: {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientInfo': { name: 'independent-test-client', version: '1' },
  'io.modelcontextprotocol/clientCapabilities': {},
} };
const opts = { timeout: 10000 };

test('off by default, no launcher before consent, invalid access fails closed', opts, async t => {
  const { host, directory } = fixture(t);
  assert.deepEqual(await host.start(), { ok: true, enabled: false, profile: 'readonly', running: false, connections: 0 });
  assert.deepEqual(fs.readdirSync(directory), []);
  assert.equal(host.clientConfig().error, 'DISABLED');
  assert.equal((await host.setAccess({ enabled: true, profile: 'unknown' })).error, 'INVALID_ACCESS');
  assert.equal((await host.setAccess({ ...full, confirmed: false })).error, 'CONFIRM_REQUIRED');
  assert.equal(host.status().running, false);
  assert.equal((await host.setAccess({ enabled: false, profile: 'summary' })).profile, 'summary');
  assert.equal((await host.setAccess({ enabled: false, profile: 'full' })).profile, 'readonly');
});

test('invalid saved grants stay off and a failed launcher install can be retried safely', opts, async t => {
  const { directory, create } = fixture(t);
  const grant = path.join(directory, 'access.json');
  for (const data of ['{', JSON.stringify({ schema: 1, enabled: true, profile: 'full', id: 'a'.repeat(32) }),
    JSON.stringify({ schema: 1, enabled: true, profile: 'full', id: ['b'.repeat(32)], fullApproved: true })]) {
    fs.writeFileSync(grant, data);
    assert.equal((await create().start()).enabled, false);
  }
  const host = create();
  const launcher = path.join(directory, 'stdio.cjs');
  fs.mkdirSync(launcher);
  const failed = await host.setAccess(readonly);
  assert.equal(failed.error, 'UNAVAILABLE');
  assert.equal(failed.running, false);
  assert.equal(failed.enabled, true);
  assert.equal(host.clientConfig().config, undefined);
  fs.rmdirSync(launcher);
  assert.equal((await host.setAccess(readonly)).running, true);
  const cli = client(t, host.clientConfig().config);
  await cli.initialize();
});

test('a failed grant replacement revokes existing peers and drops the stale grant if possible', opts, async t => {
  const { host, create, directory } = fixture(t);
  await host.setAccess(readonly);
  const cli = client(t, host.clientConfig().config);
  await cli.initialize();
  const rename = fs.renameSync;
  const failing = t.mock.method(fs, 'renameSync', (source, target) => {
    if (target === path.join(directory, 'access.json')) throw new Error('simulated failure');
    return rename(source, target);
  });
  const revoked = await host.setAccess({ enabled: false, profile: 'readonly' });
  failing.mock.restore();
  await cli.ended;
  assert.equal(revoked.error, 'SAVE_FAILED');
  assert.equal(revoked.running, false);
  assert.equal(revoked.connections, 0);
  assert.equal((await create().start()).enabled, false);
});

test('legacy stdio handshake, scoped schemas and allowlisted results across spaces and Unicode', opts, async t => {
  const { host, directory } = fixture(t);
  assert.equal((await host.setAccess(readonly)).running, true);
  const { config } = host.clientConfig();
  const local = JSON.parse(fs.readFileSync(path.join(directory, 'access.json'), 'utf8'));
  assert.ok(!JSON.stringify(config).includes(local.key));
  assert.ok(!JSON.stringify(config).includes(local.pipe));
  const cli = client(t, config);
  await cli.initialize();
  assert.equal(host.status().connections, 1);
  const list = await cli.invoke(2, 'tools/list', {});
  assert.deepEqual(list.result.tools.map(x => x.name), standard);
  assert.equal(list.result.tools.every(x => x.annotations.readOnlyHint), true);
  const summary = await cli.invoke(3, 'tools/call', { name: 'project_summary', arguments: {} });
  assert.equal(summary.result.structuredContent.noteCount, 17);
  assert.deepEqual(JSON.parse(summary.result.content[0].text), summary.result.structuredContent);
  assert.doesNotMatch(JSON.stringify(summary), /private|hidden|test\.mid/);
  for (const [id, name, args] of [[4, 'editor_edit', {}], [5, 'list_tracks', { path: 'C:\\data' }],
    [6, 'selection_notes', { limit: 5000 }], [7, 'project_summary', null]]) {
    assert.equal((await cli.invoke(id, 'tools/call', { name, arguments: args })).error.code, -32602);
  }
  assert.equal((await cli.invoke(8, 'files/read', {})).error.code, -32601);
  cli.child.stdin.end();
  await cli.ended;
});

test('modern request metadata, discovery, revocation, restart and no cross-profile reuse', opts, async t => {
  const { host, create, directory } = fixture(t);
  await host.setAccess({ enabled: true, profile: 'summary' });
  const { config } = host.clientConfig();
  const cli = client(t, config);
  assert.equal((await cli.invoke(1, 'server/discover', {})).error.code, -32602);
  const discover = await cli.invoke(2, 'server/discover', modern);
  assert.deepEqual(discover.result.supportedVersions, ['2026-07-28']);
  assert.equal(discover.result.cacheScope, 'private');
  const tools = await cli.invoke(3, 'tools/list', modern);
  assert.deepEqual(tools.result.tools.map(x => x.name), standard.slice(0, 2));
  assert.equal(tools.result.resultType, 'complete');
  assert.equal((await cli.invoke(4, 'tools/call', { ...modern, name: 'task_progress' })).error.code, -32602);
  const future = { _meta: { ...modern._meta, 'io.modelcontextprotocol/protocolVersion': '2099-01-01' } };
  assert.equal((await cli.invoke(5, 'server/discover', future)).error.code, -32022);
  host.dispose();
  await cli.ended;
  const grant = JSON.parse(fs.readFileSync(path.join(directory, 'access.json'), 'utf8'));
  assert.equal(grant.key, undefined);
  assert.equal(grant.pipe, undefined);
  const restarted = create();
  assert.equal((await restarted.start()).running, true);
  const old = client(t, config);
  await old.initialize();
  await restarted.setAccess({ enabled: true, profile: 'tasks' });
  await old.ended;
  const stale = client(t, config);
  assert.equal((await stale.ended)[0], 1);
  assert.doesNotMatch(stale.errors(), /中文|access\.json|[A-Z]:\\/);
  const active = client(t, restarted.clientConfig().config);
  await active.initialize();
  assert.deepEqual((await active.invoke(7, 'tools/list')).result.tools.map(x => x.name), ['task_progress']);
  await restarted.setAccess({ enabled: false, profile: 'tasks' });
  await active.ended;
  assert.equal(restarted.status().connections, 0);
});

test('full tools validate nested input, prevent replay and abort in-flight work when access changes', opts, async t => {
  const modules = { editor: [], app: [{ name: 'app_test', description: 'test', inputSchema: {
    type: 'object', additionalProperties: false, required: ['amount'],
    properties: { amount: { type: 'integer', minimum: 0, maximum: 1 }, rows: { type: 'array',
      items: { type: 'object', properties: { value: { type: 'string' } }, additionalProperties: false } } },
  } }, { name: 'app_inspect', description: 'inspect', annotations: { readOnlyHint: true },
    inputSchema: { type: 'object', properties: {}, additionalProperties: false } }] };
  const started = Promise.withResolvers();
  const aborted = Promise.withResolvers();
  let runs = 0;
  const { host } = fixture(t, { modules, request: async ({ name, args }, signal) => {
    if (name === 'app_inspect') return { ok: true, label: '目录：/home/private' };
    runs++;
    if (args.amount === 0) return { ok: true, revision: 2, name: 'C:\\private', apiKey: 'secret',
      controls: [{ api_key: 'secret', id: 1, access_key: 'secret', credentials: 'secret', label: 'ok' }] };
    started.resolve();
    return new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => { aborted.resolve(); reject(new Error('private path')); }, { once: true });
    });
  } });
  assert.equal((await host.setAccess(full)).running, true);
  const cli = client(t, host.clientConfig().config);
  await cli.initialize();
  const call = (id, args) => cli.invoke(id, 'tools/call', { name: 'app_test', arguments: args });
  assert.equal((await call(2, { amount: 4 })).error.code, -32602);
  assert.equal((await call(3, { amount: 1, rows: [{ path: 'file' }] })).error.code, -32602);
  assert.equal((await call(4, { amount: 1, rows: [{ value: 'file:///private' }] })).error.code, -32602);
  assert.equal(runs, 0);
  const success = await call(5, { amount: 0 });
  assert.equal(success.result.structuredContent.revision, 2);
  assert.deepEqual(success.result.structuredContent.controls, [{ id: 1, label: 'ok' }]);
  assert.doesNotMatch(JSON.stringify(success), /private|secret/);
  assert.equal((await call(5, { amount: 0 })).error.code, -32600);
  assert.equal(runs, 1);
  cli.write({ id: 6, method: 'tools/call', params: { name: 'app_test', arguments: { amount: 1 } } });
  await started.promise;
  assert.equal((await call(7, { amount: 0 })).result.content[0].text, 'BUSY');
  const inspection = await cli.invoke(8, 'tools/call', { name: 'app_inspect' });
  assert.deepEqual(inspection.result.structuredContent, { ok: true, label: null });
  await host.setAccess(readonly);
  await Promise.all([aborted.promise, cli.ended]);
  assert.equal(runs, 2);
  assert.equal(host.status().connections, 0);
});

test('shipped tool declarations reach two clients, with bounded editor inputs and closed overlong streams', opts, async t => {
  const editor = require('../shared/mcp-editor.json');
  const app = require('../shared/mcp-app.json');
  const received = [];
  const { host } = fixture(t, { request: async data => {
    received.push(data);
    if (data.name === 'app_status') return { ok: true, view: 'edit', clientId: data.clientId };
    return { ok: true, matched: data.args.notes.length };
  } });
  assert.equal((await host.setAccess(full)).running, true);
  const { config } = host.clientConfig();
  const first = client(t, config);
  const second = client(t, config);
  await Promise.all([first.initialize(), second.initialize()]);
  assert.equal(host.status().connections, 2);
  const names = (await first.invoke(2, 'tools/list')).result.tools.map(tool => tool.name);
  assert.deepEqual(names, [...standard, ...app.map(t => t.name), ...editor.map(t => t.name)]);
  assert.ok(names.includes('editor_insert_notes'));
  const insert = (id, notes) => first.invoke(id, 'tools/call', { name: 'editor_insert_notes',
    arguments: { notes, previewOnly: true } });
  const row = { startTick: 0, endTick: 240, pitch: 60, velocity: 100 };
  assert.equal((await insert(3, [{ ...row, pitch: 128 }])).error.code, -32602);
  assert.equal((await insert(4, Array(513).fill(row))).error.code, -32602);
  assert.equal((await insert(5, [{ ...row, unexpected: true }])).error.code, -32602);
  assert.equal((await insert(6, Array(512).fill(row))).result.structuredContent.matched, 512);
  assert.equal(received.length, 1);
  assert.equal(received[0].group, 'editor');
  const status = await second.invoke(2, 'tools/call', { name: 'app_status' });
  assert.deepEqual(status.result.structuredContent, { ok: true, view: 'edit' });
  assert.match(received[0].clientId, /^[0-9a-f]{32}$/);
  assert.notEqual(received[0].clientId, received[1].clientId);
  await second.invoke(3, 'tools/call', { name: 'app_status' });
  assert.equal(received[1].clientId, received[2].clientId);
  for (const [id, name, args] of [
    [7, 'app_navigate', { page: 'settings' }],
    [8, 'app_activate', { ref: 'control-1', clientId: received[1].clientId }],
    [9, 'app_set_control', { ref: 'control-1', text: 'https://example.invalid' }],
    [10, 'app_set_control', { ref: 'control-1', text: 'C:\\private' }],
  ]) assert.equal((await first.invoke(id, 'tools/call', { name, arguments: args })).error.code, -32602);
  assert.equal(received.length, 3);
  first.child.stdin.write('{\n');
  assert.equal((await first.receive()).error.code, -32700);
  first.child.stdin.write(' '.repeat(65537) + '\n');
  await first.ended;
  assert.deepEqual((await second.invoke(4, 'ping')).result, {});
  assert.equal(host.status().connections, 1);
  await host.setAccess(readonly);
  await second.ended;
});

test('the installed-style Electron executable can host the isolated stdio launcher', {
  ...opts, skip: process.platform !== 'win32' || !fs.existsSync(path.join(__dirname, '../node_modules/electron/dist/electron.exe')),
}, async t => {
  const { host } = fixture(t, { execPath: path.join(__dirname, '../node_modules/electron/dist/electron.exe') });
  await host.setAccess(readonly);
  const cli = client(t, host.clientConfig().config);
  await cli.initialize();
  assert.deepEqual((await cli.invoke(2, 'tools/list')).result.tools.map(x => x.name), standard);
  await host.setAccess({ enabled: false, profile: 'readonly' });
  await cli.ended;
});

test('mock desktop IPC binds snapshots to the trusted main frame and cancels late work', opts, async t => {
  const { registerMcpIpc } = require('../main/mcp');
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'FuFumidi 桌面 测试-'));
  const handlers = new Map();
  const ipcMain = Object.assign(new EventEmitter(), {
    handle: (channel, callback) => handlers.set(channel, callback),
    removeHandler: channel => handlers.delete(channel),
  });
  const app = Object.assign(new EventEmitter(), { getPath: () => rootDir, getVersion: () => '7.8.2' });
  const messages = new EventEmitter();
  const mainFrame = {
    url: pathToFileURL(path.join(rootDir, 'renderer', 'dist', 'index.html')).href + '#/views?tab=edit',
    send: (channel, msg) => messages.emit(channel, msg),
  };
  const contents = Object.assign(new EventEmitter(), { mainFrame, isDestroyed: () => false });
  const win = Object.assign(new EventEmitter(), { webContents: contents });
  const owner = { sender: contents, senderFrame: mainFrame };
  const other = { sender: contents, senderFrame: { ...mainFrame } };
  const service = registerMcpIpc({ ipcMain, app, win, rootDir });
  t.after(() => {
    service.dispose();
    fs.rmSync(rootDir, { recursive: true, force: true });
  });
  assert.equal((await handlers.get('mcp:set-access')(other, full)).error, 'ACCESS_DENIED');
  assert.equal((await handlers.get('mcp:set-access')(owner, readonly)).running, true);
  assert.equal((await handlers.get('mcp:client-config')(other)).config, undefined);
  const cli = client(t, (await handlers.get('mcp:client-config')(owner)).config);
  await cli.initialize();
  const ask = async id => {
    const sent = once(messages, 'mcp:request');
    cli.write({ id, method: 'tools/call', params: { name: 'project_summary' } });
    return (await sent)[0];
  };
  const first = await ask(2);
  assert.equal(first.op, 'run');
  assert.equal(first.name, 'project_summary');
  ipcMain.emit('mcp:response', other, first.id, { noteCount: 111 });
  ipcMain.emit('mcp:response', owner, 'unknown-id', { noteCount: 222 });
  ipcMain.emit('mcp:response', owner, first.id, { noteCount: 9 });
  assert.equal((await cli.receive()).result.structuredContent.noteCount, 9);
  const second = await ask(3);
  const canceled = once(messages, 'mcp:request');
  cli.write({ method: 'notifications/cancelled', params: { requestId: 3 } });
  assert.deepEqual((await canceled)[0], { op: 'cancel', id: second.id });
  ipcMain.emit('mcp:response', owner, second.id, { noteCount: 555 });
  assert.deepEqual((await cli.invoke(4, 'ping')).result, {});
  const third = await ask(5);
  contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });
  const timedOut = once(messages, 'mcp:request');
  assert.equal((await cli.receive()).result.content[0].text, 'TIMEOUT');
  assert.deepEqual((await timedOut)[0], { op: 'cancel', id: third.id });
  ipcMain.emit('mcp:response', owner, third.id, { noteCount: 444 });
  assert.deepEqual((await cli.invoke(6, 'ping')).result, {});
  const fourth = await ask(7);
  const navigating = once(messages, 'mcp:request');
  contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
  assert.deepEqual((await navigating)[0], { op: 'cancel', id: fourth.id });
  assert.equal((await cli.receive()).result.content[0].text, 'UNAVAILABLE');
  mainFrame.url = 'https://example.invalid/';
  assert.equal((await handlers.get('mcp:set-access')(owner, full)).error, 'ACCESS_DENIED');
  assert.equal((await cli.invoke(8, 'tools/call', { name: 'project_summary' })).result.content[0].text, 'UNAVAILABLE');
  win.emit('closed');
  await cli.ended;
  assert.equal(handlers.size, 0);
  assert.equal(ipcMain.listenerCount('mcp:response'), 0);
});
