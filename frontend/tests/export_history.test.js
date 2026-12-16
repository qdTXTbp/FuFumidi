// Export history is a local convenience log; it must never block an export.
import test from 'node:test';
import assert from 'node:assert/strict';

function stubStorage() {
  const map = new Map();
  const events = [];
  globalThis.localStorage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
  globalThis.window = { dispatchEvent: (e) => { events.push(e.type); return true; } };
  return { map, events };
}

test('export history: caps at 30, newest first, validates and normalizes entries', async () => {
  const { map, events } = stubStorage();
  const h = await import('../src/core/export_history.js');
  assert.deepEqual(h.loadExportHistory(), []);
  for (let i = 1; i <= 31; i++) h.recordExport({ kind: 'MIDI', name: 'song-' + i + '.mid', path: '/tmp/' + i });
  const list = h.loadExportHistory();
  assert.equal(list.length, 30);
  assert.equal(list[0].name, 'song-31.mid');
  assert.equal(list[29].name, 'song-2.mid');
  assert.ok(events.includes(h.EXPORT_HISTORY_EVENT));
  map.set(h.EXPORT_HISTORY_KEY, '{broken json');
  assert.deepEqual(h.loadExportHistory(), []);
  map.set(h.EXPORT_HISTORY_KEY, JSON.stringify([null, 42, { name: '' }, { name: 'ok.wav', path: '', kind: 'Audio', at: 123 }]));
  const one = h.loadExportHistory();
  assert.equal(one.length, 1);
  assert.equal(one[0].name, 'ok.wav');
  assert.equal(one[0].at, 123);
});

test('export history: clear removes stored log and emits a change event', async () => {
  const { map, events } = stubStorage();
  const h = await import('../src/core/export_history.js');
  h.recordExport({ name: 'a.wav', path: '/tmp/a.wav', kind: 'Audio' });
  const before = events.length;
  h.clearExportHistory();
  assert.deepEqual(h.loadExportHistory(), []);
  assert.equal(map.has(h.EXPORT_HISTORY_KEY), false);
  assert.ok(events.length > before);
});
