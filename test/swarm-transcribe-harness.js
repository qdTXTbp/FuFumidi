'use strict';
// Shared fake-process harness for swarm-transcribe tests (no Electron, no real Python).
const { EventEmitter } = require('node:events');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO = path.resolve(__dirname, '..');
const state = { root: null, spawnImpl: null, spawned: [] };

const pathsStub = {
  pauseFlagFile: () => path.join(state.root || os.tmpdir(), 'fufumidi_pause.flag'),
  tempDir: () => state.root || os.tmpdir(),
  dataRoot: () => state.root || os.tmpdir(),
  modelsDir: () => path.join(state.root || os.tmpdir(), 'models'),
  cacheRoot: () => path.join(state.root || os.tmpdir(), 'cache'),
  at: (...parts) => path.join(state.root || os.tmpdir(), ...parts),
};
const logStub = { write() {}, installLogging() { return { write() {}, logFile: () => '' }; } };

function stubModule(rel, exports) {
  const filename = require.resolve(rel);
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
}

// Install module doubles before main/engine.js and main/task-queue.js are required.
stubModule('../main/paths.js', pathsStub);
stubModule('../main/log.js', logStub);

let nextPid = 810000;
function makeFakeChild(args = []) {
  const child = new EventEmitter();
  nextPid += 1;
  child.pid = nextPid;
  child.exitCode = null;
  child.signalCode = null;
  child.killed = false;
  child.killCalls = 0;
  child.args = args;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = { writes: [], write(s) { this.writes.push(String(s)); return true; } };
  child.kill = function kill() {
    child.killCalls += 1;
    if (child.exitCode !== null || child.killed) return true;
    child.killed = true;
    child.exitCode = 0;
    setImmediate(() => { child.emit('exit', 0, null); child.emit('close', 0, null); });
    return true;
  };
  child.closeWith = function closeWith(code = 0) {
    if (child.exitCode !== null) return;
    child.exitCode = code;
    child.emit('close', code, null);
  };
  child.emitOut = function emitOut(data) {
    child.stdout.emit('data', Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8'));
  };
  child.emitErr = function emitErr(data) {
    child.stderr.emit('data', Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8'));
  };
  return child;
}

// Patch once, before engine.js copies spawn into its closure.
cp.spawn = function fakeSpawn(...args) {
  if (!state.spawnImpl) throw new Error('unexpected child_process.spawn in swarm harness');
  const child = state.spawnImpl(...args);
  if (child) state.spawned.push(child);
  return child;
};
cp.spawnSync = function fakeSpawnSync() { return { status: 1, stdout: '', stderr: '', pid: 0 }; };

const { createEngineService } = require('../main/engine.js');
const { registerTaskQueueIpc } = require('../main/task-queue.js');
const { createTaskCenter } = require('../main/taskcenter.js');

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(fn, timeoutMs = 2000, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('timed out waiting for ' + label);
    await delay(5);
  }
}

function setRoot(root) { state.root = root; }

function makeQueueHarness(t, opts = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-swarm-transcribe-'));
  setRoot(root);
  state.spawned = [];
  state.spawnImpl = opts.spawnImpl || ((cmd, args, options) => {
    const child = makeFakeChild(args);
    child.cmd = cmd; child.spawnOptions = options;
    if (opts.autoReady !== false && args && args[1] === 'worker') {
      queueMicrotask(() => { try { child.emitOut('###READY\n'); } catch {} });
    }
    if (opts.onSpawn) opts.onSpawn(child, args, options);
    return child;
  });
  const audio = path.join(root, 'song.wav');
  if (!opts.missingAudio) fs.writeFileSync(audio, 'fake-audio');
  const service = createEngineService({
    resolvePython: () => 'fake-python',
    engineDir: () => root,
    engineEnv: () => ({}),
  });
  const center = createTaskCenter({ emit() {}, emitIntervalMs: 100000 });
  const handlers = new Map();
  const ipcMain = { handle(channel, fn) { handlers.set(channel, fn); } };
  const sent = [];
  const win = { isDestroyed: () => false, webContents: { send: (channel, payload) => sent.push({ channel, payload }) } };
  const pluginEvents = [];
  registerTaskQueueIpc({
    ipcMain,
    BrowserWindow: { fromWebContents: () => win },
    app: {},
    path,
    fs,
    spawnEngine: service.spawnEngine,
    engineWorkerConvert: service.engineWorkerConvert,
    cancelEngineJob: service.cancelJob,
    pluginHost: { emit: (...args) => pluginEvents.push(args) },
    readSettings: () => ({}),
    resolveSeparateModel: null,
    ensureSepConfig: null,
    center,
  });
  let counter = 0;
  function convert(extra = {}) {
    counter += 1;
    const id = extra.id || ('job' + counter);
    const cfg = {
      id,
      audio,
      out: path.join(root, id + '.mid'),
      ...extra,
    };
    return handlers.get('engine:convert')({ sender: {} }, cfg);
  }
  function cancel(id) {
    return handlers.get('engine:cancel')({}, id);
  }
  function post(channel, ...args) {
    return handlers.get(channel)({ sender: {} }, ...args);
  }
  t.after(async () => {
    try { service.killAll(); } catch {}
    await delay(15);
    try { await service.stopEngineWorker(); } catch {}
    await delay(5);
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
  });
  return {
    root, audio, service, center, handlers, sent, pluginEvents,
    convert, cancel, post,
    get spawned() { return state.spawned; },
  };
}

module.exports = {
  REPO, state, makeFakeChild, makeQueueHarness, delay, waitFor, setRoot, pathsStub, logStub, stubModule, pathsStubObj: pathsStub,
};
