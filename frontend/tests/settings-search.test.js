// P1-14 B4 设置搜索：索引/排序/页签校验
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { computed, reactive, ref } from 'vue';
import * as aiSetup from '../src/core/ai_setup.js';
import { rhythmEn, rhythmJa } from '../src/core/rhythm/locale.js';
import { mcpEn, mcpJa } from '../src/core/mcpI18n782.js';
import * as shortcuts from '../src/core/app_shortcuts.js';
import assert from 'node:assert/strict';
import { SETTINGS_INDEX, searchSettings, tabsOfHits, validateSettingsIndex } from '../src/core/settings_index.js';

test('P1-14 设置索引：id 唯一、页签合法、label 齐全', () => {
  const r = validateSettingsIndex();
  assert.equal(r.ok, true, JSON.stringify(r.problems));
  assert.ok(SETTINGS_INDEX.length >= 10);
});

test('P1-14 空查询返回空；未知词返回空', () => {
  assert.deepEqual(searchSettings(''), []);
  assert.deepEqual(searchSettings('   '), []);
  assert.deepEqual(searchSettings('zzzz-not-a-setting'), []);
});

test('P1-14 精确/前缀/包含的排序：label 优先于 hint/别名', () => {
  const r = searchSettings('默认引擎模式');
  assert.equal(r[0].id, 'engine_mode');
  const perf = searchSettings('默认性能模式');
  assert.equal(perf[0].id, 'perf_mode');
});

test('P1-14 别名命中：口头说法也能搜到（显卡/升级/快捷键）', () => {
  assert.equal(searchSettings('显卡')[0].id, 'gpu_install');
  assert.equal(searchSettings('升级')[0].id, 'update_check');
  assert.equal(searchSettings('热键')[0].id, 'hotkeys');
  assert.equal(searchSettings('性能')[0].id, 'perf_mode');
});

test('P1-14 大小写/空格归一；hint 文本也能命中', () => {
  assert.equal(searchSettings('GPU')[0].id, 'gpu_install');
  assert.equal(searchSettings('  cuda  ')[0].id, 'gpu_install');
  const hit = searchSettings('保存位置');
  assert.ok(hit.some(x => x.id === 'output_dir'));
});

test('P1-14 limit 截断 + tabsOfHits 去重保序', () => {
  const r = searchSettings('更新', 2);
  assert.ok(r.length <= 2);
  const tabs = tabsOfHits([{ tab: 'keys' }, { tab: 'keys' }, { tab: 'feature' }]);
  assert.deepEqual(tabs, ['keys', 'feature']);
});

const panel = readFileSync(new URL('../src/components/SettingsPanel.vue', import.meta.url), 'utf8');
const editor = readFileSync(new URL('../src/components/SettingsShortcuts.vue', import.meta.url), 'utf8');

test('all indexed settings point to real sections and translated labels', () => {
  const tabs = ['sound', 'gpu', 'feature', 'ai', 'keys', 'cloud', 'update', 'feedback'];
  assert.deepEqual([...new Set(SETTINGS_INDEX.map(a => a.tab))].sort(), tabs.sort());
  const provider = readFileSync(new URL('../src/components/AiProviderSettings.vue', import.meta.url), 'utf8');
  const languages = ['i18n.js', 'i18n_ja.js'].map((f,i) => readFileSync(new URL('../src/core/' + f, import.meta.url), 'utf8')
    + JSON.stringify(i ? rhythmJa : rhythmEn) + JSON.stringify(i ? mcpJa : mcpEn));
  for (const entry of SETTINGS_INDEX) {
    assert.ok((panel + editor + provider).includes('data-setting="' + entry.id + '"'), entry.id);
    for (const table of languages) for (const key of [entry.label, entry.hint].filter(Boolean)) {
      assert.ok(table.includes("'" + key + "'") || table.includes('"' + key + '"'), key);
    }
  }
});

test('settings search accepts translated text, device families, actions and assigned chords', () => {
  for (const q of ['API key', '密钥', '平台']) assert.equal(searchSettings(q)[0].tab, 'ai');
  assert.equal(searchSettings('接入文档')[0].id, 'ai_guide');
  for (const q of ['MCP', 'mcpServers', 'Codex', 'VS Code', '读取范围', '连接诊断']) {
    assert.equal(searchSettings(q)[0].id, 'ai_mcp', q);
  }
  for (const lang of [mcpEn, mcpJa]) {
    assert.equal(searchSettings(lang['外部 AI 访问权限'], 10, key => lang[key] || key)[0].id, 'ai_mcp');
  }
  for (const phrase of ['ROCm', 'XPU', 'DirectML', 'NVIDIA']) assert.equal(searchSettings(phrase)[0].id, 'gpu_install');
  const tr = key => key === '应用内快捷键' ? 'In-app shortcuts' : key === '音效' ? 'サウンド' : key;
  assert.equal(searchSettings('In-app', 10, tr)[0].id, 'hotkeys');
  assert.equal(searchSettings('サウンド', 10, tr)[0].id, 'sound');
  assert.equal(searchSettings('全局热键')[0].id, 'global_hotkeys');
  const extra = [{ id: 'shortcut_next', label: '次の曲', aliases: ['Ctrl+Shift+N'] }];
  for (const q of ['ctrl+shift+n', '次の曲']) assert.equal(searchSettings(q, 10, tr, extra)[0].id, 'shortcut_next');
});

// Exercise the panel's actual recording and persistence handlers without native registrations.
function fixture() {
  const map = { toggle: { enabled: true, accel: 'Control+J' } };
  const persisted = shortcuts.defaultShortcuts();
  const calls = [];
  const warnings = [];
  const state = { ui: { settingsOpen: true } };
  const context = {
    ...aiSetup, provider: aiSetup.aiDraft(), originalProvider: JSON.stringify(aiSetup.aiFields(aiSetup.aiDraft())),
    ...shortcuts, computed, reactive, ref, state, form: {}, bridge: null,
    saveTheme() {}, applyDisplay() {}, setLang() {}, localStorage: { setItem() {} },
    settingsStore: { save: async () => ({ ok: true }) }, saving: ref(false),
    getShortcuts: () => ({ ...persisted }),
    saveShortcuts: value => { Object.assign(persisted, value); return { ok: true }; },
    toast: message => warnings.push(message), t: key => key,
    window: { fuBridge: {
      hotkeysGet: async () => ({ actions: [{ id: 'toggle', label: '播放' }], active: { toggle: 'Control+J' }, map }),
      hotkeysApply: async request => {
        calls.push(request);
        return { ok: false, active: { toggle: 'Control+J' }, map, failed: { toggle: '系统未能注册该组合键' } };
      },
    } },
  };
  const block = (from, to) => panel.slice(panel.indexOf(from), panel.indexOf(to, panel.indexOf(from)));
  const handlers = vm.runInNewContext([
    block('const appRecording =', 'const quickItems ='),
    block('const hkActions =', 'async function loadRust()'),
    block('async function apply(', 'function openLicenses()'),
    '({ hkLoad, hkStartRecord, hkOnKeydown, hkMap, hkFailed, hkActive, recordShortcut, draft, keyIssues, resetKeys, setShortcut, cancel, apply, initializing, loadFailed })',
  ].join('\n'), context);
  function press(key, mods = {}) {
    let stopped = false;
    handlers.hkOnKeydown({ key, preventDefault() {}, stopImmediatePropagation() { stopped = true; }, ...mods });
    assert.equal(stopped, true);
  }
  return { ...handlers, context, persisted, calls, warnings, state, press };
}

test('shortcut recording detects both owners, reserved keys and global hotkeys, and Esc only cancels recording', async () => {
  const p = fixture();
  await p.hkLoad();
  p.recordShortcut('next'); p.press('Escape');
  assert.equal(p.draft.next, 'N');
  assert.equal(p.state.ui.settingsOpen, true);
  p.recordShortcut('next'); p.press('p');
  assert.match(p.keyIssues.value.next, /上一首/);
  assert.match(p.keyIssues.value.prev, /下一首/);
  p.recordShortcut('next'); p.press('s', { ctrlKey: true });
  assert.match(p.keyIssues.value.next, /保留/);
  p.recordShortcut('next'); p.press('j', { ctrlKey: true });
  assert.match(p.keyIssues.value.next, /全局/);
  p.setShortcut('next', '');
  assert.equal(p.keyIssues.value.next, undefined);
  p.resetKeys();
  assert.equal(p.draft.next, 'N');
});

test('in-app changes stay in the draft on cancel or save failure, and apply only on successful save', async () => {
  const p = fixture();
  p.setShortcut('next', 'F8');
  p.cancel();
  assert.equal(p.persisted.next, 'N');
  const q = fixture();
  q.setShortcut('next', 'F8');
  q.context.settingsStore.save = async () => ({ ok: false });
  await q.apply();
  assert.equal(q.persisted.next, 'N');
  assert.equal(q.state.ui.settingsOpen, true);
  q.context.settingsStore.save = async () => ({ ok: true });
  await q.apply();
  assert.equal(q.persisted.next, 'F8');
  assert.equal(q.state.ui.settingsOpen, false);
});

test('global recording protects in-app chords and restores real active bindings when registration fails', async () => {
  const p = fixture();
  await p.hkLoad();
  p.hkStartRecord('toggle'); p.press('k', { ctrlKey: true });
  assert.equal(p.calls.length, 0);
  assert.match(p.hkFailed.value.toggle, /应用内/);
  p.hkStartRecord('toggle'); p.press('+', { ctrlKey: true, shiftKey: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(p.calls[0].toggle.accel, 'Control+Shift+Plus');
  assert.equal(p.hkMap.toggle.accel, 'Control+J');
  assert.equal(p.hkActive.value.toggle, 'Control+J');
  assert.equal(p.hkFailed.value.toggle, '系统未能注册该组合键');
});

test('shortcut drafts wait for initialization and travel in the same settings commit', async () => {
  const p = fixture();
  const writes = [];
  p.context.settingsStore.save = async payload => { writes.push(payload); return { ok: true }; };
  p.setShortcut('next', 'F8');
  p.setShortcut('prev', '');
  p.initializing.value = true;
  await p.apply();
  p.initializing.value = false;
  p.loadFailed.value = true;
  await p.apply();
  assert.equal(writes.length, 0);
  p.loadFailed.value = false;
  await p.apply();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].app_shortcuts_v1.next, 'F8');
  assert.equal(writes[0].app_shortcuts_v1.prev, '');
  assert.ok(!('global_hotkeys' in writes[0]));
});

test('temporarily unavailable global registrations still guard against a conflict on restart', async () => {
  const p = fixture();
  await p.hkLoad();
  p.hkActive.value = {};
  p.setShortcut('next', 'Ctrl+J');
  assert.match(p.keyIssues.value.next, /全局/);
  p.hkMap.toggle.enabled = false;
  assert.equal(p.keyIssues.value.next, undefined);
});

test('legacy cache survives absent or damaged desktop snapshots, and committed changes survive blocked storage', async t => {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  t.after(() => {
    if (old) Object.defineProperty(globalThis, 'localStorage', old);
    else delete globalThis.localStorage;
  });
  const legacy = { ...shortcuts.defaultShortcuts(), next: 'F8' };
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: () => JSON.stringify(legacy), setItem: () => { throw Error('quota'); } },
  });
  const mod = await import('../src/core/app_shortcuts.js?settings-legacy');
  for (const invalid of [undefined, null, [], {}, { ...legacy, next: 'P' }]) {
    assert.equal(mod.restoreShortcuts(invalid), false);
    assert.equal(mod.getShortcuts().next, 'F8');
  }
  const snapshot = { ...legacy, next: 'F9', prev: '' };
  let notifications = 0;
  mod.onShortcutsChange(() => { throw Error('stale view'); });
  mod.onShortcutsChange(() => { notifications++; });
  assert.equal(mod.saveShortcuts(snapshot).ok, false);
  assert.equal(mod.saveShortcuts(snapshot, { persisted: true }).ok, true);
  assert.equal(mod.getShortcuts().next, 'F9');
  assert.equal(notifications, 1);
  const reboot = await import('../src/core/app_shortcuts.js?settings-reboot');
  assert.equal(reboot.restoreShortcuts(snapshot), true);
  assert.equal(reboot.getShortcuts().prev, '');
  assert.equal(reboot.getShortcuts().next, 'F9');
});
