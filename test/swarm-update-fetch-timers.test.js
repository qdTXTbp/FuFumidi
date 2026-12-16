'use strict';

// Swarm coverage for the update-check timeout handles: offline, aborted,
// non-2xx and malformed responses must clear every 12s AbortController timer
// before the handler settles. Network calls are injected; nothing real is
// contacted. Run with:
//   env -u ELECTRON_RUN_AS_NODE node --test test/swarm-update-fetch-timers.test.js

const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const e2eRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-swarm-timers-'));
fs.mkdirSync(path.join(e2eRoot, 'temp'), { recursive: true });
process.env.FUFUMIDI_E2E_DATA_ROOT = e2eRoot;
delete process.env.FUFUMIDI_UPDATE_TOKEN;

const { registerUpdateIpc } = require('../main/update.js');

after(() => { fs.rmSync(e2eRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });

let fetchImpl = async () => { throw new Error('offline'); };
let requested = [];
const handlers = {};
registerUpdateIpc({
  ipcMain: { handle: (name, fn) => { handlers[name] = fn; }, on() {}, removeListener() {} },
  shell: {},
  BrowserWindow: { fromWebContents: () => null },
  app: { isPackaged: false, getVersion: () => '7.0.0', quit() {} },
  path, fs, net: { fetch: (url, options) => { requested.push(String(url)); return fetchImpl(url, options); } },
  readSettings: () => ({ update_channel: 'stable' }),
  writeSettings: () => {},
  getDb: () => { throw new Error('database is not used by these handlers'); },
});

function sender() { return { isDestroyed: () => false, send() {} }; }

// Record every timer >= 1s created while the handler runs, then verify each was
// cleared. Any timer still live is cleared in cleanup so a regression fails the
// assertion without keeping the test process alive for 12 seconds.
async function withTimerAudit(run) {
  const realSetTimeout = global.setTimeout;
  const realClearTimeout = global.clearTimeout;
  const live = new Set();
  let created = 0;
  global.setTimeout = function (callback, delay, ...args) {
    const handle = realSetTimeout(callback, delay, ...args);
    if (Number(delay) >= 1000) { live.add(handle); created += 1; }
    return handle;
  };
  global.clearTimeout = function (handle) {
    live.delete(handle);
    return realClearTimeout(handle);
  };
  try {
    let value;
    try { value = await run(); } finally { /* audit below reports thrown errors too */ }
    return { value, created, live: live.size };
  } finally {
    global.setTimeout = realSetTimeout;
    global.clearTimeout = realClearTimeout;
    for (const handle of live) realClearTimeout(handle);
  }
}

async function auditedCheck() {
  const before = requested.length;
  const audit = await withTimerAudit(() => handlers['update:check']({ sender: sender() }, 'stable'));
  return { ...audit, urls: requested.slice(before) };
}

const failingModes = {
  'offline (fetch rejects)': async () => { throw new Error('offline'); },
  'aborted (AbortError from fetch)': async () => { throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }); },
  'HTTP 503 for every mirror': async () => ({ ok: false, status: 503 }),
  'GitHub JSON throws after an ok response': async (url) => {
    if (String(url).includes('api.github.com')) return { ok: true, json: async () => { throw new SyntaxError('bad json'); } };
    throw new Error('CNB offline');
  },
};

for (const [label, impl] of Object.entries(failingModes)) {
  test('update:check clears all request timers when ' + label, async () => {
    fetchImpl = impl;
    requested = [];
    const { value, created, live, urls } = await auditedCheck();
    assert.equal(value.ok, false, JSON.stringify(value));
    assert.ok(created >= 5, 'one CNB request plus four GitHub mirror timeouts were armed, got ' + created);
    assert.equal(live, 0, 'every 12s timeout handle must be cleared before update:check returns');
    assert.equal(urls.filter((u) => u.includes('api.github.com')).length, 4, 'all GitHub mirrors were attempted');
    assert.equal(urls.filter((u) => u.includes('latest.yml')).length, 1, 'CNB metadata was attempted once');
    assert.ok(urls.every((u) => /^(https:\/\/(api\.github\.com|ghfast\.top|gh-proxy\.com|ghproxy\.net)|https:\/\/cnb\.)/.test(u) || /latest\.yml$/.test(u)), 'only update metadata endpoints: ' + urls.join(','));
  });
}

test('update:check success path resolves the release and leaves no request timer live', async () => {
  requested = [];
  fetchImpl = async (url) => {
    const s = String(url);
    if (s.includes('latest.yml')) return { ok: true, text: async () => 'version: 7.0.1\nfiles:\n' };
    if (s.includes('api.github.com')) {
      return { ok: true, json: async () => ({ tag_name: 'v7.0.1', prerelease: false, body: 'notes', assets: [{ name: 'FuFumidi.Install.exe', browser_download_url: 'https://github.com/qdTXTbp/FuFumidi/releases/download/v7.0.1/FuFumidi.Install.exe', size: 123 }] }) };
    }
    return { ok: false, status: 404 };
  };
  const { value, created, live } = await auditedCheck();
  assert.equal(value.ok, true, JSON.stringify(value));
  assert.equal(value.latest, '7.0.1');
  assert.equal(value.current, '7.0.0');
  assert.ok(created >= 2, 'CNB plus at least the first successful GitHub mirror armed a timeout');
  assert.equal(live, 0);
});

test('update:notes clears every mirror timeout when offline or aborted', async () => {
  for (const makeError of [() => new Error('offline'), () => Object.assign(new Error('aborted'), { name: 'AbortError' })]) {
    requested = [];
    fetchImpl = async () => { throw makeError(); };
    const audit = await withTimerAudit(() => handlers['update:notes']({ sender: sender() }, 'v7.0.1'));
    assert.equal(audit.value.ok, false, JSON.stringify(audit.value));
    assert.equal(audit.created, 4, 'one timeout per release-notes mirror');
    assert.equal(audit.live, 0, 'release-notes timeouts are cleared on failure');
    assert.equal(requested.length, 4);
  }
});
