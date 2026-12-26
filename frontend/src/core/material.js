// 全局界面材质：默认 / 玻璃 / 亚克力 / 云母 / 磨砂 / 天鹅绒
// 材质预设只定义一次。顶栏、侧栏、卡片等使用同一个滤镜变量，壁纸独立调整。
import { shallowRef } from 'vue';
export const MATERIALS = [
  { id: 'default', label: '默认' },
  { id: 'glass', label: '玻璃' },
  { id: 'acrylic', label: '亚克力' },
  { id: 'mica', label: '云母' },
  { id: 'frosted', label: '磨砂' },
  { id: 'velvet', label: '天鹅绒' },
];
const IDS = MATERIALS.map((m) => m.id);
const OPACITY_KEY = 'fufumidi_material_opacity';
const BLUR_KEY = 'fufumidi_material_blur';
// 每种材质的默认模糊；用户拖动后由 localStorage 覆盖。
export const MATERIAL_BLUR_DEFAULT = {
  default: 24, glass: 18, acrylic: 24, mica: 8, frosted: 14, velvet: 0,
};
const MATERIAL_OPACITY = { default: 62, glass: 54, acrylic: 72, mica: 82, frosted: 78, velvet: 90 };
export const defaultMaterialOpacity = id => MATERIAL_OPACITY[normalizeMaterial(id)];
function bounded(n,min,max,fallback) {
  if(n==null||n===''||!Number.isFinite(Number(n)))return fallback;
  return Math.max(min, Math.min(max, Math.round(Number(n))));
}
export function loadMaterialOpacity() {
  try {return bounded(localStorage.getItem(OPACITY_KEY), 0, 100, null);}
  catch {return null;}
}
export function setMaterialOpacity(value) {
  const n=bounded(value,0,100,null);
  try {if(n===null)localStorage.removeItem(OPACITY_KEY);else localStorage.setItem(OPACITY_KEY,String(n));}
  catch { /* The current preview still works without persistent storage. */ }
  if(typeof document!=='undefined')applyOpacity(n);
}
function applyOpacity(n) {
  const el=document.documentElement;
  el.style.setProperty('--mat-opacity',(n??defaultMaterialOpacity(el.dataset.material))+'%');
}
// Native pictures, movies and Wallpaper Engine share these controls. Dimming
// targets only the wallpaper pixels, leaving the app and visualization intact.
// Preserve 7.7.0 Frost (22 px on the wallpaper, 24 px on chrome) only
// when neither layer has an explicit selection. Never mistake saved zero for absence.
export function wallpaperBlurFor(settings={}, userBlur=materialBlurSetting.value) {
  const fallback = normalizeMaterial(settings?.ui_material)==='default' && userBlur==null ? 22 : 0;
  return bounded(settings?.wallpaper_blur,0,24,fallback);
}
export function wallpaperFilter(blur,dim) {
  const b=bounded(blur,0,24,0), d=bounded(dim,0,80,18);
  return [b?'blur('+b+'px)':'',d?'brightness('+(100-d)+'%)':''].filter(Boolean).join(' ')||'none';
}
export function normalizeMaterial(v) { return IDS.includes(String(v || '')) ? String(v) : 'default'; }
export function defaultMaterialBlur(id) { return MATERIAL_BLUR_DEFAULT[normalizeMaterial(id)] ?? 0; }
export function loadMaterialBlur() {
  try {
    const raw = localStorage.getItem(BLUR_KEY);
    if (raw === null || raw === '') return null;
    const n = Number(raw);
    return Number.isFinite(n) ? Math.max(0, Math.min(40, Math.round(n))) : null;
  } catch (e) { return null; }
}
export const materialBlurSetting=shallowRef(loadMaterialBlur());
export function saveMaterialBlur(v) {
  materialBlurSetting.value=bounded(v,0,40,null);
  try {
    if (v === null || v === undefined) localStorage.removeItem(BLUR_KEY);
    else localStorage.setItem(BLUR_KEY, String(Math.max(0, Math.min(40, Math.round(Number(v) || 0)))));
  } catch (e) {}
}
export function applyMaterialBlur(v) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const n=bounded(v,0,40,defaultMaterialBlur(root.dataset.material));
  root.style.setProperty('--mat-blur','blur('+n+'px)');
  // none also avoids unnecessary compositor layers on older GPUs.
  root.style.setProperty('--mat-filter',n?'var(--mat-blur) var(--mat-sat, saturate(1))':'none');
}
export function applyMaterial(v, settings={}) {
  if (typeof document === 'undefined') return 'default';
  const id = normalizeMaterial(v);
  const root=document.documentElement;
  root.dataset.material=id;
  // Persisted application settings win over the per-profile legacy cache.
  // Preserve explicit null (reset) and numeric zero independently.
  const blur=settings.ui_material_blur===undefined?loadMaterialBlur():bounded(settings.ui_material_blur,0,40,null);
  const opacity=settings.ui_material_opacity===undefined?loadMaterialOpacity():bounded(settings.ui_material_opacity,0,100,null);
  materialBlurSetting.value=blur;
  applyMaterialBlur(blur);
  applyOpacity(opacity);
  return id;
}
