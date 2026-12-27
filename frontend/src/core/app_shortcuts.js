// The renderer owns these bindings. Electron's globalShortcut registrations
// use their own settings and IPC, even when both layers expose the same action.
import { isEditableTarget } from './transport_keys.js';

const STORAGE = 'fufumidi.app-shortcuts.v1';
// Persisted action IDs must keep their targets when new pages are added.
const views = [
  ['home', '首页'],
  ['music', '音乐'],
  ['views', '工作台'],
  ['transcode', '创作'],
  ['resources', '资源'],
  ['singer', '调教'],
  ['cover', '翻唱'],
  ['plugins', '插件中心'],
  ['rhythm', '音游'],
];
export function shortcutView(action) {
  return views[Number(action.slice(4)) - 1]?.[0];
}
const row = (id, label, defaultKey, group = '播放') => ({ id, label, defaultKey, group });
export const SHORTCUTS = [
  row('toggle', '播放 / 暂停', 'Space'),
  row('next', '下一首', 'N'),
  row('prev', '上一首', 'P'),
  row('cycleMode', '切换播放模式', 'O'),
  row('seekBack', '快退', 'ArrowLeft'),
  row('seekForward', '快进', 'ArrowRight'),
  row('loop', '切换循环', 'L'),
  row('metro', '切换节拍器', 'M'),
  row('tempoUp', '加速', '='),
  row('tempoDown', '减速', '-'),
  row('palette', '打开命令面板', 'Ctrl+K', '导航'),
  row('guide', '打开新手引导 / 帮助', 'F1', '导航'),
  ...views.map(([, label], i) => row('view' + (i + 1), label, 'Ctrl+' + (i + 1), '导航')),
  row('tabNew', '新建曲目标签', 'Ctrl+T', '曲目标签'),
  row('tabClose', '关闭标签', 'Ctrl+W', '曲目标签'),
  row('tabReopen', '恢复关闭的标签', 'Ctrl+Shift+T', '曲目标签'),
  row('tabNext', '下一个标签', 'Ctrl+Tab', '曲目标签'),
  row('tabPrev', '上一个标签', 'Ctrl+Shift+Tab', '曲目标签'),
  ...Array.from({ length: 9 }, (_, i) => ({
    ...row('playlist' + (i + 1), '歌单', String(i + 1), '歌单'), index: i + 1,
  })),
];

const modifiers = ['Ctrl', 'Alt', 'Shift', 'Meta'];
const names = new Map([
  ...modifiers, 'Space', 'Escape', 'Enter', 'Tab', 'Backspace', 'Delete', 'Insert',
  'Home', 'End', 'PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
].map(key => [key.toLowerCase(), key]));
for (const [alias, key] of Object.entries({
  control: 'Ctrl', commandorcontrol: 'Ctrl', cmdorctrl: 'Ctrl', command: 'Meta', cmd: 'Meta', super: 'Meta',
  esc: 'Escape', return: 'Enter', spacebar: 'Space', plus: '=', minus: '-', left: 'ArrowLeft',
  right: 'ArrowRight', up: 'ArrowUp', down: 'ArrowDown',
})) names.set(alias, key);

function keyName(key) {
  if (typeof key !== 'string') return '';
  if (key === ' ') return 'Space';
  if (key === '+') return '=';
  if (key === '_') return '-';
  if (/^[a-z0-9]$|^F(?:[1-9]|1\d|2[0-4])$/i.test(key)) return key.toUpperCase();
  if (key.length === 1 && "=-[];,./'\\".includes(key)) return key;
  return names.get(key.toLowerCase()) || '';
}

function combine(mods, key) {
  // Both '=' and '+' (likewise '-' and '_') controlled tempo before rebinding.
  if (key === '=' || key === '-') mods.delete('Shift');
  return [...modifiers.filter(m => mods.has(m)), key].join('+');
}

export function normalizeShortcut(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  const parts = value.trim().replace(/\+$/, 'Plus').split('+').map(s => keyName(s.trim()));
  const key = parts.pop();
  if (!key || modifiers.includes(key) || parts.some(m => !modifiers.includes(m))) return '';
  const mods = new Set(parts);
  return mods.size === parts.length ? combine(mods, key) : '';
}

export function eventShortcut(e) {
  if (!e || e.isComposing || e.keyCode === 229 || e.getModifierState?.('AltGraph')) return '';
  let key = keyName(e.key);
  if (!key && (e.key === 'Dead' || e.key === 'Process' || e.key === 'Unidentified')) return '';
  if (!key && /^Digit\d$/.test(e.code)) key = e.code.slice(-1);
  if (!key && /^Key[A-Z]$/.test(e.code)) key = e.code.slice(-1);
  if (!key && e.code === 'Space') key = 'Space';
  if (!key || modifiers.includes(key)) return '';
  const mods = new Set();
  const command = e.metaKey && /^Mac/.test(globalThis.navigator?.platform || '');
  if (e.ctrlKey || command) mods.add('Ctrl');
  if (e.altKey) mods.add('Alt');
  if (e.shiftKey) mods.add('Shift');
  if (e.metaKey && (!command || e.ctrlKey)) mods.add('Meta');
  return combine(mods, key);
}

const reserved = new Set([
  'Ctrl+A', 'Ctrl+C', 'Ctrl+V', 'Ctrl+X', 'Ctrl+Y', 'Ctrl+Z', 'Ctrl+Shift+Z', 'Ctrl+S',
  'Ctrl+Shift+S', 'Ctrl+Shift+P', 'Ctrl+R', 'Ctrl+Shift+R', 'Ctrl+Shift+I', 'Ctrl+Shift+W',
  'Ctrl+Q', 'Ctrl+Alt+Delete', 'Ctrl+Shift+Escape', 'Alt+F4', 'Alt+Space', 'Alt+ArrowLeft',
  'Alt+ArrowRight', 'Ctrl+Space', 'Shift+Space', 'Shift+Insert', 'Ctrl+Insert', 'I',
]);
function isReserved(chord) {
  const key = chord.split('+').at(-1);
  if (key === 'Tab') return chord !== 'Ctrl+Tab' && chord !== 'Ctrl+Shift+Tab';
  return reserved.has(chord) || chord.includes('Meta+') ||
    ['Enter', 'Escape', 'Delete', 'Backspace', 'F5', 'F10', 'F11', 'F12'].includes(key);
}

export function defaultShortcuts() {
  return Object.fromEntries(SHORTCUTS.map(({ id, defaultKey }) => [id, defaultKey]));
}

export function validateShortcuts(draft) {
  const owners = new Map();
  const errors = [];
  for (const { id } of SHORTCUTS) {
    const value = draft?.[id];
    if (value === '') continue; // Deliberately unbound, not a request to restore its default.
    const key = normalizeShortcut(value);
    if (!key || isReserved(key)) {
      errors.push({ id, code: key ? 'reserved' : 'invalid' });
      continue;
    }
    const other = owners.get(key);
    if (other) {
      errors.push({ id, code: 'conflict', conflictId: other });
      if (!errors.some(e => e.id === other)) errors.push({ id: other, code: 'conflict', conflictId: id });
    } else owners.set(key, id);
  }
  return { ok: !errors.length, errors };
}

function canonical(draft) {
  return Object.fromEntries(SHORTCUTS.map(({ id }) => [id, normalizeShortcut(draft[id])]));
}
// The sixth rail button is the ninth command. Never reclaim a custom Ctrl+9
// when upgrading a profile from versions which did not define view9.
function withRhythmShortcut(snapshot) {
  if (!snapshot || Object.hasOwn(snapshot, 'view9')) return snapshot;
  const busy = Object.values(snapshot).some(k => normalizeShortcut(k) === 'Ctrl+9');
  return { ...snapshot, view9: busy ? '' : 'Ctrl+9' };
}
function read() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE));
    const draft = { ...defaultShortcuts(), ...withRhythmShortcut(saved) };
    if (validateShortcuts(draft).ok) return canonical(draft);
  } catch (_) { /* no storage available, or invalid JSON */ }
  return defaultShortcuts();
}
const listeners = new Set();
let current = read();
export function getShortcuts() { return { ...current }; }
export function onShortcutsChange(callback) {
  listeners.add(callback);
  return () => listeners.delete(callback);
}
// The desktop settings file is authoritative after a successful settings save.
// Keep localStorage as a fast startup cache and for profiles from earlier builds.
export function saveShortcuts(draft, { persisted = false } = {}) {
  const validation = validateShortcuts(draft);
  if (!validation.ok) return validation;
  const next = canonical(draft);
  try { localStorage.setItem(STORAGE, JSON.stringify(next)); }
  catch (_) {
    if (!persisted) return { ok: false, storageError: true, errors: [] };
  }
  const changed = SHORTCUTS.some(({ id }) => current[id] !== next[id]);
  current = next;
  if (changed) {
    for (const notify of listeners) {
      try { notify(getShortcuts()); } catch { /* A broken view cannot undo a committed binding. */ }
    }
  }
  return validation;
}

export function restoreShortcuts(snapshot) {
  snapshot = withRhythmShortcut(snapshot);
  // Never replace a valid legacy cache with an absent, damaged or empty snapshot.
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot) ||
      !SHORTCUTS.every(({ id }) => Object.hasOwn(snapshot, id))) return false;
  return saveShortcuts(snapshot, { persisted: true }).ok;
}

// Window-level keyboard handlers in the editors remain authoritative even
// when the canvas has left focus on document.body.
function editorOwns(e, key) {
  const dom = globalThis.document;
  const target = e.target;
  if (target?.closest?.('.editor-canvas,.piano-roll,.ed-toolbar,.sing-editor,.pianoroll,.utau-editor,.pr,.edit-view,.sing-page') &&
      !e.ctrlKey && !e.metaKey && !e.altKey && !/^F\d+$/.test(key)) return true;
  if (/^(?:F1|B|E|V|ArrowLeft|ArrowRight)$/.test(key) && dom?.querySelector('.edit-view')) return true;
  if ((/^(?:Space|L|F|Arrow\w+|[.,\[\]])$/.test(key) || (!e.ctrlKey && !e.metaKey && /^[1-6]$/.test(key))) &&
      dom?.querySelector('.sing-page')) return true;
  if (/^Arrow/.test(key) && dom?.querySelector('.pr')) return true;
  return (e.ctrlKey || e.metaKey) && ['D', 'E', 'M'].includes(key) && !!dom?.querySelector('.pr');
}

const modalSelector = '.overlay,.ed-modal-mask,[role="dialog"][aria-modal="true"],dialog[open]';

// The lesson intentionally opened one of these panels. Only its return key
// may cross that boundary, never recording sessions or an unrelated dialog.
export function matchesPracticeReturn(e, lessonPanel) {
  if (e.repeat || e.defaultPrevented || e.__fromGlobalHotkey || !current.guide || eventShortcut(e) !== current.guide) return false;
  if (isEditableTarget(e.target) && !/^F\d+$/.test(e.key) && !e.ctrlKey && !e.altKey && !e.metaKey) return false;
  const dom = globalThis.document;
  if (dom?.querySelector('[data-shortcut-recording="true"]')) return false;
  for (const dialog of dom?.querySelectorAll(modalSelector) || []) {
    if (lessonPanel === 'update' && dialog.querySelector(':scope > .settings-card')) continue;
    if (lessonPanel === 'appearance' && dialog.matches('.ap-drawer')) continue;
    return false;
  }
  return true;
}

export function matchShortcut(e) {
  if (!e || e.defaultPrevented || e.__fromGlobalHotkey || isEditableTarget(e.target)) return '';
  const chord = eventShortcut(e);
  if (!chord) return '';
  const binding = SHORTCUTS.find(({ id }) => current[id] === chord);
  if (!binding || (e.repeat && !['seekBack', 'seekForward', 'tempoUp', 'tempoDown'].includes(binding.id))) return '';
  const key = chord.split('+').at(-1);
  if (key === 'Space' && e.target?.closest?.('button,a[href],summary,[role="button"],[role="tab"]')) return '';
  if (e.target?.closest?.('[role="textbox"],[role="menu"],[role="slider"],[role="spinbutton"]')) return '';
  if (globalThis.document?.querySelector(modalSelector)) return '';
  if (editorOwns(e, key)) return '';
  return binding.id;
}
