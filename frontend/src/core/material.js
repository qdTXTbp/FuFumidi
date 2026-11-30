// 全局界面材质：默认 / 玻璃 / 亚克力 / 云母 / 磨砂 / 天鹅绒
// 只负责把 data-material 挂到 <html>，具体视觉在 styles.css 的 material 段里。
export const MATERIALS = [
  { id: 'default', label: '默认' },
  { id: 'glass', label: '玻璃' },
  { id: 'acrylic', label: '亚克力' },
  { id: 'mica', label: '云母' },
  { id: 'frosted', label: '磨砂' },
  { id: 'velvet', label: '天鹅绒' },
];
const IDS = MATERIALS.map((m) => m.id);
const BLUR_KEY = 'fufumidi_material_blur';
// 每种材质的默认模糊；用户拖动后由 localStorage 覆盖。
export const MATERIAL_BLUR_DEFAULT = {
  default: 0, glass: 18, acrylic: 24, mica: 8, frosted: 14, velvet: 0,
};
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
export function saveMaterialBlur(v) {
  try {
    if (v === null || v === undefined) localStorage.removeItem(BLUR_KEY);
    else localStorage.setItem(BLUR_KEY, String(Math.max(0, Math.min(40, Math.round(Number(v) || 0)))));
  } catch (e) {}
}
/** 覆盖材质 CSS 里的 --mat-blur；null 表示回到当前材质的默认值 */
export function applyMaterialBlur(v) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (v === null || v === undefined) {
    root.style.removeProperty('--mat-blur');
    return;
  }
  const n = Math.max(0, Math.min(40, Math.round(Number(v) || 0)));
  root.style.setProperty('--mat-blur', 'blur(' + n + 'px)');
}
export function applyMaterial(v) {
  if (typeof document === 'undefined') return 'default';
  const id = normalizeMaterial(v);
  try { document.documentElement.dataset.material = id; } catch (e) {}
  applyMaterialBlur(loadMaterialBlur());
  return id;
}
