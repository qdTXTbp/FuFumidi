import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTheme, loadMode } from '../src/core/theme.js';
import { loadDisplayPrefs } from '../src/core/display.js';
import { restoreStartupProfile, restoreGuideEntry, TOUR_PROGRESS, COURSE_PROGRESS } from '../src/core/startup_profile.js';

function prefs(t, saved = {}) {
  const values = new Map(Object.entries(saved));
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const storage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
  };
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  });
  return values;
}

const backup = {
  theme: 'gold', accent: '#abcdef', ui_mode: 'light', font_size: 'large', ui_scale: 1.15,
  density: 'compact', lang: 'zh', first_run_done: true, guide_done: true,
};
const chapters = ['start','library','playedit','create','resources','appearance'];

test('7.0 settings restore the same theme, mode and display controls on the next launch', t => {
  const values = prefs(t);
  const applied = restoreStartupProfile(backup, loadTheme());
  assert.deepEqual(applied, { name: 'gold', accent: '#abcdef', mode: 'light' });
  assert.deepEqual(loadTheme(), applied);
  assert.equal(loadMode(), 'light');
  assert.deepEqual(loadDisplayPrefs(), { font_size: 'large', density: 'compact', ui_scale: 1.15, radius: null, motion_speed: null });
  assert.equal(values.has('fufumidi_lang'), false, 'restoring a backup must not pin the fallback language');
  restoreStartupProfile({ ...backup, lang:'ja' }, loadTheme());
  assert.equal(values.has('fufumidi_lang'), false);
  assert.equal(values.get('fufumidi_first_run_done'), '1');
  assert.equal(values.get('fufumidi_guide_done'), '1');
  assert.equal(values.has(TOUR_PROGRESS), false);
});

test('the default settings of a new installation do not become an explicit light-theme preference', t => {
  const values = prefs(t);
  // 2026-12 重新设计：新安装默认浅色（对齐参考站的白画布），但仍不写入 localStorage
  assert.equal(loadMode(), 'light');
  const applied = restoreStartupProfile({ theme:'fufu', ui_mode:'light', lang:'', first_run_done:false, guide_done:false }, loadTheme());
  assert.equal(applied.mode, 'light');
  assert.equal(values.size, 0);
});

test('explicit local choices survive older backups, including reset accent and auto mode', t => {
  const values = prefs(t, {
    fufumidi_theme: 'rose', fufumidi_mode: 'auto', fufumidi_density: 'relaxed', fufumidi_lang: 'ja',
    [TOUR_PROGRESS]: '["library"]',
  });
  const applied = restoreStartupProfile(backup, loadTheme());
  assert.deepEqual(applied, { name: 'rose', mode: 'auto', accent: '' });
  assert.equal(loadDisplayPrefs().density, 'relaxed');
  assert.equal(loadDisplayPrefs().font_size, 'large');
  assert.equal(values.get('fufumidi_lang'), 'ja');
  assert.equal(values.get(TOUR_PROGRESS), '["library"]');
});

test('bad or inaccessible settings never inject unknown colors or prevent startup', t => {
  const values = prefs(t);
  restoreStartupProfile({ ...backup, theme:'custom', accent:'bad', ui_scale:20, ui_mode:'unknown', font_size:'constructor' }, loadTheme());
  assert.deepEqual(loadTheme(), { name:'fufu', mode:'light', accent:'' });
  assert.equal(loadDisplayPrefs().ui_scale, null);
  assert.equal(values.has('fufumidi_font'), false);
  localStorage.setItem = () => { throw Error('read-only'); };
  assert.deepEqual(restoreStartupProfile(backup, loadTheme()), { name:'gold', mode:'light', accent:'#abcdef' });
});

test('an incomplete legacy tour opens at the catalog without counting removed or duplicate chapters', t => {
  const values = prefs(t, { [TOUR_PROGRESS]: '["start","start","old",null,"create"]' });
  assert.deepEqual(restoreGuideEntry(chapters, 'zh', null), { done: ['start','create'], mode: 'catalog' });
  assert.equal(restoreGuideEntry(chapters, 'zh-Hant', 'mix').mode, 'academy');
  values.set(COURSE_PROGRESS, JSON.stringify({ id:'edit', done:['mix'] }));
  assert.equal(restoreGuideEntry(chapters, 'zh', null).mode, 'academy');
  assert.equal(restoreGuideEntry(chapters, 'ja', null).mode, 'catalog');
  assert.equal(restoreGuideEntry(chapters, 'ja', 'edit').mode, 'academy');
});

test('fresh, completed and unreadable tour records default to the localized task directory', t => {
  const values = prefs(t);
  assert.deepEqual(restoreGuideEntry(chapters, 'zh'), { done: [], mode: 'catalog' });
  values.set(TOUR_PROGRESS, JSON.stringify(chapters));
  assert.deepEqual(restoreGuideEntry(chapters, 'zh'), { done: chapters, mode: 'catalog' });
  values.set(TOUR_PROGRESS, '{');
  assert.deepEqual(restoreGuideEntry(chapters, 'zh'), { done: [], mode: 'catalog' });
});
