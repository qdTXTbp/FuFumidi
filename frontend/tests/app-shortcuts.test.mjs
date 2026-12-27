import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { startPractice, hasPractice, takePractice } from '../src/core/guide_practice.js';

const source = '../src/core/app_shortcuts.js';
let counter = 0;
const load = () => import(source + '?fixture=' + (++counter));
const key = (key, rest = {}) => ({ key, ...rest });
const ctrl = (k, rest) => key(k, { ctrlKey: true, ...rest });

test('workspace expansion keeps the historical view shortcuts', async () => {
  const { shortcutView } = await load();
  assert.deepEqual(Array.from({ length:9 }, (_, i) => shortcutView('view' + (i + 1))),
    ['home','music','views','transcode','resources','singer','cover','plugins','rhythm']);
});

function memory() {
  const records = new Map();
  globalThis.localStorage = {
    getItem: key => records.get(key),
    setItem: (key, value) => records.set(key, value),
  };
  return records;
}
afterEach(() => {
  delete globalThis.localStorage;
  delete globalThis.document;
});

test('35 default bindings are unique, match exactly, and preserve playback aliases', async () => {
  memory();
  const { SHORTCUTS, matchShortcut: match, defaultShortcuts, validateShortcuts } = await load();
  assert.equal(SHORTCUTS.length, 35);
  assert.equal(validateShortcuts(defaultShortcuts()).ok, true);
  for (const { id, defaultKey } of SHORTCUTS) {
    const parts = defaultKey.split('+');
    const k = parts.at(-1);
    assert.equal(match(key(k === 'Space' ? ' ' : k, { ctrlKey: parts.includes('Ctrl'), shiftKey: parts.includes('Shift') })), id);
  }
  assert.equal(match(key('+', { shiftKey: true })), 'tempoUp');
  assert.equal(match(key('_', { shiftKey: true })), 'tempoDown');
  assert.equal(match(ctrl('n')), '');
  assert.equal(match(key('N', { shiftKey: true })), '');
  assert.equal(match(ctrl('t', { shiftKey: true })), 'tabReopen');
  assert.equal(match(ctrl('w', { shiftKey: true })), '');
});

test('recording and Electron aliases normalize consistently, unsupported modifiers never bind', async () => {
  memory();
  const { normalizeShortcut, eventShortcut } = await load();
  assert.equal(normalizeShortcut('Shift+Control+left'), 'Ctrl+Shift+ArrowLeft');
  assert.equal(normalizeShortcut('CommandOrControl+K'), 'Ctrl+K');
  assert.equal(normalizeShortcut('Alt+Plus'), 'Alt+=');
  assert.equal(normalizeShortcut('Ctrl+Ctrl+K'), '');
  assert.equal(eventShortcut(ctrl('!', { shiftKey: true, code: 'Digit1' })), 'Ctrl+Shift+1');
  assert.equal(eventShortcut(key('Shift', { shiftKey: true })), '');
  assert.equal(eventShortcut(key('Dead', { code: 'KeyN' })), '');
  assert.equal(eventShortcut(key('q', { getModifierState: k => k === 'AltGraph' })), '');
});

test('duplicates report both owners and reserved/invalid combinations never overwrite saved shortcuts', async () => {
  const records = memory();
  const { getShortcuts, saveShortcuts, validateShortcuts } = await load();
  const original = getShortcuts();
  const conflict = saveShortcuts({ ...original, next: 'Control+t' });
  assert.equal(conflict.ok, false);
  assert.deepEqual(conflict.errors.map(e => e.id).sort(), ['next', 'tabNew']);
  for (const chord of ['Escape', 'Tab', 'Shift+Tab', 'Alt+F4', 'Ctrl+Z', 'Ctrl+R', 'Delete', 'Enter', 'F12', 'Meta+Q', 'Ctrl+Alt+Delete']) {
    assert.equal(validateShortcuts({ ...original, next: chord }).errors[0].code, 'reserved', chord);
  }
  assert.equal(saveShortcuts({ ...original, next: 'NotAnAction' }).errors[0].code, 'invalid');
  assert.equal(records.size, 0);
  assert.deepEqual(getShortcuts(), original);
});

test('saved swaps and unbinding persist across reload, notify once and fail atomically on storage errors', async () => {
  const records = memory();
  const mod = await load();
  const changes = [];
  const stop = mod.onShortcutsChange(value => changes.push(value));
  const draft = { ...mod.getShortcuts(), next: 'p', prev: 'n', palette: '', tabClose: 'Alt+W' };
  assert.equal(mod.saveShortcuts(draft).ok, true);
  changes[0].next = '';
  draft.next = '';
  assert.equal(mod.matchShortcut(key('p')), 'next');
  assert.equal(mod.matchShortcut(ctrl('w')), '');
  assert.equal(mod.matchShortcut(ctrl('k')), '');
  assert.equal(mod.matchShortcut(key('w', { altKey: true })), 'tabClose');
  const reloaded = await load();
  assert.deepEqual(reloaded.getShortcuts(), mod.getShortcuts());
  localStorage.setItem = () => { throw new Error('full'); };
  assert.equal(mod.saveShortcuts(mod.defaultShortcuts()).storageError, true);
  assert.equal(mod.matchShortcut(key('n')), 'prev');
  assert.equal(changes.length, 1);
  stop();
  records.set([...records.keys()][0], '{');
  assert.deepEqual((await load()).getShortcuts(), mod.defaultShortcuts());
});

test('IME, consumed events, keyboard focus, dialogs and editor commands win over application actions', async () => {
  memory();
  const { matchShortcut: match } = await load();
  for (const extra of [{ defaultPrevented: true }, { isComposing: true }, { keyCode: 229 }, { __fromGlobalHotkey: true }, { repeat: true },
    { target: { tagName: 'INPUT' } }, { target: { isContentEditable: true } }, { target: { closest: s => s.includes('.editor-canvas') } }]) {
    assert.equal(match(key('n', extra)), '');
  }
  assert.equal(match(key(' ', { target: { closest: s => s.includes('button') } })), '');
  globalThis.document = { querySelector: s => s.includes('.overlay') };
  assert.equal(match(ctrl('t')), '');
  assert.equal(match(ctrl('k')), '');
  globalThis.document.querySelector = s => s.includes('.sing-page');
  assert.equal(match(key(' ')), '');
  assert.equal(match(key('ArrowRight')), '');
  assert.equal(match(key('1')), '');
  assert.equal(match(ctrl('1')), 'view1');
  globalThis.document.querySelector = s => s.includes('.edit-view');
  assert.equal(match(key('F1')), '');
});

test('return to lesson crosses only its own panel, never shortcut recording or unrelated dialogs', async () => {
  memory();
  const mod = await load();
  const state = { ui: {} };
  startPractice(state, { id: 'update', route: 'home' });
  assert.equal(hasPractice(state, 'update'), true);
  const settings = { querySelector: s => s.includes('settings-card'), matches: () => false };
  const appearance = { querySelector: () => false, matches: s => s === '.ap-drawer' };
  let panels = [settings], recording = false;
  globalThis.document = { querySelectorAll: () => panels, querySelector: s => recording && s.includes('recording') };
  assert.equal(mod.matchesPracticeReturn(key('F1'), 'update'), true);
  assert.equal(mod.matchesPracticeReturn(key('F1'), 'appearance'), false);
  panels = [appearance];
  mod.saveShortcuts({ ...mod.getShortcuts(), guide: 'Alt+H' });
  const event = key('h', { altKey: true });
  assert.equal(mod.matchesPracticeReturn(event, 'appearance'), true);
  panels = [settings, appearance];
  assert.equal(mod.matchesPracticeReturn(event, 'appearance'), false);
  panels = [];
  recording = true;
  assert.equal(mod.matchesPracticeReturn(event, 'appearance'), false);
  assert.equal(takePractice(state), 'update');
  assert.equal(hasPractice(state), false);
});

test('desktop IPC dispatches the requested action once without injecting keys into editor or recording handlers', () => {
  const source = fs.readFileSync(new URL('../src/App.vue', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('let _hotkeyOff'), source.indexOf('function onBeforeUnload()'));
  const calls = [];
  let dispatch, playingGame = false;
  const window = {
    fuBridge: { onHotkeyAction: handler => { dispatch = handler; } },
    dispatchEvent: () => calls.push('extra-event'),
  };
  vm.runInNewContext(body + '\nsetupGlobalHotkeys()', {
    document: { querySelector: s => playingGame && s === '[data-rhythm-stage]' },
    window, KeyboardEvent: class {}, togglePlay: () => calls.push('toggle'),
    playNeighbor: dir => calls.push(dir), state: { cyclePlayMode: () => calls.push('mode') },
  });
  for (const action of ['toggle', 'prev', 'next', 'cycleMode']) dispatch(action);
  playingGame = true;
  dispatch('toggle');
  assert.deepEqual(calls, ['toggle', -1, 1, 'mode']);
});

test('App keyboard dispatcher uses the assigned chord, releases holds on modifier up and handles tab keys elsewhere', async () => {
  memory();
  const mod = await load();
  mod.saveShortcuts({ ...mod.getShortcuts(), seekForward: 'Alt+J', next: 'F8' });
  const appVue = fs.readFileSync(new URL('../src/App.vue', import.meta.url), 'utf8');
  const body = appVue.slice(appVue.indexOf('let _holdTimer'), appVue.indexOf('let _hotkeyOff'));
  const calls = [];
  let timer;
  const noop = () => {};
  const ctx = {
    document: { querySelector: () => null },
    ...mod, watch: noop, playbackPrefs: { holdRate: 3, holdDelayMs: 400 },
    state: { ui: {}, currentId: 'current' },
    app: { setTemporaryRate: rate => calls.push(rate), pickNeighborId: () => 'b', playSongById: (...args) => calls.push(args) },
    setTimeout: fn => { timer = fn; return 1; }, clearTimeout: noop, APP_SEEK_STEP: dir => calls.push('seek' + dir),
  };
  ctx.hasPractice = hasPractice;
  const { onKey, onKeyUp, onPracticeReturn, offShortcuts } = vm.runInNewContext(body + '\n({ onKey, onKeyUp, onPracticeReturn, offShortcuts })', ctx);
  const down = (k, rest = {}) => onKey(key(k, { preventDefault: noop, stopImmediatePropagation: noop, ...rest }));
  ctx.document.querySelector = s => s === '[data-rhythm-stage]';
  down('F8');
  down('j', { code: 'KeyJ', altKey: true });
  assert.deepEqual(calls, []);
  ctx.document.querySelector = () => null;
  down('ArrowRight');
  down('j', { code: 'KeyJ', altKey: true });
  down('j', { code: 'KeyJ', altKey: true, repeat: true });
  timer();
  onKeyUp(key('x'));
  assert.deepEqual(calls, ['seek1', 3]);
  onKeyUp(key('Alt'));
  onKeyUp(key('j', { code: 'KeyJ' }));
  down('n');
  down('F8');
  down('F8', { repeat: true });
  down('t', { ctrlKey: true });
  assert.deepEqual(calls, ['seek1', 3, 1, ['b', 'follow']]);
  startPractice(ctx.state, { id: 'editor', route: 'views' });
  globalThis.document = { querySelector: s => s === '.edit-view', querySelectorAll: () => [] };
  onPracticeReturn(key('F1', { preventDefault: noop, stopImmediatePropagation: noop }));
  assert.equal(ctx.state.ui.guideOpen, true);
  offShortcuts();
});

test('upgrading the 34-command shortcut map preserves a user-owned Ctrl+9', async () => {
  memory();
  const mod = await load();
  const old = mod.defaultShortcuts();
  delete old.view9;
  assert.equal(mod.restoreShortcuts(old), true);
  assert.equal(mod.matchShortcut(ctrl('9')), 'view9');
  old.next = 'Ctrl+9';
  assert.equal(mod.restoreShortcuts(old), true);
  assert.equal(mod.matchShortcut(ctrl('9')), 'next');
  assert.equal(mod.getShortcuts().view9, '');
  delete old.prev;
  assert.equal(mod.restoreShortcuts(old), false);
});
