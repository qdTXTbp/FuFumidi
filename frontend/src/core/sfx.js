// ============================================================
// 全局音效：HarmonyOS Sound Kit 采样（Site02/harmonyos-sound-kit）
// —— 2026-12 起替代原来的 WebAudio 合成音；分类音量 / 方案 / chime 风格保持不变。
// 音频文件在 src/assets/sfx/（来源与许可见该目录 NOTICE.md）。
// 存储：localStorage('fufumidi_sfx_v1')，不影响主题/壁纸/引擎设置。
// ============================================================
import { reactive } from 'vue';

import clickUrl from '../assets/sfx/ui_click_01.wav';
import toggleUrl from '../assets/sfx/ui_click_08.wav';
import successUrl from '../assets/sfx/notification_operation_succeed_01.wav';
import errorUrl from '../assets/sfx/notification_wrong_01.wav';
import notifyUrl from '../assets/sfx/notification_message_01.wav';
import chimeBrightUrl from '../assets/sfx/notification_operation_succeed_03.wav';
import chimeSoftUrl from '../assets/sfx/notification_operation_succeed_02.wav';
import chimeShortUrl from '../assets/sfx/notification_sent_successfully_01.wav';

export const SFX_KEY = 'fufumidi_sfx_v1';
export const SFX_SOURCE = 'Site02/harmonyos-sound-kit';

export const SFX_CATEGORIES = [
  { id: 'ui', defaultVolume: 1, defaultEnabled: true },
  { id: 'task', defaultVolume: 1, defaultEnabled: true },
  { id: 'chime', defaultVolume: 1, defaultEnabled: true },
];

export const SFX_SCHEMES = {
  light:  { master: 0.35, ui: 0.08, task: 0.35, chime: 0.45, style: 'soft' },
  standard:{ master: 1, ui: 1, task: 1, chime: 1, style: 'bright' },
  immersive:{ master: 0.75, ui: 0.18, task: 0.70, chime: 0.80, style: 'bright' },
};

/* cue → 采样 URL + 音量裁剪 + 最小重播间隔（ms）。
   · gain：把各文件响度拉到同一档。原合成音峰值 ≈ 0.2·v；这些 WAV 峰值 0.26~0.55、RMS 0.035~0.09，
     用 0.40~0.60 的 trim 对齐。
   · gap：防连点叠成噪音（套件 README 的 minGap 建议）。
   · complete_* = 转录完成提示音的三档风格（清亮 / 柔和 / 短促），由 chimeStyle 选择。 */
export const SFX_CUES = {
  click:           { url: clickUrl,       gain: 0.60, gap: 45 },
  toggle:          { url: toggleUrl,      gain: 0.50, gap: 45 },
  success:         { url: successUrl,     gain: 0.50, gap: 120 },
  error:           { url: errorUrl,       gain: 0.55, gap: 120 },
  notify:          { url: notifyUrl,      gain: 0.55, gap: 120 },
  complete_bright: { url: chimeBrightUrl, gain: 0.50, gap: 200 },
  complete_soft:   { url: chimeSoftUrl,   gain: 0.50, gap: 200 },
  complete_short:  { url: chimeShortUrl,  gain: 0.40, gap: 200 },
};

function defaults() {
  return {
    v: 2,
    enabled: true,
    master: 1,
    scheme: 'standard',
    chimeStyle: 'bright',
    categories: {
      ui: { enabled: true, volume: 1 },
      task: { enabled: true, volume: 1 },
      chime: { enabled: true, volume: 1 },
    },
  };
}

function clamp(n, min, max) { return Math.max(min, Math.min(max, Number(n) || 0)); }

function isLegacyDefault(src) {
  const cats = src.categories || {};
  const vol = (id) => (cats[id] && cats[id].volume != null ? Number(cats[id].volume) : NaN);
  return !src.v && src.scheme === 'standard' &&
    Math.abs(Number(src.master) - 0.55) < 0.001 &&
    Math.abs(vol('ui') - 0.12) < 0.001 &&
    Math.abs(vol('task') - 0.55) < 0.001 &&
    Math.abs(vol('chime') - 0.65) < 0.001;
}

function normalize(raw) {
  const d = defaults();
  const src = raw && typeof raw === 'object' ? raw : {};
  if (isLegacyDefault(src)) return d;
  const out = d;
  out.v = 2;
  out.enabled = src.enabled !== false;
  out.master = clamp(src.master != null ? src.master : d.master, 0, 1);
  out.scheme = ['light', 'standard', 'immersive', 'custom'].includes(src.scheme) ? src.scheme : d.scheme;
  out.chimeStyle = ['bright', 'soft', 'short'].includes(src.chimeStyle) ? src.chimeStyle : d.chimeStyle;
  for (const c of SFX_CATEGORIES) {
    const item = src.categories && src.categories[c.id] ? src.categories[c.id] : {};
    out.categories[c.id] = {
      enabled: item.enabled !== false,
      volume: clamp(item.volume != null ? item.volume : c.defaultVolume, 0, 1),
    };
  }
  return out;
}

function read() {
  try { return normalize(JSON.parse(localStorage.getItem(SFX_KEY) || 'null')); } catch (e) { return defaults(); }
}

export const sfxConfig = reactive(read());

export function saveSfxConfig(patch = null) {
  if (patch && typeof patch === 'object') {
    Object.assign(sfxConfig, patch);
  }
  try { localStorage.setItem(SFX_KEY, JSON.stringify(sfxConfig)); } catch (e) {}
}

export function setSfxEnabled(v) { sfxConfig.enabled = !!v; saveSfxConfig(); }
export function setSfxMaster(v) { sfxConfig.master = clamp(v, 0, 1); saveSfxConfig(); }
export function setSfxCategory(id, patch) {
  const c = sfxConfig.categories[id];
  if (!c) return;
  if (patch && patch.enabled != null) c.enabled = !!patch.enabled;
  if (patch && patch.volume != null) c.volume = clamp(patch.volume, 0, 1);
  saveSfxConfig();
}
export function applySfxScheme(id) {
  if (!SFX_SCHEMES[id]) return;
  sfxConfig.scheme = id;
  sfxConfig.master = SFX_SCHEMES[id].master;
  sfxConfig.chimeStyle = SFX_SCHEMES[id].style;
  for (const c of SFX_CATEGORIES) {
    sfxConfig.categories[c.id].volume = SFX_SCHEMES[id][c.id];
    sfxConfig.categories[c.id].enabled = true;
  }
  saveSfxConfig();
}
export function resetSfx() {
  const d = defaults();
  Object.assign(sfxConfig, d);
  saveSfxConfig();
}

function volumeFor(category) {
  if (!sfxConfig.enabled) return 0;
  const c = sfxConfig.categories[category];
  if (!c || !c.enabled) return 0;
  return clamp(sfxConfig.master * c.volume, 0, 1);
}

/* ---------------- 采样播放（HTMLAudioElement） ---------------- */
const players = new Map();
const lastAt = Object.create(null);

function cueFor(name) {
  if (name === 'complete') {
    const s = sfxConfig.chimeStyle;
    return 'complete_' + (s === 'soft' || s === 'short' ? s : 'bright');
  }
  return Object.prototype.hasOwnProperty.call(SFX_CUES, name) ? name : '';
}

function playerFor(key) {
  if (players.has(key)) return players.get(key);
  if (typeof Audio === 'undefined') return null;
  const cue = SFX_CUES[key];
  try {
    const a = new Audio();
    a.preload = 'auto';
    a.src = cue.url;
    players.set(key, a);
    try { a.load(); } catch (e) {}
    return a;
  } catch (e) { return null; }
}

/** 预热全部采样：installSfxClicks() 在 App 启动时调用（重复调用无副作用）。 */
export function preloadSfx() {
  for (const key of Object.keys(SFX_CUES)) {
    try { playerFor(key); } catch (e) {}
  }
}

function nowMs() {
  return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
}

/** 播放一个命名音效；未知名称静默。返回是否真的发起了播放。 */
export function playSfx(name, category = 'ui') {
  const v = volumeFor(category);
  if (v <= 0.0001) return false;
  const key = cueFor(name);
  if (!key) return false;
  const cue = SFX_CUES[key];
  const now = nowMs();
  if (now - (lastAt[key] || 0) < cue.gap) return false;   // 防连点叠音
  lastAt[key] = now;
  const a = playerFor(key);
  if (!a) return false;
  try {
    try { a.pause(); } catch (e) {}
    try { a.currentTime = 0; } catch (e) {}                // 重播从头开始
    a.volume = clamp(v * cue.gain, 0, 1);
    const p = a.play();
    if (p && typeof p.catch === 'function') p.catch(() => {});   // 自动播放策略拦截时静默
    return true;
  } catch (e) { return false; }
}

/** 转录完成提示音：成功上行，失败下行；音量归入“转录完成”分类。 */
export function playDoneChime(failed = false) {
  return playSfx(failed ? 'error' : 'complete', 'chime');
}

/**
 * 全局交互点击音：只在语义按钮/标签/导航项上播放，输入框与拖动不播。
 * 低音量，默认仅 12%，用户可在“音效”设置里关闭或调低。
 */
export function installSfxClicks() {
  if (typeof document === 'undefined') return;
  preloadSfx();
  if (document.__fuSfxClickInstalled) return;
  document.__fuSfxClickInstalled = true;
  document.addEventListener('pointerdown', (e) => {
    if (!sfxConfig.enabled) return;
    const target = e.target && e.target.closest ? e.target.closest('button, a, [role="button"], .tab, .nav-item, .side-item, .song-tab') : null;
    if (!target || target.disabled || target.getAttribute('aria-disabled') === 'true') return;
    if (target.closest('input, textarea, select, [contenteditable="true"]')) return;
    playSfx('click', 'ui');
  }, { passive: true, capture: true });
}
