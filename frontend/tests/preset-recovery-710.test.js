import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { useWorkspace } from '../src/stores/workspace.ts';
import {
  applyAppearance, loadPreviousAppearance, PRESETS, snapshotAppearance,
} from '../src/core/appearance_profiles.js';

function setup(t, entries = {}) {
  const values = new Map(Object.entries(entries));
  const classes = new Set();
  const storage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => {
      if (key === storage.fail) throw new Error('full');
      values.set(key, String(value));
    },
    removeItem: key => values.delete(key),
  };
  const globals = {
    localStorage: storage,
    document: {
      documentElement: {
        dataset: {}, style: { setProperty() {}, removeProperty() {} },
        classList: { contains: k => classes.has(k), toggle: (k, on) => on ? classes.add(k) : classes.delete(k) },
      },
      body: { dataset: {}, style: {} },
    },
    window: { dispatchEvent() {} },
  };
  for (const [name, value] of Object.entries(globals)) {
    const saved = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (saved) Object.defineProperty(globalThis, name, saved);
      else delete globalThis[name];
    });
  }
  return { values, storage };
}

test('legacy, corrupt and partial layouts retain available preferences without marking the wrong preset', t => {
  const { values } = setup(t, {
    fufumidi_edit_insp: '0', fufumidi_edit_insp_w: '310', 'fufumidi_edit.view': 'score',
    'fufumidi.workspace': '{', 'fufumidi.workspace.preset': 'arrange',
  });
  const first = useWorkspace(createPinia());
  assert.deepEqual({ ...first.layout }, {
    inspOpen: false, inspW: 310, rollH: 380, viewMode: 'score', density: 'normal', scale: 1,
  });
  assert.equal(first.preset, '');
  values.set('fufumidi.workspace', JSON.stringify({ inspOpen: true, inspW: -50, rollH: 0, viewMode: 'piano', density: 'compact' }));
  const second = useWorkspace(createPinia());
  assert.deepEqual({ ...second.layout }, {
    inspOpen: true, inspW: 310, rollH: 380, viewMode: 'piano', density: 'compact', scale: 1,
  });
});

test('workspace presets reopen without changing UI scale and unselect after manual edits', t => {
  setup(t);
  let store = useWorkspace(createPinia());
  store.layout.scale = 1.15;
  for (const { id, layout } of store.presets) {
    store.applyPreset(id);
    store = useWorkspace(createPinia());
    assert.equal(store.preset, id);
    assert.deepEqual({ ...store.layout }, { ...layout, scale: 1.15 });
    store.toggleInspector();
    assert.equal(store.preset, '');
    store.$dispose();
    store = useWorkspace(createPinia());
  }
});

test('a repeated appearance apply preserves the previous profile across remount, with no extra user data', t => {
  setup(t, {
    fufumidi_theme: 'rose', fufumidi_font: 'large', fufumidi_density: 'compact',
    fufumidi_lang: 'ja', custom_wallpaper: 'not part of a preset',
  });
  const legacy = snapshotAppearance();
  const highContrast = { ...PRESETS.standard, ...PRESETS.accessible };
  applyAppearance(highContrast);
  applyAppearance(JSON.stringify(highContrast));
  assert.deepEqual(loadPreviousAppearance(), legacy);
  applyAppearance(loadPreviousAppearance());
  assert.deepEqual(snapshotAppearance(), legacy);
  assert.deepEqual(loadPreviousAppearance(), highContrast);
});

test('a failed profile write restores every changed legacy key and leaves the rendered theme alone', t => {
  const { storage, values } = setup(t, { fufumidi_theme: 'rose', fufumidi_accent: '#112233' });
  const before = new Map(values);
  for (const key of ['fufumidi_reduce_motion', 'fufumidi_ui_radius', 'fufumidi_appearance_previous_v1']) {
    storage.fail = key;
    assert.throws(() => applyAppearance({ ...PRESETS.standard, ...PRESETS.accessible }), /full/);
    assert.deepEqual(values, before);
    assert.deepEqual(document.documentElement.dataset, {});
    assert.equal(snapshotAppearance().reduce, false);
    assert.equal(loadPreviousAppearance(), null);
  }
});

test('corrupt previous profiles cannot add unrecognized fields to restored preferences', t => {
  setup(t, { fufumidi_appearance_previous_v1: JSON.stringify({ ...PRESETS.standard, path: 'invalid' }) });
  assert.equal(loadPreviousAppearance(), null);
  const scaled = applyAppearance({ ...PRESETS.standard, theme: 'custom', accent: '#114455', hue: 119.8, scale: 1.123 });
  assert.equal(scaled.scale, 1.1);
  assert.equal(scaled.hue, 120);
  assert.deepEqual(snapshotAppearance(), scaled);
});
