// ============================================================
// 主题库：内置主题 + 即时换肤（CSS 变量）+ 图片提取主色生成主题
// 设计遵循 MiniMax 极简黑白风格：换肤通过覆盖强调色族变量实现，
// 画布/墨色等中性色保持不变（--canvas/--surface/--ink/--hairline）。
// ============================================================

import { t } from './i18n.js';
import { shallowRef } from 'vue';

const LS_THEME = 'fufumidi_theme';
const LS_ACCENT = 'fufumidi_accent';
const LS_MODE = 'fufumidi_mode';
const LS_CUSTOM_HUE = 'fufumidi_custom_hue';

export const THEMES = [
  { id: 'fufu',    name: '海蓝蓝宝石', desc: '芙宁娜 · 深海蓝宝石', accent: '#1456f0', accent2: '#3daeff', hue: 216 },
  { id: 'deep',    name: '深空青', desc: 'FuFumidi 默认 · 青绿主色', accent: '#4f94e0', accent2: '#8fc0f0', hue: 174 },
  { id: 'night',   name: '极夜蓝', desc: '冷冽深海蓝',         accent: '#3b82f6', accent2: '#60a5fa', hue: 217 },
  { id: 'aurora',  name: '极光紫', desc: '紫色霓虹',           accent: '#a78bfa', accent2: '#c4b5fd', hue: 258 },
  { id: 'sunrise', name: '晨曦橙', desc: '温暖日出橙',         accent: '#fb923c', accent2: '#fdba74', hue: 24 },
  { id: 'rose',    name: '玫瑰粉', desc: '柔和樱粉',           accent: '#f472b6', accent2: '#f9a8d4', hue: 330 },
  { id: 'moss',    name: '苔藓绿', desc: '森林沉稳绿',         accent: '#4ade80', accent2: '#86efac', hue: 142 },
  { id: 'ember',   name: '余烬红', desc: '炽热炭红',           accent: '#f87171', accent2: '#fca5a5', hue: 0 },
  { id: 'gold',    name: '鎏金',   desc: '暖金奢华',           accent: '#fbbf24', accent2: '#fcd34d', hue: 45 },
  { id: 'light',   name: '浅色',   desc: '明亮浅色 · 适合白天', accent: '#3a7ad9', accent2: '#4f94e0', hue: 174 },
  { id: 'hc',      name: '高对比', desc: '深底高对比 · 无障碍', accent: '#00ffcc', accent2: '#66ffdd', hue: 170 },
  { id: 'studio',  name: '专业工作站', desc: '深灰蓝 · 编曲 / 调声专业深色', accent: '#4f8ef7', accent2: '#8ab4ff', hue: 217 },
];

export function themeById(id) { return THEMES.find(t => t.id === id) || THEMES[0]; }

// 自定义主题（图片提取）的 hue 持久化在 localStorage，供调色板与预览共用
export function saveCustomHue(h) { try { localStorage.setItem(LS_CUSTOM_HUE, String(Math.round(h) || 0)); } catch (e) {} }
export function loadCustomHue() {
  try { const v = parseInt(localStorage.getItem(LS_CUSTOM_HUE) || '', 10); if (Number.isFinite(v)) return v; } catch (e) {}
  return 213;
}
// 内置主题用自带 hue；自定义主题（不在 THEMES 中）用存储 hue

// 强调色上的文字：亮强调色（金/绿/粉/橙）用深色字，深强调色用白字。
// 这是“所有主题可用”的关键：不能永远白字，也不能永远黑字。
function onAccentColor(hex) {
  const m = String(hex || '').match(/^#([0-9a-f]{6})$/i);
  if (!m) return '#ffffff';
  const n = parseInt(m[1], 16);
  const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(v => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  });
  const lum = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  // 比较黑/白与强调色的实际对比度，浅橙、浅绿、金色都会自动落到深色字。
  const contrastWhite = 1.05 / (lum + 0.05);
  const contrastDark = (lum + 0.05) / 0.05;
  return contrastDark > contrastWhite ? '#081018' : '#ffffff';
}

function hueOf(name, fallbackHue) {
  if (THEMES.some(x => x.id === name)) return fallbackHue;
  return loadCustomHue();
}

// 由 hue 生成同色系辅助色 + 深色画布（饱和度/明度参数化，保证深浅层次）
function hsl(h, s, l, a) { return a != null ? `hsla(${h},${s}%,${l}%,${a})` : `hsl(${h},${s}%,${l}%)`; }

/* ---------- 2026-12 重新设计：对齐参考站 smart-classroom-next 的中性色板 ----------
   参考站是"纯白画布 + 墨色文字 + 发丝线 + 彩色点缀"，主题只决定强调色，不再把整块画布
   染成主题色（旧 paletteFromAccent 用 hue 生成整片深色面板，视觉上偏"游戏皮肤"）。 */
function hexToRgb(hex) {
  const m = String(hex || '').match(/^#([0-9a-f]{6})$/i);
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function rgbaOf(hex, alpha, fallback) {
  const c = hexToRgb(hex);
  if (!c) return fallback || hex;
  return `rgba(${c[0]},${c[1]},${c[2]},${alpha})`;
}
function mixHex(hex, target, t) {
  const a = hexToRgb(hex);
  const b = hexToRgb(target) || [0, 0, 0];
  if (!a) return hex;
  const c = a.map((v, i) => Math.round(v + (b[i] - v) * t));
  return '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
}

/** 参考站浅色 / 深色中性色板（smart-classroom-next/src/index.css） */
export const NEUTRAL_LIGHT = Object.freeze({
  bg0: '#ffffff', bg1: '#ffffff', bg2: '#f2f3f5',
  panel: '#ffffff', panel2: '#f7f8fa',
  card: '#f7f8fa', card2: '#ffffff',
  border: '#e5e7eb', border2: '#d1d5db',
  text: '#0a0a0a', text2: '#5f5f5f', text3: '#8e8e93',
});
export const NEUTRAL_DARK = Object.freeze({
  bg0: '#0a0a0c', bg1: '#0e0e11', bg2: '#1a1a1e',
  panel: '#121216', panel2: '#16161a',
  card: '#16161a', card2: '#1f1f24',
  border: '#2a2a30', border2: '#3a3a42',
  text: '#f5f5f5', text2: '#a0a0a8', text3: '#787880',
});

function accentFamily(accentHex, accent2, fallbackHue) {
  const a = accentHex || hsl(fallbackHue || 216, 85, 52);
  const a2 = accent2 || mixHex(a, '#ffffff', 0.32);
  return {
    accent: a,
    accent2: a2,
    'accent-dim': rgbaOf(a, 0.14, hsl(fallbackHue || 216, 70, 60, 0.16)),
    'brand-blue-mid': a2,
    'brand-blue-deep': mixHex(a, '#0a0a0a', 0.22),
    'brand-blue-700': mixHex(a, '#0a0a0a', 0.42),
    'brand-blue-200': mixHex(a, '#ffffff', 0.78),
  };
}

// 兼容旧导出：由强调色生成一套深色中性调色板（自定义主题 / 图片取色仍走这里）
export function paletteFromAccent(accentHex, hue) {
  return Object.assign({}, NEUTRAL_DARK, accentFamily(accentHex, null, hue));
}

// 统一入口：主题 + 明暗模式 → 完整调色板（applyTheme 与主题库预览共用一份逻辑）
// mode：'light' 浅色基底 / 'dark' 深色基底；默认浅色（参考站默认白画布）
export function paletteFor(name, accent, mode, customHue) {
  const t = themeById(name);
  const a = accent || t.accent;
  const a2 = t.accent2 || mixHex(a, '#ffffff', 0.32);
  const h = name === 'custom' && Number.isFinite(customHue) ? customHue : hueOf(name, t.hue);
  if (name === 'hc') {
    // 高对比：纯黑底白字 + 高亮强调色（保留无障碍用途）
    return Object.assign({
      bg0: '#000000', bg1: '#0a0a0a', bg2: '#141414',
      panel: '#0f0f0f', panel2: '#141414',
      card: '#161616', card2: '#1f1f1f',
      border: '#4a4a4a', border2: '#6b6b6b',
      text: '#ffffff', text2: '#e5e5e5', text3: '#b8b8b8',
    }, accentFamily(a, '#66ffdd', h));
  }
  if (name === 'studio') {
    // 专业工作站：固定深色中性底（与参考站深色档一致），不随明暗模式变化
    return Object.assign({}, NEUTRAL_DARK, accentFamily(a, t.accent2, h));
  }
  const base = (mode || 'light') === 'light' ? NEUTRAL_LIGHT : NEUTRAL_DARK;
  return Object.assign({}, base, accentFamily(a, a2, h));
}

// 主题库预览用调色板（与实际应用完全一致）
export function themePreviewPal(th, mode) {
  return paletteFor(th.id, th.custom ? th.accent : '', mode);
}

// 应用主题：把调色板写成 CSS 变量（含原令牌里的强调色族）——纯应用，不做持久化
/* 跟随系统（M9d）：mode 增加 'auto' —— 读系统的浅/深偏好。
   ★ 有了它，"白天浅色、晚上深色"不用用户每天手动切；系统偏好变化时也会自动跟上。 */
export function systemPrefersDark() {
  try { return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches); } catch (e) { return true; }
}
/** 把存储的模式解析成实际生效的 'light' | 'dark' */
export function resolveMode(mode) {
  if (mode === 'auto') return systemPrefersDark() ? 'dark' : 'light';
  return mode === 'dark' ? 'dark' : 'light';
}

/* 主题纪元：applyTheme 每执行一次 +1。core/palette.js 的 themeColor 用它做缓存失效 ——
   画布代码里逐音符读 getComputedStyle 太贵，缓存住又怕切主题后读到旧值，靠这个计数解决。 */
let _themeEpoch = 0;
export function themeEpoch() { return _themeEpoch; }
/* 换肤过渡（对齐参考站 .theme-switching）：切主题瞬间临时挂 0.65s，让全界面颜色走弹簧过渡；
   首次启动（800ms 内的多次 applyTheme）不挂，避免首屏出现颜色渐入。 */
let _themeApplied = false;
let _themeFirstAt = 0;
let _themeSwitchTimer = 0;

// 主题和声部预设共用一套颜色。切换明暗保留自选色，恢复自动时立即使用当前主题。
const profileTracks = shallowRef([]);
let themeTracks = [];
export function activeTrackColors() { return profileTracks.value; }
export function setActiveTrackColors(next) {
  _themeEpoch++;
  profileTracks.value = next.slice();
  if (typeof document !== 'undefined') writeTrackColors(document.documentElement.style);
}
function writeTrackColors(style) {
  const override = activeTrackColors();
  const colors = override.length ? override : themeTracks;
  colors.forEach((c, i) => style.setProperty('--track-' + (i + 1), c));
}

export function applyTheme(name, accent, mode) {
  _themeEpoch++;
  if (typeof document === 'undefined') return;
  {
    const root = document.documentElement;
    const now = Date.now();
    if (_themeApplied && now - _themeFirstAt > 800) {
      root.classList.add('theme-switching');
      clearTimeout(_themeSwitchTimer);
      _themeSwitchTimer = setTimeout(() => root.classList.remove('theme-switching'), 650);
    } else if (!_themeApplied) {
      _themeApplied = true;
      _themeFirstAt = now;
    }
  }
  const R = document.documentElement.style;
  const eff = resolveMode(mode);                 // 'auto' 在这里落地
  const lightMode = eff === 'light';
  const pal = paletteFor(name, accent, eff);
  // 深底主题：hc / studio 固定深色，其余由明暗模式决定
  const dark = name === 'hc' || name === 'studio' || (!lightMode && name !== 'light');

  // 旧令牌（保持 canvas 引擎/旧组件兼容）
  const legacy = {
    '--bg0': pal.bg0, '--bg1': pal.bg1, '--bg2': pal.bg2,
    '--panel': pal.panel, '--panel2': pal.panel2,
    '--card': pal.card, '--card2': pal.card2,
    '--border': pal.border, '--border2': pal.border2,
    '--text': pal.text, '--text2': pal.text2, '--text3': pal.text3,
  };
  for (const k in legacy) R.setProperty(k, legacy[k]);

  // Vue 新版设计令牌映射
  R.setProperty('--canvas', pal.bg0);
  R.setProperty('--surface', pal.card);
  R.setProperty('--surface-soft', pal.bg2);
  R.setProperty('--hairline', pal.border);
  R.setProperty('--border-strong', pal.border2);
  R.setProperty('--ink', pal.text);
  R.setProperty('--ink-strong', dark ? '#ffffff' : '#000000');
  R.setProperty('--charcoal', pal.text);
  R.setProperty('--slate', pal.text2);
  R.setProperty('--steel', pal.text2);
  R.setProperty('--stone', pal.text3);
  R.setProperty('--muted', pal.text3);
  R.setProperty('--footer-bg', pal.bg1);

  // 毛玻璃令牌（Zilux2 Frost）：白色磨砂 —— 比参考站更通透的玻璃层，自定义壁纸能透出来
  R.setProperty('--glass-bg', dark ? 'rgba(18,20,28,0.62)' : 'rgba(255,255,255,0.62)');
  R.setProperty('--glass-bg-strong', dark ? 'rgba(20,22,30,0.78)' : 'rgba(255,255,255,0.80)');
  R.setProperty('--glass-bg-soft', dark ? 'rgba(24,26,34,0.46)' : 'rgba(255,255,255,0.42)');
  R.setProperty('--glass-dark', dark ? 'rgba(0,0,0,0.55)' : 'rgba(14,16,22,0.68)');
  // The material selector owns --glass-blur, including the zero-blur setting.
  const onAccent = onAccentColor(pal.accent);
  // 强调按钮实心色跟随主题强调色（替代纯黑/反白药丸；渐变由 --accent-grad 提供）
  R.setProperty('--btn-bg', pal.accent);
  R.setProperty('--btn-fg', onAccent);

  // 强调色族
  R.setProperty('--accent', pal.accent);
  R.setProperty('--accent2', pal.accent2);
  R.setProperty('--accent-grad', `linear-gradient(135deg, ${pal.accent} 0%, ${pal.accent2} 100%)`);
  R.setProperty('--accent-dim', pal['accent-dim']);
  R.setProperty('--brand-blue', pal.accent);
  R.setProperty('--brand-blue-mid', pal['brand-blue-mid']);
  R.setProperty('--brand-blue-deep', pal['brand-blue-deep']);
  R.setProperty('--brand-blue-700', pal['brand-blue-700']);
  R.setProperty('--brand-blue-200', pal['brand-blue-200']);
  // 品牌层（brand.css）原先只会用蓝宝石色；这里把它接到主题色上，
  // 否则切到晨曦橙/苔藓绿/玫瑰粉时，页签和主按钮仍然是蓝色。
  R.setProperty('--accent-sapphire', pal.accent);
  R.setProperty('--accent-sapphire-bright', pal.accent2);
  R.setProperty('--accent-sky', pal.accent2);
  R.setProperty('--accent-sea', pal['brand-blue-deep']);
  R.setProperty('--accent-sapphire-bright', pal.accent2);
  R.setProperty('--on-sapphire', onAccent);
  R.setProperty('--on-accent', onAccent);
  // 播放条/底栏的文字必须跟 footer 底色走（浅色主题底栏是白底，不能再用白字）
  R.setProperty('--on-footer', onAccentColor(pal.bg1));

  // 工作站语义令牌（网格 / 走带 / 车道 / 轨道色板）——随明暗基底切换（浅色用中性黑网格，参考站无蓝调）
  const ws = dark ? {
    grid: 'rgba(255,255,255,0.07)', 'grid-strong': 'rgba(255,255,255,0.14)',
    'grid-bar': 'rgba(255,255,255,0.26)', 'row-alt': 'rgba(255,255,255,0.03)',
    'row-line': 'rgba(255,255,255,0.06)', 'playhead': '#ff7a52',
    'playhead-soft': 'rgba(255,122,82,0.18)', 'sel': '#ff7a52',
    'sel-soft': 'rgba(255,122,82,0.16)', 'tint': 'rgba(61,174,255,0.10)',
    'tint-strong': 'rgba(61,174,255,0.22)',
    'lane-line': 'rgba(255,255,255,0.10)', curve: '#3daeff',
    'note-l': '64%', 'ks-bg': 'rgba(251,191,36,0.18)', 'ks-fg': '#fbbf24', cc: '#e3b341',
    'wave-bg': 'rgba(61,174,255,0.08)', 'wave-bar': 'rgba(61,174,255,0.35)',
    'note-fill': '#8b83f0', 'note-edge': 'rgba(0,0,0,0.42)',
  } : {
    grid: 'rgba(10,10,10,0.07)', 'grid-strong': 'rgba(10,10,10,0.14)',
    'grid-bar': 'rgba(10,10,10,0.26)', 'row-alt': 'rgba(10,10,10,0.03)',
    'row-line': 'rgba(10,10,10,0.06)', 'playhead': '#ff5530',
    'playhead-soft': 'rgba(255,85,48,0.16)', 'sel': '#ff5530',
    'sel-soft': 'rgba(255,85,48,0.14)', 'tint': 'rgba(20,86,240,0.06)',
    'tint-strong': 'rgba(20,86,240,0.18)',
    'lane-line': 'rgba(10,10,10,0.10)', curve: '#1456f0',
    'note-l': '52%', 'ks-bg': 'rgba(245,158,11,0.18)', 'ks-fg': '#b45309', cc: '#d4a017',
    'wave-bg': 'rgba(20,86,240,0.05)', 'wave-bar': 'rgba(20,86,240,0.32)',
    'note-fill': '#8b83f0', 'note-edge': 'rgba(10,10,10,0.22)',
  };
  R.setProperty('--loop-region', dark ? 'rgba(61,174,255,0.14)' : 'rgba(20,86,240,0.08)');
  for (const k in ws) R.setProperty('--' + k, ws[k]);

  // 轨道色板：参考站品牌色系（蓝 / 青 / 紫 / 洋红 / 珊瑚 / 薄荷 / 琥珀 / 靛）；深底提亮、浅底加深
  const tracks = dark
    ? ['#5b9cf8', '#3daeff', '#b18cff', '#f07ad0', '#ff7a52', '#2ecf9a', '#fbbf24', '#818cf8']
    : ['#1456f0', '#0ea5e9', '#a855f7', '#ea5ec1', '#ff5530', '#1ba673', '#f59e0b', '#6366f1'];
  themeTracks = tracks;
  writeTrackColors(R);
  // 力度色带：弱(青蓝) → 中(薄荷) → 强(珊瑚)，对应参考站 cyan / mint / coral
  R.setProperty('--vel-low', dark ? '#3daeff' : '#0ea5e9');
  R.setProperty('--vel-mid', dark ? '#2ecf9a' : '#1ba673');
  R.setProperty('--vel-high', dark ? '#ff7a52' : '#ff5530');

  /* ---------- 设计 token 层（M2）----------
     ★ 为什么由这里发布，而不是写在 styles/tokens.css 里：
     本函数是深/浅色的**唯一来源**（它写的是 documentElement 的内联样式，
     优先级高于任何样式表）。tokens.css 里的同名字面值只是"JS 起来之前"的首屏兜底。
     组件从此只写 var(--t-err) 这类语义名，深浅两档自动正确 ——
     这就是那 288 处硬编码色值的归宿。 */
  const tokens = {
    // 底色/描边/文字：直接复用参考站中性色板，避免长出第二套取值
    't-stage': pal.bg0, 't-panel': pal.bg1, 't-raised': pal.card2, 't-sunken': pal.bg2,
    't-line': pal.border, 't-line-strong': pal.border2,
    't-text': pal.text, 't-text-soft': pal.text2, 't-text-dim': pal.text3,
    // 压在饱和强调色上的文字：按强调色亮度选黑/白，兼容金色、绿色等浅强调色
    'on-accent': onAccentColor(pal.accent),
    // 语义色：浅色档压深保对比，深色档提亮（参考站 success-text #1ba673 / danger #d45656）
    't-ok': dark ? '#3ecf8e' : '#1ba673',
    't-warn': dark ? '#ffb340' : '#b45309',
    't-err': dark ? '#ff6b6b' : '#d45656',
    't-info': dark ? '#5ac8fa' : '#1456f0',
    // 抬升：参考站三档阴影（subtle / card+atmospheric / modal）
    'sh-1': dark ? '0 1px 2px rgba(0,0,0,.35)' : '0 1px 2px rgba(0,0,0,.04)',
    'sh-2': dark ? '0 12px 28px -10px rgba(0,0,0,.55), 0 4px 10px -6px rgba(0,0,0,.4)' : '0 4px 6px rgba(0,0,0,.06), 0 0 22px rgba(0,0,0,.06)',
    'sh-3': dark ? '0 16px 40px -12px rgba(0,0,0,.65), 0 4px 12px -6px rgba(0,0,0,.4)' : '0 12px 16px -4px rgba(36,36,36,.10), 0 24px 48px -12px rgba(36,36,36,.14)',
  };
  // 七元素数据色：参考站品牌色板（珊瑚/琥珀/洋红/薄荷/青/紫/蓝），深浅各一档
  const dataColors = dark
    ? ['#ff7a52', '#fbbf24', '#f07ad0', '#3ecf8e', '#3daeff', '#b18cff', '#6ea8ff']
    : ['#ff5530', '#d97706', '#ea5ec1', '#1ba673', '#0ea5e9', '#a855f7', '#1456f0'];
  dataColors.forEach((c, i) => { tokens['data-' + (i + 1)] = c; });
  for (const k in tokens) R.setProperty('--' + k, tokens[k]);
}

// 应用 + 持久化（localStorage 优先 + Electron settings 兜底）
export function saveTheme(name, accent, mode) {
  applyTheme(name, accent, mode);
  try {
    localStorage.setItem(LS_THEME, name);
    if (accent) localStorage.setItem(LS_ACCENT, accent);
    else localStorage.removeItem(LS_ACCENT);
    if (mode) localStorage.setItem(LS_MODE, mode);
  } catch (e) {}
  if (window.fuBridge && typeof window.fuBridge.saveSettings === 'function') {
    window.fuBridge.saveSettings({ theme: name, accent: accent || '', ui_mode: mode || loadMode() }).catch(() => {});
  }
}

/* 系统浅/深偏好变化 → 若用户选的是「跟随系统」，立刻重新应用（M9d）。
   监听装在模块作用域：任何 import 了 theme.js 的入口都自动获得这个能力，不用各自记得挂。 */
try {
  if (typeof window !== 'undefined' && window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onPref = () => {
      try {
        if (loadMode() !== 'auto') return;
        const lt = loadTheme();
        applyTheme(lt.name, lt.accent, 'auto');
      } catch (e) {}
    };
    if (mq.addEventListener) mq.addEventListener('change', onPref);
    else if (mq.addListener) mq.addListener(onPref);
  }
} catch (e) {}

// 读取当前主题（localStorage 优先，作为启动防闪烁的第一来源）
export function loadTheme() {
  let name = 'fufu', accent = '';
  try { name = localStorage.getItem(LS_THEME) || 'fufu'; accent = localStorage.getItem(LS_ACCENT) || ''; } catch (e) {}
  return { name, accent, mode: loadMode() };
}

/* 读取界面明暗模式：'light' | 'dark' | 'auto'
   ★ 'auto' 必须原样返回：下面的系统偏好监听器与设置面板都靠它落地成实际明暗
     （曾因只认 'dark'/'light' 导致「跟随系统」失效）。
   2026-12 重新设计：新安装默认浅色（参考站白画布 + 墨色药丸）；用户显式存过的值照旧优先。 */
export function loadMode() {
  try {
    const m = localStorage.getItem(LS_MODE);
    return (m === 'light' || m === 'dark' || m === 'auto') ? m : 'light';
  } catch (e) { return 'light'; }
}
// 切换明暗模式：应用 + 持久化
export function setMode(mode) {
  const m = mode === 'dark' ? 'dark' : (mode === 'auto' ? 'auto' : 'light');
  try { localStorage.setItem(LS_MODE, m); } catch (e) {}
  const { name, accent } = loadTheme();
  applyTheme(name, accent, m);
  if (window.fuBridge && typeof window.fuBridge.saveSettings === 'function') {
    window.fuBridge.saveSettings({ ui_mode: m }).catch(() => {});
  }
  return m;
}

// 图片提取主色：canvas 缩到 8×8，收集较饱和像素取平均色 → 提升饱和度与亮度 → 主色
export function extractAccentFromImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const cv = document.createElement('canvas');
        cv.width = 8; cv.height = 8;
        const cx = cv.getContext('2d');
        cx.drawImage(img, 0, 0, 8, 8);
        const { data } = cx.getImageData(0, 0, 8, 8);
        let r = 0, g = 0, b = 0, n = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] < 128) continue;
          const mx = Math.max(data[i], data[i + 1], data[i + 2]), mn = Math.min(data[i], data[i + 1], data[i + 2]);
          const sat = mx === 0 ? 0 : (mx - mn) / mx;
          if (sat > 0.15) { r += data[i]; g += data[i + 1]; b += data[i + 2]; n++; }
        }
        if (!n) { r = data[0]; g = data[1]; b = data[2]; n = 1; }
        r = Math.round(r / n); g = Math.round(g / n); b = Math.round(b / n);
        const hsv = rgbToHsv(r, g, b);
        hsv.s = Math.min(1, hsv.s * 1.6 + 0.15);
        hsv.v = Math.min(1, hsv.v * 1.25 + 0.12);
        const accentHex = hsvToHex(hsv);
        const hue = hslFromHex(accentHex);
        resolve({ accentHex, hue });
      } catch (e) { reject(e); }
      finally { URL.revokeObjectURL(url); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(t('图片加载失败'))); };
    img.src = url;
  });
}

/* ---------------- 颜色工具（RGB/HSV/HSL/HEX，照搬 legacy） ---------------- */
function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  const d = mx - mn;
  let h = 0;
  if (d !== 0) {
    if (mx === r) h = ((g - b) / d) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: mx === 0 ? 0 : d / mx, v: mx };
}

function hsvToHex({ h, s, v }) {
  const c = v * s;
  const x = c * (1 - Math.abs((h / 60) % 2 - 1));
  const m = v - c;
  let r = 0, g = 0, b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const to = (n) => Math.round((n + m) * 255).toString(16).padStart(2, '0');
  return '#' + to(r) + to(g) + to(b);
}

function hslFromHex(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  const v = m ? m[1] : '4f94e0';
  const r = parseInt(v.slice(0, 2), 16) / 255;
  const g = parseInt(v.slice(2, 4), 16) / 255;
  const b = parseInt(v.slice(4, 6), 16) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  const l = (mx + mn) / 2;
  const d = mx - mn;
  let h = 0;
  if (d !== 0) {
    if (mx === r) h = ((g - b) / d) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  return [Math.round(h), Math.round(s * 100), Math.round(l * 100)];
}
