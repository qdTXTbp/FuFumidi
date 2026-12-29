<script setup>
// 统一外观抽屉（2026-10-22）：主题 / 明暗模式 / 壁纸 / 减弱动态，一处改完即时预览。
// 保留原有主题库与壁纸库入口，不替换旧数据与键名。
import { computed, nextTick, onMounted, onBeforeUnmount, ref, watch } from 'vue';
import Icon from './Icon.vue';
import { useAppStore } from '../stores/app';
import { useSettingsStore } from '../stores/settings';
import { useVizBgStore } from '../stores/vizbg';
import { t } from '../core/i18n.js';
import { MATERIALS, defaultMaterialOpacity, loadMaterialOpacity, setMaterialOpacity, wallpaperBlurFor, wallpaperFilter, applyMaterialBlur, defaultMaterialBlur, loadMaterialBlur, saveMaterialBlur } from '../core/material.js';
import { THEMES, themeById, saveTheme, loadTheme, loadMode, setMode } from '../core/theme.js';
import WallpaperLibrary from './WallpaperLibrary.vue';
import AppearanceProfiles from './AppearanceProfiles.vue';
import WallpaperEnginePanel from './WallpaperEnginePanel.vue';
import { applyDisplayPrefs, loadDisplayPrefs, saveFontSize, saveDensity, saveUiScale, UI_SCALE_MIN, UI_SCALE_MAX, UI_SCALE_STEP, RADIUS_MIN, RADIUS_MAX, RADIUS_DEFAULT, applyRadius, saveRadius, applyMotionSpeed, saveMotionSpeed, loadFontFace, applyFontFace, saveFontFace } from '../core/display.js';
import { setLang, getLang } from '../core/i18n.js';

const app = useAppStore();
const state = app;
const settingsStore = useSettingsStore();
const vizBg = useVizBgStore();
const vbg = vizBg.bg;
const wpApplyTarget = ref('app'); // app | viz
const tab = ref('theme');
const tabList = ref(null);
const panel = ref(null);
const tabs = [
  { id: 'theme', icon: 'palette', label: '主题' },
  { id: 'wallpaper', icon: 'wallpaper', label: '壁纸' },
  { id: 'display', icon: 'sliders', label: '显示' },
  { id: 'profiles', icon: 'layers', label: '预设' },
];
function tabKey(e, index) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
  e.preventDefault();
  e.stopPropagation();
  const count = tabs.length;
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? count - 1
    : (index + (e.key === 'ArrowRight' ? 1 : -1) + count) % count;
  tab.value = tabs[next].id;
  nextTick(() => tabList.value?.querySelector('[aria-selected="true"]')?.focus());
}
watch(tab, () => { if (panel.value) panel.value.scrollTop = 0; });
const material = computed(() => String((settingsStore.settings && settingsStore.settings.ui_material) || 'default'));
let pendingPatch={}, flushTimer;
function persistSliders(patch){
  settingsStore.setLocal(patch);
  Object.assign(pendingPatch,patch);
  clearTimeout(flushTimer);
  flushTimer=setTimeout(flushSliders,115);
}
function flushSliders(){
  clearTimeout(flushTimer);
  if(!Object.keys(pendingPatch).length)return;
  const patch=pendingPatch;pendingPatch={};
  void saveWp(patch);
}
onBeforeUnmount(flushSliders);
const materialOpacity=ref(settingsStore.settings.ui_material_opacity===undefined?loadMaterialOpacity():settingsStore.settings.ui_material_opacity);
const materialOpacityValue=computed(()=>materialOpacity.value??defaultMaterialOpacity(material.value));
function setOpacity(value){
  materialOpacity.value=value==null?null:Number(value);
  setMaterialOpacity(materialOpacity.value);
  persistSliders({ui_material_opacity:materialOpacity.value});
}
function sharpen(){
  setMaterialBlur(0);
  persistSliders({wallpaper_blur:0});
}
const materialBlur = ref(settingsStore.settings.ui_material_blur===undefined?loadMaterialBlur():settingsStore.settings.ui_material_blur);
const materialBlurValue = computed(() => (materialBlur.value === null ? defaultMaterialBlur(material.value) : materialBlur.value));
function setMaterialBlur(v) {
  const n = Math.max(0, Math.min(40, Math.round(Number(v) || 0)));
  materialBlur.value = n;
  applyMaterialBlur(n);
  saveMaterialBlur(n);
  persistSliders({ui_material_blur:n});
}
function resetMaterialBlur() {
  materialBlur.value = null;
  applyMaterialBlur(null);
  saveMaterialBlur(null);
  persistSliders({ui_material_blur:null});
  setOpacity(null);
}
function setMaterial(id) {
  void saveWp({ui_material:id});
}
const wpSource = ref('local');         // local | library | we
const bridge = window.fuBridge;

const mode = ref(loadMode());
const theme = ref(loadTheme().name);
const FEATURED = ['fufu', 'night', 'gold', 'light'];
const featured = computed(() => FEATURED.map((id) => themeById(id)));
const currentName = computed(() => themeById(theme.value).name);
const cfg = computed(() => settingsStore.settings || {});
const weActive=computed(()=>cfg.value.wallpaper_provider==='wallpaper-engine'&&!!cfg.value.wallpaper_we_id);
const hasWallpaper = computed(() => !!(cfg.value.wallpaper_enabled && (cfg.value.custom_wallpaper||weActive.value)));
const isVizTarget = computed(() => wpApplyTarget.value === 'viz');
const vizActive = computed(() => vbg.mode !== 'theme');

const isImage = computed(() => cfg.value.wallpaper_kind === 'image' || /\.(jpg|jpeg|png|webp|avif|gif)$/i.test(String(cfg.value.custom_wallpaper || '')));
const previewUrl = computed(() => fileUrl(cfg.value.custom_wallpaper));
async function setDesktopWallpaper() {
  const p = cfg.value.custom_wallpaper || '';
  if (!p || !window.fuBridge || !window.fuBridge.wallpaper) { app.toast(t('当前壁纸不能设为桌面'), 'warn'); return; }
  const r = await window.fuBridge.wallpaper.setDesktop(p);
  app.toast(r && r.ok ? t('已设为桌面壁纸') : t('设为桌面壁纸失败：') + ((r && r.error) || ''), r && r.ok ? 'ok' : 'warn');
}
const wpName = computed(() => (cfg.value.custom_wallpaper || '').replace(/^.*[\\/]/, '') || t('未选择壁纸'));
const dim = computed({ get: () => Number(cfg.value.wallpaper_dim ?? 18), set: (v) => persistSliders({ wallpaper_dim: Number(v) }) });
const blur = computed({ get: () => wallpaperBlurFor(cfg.value), set: (v) => persistSliders({ wallpaper_blur: Number(v) }) });
const fit = computed(() => cfg.value.wallpaper_fit || 'cover');
const reduceMotion = ref(false);
const accent = ref(loadTheme().accent || '');
const lang = ref(getLang());
const dp0 = loadDisplayPrefs();
const fontSize = ref(dp0.font_size || 'standard');
const density = ref(dp0.density || 'comfortable');
const uiScale = ref(dp0.ui_scale || 1);
const radius = ref(dp0.radius == null ? RADIUS_DEFAULT : dp0.radius);
const motionSpeed = ref(dp0.motion_speed == null ? 1 : dp0.motion_speed);
const fontFace = ref(loadFontFace());
function setRadius(v) { radius.value = Number(v); applyRadius(radius.value); saveRadius(radius.value); }
function setMotionSpeed(v) { motionSpeed.value = Number(v); applyMotionSpeed(motionSpeed.value); saveMotionSpeed(motionSpeed.value); }
function setFontFace(v) { fontFace.value = applyFontFace(v); saveFontFace(fontFace.value); }
function chooseAccent() { theme.value = loadTheme().name; saveTheme(theme.value, accent.value, mode.value); }
function resetAccent() { accent.value = ''; theme.value = loadTheme().name; saveTheme(theme.value, '', mode.value); }
function setFont(v) { fontSize.value = v; saveFontSize(v); applyDisplayPrefs({ font_size: v, density: density.value, ui_scale: uiScale.value }); }
function setDensity(v) { density.value = v; saveDensity(v); applyDisplayPrefs({ font_size: fontSize.value, density: v, ui_scale: uiScale.value }); }
function setUiScale(v) { uiScale.value = Number(v); saveUiScale(uiScale.value); applyDisplayPrefs({ font_size: fontSize.value, density: density.value, ui_scale: uiScale.value }); }
function setLanguage(v) { lang.value = v; setLang(v); try { window.fuBridge.saveSettings({ lang: v }).catch(() => {}); } catch (e) {} }

function fileUrl(p) {
  if (!p) return '';
  if (/^(https?:|file:|data:)/i.test(p)) return p;
  return 'file:///' + String(p).replace(/\\/g, '/').replace(/^([A-Za-z]):/, '$1:');
}
function close() { state.ui.appearanceOpen = false; }
function syncProfile(x) {
  theme.value = x.theme;
  accent.value = x.accent;
  mode.value = x.mode;
  fontSize.value = x.size;
  density.value = x.density;
  uiScale.value = x.scale;
  radius.value = x.radius;
  motionSpeed.value = x.speed;
  reduceMotion.value = x.reduce;
}
function chooseMode(m) { mode.value = m; setMode(m); }
function chooseTheme(th) { theme.value = th.id; accent.value = ''; saveTheme(th.id, '', mode.value); }
async function saveWp(patch) {
  try {
    settingsStore.setLocal(patch);
    const result=await settingsStore.save(patch);
    if(!result?.ok)throw Error(result?.error||t('外观保存失败'));
  } catch (e) { app.toast(t('外观保存失败') + '：' + String((e && e.message) || e), 'error'); }
}
function toggleWallpaper() { saveWp({ wallpaper_enabled: !cfg.value.wallpaper_enabled }); }
function setFit(v) { saveWp({ wallpaper_fit: v }); }
function setVizMode(m) { vizBg.setMode(m); }
function pickVizImage() { void vizBg.pickImage(); }

function clearVizWall() { vizBg.clearWall(); }
function saveVizBg() { vizBg.save(); }
function openThemes() { close(); state.ui.themesOpen = true; }
function openSound() { state.ui.appearanceOpen = false; state.ui.settingsTab = 'sound'; state.ui.settingsOpen = true; }
async function pickLocal() {
  if (isVizTarget.value) { void pickVizImage(); return; }
  void pickImage();
}
function clearLocal() {
  if (isVizTarget.value) { clearVizWall(); return; }
  saveWp({ wallpaper_enabled: false, custom_wallpaper: '' });
}
async function pickImage() {
  if (!bridge || !bridge.pickFile) return;
  try {
    const p = await bridge.pickFile({ filters: [{ name: t('图片'), extensions: ['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif'] }] });
    if (!p) return;
    await saveWp({ custom_wallpaper: p, wallpaper_enabled: true, wallpaper_kind: 'image', wallpaper_provider: 'native' });
    app.toast(t('已应用本地图片壁纸'), 'ok');
  } catch (e) { app.toast(t('应用失败：') + String((e && e.message) || e), 'error'); }
}
function toggleMotion() {
  reduceMotion.value = !reduceMotion.value;
  try { localStorage.setItem('fufumidi_reduce_motion', reduceMotion.value ? '1' : '0'); } catch (e) {}
  document.documentElement.classList.toggle('reduce-motion', reduceMotion.value);
}
function onEsc(e) {
  if (e.defaultPrevented || e.isComposing || state.ui.themesOpen || state.ui.wallpaperOpen) return;
  if ((e.key === 'Escape' || e.key === 'Esc') && state.ui.appearanceOpen) {
    e.preventDefault();
    close();
  }
}
onMounted(async () => {
  window.addEventListener('keydown', onEsc);
  nextTick(() => tabList.value?.querySelector('[aria-selected="true"]')?.focus());
  try { await settingsStore.load(); } catch (e) {}
  try { await vizBg.init(); vizBg.setWallActive(vbg.mode === 'wallpaper'); } catch (e) {}
  try { reduceMotion.value = localStorage.getItem('fufumidi_reduce_motion') === '1'; } catch (e) {}
  document.documentElement.classList.toggle('reduce-motion', reduceMotion.value);
});
onBeforeUnmount(() => { window.removeEventListener('keydown', onEsc); });
</script>

<template>
  <Teleport to="body">
    <div class="ap-mask" @click.self="close">
      <aside class="ap-drawer" role="dialog" aria-modal="true" :aria-label="t('外观')" v-focus-trap>
        <header class="ap-head">
          <Icon name="palette" :size="18" /><h2>{{ t('外观') }}</h2>
          <button class="btn sm ghost" @click="openSound"><Icon name="volume" :size="13" /> {{ t('音效设置') }}</button>
          <button class="icon-btn" :title="t('关闭')" :aria-label="t('关闭')" @click="close"><Icon name="close" :size="16" /></button>
        </header>

        <nav class="ap-tabs" role="tablist" v-slide-tabs ref="tabList" :aria-label="t('外观')">
          <button v-for="(item,i) in tabs" :key="item.id" :id="'ap-tab-' + item.id" role="tab"
            :aria-selected="tab === item.id" :tabindex="tab === item.id ? 0 : -1" aria-controls="ap-content"
            :class="{ on: tab === item.id }" @click="tab = item.id" @keydown="tabKey($event, i)">
            <Icon :name="item.icon" :size="14" />{{ t(item.label) }}
          </button>
        </nav>
        <div ref="panel" class="ap-scroll" id="ap-content" role="tabpanel" :aria-labelledby="'ap-tab-' + tab">
        <AppearanceProfiles v-if="tab==='profiles'" @apply="syncProfile" />

        <section v-show="tab === 'theme'" class="ap-sec ap-sec-first">
          <div class="ap-sec-head"><span>{{ t('主题') }} <small>{{ t(currentName) }}</small></span><button class="ap-link" @click="openThemes">{{ t('全部主题库') }} <Icon name="forward" :size="12" /></button></div>
          <div class="ap-modes" v-slide-tabs>
            <button :aria-pressed="mode === 'dark'" :class="{ on: mode === 'dark' }" @click="chooseMode('dark')"><Icon name="moon" :size="13" />{{ t('深色') }}</button>
            <button :aria-pressed="mode === 'light'" :class="{ on: mode === 'light' }" @click="chooseMode('light')"><Icon name="sun" :size="13" />{{ t('浅色') }}</button>
            <button :aria-pressed="mode === 'auto'" :class="{ on: mode === 'auto' }" @click="chooseMode('auto')">{{ t('跟随系统') }}</button>
          </div>
          <div class="ap-th-grid">
            <button v-for="th in featured" :key="th.id" class="ap-th" :aria-pressed="theme === th.id" :class="{ on: theme === th.id }" @click="chooseTheme(th)">
              <i :style="{ '--chip': th.accent, '--chip-alt': th.accent2 }"></i>
              <b>{{ t(th.name) }}</b>
              <small>{{ theme === th.id ? t('当前') : t(th.desc) }}</small>
              <span v-if="theme === th.id" class="ap-th-check"><Icon name="check" :size="12" /></span>
            </button>
          </div>
          <div class="ap-row"><span>{{ t('强调色') }}</span><div class="ap-color"><input type="color" :aria-label="t('强调色')" :value="accent || themeById(theme).accent" @input="accent = $event.target.value; chooseAccent()" /><button class="ap-link" @click="resetAccent">{{ t('还原默认') }}</button></div></div>
          <div class="ap-row ap-surfaces"><span>{{ t('界面材质') }}</span><div class="ap-material-grid"><button v-for="m in MATERIALS" :key="m.id" class="ap-material" :aria-pressed="material === m.id" :class="[ 'mat-' + m.id, { on: material === m.id } ]" :title="t(m.label)" @click="setMaterial(m.id)"><i></i><span>{{ t(m.label) }}</span></button></div></div>
          <div class="ap-slider"><label for="ap-material-blur">{{ t('材质模糊') }}<b>{{ materialBlurValue }} px</b></label><input id="ap-material-blur" :aria-label="t('材质模糊')" type="range" min="0" max="40" step="1" :value="materialBlurValue"  @input="setMaterialBlur($event.target.value)" /></div>
          <div class="ap-slider"><label for="ap-material-opacity">{{ t('材质不透明度') }}<b>{{materialOpacityValue}}%</b></label><input id="ap-material-opacity" type="range" min="0" max="100" step="1" :value="materialOpacityValue" @input="setOpacity($event.target.value)"/></div>
          <div class="ap-row ap-row-tight"><button class="ap-link" @click="sharpen">{{t('关闭界面与壁纸模糊')}}</button><button class="ap-link" v-if="materialBlur !== null || materialOpacity !== null" @click="resetMaterialBlur">{{ t('恢复材质默认') }}</button></div>
        </section>

        <section v-show="tab === 'wallpaper'" class="ap-sec ap-sec-first">
          <div class="ap-sec-head">
            <span>{{ t('壁纸') }}</span>
            <span class="ap-state" :class="{ on: isVizTarget ? vizActive : hasWallpaper }">{{ (isVizTarget ? vizActive : hasWallpaper) ? t('已启用') : t('未启用') }}</span>
          </div>
          <div class="ap-row ap-row-tight"><span>{{ t('应用目标') }}</span><div class="ap-seg" v-slide-tabs><button :aria-pressed="wpApplyTarget === 'app'" :class="{ on: wpApplyTarget === 'app' }" @click="wpApplyTarget = 'app'">{{ t('整窗壁纸') }}</button><button :aria-pressed="wpApplyTarget === 'viz'" :class="{ on: wpApplyTarget === 'viz' }" @click="wpApplyTarget = 'viz'">{{ t('音符瀑布背景') }}</button></div></div>

          <div class="ap-wp-sources">
            <button :aria-pressed="wpSource === 'local'" :class="{ on: wpSource === 'local' }" @click="wpSource = 'local'">{{ t('本地') }}</button>
            <button :aria-pressed="wpSource === 'library'" :class="{ on: wpSource === 'library' }" @click="wpSource = 'library'">{{ t('壁纸库') }}</button>
            <button :aria-pressed="wpSource === 'we'" :class="{ on: wpSource === 'we' }" @click="wpSource = 'we'">Wallpaper Engine</button>
          </div>

          <template v-if="wpSource === 'local'">
            <template v-if="!isVizTarget">
              <div class="ap-preview" :class="{ empty: !hasWallpaper }">
                <img v-if="hasWallpaper && !weActive && isImage && previewUrl" :src="previewUrl" :style="{filter:wallpaperFilter(blur,dim)}" alt="" />
                <div v-else class="ap-preview-ph"><Icon :name="hasWallpaper ? 'play' : 'wallpaper'" :size="30" /><span>{{ hasWallpaper ? wpName : t('选择一张壁纸或导入图片') }}</span></div>
                <span v-if="hasWallpaper" class="ap-preview-tag">{{ isImage ? t('普通壁纸') : t('动态壁纸') }} · {{ wpName }}</span>
              </div>
              <div class="ap-wp-actions">
                <button class="btn sm" @click="pickImage">{{ t('导入图片') }}</button>
                <button v-if="isImage && hasWallpaper" class="btn sm" @click="setDesktopWallpaper">{{ t('设为桌面壁纸') }}</button>
                <button v-if="hasWallpaper" class="btn sm ghost" @click="toggleWallpaper">{{ t('关闭壁纸') }}</button>
                <button v-else class="btn sm ghost" @click="toggleWallpaper">{{ t('启用壁纸') }}</button>
              </div>
              <div class="ap-row"><span>{{ t('适配方式') }}</span><div class="ap-seg" v-slide-tabs><button :aria-pressed="fit === 'cover'" :class="{ on: fit === 'cover' }" @click="setFit('cover')">{{ t('填充') }}</button><button :aria-pressed="fit === 'contain'" :class="{ on: fit === 'contain' }" @click="setFit('contain')">{{ t('完整显示') }}</button></div></div>
              <div class="ap-slider"><label>{{ t('暗化') }}<b>{{ dim }}%</b></label><input type="range" min="0" max="80" step="1" id="ap-wallpaper-dim" :aria-label="t('暗化')" :value="dim" @input="dim = Number($event.target.value)" /></div>
              <div class="ap-slider"><label>{{ t('模糊') }}<b>{{ blur }} px</b></label><input type="range" min="0" max="24" step="1" id="ap-wallpaper-blur" :aria-label="t('模糊')" :value="blur" @input="blur = Number($event.target.value)" /></div>
              <div class="ap-row ap-row-tight"><button class="ap-link" @click="sharpen">{{t('关闭界面与壁纸模糊')}}</button><button class="ap-link" @click="persistSliders({wallpaper_blur:null,wallpaper_dim:18})">{{t('恢复壁纸默认')}}</button></div>
            </template>
            <template v-else>
              <div class="ap-modes ap-viz-modes" v-slide-tabs>
                <button :aria-pressed="vbg.mode === 'theme'" :class="{ on: vbg.mode === 'theme' }" @click="setVizMode('theme')">{{ t('主题') }}</button>
                <button :aria-pressed="vbg.mode === 'solid'" :class="{ on: vbg.mode === 'solid' }" @click="setVizMode('solid')">{{ t('纯色') }}</button>
                <button :aria-pressed="vbg.mode === 'image'" :class="{ on: vbg.mode === 'image' }" @click="setVizMode('image')">{{ t('图片') }}</button>
                <button :aria-pressed="vbg.mode === 'wallpaper'" :class="{ on: vbg.mode === 'wallpaper' }" @click="setVizMode('wallpaper')">{{ t('动态壁纸') }}</button>
                <button :aria-pressed="vbg.mode === 'transparent'" :class="{ on: vbg.mode === 'transparent' }" @click="setVizMode('transparent')">{{ t('透明') }}</button>
              </div>
              <div v-if="vbg.mode === 'solid'" class="ap-row"><span>{{ t('背景色') }}</span><input type="color" :aria-label="t('背景色')" class="ap-color-input" :value="vbg.color" @input="vbg.color = $event.target.value; saveVizBg()" /></div>
              <div class="ap-wp-actions"><button class="btn sm" @click="pickVizImage"><Icon name="folder" :size="13" />{{ t('选择图片') }}</button><button v-if="vbg.wallPath || vbg.path" class="btn sm ghost" @click="clearLocal">{{ t('清除') }}</button></div>
              <template v-if="vbg.mode === 'image' || vbg.mode === 'wallpaper'">
                <div class="ap-slider"><label>{{ t('模糊') }}<b>{{ vbg.blur }} px</b></label><input type="range" :aria-label="t('模糊')" min="0" max="40" step="1" :value="vbg.blur" @input="vbg.blur = Number($event.target.value); saveVizBg()" /></div>
                <div class="ap-slider"><label>{{ t('暗化') }}<b>{{ Math.round(vbg.dim * 100) }}%</b></label><input type="range" :aria-label="t('暗化')" min="0" max="80" step="5" :value="Math.round(vbg.dim * 100)" @input="vbg.dim = Number($event.target.value) / 100; saveVizBg()" /></div>
              </template>
            </template>
          </template>

          <template v-else-if="wpSource === 'library'">
            <WallpaperLibrary class="ap-library" :target="wpApplyTarget" />
          </template>

          <template v-else>
            <WallpaperEnginePanel :target="wpApplyTarget" />
          </template>

          <p class="ap-note">{{ isVizTarget ? t('这里只控制音符瀑布背景，不影响整窗壁纸。') : t('同一时间只使用一个整窗背景，切换来源会替换旧背景。') }}</p>
        </section>

        <section v-show="tab === 'display'" class="ap-sec ap-sec-first">
          <div class="ap-sec-head"><span>{{ t('显示与语言') }}</span></div>
          <div class="ap-row"><span>{{ t('界面字号') }}</span><div class="ap-seg" v-slide-tabs><button :aria-pressed="fontSize === 'standard'" :class="{ on: fontSize === 'standard' }" @click="setFont('standard')">{{ t('标准') }}</button><button :aria-pressed="fontSize === 'large'" :class="{ on: fontSize === 'large' }" @click="setFont('large')">{{ t('大') }}</button><button :aria-pressed="fontSize === 'xlarge'" :class="{ on: fontSize === 'xlarge' }" @click="setFont('xlarge')">{{ t('超大') }}</button></div></div>
          <div class="ap-row"><span>{{ t('界面密度') }}</span><div class="ap-seg" v-slide-tabs><button :aria-pressed="density === 'compact'" :class="{ on: density === 'compact' }" @click="setDensity('compact')">{{ t('紧凑') }}</button><button :aria-pressed="density === 'comfortable'" :class="{ on: density === 'comfortable' }" @click="setDensity('comfortable')">{{ t('舒适') }}</button><button :aria-pressed="density === 'relaxed'" :class="{ on: density === 'relaxed' }" @click="setDensity('relaxed')">{{ t('宽松') }}</button></div></div>
          <div class="ap-slider"><label>{{ t('界面圆角') }}<b>{{ radius }} px</b></label><input type="range" :aria-label="t('界面圆角')" :min="RADIUS_MIN" :max="RADIUS_MAX" step="1" :value="radius" @input="setRadius($event.target.value)" /></div>
          <div class="ap-row"><span>{{ t('界面字体') }}</span><div class="ap-seg" v-slide-tabs><button :aria-pressed="fontFace === 'mix'" :class="{ on: fontFace === 'mix' }" @click="setFontFace('mix')">{{ t('混搭') }}</button><button :aria-pressed="fontFace === 'mono'" :class="{ on: fontFace === 'mono' }" @click="setFontFace('mono')">{{ t('等宽') }}</button><button :aria-pressed="fontFace === 'sans'" :class="{ on: fontFace === 'sans' }" @click="setFontFace('sans')">{{ t('无衬线') }}</button></div></div>
          <div class="ap-row"><span>{{ t('动效速度') }}</span><div class="ap-seg" v-slide-tabs><button :aria-pressed="motionSpeed === 0.6" :class="{ on: motionSpeed === 0.6 }" @click="setMotionSpeed(0.6)">0.6×</button><button :aria-pressed="motionSpeed === 1" :class="{ on: motionSpeed === 1 }" @click="setMotionSpeed(1)">{{ t('标准') }}</button><button :aria-pressed="motionSpeed === 1.4" :class="{ on: motionSpeed === 1.4 }" @click="setMotionSpeed(1.4)">1.4×</button></div></div>
          <div class="ap-slider"><label>{{ t('界面缩放') }}<b>{{ Math.round(uiScale * 100) }}%</b></label><input type="range" :aria-label="t('界面缩放')" :min="UI_SCALE_MIN" :max="UI_SCALE_MAX" :step="UI_SCALE_STEP" :value="uiScale" @input="setUiScale($event.target.value)" /></div>
          <div class="ap-row"><span>{{ t('界面语言') }}</span><select class="ap-select" :aria-label="t('界面语言')" :value="lang" @change="setLanguage($event.target.value)"><option value="zh">简体中文</option><option value="zh-Hant">繁體中文</option><option value="en">English</option><option value="ja">日本語</option></select></div>
          <div class="ap-row"><span>{{ t('减少动态效果') }}</span><button class="ap-switch" :aria-label="t('减少动态效果')" :class="{ on: reduceMotion }" :aria-pressed="reduceMotion" @click="toggleMotion"><i></i></button></div>
          <p class="ap-note">{{ t('关闭过渡与壁纸动效，适合长时间工作或低性能设备。') }}</p>
        </section>

        <p v-if="tab !== 'profiles'" class="ap-note ap-status"><Icon name="check" :size="13" />{{ t('设置会立即应用并记住。') }}</p>
        </div>
      </aside>
    </div>
  </Teleport>
</template>

<style scoped>
.ap-mask { position: fixed; inset: 0; z-index: var(--z-overlay); background: color-mix(in srgb, var(--ink) 10%, transparent); }
.ap-mask .ap-drawer[role="dialog"] {
  position: absolute; inset: 0 0 0 auto;
  width: min(520px, 100vw);
  display: flex;
  flex-direction: column;
  container: appearance / inline-size;
  overflow: hidden;
  color: var(--text);
  background: var(--ui-popover, var(--canvas)) !important;
  border-left: 1px solid var(--ui-edge) !important;
  backdrop-filter: none;
  box-shadow: var(--sh-3);
}
.ap-head {
  display: flex; align-items: center; flex: none; gap: var(--sp-2);
  padding: var(--sp-3) var(--sp-4);
  color: var(--accent);
}
.ap-head h2 { margin: 0 auto 0 0; color: var(--text); font-size: var(--fs-lg); font-weight: 700; }
.ap-drawer :deep(:is(button, input, select, summary):focus-visible) { outline: 2px solid var(--accent); outline-offset: -2px; }
.ap-drawer :deep(option) { background: var(--ui-popover); color: var(--text); }
.ap-tabs, .ap-modes, .ap-wp-sources, .ap-seg {
  display: grid; grid-template-columns: repeat(3, minmax(0,1fr));
  gap: 2px; padding: 3px; border: 1px solid var(--ui-edge);
  border-radius: var(--r-md); background: var(--ui-inset);
}
.ap-modes, .ap-wp-sources { margin-block: var(--sp-2); }
.ap-tabs { flex: none; margin-inline: var(--sp-4); margin-bottom: var(--sp-3); grid-template-columns: repeat(4, minmax(0,1fr)); }
.ap-seg { display: inline-flex; max-width: 100%; }
.ap-seg button { flex: 1 1 auto; }
.ap-drawer :is(.ap-modes,.ap-seg) :deep(.fu-tab-ind) { background: var(--ui-popover); box-shadow: var(--sh-1); }
.ap-drawer :is(.ap-tabs, .ap-modes, .ap-wp-sources, .ap-seg) button {
  display: inline-flex; justify-content: center; align-items: center; gap: var(--sp-1);
  background: transparent; border: 0; border-radius: var(--r-sm); position: relative;
  min-height: 30px; min-width: 0; padding: 4px var(--sp-2);
  font-size: var(--fs-sm); color: var(--ui-muted); overflow-wrap: anywhere; cursor: pointer;
}
.ap-drawer .ap-tabs button { min-height: 34px; border-radius: var(--r-pill); }
.ap-drawer :is(.ap-modes, .ap-wp-sources, .ap-seg) button.on { color: var(--text); font-weight: 600; }
.ap-drawer .ap-wp-sources { grid-template-columns: 1fr 1fr 1.5fr; }
.ap-drawer .ap-wp-sources button.on { background: var(--ui-popover); box-shadow: var(--sh-1); }
.ap-drawer :is(.ap-modes, .ap-seg, .ap-tabs, .ap-wp-sources) button:not(.on):hover { background: var(--ui-hover); color: var(--text); }
.ap-scroll {
  flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain;
  padding: var(--sp-3) var(--sp-4); border-top: 1px solid var(--ui-edge);
  scroll-padding-block: var(--sp-3);
}
.ap-scroll :deep(.profiles) { margin-top: 0; }
.ap-scroll :deep(.profiles select) { max-width: 100%; background: var(--ui-field); }
.ap-scroll :deep(.profiles > div:last-child) { background: var(--ui-popover); }
.ap-sec-head, .ap-row, .ap-slider label {
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
  gap: var(--sp-2); color: var(--text2); font-size: var(--fs-sm);
}
.ap-sec-head { margin-bottom: var(--sp-2); color: var(--text); font-weight: 650; }
.ap-sec-head small { font-weight: 400; margin-inline-start: var(--sp-2); color: var(--ui-muted); font-size: var(--fs-xs); }
.ap-row, .ap-slider { margin-top: var(--sp-3); }
.ap-row-tight { margin-top: var(--sp-2); }
.ap-link {
  display: inline-flex; align-items: center; gap: var(--sp-1); padding: 0;
  min-height: 26px; border: 0; background: transparent; color: var(--accent);
  font-size: var(--fs-sm); font-weight: 500; cursor: pointer;
}
.ap-link:hover { text-decoration: underline; text-underline-offset: 3px; }
.ap-th-grid { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: var(--sp-2); }
.ap-th, .ap-material {
  display: grid; position: relative; gap: var(--sp-1); align-items: center;
  border: 1px solid var(--ui-edge); border-radius: var(--r-md); color: var(--text);
  background: var(--ui-field); padding: var(--sp-2); cursor: pointer; min-width: 0;
}
.ap-th { grid-template-columns: 32px minmax(0,1fr); gap: 2px var(--sp-2); text-align: start; padding-right: var(--sp-4); }
.ap-th:hover, .ap-material:hover { background: var(--ui-hover); }
.ap-th.on, .ap-material.on { border-color: var(--accent); background: color-mix(in srgb,var(--accent) 8%,var(--ui-popover)); }
.ap-th i {
  width: 32px; aspect-ratio: 1; grid-row: 1 / 3;
  border-radius: var(--r-sm);
  background: linear-gradient(135deg, var(--chip), var(--chip-alt) 74%, var(--chip));
}
.ap-th b, .ap-th small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ap-th b { font-size: var(--fs-sm); font-weight: 600; }
.ap-th small { font-size: var(--fs-xs); color: var(--ui-muted); }
.ap-th-check { position: absolute; right: var(--sp-1); top: var(--sp-1); color: var(--accent); }
.ap-color { display: flex; align-items: center; gap: var(--sp-2); }
.ap-color input[type="color"], .ap-color-input { width: 38px; height: 26px; padding: 1px; border: 1px solid var(--ui-edge); border-radius: var(--r-sm); background: var(--ui-field); cursor: pointer; }
.ap-surfaces { padding-top: var(--sp-3); border-top: 1px solid var(--ui-edge); font-weight: 600; }
.ap-material-grid { width: 100%; display: grid; grid-template-columns: repeat(6,minmax(0,1fr)); gap: var(--sp-1); }
.ap-material { padding: var(--sp-1); font-size: var(--fs-xs); overflow-wrap: anywhere; border-radius: var(--r-sm); }
.ap-material i {
  height: 22px; border-radius: var(--r-xs);
  border: 1px solid color-mix(in srgb,var(--text) 12%,transparent);
}
.ap-material.mat-default i { background: var(--ui-inset); }
.ap-material.mat-glass i { background: linear-gradient(125deg, var(--ui-inset) 32%, var(--accent-sky) 50%, var(--ui-field) 51%, var(--ui-inset)); }
.ap-material.mat-acrylic i { background: linear-gradient(142deg, var(--accent-sky), var(--ui-inset) 74%); }
.ap-material.mat-mica i { background: radial-gradient(ellipse at top left, var(--accent-sky), var(--ui-inset) 74%, var(--ui-hover)); }
.ap-material.mat-frosted i { background: linear-gradient(115deg, var(--ui-inset), color-mix(in srgb,var(--accent-sky) 40%,var(--ui-field)), var(--ui-inset)); filter: blur(1px); }
.ap-material.mat-velvet i { background: radial-gradient(ellipse at 26% 0%, var(--ui-muted), var(--ink)); }
.ap-slider label b { color: var(--accent); font-size: var(--fs-sm); font-variant-numeric: tabular-nums; }
.ap-slider input { display: block; width: 100%; margin: var(--sp-1) 0 0; accent-color: var(--accent); }
.ap-note, .ap-state { color: var(--ui-muted); font-size: var(--fs-xs); font-weight: 400; line-height: 1.5; }
.ap-note { margin: var(--sp-2) 0 0; }
.ap-state.on { color: var(--success-text); }
.ap-status {
  display: flex; align-items: center; gap: var(--sp-1);
  margin-top: var(--sp-4); padding-block: var(--sp-3); border-top: 1px solid var(--ui-edge);
}
.ap-preview {
  position: relative; height: clamp(104px,23vh,184px);
  margin-top: var(--sp-3); border: 1px solid var(--ui-edge);
  border-radius: var(--r-md); overflow: hidden; background: var(--ui-inset);
}
.ap-preview img { width: 100%; height: 100%; object-fit: cover; }
.ap-preview-ph {
  width: 100%; height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: var(--sp-2); color: var(--ui-muted); font-size: var(--fs-sm); overflow-wrap: anywhere;
}
.ap-preview-tag {
  position: absolute; left: var(--sp-2); bottom: var(--sp-2);
  max-width: calc(100% - var(--sp-4)); padding: 2px var(--sp-2);
  border-radius: var(--r-sm); background: var(--ui-popover); color: var(--text2);
  font-size: var(--fs-xs); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.ap-wp-actions { display: flex; gap: var(--sp-2); margin-top: var(--sp-2); flex-wrap: wrap; }
.ap-viz-modes { grid-template-columns: repeat(5,minmax(0,1fr)); }
.ap-library { margin-top: var(--sp-3); border-top: 1px solid var(--ui-edge); padding-top: var(--sp-3); }
.ap-select { border: 1px solid var(--ui-edge); border-radius: var(--r-sm); background: var(--ui-field); color: var(--text); padding: var(--sp-1) var(--sp-2); font-size: var(--fs-sm); }
.ap-switch {
  flex: none; width: 38px; height: 22px; border-radius: var(--r-pill);
  border: 1px solid var(--ui-edge); background: var(--ui-inset); position: relative; cursor: pointer;
}
.ap-switch i {
  position: absolute; width: 14px; height: 14px; border-radius: 50%; left: 3px; top: 3px;
  background: var(--ui-muted); transition: transform var(--motion-fast), background var(--motion-fast);
}
.ap-switch.on { background: var(--accent); border-color: var(--accent); }
.ap-switch.on i { transform: translateX(16px); background: var(--on-accent); }
@container appearance (max-width: 420px) {
  .ap-head, .ap-scroll { padding-inline: var(--sp-3); }
  .ap-tabs { margin-inline: var(--sp-3); }
  .ap-tabs :deep(svg) { display: none; }
  .ap-viz-modes, .ap-material-grid { grid-template-columns: repeat(3,minmax(0,1fr)); }
  .ap-drawer :is(.ap-tabs,.ap-modes,.ap-seg) button { padding-inline: var(--sp-1); }
  .ap-th { grid-template-columns: 24px minmax(0,1fr); }
  .ap-th i { width: 24px; }
}
@container appearance (max-width: 320px) {
  .ap-th-grid { grid-template-columns: minmax(0,1fr); }
  .ap-row .ap-seg { width: 100%; }
}
</style>
