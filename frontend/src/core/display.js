// ============================================================
// 外观三件：界面字号 / 界面密度 / 全局 UI 缩放（M9）
// ============================================================
// 为什么单独一个模块：这三件在**两个地方**都要生效 ——
//   ① App.vue 启动时（防闪烁：先按 localStorage 应用，settings 只兜底）
//   ② 设置面板里改一下要**立即**看到（onFontSize / onDensity / onUiScale）。
// 以前两处各写一份（各带一套自己的取值校验），于是脏数据在一处被夹紧、在另一处原样
// 透传给 CSS —— 界面看起来就是「改了没反应」。现在取值域只在这里定义一次。

import { applyMotionSpeedVars } from './motion.js';

/** 密度三档：紧凑 / 舒适（默认）/ 宽松。CSS 见 styles.css 的 body[data-density] 段。 */
export const DENSITIES = ['compact', 'comfortable', 'relaxed'];
/** 界面字号三档（空串 = 用样式表默认） */
export const FONT_SIZES = { standard: '', large: '15px', xlarge: '17px' };
export const UI_SCALE_MIN = 0.9;
export const UI_SCALE_MAX = 1.3;
export const UI_SCALE_STEP = 0.05;


/* 界面圆角：0–24px，默认 14（对齐参考站 small 10 / medium 14 / large 20）；按 medium 派生 small / large，统一覆盖设计 token */
export const RADIUS_MIN = 0;
export const RADIUS_MAX = 24;
export const RADIUS_DEFAULT = 14;
export function clampRadius(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return RADIUS_DEFAULT;
  return Math.min(RADIUS_MAX, Math.max(RADIUS_MIN, Math.round(n)));
}
export function applyRadius(v) {
  if (typeof document === 'undefined') return clampRadius(v);
  const md = clampRadius(v);
  const sm = Math.max(0, Math.round(md * 0.71));   // 14 → 10
  const xs = Math.max(0, Math.round(md * 0.43));   // 14 → 6
  const lg = Math.max(0, Math.round(md * 1.43));   // 14 → 20
  const R = document.documentElement.style;
  R.setProperty('--r-xs', xs + 'px');
  R.setProperty('--r-sm', sm + 'px');
  R.setProperty('--r-md', md + 'px');
  R.setProperty('--r-lg', lg + 'px');
  try { document.documentElement.dataset.uiRadius = String(md); } catch (e) {}
  return md;
}
/** 界面字体三档（2026-12 排版 2.0）：
 *  mix  混搭（默认）—— 标题/数字/技术标签 Mochi Mono + 西文 DM Sans + 中文思源黑体
 *  mono 全局等宽 —— 整个界面都用 Mochi Mono（装上完整版时直接用本机字集）
 *  sans 纯无衬线 —— 标题回到 DM Sans、数字回到 JetBrains Mono（参考站原味）
 *  映射写在 styles/tokens.css 的 html[data-font=…] 段，这里只负责把模式写到 <html> 并持久化。 */
export const FONT_FACES = ['mix', 'mono', 'sans'];
export function normalizeFontFace(v) {
  return FONT_FACES.indexOf(v) >= 0 ? v : 'mix';
}
export function applyFontFace(v) {
  const face = normalizeFontFace(v);
  if (typeof document !== 'undefined') {
    try { document.documentElement.dataset.font = face; } catch (e) { /* 忽略 */ }
  }
  return face;
}
export function loadFontFace() {
  try { return normalizeFontFace(localStorage.getItem('fufumidi_font_face') || 'mix'); } catch (e) { return 'mix'; }
}
export function saveFontFace(v) { try { localStorage.setItem('fufumidi_font_face', normalizeFontFace(v)); } catch (e) {} }

/* 动效速度：0.6x / 1x / 1.4x；只改时长，不改曲线。
   2026-12-26：旧实现写死 0.14s/0.22s/0.32s，会在启动时把 motion.js 的弹簧推导时长整组盖掉
   （实测 --motion-fast 从 417ms 退回 140ms）。现在统一交给 motion.js 按倍率重算全部弹簧时长。 */
export const MOTION_SPEEDS = [0.6, 1, 1.4];
export function normalizeMotionSpeed(v) {
  const n = Number(v);
  return MOTION_SPEEDS.includes(n) ? n : 1;
}
export function applyMotionSpeed(v) {
  if (typeof document === 'undefined') return normalizeMotionSpeed(v);
  const speed = normalizeMotionSpeed(v);
  applyMotionSpeedVars(document.documentElement, speed);
  try { document.documentElement.dataset.motionSpeed = String(speed); } catch (e) {}
  return speed;
}

export function normalizeDensity(v) {
  return DENSITIES.indexOf(v) >= 0 ? v : 'comfortable';
}
export function normalizeFont(v) {
  return Object.prototype.hasOwnProperty.call(FONT_SIZES, v) ? v : 'standard';
}
/** 缩放夹到 0.9~1.3 并对齐到 5% 档（滑杆本来就是 0.05 步进，这里防的是脏值 / 手改 localStorage） */
export function clampScale(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return 1;
  const snapped = Math.round(n / UI_SCALE_STEP) * UI_SCALE_STEP;
  return Math.min(UI_SCALE_MAX, Math.max(UI_SCALE_MIN, Math.round(snapped * 100) / 100));
}

/**
 * 全局 UI 缩放：走 Electron 的 webFrame 缩放因子，而不是 CSS transform。
 *   transform: scale() 只改画面不改排版（元素会互相压住），而且画布会糊；
 *   缩放因子是真重排，devicePixelRatio 跟着变，画布的 devicePixel 尺寸自动跟上（依旧清晰）。
 * 浏览器里跑（没有桥）时退回 CSS zoom —— 它在 Chromium 里同样是重排级缩放。
 */
export function applyUiScale(v) {
  const s = clampScale(v);
  if (typeof document === 'undefined') return s;
  const b = (typeof window !== 'undefined') ? window.fuBridge : null;
  if (b && typeof b.setZoomFactor === 'function') {
    try { b.setZoomFactor(s); } catch (e) { /* 桥在但调用失败：dataset 仍可查 */ }
  } else {
    try { document.documentElement.style.zoom = String(s); } catch (e) { /* 忽略 */ }
  }
  // 验收/调试可读：当前生效的缩放（真实缩放因子在 fuBridge.getZoomFactor 里）
  try { document.documentElement.dataset.uiScale = String(s); } catch (e) { /* 忽略 */ }
  return s;
}

/** 启动时应用三件（settings 只兜底，localStorage 优先） */
export function applyDisplayPrefs(s) {
  if (typeof document === 'undefined') return;
  const src = s || {};
  document.body.style.fontSize = FONT_SIZES[normalizeFont(src.font_size)] || '';
  document.body.dataset.density = normalizeDensity(src.density);
  applyUiScale(src.ui_scale == null ? 1 : src.ui_scale);
  applyRadius(src.radius == null ? loadRadius() : src.radius);
  applyMotionSpeed(src.motion_speed == null ? loadMotionSpeed() : src.motion_speed);
  applyFontFace(src.font_face == null ? loadFontFace() : src.font_face);
}

/* ---------------- 持久化（localStorage 优先 + settings 兜底，与主题同一套约定） ---------------- */
/** 读三件设置：**没存过就是 null**（让调用方有机会回落到 settings），不要在这里编默认值 ——
    否则"设置里存过、localStorage 没有"的机器上，这里的默认值会把 settings 里的值盖掉。 */
export function loadDisplayPrefs() {
  const out = { font_size: null, density: null, ui_scale: null, radius: null, motion_speed: null };
  try {
    const f = localStorage.getItem('fufumidi_font');
    const d = localStorage.getItem('fufumidi_density');
    const u = localStorage.getItem('fufumidi_ui_scale');
    const rad = localStorage.getItem('fufumidi_ui_radius');
    const mot = localStorage.getItem('fufumidi_motion_speed');
    if (f) out.font_size = normalizeFont(f);
    if (d) out.density = normalizeDensity(d);
    if (u) out.ui_scale = clampScale(u);
    if (rad !== null && rad !== '') out.radius = clampRadius(rad);
    if (mot !== null && mot !== '') out.motion_speed = normalizeMotionSpeed(mot);
  } catch (e) { /* 隐私模式等，忽略 */ }
  return out;
}
export function loadRadius() {
  try { const v = localStorage.getItem('fufumidi_ui_radius'); return v === null || v === '' ? RADIUS_DEFAULT : clampRadius(v); } catch (e) { return RADIUS_DEFAULT; }
}
export function loadMotionSpeed() {
  try { const v = localStorage.getItem('fufumidi_motion_speed'); return v === null || v === '' ? 1 : normalizeMotionSpeed(v); } catch (e) { return 1; }
}
export function saveFontSize(v) { try { localStorage.setItem('fufumidi_font', normalizeFont(v)); } catch (e) {} }
export function saveDensity(v) { try { localStorage.setItem('fufumidi_density', normalizeDensity(v)); } catch (e) {} }
export function saveUiScale(v) { try { localStorage.setItem('fufumidi_ui_scale', String(clampScale(v))); } catch (e) {} }

export function saveRadius(v) { try { localStorage.setItem('fufumidi_ui_radius', String(clampRadius(v))); } catch (e) {} }
export function saveMotionSpeed(v) { try { localStorage.setItem('fufumidi_motion_speed', String(normalizeMotionSpeed(v))); } catch (e) {} }
