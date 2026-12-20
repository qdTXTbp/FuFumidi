import { THEMES,loadCustomHue,loadTheme,saveTheme } from './theme.js';
import { FONT_SIZES,DENSITIES,UI_SCALE_MIN,UI_SCALE_MAX,MOTION_SPEEDS,RADIUS_MIN,RADIUS_MAX,
  applyDisplayPrefs,loadDisplayPrefs,clampScale } from './display.js';

import { PALETTES, setActiveTrackColors } from './palette.js';
export { PALETTES, activeTrackColors } from './palette.js';

const PREVIOUS = 'fufumidi_appearance_previous_v1';
const EXTRAS = 'fufumidi_appearance_extras_v1';
const FORMAT = 'fufumidi-appearance/v1';
export const FONTS = {
  default:'',
  system:'system-ui, "Microsoft YaHei", sans-serif',
  reading:'"Noto Serif CJK SC", "Source Han Serif SC", "SimSun", serif',
  studio:'"Cascadia Mono", "Consolas", "Microsoft YaHei", monospace',
};
export const PRESETS = {
  standard:{format:FORMAT,theme:'fufu',mode:'light',accent:'',hue:213,font:'default',size:'standard',density:'comfortable',
    scale:1,radius:10,speed:1,reduce:false,colors:[]},
  studio:{theme:'studio',mode:'dark',font:'studio',density:'compact',radius:5,speed:.6,colors:PALETTES.vivid},
  reading:{theme:'light',font:'reading',size:'large',density:'relaxed',reduce:true,colors:PALETTES.muted},
  accessible:{theme:'hc',mode:'dark',font:'system',size:'xlarge',density:'relaxed',reduce:true,colors:PALETTES.distinct},
};
const color = x => typeof x==='string' && /^#[0-9a-f]{6}$/i.test(x);
const between = (v,a,b) => Number.isFinite(v) && v>=a && v<=b;
const named = (catalog, key) => typeof key === 'string' && Object.hasOwn(catalog, key);
const validColors = a => Array.isArray(a) && (a.length===0 || a.length===8 && a.every(color));

export function parseAppearance(raw) {
  const x = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!x || x.format!==FORMAT || !Object.keys(x).every(k=>Object.hasOwn(PRESETS.standard,k)) ||
      !(THEMES.some(th=>th.id===x.theme) || x.theme==='custom' && color(x.accent)) ||
      !['light','dark','auto'].includes(x.mode) || (x.accent!=='' && !color(x.accent)) ||
      !between(x.hue,0,360) || !named(FONTS,x.font) || !named(FONT_SIZES,x.size) ||
      !DENSITIES.includes(x.density) || !between(x.scale,UI_SCALE_MIN,UI_SCALE_MAX) ||
      !Number.isInteger(x.radius) || !between(x.radius,RADIUS_MIN,RADIUS_MAX) ||
      !MOTION_SPEEDS.includes(x.speed) || typeof x.reduce!=='boolean' || !validColors(x.colors))
    throw new Error('invalid profile');
  return {...x,scale:clampScale(x.scale),hue:Math.round(x.hue),colors:x.colors.slice()};
}

export function loadPreviousAppearance() {
  try { return parseAppearance(localStorage.getItem(PREVIOUS)); }
  catch { return null; }
}

export function loadExtras() {
  try {
    const x = JSON.parse(localStorage.getItem(EXTRAS) || 'null');
    if (x && named(FONTS,x.font) && validColors(x.colors)) return {font:x.font,colors:x.colors};
  } catch { /* Legacy installations have no extra profile. */ }
  return {font:'default',colors:[]};
}
export function applyExtras(x=loadExtras()) {
  setActiveTrackColors(x.colors);
  const root = document.documentElement;
  root.dataset.fontProfile=x.font;
  for (const key of ['--font','--font-ui']) {
    if (x.font==='default') root.style.removeProperty(key);
    else root.style.setProperty(key,FONTS[x.font]);
  }
  window.dispatchEvent(new CustomEvent('fufu:appearance'));
}
export function snapshotAppearance() {
  const th = loadTheme(), dp = loadDisplayPrefs();
  return {...PRESETS.standard,...loadExtras(),theme:th.name,mode:th.mode,accent:th.accent,hue:loadCustomHue(),
    size:dp.font_size || 'standard',density:dp.density || 'comfortable',scale:dp.ui_scale || 1,
    radius:dp.radius ?? 10,speed:dp.motion_speed || 1,reduce:document.documentElement.classList.contains('reduce-motion')};
}
export function applyAppearance(input) {
  const x = parseAppearance(input);
  // 所有旧键一起写成功后再更新页面，避免空间不足时出现半套外观。
  const patch = {
    [EXTRAS]:JSON.stringify({font:x.font,colors:x.colors}),
    fufumidi_reduce_motion:x.reduce?'1':'0',
    fufumidi_theme:x.theme, fufumidi_mode:x.mode, fufumidi_accent:x.accent || null,
    fufumidi_font:x.size, fufumidi_density:x.density, fufumidi_ui_scale:String(x.scale),
    fufumidi_motion_speed:String(x.speed), fufumidi_ui_radius:String(x.radius),
  };
  if (x.theme==='custom') patch.fufumidi_custom_hue = String(x.hue);
  // 只保留一次有效变更；再次点击应用时不覆盖可恢复的快照。
  let before;
  try { before = parseAppearance(snapshotAppearance()); } catch { /* 旧值损坏时仍允许应用新预设 */ }
  if (before && Object.keys(PRESETS.standard).some(k =>
    (k!=='hue' || x.theme==='custom') && JSON.stringify(before[k])!==JSON.stringify(x[k])
  )) patch[PREVIOUS] = JSON.stringify(before);
  const changes = [];
  const write = (key, value) => value===null ? localStorage.removeItem(key) : localStorage.setItem(key,value);
  try {
    for (const [key, value] of Object.entries(patch)) {
      const old = localStorage.getItem(key);
      if (old===value) continue;
      write(key,value);
      changes.push([key,old]);
    }
  } catch (error) {
    for (const [key,old] of changes.reverse()) {
      try { write(key,old); } catch { /* 尽量恢复其余键 */ }
    }
    throw error;
  }
  document.documentElement.classList.toggle('reduce-motion',x.reduce);
  saveTheme(x.theme,x.accent,x.mode);
  applyDisplayPrefs({font_size:x.size,density:x.density,ui_scale:x.scale,radius:x.radius,motion_speed:x.speed});
  applyExtras(x);
  return x;
}
