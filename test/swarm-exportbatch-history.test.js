// swarm-exportbatch: checklist L81 — export history persistence, 30-entry cap, clear,
// corrupt/unavailable localStorage tolerance, and flow/page wiring (frontend/src/core/export_history.js).
'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const HISTORY_URL = pathToFileURL(path.join(ROOT, 'frontend/src/core/export_history.js')).href;
let instance = 0;
function loadHistoryModule() { return import(HISTORY_URL + '?swarm=' + (++instance)); }

function memoryStorage(seed) {
  const map = new Map(Object.entries(seed || {}));
  return {
    map,
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
  };
}

function installGlobals(storage, win) {
  const prevLS = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window');
  if (storage === undefined) delete globalThis.localStorage;
  else Object.defineProperty(globalThis, 'localStorage', { value: storage, writable: true, configurable: true });
  if (win === undefined) delete globalThis.window;
  else Object.defineProperty(globalThis, 'window', { value: win, writable: true, configurable: true });
  return () => {
    if (prevLS) Object.defineProperty(globalThis, 'localStorage', prevLS); else delete globalThis.localStorage;
    if (prevWin) Object.defineProperty(globalThis, 'window', prevWin); else delete globalThis.window;
  };
}

function eventWindow(events, throwing = false) {
  return {
    dispatchEvent(e) {
      if (throwing) throw new Error('injected listener failure');
      events.push(e.type);
      return true;
    },
  };
}

test('export history persists newest-first across a fresh module load and caps at 30', async () => {
  const store = memoryStorage();
  const events = [];
  const restore = installGlobals(store, eventWindow(events));
  try {
    const h1 = await loadHistoryModule();
    assert.equal(h1.EXPORT_HISTORY_LIMIT, 30);
    assert.deepEqual(h1.loadExportHistory(), []);
    for (let i = 1; i <= 35; i++) {
      h1.recordExport({ kind: 'MusicXML', name: 'song-' + i + '.musicxml', path: 'C:/out/' + i, at: 1000 + i });
    }
    const stored = JSON.parse(store.map.get(h1.EXPORT_HISTORY_KEY));
    assert.equal(stored.length, 30);
    assert.equal(stored[0].name, 'song-35.musicxml');
    assert.equal(stored[29].name, 'song-6.musicxml');
    assert.equal(stored[0].at, 1035);
    // Fresh module instance = page reload; only localStorage survives.
    const h2 = await loadHistoryModule();
    const loaded = h2.loadExportHistory();
    assert.equal(loaded.length, 30);
    assert.equal(loaded[0].name, 'song-35.musicxml');
    assert.equal(loaded[29].name, 'song-6.musicxml');
    assert.deepEqual(loaded.map((x) => x.at), stored.map((x) => x.at));
    h2.recordExport({ kind: 'Audio', name: 'mix.wav', path: 'C:/out/mix.wav', at: 2000 });
    const after = h2.loadExportHistory();
    assert.equal(after.length, 30);
    assert.equal(after[0].name, 'mix.wav');
    assert.equal(after[29].name, 'song-7.musicxml');
    assert.ok(events.includes(h2.EXPORT_HISTORY_EVENT));
    // clear removes the persisted log and survives through a reload.
    h2.clearExportHistory();
    assert.equal(store.map.has(h2.EXPORT_HISTORY_KEY), false);
    const h3 = await loadHistoryModule();
    assert.deepEqual(h3.loadExportHistory(), []);
  } finally { restore(); }
});

test('corrupt, non-array and partially invalid stored history never breaks reads or later records', async () => {
  const store = memoryStorage();
  const restore = installGlobals(store, eventWindow([]));
  try {
    const h = await loadHistoryModule();
    store.map.set(h.EXPORT_HISTORY_KEY, '{broken json');
    assert.deepEqual(h.loadExportHistory(), []);
    h.recordExport({ kind: 'PNG', name: 'ok.png', path: 'C:/ok.png', at: 123 });
    const healed = JSON.parse(store.map.get(h.EXPORT_HISTORY_KEY));
    assert.equal(healed.length, 1);
    assert.equal(healed[0].name, 'ok.png');
    store.map.set(h.EXPORT_HISTORY_KEY, JSON.stringify({ not: 'an array' }));
    assert.deepEqual(h.loadExportHistory(), []);
    store.map.set(h.EXPORT_HISTORY_KEY, JSON.stringify([
      null, 7, 'x', {}, { name: '', path: '' },
      { name: 'a'.repeat(400), path: 'p'.repeat(1300), kind: 'k'.repeat(100), at: 'bad' },
      { name: 'short.wav', path: 'C:/x', kind: 'Audio', at: 111 },
    ]));
    const list = h.loadExportHistory();
    assert.equal(list.length, 2);
    assert.equal(list[0].name.length, 300);
    assert.equal(list[0].path.length, 1200);
    assert.equal(list[0].kind.length, 40);
    assert.ok(Number.isFinite(list[0].at));
    assert.deepEqual(list[1], { at: 111, name: 'short.wav', path: 'C:/x', kind: 'Audio' });
  } finally { restore(); }
});

test('missing/throwing storage and throwing listeners never make record or clear throw', async () => {
  const h = await loadHistoryModule();
  let restore = installGlobals(undefined, undefined);
  try {
    assert.doesNotThrow(() => h.recordExport({ name: 'a.wav', path: '/a' }));
    assert.deepEqual(h.loadExportHistory(), []);
    assert.doesNotThrow(() => h.clearExportHistory());
  } finally { restore(); }

  const badStorage = {
    getItem() { throw new Error('SecurityError'); },
    setItem() { throw new Error('QuotaExceededError'); },
    removeItem() { throw new Error('access denied'); },
  };
  restore = installGlobals(badStorage, eventWindow([], true));
  try {
    let returned;
    assert.doesNotThrow(() => { returned = h.recordExport({ name: 'b.wav', path: '/b', kind: 'Audio', at: 5 }); });
    assert.equal(returned.length, 1);
    assert.equal(returned[0].name, 'b.wav');
    assert.deepEqual(h.loadExportHistory(), []);
    assert.doesNotThrow(() => h.clearExportHistory());
  } finally { restore(); }

  // setItem fails after reading the previous history: new entry is returned for this call,
  // the old persisted history is not destroyed, and the change event still fires.
  const store = memoryStorage();
  const events = [];
  store.setItem = () => { throw new Error('QuotaExceededError'); };
  restore = installGlobals(store, eventWindow(events));
  try {
    store.map.set(h.EXPORT_HISTORY_KEY, JSON.stringify([{ name: 'old.wav', path: '/old', kind: 'Audio', at: 10 }]));
    let returned;
    assert.doesNotThrow(() => { returned = h.recordExport({ name: 'new.wav', path: '/new', kind: 'Audio', at: 20 }); });
    assert.equal(returned.length, 2);
    assert.equal(returned[0].name, 'new.wav');
    assert.equal(returned[1].name, 'old.wav');
    assert.deepEqual(h.loadExportHistory().map((x) => x.name), ['old.wav']);
    assert.ok(events.includes(h.EXPORT_HISTORY_EVENT));
  } finally { restore(); }
});

test('wiring: every checklist export flow records history only on success; both pages render ExportHistory', () => {
  const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
  const convert = read('frontend/src/views/ViewConvert.vue');
  for (const kind of ["kind: 'Audio'", "kind: 'Stems ZIP'", "kind: 'DAWproject'", "kind: 'Video'"]) {
    assert.ok(convert.includes(kind), 'ViewConvert.vue must record ' + kind);
  }
  assert.match(read('frontend/src/views/ViewSing.vue'), /kind:\s*'Singing WAV'/);
  assert.match(read('frontend/src/views/ViewEdit.vue'), /recordExport\(\{\s*kind:\s*'MIDI'/);
  const score = read('frontend/src/views/ViewScore.vue');
  for (const call of ["rememberExport('PNG'", "rememberExport('PNG ZIP'", "rememberExport('PDF'"]) {
    assert.ok(score.includes(call), 'ViewScore.vue must call ' + call);
  }
  assert.match(score, /rememberExport\(part\s*\?\s*'MusicXML Part'\s*:\s*'MusicXML',\s*base\s*\+\s*'\.musicxml',\s*path\)/);
  const home = read('frontend/src/views/ViewHome.vue');
  for (const src of [home, score]) {
    assert.match(src, /import ExportHistory from '\.\.\/components\/ExportHistory\.vue'/);
    assert.match(src, /<ExportHistory\s*\/>/);
  }
  const batch = read('frontend/src/components/XmlBatchExport.vue');
  assert.match(batch, /if \(r\.skipped\) skipped\.value\+\+;\s*else \{[\s\S]{0,800}?recordExport\(/);
  assert.ok(batch.includes(String.raw`const savedPath = r.path || (outDir + '/' + job.file);`), '历史路径优先使用 writeBinary 返回的实际路径');
  assert.ok(batch.includes(String.raw`const savedName = String(savedPath).split(/[\\/]/).pop() || job.file;`), '历史文件名从实际路径取 basename');
  assert.match(batch, /recordExport\(\{\s*kind: task\.mode === 'midi' \? 'MIDI' : task\.mode === 'parts' \? 'MusicXML Part' : 'MusicXML',\s*name: savedName,\s*path: savedPath\s*\}\)/);
  assert.ok(!/recordExport\(\{[^}]*name: job\.file/.test(batch), '历史不得记录计划文件名（自动编号后可能不是实际落盘文件）');
  assert.match(batch, /kind:\s*task\.mode === 'midi' \? 'MIDI' : task\.mode === 'parts' \? 'MusicXML Part' : 'MusicXML'/);
  const hist = read('frontend/src/components/ExportHistory.vue');
  assert.ok(hist.includes('loadExportHistory'));
  assert.ok(hist.includes('clearExportHistory'));
  assert.ok(hist.includes('EXPORT_HISTORY_EVENT'));
  assert.match(hist, /window\.addEventListener\(EXPORT_HISTORY_EVENT, sync\)/);
});
