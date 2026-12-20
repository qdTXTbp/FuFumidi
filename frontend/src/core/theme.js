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
  { id: 'fufu',    name: '海蓝蓝宝石', desc: '芙宁娜 · 深海蓝宝石', accent: '#2f63d4', accent2: '#69c8f0', hue: 216 },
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

export function paletteFromAccent(accentHex, hue) {
  const h = hue;
  return {
    accent: accentHex,
    accent2: hsl(h, 85, 74),
    'accent-dim': `hsla(${h}, 60%, 60%, 0.15)`,
    bg0: hsl(h, 52, 8),
    bg1: hsl(h, 50, 11),
    bg2: hsl(h, 48, 14),
    panel: hsl(h, 46, 18),
    panel2: hsl(h, 50, 12),
    card: hsl(h, 44, 21),
    card2: hsl(h, 42, 26),
    border: hsl(h, 40, 34),
    border2: hsl(h, 38, 44),
    text: hsl(h, 30, 96),
    text2: hsl(h, 26, 84),
    text3: hsl(h, 28, 76),
    'brand-blue-mid': hsl(h, 78, 58),
    'brand-blue-deep': hsl(h, 80, 42),
    'brand-blue-700': hsl(h, 70, 34),
    'brand-blue-200': hsl(h, 85, 84),
  };
}

// 统一入口：主题 + 明暗模式 → 完整调色板（applyTheme 与主题库预览共用一份逻辑）
// mode：'light' 浅色基底 / 'dark' 深色基底；默认浅色（明亮浅色，接近经典版观感）
export function paletteFor(name, accent, mode, customHue) {
  const t = themeById(name);
  const a = accent || t.accent;
  const h = name==='custom' && Number.isFinite(customHue) ? customHue : hueOf(name, t.hue);
  if (name === 'hc') {
    return {
      accent: a, accent2: '#66ffdd', 'accent-dim': 'rgba(0,255,204,.2)',
      bg0: '#000000', bg1: '#0a0a0a', bg2: '#111111', panel: '#151515', panel2: '#111111',
      card: '#1c1c1c', card2: '#262626', border: '#4a4a4a', border2: '#6b6b6b',
      text: '#ffffff', text2: '#f1f5f9', text3: '#cbd5e1',
      'brand-blue-mid': '#3b82f6', 'brand-blue-deep': '#1d4ed8', 'brand-blue-700': '#17437d', 'brand-blue-200': '#bfdbfe',
    };
  }
  if (name === 'studio') {
    // 专业工作站：固定深底（不受明暗模式影响），面板比画布抬升一级
    return {
      accent: a, accent2: '#8ab4ff', 'accent-dim': 'rgba(79,142,247,.20)',
      bg0: '#15171c', bg1: '#191c22', bg2: '#1e2229',
      panel: '#191c22', panel2: '#1e2229',
      card: '#22262f', card2: '#2a2f39',
      border: '#333a45', border2: '#454e5c',
      text: '#e9ebef', text2: '#b6bdc9', text3: '#8a929f',
      'brand-blue-mid': '#5b9cf8', 'brand-blue-deep': '#2f6fd0',
      'brand-blue-700': '#1f4f9e', 'brand-blue-200': '#bfd8ff',
    };
  }
  if ((mode || 'light') === 'light') {
    // 浅色基底 + 任意主题强调色（明亮浅色，适合白天 / 经典浅色观感）
    return {
      accent: a, accent2: hsl(h, 85, 74), 'accent-dim': `hsla(${h}, 70%, 60%, 0.16)`,
      bg0: '#f4f7fb', bg1: '#ffffff', bg2: '#eef2f7', panel: '#ffffff', panel2: '#eef2f7',
      card: '#ffffff', card2: '#e8edf4', border: '#dbe3ee', border2: '#c9d4e2',
      text: '#0f172a', text2: '#334155', text3: '#64748b',
      'brand-blue-mid': '#3b82f6', 'brand-blue-deep': '#1d4ed8', 'brand-blue-700': '#17437d', 'brand-blue-200': '#bfdbfe',
    };
  }
  const pal = paletteFromAccent(a, h);
  if (accent) { pal.accent = accent; pal['accent-dim'] = accent + '24'; }
  return pal;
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

  // 毛玻璃令牌：跟随明暗主题（深色用暗色玻璃，浅色用白色玻璃）
  R.setProperty('--glass-bg', dark ? 'rgba(20,22,28,0.55)' : 'rgba(255,255,255,0.62)');
  R.setProperty('--glass-bg-strong', dark ? 'rgba(18,20,26,0.72)' : 'rgba(255,255,255,0.78)');
  R.setProperty('--glass-bg-soft', dark ? 'rgba(30,32,38,0.42)' : 'rgba(255,255,255,0.45)');
  R.setProperty('--glass-dark', dark ? 'rgba(0,0,0,0.55)' : 'rgba(14,16,22,0.68)');
  R.setProperty('--glass-blur', 'blur(18px) saturate(1.6)');
  R.setProperty('--btn-bg', dark ? '#ffffff' : '#0a0a0a');
  R.setProperty('--btn-fg', dark ? '#0a0a0a' : '#ffffff');

  // 强调色族
  R.setProperty('--accent', pal.accent);
  R.setProperty('--accent2', pal.accent2);
  R.setProperty('--accent-dim', pal['accent-dim']);
  R.setProperty('--brand-blue', pal.accent);
  R.setProperty('--brand-blue-mid', pal['brand-blue-mid']);
  R.setProperty('--brand-blue-deep', pal['brand-blue-deep']);
  R.setProperty('--brand-blue-700', pal['brand-blue-700']);
  R.setProperty('--brand-blue-200', pal['brand-blue-200']);
  // 品牌层（brand.css）原先只会用蓝宝石色；这里把它接到主题色上，
  // 否则切到晨曦橙/苔藓绿/玫瑰粉时，页签和主按钮仍然是蓝色。
  const onAccent = onAccentColor(pal.accent);
  R.setProperty('--accent-sapphire', pal.accent);
  R.setProperty('--accent-sapphire-bright', pal.accent2);
  R.setProperty('--accent-sky', pal.accent2);
  R.setProperty('--accent-sea', pal['brand-blue-deep']);
  R.setProperty('--accent-sapphire-bright', pal.accent2);
  R.setProperty('--on-sapphire', onAccent);
  R.setProperty('--on-accent', onAccent);
  // 播放条/底栏的文字必须跟 footer 底色走（浅色主题底栏是白底，不能再用白字）
  R.setProperty('--on-footer', onAccentColor(pal.bg1));

  // 工作站语义令牌（网格 / 走带 / 车道 / 轨道色板）——随明暗基底切换
  const ws = dark ? {
    grid: 'rgba(255,255,255,0.06)', 'grid-strong': 'rgba(255,255,255,0.13)',
    'grid-bar': 'rgba(255,255,255,0.26)', 'row-alt': 'rgba(255,255,255,0.035)',
    'row-line': 'rgba(255,255,255,0.05)', 'playhead': '#ff7a52',
    'playhead-soft': 'rgba(255,122,82,0.18)', 'sel': '#ff7a52',
    'sel-soft': 'rgba(255,122,82,0.16)', 'tint': 'rgba(120,170,255,0.10)',
    'tint-strong': 'rgba(120,170,255,0.22)',
    'lane-line': 'rgba(255,255,255,0.10)', curve: '#6ea8ff',
    'note-l': '64%', 'ks-bg': 'rgba(251,191,36,0.18)', 'ks-fg': '#fbbf24', cc: '#e3b341',
    'wave-bg': 'rgba(110,168,255,0.07)', 'wave-bar': 'rgba(110,168,255,0.35)',
    'note-fill': '#8b83f0', 'note-edge': 'rgba(0,0,0,0.42)',
  } : {
    grid: 'rgba(15,23,42,0.08)', 'grid-strong': 'rgba(15,23,42,0.16)',
    'grid-bar': 'rgba(15,23,42,0.28)', 'row-alt': 'rgba(15,23,42,0.035)',
    'row-line': 'rgba(15,23,42,0.06)', 'playhead': '#ff5530',
    'playhead-soft': 'rgba(255,85,48,0.16)', 'sel': '#ff5530',
    'sel-soft': 'rgba(255,85,48,0.14)', 'tint': 'rgba(20,86,240,0.06)',
    'tint-strong': 'rgba(20,86,240,0.20)',
    'lane-line': 'rgba(15,23,42,0.10)', curve: '#4f8ef7',
    'note-l': '52%', 'ks-bg': 'rgba(245,158,11,0.18)', 'ks-fg': '#b45309', cc: '#d4a017',
    'wave-bg': 'rgba(20,86,240,0.05)', 'wave-bar': 'rgba(20,86,240,0.35)',
    'note-fill': '#8b83f0', 'note-edge': 'rgba(23,23,23,0.25)',
  };
  R.setProperty('--loop-region', dark ? 'rgba(110,168,255,0.14)' : 'rgba(79,142,247,0.13)');
  for (const k in ws) R.setProperty('--' + k, ws[k]);

  // 轨道色板：深底提亮、浅底加深，保证与背景的对比度
  const tracks = dark
    ? ['#5b9cf8', '#2dd4bf', '#4ade80', '#fbbf24', '#f87171', '#c084fc', '#22d3ee', '#f472b6']
    : ['#3b82f6', '#14b8a6', '#22c55e', '#f59e0b', '#ef4444', '#a855f7', '#06b6d4', '#ec4899'];
  themeTracks = tracks;
  writeTrackColors(R);
  R.setProperty('--vel-low', tracks[0]);
  R.setProperty('--vel-mid', tracks[2]);
  R.setProperty('--vel-high', tracks[3]);

  /* ---------- 设计 token 层（M2）----------
     ★ 为什么由这里发布，而不是写在 styles/tokens.css 里：
     本函数是深/浅色的**唯一来源**（它写的是 documentElement 的内联样式，
     优先级高于任何样式表）。tokens.css 里的同名字面值只是"JS 起来之前"的首屏兜底。
     组件从此只写 var(--t-err) 这类语义名，深浅两档自动正确 ——
     这就是那 288 处硬编码色值的归宿。 */
  const tokens = {
    // 底色/描边/文字：直接复用调色板，避免长出第二套取值
    't-stage': pal.bg0, 't-panel': pal.panel, 't-raised': pal.card, 't-sunken': pal.bg2,
    't-line': pal.border, 't-line-strong': pal.border2,
    't-text': pal.text, 't-text-soft': pal.text2, 't-text-dim': pal.text3,
    // 压在饱和强调色上的文字：按强调色亮度选黑/白，兼容金色、绿色等浅强调色
    'on-accent': onAccentColor(pal.accent),
    // 语义色：浅色档必须压深 —— 白底上 #ff6b6b 只有 2.6:1，正文可读性不达标
    't-ok': dark ? '#3ecf8e' : '#0f7a4a',
    't-warn': dark ? '#ffb340' : '#8a5a00',
    't-err': dark ? '#ff6b6b' : '#c0392b',
    't-info': dark ? '#5ac8fa' : '#0b6f9c',
    // 抬升：深底重阴影（贴地），浅底轻阴影（不压脏白卡片）
    'sh-1': dark ? '0 1px 2px rgba(0,0,0,.28)' : '0 1px 2px rgba(16,24,40,.05)',
    'sh-2': dark ? '0 12px 32px rgba(0,0,0,.42)' : '0 12px 32px rgba(16,24,40,.10)',
    'sh-3': dark ? '0 24px 64px rgba(0,0,0,.55)' : '0 24px 48px rgba(16,24,40,.14)',
  };
  // 七元素数据色：与 --track-* 同一套语义（图表 / 分类 / 可视化共用）；浅底加深保对比
  const dataColors = dark
    ? ['#ff5530', '#ffb340', '#ffe066', '#3ecf8e', '#5ac8fa', '#7c6cff', '#ea5ec1']
    : ['#c53a12', '#a15c00', '#8a6100', '#0f7a4a', '#0b6f9c', '#5138d6', '#b02a86'];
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

/* 读取界面明暗模式（默认深色，不抢先覆盖旧版设置）：'light' | 'dark' | 'auto'
   ★ 这里曾经只认 'dark'，别的值一律返回 'light' —— 于是「跟随系统」存进去以后：
     ① 下面的系统偏好监听器（onPref）拿到的永远是 'light'，系统切深色时直接 return，
        设置页里那个"系统变了会自动跟上"的承诺根本没生效；
     ② 设置面板打开时 form.mode 被写成 'light'，用户选的「跟随系统」看着就变成了「浅色」，
        再保存一次就真的被覆盖掉。
     现在原样返回 'auto'，由 resolveMode() 在应用主题时落地成实际明暗。 */
export function loadMode() {
  try {
    const m = localStorage.getItem(LS_MODE);
    return (m === 'light' || m === 'auto') ? m : 'dark';
  } catch (e) { return 'dark'; }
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
