<script setup>
import { showView } from './core/view-switch.js';
import { onMounted, onBeforeUnmount, watch, defineAsyncComponent, provide } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { navHistory, readSession, writeSession, parseDeepLink } from './core/nav_history.js';
import Icon from './components/Icon.vue';
import SideBar from './components/SideBar.vue';
import PrimaryRail from './components/PrimaryRail.vue';
import TopBar from './components/TopBar.vue';
import WindowPeekBar from './components/WindowPeekBar.vue';
import { useTabsStore } from './stores/tabs';
import PlayerBar from './components/PlayerBar.vue';
import { createWorkMode, workModeKey, canExitWorkMode } from './components/editor/work_mode.js';
const SettingsPanel = defineAsyncComponent(() => import('./components/SettingsPanel.vue'));
const ThemeLibrary = defineAsyncComponent(() => import('./components/ThemeLibrary.vue'));
const WallpaperGallery = defineAsyncComponent(() => import('./components/WallpaperGallery.vue'));
const DotAssistant = defineAsyncComponent(() => import('./components/DotAssistant.vue'));
const CommandPalette = defineAsyncComponent(() => import('./components/CommandPalette.vue'));
const GuideOverlay = defineAsyncComponent(() => import('./components/GuideOverlay.vue'));
const AppearancePanel = defineAsyncComponent(() => import('./components/AppearancePanel.vue'));
const ChangeLogOverlay = defineAsyncComponent(() => import('./components/ChangeLogOverlay.vue'));
const LanguageWelcome = defineAsyncComponent(() => import('./components/LanguageWelcome.vue'));
const TaskCenter = defineAsyncComponent(() => import('./components/TaskCenter.vue'));
const XmlBatchExport = defineAsyncComponent(() => import('./components/XmlBatchExport.vue'));
import { ref, computed, reactive } from 'vue';

/* 全局 UI 缩放只走 core/display.js 的单一入口（Electron setZoomFactor / CSS zoom）。
   过去这里还监听 workspace.layout.scale 再写一次 documentElement.style.zoom，两套缩放会相乘；
   现在 App 不再直接施缩放，ViewEdit 的“界面缩放”菜单改为调用同一函数。 */
import { useListening } from './stores/listening.js';
import { bindAudioLibrary, useAppStore, viewParentOf } from './stores/app';
import { usePlaylistStore } from './stores/playlist';
import { useSettingsStore } from './stores/settings';
import { useVizBgStore } from './stores/vizbg';
import { updateBlocker, useUpdateGuard } from './core/updateGuard';
import CloseWindowPrompt from './components/CloseWindowPrompt.vue';
import { showPluginNotice } from './core/plugin_ui.js';
import { updatePrompt, updateFailure, installerDownloadUrl, createInstallerFallbackController, transferDetails } from './core/updatePrompt.js';
import { setLang, t, browserLang } from './core/i18n.js';
import { applyDisplayPrefs as applyDisplayPrefsShared, loadDisplayPrefs } from './core/display.js';
import { applyMaterial, wallpaperBlurFor, wallpaperFilter } from './core/material.js';
import { applyExtras } from './core/appearance_profiles.js';
import { installSfxClicks } from './core/sfx.js';
import { playbackPrefs, applyPlaybackSettings } from './core/playback_prefs.js';
import { eventShortcut, matchShortcut, matchesPracticeReturn, onShortcutsChange, shortcutView } from './core/app_shortcuts.js';
import { hasPractice } from './core/guide_practice.js';
import { getAppVersion, cmpVersion, getUpdateChannel, effectiveUpdateChannel, versionAllowedForChannel } from './core/version.js';
import { getBuiltinChangeLogs, fetchRemoteChangeLog } from './core/changelog.js';
import { applyTheme, loadTheme } from './core/theme.js';
import { restoreStartupProfile } from './core/startup_profile.js';
import { viewFromPath } from './router';

import { useStudioLink } from './core/studio_link.js';
const app = useAppStore();
const listening = useListening();
bindAudioLibrary(listening);
useStudioLink(app);
useUpdateGuard(() => (app.libraryBusy || listening.loading) ? 'WORK_ACTIVE' : null);
const state = app;
const playlistStore = usePlaylistStore();
const tabsStore = useTabsStore();
const settingsStore = useSettingsStore();
const vizBg = useVizBgStore();
const firstRunLangOpen = ref(false);
let guidePending = false;
const guideIntro=ref(false);
watch(()=>state.ui.guideOpen,on=>{if(!on)guideIntro.value=false;});
function welcomeGuide(){ guideIntro.value=true; state.ui.guideOpen=true; }
const route = useRoute();
const router = useRouter();
const workMode = createWorkMode(route, state.ui);
provide(workModeKey, workMode);
const workModeActive = workMode.active;
// P1-14 B3：启动时先同步抓一次会话（避免首帧路由 watcher 写入把上次会话覆盖掉）
const bootSession = readSession();
// E2E 调试钩子：曲目标签（正常安装版不存在）
try {
  if (window.fuBridge && window.fuBridge.e2e) {
    window.__fufumidiTabs = () => ({ tabs: tabsStore.tabs.map((x) => ({ id: x.id, name: x.name })), activeId: tabsStore.activeId });
  }
} catch (e) {}
// E2E 调试钩子：只在测试实例里暴露历史栈（正常安装版不存在）
try { if (window.fuBridge && window.fuBridge.e2e) window.__fufumidiNav = navHistory; } catch (e) {}

const wpUrl = ref('');
const wpEnabled = ref(false);
const wpProvider = ref('native');
const wpWeUrl = ref('');
const wpWeId = ref('');
const weFrame = ref(null);
let weReq = 0;
let offWpTasks = null;
const bgVideo = ref(null);
const wpKind = ref('video');
const wpFit = ref('cover');
const wpDim = ref(18);
const wpBlur = computed(()=>wallpaperBlurFor(settingsStore.settings));
const isVideoPath = (p) => /\.(mp4|webm|mov)(\?.*)?$/i.test(String(p || ''));
const wallpaperStyle = computed(() => ({
  objectFit: wpFit.value === 'contain' ? 'contain' : 'cover',
  filter: wallpaperFilter(wpBlur.value,wpDim.value),
}));
// 动态壁纸无缝循环：原生 loop 在循环切换时有黑屏/卡顿，改为临近结尾提前 seek 到开头偏后位置（跳过首帧解码延迟与黑帧）
function onBgTime() {
  const v = bgVideo.value;
  if (!v || !v.duration || !isFinite(v.duration)) return;
  if (v.currentTime > v.duration - 0.4) v.currentTime = 0.35;
}
// 壁纸冻结自愈：主线程长任务（切页 / 乐谱重绘 / 转录渲染）后，muted 自动播放视频可能停摆
// （paused=false 但 currentTime 不再前进，解码管线停止送帧且不会自行恢复）。心跳检测到
// 停滞时轻微回退 seek 重新触发解码；窗口隐藏时跳过（Chromium 隐藏页暂停送帧属正常行为）。
let wpTimer = 0, wpLast = -1, wpStall = 0;
function wpWatchdog() {
  const v = bgVideo.value;
  if (!v || !wpEnabled.value || document.hidden || v.paused || v.readyState < 2 || !v.duration || !isFinite(v.duration)) { wpLast = -1; wpStall = 0; return; }
  if (v.currentTime === wpLast) {
    if (++wpStall >= 4) { // 约 2s 无推进视为停摆
      wpStall = 0;
      try { v.currentTime = v.currentTime > 0.1 ? v.currentTime - 0.1 : 0.1; v.play().catch(() => {}); } catch (e) {}
    }
  } else wpStall = 0;
  wpLast = v.currentTime;
}
watch(wpEnabled, (on) => {
  clearInterval(wpTimer);
  wpTimer = 0;
  if (on) wpTimer = setInterval(wpWatchdog, 500);
}, { immediate: true });
onBeforeUnmount(() => clearInterval(wpTimer));
function wpFileUrl(p) {
  if (!p) return '';
  if (/^(https?:|file:|data:)/i.test(p)) return p;
  const norm = String(p).replace(/\\/g, '/');
  return 'file:///' + norm.split('/').map((part,i)=>!i&&/^[a-z]:$/i.test(part)?part:encodeURIComponent(part)).join('/');
}
async function refreshWeWallpaper(id) {
  const req = ++weReq;
  if (!id || !bridge || !bridge.wallpaperEngine) { wpWeUrl.value = ''; return; }
  try {
    const r = await bridge.wallpaperEngine.view(String(id));
    if (req !== weReq) return;
    wpWeUrl.value = r && r.ok ? String(r.url || '') : '';
  } catch (e) { if (req === weReq) wpWeUrl.value = ''; }
}
function applyWeSettings(s) {
  const we = !!(s && s.wallpaper_provider === 'wallpaper-engine' && s.wallpaper_we_id && s.wallpaper_enabled);
  const changed=wpProvider.value!=='wallpaper-engine'||wpWeId.value!==String(s?.wallpaper_we_id||'');
  wpProvider.value = we ? 'wallpaper-engine' : 'native';
  wpWeId.value = we ? String(s.wallpaper_we_id) : '';
  wpEnabled.value = we ? true : !!(s && s.wallpaper_enabled && s.custom_wallpaper);
  if (we) { wpUrl.value = ''; if(changed){wpWeUrl.value='';void refreshWeWallpaper(wpWeId.value);} }
  else { ++weReq; wpWeUrl.value = ''; wpUrl.value = wpFileUrl((s && s.custom_wallpaper) || ''); }
}
function sendWe(action) {
  try { if (weFrame.value && weFrame.value.contentWindow) weFrame.value.contentWindow.postMessage({ type: 'fufumidi-wallpaper-ctl', action }, '*'); } catch (e) {}
}
function syncWePause() {
  try {
    const s = settingsStore.settings || {};
    if (s.wallpaper_we_pause_on_transcribe === false) { sendWe('resume'); return; }
    sendWe(window.__fufumidiTranscribing ? 'pause' : 'resume');
  } catch (e) {}
}

onMounted(() => {
  try {
    if (bridge && bridge.tasks && bridge.tasks.onUpdate) {
      offWpTasks = bridge.tasks.onUpdate((ev) => {
        try {
          const tasks = (ev && ev.tasks) || [];
          window.__fufumidiTranscribing = tasks.some((x) => x && x.status === 'running' && x.kind === 'transcribe');
          syncWePause();
        } catch (e) {}
      });
    }
    if (bridge && bridge.tasks && bridge.tasks.list) bridge.tasks.list().then((tasks) => {
      window.__fufumidiTranscribing = (tasks || []).some((x) => x && x.status === 'running' && x.kind === 'transcribe');
      syncWePause();
    }).catch(() => {});
  } catch (e) {}
});
onBeforeUnmount(() => { try { if (offWpTasks) offWpTasks(); } catch (e) {} offWpTasks = null; });

/* 启动页收尾：**等首屏数据真正落定**再通知主进程，而不是"首帧画完"就放行。
   ★ 只等首帧不够：曲库恢复（restoreSongs）是异步的，太早放行会让用户先看到
     空白首页、再看到列表一个个冒出来 —— 启动页就白做了。
   所以真正触发点在下面 restoreSongs 的 finally 里；这里只留 8s 硬兜底，
   任何一步卡住都不会把启动页钉死。 */
let uiReadySent = false;
function signalUiReady() {
  if (uiReadySent) return;
  uiReadySent = true;
  try {
    const b = window.fuBridge;
    if (b && typeof b.uiReady === 'function') b.uiReady();
  } catch (e) {}
}
/** 数据落定后再等两帧：确保列表已经排版/绘制，而不是"DOM 有了、画面还没" */
function signalUiReadyAfterPaint() {
  requestAnimationFrame(() => requestAnimationFrame(signalUiReady));
  setTimeout(signalUiReady, 800);   // rAF 被节流（窗口隐藏/后台）时的兜底
}
onMounted(() => { setTimeout(signalUiReady, 8000); });

function syncWallpaper(s) {
  wpKind.value = s.wallpaper_kind || (isVideoPath(s.custom_wallpaper) ? 'video' : 'image');
  wpFit.value = s.wallpaper_fit || 'cover';
  wpDim.value = s.wallpaper_dim ?? 18;
  applyWeSettings(s);
}
async function loadWallpaper() {
  try {
    const s = await settingsStore.load();
    syncWallpaper(s);
    applyMaterial(s.ui_material,s);
    void vizBg.syncFromAppWallpaper();
  } catch (e) {}
}
watch(() => {
  const s=settingsStore.settings;
  return [s.ui_material, s.ui_material_blur, s.ui_material_opacity];
}, ([id])=>applyMaterial(id,settingsStore.settings), {immediate:true});
watch(() => {
  const s=settingsStore.settings;
  return [s.wallpaper_enabled,s.custom_wallpaper,s.wallpaper_kind,s.wallpaper_fit,
    s.wallpaper_provider,s.wallpaper_we_id,s.wallpaper_blur,s.wallpaper_dim];
}, (values,old=[]) => {
  syncWallpaper(settingsStore.settings);
  // Changing opacity and blur must not reload/seek the visualization video.
  if(values.slice(0,6).some((v,i)=>v!==old[i]))void vizBg.syncFromAppWallpaper();
});
watch(() => settingsStore.settings, () => {
  const s = settingsStore.settings;
  // 播放偏好（跳过空白 / 步长 / 长按倍数）：设置页一改就同步到播放器
  applyPlaybackSettings(s);
  app.applyPlaybackPrefs();
}, { deep: true });
watch(() => route.path, (p) => {
  state.view = viewParentOf(viewFromPath(p));
}, { immediate: true });

/* P1-14 B3：导航历史 + 会话持久化（只记视图 hash；曲目恢复仍走曲库原有逻辑） */
let sessionTimer = 0;
function saveSessionNow() {
  try {
    writeSession({ hash: route.fullPath || '/home', songId: (state.currentSong && state.currentSong.id) || '' });
  } catch (e) {}
}
watch(() => route.fullPath, (p) => {
  if (p && !navHistory.state.applying) navHistory.push(p);
  clearTimeout(sessionTimer);
  sessionTimer = setTimeout(saveSessionNow, 400);
}, { immediate: true });

/* 视图切换时把主滚动区归零：.app-main 才是滚动容器（window 本身不滚动），router 的
   scrollBehavior 只滚 window —— 以前从滚到一半的长页面切到另一页，新页会停在旧的滚动位置。
   插入新页面时立即归零，内层列表、谱面等仍由原组件保留位置。 */
function resetMainScroll() {
  const main = document.querySelector('.app-main');
  if (!main || main.scrollTop === 0) return;
  try { main.scrollTo({ top: 0, behavior: 'instant' }); } catch (e) { main.scrollTop = 0; }
}
// 启动后恢复上次视图：仅当本次是从首页启动（没有深链接/文件关联抢入口）且上次不是首页
function restoreSessionView() {
  try {
    const cur = route.fullPath || '/';
    if (cur && cur !== '/home' && cur !== '/' && cur !== '') return;
    const s = bootSession;
    if (!s || s.hash === cur || s.hash === '/home') return;
    if (!parseDeepLink(s.hash).valid) return;
    navHistory.state.applying = true;
    Promise.resolve(router.replace(s.hash)).finally(() => {
      navHistory.state.applying = false;
      navHistory.push(String(route.fullPath || s.hash));
      saveSessionNow();
    });
  } catch (e) {}
}
const startTickLoop = () => app.startTickLoop();
const stopTickLoop = () => app.stopTickLoop();
const restoreSongs = async () => {
  await Promise.all([playlistStore.hydrateFromDb(),playlistStore.hydrateFavorites()]);
  return app.restoreSongs();
};
const togglePlay = () => app.togglePlay();
const seekRatio = (r) => app.seekRatio(r);
// 方向键短按：按偏好步长跳（秒 / 百分比 / 小节）
const APP_SEEK_STEP = (dir) => app.seekByStep(dir);
const setTempo = (v) => app.setTempo(v);
const toggleLoop = () => app.toggleLoop();
const toggleMetro = () => app.toggleMetro();

const bridge = window.fuBridge;
const stopRestartCheck = bridge?.update?.onRestartCheck?.(updateBlocker);
onBeforeUnmount(() => stopRestartCheck?.());
function markFirstRunDone() {
  try { localStorage.setItem('fufumidi_first_run_done', '1'); } catch (e) {}
  try { bridge && bridge.saveSettings && bridge.saveSettings({ first_run_done: true }); } catch (e) {}
}
async function finishLanguage(pick) {
  const chosen = pick || browserLang();
  setLang(chosen);
  try { localStorage.setItem('fufumidi_lang', chosen); } catch (e) {}
  try { localStorage.setItem('fufumidi_first_run_done', '1'); } catch (e) {}
  try { if (bridge && bridge.saveSettings) await bridge.saveSettings({ lang: chosen, first_run_done: true, ui_mode: loadTheme().mode }); } catch (e) {}
  firstRunLangOpen.value = false;
  if (guidePending) { guidePending = false; welcomeGuide(); }
}

/* 字号 / 密度 / 全局缩放：取值域与落点都在 core/display.js（设置面板用的是同一份），
   这里只负责"启动时先按 localStorage 应用一次"（防闪烁）。 */
function applyDisplayPrefs(s) { applyDisplayPrefsShared(s); }

// 启动初始化：主题（防闪烁）→ 语言/字号/密度（settings 兜底）→ 完整性检验 → 新手引导
async function initGlobal() {
  // 1) 主题：localStorage 同步读取先应用（防闪烁），settings 仅兜底
  const lt = loadTheme();
  applyTheme(lt.name, lt.accent, lt.mode);
  let s = {};
  if (bridge && bridge.getSettings) {
    try { s = await bridge.getSettings() || {}; } catch (e) {}
  }
  const restored = restoreStartupProfile(s, loadTheme());
  if (restored.name !== lt.name || restored.accent !== lt.accent || restored.mode !== lt.mode)
    applyTheme(restored.name, restored.accent, restored.mode);

  // 2) 语言 / 字号 / 密度（localStorage 优先，settings 兜底）
  // 首次安装：先选语言，再开新手引导；自动更新保留设置，绝不重复弹。
  let lang = 'zh', font = null, density = null;
  let storedLang = '', sLang = '';
  let guideDone = false, guideUiSeen = false;
  try { guideDone = !!localStorage.getItem('fufumidi_guide_done'); } catch (e) {}
  try { guideUiSeen = !!localStorage.getItem('fufumidi_guide_ui4_seen'); } catch (e) {}
  let firstRunDone = !!(s && s.first_run_done);
  try { firstRunDone = firstRunDone || localStorage.getItem('fufumidi_first_run_done') === '1'; } catch (e) {}
  try {
    storedLang = localStorage.getItem('fufumidi_lang') || '';
    sLang = (s && s.lang) || '';
    const initialized = !!(storedLang || sLang || firstRunDone || guideDone || guideUiSeen || (s && s.guide_done));
    if (storedLang) lang = storedLang;
    else if (sLang) lang = sLang;
    else {
      lang = browserLang();
      if (!initialized) firstRunLangOpen.value = true;
    }
    if (storedLang || sLang || guideDone || guideUiSeen || (s && s.guide_done)) firstRunDone = true;
    font = localStorage.getItem('fufumidi_font');
    density = localStorage.getItem('fufumidi_density');
  } catch (e) { lang = (s && s.lang) || 'zh'; }
  if (!firstRunLangOpen.value) setLang(lang);
  else guidePending = true;
  /* 三件一起应用：localStorage 优先、settings 兜底（缩放同理，见 core/display.js） */
  const dp = loadDisplayPrefs();
  applyDisplayPrefs({
    font_size: font || s.font_size || dp.font_size,
    density: density || s.density || dp.density,
    ui_scale: dp.ui_scale || s.ui_scale,
  });

  applyExtras();
  // 减少动态效果（外观抽屉持久化）：启动即同步
  try { if (localStorage.getItem('fufumidi_reduce_motion') === '1') document.documentElement.classList.add('reduce-motion'); } catch (e) {}

  // 3) 完整性检验（后台静默，由设置面板警告条展示 + 一键修复）
  if (bridge && bridge.checkIntegrity) {
    bridge.checkIntegrity().then(r => {
      state.integrity = { ok: !!(r && r.ok), issues: (r && r.issues) || [], error: (r && r.error) || '' };
    }).catch(() => { state.integrity = { ok: true, issues: [], error: '' }; });
  }

  // 4) 新手引导：只有真正首次安装才自动展示；更新用户绝不重复弹。
  const guideE2E = !!(window.fuBridge && window.fuBridge.e2e);
  if (!guideE2E) {
    if (firstRunLangOpen.value) guidePending = true;
    else if (!firstRunDone && !guideDone && !guideUiSeen) welcomeGuide();
    else if (!firstRunDone) markFirstRunDone();
  }

  // 壁纸推荐只放在首页。恢复工程或操作中不再延时抢走焦点。
  if (firstRunDone && !s.wallpaper_prompt_done && !s.custom_wallpaper) {
    try { state.ui.wallpaperSuggestion = !localStorage.getItem('fufumidi_wallpaper_prompted'); }
    catch { state.ui.wallpaperSuggestion = true; }
  }

  // 6) 更新完成后首次启动：展示更新日志（对比上次记录的版本号）
  // 延后到首屏稳定后，避免远端日志请求抢启动资源
  setTimeout(() => { try { checkChangeLog(); } catch (e) {} }, 1500);

  // 7) 启动时自动检查更新：有新版则弹窗询问是否更新（仅桌面端）
  // 首屏后再检查，避免启动阶段网络/弹窗竞争
  setTimeout(() => { try { startupUpdateCheck(); } catch (e) {} }, 5000);
}

/* 更新完成后首次启动检测：当前版本 > 上次记录版本 → 展示更新日志 */
const SEEN_KEY = 'fufumidi_seen_version';
// 旧版本把版本号折算成数字存进 SEEN_KEY（major*1e6+minor*1e3+patch）。直接沿用这个数字
// 会永远大于任何 4.x 版本号，导致升级后既不弹日志、也判断不出"这次到底升没升"。
function seenFromLegacyNum(n) {
  const num = Number(n) || 0;
  if (!num) return '';
  return Math.floor(num / 1000000) + '.' + (Math.floor(num / 1000) % 1000) + '.' + (num % 1000);
}
async function checkChangeLog() {
  let ver = '';
  try { ver = await getAppVersion(); } catch (e) {}
  const cur = String(ver || '').replace(/^v/i, '');
  if (!cur) return;
  // 存字符串做语义化比较：存数字会把 4.4.0-beta.1 与 4.4.0 视作同一版本，从测试版升正式版就不弹了
  let seen = '';
  try { seen = String(localStorage.getItem(SEEN_KEY) || ''); } catch (e) {}
  if (/^\d+$/.test(seen)) seen = seenFromLegacyNum(seen);
  if (seen && cmpVersion(cur, seen) <= 0) return; // 非升级（或已展示过）
  // 先记录版本，避免展示失败导致每次启动重复弹
  try { localStorage.setItem(SEEN_KEY, cur); } catch (e) {}
  // 首次使用先完成选语言和引导。有上次版本记录时才自动展示版本差异。
  if (!seen) return;
  // 内置 changelog 为主，远端 release 说明补充内置缺失的版本
  let logs = getBuiltinChangeLogs(seen, cur);
  if (!logs.length) {
    const remote = await fetchRemoteChangeLog(cur);
    if (remote) logs = [remote];
  } else {
    // 当前版本若不在内置数据中，尝试远端补充
    if (!logs.some(g => g.ver === cur)) {
      const remote = await fetchRemoteChangeLog(cur);
      if (remote) logs = logs.concat(remote);
    }
  }
  if (!logs.length) return;
  state.changelog = { from: seen || null, to: cur, logs };
  setTimeout(() => {
    const blocked = () => !!(firstRunLangOpen.value || state.ui.guideOpen || state.dialog ||
      state.ui.wallpaperOpen || state.ui.appearanceOpen || state.ui.settingsOpen);
    if (!blocked()) { state.ui.changelogOpen = true; return; }
    const off = watch(blocked, busy => {
      if (!busy) { off(); state.ui.changelogOpen = true; }
    });
  }, 800);
}

/* 启动自动检查更新：对比当前版本，有新版则弹窗询问（仅桌面端）。
   通道（正式 / 测试）来自设置，主进程按通道给出 latest 与它实际命中的通道。 */
const installerFallback = createInstallerFallbackController({
  confirmDialog: async (cfg) => {
    // The app has a single dialog slot: wait for an unrelated modal to close
    // instead of overwriting it. `pending` in the controller blocks re-entry.
    while (state.dialog) await new Promise(resolve => setTimeout(resolve, 300));
    return app.confirmDialog(cfg);
  },
  openExternal: (url) => bridge?.update?.openExternal?.(url),
});
async function startupUpdateCheck() {
  if (!bridge || typeof bridge.updateCheck !== 'function') return;
  // ★ 通道以 settings 为权威（localStorage 会跨版本残留，见 version.js effectiveUpdateChannel）
  const userChannel = effectiveUpdateChannel(settingsStore.settings);
  let r = null;
  try { r = await bridge.updateCheck(userChannel); } catch (e) { return; }
  if (!r || !r.ok) return; // 检查失败静默，不打扰用户
  const cur = String(r.current || '');
  const latest = String(r.latest || '');
  // ★ 2026-11-07：正式通道绝不弹测试版。主进程已做硬隔离，这里是最后一道闸门
  //   （防止旧版主进程 / 镜像缓存的越界响应打扰正式用户）。
  if (!versionAllowedForChannel(userChannel, latest)) return;
  if (r.channel === 'beta' && userChannel === 'stable') return;
  if (!latest || cmpVersion(latest, cur) <= 0) return;
  await new Promise(resolve => setTimeout(resolve, 2500));
  let protection = await bridge.update?.protectionStatus?.().catch(() => null);
  while (protection?.hasTasks || state.dialog || updateBlocker() || firstRunLangOpen.value ||
         state.ui.guideOpen || state.ui.changelogOpen || state.ui.wallpaperOpen) {
    await new Promise(resolve => setTimeout(resolve, 30000));
    if (effectiveUpdateChannel(settingsStore.settings) !== userChannel) return;
    protection = await bridge.update?.protectionStatus?.().catch(() => null);
  }
  if (protection?.result?.phase === 'rollbackFailed') return;
  if (protection?.result?.phase === 'rolledBack' && protection.result.version === latest) return;
  if (effectiveUpdateChannel(settingsStore.settings) !== userChannel) return;
  const notes = String(r.notes || '').trim();
  const msg = updatePrompt(r, protection) +
    (notes ? '\n\n' + t('更新内容') + t('：') + '\n' + notes.slice(0, 200) : '');
  app.confirmDialog({ title: t('发现新版本'), msg, okText: r.plan?.kind === 'installer' ? t('完整安装包') : t('立即更新'), cancelText: t('暂不更新') })
    .then(ok => {
      if (!ok) return;
      if (!bridge || !bridge.update || typeof bridge.update.launchUpdater !== 'function') {
        app.toast(t('当前环境不支持增量更新器'), 'warn');
        return;
      }
      if (r.plan?.kind === 'installer') {
        void bridge.update.openExternal(installerDownloadUrl(r.channel, r.webSource || r.source));
        return;
      }
      const code = updateBlocker();
      if (code) { app.toast(updateFailure({ code }), 'warn'); return; }
      app.toast(t('正在下载应用更新…'));
      // 更新器要按「这个 latest 实际来自哪个通道」去下载：测试通道下若当时没有测试版，
      // latest 其实是正式版，必须用正式锚点，否则会下载错包。
      // ★ 但正式通道用户永远传 stable —— 不信任响应里的 channel 字段（可能已被污染）。
      const launchChannel = userChannel === 'stable' ? 'stable' : (r.channel || userChannel);
      let lastStep = -1;
      const stopStatus = bridge.update.onProtectionProgress?.(p => {
        if (p.phase !== 'downloading' || !p.bytes || !p.total) return;
        const pct = Math.min(100, Math.floor(p.bytes * 100 / p.total));
        const step = Math.floor(pct / 25);
        if (step === lastStep) return;
        lastStep = step;
        app.toast(t('正在下载更新包 ') + pct + '%' + transferDetails(p));
      });
      bridge.update.launchUpdater(launchChannel, latest).then(rr => {
        if (rr?.code === 'MANUAL_INSTALL') {
          void bridge.update.openExternal(installerDownloadUrl(launchChannel, r.webSource || r.source));
          return;
        }
        if (!rr || !rr.ok) {
          app.toast(updateFailure(rr), 'error');
          // Final automatic-update failure: keep the toast, then offer the same
          // official full-installer page as Settings. openExternal is only
          // called if the user explicitly accepts; the URL is derived from the
          // launch channel, never from the updater's error text.
          if (rr?.code === 'UPDATE_FAILED') void installerFallback.offer(rr, launchChannel, latest, r.webSource || r.source);
        }
      }).catch(error => app.toast(updateFailure({ error: error.message }), 'error')).finally(() => stopStatus?.());
    });
}

// 全局 Web 弹窗（confirm/alert/prompt）提交/取消
function submitDialog() {
  if (!state.dialog) return;
  if (state.dialog.kind === 'prompt') app.dialogResolve(state.dialog.value);
  else app.dialogResolve(true);
}
function cancelDialog() {
  app.dialogCancel();
}

// 导入目标歌单选择浮层：默认选中当前激活歌单（真实歌单），否则仅全部曲目
const importTarget = ref('all');
const newImportPlName = ref('');
watch(() => state.importPick, (v) => {
  if (v) {
    const active = playlistStore.activePlaylist;
    importTarget.value = active ? active.id : 'all';
    newImportPlName.value = '';
  }
});
function confirmImportTargetModal(targetId) {
  app.confirmImportTarget(targetId, newImportPlName.value);
}
function cancelImportTargetModal() {
  app.cancelImportTarget();
}

/* ---------------- 方向键：短按=按步长跳；长按=倍数播放（用户 2026-10-14）----------------
   为什么这样分派：短按要"精确挪一小段"，长按要"快速掠过"。
   · → 长按：临时把播放速度切到 N 倍（player.setScale，工程 BPM 不动）；
   · ← 长按：**快退且不出声** —— MIDI 播放器不能倒放，只能反复 seek，
     所以先把播放暂停（记住原来是否在播），松手后再从新位置继续。
   抽成 core/transport_keys.js 的纯函数是为了能单测（holdRate / seekTarget）。 */
let _holdTimer = null;
let _rewindTimer = null;
let _heldDir = 0;
let _heldCode = '';
let _heldChord = '';
let _heldSong = null;
let _wasPlaying = false;

function _clearHoldTimers() {
  if (_holdTimer) { clearTimeout(_holdTimer); _holdTimer = null; }
  if (_rewindTimer) { clearInterval(_rewindTimer); _rewindTimer = null; }
}

function _endHold() {
  _clearHoldTimers();
  const dir = _heldDir;
  _heldDir = 0;
  _heldChord = _heldCode = '';
  const sameSong = _heldSong === state.currentId;
  _heldSong = null;
  if (!dir) return;
  if (dir > 0) {
    app.setTemporaryRate(1);            // 恢复原速（state.tempo 从未被改过）
  } else if (_wasPlaying && sameSong && !state.playing) {
    app.togglePlay();                   // 快退结束：恢复播放（从新位置继续）
  }
  _wasPlaying = false;
}

function onSeekKey(e, dir) {
  if (e.repeat || _heldDir === dir) return;      // 长按的重复事件交给定时器
  _endHold();                                   // 换了方向：先收尾上一次
  _heldDir = dir;
  _heldCode = e.code || e.key;
  _heldChord = eventShortcut(e);
  _heldSong = state.currentId;
  APP_SEEK_STEP(dir);                           // 短按立刻跳一步（手感：按下去就有反应）
  if (state.isAudio) return;                    // 音频曲目不做倍数播放（那是音频元素的语速）
  _holdTimer = setTimeout(() => {
    _holdTimer = null;
    if (_heldDir !== dir) return;
    if (dir > 0) {
      app.setTemporaryRate(playbackPrefs.holdRate);
    } else {
      _wasPlaying = !!state.playing;
      if (_wasPlaying) app.togglePlay();        // 快退不出声
      const multiplier = Math.max(1, Number(playbackPrefs.holdRate) || 1) * .1;
      _rewindTimer = setInterval(() => {
        app.seekByStep(-1, multiplier);
      }, 100);
    }
  }, playbackPrefs.holdDelayMs);
}

function onKeyUp(e) {
  if (!_heldDir) return;
  const modifier = e.key === 'Control' ? 'Ctrl' : e.key;
  if ((e.code || e.key) === _heldCode || _heldChord.split('+').slice(0, -1).includes(modifier)) _endHold();
}

const offShortcuts = onShortcutsChange(_endHold);
watch(() => state.currentId, () => { if (_heldDir && _heldSong !== state.currentId) _endHold(); });

function onPracticeReturn(e) {
  if (state.ui.dotOpen || document.querySelector('[data-rhythm-stage]')) return;
  if (state.ui.guideOpen || !hasPractice(state)) return;
  const panel = hasPractice(state, 'update') ? 'update' : hasPractice(state, 'appearance') ? 'appearance' : '';
  if (!matchesPracticeReturn(e, panel)) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  state.ui.guideOpen = true;
}

function onKey(e) {
  if (state.ui.dotOpen || document.querySelector('[data-rhythm-stage]')) return;
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.__fromGlobalHotkey) return;
  if (e.key === 'Escape') {
    _endHold();
    // Disabling the last exercise key can move focus to BODY. The browser still
    // dispatches cancel to the topmost dialog *after* keydown.
    if (document.querySelector('dialog[open]')) return;
    if (state.ui.paletteOpen || state.ui.settingsOpen || state.ui.themesOpen || state.ui.guideOpen || state.ui.changelogOpen) {
      state.ui.paletteOpen = false;
      state.ui.settingsOpen = false;
      state.ui.themesOpen = false;
      state.ui.guideOpen = false;
      state.ui.changelogOpen = false;
    } else if (workModeActive.value && !firstRunLangOpen.value && canExitWorkMode(e, state, document)) {
      // An active editor may consume Escape to end a drag or clear a selection.
      requestAnimationFrame(() => {
        if (!e.defaultPrevented && workModeActive.value) workMode.leave();
      });
    }
    return;
  }
  const action = matchShortcut(e);
  if (!action || action.startsWith('tab')) return; // 标签栏自行管理弹出面板和焦点。
  e.preventDefault();
  e.stopImmediatePropagation();
  if (action === 'seekBack' || action === 'seekForward') {
    onSeekKey(e, action === 'seekForward' ? 1 : -1);
    return;
  }
  if (action === 'toggle') togglePlay();
  else if (action === 'loop') toggleLoop();
  else if (action === 'metro') toggleMetro();
  else if (action === 'tempoUp') setTempo(state.tempo + 0.05);
  else if (action === 'tempoDown') setTempo(state.tempo - 0.05);
  else if (action === 'next') void playNeighbor(1);
  else if (action === 'prev') void playNeighbor(-1);
  else if (action === 'cycleMode') app.cyclePlayMode();
  else if (action === 'palette') state.ui.paletteOpen = !state.ui.paletteOpen;
  else if (action === 'guide') state.ui.guideOpen = true;
  else if (action.startsWith('view')) {
    const id = shortcutView(action);
    if (id) app.setView(id);
  } else if (action.startsWith('playlist')) {
    const list = playlistStore.playlists[Number(action.slice(8)) - 1];
    if (list) { playlistStore.select(list.id); app.setView('music'); }
  }
}

/** 上一首 / 下一首：走 store 的邻居选择（已按播放模式处理随机/单曲/列表循环） */
async function playNeighbor(dir) {
  const id = app.pickNeighborId(dir);
  if (!id) return;
  await app.playSongById(id, 'follow');
}

/* ---------------- 操作系统级全局热键（用户自己录制，默认不注册） ----------------
   主进程 globalShortcut 已确定动作。直接执行一次，不能再向录制器或调教编辑器
   广播合成按键，否则同一次全局热键也会触发第二个播放器。 */
let _hotkeyOff = null;
function setupGlobalHotkeys() {
  const b = window.fuBridge;
  if (!b || typeof b.onHotkeyAction !== 'function') return;
  _hotkeyOff = b.onHotkeyAction((act) => {
    if (document.querySelector('[data-rhythm-stage]')) return;
    try {
      if (act === 'toggle') togglePlay();
      else if (act === 'next') void playNeighbor(1);
      else if (act === 'prev') void playNeighbor(-1);
      else if (act === 'cycleMode') state.cyclePlayMode();
      else if (act === 'plPrev') stepPlaylist(-1);
      else if (act === 'plNext') stepPlaylist(1);
    } catch (e) { /* 全局热键不该因为某个动作报错就死掉 */ }
  });
}

/** 在自建歌单之间走一步（全局热键用）；虚拟视图（全部曲目/收藏…）下从第一个歌单开始 */
function stepPlaylist(dir) {
  const list = playlistStore.playlists || [];
  if (!list.length) return;
  const cur = list.findIndex((p) => p.id === playlistStore.activePlaylistId);
  const next = cur < 0
    ? (dir > 0 ? 0 : list.length - 1)
    : (cur + dir + list.length) % list.length;
  playlistStore.select(list[next].id);
  app.setView('music');
  app.toast(list[next].name, 'ok');
}

function onBeforeUnload() {
  // 尽力冲刷 SQLite 写队列；主进程退出前还有宽限期兜底
  playlistStore.flushDb();
}

onMounted(() => setupGlobalHotkeys());

// P1-5：输入框/下拉/文本域只有 placeholder 当标签，读屏器读不到名字。
// 不逐文件改 68 处；运行期给没有 label 的控件补 aria-label（placeholder/title），
// 新增浮层由 MutationObserver 继续补。
let _a11yObserver = null;
function labelA11yFields(root) {
  const scope = root && root.querySelectorAll ? root : document;
  for (const el of scope.querySelectorAll('input, textarea, select')) {
    if (el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby') || el.closest('label')) continue;
    const text = el.getAttribute('placeholder') || el.getAttribute('title') || '';
    if (text) el.setAttribute('aria-label', text);
  }
}
onMounted(() => {
  labelA11yFields();
  try {
    _a11yObserver = new MutationObserver((list) => {
      for (const m of list) for (const n of m.addedNodes) if (n.nodeType === 1) labelA11yFields(n);
    });
    _a11yObserver.observe(document.body, { childList: true, subtree: true });
  } catch (e) {}
});
onBeforeUnmount(() => { try { _a11yObserver && _a11yObserver.disconnect(); } catch (e) {} _a11yObserver = null; });

/* E2E 测试钩子（scripts/e2e）：只在 FUFUMIDI_E2E=1 的实例里注册，正常安装版不存在。
   用途：让交互回放能在**隔离数据根**里造一首最小 MIDI，从而进入编辑页/跑手势脚本，
   不依赖用户曲库。接口刻意做小：hasSong / importMidi / songCount。 */
onMounted(() => {
  try { installSfxClicks(); } catch (e) {}
  try {
    if (!window.fuBridge || !window.fuBridge.e2e) return;
    window.__fufumidiE2E = {
      hasSong: () => !!(app.currentSong && app.currentSong.song),
      song: () => (app.currentSong && app.currentSong.song) || null,
      songCount: () => (Array.isArray(app.songs) ? app.songs.length : 0),
      importMidi: (name, bytes) => app.importFiles([{ name: String(name || 'e2e.mid'), bytes: new Uint8Array(bytes) }]),
    };
  } catch (e) { /* 测试钩子失败不影响应用 */ }
});
onBeforeUnmount(() => { if (_hotkeyOff) { try { _hotkeyOff(); } catch (e) {} _hotkeyOff = null; } });

/* ---------------- GPU 安装常驻通知条 ---------------- */
let offPluginUi = null;
let offGpuProg = null;
let gpuBarTimer = null;
let offUpdateProg = null;
let offOpenFile = null;  // 双击 .mid 关联打开的订阅取消函数
let offDlProg = null;   // 模型下载进度订阅取消函数（此前未声明，严格模式下赋值抛 ReferenceError，
                        // 中断 onMounted 后续初始化：更新进度订阅/键盘快捷键/退出前 SQLite 落盘）
let updLastPct = -1;
// 安装进度（任意页面都可见）：App.vue 全局订阅 gpu:progress 写入 store
function onGpuProgressGlobal(p) {
  if (!p) return;
  const gi = state.gpuInstall;
  if (p.done) gi.percent = 100;
  else if (p.percent != null && p.percent >= 0) gi.percent = p.percent;
  if (p.kind === 'rvc') {
    if (p.phase === 'download') {
      const mb = bytes => (bytes / 1e6).toFixed(1);
      gi.text = p.text + ' · ' + mb(p.received) + ' / ' + mb(p.total) + ' MB';
    } else if (p.phase === 'unpack') gi.text = t('正在解压 RVC 依赖');
    else if (p.phase === 'verify') gi.text = t('正在验证 RVC 推理包');
  } else if (p.text) gi.text = String(p.text);
  if (p.error) gi.error = t(String(p.error));
}
// 安装中常驻显示；完成后保留 10 秒展示结果。用户手动收起后不再弹出。
const gpuBarVisible = computed(() => {
  const gi = state.gpuInstall;
  if (gi.dismissed) return false;
  return gi.active || (gi.done && Date.now() - gi.ts < 10000);
});
watch(() => state.gpuInstall.done, (v) => {
  clearTimeout(gpuBarTimer);
  if (!v) return;
  state.gpuInstall.ts = Date.now();
  gpuBarTimer = setTimeout(() => { state.gpuInstall.done = false; }, 10000);
});
/* 富提示里的动作按钮：点完就收起提示（动作本身可能切视图/开设置） */
function runToastAction() {
  const a = state.toastMsg && state.toastMsg.action;
  state.toastDismiss();
  if (a && typeof a.run === 'function') { try { a.run(); } catch (e) { /* 动作失败不影响提示收起 */ } }
}
function openGpuSettings() {
  state.ui.settingsTab = 'gpu';
  state.ui.settingsOpen = true;
}
function dismissGpuBar() {
  clearTimeout(gpuBarTimer);
  // 只收起浮层，不影响后台任务（安装/下载继续，可在「设置 → GPU」查看状态）；
  // 标记 dismissed 后进度事件不会再把浮层弹回来（原先 active 时直接 return，× 点不动）
  if (state.gpuInstall.active) { state.gpuInstall.dismissed = true; return; }
  state.gpuInstall.done = false;
}

/* ---------------- 模型下载：顶部通知条（任意页面可见） ---------------- */
const dlProg = reactive({});            // id -> {active, percent, speed, received, total, done, error}
const dlModelNames = ref({});
const dlPeek = ref(false);              // 收起为顶部细条（露出一点）
const dlExpanded = ref(false);          // 点击展开详细下载数据
let dlHideTimer = null;
let prevDlCount = 0;
const activeDls = computed(() => Object.entries(dlProg).filter(([id, v]) => v && v.active).map(([id, v]) => ({ id, ...v, name: (dlModelNames.value[id] && dlModelNames.value[id].name) || id })));
const overallPct = computed(() => { const d = activeDls.value; if (!d.length) return 0; return Math.round(d.reduce((s, x) => s + (x.percent || 0), 0) / d.length); });
async function ensureDlNames() {
  try { const arr = await bridge.modelList() || []; const m = {}; for (const x of arr) if (x && x.id) m[x.id] = x; dlModelNames.value = m; } catch (e) {}
}
function applyDl(p) {
  if (!p || !p.id) return;
  const cur = dlProg[p.id] || {};
  dlProg[p.id] = {
    ...cur, ...p,
    active: !!(p.done ? false : (p.active !== false ? (cur.active !== false) : true)),
  };
  // DiffSinger AI 声库（id 前缀 dsms:）不在 modelList 里，展示名直接用主进程发来的 label
  // （形如「神里绫华（原神）」），避免全局条只显示裸 id。
  if (p.label) dlModelNames.value[p.id] = { ...(dlModelNames.value[p.id] || {}), name: p.label };
  if (p.done) dlProg[p.id].active = false;
  if (p.error) dlProg[p.id].active = false;
  if (p.done) ensureDlNames();
  const c = activeDls.value.length;
  if (c > prevDlCount && !dlExpanded.value) { dlPeek.value = false; armHide(); }   // 新下载开始：弹出并重新计时
  prevDlCount = c;
  if (c === 0) { dlPeek.value = false; dlExpanded.value = false; }
}
function armHide() {
  clearTimeout(dlHideTimer);
  dlHideTimer = setTimeout(() => { if (!dlExpanded.value) dlPeek.value = true; }, 5000);
}
function revealDl() { if (dlPeek.value) dlPeek.value = false; armHide(); }
function onDlLeave() { if (!dlExpanded.value) armHide(); }
function toggleDl() {
  if (dlPeek.value) { revealDl(); return; }
  dlExpanded.value = !dlExpanded.value;
  if (dlExpanded.value) clearTimeout(dlHideTimer); else armHide();
}
function cancelDl(id) {
  // DiffSinger AI 声库走独立取消通道（modelCancel 只认常规模型 id）
  if (typeof id === 'string' && id.startsWith('dsms:')) {
    if (bridge && bridge.diffsingerMsCancelDownload) bridge.diffsingerMsCancelDownload(id.slice(5));
  } else if (bridge && bridge.modelCancel) bridge.modelCancel(id);
  dlProg[id] = { ...(dlProg[id] || {}), active: false, paused: true };
}
function dlHuman(n) { if (!n) return '—'; if (n >= 1e9) return (n / 1e9).toFixed(2) + ' GB'; if (n >= 1e6) return (n / 1e6).toFixed(0) + ' MB'; if (n >= 1e3) return (n / 1e3).toFixed(0) + ' KB'; return n + ' B'; }
function dlSpeed(bps) { if (!bps) return ''; return bps >= 1e6 ? (bps / 1e6).toFixed(1) + ' MB/s' : (bps / 1e3).toFixed(0) + ' KB/s'; }

onMounted(() => {
  startTickLoop();
  // 曲终自动切歌（播放模式：顺序/随机/单曲循环/列表循环）
  window.__fufumidiAutoNext = () => { try { state.handleTrackEnd(); } catch (e) {} };
  // settings 尽早加载（同步 active_soundfont 引用）：restoreSongs→selectSong→ensureAudio
  // 会读该引用选择音色库，曾因晚于音频初始化导致重启后回退内置音色（另有 localStorage 兜底）
  loadWallpaper();
  Promise.resolve(restoreSongs()).finally(() => {
    // 曲库列表已就位 = 首页不再是空的：现在才通知启动页收尾
    signalUiReadyAfterPaint();
  });
  setTimeout(restoreSessionView, 350);   // 等首屏路由/曲库恢复稳定后再套用会话
  initGlobal();
  offPluginUi = bridge?.plugins?.onUi?.(event => {
    if (event?.name === '__toast') showPluginNotice(app, event.id, event.payload);
  });
  if (bridge && bridge.onGpuProgress) offGpuProg = bridge.onGpuProgress(onGpuProgressGlobal);
  // 模型下载进度（顶部通知条）
  if (bridge && bridge.onModelProgress) offDlProg = bridge.onModelProgress(applyDl);
  // ★ 双击 .mid（文件关联）打开：主进程把文件内容经 'open-file' 发过来。
  //   此前**整个前端没有任何地方订阅它** —— 消息发出去没人收，双击等于完全没反应。
  //   实测复现：双击后应用开在首页、曲库里找不到该曲目、既不加载也不播放。
  if (bridge && bridge.onOpenFile) {
    offOpenFile = bridge.onOpenFile(async (bytes, name) => {
      try { await app.importFiles([{ name: name, bytes: bytes }]); }
      catch (e) { try { app.toast(t('打开失败：') + ((e && e.message) || e), 'warn'); } catch (e2) {} }
    });
    // 兜底：冷启动时主进程的 600ms 定时器可能早于本订阅，那一次 send 会永久丢失。
    // 所以再主动取一次「待打开的文件」（取走即清；重复导入由 importFiles 的指纹去重兜住）。
    // （onMounted 的回调不是 async，所以这里用 IIFE 包一层才允许 await）
    if (bridge.takePendingOpenFile) {
      (async () => {
        try {
          const pend = await bridge.takePendingOpenFile();
          if (pend && pend.bytes) await app.importFiles([{ name: pend.name, bytes: new Uint8Array(pend.bytes) }]);
        } catch (e) {}
      })();
    }
  }
  ensureDlNames();
  // 更新包下载进度提示（主进程预下载阶段）
  if (bridge && bridge.onUpdateProgress) {
    offUpdateProg = bridge.onUpdateProgress((p) => {
      if (!p) return;
      const pct = p.percent;
      if (p.done) { updLastPct = -1; app.toast(t('更新包已下载，正在安装…')); }
      else if (pct != null && pct >= 0 && pct >= updLastPct + 5) { updLastPct = pct; app.toast(t('正在下载更新包 ') + pct + '%' + transferDetails(p)); }
    });
  }
  window.addEventListener('keydown', onPracticeReturn, true);
  window.addEventListener('keydown', onKey);
  window.addEventListener('keyup', onKeyUp, true);
  window.addEventListener('blur', _endHold);            // 切窗口时别把倍率/快退留在半路上
app.setSkipNotice((from, to) => app.toast(t('已跳过 ') + Math.round(to - from) + t(' 秒空白')));
  // 关窗/刷新前保存播放断点
  window.addEventListener('beforeunload', () => { try { state.saveResumePos(); } catch (e) {} });
  // 托盘控制（播放/暂停、下一首）
  if (bridge && bridge.onTrayControl) bridge.onTrayControl((act) => {
    if (act === 'playpause') app.togglePlay();
    else if (act === 'next') app.skip(1);
  });
  // 退出/刷新前冲刷 SQLite 写队列，避免歌单/收藏最后一步未落盘
  window.addEventListener('beforeunload', onBeforeUnload);
});
onBeforeUnmount(() => {
  stopTickLoop();
  offPluginUi?.();
  offPluginUi = null;
  if (offGpuProg) { try { offGpuProg(); } catch (e) {} offGpuProg = null; }
  if (offUpdateProg) { try { offUpdateProg(); } catch (e) {} offUpdateProg = null; }
  if (offDlProg) { try { offDlProg(); } catch (e) {} offDlProg = null; }
  if (offOpenFile) { try { offOpenFile(); } catch (e) {} offOpenFile = null; }
  clearTimeout(gpuBarTimer);
  clearTimeout(dlHideTimer);
  window.removeEventListener('keydown', onPracticeReturn, true);
  window.removeEventListener('keydown', onKey);
  window.removeEventListener('keyup', onKeyUp, true);
  window.removeEventListener('blur', _endHold);
  offShortcuts();
  _endHold();
  window.removeEventListener('beforeunload', onBeforeUnload);
});
</script>

<template>
  <CloseWindowPrompt v-if="bridge?.windowControls" />
  <template v-if="wpEnabled && wpProvider === 'wallpaper-engine' && wpWeUrl">
    <iframe ref="weFrame" class="app-wallpaper app-wallpaper-engine" :style="wallpaperStyle" :src="wpWeUrl" allow="autoplay" @load="syncWePause"></iframe>
  </template>
  <template v-else-if="wpEnabled && wpUrl">
    <img v-if="wpKind === 'image'" :key="wpUrl" class="app-wallpaper" :src="wpUrl" alt="" :style="wallpaperStyle" />
    <video v-else :key="wpUrl" ref="bgVideo" class="app-wallpaper" :src="wpUrl" autoplay muted playsinline preload="auto" :style="wallpaperStyle" @timeupdate="onBgTime"></video>
  </template>
  <div class="app-shell" :style="{ '--sidebar-w': state.sidebarWidth + 'px' }" :class="{ 'rhythm-view': state.view==='rhythm', 'side-collapsed': state.view==='rhythm' ? !state.rhythmSidebarOpen : !state.sidebarOpen, 'no-player': !state.playerbarOpen || workModeActive, 'work-mode': workModeActive, 'wallpaper-on': wpEnabled && (wpUrl || wpWeUrl), resizing: state.sidebarResizing, immersive: state.ui.immersive }">
    <PrimaryRail />
    <SideBar />
    <TopBar />
    <div class="work-area">
    <main class="app-main">
      <router-view v-slot="{ Component }">
        <Transition :css="false" @before-enter="resetMainScroll" @enter="showView">
          <KeepAlive>
            <component :is="Component" />
          </KeepAlive>
        </Transition>
      </router-view>
    </main>
    <TaskCenter />
    </div>
    <Transition name="pb">
      <PlayerBar v-if="state.playerbarOpen" />
    </Transition>
    <!-- 全应用唯一的提示出口（P1-4）：普通提示是胶囊，带「下一步/详情/动作」时是卡片 -->
    <!-- 过渡挂在 .toast 上：外层容器常驻，提示消失时才有退场动画（见 motion.css 的 .toast-*） -->
    <div class="toast-wrap" role="status" aria-live="polite">
      <Transition name="toast">
      <div v-if="state.toastMsg && state.toastMsg.msg" :key="state.toastMsg.id || state.toastMsg.msg" class="toast" :class="[state.toastMsg.type, { rich: state.toastMsg.rich }]">
        <div class="toast-body">
          <div class="toast-line">
            <span>{{ state.toastMsg.msg }}</span>
            <button v-if="state.toastMsg.action" class="toast-act" @click="runToastAction">{{ state.toastMsg.action.label }}</button>
            <button v-if="state.toastMsg.detail" class="toast-more" @click="state.toastExpand()">{{ state.toastMsg.expanded ? t('收起') : t('详情') }}</button>
            <button v-if="state.toastMsg.rich" class="toast-x" :title="t('关闭')" @click="state.toastDismiss()">×</button>
          </div>
          <div v-if="state.toastMsg.hint" class="toast-hint">{{ state.toastMsg.hint }}</div>
          <pre v-if="state.toastMsg.expanded && state.toastMsg.detail" class="toast-detail">{{ state.toastMsg.detail }}</pre>
        </div>
      </div>
      </Transition>
    </div>

    <!-- GPU 安装常驻通知条：任意页面可见，点击跳转设置 → GPU -->
    <Transition name="ov">
      <div v-if="gpuBarVisible" class="gpu-bar" :class="{ err: state.gpuInstall.done && !state.gpuInstall.ok }" role="status" @click="openGpuSettings">
        <Icon :name="state.gpuInstall.done ? (state.gpuInstall.ok ? 'zap' : 'close') : 'zap'" :size="17" />
        <div class="gpu-bar-body">
          <div class="gpu-bar-title">
            <template v-if="state.gpuInstall.kind === 'rvc'">
              {{ state.gpuInstall.done ? (state.gpuInstall.ok ? t('RVC 推理包安装完成') : state.gpuInstall.error === t('已取消安装') ? t('已取消安装') : t('RVC 推理包安装失败')) : t('正在安装 RVC 推理包') }}
            </template>
            <template v-else>{{ state.gpuInstall.done
              ? (state.gpuInstall.ok ? t('GPU 加速安装完成') : t('GPU 加速安装失败'))
              : t('正在安装 GPU 加速') + (state.gpuInstall.kind ? t('（') + state.gpuInstall.kind.toUpperCase() + t('）') : '') }}</template>
          </div>
          <div v-if="!state.gpuInstall.done" class="gpu-bar-track">
            <div class="gpu-bar-fill" :style="{ transform: 'scaleX(' + ((Math.min(100, state.gpuInstall.percent || 0)) / 100) + ')' }"></div>
          </div>
          <div v-else-if="state.gpuInstall.error !== t('已取消安装')" class="gpu-bar-msg">{{ state.gpuInstall.ok ? t('增强包已就绪，点击查看详情') : (state.gpuInstall.error || t('安装失败，点击查看详情')) }}</div>
          <div v-if="!state.gpuInstall.done && state.gpuInstall.text && state.gpuInstall.text !== t('正在安装 RVC 推理包')" class="gpu-bar-tip">{{ state.gpuInstall.text }}</div>
        </div>
        <button class="gpu-bar-x" :title="t('关闭')" :aria-label="t('关闭')" @click.stop="dismissGpuBar"><Icon name="close" :size="13" /></button>
      </div>
    </Transition>

    <!-- 模型下载：顶部通知条（5 秒无人触碰收起为顶部细条，悬停下滑，点击展开详情） -->
    <Transition name="dlnoti">
      <div v-if="activeDls.length" class="dl-noti" :class="{ peek: dlPeek }">
        <div class="dl-stack" :class="{ open: dlExpanded }" @mouseenter="revealDl" @mouseleave="onDlLeave">
          <button class="dl-bar" @click="toggleDl">
            <Icon name="download" :size="15" />
            <b class="dl-anypct">{{ overallPct }}%</b>
            <span class="dl-cnt">{{ activeDls.length }} {{ t('个下载中') }}</span>
            <i class="dl-caret">{{ dlExpanded ? '▲' : '▼' }}</i>
          </button>
          <div class="dl-panel">
            <div v-for="d in activeDls" :key="d.id" class="dl-item">
              <div class="dl-name" :title="d.id">{{ d.name }}</div>
              <!-- 主进程在测速后会发 text（如「选用 国内源 CNB（cnb.cool）（31.2 MB/s）」）。
                   此前这条信息只进内存、界面从不显示，用户无法确认是否真走了国内源。 -->
              <div v-if="d.text" class="dl-src" :title="d.text">{{ d.text }}</div>
              <div class="dl-pbar"><i :style="{ transform: 'scaleX(' + (((d.percent || 0)) / 100) + ')' }"></i></div>
              <div class="dl-meta">
                <span class="pct">{{ (d.percent || 0) }}%</span>
                <span v-if="d.speed" class="spd">⚡ {{ dlSpeed(d.speed) }}</span>
                <span class="sz">{{ dlHuman(d.received) }} / {{ dlHuman(d.total) }}</span>
                <button class="btn sm ghost danger" style="margin-left:auto" @click.stop="cancelDl(d.id)">{{ t('取消') }}</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </Transition>

    <!-- 全局系统功能浮层 -->
    <Transition name="ov">
      <SettingsPanel v-if="state.ui.settingsOpen" />
    </Transition>
    <Transition name="ov">
      <ThemeLibrary v-if="state.ui.themesOpen" />
    </Transition>
    <Transition name="ov">
      <WallpaperGallery v-if="state.ui.wallpaperOpen" />
    </Transition>
    <Transition name="ov">
      <CommandPalette v-if="state.ui.paletteOpen" />
    </Transition>
    <Transition name="ov">
      <AppearancePanel v-if="state.ui.appearanceOpen" />
    </Transition>
    <Transition name="ov">
      <LanguageWelcome v-if="firstRunLangOpen" @done="finishLanguage" />
    </Transition>
    <Transition name="ov">
      <GuideOverlay v-if="state.ui.guideOpen" :welcome="guideIntro" />
    </Transition>
    <Transition name="ov">
      <ChangeLogOverlay v-if="state.ui.changelogOpen" />
    </Transition>
    <!-- 批量导出 MusicXML：乐谱工具栏与曲库批量栏共用同一个全局弹窗 -->
    <XmlBatchExport />
  </div>

  <!-- Zilux2 式顶部通栏：沉浸模式（顶栏收起 / 真全屏）下鼠标靠近窗口上沿时滑下，保留拖动与窗口三键 -->
  <DotAssistant v-if="state.ui.dotOpen" />
  <WindowPeekBar :active="!!state.ui.immersive" />

  <!-- 全局 Web 弹窗：统一替代 window.confirm / alert / prompt -->
  <Teleport to="body">
    <Transition name="ov">
      <div v-if="state.dialog" class="ed-modal-mask" v-focus-trap role="dialog" aria-modal="true" :aria-label="state.dialog.title" @click.self="cancelDialog" @keydown.esc="cancelDialog">
        <div class="ed-modal" style="width:min(380px,92vw)">
          <div class="ed-modal-head">
            <b>{{ state.dialog.title }}</b>
            <button class="icon-btn" style="margin-left:auto" :title="t('关闭')" :aria-label="t('关闭')" @click="cancelDialog"><Icon name="close" :size="14" /></button>
          </div>
          <div class="small" style="padding:var(--sp-1) 2px;line-height:1.6;color:var(--ink);white-space:pre-wrap;overflow-wrap:anywhere;max-height:50vh;overflow:auto" tabindex="0">{{ state.dialog.msg }}</div>
          <input v-if="state.dialog.kind === 'prompt'" id="global-prompt-input" name="global-prompt-input" v-model="state.dialog.value" class="text-input" style="width:100%" :aria-label="state.dialog.title" @keydown.enter.prevent="submitDialog" @keydown.esc.stop="cancelDialog" />
          <div class="ed-modal-foot">
            <button v-if="state.dialog.kind !== 'alert'" class="btn sm ghost" @click="cancelDialog">{{ state.dialog.cancelText || t('取消') }}</button>
            <button class="btn sm primary" @click="submitDialog">{{ state.dialog.okText || t('确定') }}</button>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>

  <!-- 导入目标歌单选择：按钮/拖放/命令面板导入前询问归入哪个歌单（含批量） -->
  <Teleport to="body">
    <Transition name="ov">
      <div v-if="state.importPick" class="ed-modal-mask" role="dialog" aria-modal="true" :aria-label="t('导入到歌单')" @click.self="cancelImportTargetModal" @keydown.esc="cancelImportTargetModal">
        <div class="ed-modal" style="width:min(360px,92vw)">
          <div class="ed-modal-head">
            <b>{{ t('导入到歌单') }}</b>
            <button class="icon-btn" style="margin-left:auto" :title="t('关闭')" :aria-label="t('关闭')" @click="cancelImportTargetModal"><Icon name="close" :size="14" /></button>
          </div>
          <div class="small" style="padding:0 2px;line-height:1.6;color:var(--ink)">
            {{ t('选择导入 ') + state.importPick.items.length + t(' 个文件到：') }}
          </div>
          <div class="imp-pl-list">
            <label class="imp-pl-item">
              <input type="radio" v-model="importTarget" value="all" />
              <span>{{ t('全部曲目（仅加入资料库）') }}</span>
            </label>
            <label class="imp-pl-item" v-for="pl in playlistStore.playlists" :key="pl.id">
              <input type="radio" v-model="importTarget" :value="pl.id" />
              <span>{{ pl.name }}</span>
            </label>
          </div>
          <div class="imp-pl-new">
            <input v-model="newImportPlName" class="text-input" style="flex:1;min-width:0" :placeholder="t('或输入新歌单名并新建…')" @keydown.enter.prevent="confirmImportTargetModal('__new__')" />
            <button class="btn sm" style="padding:var(--sp-1) var(--sp-3)" @click="confirmImportTargetModal('__new__')">{{ t('新建并导入') }}</button>
          </div>
          <div class="ed-modal-foot">
            <button class="btn sm ghost" @click="cancelImportTargetModal">{{ t('取消') }}</button>
            <button class="btn sm primary" @click="confirmImportTargetModal(importTarget)">{{ t('确定') }}</button>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
/* Preserve dock settings, task notifications, player state and native titlebar. */
/* Give piano rolls the available width without changing the saved layout.
   Keep the navigation rail in normal mode, including during workbench switches. */
.app-shell:not(.work-mode,.immersive):has(.studio-host:is(.work-roll,.work-edit),.group-page.creation-open) {
  grid-template-columns:64px 0 minmax(0,1fr);
  grid-template-rows:var(--topbar-h) minmax(0,1fr) 0;
  transition:none;
}
.app-shell:has(.studio-host:is(.work-roll,.work-edit),.group-page.creation-open) > :is(.sidebar,.playerbar),
.app-shell:has(.studio-host:is(.work-roll,.work-edit),.group-page.creation-open) > .work-area :deep(.task-center) { display:none; }
.app-shell.work-mode {
  grid-template-columns: 0 0 minmax(0,1fr);
  grid-template-rows: var(--topbar-h) minmax(0,1fr) 0;
}
.app-shell.work-mode > :is(.primary-rail,.sidebar,.playerbar),
.app-shell.work-mode > .work-area :deep(.task-center) { display:none; }
/* 全局 Web 弹窗（与 SideBar/ViewEdit 的 ed-modal 一致） */
.ed-modal-mask { position: fixed; inset: 0; background: rgba(10,10,10,0.35); display: flex; align-items: center; justify-content: center; z-index: var(--z-modal); }
.ed-modal { width: min(380px, 92vw); background: var(--canvas); border-radius: var(--r-lg); box-shadow: 0 24px 64px rgba(16,24,40,0.2); padding: var(--sp-4); display: flex; flex-direction: column; gap: var(--sp-3); }
.ed-modal-head { display: flex; align-items: center; gap: var(--sp-3); font-size: var(--fs-lg); color: var(--ink); }
.ed-modal-head b { font-size: var(--fs-lg); }
.ed-modal-foot { display: flex; justify-content: flex-end; gap: var(--sp-2); }
.imp-pl-list { display: flex; flex-direction: column; gap: var(--sp-1); max-height: 260px; overflow-y: auto; }
.imp-pl-item { display: flex; align-items: center; gap: var(--sp-2); padding: var(--sp-2) var(--sp-3); border: 1px solid var(--border); border-radius: var(--r-md); cursor: pointer; font-size: var(--fs-lg); color: var(--ink); }
.imp-pl-item:has(input:checked) { border-color: var(--brand); background: var(--brand-soft); }
.imp-pl-item input:checked + span { color: var(--brand); font-weight: 600; }
.imp-pl-item input { accent-color: var(--brand); }
.imp-pl-new { display: flex; gap: var(--sp-2); align-items: center; }

/* GPU 安装常驻通知条 */
.gpu-bar { position: fixed; right: 16px; bottom: calc(var(--playerbar-h) + 8px); z-index: var(--z-float); width: min(340px, 90vw);
  display: flex; align-items: flex-start; gap: var(--sp-3); padding: var(--sp-3) var(--sp-4); border-radius: var(--r-md);
  background: var(--canvas, var(--surface)); border: 1px solid var(--border, rgba(0,0,0,.12));
  box-shadow: 0 12px 32px rgba(16,24,40,.18); cursor: pointer; }
/* 播放栏收起时（no-player）通知条贴底，避免悬空 */
.app-shell.no-player .gpu-bar { bottom: 16px; }
.gpu-bar > svg { color: var(--brand, var(--data-6)); margin-top: 1px; flex: none; }
.gpu-bar.err > svg { color: var(--t-err); }
.gpu-bar-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: var(--sp-2); }
.gpu-bar-title { font-size: var(--fs-md); font-weight: 600; color: var(--ink, var(--ink)); }
.gpu-bar-track { height: 6px; border-radius: var(--r-sm); background: var(--border, rgba(0,0,0,.1)); overflow: hidden; }
.gpu-bar-fill { height: 100%; background: linear-gradient(90deg, var(--accent), var(--accent2)); transition: transform var(--motion-base) var(--ease-out); }
.gpu-bar.err .gpu-bar-fill { background: var(--t-err); }
.gpu-bar-msg { font-size: var(--fs-sm); color: var(--text-muted, var(--stone)); line-height: 1.5; word-break: break-all; }
.gpu-bar-tip { font-size: var(--fs-xs); color: var(--text-muted, var(--stone)); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.gpu-bar-x { flex: none; width: 22px; height: 22px; display: flex; align-items: center; justify-content: center;
  border: 0; border-radius: var(--r-sm); background: transparent; color: var(--text-muted, var(--stone)); cursor: pointer; }
.gpu-bar-x:hover { background: var(--surface-muted, var(--surface-soft)); color: var(--ink, var(--ink)); }

/* ===== 模型下载：顶部通知条 ===== */
.dl-noti { position: fixed; top: 0; left: 50%; transform: translate(-50%, 0); z-index: var(--z-toast);
  display: flex; flex-direction: column; align-items: center; pointer-events: none;
  transition: transform var(--motion-slow) var(--ease-out); padding-bottom: var(--sp-3); }
.dl-noti.peek { transform: translate(-50%, calc(-100% + 26px)); }   /* 上移露出 26px 细条 */
/* 折叠用 grid-template-rows 0fr↔1fr：max-height 会在内容比 340px 矮时"提前到位"、看着一顿一顿；
   grid 行高则一路跟内容走，展开/收起都是同一条曲线。 */
.dl-stack { pointer-events: auto; display: grid; grid-template-rows: auto 0fr; justify-items: center;
  transition: grid-template-rows var(--motion-base) var(--ease-out); }
.dl-stack.open { grid-template-rows: auto 1fr; }
.dl-bar { display: inline-flex; align-items: center; gap: var(--sp-2); padding: var(--sp-3) var(--sp-4); border: none; border-radius: var(--r-pill);
  background: linear-gradient(135deg, var(--accent), var(--brand-coral)); color: var(--on-accent); font-size: var(--fs-md); font-weight: 700;
  cursor: pointer; box-shadow: var(--shadow-lg); transition: transform var(--motion-base) var(--ease-out), box-shadow var(--motion-base) var(--ease-out); }
.dl-bar:hover { box-shadow: var(--shadow-xl, 0 14px 34px rgba(0,0,0,.28)); }
.dl-bar:active { transform: scale(.96); }
.dl-anypct { font-variant-numeric: tabular-nums; }
.dl-cnt { font-weight: 600; opacity: .96; }
.dl-caret { font-style: normal; font-size: var(--fs-xs); opacity: .85; }
.dl-panel { width: 400px; max-width: 92vw; background: var(--canvas); border: 1px solid var(--hairline);
  border-radius: var(--r-lg); box-shadow: var(--shadow-lg); padding: var(--sp-3) var(--sp-4) var(--sp-2); overflow: hidden; min-height: 0;
  opacity: 0; transform: translateY(-6px);
  transition: opacity var(--motion-base) var(--ease-out), transform var(--motion-base) var(--ease-out); }
.dl-stack.open .dl-panel { max-height: 340px; opacity: 1; transform: translateY(0); overflow-y: auto; }
.dl-item { padding: var(--sp-2) 0; border-bottom: 1px solid var(--hairline-soft); }
.dl-item:last-child { border-bottom: none; }
.dl-name { font-size: var(--fs-sm); color: var(--ink); font-weight: 600; margin-bottom: var(--sp-1);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding-right: var(--sp-2); }
/* 实际选中的下载源（主进程测速结果）。过长时省略，完整内容在 title 里 */
.dl-src { font-size: var(--fs-xs); color: var(--stone); margin: -2px 0 var(--sp-1); font-family: var(--mono);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding-right: var(--sp-2); }
.dl-pbar { height: 6px; border-radius: var(--r-pill); background: var(--surface-soft); overflow: hidden; }
.dl-pbar i { display: block; height: 100%; background: linear-gradient(90deg, var(--accent), var(--brand-coral));
  border-radius: var(--r-pill); transition: transform var(--motion-base) var(--ease-out); }
.dl-meta { display: flex; align-items: center; gap: var(--sp-3); font-size: var(--fs-xs); color: var(--stone); margin-top: var(--sp-1); font-family: var(--mono); }
.dl-meta .pct { color: var(--ink); font-weight: 700; }
.dlnoti-enter-active, .dlnoti-leave-active { transition: opacity var(--motion-base) var(--ease-out); }
.dlnoti-enter-from, .dlnoti-leave-to { opacity: 0; }
</style>
