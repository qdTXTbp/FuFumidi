'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');

function fixture() {
  const active = new Map(), log = [], disk = { theme: 'custom', global_hotkeys: {} };
  const globalShortcut = {
    register(k, cb) {
      if (active.has(k) || k === 'F2') return false;
      if (k === 'bad') throw new Error('invalid');
      active.set(k, cb);
      return true;
    },
    unregister(k) { active.delete(k); },
  };
  const ctx = { module: {}, require: name => { assert.equal(name, 'electron'); return { globalShortcut }; } };
  runInNewContext(readFileSync(join(__dirname, '../main/hotkeys.js'), 'utf8'), ctx);
  const manager = ctx.module.exports.createHotkeys({
    readSettings: () => disk,
    writeSettings: s => {
      if (disk.full) throw Error('disk full');
      Object.assign(disk, s);
    },
    getWindow: () => ({ isDestroyed: () => false, webContents: { send: (topic, id) => {
      if (topic === 'hotkey:action') log.push(id);
    } } }),
  });
  return { manager, active, disk, log, save: map => manager.apply(map, { persist:true }) };
}
const key = accel => ({ accel, enabled: true });

test('unavailable shortcut rolls back all new registrations without losing old keys', () => {
  const { manager, active, disk, save, log } = fixture();
  manager.init();
  assert.equal(active.size, 0);
  save({ next:key('F3') });
  for (const unavailable of ['F2','bad']) {
    const r = save({ next:key('F4'), prev:key(unavailable) });
    assert.equal(r.ok,false);
    assert.ok(r.failed.prev);
    assert.equal(r.map.next.accel, 'F3');
    assert.deepEqual([...active.keys()], ['F3']);
    assert.equal(disk.global_hotkeys.next.accel, 'F3');
  }
  active.get('F3')();
  assert.deepEqual(log, ['next']);
});

test('swapped keys dispatch to new owners and dispose only removes this module’s bindings', () => {
  const { manager, active, save, log } = fixture();
  active.set('F1', () => {});
  save({ next:key('F3'), prev:key('F4') });
  const cb = active.get('F3');
  const state = save({ next:key('F4'), prev:key('F3') });
  assert.ok(state.ok);
  assert.equal(active.get('F3'), cb);
  cb();
  active.get('F4')();
  assert.deepEqual(log, ['prev','next']);
  manager.dispose();
  cb();
  assert.equal(log.length, 2);
  assert.deepEqual([...active.keys()],['F1']);
});

test('duplicate modifiers and failed settings writes preserve prior bindings', () => {
  const { active, disk, save } = fixture();
  save({ toggle:key('F6') });
  assert.equal(save({ toggle:key('Ctrl+Shift+Y'), next:key('Shift+Control+Y') }).ok,false);
  disk.full = true;
  const result = save({ toggle:key('F5') });
  assert.equal(result.ok,false);
  assert.ok(result.failed.settings);
  assert.equal(result.active.toggle,'F6');
  assert.deepEqual([...active.keys()],['F6']);
  assert.equal(disk.global_hotkeys.toggle.accel,'F6');
  assert.equal(disk.theme,'custom');
});

test('startup tolerates an unavailable persisted key and other actions remain configurable', () => {
  const { active, disk, manager, save } = fixture();
  disk.global_hotkeys = { prev:key('F2'), next:key('F3') };
  const r = manager.init();
  assert.ok(r.failed.prev);
  assert.ok(active.has('F3'));
  assert.equal(save({ prev:key('F2'), next:key('F7') }).committed, true);
  assert.ok(active.has('F7'));
  assert.ok(save({next:key('F7')}).ok);
});

test('failed writes keep the previous map on restart and release only pending keys', () => {
  const { active, disk, manager, save } = fixture();
  save({ toggle: key('F8') });
  disk.full = true;
  const rejected = save({ toggle: key('F7') });
  assert.equal(rejected.committed, false);
  manager.dispose();
  assert.equal(manager.init().active.toggle, 'F8');
  assert.deepEqual([...active.keys()], ['F8']);
});

test('local key assignments ignore stale SQLite values and do not enter shared snapshots', async () => {
  const { disk, manager, save } = fixture();
  const handlers = {};
  const ctx = { module: {}, process: { platform: 'win32', versions: {}, env: {} }, require(name) {
    if (name === 'electron') return { app: { isPackaged: false } };
    if (name === './settings') return { DEFAULT_SETTINGS: {} };
    if (name === './ai-credentials') return require('../main/ai-credentials');
    if (name === 'path' || name === 'fs') return require(name);
    throw Error(name);
  } };
  runInNewContext(readFileSync(join(__dirname, '../main/settings-ipc.js'), 'utf8'), ctx);
  disk['ai.key_ticket'] = 'fixture-ticket';
  disk['ai.model'] = 'local-choice';
  let snapshot = { 'ai.model':'stale', 'ai.api_key':'fixture-only', theme: 'old', global_hotkeys: { next: key('F3') }, app_shortcuts_v1: { prev: 'F4' } };
  ctx.module.exports.registerSettingsIpc({
    ipcMain: { handle: (topic, fn) => { handlers[topic] = fn; } },
    readSettings: () => ({ ...disk }),
    writeSettings: values => Object.assign(disk, values),
    db: { kvGet: async () => snapshot, kvSet: async (_, value) => { snapshot = value; } },
  });
  save({ next: key('F8') });
  const first = await handlers['settings:load']();
  assert.equal(first.global_hotkeys.next.accel, 'F8');
  assert.equal(first['ai.model'],'local-choice');
  assert.ok(!('ai.api_key' in first) && !('ai.key_ticket' in first));
  assert.ok(!('app_shortcuts_v1' in first));
  await handlers['settings:save'](null, { global_hotkeys: {}, app_shortcuts_v1: { prev: 'F9' }, theme: 'blue' });
  assert.equal(snapshot.theme, 'blue');
  assert.equal(disk['ai.key_ticket'],'fixture-ticket');
  assert.equal(Object.keys(snapshot).some(k=>k.startsWith('ai.')),false);
  assert.ok(!('app_shortcuts_v1' in snapshot) && !('global_hotkeys' in snapshot));
  manager.dispose();
  assert.equal(manager.init().active.next, 'F8');
  assert.equal((await handlers['settings:load']()).app_shortcuts_v1.prev, 'F9');
});
