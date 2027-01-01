<script setup>
// 设置面板。页签和搜索入口共用 data-setting 锚点。
import AiProviderSettings from './AiProviderSettings.vue';
import McpSettings from './McpSettings.vue';
import { aiDraft, aiFields, aiChange, aiPreview, aiIssue, AI_ERRORS } from '../core/ai_setup.js';
import { useTasksStore } from '../stores/tasks';
import LibraryRepair from './LibraryRepair.vue';
import { previewCleanup } from '../core/previewCleanup.js';
import { ref, reactive, computed, onMounted, onBeforeUnmount, watch, nextTick } from 'vue';
import Icon from './Icon.vue';
import { useAppStore } from '../stores/app';
import { useSettingsStore } from '../stores/settings';
import { playbackPrefs, playbackSettingsPatch } from '../core/playback_prefs.js';
import { useCloudStore } from '../stores/cloud';
import CloudSyncChoiceDialog from './CloudSyncChoiceDialog.vue';
import { updateBlocker } from '../core/updateGuard';
import { updatePrompt, updateFailure, installerDownloadUrl, transferDetails } from '../core/updatePrompt.js';
import { t, setLang, getLang } from '../core/i18n.js';
// P1-14 B4：设置可搜索（索引是纯逻辑，见 core/settings_index.js）
import { SETTINGS_INDEX, searchSettings } from '../core/settings_index.js';
import { SHORTCUTS, defaultShortcuts, getShortcuts, eventShortcut, normalizeShortcut, validateShortcuts, saveShortcuts } from '../core/app_shortcuts.js';
import SettingsShortcuts from './SettingsShortcuts.vue';

const app = useAppStore();
const state = app;
const toast = (m, t) => app.toast(m, t);
// 当前版本号（从主进程读取，与 SideBar 左下角一致）
const appVersion = ref('');
// P0-7：构建时间由 vite define 注入（关于页显示版本 + 构建时间，便于用户报问题时定位）
const buildTime = (typeof __BUILD_TIME__ !== 'undefined') ? String(__BUILD_TIME__).slice(0, 19).replace('T', ' ') : '';
import { getAppVersion, cmpVersion, getUpdateChannel, rememberUpdateChannel, normalizeUpdateChannel, versionAllowedForChannel, getDownloadSource, rememberDownloadSource, normalizeDownloadSource } from '../core/version.js';
// 线路测速的呈现层纯函数（格式化 / 按 id 合并流式结果 / 标最快）
import { pendingRow, markBest, mergeRow, formatLatency, formatSpeed } from '../core/speedtest.js';
getAppVersion().then(v => { appVersion.value = v; });
import { THEMES, themeById, applyTheme, saveTheme, loadMode, setMode } from '../core/theme.js';
import NumSlider from './NumSlider.vue';
import SoundSettings from './SoundSettings.vue';
/* 外观三件（字号 / 密度 / 全局缩放）的取值域与落点：与 App.vue 启动时用的是同一份 */
import {
  applyDisplayPrefs, loadDisplayPrefs, saveFontSize, saveDensity, saveUiScale,
  UI_SCALE_MIN, UI_SCALE_MAX, UI_SCALE_STEP,
} from '../core/display.js';

const bridge = window.fuBridge;
const settingsStore = useSettingsStore();
const taskStore = useTasksStore();
const provider = reactive(aiDraft());
let originalProvider = '';

/* ---------------- 播放偏好（跳空白 / 方向键步长 / 长按倍数）----------------
   值放在 core/playback_prefs.js（单一来源，App.vue 的键盘与播放器都读它），
   这里只负责改 + 写回主进程；改完立刻应用到播放器，不用重启。
   用户 2026-10-14 定：跳空白默认关（播放栏有显眼开关），开头静音默认跳。 */
const pb = playbackPrefs;
function savePlayback() {
  try { settingsStore.save(playbackSettingsPatch()); } catch (e) {}
  try { app.applyPlaybackPrefs(); } catch (e) {}
}

/* ---- 云同步：账号状态共享自 stores/cloud；此处仅保留同步与管理功能 ---- */
const cloud = useCloudStore();
// 立即同步：先弹选择框，让用户决定以本机还是云端存档为准
const syncChoiceOpen = ref(false);
onMounted(() => cloud.init());
// 全局热键：进设置页读一次已保存的绑定，并挂上录制用的键盘监听（capture 阶段，优先于其它监听）
onMounted(() => { window.addEventListener('keydown', hkOnKeydown, true); });

const TABS = computed(() => [
  { id: 'sound', label: t('音效'), icon: 'volume' },
  { id: 'gpu', label: 'GPU', icon: 'zap' },
  { id: 'feature', label: t('功能'), icon: 'folder' },
  { id: 'ai', label: t('AI 接入'), icon: 'spark' },
  { id: 'keys', label: t('快捷键'), icon: 'kbd' },
  { id: 'cloud', label: t('云同步'), icon: 'cloud' },
  { id: 'update', label: t('更新'), icon: 'download' },
  { id: 'feedback', label: t('反馈'), icon: 'info' },
]);
const tab = ref('feature');
const mcpOpen = computed(() => state.ui.settingsTab === 'mcp');

const cardRef = ref(null);
const tabsRef = ref(null);
const saving = ref(false);
const searchQuery = ref('');
const searchIndex = ref(0);
const appRecording = ref('');
const initializing = ref(false);
const loadFailed = ref(false);
const shortcutGroup = ref(SHORTCUTS[0].group);
const savedShortcuts = reactive(getShortcuts());
const draft = reactive({ ...savedShortcuts });
const keysDirty = computed(() => SHORTCUTS.some(a => draft[a.id] !== savedShortcuts[a.id]));
const shortcutName = a => t(a.label) + (a.index ? ' ' + a.index : '');
const quickItems = ['perf_mode', 'output_dir', 'hotkeys', 'gpu_install', 'update_check']
  .map(id => SETTINGS_INDEX.find(e => e.id === id));
const searchHits = computed(() => {
  if (!searchQuery.value.trim()) return [];
  const actions = SHORTCUTS.map(a => ({
    id: 'shortcut_' + a.id, tab: 'keys', label: shortcutName(a),
    aliases: [draft[a.id], a.label, t(a.group)],
  }));
  return searchSettings(searchQuery.value, 50, t, actions);
});
const sectionName = id => TABS.value.find(tb => tb.id === id)?.label;
watch(searchQuery, () => { searchIndex.value = 0; });
function onSearchKey(e) {
  if (e.isComposing || !searchQuery.value.trim()) return;
  if (e.key === 'Escape') {
    e.preventDefault(); e.stopPropagation(); searchQuery.value = '';
    return;
  }
  const n = searchHits.value.length;
  if (!n || !['Enter', 'ArrowDown', 'ArrowUp'].includes(e.key)) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.key === 'Enter') { gotoSetting(searchHits.value[searchIndex.value]); return; }
  searchIndex.value = (searchIndex.value + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
  nextTick(() => cardRef.value?.querySelector('.settings-search-item.current')?.scrollIntoView({ block: 'nearest' }));
}
let setFlashTimer = 0;
let flashed = null;
async function gotoSetting(entry) {
  if (!entry) return;
  const a = SHORTCUTS.find(item => 'shortcut_' + item.id === entry.id);
  if (a) shortcutGroup.value = a.group;
  switchTab(entry.id === 'ai_mcp' ? 'mcp' : entry.tab);
  const id = entry.id;
  await nextTick();
  const el = cardRef.value?.querySelector('[data-setting="' + id + '"]');
  if (!el) return;
  if (el.tagName === 'DETAILS') el.open = true;
  flashed?.classList.remove('set-flash');
  flashed = el;
  clearTimeout(setFlashTimer);
  el.tabIndex = -1;
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: el.offsetHeight > el.closest('.settings-body').clientHeight ? 'start' : 'center' });
  el.classList.add('set-flash');
  setFlashTimer = setTimeout(() => el.classList.remove('set-flash'), 1500);
}
function openSetting(id) { gotoSetting(SETTINGS_INDEX.find(e => e.id === id)); }
function switchTab(id) {
  stopRecording();
  searchQuery.value = '';
  tab.value = id === 'mcp' ? 'ai' : id;
  state.ui.settingsTab = id;
}
function tabKey(e, i) {
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
  e.preventDefault();
  e.stopPropagation();
  const n = TABS.value.length;
  const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
  const to = e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : (i + step + n) % n;
  switchTab(TABS.value[to].id);
  nextTick(() => tabsRef.value?.querySelector('.active')?.focus());
}
watch([tab, mcpOpen], () => {
  stopRecording();
  const body = cardRef.value?.querySelector('.settings-body');
  if (body) body.scrollTop = 0;
  nextTick(() => tabsRef.value?.querySelector('.active')?.scrollIntoView({ inline: 'nearest', block: 'nearest' }));
});

/* ---------------- 表单 ---------------- */
const form = reactive({
  theme: 'fufu', accent: '', mode: 'light',
  font_size: 'standard', density: 'comfortable', ui_scale: 1, lang: 'zh',
  engine_path: '', engine_mode: 'universal', perf_mode: 'quality', batch_concurrency: 'auto',
  output_dir: '', export_dir: '', name_rule: '', watch_dir: '', watch_enabled: false, file_assoc: true,
  advanced_mode: false,   // P1-12 专家模式（默认关 = 普通模式，隐藏 OMR/翻唱/GPU 入口）
});

/* ---------------- 更新 ---------------- */
const upd = reactive({
  status: '',
  failed: false,   // 本次更新流程是否失败（用于显示「重试」按钮）
  launched: false, // 更新器是否已成功启动
});

/* ---------------- GPU 加速 ---------------- */

const isCustomTheme = computed(() => !THEMES.some(x => x.id === form.theme));
// 固定深色基底的主题：切换界面模式不会改变其观感（高对比 / 专业工作站）
const isDarkFixed = computed(() => form.theme === 'hc' || form.theme === 'studio');
const themeOpts = computed(() => {
  const list = THEMES.slice();
  if (isCustomTheme.value) list.push({ id: form.theme, name: t('自定义主题'), desc: '' });
  return list;
});

const rustInfo = ref({ available: false, version: '', binary: null });

/* ---------------- 快捷键（只读展示，computed 以随语言切换刷新） ---------------- */
const showKeyReference = ref(false);
const KEYMAP = computed(() => [
  { keys: ['I'], label: t('沉浸模式（可视化）') },
  { keys: ['Esc'], label: t('退出沉浸模式（Esc）') },
  { keys: ['Ctrl', 'Z'], label: t('撤销（编辑器）') },
  { keys: ['Ctrl', 'Y'], label: t('重做（编辑器）') },
  { keys: ['Ctrl', 'A'], label: t('全选音符（编辑器）') },
  { keys: ['Ctrl', 'C'], label: t('复制选中音符（编辑器）') },
  { keys: ['Ctrl', 'V'], label: t('粘贴到播放头（编辑器）') },
  { keys: ['Ctrl', 'S'], label: t('导出当前 MIDI（编辑器）') },
  { keys: ['Delete', 'Backspace'], label: t('删除选中音符') },
  { keys: ['V'], label: t('选择工具（编辑器）') },
  { keys: ['B'], label: t('画笔工具（编辑器）') },
  { keys: ['E'], label: t('橡皮工具（编辑器）') },
  { keys: ['Ctrl', '滚轮'], label: t('编辑器缩放') },
  { keys: ['Shift', '滚轮'], label: t('编辑器横向平移') },
  { keys: ['Alt', '拖拽'], label: t('编辑器调整力度') },
  { keys: ['Shift', '拖拽'], label: t('吸附到音符（歌词/编辑器）') },
  { keys: ['Ctrl', '拖拽'], label: t('吸附到网格') },
  /* ---- 调教页（歌声合成编辑器）：P1-3 页面键 + P1-6 循环/跟随 + P2-1 卷帘编辑 ---- */
  { keys: ['Space'], label: t('播放 / 暂停（调教页）') },
  { keys: ['Enter'], label: t('渲染本轨（调教页）') },
  { keys: ['Ctrl', 'S'], label: t('保存工程（调教页）') },
  { keys: ['L'], label: t('循环区间开关（调教页）') },
  { keys: [',', '.'], label: t('设循环起点 A / 终点 B（调教页）') },
  { keys: ['F'], label: t('跟随播放滚动（调教页）') },
  { keys: ['Ctrl', 'C/X/V/D'], label: t('复制 / 剪切 / 粘贴 / 重复（卷帘）') },
  { keys: ['Ctrl', 'E'], label: t('在播放头切分（卷帘）') },
  { keys: ['Ctrl', 'M'], label: t('合并同音高（卷帘）') },
]);

/* ---------------- 初始化 ---------------- */
async function load() {
  const s = await settingsStore.load() || {};
  if (bridge?.getSettings && !settingsStore.loaded) throw Error('settings:load');
  const pendingKeys = keysDirty.value;
  Object.assign(savedShortcuts, getShortcuts());
  if (!pendingKeys) Object.assign(draft, savedShortcuts);
  let lsTheme = null, lsAccent = null;
  try { lsTheme = localStorage.getItem('fufumidi_theme'); lsAccent = localStorage.getItem('fufumidi_accent'); } catch (e) {}
  form.theme = lsTheme || s.theme || 'fufu';
  form.accent = lsAccent || s.accent || '';
  form.mode = loadMode();
  const dp = loadDisplayPrefs();
  form.font_size = dp.font_size || s.font_size || 'standard';
  form.density = dp.density || s.density || 'comfortable';
  form.ui_scale = dp.ui_scale != null ? dp.ui_scale : (s.ui_scale != null ? s.ui_scale : 1);
  form.lang = getLang();
  form.engine_path = s.engine_path || '';
  form.engine_mode = s.engine_mode || 'universal';
  form.perf_mode = s.perf_mode || 'quality';
  form.batch_concurrency = s.batch_concurrency || 'auto';
  form.output_dir = s.output_dir || '';
  form.export_dir = s['export.default_dir'] || '';
  form.name_rule = s.name_rule || '{name}_{engine}_{date}';
  form.watch_dir = s.watch_dir || '';
  form.watch_enabled = !!s.watch_enabled;
  form.file_assoc = s.file_assoc !== false;
  form.advanced_mode = !!s.advanced_mode;
  Object.assign(provider,aiDraft(s));
  originalProvider = JSON.stringify(aiFields(provider));
  if (bridge?.ai?.credentialInfo) {
    const info = await bridge.ai.credentialInfo().catch(() => null);
    if (info) { provider.available=info.available; provider.stored=info.stored; }
  }
  // 更新通道：这里必须用**纯归一化**，不能调 rememberUpdateChannel ——
  // 后者会把值写回 localStorage 与设置，而 s 可能来自 store 的内存缓存（未必最新），
  // 会把用户刚选的通道反向覆盖成旧值，表现为「选了测试版，重开设置又变回正式版」。
  updateChannel.value = normalizeUpdateChannel(s.update_channel || getUpdateChannel());
  // 下载源：这里必须用**纯归一化**，不能调 rememberDownloadSource ——
  // 后者会把值写回 localStorage 与设置，而 s 可能来自 store 的内存缓存（未必最新），
  // 会把用户刚选的源反向覆盖成旧值，表现为「选完国内，重开设置又变回自动」。
  downloadSource.value = normalizeDownloadSource(s.download_source ?? getDownloadSource());
  // 完整性：每次打开设置都重新检查（而非仅在首次 state.integrity===null 时），
  // 避免开机/更新瞬间的瞬时误报被缓存锁死——修复后或 asar 已恢复也能即时反映，不再“一直报错”。
  runIntegrity();
  loadRust();
  initGpu();
}

/* ---------------- 外观 ---------------- */
function applyDisplay(font, density, scale) {
  if (typeof document === 'undefined') return;
  /* 三件一起走 core/display.js：这样"改一下立即看到"和"启动时应用"永远是同一套规则 */
  applyDisplayPrefs({ font_size: font, density, ui_scale: scale });
  saveFontSize(font);
  saveDensity(density);
  saveUiScale(scale);
}
function onThemeChange() {
  applyTheme(form.theme, form.accent, form.mode);
  toast(t('已应用主题：') + t(themeById(form.theme).name));
}
function onModeChange() {
  setMode(form.mode);
  toast(t('已切换为') + (form.mode === 'auto' ? t('跟随系统') : (form.mode === 'dark' ? t('深色模式') : t('浅色模式'))), 'ok');
}
function onAccentInput(e) { applyTheme(form.theme, e.target.value, form.mode); }
function resetAccent() { form.accent = ''; applyTheme(form.theme, '', form.mode); }
function onFontSize() { applyDisplay(form.font_size, form.density, form.ui_scale); }
function onDensity() { applyDisplay(form.font_size, form.density, form.ui_scale); }
function onUiScale() { applyDisplay(form.font_size, form.density, form.ui_scale); }
function resetUiScale() { form.ui_scale = 1; onUiScale(); }
function onLang() {
  setLang(form.lang);
  try { localStorage.setItem('fufumidi_lang', form.lang); } catch (e) {}
}

/* ---------------- 热补丁 ----------------
   与版本更新解耦：清单放在仓库固定路径，主进程启动后自动验签 + 静默应用。
   这里只做状态展示、手动检查与回滚；补丁只覆盖 app.asar.unpacked 下的真实文件。 */
const hp = reactive({ busy: false, status: '', applied: [], lastCheck: '', lastError: '', healthy: null, enabled: true });
async function hpRefresh(reset = false) {
  if (!bridge || !bridge.hotpatch) { hp.enabled = false; return; }
  try {
    const s = await bridge.hotpatch.status();
    hp.applied = Array.isArray(s.applied) ? s.applied : [];
    hp.lastCheck = s.lastCheck || '';
    hp.lastError = s.lastError || '';
    hp.healthy = s.healthy;
    hp.enabled = s.enabled !== false;
    if (reset || !hp.status) hp.status = hp.applied.length ? t('已应用热补丁') : t('尚未应用热补丁');
  } catch (e) { if (reset || !hp.status) hp.status = t('读取热补丁状态失败'); }
}
async function hpCheck() {
  if (!bridge || !bridge.hotpatch) { hp.status = t('当前环境不支持热补丁'); return; }
  hp.busy = true; hp.status = t('正在检查热补丁…');
  try {
    const r = await bridge.hotpatch.check();
    hp.status = r && r.ok
      ? ({ applied: t('已应用热补丁'), replayed: t('已重新应用热补丁'), 'up-to-date': t('热补丁已是最新'), disabled: t('热补丁已关闭'), none: t('暂无可用热补丁'), skipped: t('补丁不适用于当前版本，已跳过') }[r.status] || t('热补丁检查完成'))
      : (r && r.error) || t('热补丁检查失败');
  } catch (e) { hp.status = t('热补丁检查失败'); }
  finally { hp.busy = false; await hpRefresh(); }
}
async function hpRollback() {
  if (!bridge || !bridge.hotpatch) return;
  hp.busy = true; hp.status = t('正在回滚热补丁…');
  try {
    const r = await bridge.hotpatch.rollback();
    hp.status = r && r.ok ? t('已回滚热补丁') : ((r && r.error) || t('回滚热补丁失败'));
  } catch (e) { hp.status = t('回滚热补丁失败'); }
  finally { hp.busy = false; await hpRefresh(); }
}
let hpOff = null;
onMounted(() => {
  void hpRefresh(true);
  if (bridge && bridge.hotpatch && bridge.hotpatch.onChanged) hpOff = bridge.hotpatch.onChanged(() => { void hpRefresh(true); });
});
onBeforeUnmount(() => { try { hpOff && hpOff(); } catch (e) {} });

/* ---------------- 更新 ---------------- */
// 简化更新：只显示当前版本号 + 检查更新。检查到新版本 → 弹窗询问是否更新。
const updateDetail = ref('');
const stagingMiB = ref('');
const updateInfo = ref(null);
function updSize(bytes) {
  const n = Number(bytes);
  return Number.isFinite(n) && n > 0 ? (n / 1048576).toFixed(1) + ' MiB' : '';
}
function updMethod(kind) {
  return kind === 'delta' ? t('优先使用差分包') : kind === 'installer' ? t('完整安装包') : t('完整程序包');
}
// Shared diagnostics deliberately omit raw messages, paths, URLs and process IDs.
function updateDiagnostics(result) {
  const fields = {};
  if (/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(result?.version || '')) fields.version = result.version;
  if (/^[A-Za-z]{1,32}$/.test(result?.phase || '')) fields.phase = result.phase;
  if (/^[A-Z_]{1,32}$/.test(result?.code || '')) fields.code = result.code;
  if (Number.isSafeInteger(result?.required)) fields.required = result.required;
  return Object.keys(fields).length ? JSON.stringify(fields, null, 2) : '';
}
const updateBusy = ref(false);
const sourceSaving = ref(false);
const portable = ref({ phase: 'idle' });
const portableBusy = computed(() => ['checking', 'choosing', 'downloading', 'verifying', 'saving'].includes(portable.value.phase));
const portableText = computed(() => {
  const p = portable.value;
  const errors = {
    EXISTS: '目录中已有同名 ZIP，请换个目录。',
    ACCESS: '无法写入这个目录，请选择其他位置。',
    NO_SPACE: '没有足够空间保存便携版，请换个磁盘。',
    BUSY: '已有更新或下载任务正在进行。',
    CHECKSUM: '未找到官方校验值，已停止下载。',
    MISMATCH: 'ZIP 校验失败，已丢弃临时文件。',
  };
  if (p.phase === 'error') return t(errors[p.code] || '便携版下载失败，请检查网络或切换下载源。');
  if (p.phase === 'checking') return t('正在检查更新…');
  if (p.phase === 'choosing') return t('请选择 ZIP 的保存目录。');
  if (p.phase === 'verifying') return t('正在校验更新包…');
  if (p.phase === 'saving') return t('正在保存便携版…');
  if (p.phase === 'cancelled') return t('已取消');
  if (p.phase === 'done') return t('已保存并校验') + ' · ' + p.file;
  if (p.phase !== 'downloading') return '';
  const amount = p.total ? ' · ' + updSize(p.bytes || 0) + (p.bytes ? ' / ' : '') + updSize(p.total) : '';
  return t('下载便携版 ZIP') + amount + transferDetails(p);
});
let stopPortable;
let portableRevision = 0;
function receivePortable(p) {
  portableRevision++;
  portable.value = p;
}
async function downloadPortable() {
  if (portableBusy.value || updateBusy.value || sourceSaving.value) return;
  receivePortable({ phase: 'checking' });
  try {
    const res = await bridge.update.downloadPortable();
    if (!res.ok && res.code !== 'CANCELLED') receivePortable({ phase: 'error', code: res.code });
  } catch (_) { receivePortable({ phase: 'error' }); }
}
async function cancelPortable() {
  try { await bridge.update.cancelPortable(); }
  catch (_) { toast(t('便携版下载失败，请检查网络或切换下载源。'), 'bad'); }
}
const updateResults = { complete: '应用更新已完成', rolledBack: '应用更新失败，已恢复上一版', rollbackFailed: '应用更新回滚失败', verifying: '正在验证更新后的启动…' };
let stopUpdateProgress;
async function readUpdateStatus() {
  const state = await bridge?.update?.protectionStatus?.();
  const result = state?.result;
  if (result) {
    upd.status = t(updateResults[result.phase] || '正在准备替换程序文件…') + ' · ' + result.version;
    upd.failed = result.phase === 'rolledBack' || result.phase === 'rollbackFailed';
    updateDetail.value = updateDiagnostics(result);
  }
  return state;
}
async function copyUpdateDiagnostics() {
  try { await navigator.clipboard.writeText(updateDetail.value); }
  catch (error) { toast(String(error), 'bad'); }
}
function openInstallerDownload() {
  const channel = updateInfo.value?.channel || updateChannel.value;
  bridge?.update?.openExternal?.(installerDownloadUrl(channel, updateInfo.value?.webSource || downloadSource.value));
}
onMounted(() => {
  void readUpdateStatus().catch(() => {});
  stopPortable = bridge?.update?.onPortableProgress?.(receivePortable);
  const revision = portableRevision;
  bridge?.update?.portableStatus?.().then(state => {
    if (state && revision === portableRevision) receivePortable(state);
  }).catch(() => {});
  stopUpdateProgress = bridge?.update?.onProtectionProgress?.(({ phase, bytes, total, host, speed }) => {
    const labels = { downloading: '正在下载应用更新…', validating: '正在校验更新包…', preparing: '正在准备替换程序文件…', fallback: '差分包不可用，正在尝试完整包…' };
    stagingMiB.value = phase === 'staged' ? (bytes / 1048576).toFixed(1) : '';
    const percent = phase === 'downloading' && total ? ' ' + Math.min(100, Math.round(bytes * 100 / total)) + '%' : '';
    upd.status = t(labels[phase] || '正在准备替换程序文件…') + percent + transferDetails({ host, speed });
  });
});
onBeforeUnmount(() => { stopUpdateProgress?.(); stopPortable?.(); });
async function updLaunch() {
  if (!bridge || !bridge.updateCheck) { upd.status = t('当前环境不支持检查更新'); upd.failed = true; return; }
  if (updateBusy.value || portableBusy.value || sourceSaving.value) return;
  updateBusy.value = true;
  updateInfo.value = null;
  updateDetail.value = '';
  stagingMiB.value = '';
  upd.status = t('正在检查更新…'); upd.failed = false; upd.launched = false;
  try {
    // ★ 通道以设置面板已加载的权威值为准（updateChannel 从 settings 加载，
    //   localStorage 会跨版本残留 —— 见 version.js effectiveUpdateChannel 注释）。
    const r = await bridge.updateCheck(updateChannel.value);
    if (!r || !r.ok) { upd.status = (r && r.error) || t('检查失败'); upd.failed = true; return; }
    const cur = String(r.current || '');
    const latest = String(r.latest || '');
    const userChannel = updateChannel.value;
    // ★ 2026-11-07：正式通道绝不提示/启动测试版更新（主进程已硬隔离，前端再兜一层）。
    if (latest && (!versionAllowedForChannel(userChannel, latest) ||
        (r.channel === 'beta' && userChannel === 'stable'))) {
      upd.status = t('已是最新版本（') + cur + t('）');
      return;
    }
    if (cmpVersion(latest, cur) <= 0) {
      // 远端比本地还旧：多半是发布只推了一边 / 锚点没切。照实说，别让用户以为坏了。
      upd.status = cmpVersion(latest, cur) < 0 && latest
        ? t('已是最新版本（') + cur + t('）') + ' · ' + t('远端最新 ') + latest
        : t('已是最新版本（') + cur + t('）');
      return;
    }
    updateInfo.value = {
      latest, channel: r.channel === 'beta' ? 'beta' : 'stable', webSource: r.webSource || r.source,
      kind: r.plan?.kind || 'installer',
      bytes: Number(r.plan?.bytes) || 0,
      fallbackBytes: Number(r.plan?.fallbackBytes) || 0,
    };
    if (!bridge.update || !bridge.update.launchUpdater) { upd.status = t('当前环境不支持增量更新器'); upd.failed = true; return; }
    const protection = await bridge.update.protectionStatus?.();
    const last = protection?.result;
    if (last?.phase === 'rollbackFailed' || (last?.phase === 'rolledBack' && last.version === latest)) {
      upd.status = updateFailure({ code: last.phase === 'rollbackFailed' ? 'RECOVERY_REQUIRED' : 'ROLLED_BACK_VERSION' });
      updateDetail.value = updateDiagnostics(last);
      return;
    }
    if (protection?.hasTasks) { upd.status = updateFailure({ code: 'TASKS_RUNNING' }); return; }
    const blocker = updateBlocker();
    if (blocker) { upd.status = updateFailure({ code: blocker }); return; }
    const ok = await app.confirmDialog({ msg: updatePrompt(r, protection) });
    if (!ok) { upd.status = t('已取消'); return; }
    if (r.plan?.kind === 'installer') {
      bridge.update.openExternal(installerDownloadUrl(r.channel, r.webSource || downloadSource.value));
      upd.status = t('请使用完整安装包覆盖安装');
      return;
    }
    upd.status = t('正在启动更新器…');
    // 传「这个 latest 实际来自哪个通道」：测试通道下当时若没有测试版，latest 来自正式通道
    // ★ 正式通道用户永远传 stable —— 不信任响应里的 channel（可能已被发布侧污染）。
    const launchChannel = userChannel === 'stable' ? 'stable' : (r.channel || userChannel);
    const rr = await bridge.update.launchUpdater(launchChannel, latest);
    if (rr && rr.ok) {
      upd.status = t('更新包已校验，应用即将重启。');
      upd.launched = true;
    } else {
      upd.status = updateFailure(rr);
      updateDetail.value = updateDiagnostics({ ...rr, version: latest });
      upd.failed = true;
    }
  } catch (e) {
    upd.status = t('检查更新失败：') + ((e && e.message) || e);
    upd.failed = true;
  } finally { updateBusy.value = false; }
}

/* ---------------- 更新通道 ---------------- */
// 二选一：正式版（默认，稳定）/ 测试版（提前收到 prerelease，抢先体验新功能）。
// 测试版没有对应测试版时回退到正式版；退回正式版只是不再收测试版，不会回退版本 ——
// 更新器只能向前，留在当前版本等正式版号追平。
const updateChannel = ref('stable');
async function setChannel(ch) {
  if (sourceSaving.value || speedBusy.value || updateBusy.value || portableBusy.value) return;
  const next = normalizeUpdateChannel(ch);
  sourceSaving.value = true;
  try {
    const r = await settingsStore.save({ update_channel: next });
    if (!r?.ok) { toast(t('保存失败'), 'bad'); return; }
    updateChannel.value = rememberUpdateChannel(next);
    updateInfo.value = null;
    upd.status = ''; upd.failed = false; upd.launched = false;
    await loadSpeedSources();
    toast(next === 'beta' ? t('已切换到测试版通道') : t('已切换到正式版通道'));
  } finally { sourceSaving.value = false; }
}

/* ---------------- 下载源 ---------------- */
// 'auto'=自动（优先国内 CNB，不可用回退 GitHub）；'cnb'=国内优先；'github'=全球优先。
// 影响更新检查与增量更新下载；后续模型 / 音色等 GitHub 资产也走同一偏好。
const downloadSource = ref('auto');
function sourceLabel(s) {
  return s === 'cnb' ? t('国内 · CNB') : s === 'github' ? t('全球 · GitHub') : t('自动（优先国内）');
}
async function setSource(src) {
  if (sourceSaving.value || updateBusy.value || portableBusy.value) return;
  sourceSaving.value = true;
  try {
    const next = normalizeDownloadSource(src);
    const r = await settingsStore.save({ download_source: next, update_preferred_source: '' });
    if (!r?.ok) { toast(t('保存失败'), 'bad'); return; }
    downloadSource.value = rememberDownloadSource(next);
    preferredSource.value = '';
    updateInfo.value = null;
    upd.status = ''; upd.failed = false; upd.launched = false;
    if (!speedBusy.value) await loadSpeedSources();
    toast(t('已切换下载源：') + sourceLabel(next));
  } finally { sourceSaving.value = false; }
}

/* ---------------- 单选段（.radio-pill）的键盘语义 ----------------
   P1-3：这两组原来是 <span @click>，键盘根本按不到。补 role=radiogroup/radio 后
   按 ARIA 单选组的键盘模型：Tab 只落在选中项，方向键在组内移动并选中，空格/回车选中。
   ★ 视觉不变：元素仍是 <span>，只补 role / tabindex / aria-checked，
     样式仍走 styles.css 的 .radio-pill span（改成一整套 button 会动到全局样式）。 */
const SEG_UPDATE_CHANNEL = ['stable', 'beta'];
const SEG_DOWNLOAD_SOURCE = ['auto', 'cnb', 'github'];
function curChannel() { return updateChannel.value === 'beta' ? 'beta' : 'stable'; }
function curSource() { return SEG_DOWNLOAD_SOURCE.includes(downloadSource.value) ? downloadSource.value : 'auto'; }
function radioKey(e, list, value, set, cur) {
  // 空格在 App.vue 里是全局播放/暂停，方向键是快进快退 —— 这里必须 stop，否则一次按键双响应
  if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
    e.preventDefault(); e.stopPropagation(); set(value); return;
  }
  const i = Math.max(0, list.indexOf(typeof cur === 'function' ? cur() : cur));
  let next = null;
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = list[(i + 1) % list.length];
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = list[(i - 1 + list.length) % list.length];
  else if (e.key === 'Home') next = list[0];
  else if (e.key === 'End') next = list[list.length - 1];
  if (next == null) return;
  e.preventDefault(); e.stopPropagation();
  const pending=set(next);
  // 选中项就是唯一的 Tab 落点：切换后把焦点交给它（否则焦点留在 tabindex=-1 的元素上）
  const root = e.currentTarget && e.currentTarget.parentElement;
  if (root) Promise.resolve(pending).then(()=>nextTick()).then(()=>{
    if(root.isConnected && root.contains(document.activeElement))
      root.querySelector('[role="radio"][aria-checked="true"]')?.focus();
  });
}

/* ---------------- 线路测速 ---------------- */
// 参考 BetterGI / FufuLauncher 的选源方式（REA 取证见 docs/REA-installer-and-updater.md）：
// 把当前通道下的每条线路**列成表**，量「首字节延迟 + 下载速率」，让用户看着数字选，
// 而不是只知道"国内/全球"两档。测速在主进程做（渲染进程直连会被 CORS 挡），
// 每条只取 256 KB 就断开 —— 测速不该把 150 MB 的安装包下完。
const speedRows = ref([]);
const speedBusy = ref(false);
const preferredSource = ref('');
let offSpeed = null;

// 流式结果按 **id** 合并（并发回来顺序 ≠ 列表顺序，按顺序写会串行）
function mergeRowSafe(rows, row) { return mergeRow(rows, row); }

function kindLabel(kind) {
  return kind === 'cnb' ? t('国内源') : kind === 'github' ? t('官方直连') : t('国内镜像');
}

async function loadSpeedSources() {
  const bridge = window.fuBridge;
  if (!bridge || !bridge.updateSources) return;
  try {
    const list = await bridge.updateSources(updateChannel.value);
    speedRows.value = (list || []).map(pendingRow);
  } catch (e) { speedRows.value = []; }
}

async function runSpeedtest() {
  const bridge = window.fuBridge;
  if (!bridge || !bridge.updateSpeedtest) { toast(t('当前环境不支持线路测速')); return; }
  if (speedBusy.value) return;
  speedBusy.value = true;
  await loadSpeedSources();
  try {
    const res = await bridge.updateSpeedtest(updateChannel.value);
    if (Array.isArray(res) && res.length) speedRows.value = markBest(res);
  } catch (e) {
    toast(t('线路测速失败：') + ((e && e.message) || e));
  } finally { speedBusy.value = false; }
}

async function useLine(row) {
  if (!bridge?.updateSetPreferredSource || !row?.ok || sourceSaving.value || portableBusy.value || updateBusy.value) return;
  sourceSaving.value = true;
  try {
    const id = await bridge.updateSetPreferredSource(row.id);
    if (id !== row.id) { toast(t('保存失败'), 'bad'); return; }
    const source = rememberDownloadSource(row.kind);
    settingsStore.setLocal({ download_source: source, update_preferred_source: id });
    preferredSource.value = id;
    downloadSource.value = source;
    updateInfo.value = null;
    toast(t('已设为首选线路：') + row.label + t('（不可达时自动换下一条）'));
  } catch (_) { toast(t('保存失败'), 'bad'); }
  finally { sourceSaving.value = false; }
}

onMounted(async () => {
  try {
    const st = (await settingsStore.load()) || {};
    const stored = String(st.update_preferred_source || '');
    const source = normalizeDownloadSource(st.download_source);
    preferredSource.value = source === 'auto' || stored.replace(/-beta$/, '') === source ? stored : '';
  } catch (e) {}
  await loadSpeedSources();
  // 主进程测一条回一条 —— 表格"一条条亮起来"，不是转圈等全部测完
  const bridge = window.fuBridge;
  if (bridge && bridge.onSpeedtest) offSpeed = bridge.onSpeedtest(row => { speedRows.value = mergeRowSafe(speedRows.value, row); });
});
onBeforeUnmount(() => { try { offSpeed && offSpeed(); } catch (e) {} });

/* ---------------- 卸载 ---------------- */
// 3.2.7：设置 → 更新页签 → 卸载应用。二次确认后启动 NSIS 卸载器，主程序自动退出。
async function doUninstall() {
  const ok = await app.confirmDialog({ msg: t('确定要卸载 FuFumidi 吗？\n将启动系统卸载程序，应用会自动退出并移除本机安装。') });
  if (!ok) return;
  if (!bridge || !bridge.appUninstall) { upd.status = t('当前环境不支持卸载'); upd.failed = true; return; }
  upd.status = t('正在启动卸载程序…'); upd.failed = false;
  try {
    const r = await bridge.appUninstall();
    if (r && r.ok) {
      upd.status = t('卸载程序已启动，应用即将退出…');
    } else {
      upd.status = (r && r.error) || t('启动失败');
      upd.failed = true;
    }
  } catch (e) {
    upd.status = t('卸载启动失败：') + ((e && e.message) || e);
    upd.failed = true;
  }
}

/* ---------------- 窗口行为与常规维护 ---------------- */
const autoStart = ref(false);
const savingClose = ref(false);
const closeAction = computed(() => {
  const value = settingsStore.settings?.window_close_action;
  return value === 'tray' || value === 'quit' ? value : 'ask';
});
const clearBusy = ref(false);
onMounted(async () => {
  try {
    if (bridge && bridge.autostartGet) {
      const r = await bridge.autostartGet();
      if (r && r.ok) autoStart.value = !!r.openAtLogin;
    }
  } catch (e) {}
  loadDataRoot();
});
async function toggleAutostart() {
  try {
    const r = await bridge.autostartSet(!autoStart.value);
    if (r && r.ok) { autoStart.value = !!r.openAtLogin; app.toast(autoStart.value ? t('已开启开机自启') : t('已关闭开机自启'), 'ok'); }
    else app.toast(t('设置失败：') + ((r && r.error) || ''), 'error');
  } catch (e) { app.toast(t('设置失败：') + String(e), 'error'); }
}
const CLOSE_ACTIONS=['ask','tray','quit'];
const closeActionLabels=computed(()=>[t('每次询问'),t('最小化到托盘'),t('退出应用')]);
async function changeCloseAction(action) {
  if (savingClose.value || closeAction.value===action || !CLOSE_ACTIONS.includes(action)) return;
  savingClose.value = true;
  try {
    const result = await settingsStore.save({ window_close_action: action });
    if (!result?.ok) app.toast(t('设置保存失败，请重试。'), 'error');
  } finally {
    savingClose.value = false;
  }
}
/* ---------------- 数据目录（依赖 / 环境 / 模型 / 缓存的统一落点） ---------------- */
const dataRoot = reactive({ root: '', reason: '', from: '', lastRoot: '', installRoot: '', entries: [], busy: false });
const REASON_TEXT = {
  'install-dir': t('工具目录（默认）'),
  'configured': t('自定义目录'),
  'configured-not-writable': t('自定义目录不可写，已回退'),
  'install-dir-not-writable': t('工具目录不可写，已回退到用户数据目录'),
  'no-writable-location': t('未找到可写位置，已回退到用户数据目录'),
  // 2026-10-24：装到 Program Files 后旧数据还在便携目录里 —— 现在会自动认领回来，
  // 这里如实告诉用户「用的是旧位置」，否则他会以为数据被清空了。
  'adopted-previous': t('已沿用原数据目录（旧版本位置）'),
  'user-data': t('用户数据目录（已有数据）'),
};
async function loadDataRoot() {
  try {
    if (!bridge || !bridge.dataRoot) return;
    const r = await bridge.dataRoot();
    if (r && r.ok) {
      dataRoot.root = r.root || '';
      dataRoot.reason = REASON_TEXT[r.reason] || r.reason || '';
      dataRoot.from = r.from || '';
      dataRoot.lastRoot = r.lastRoot || '';
      dataRoot.installRoot = r.installRoot || '';
      dataRoot.entries = (Array.isArray(r.entries) ? r.entries : []).map(entry => {
        const failure = r.migration?.failed?.find(item => item.name === entry.key);
        return { ...entry, notice: migrationNotice(entry, failure) };
      });
    }
  } catch (e) {}
}
function openDataRoot(sub) {
  try { if (bridge && bridge.openDataRoot) bridge.openDataRoot(sub || ''); } catch (e) {}
}
function migrationNotice(entry, failure) {
  if (entry.conflict) return t('目标已有内容，已保留两边文件');
  if (failure?.required) return t('迁移空间不足，需要') + ' ' + fmtSize(failure.required);
  if (failure?.error === 'SOURCE_CHANGED') return t('源文件发生变化，请关闭相关程序后重启。');
  if (failure?.error === 'VERIFY_FAILED') return t('副本校验失败，已保留原文件。');
  if (failure?.error === 'UNSUPPORTED_LINK') return t('迁移遇到链接或特殊文件，请检查旧目录。');
  if (entry.pending) return t('迁移未完成，仍在使用旧目录');
  if (entry.retained) return t('已保留旧目录');
  return '';
}
async function cleanTemp() {
  if (dataRoot.busy || !bridge?.storage) return;
  dataRoot.busy = true;
  try {
    if (await previewCleanup(app, bridge.storage, 'temp', fmtSize)) await loadDataRoot();
  } catch (e) { app.toast(t('清理失败：') + String(e), 'error'); }
  finally { dataRoot.busy = false; }
}
function fmtSize(b) {
  const n = Number(b) || 0;
  if (n <= 0) return '0 MB';
  if (n > 1 << 30) return (n / (1 << 30)).toFixed(2) + ' GB';
  if (n > 1 << 20) return (n / (1 << 20)).toFixed(1) + ' MB';
  return (n / 1024).toFixed(0) + ' KB';
}

async function clearUserData() {
  const ok = await app.confirmDialog({
    title: t('清除用户数据'),
    msg: t('将清除以下本地数据：\n· 已下载的转录模型\n· 已下载的音色（SF2）\n· 播放进度、书签与播放统计\n\n不会删除你的 MIDI 曲库、歌单与收藏。\n清除后应用将自动重启。确定继续？'),
  });
  if (!ok) return;
  clearBusy.value = true;
  try {
    if (bridge && bridge.clearUserData) {
      const r = await bridge.clearUserData(['models', 'soundfonts', 'deps', 'playdata']);
      if (r && r.ok) {
        // 渲染端本地播放类数据
        try {
          localStorage.removeItem('fufumidi_resume');
          localStorage.removeItem('fufumidi_bookmarks');
          localStorage.removeItem('fufumidi_stats');
          localStorage.removeItem('fufumidi_playmode');
          localStorage.removeItem('fufumidi_fx');
          localStorage.removeItem('fufumidi_soundfont');
          localStorage.removeItem('fufumidi_default_gm');
        } catch (e) {}
        app.toast(t('用户数据已清除，应用即将重启…'), 'ok');
        setTimeout(() => { try { window.location.reload(); } catch (e) {} }, 800);
      } else {
        app.toast(t('清除失败：') + ((r && r.error) || ''), 'error');
        clearBusy.value = false;
      }
    } else {
      app.toast(t('当前环境不支持'), 'warn');
      clearBusy.value = false;
    }
  } catch (e) { app.toast(t('清除失败：') + String(e), 'error'); clearBusy.value = false; }
}

/* ---------------- GPU 加速 ---------------- */
// 增强包：cuda（NVIDIA）/ rocm（AMD 较新 Radeon，需 Python 3.12）/ xpu（Intel）。DirectML 包已下线。
const GPU_KIND_LABEL = { cuda: 'CUDA', rocm: 'ROCm', xpu: 'Intel XPU', dml: 'ONNX DirectML' };
function gpuKindLabel(k) { return GPU_KIND_LABEL[k] || String(k || '').toUpperCase(); }
const gpu = reactive({
  detect: null,        // {vendor,name,blackwell,needCu128,available,backend}
  rvcSupported: null,
  rvcInstalled: false,
  rvcActive: false,
  installed: t('检测中…'),
  installedKind: null,
  packs: [], active: null,
  kinds: [],           // 已安装的 kind 列表
  rocmActive: false,   // ROCm 是否已在当前解释器下生效
  needsPython312: false, // 装了 rocm 但当前不是 3.12
  canPython312: false,   // 是否存在就绪的 Python 3.12 引擎运行时
  currentPython: '',
  busy: false,
  status: '',
  progress: null,
  progressText: '',
  packages: [],        // 预打包增强包（离线/自动安装失败时的备用），按需从主进程拉取
});
const gpuInstalled = computed(() => !!gpu.installedKind);
const gpuCard = computed(() => {
  const d = gpu.detect;
  if (!d) return t('检测中…');
  if (d.name) return d.name;
  if (d.vendor) return d.vendor.toUpperCase();
  return t('未检测到独立显卡');
});
const gpuRecommended = computed(() => {
  const d = gpu.detect;
  if (d?.backend === 'directml') return 'ONNX DirectML';
  if (!d || !d.vendor) return t('不可用（CPU）');
  if (d.vendor === 'nvidia') {
    if (d.track === 'cpu') return 'CPU / ONNX DirectML';
    if (d.track === 'cu126') return 'CUDA 12.6 · GTX 10 / Pascal';
    return d.track === 'cu128' || d.needCu128 ? 'CUDA 12.8' : 'CUDA';
  }
  if (d.vendor === 'amd') return d.backend === 'rocm' || gpu.rocmActive ? 'ROCm' : 'ONNX DirectML';
  if (d.vendor === 'intel') return 'Intel XPU';
  return t('不可用');
});
/* ★ 2026-10-17 用户要求：不再按 Python 版本拦截下载安装。
   以前这里按 requiresPython 与当前运行时是否匹配返回"不可安装"的理由，把按钮变灰；
   引擎运行时换成 3.12 之后，按 3.11 构建的包就全被灰掉了。
   现在版本不匹配只作为提示（main 的 kindPrereq().warn → p.warn，见下面的琥珀小字），
   按钮始终可点 —— 装上 ABI 不匹配的包最坏只是引擎加载失败并自动回退 CPU。 */

function gpuSetProgress(p, txt) {
  gpu.progress = p;
  gpu.progressText = txt || '';
}
async function gpuRefreshInstalled() {
  if (!bridge || !bridge.gpuStatus) { gpu.installed = t('未知'); return; }
  try {
    const r = await bridge.gpuStatus();
    if (r && r.ok) {
      const kinds = Array.isArray(r.kinds) ? r.kinds.filter(k => k !== 'rvc') : ['cuda', 'rocm', 'xpu'].filter((k) => !!r[k]);
      gpu.rvcSupported = r.rvcSupported ?? null;
      gpu.rvcInstalled = !!r.rvc;
      gpu.rvcActive = !!r.rvcActive;
      gpu.packs = r.packs || [];
      gpu.active = r.active || null;
      gpu.kinds = kinds;
      gpu.rocmActive = !!r.rocmActive;
      gpu.needsPython312 = !!r.needsPython312;
      gpu.canPython312 = !!r.canPython312;
      gpu.currentPython = r.currentPython || '';
      if (!kinds.length) gpu.installed = t('未安装');
      else gpu.installed = kinds.map(gpuKindLabel).join(' + ') + ' ' + t('已安装');
      // 卸载针对「主」增强包：装了 ROCm 就以 ROCm 为主（它与 3.12 绑定）
      gpu.installedKind = kinds.length ? (kinds.indexOf('rocm') >= 0 ? 'rocm' : kinds[0]) : null;
    } else { gpu.installed = t('未安装'); gpu.installedKind = null; gpu.kinds = []; gpu.active = null; gpu.packs = []; }
  } catch (e) { gpu.installed = t('未知'); gpu.installedKind = null; gpu.kinds = []; gpu.active = null; gpu.packs = []; }
}
async function gpuLoadDetect() {
  if (!bridge || !bridge.probe) { gpu.detect = null; return; }
  try {
    const r = await bridge.probe();
    const g = (r && r.gpu) || {};
    gpu.detect = { vendor: g.vendor || null, name: g.name || '', blackwell: !!g.blackwell, needCu128: !!g.need_cu128, available: !!g.available, backend: g.backend || '', archSupported: (g.arch_supported === undefined ? null : g.arch_supported), archReason: g.arch_reason || '',
      onnx:g.onnx_provider, onnxFailed:g.onnx_gpu===false&&!!g.onnx_requested,
      track: g.cuda_track, capability: g.capability, free: g.vram_free_mb, total: g.vram_total_mb, plans: g.memory_plans };
  } catch (e) { gpu.detect = null; }
}
function cudaDependencyFault(pack) {
  if (pack.kind!=='cuda'||!pack.fits) return false;
  const caps=pack.acceleration;
  return caps ? !caps.ok || !caps.torchvisionPack || !caps.torchaudioPack
    : gpu.active===pack.kind && gpu.detect?.onnxFailed;
}
async function activatePack(kind, adapter) {
  if (gpu.busy || app.gpuInstall.active) return;
  gpu.busy = true;
  gpu.status = t('设备计算验证中…');
  try {
    const r = await bridge.gpuActivate(kind, adapter);
    gpu.status = r?.ok ? t('设备计算验证通过') : t('验证未通过') + ' · ' + (r?.error || '');
    await gpuRefreshInstalled();
    await gpuLoadDetect();
  } catch (e) { gpu.status = String(e.message || e); }
  finally { gpu.busy = false; }
}
async function gpuAutoInstall(kind) {
  if (!bridge || !bridge.gpuInstallAuto) { gpu.status = t('当前环境不支持安装 GPU 加速'); return; }
  if (app.gpuInstall.active) { toast(t('GPU 加速正在安装中，请稍候')); return; } // 防重复触发
  gpu.busy = true;
  gpu.status = '';
  const rvc = kind === 'rvc';
  gpuSetProgress(rvc ? null : 0, rvc ? '' : t('正在检测显卡…'));
  // 常驻通知条：全局展示安装进度（App.vue 订阅 gpu:progress 更新）
  app.gpuInstall.active = true;
  app.gpuInstall.kind = kind || null;
  app.gpuInstall.done = false;
  app.gpuInstall.ok = false;
  app.gpuInstall.error = '';
  app.gpuInstall.percent = 0;
  app.gpuInstall.text = '';
  app.gpuInstall.ts = Date.now();
  app.gpuInstall.dismissed = false;   // 新一轮安装：恢复浮层显示
  const un = bridge.onGpuProgress ? bridge.onGpuProgress((p) => {
    if (!p || rvc) return; // The RVC card follows the shared progress, even after reopening Settings.
    if (p.done) gpuSetProgress(100, t('安装完成'));
    else if (p.text) gpuSetProgress(gpu.progress || 2, p.text);
    else if (p.percent != null && p.percent >= 0) gpuSetProgress(p.percent, (p.percent) + '%');
  }) : null;
  try {
    const r = await bridge.gpuInstallAuto(kind);
    if (r && r.ok) {
      gpu.status = rvc ? t('RVC 推理包安装完成') : r.already ? t('GPU 加速已安装（无需重复安装）') : t('GPU 加速安装完成');
      if (r.gpu) gpu.detect = r.gpu;
      if (r.already) gpuSetProgress(100, '');
      app.gpuInstall.kind = r.kind || app.gpuInstall.kind;
      app.gpuInstall.done = true; app.gpuInstall.ok = true; app.gpuInstall.percent = 100;
    } else if (r && r.canceled) {
      // 用户主动取消：中性提示，不计为安装失败
      gpu.status = rvc ? t('已取消安装') : t('已取消 GPU 加速安装');
      gpuSetProgress(null, '');
      app.gpuInstall.done = true; app.gpuInstall.ok = false; app.gpuInstall.error = t('已取消安装');
    } else {
      gpu.status = t('安装失败：') + t(r?.error || '未知');
      if (r && r.gpu) gpu.detect = r.gpu;
      gpuSetProgress(null, '');
      app.gpuInstall.kind = (r && r.kind) || app.gpuInstall.kind;
      app.gpuInstall.done = true; app.gpuInstall.ok = false; app.gpuInstall.error = t(r?.error || '安装失败');
    }
    await gpuRefreshInstalled();
    if (!rvc) await gpuLoadDetect();
  } catch (e) {
    gpu.status = t('安装失败：') + String((e && e.message) || e);
    gpuSetProgress(null, '');
    app.gpuInstall.done = true; app.gpuInstall.ok = false; app.gpuInstall.error = String((e && e.message) || e);
  } finally {
    if (un) un();
    gpu.busy = false;
    app.gpuInstall.active = false;
  }
}
// 取消进行中的 GPU 增强包安装/下载（主进程杀掉 pip 进程树并清理半装目录）
async function cancelGpuInstall() {
  if (!bridge || !bridge.gpuCancelInstall) return;
  try {
    app.gpuInstall.text = t('正在取消安装…');
    await bridge.gpuCancelInstall();
  } catch (e) {
    toast(t('取消失败：') + String((e && e.message) || e), 'warn');
  }
}
async function gpuImportLocal() {
  if (!bridge || !bridge.pickZip || !bridge.gpuImportLocal) { gpu.status = t('当前环境不支持本地导入'); return; }
  if (app.gpuInstall.active) { toast(t('GPU 增强包正在安装中，请稍候')); return; } // 防重复触发
  gpu.busy = true;
  app.gpuInstall.kind = null;
  app.gpuInstall.active = true;
  app.gpuInstall.done = false;
  app.gpuInstall.ok = false;
  app.gpuInstall.error = '';
  app.gpuInstall.percent = 10;
  app.gpuInstall.text = t('正在导入本地增强包…');
  app.gpuInstall.ts = Date.now();
  app.gpuInstall.dismissed = false;   // 新一轮导入：恢复浮层显示
  try {
    const p = await bridge.pickZip();
    if (!p) { app.gpuInstall.active = false; return; }
    if (/(?:rvc|svc)/i.test(String(Array.isArray(p) ? p[0] : p).split(/[\\/]/).pop())) app.gpuInstall.kind = 'rvc';
    gpu.status = t('正在导入本地包…');
    gpuSetProgress(1, t('正在导入…'));
    app.gpuInstall.text = t('正在解压并安装增强包…');
    const r = await bridge.gpuImportLocal(p);
    gpu.status = (r && r.ok) ? t('本地包已导入隔离环境') : (t('导入失败：') + t(r?.error || '未知'));
    gpuSetProgress(null, '');
    app.gpuInstall.done = true;
    app.gpuInstall.ok = !!(r && r.ok);
    app.gpuInstall.percent = 100;
    if (!r || !r.ok) app.gpuInstall.error = t(r?.error || '导入失败');
    await gpuRefreshInstalled();
    await gpuLoadDetect();
  } catch (e) {
    gpu.status = t('导入失败：') + String((e && e.message) || e);
    gpuSetProgress(null, '');
    app.gpuInstall.done = true; app.gpuInstall.ok = false; app.gpuInstall.error = String((e && e.message) || e);
  } finally {
    gpu.busy = false;
    app.gpuInstall.active = false;
  }
}
// ---- 调试工具 · 全局体检 ----
// 用户要求「把调试工具做成全局体检，方便反馈 bug」：核心是**能一键复制、且已脱敏**，
// 所以这里不弹保存框，直接复制到剪贴板。
// 注意：本文件是 <script setup>（**纯 JS，没有 lang="ts"**），不能写 TS 语法 ——
// `as any` / `catch (e: any)` 这类 tsc 不报错、但 vite 构建会直接失败。
const health = reactive({ busy: false, report: null, error: '', showRaw: false });
async function runHealth() {
  const bridge = window.fuBridge;
  if (!bridge || !bridge.diagHealth) { health.error = t('当前环境不支持体检'); return; }
  health.busy = true; health.error = ''; health.report = null;
  try {
    const r = await bridge.diagHealth();
    if (r && r.ok && r.report) { health.report = r.report; }
    else { health.error = (r && (r.error || r.raw)) || t('体检失败'); }
  } catch (e) { health.error = String((e && e.message) || e); }
  finally { health.busy = false; }
}
async function copyHealth() {
  const txt = (health.report && health.report.report_text) || '';
  if (!txt) return;
  try { await navigator.clipboard.writeText(txt); }
  catch (e) {
    // 剪贴板 API 在部分环境不可用，退回 textarea + execCommand
    const ta = document.createElement('textarea');
    ta.value = txt; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch (e2) {}
    document.body.removeChild(ta);
  }
}
const REPO = 'https://github.com/qdTXTbp/FuFumidi';
/** 反馈问题：先把**已脱敏**的报告放进剪贴板，再打开预填好的 issue 页面。
 *  URL 有长度上限，所以 body 只带前 6000 字符；超出的部分靠用户自己粘贴 ——
  这也是「复制到剪贴板」这一步不能省的原因。 */
async function reportIssue() {
  await copyHealth();
  const body = ((health.report && health.report.report_text) || '').slice(0, 6000);
  const url = REPO + '/issues/new'
    + '?title=' + encodeURIComponent('[体检反馈] 请把症状补在这里')
    + '&body=' + encodeURIComponent(body || '（体检报告已复制到剪贴板，请粘贴到这里）');
  const bridge = window.fuBridge;
  if (bridge && bridge.openExternal) bridge.openExternal(url);
}
function openKnownIssues() {
  const bridge = window.fuBridge;
  if (bridge && bridge.openExternal) bridge.openExternal(REPO + '/issues');
}

async function exportDiag() {
  const bridge = window.fuBridge;
  if (bridge && bridge.diagExport) { try { await bridge.diagExport(); } catch (e) {} }
}

/* ------------------------------------------------------------------
   问题反馈上传（方案 docs/plans/2026-10-16-feedback-upload.md）
   填好 → 上传：问题 md + 体检报告（自动脱敏）+ 可选诊断包 → 反馈仓库。
   ★ 这个文件是纯 JS 的 <script setup>，不要写 TS 语法。
   ------------------------------------------------------------------ */
const fb = reactive({
  kind: 'bug', area: 'other', severity: 'major',
  title: '', symptom: '', steps: '', expect: '', freq: '每次', contact: '',
  includeDiagnostic: false,     // 诊断包含设置与日志，默认不带
  busy: '', err: '', msg: '',
  preview: '', previewPath: '', previewAtts: [],
  resultUrl: '', issueUrl: '', localPath: '', savedLocal: false,
});
const FB_KINDS = [
  { id: 'bug', name: '功能异常' }, { id: 'crash', name: '崩溃/无响应' }, { id: 'perf', name: '卡顿慢' },
  { id: 'quality', name: '识别或音质不对' }, { id: 'idea', name: '功能建议' }, { id: 'docs', name: '文档与文案' },
];
const FB_AREAS = [
  { id: 'transcribe', name: '转录' }, { id: 'score', name: '识谱' }, { id: 'convert', name: '渲染' }, { id: 'format', name: '格式转换' },
  { id: 'voice', name: '音色' }, { id: 'sing', name: '调教' }, { id: 'play', name: '播放' },
  { id: 'library', name: '曲库' }, { id: 'edit', name: '编辑' }, { id: 'update', name: '更新' },
  { id: 'resources', name: '资源中心' }, { id: 'other', name: '其它' },
];
function fbOpen(url) {
  const b = window.fuBridge;
  if (b && b.openExternal && url) b.openExternal(url);
}
function fbPayload() {
  return {
    fields: {
      kind: fb.kind, area: fb.area, severity: fb.severity, title: String(fb.title || '').trim(),
      symptom: String(fb.symptom || '').trim(), steps: String(fb.steps || '').trim(),
      expect: String(fb.expect || '').trim(), freq: fb.freq, contact: String(fb.contact || '').trim(),
    },
    includeDiagnostic: !!fb.includeDiagnostic,
    createIssue: true,
  };
}
function fbValid() {
  if (!String(fb.title || '').trim()) { fb.err = t('请先写一句标题'); return false; }
  if (String(fb.symptom || '').trim().length < 20) { fb.err = t('症状描述太短：至少写 20 字，说清楚发生了什么'); return false; }
  fb.err = ''; return true;
}
async function fbPreview() {
  const b = window.fuBridge;
  if (!b || !b.feedback || !b.feedback.preview) { fb.err = t('当前环境不支持反馈上传'); return; }
  if (!fbValid()) return;
  fb.busy = 'preview'; fb.err = ''; fb.msg = '';
  try {
    const r = await b.feedback.preview(fbPayload());
    if (!r || !r.ok) { fb.err = (r && r.error) || t('生成预览失败'); return; }
    fb.preview = r.markdown || ''; fb.previewPath = r.path || ''; fb.previewAtts = r.attachments || [];
    fb.msg = t('预览已生成：这就是将要上传的完整内容');
  } catch (e) { fb.err = String((e && e.message) || e); }
  finally { fb.busy = ''; }
}
async function fbUpload() {
  const b = window.fuBridge;
  if (!b || !b.feedback || !b.feedback.submit) { fb.err = t('当前环境不支持反馈上传'); return; }
  if (!fbValid()) return;
  fb.busy = 'upload'; fb.err = ''; fb.msg = ''; fb.resultUrl = ''; fb.issueUrl = ''; fb.savedLocal = false;
  try {
    const r = await b.feedback.submit(fbPayload());
    if (r && r.ok) {
      fb.resultUrl = r.url || ''; fb.issueUrl = (r.issue && r.issue.url) || '';
      fb.msg = t('已上传到反馈仓库，谢谢！');
    } else {
      fb.err = (r && r.error) || t('上传失败');
      fb.savedLocal = !!(r && r.savedLocal); fb.localPath = (r && r.localPath) || '';
      if (r && r.markdown) fb.preview = r.markdown;
    }
  } catch (e) { fb.err = String((e && e.message) || e); }
  finally { fb.busy = ''; }
}
async function fbSaveLocal() {
  const b = window.fuBridge;
  if (!b || !b.feedback || !b.feedback.saveLocal) return;
  if (!fbValid()) return;
  fb.busy = 'save'; fb.err = ''; fb.msg = '';
  try {
    const r = await b.feedback.saveLocal(fbPayload());
    if (r && r.ok) { fb.msg = t('已保存：') + (r.path || ''); fb.localPath = r.path || ''; }
    else if (r && r.canceled) { /* 用户取消，不提示 */ }
    else { fb.err = (r && r.error) || t('保存失败'); }
  } catch (e) { fb.err = String((e && e.message) || e); }
  finally { fb.busy = ''; }
}
async function fbCopyMd() {
  const b = window.fuBridge;
  if (!b || !b.feedback || !b.feedback.preview) return;
  if (!fbValid()) return;
  fb.busy = 'copy'; fb.err = '';
  try {
    const r = await b.feedback.preview(fbPayload());
    if (!r || !r.ok) { fb.err = (r && r.error) || t('生成失败'); return; }
    fb.preview = r.markdown || '';
    try { await navigator.clipboard.writeText(fb.preview); }
    catch (e) {
      const ta = document.createElement('textarea');
      ta.value = fb.preview; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } catch (e2) {}
      document.body.removeChild(ta);
    }
    fb.msg = t('已复制反馈内容到剪贴板');
  } catch (e) { fb.err = String((e && e.message) || e); }
  finally { fb.busy = ''; }
}
async function fbWebFallback() {
  const b = window.fuBridge;
  if (!b || !b.feedback || !b.feedback.webFallback) return;
  if (!fbValid()) return;
  fb.busy = 'web'; fb.err = '';
  try {
    const r = await b.feedback.webFallback(fbPayload());
    if (!r || !r.ok) { fb.err = (r && r.error) || t('打开失败'); return; }
    if (r.markdown) fb.preview = r.markdown;
    if (b.openExternal) b.openExternal(r.url);
    fb.msg = t('已在浏览器打开：确认内容后点提交即可（附件请手动拖进文件框）');
  } catch (e) { fb.err = String((e && e.message) || e); }
  finally { fb.busy = ''; }
}

async function gpuUninstall(which) {
  if (!bridge || !bridge.gpuUninstall) { gpu.status = t('当前环境不支持卸载'); return; }
  const kind = which || gpu.installedKind || 'cuda';
  if (kind === 'rvc' && !await app.confirmDialog({
    msg: t('卸载 RVC 推理包及其自带资源？单独下载的音色和资源会保留。'),
  })) return;
  gpu.busy = true;
  gpu.status = t('正在卸载…');
  gpuSetProgress(10, t('正在卸载…'));
  try {
    const r = await bridge.gpuUninstall(kind);
    gpu.status = (r && r.ok) ? t('已卸载（不影响内置功能）') : (t('卸载失败：') + ((r && r.error) || t('未知')));
    gpuSetProgress(null, '');
    await gpuRefreshInstalled();
    await gpuLoadDetect();
  } catch (e) {
    gpu.status = t('卸载失败：') + String((e && e.message) || e);
    gpuSetProgress(null, '');
  } finally {
    gpu.busy = false;
  }
}
function initGpu() {
  if (gpu._init) return;
  gpu._init = true;
  gpuRefreshInstalled();
  gpuLoadDetect();
}
// 预打包增强包：自动安装（pip）失败时的备用路径。列表来自主进程，
// 主进程按下载源偏好先查 CNB / GitHub，所以国内网络下也能列出并走 CNB 下载。
function gpuLoadPackages() {
  if (!bridge || !bridge.gpuListPackages) return;
  bridge.gpuListPackages().then((r) => {
    const list = (r && r.ok && Array.isArray(r.packages)) ? r.packages : [];
    gpu.packages = list.map((p) => ({ ...p, sizeText: p.size ? fmtSize(p.size) : '' }));
  }).catch(() => { gpu.packages = []; });
}
// 下载并安装预打包增强包：进度复用 gpu:progress 事件（与一键安装同一条常驻通知条）
async function gpuDownloadRemote(pkg) {
  if (!bridge || !bridge.gpuDownloadPackage) { gpu.status = t('当前环境不支持下载增强包'); return; }
  if (app.gpuInstall.active) { toast(t('GPU 增强包正在安装中，请稍候')); return; }
  gpu.busy = true;
  app.gpuInstall.kind = pkg.kind || null;
  gpu.status = '';
  app.gpuInstall.active = true;
  app.gpuInstall.done = false;
  app.gpuInstall.ok = false;
  app.gpuInstall.error = '';
  app.gpuInstall.percent = 0;
  app.gpuInstall.text = t('正在下载增强包…');
  app.gpuInstall.ts = Date.now();
  app.gpuInstall.dismissed = false;
  const un = bridge.onGpuProgress ? bridge.onGpuProgress((p) => {
    if (!p) return;
    if (p.done) gpuSetProgress(100, t('安装完成'));
    else if (p.text) gpuSetProgress(gpu.progress || 2, p.text);
    else if (p.percent != null && p.percent >= 0) gpuSetProgress(p.percent, (p.percent) + '%');
  }) : null;
  try {
    // 必须显式摊平成普通对象再传 —— pkg 来自 gpu.packages（reactive 数组），
    // 直接传会让 files 变成 Proxy。ipcRenderer.invoke 走结构化克隆，
    // Proxy 无法克隆，会立刻抛 "An object could not be cloned"：
    // 请求压根到不了主进程。而只有分卷 CUDA 包带 files，所以表现为
    // 「CUDA 分卷无法下载、DirectML 正常」。
    const plainFiles = Array.isArray(pkg.files)
      ? pkg.files.map((f) => ({ name: f.name, url: f.url, size: f.size, digest: f.digest }))
      : null;
    const r = await bridge.gpuDownloadPackage({
      url: pkg.url, name: pkg.name, size: pkg.size, kind: pkg.kind, files: plainFiles,
    });
    if (r && r.ok) {
      gpu.status = t('增强包已下载并安装');
      gpuSetProgress(100, t('安装完成'));
      app.gpuInstall.done = true; app.gpuInstall.ok = true; app.gpuInstall.percent = 100;
    } else if (r && r.canceled) {
      gpu.status = t('已取消下载增强包');
      gpuSetProgress(null, '');
      app.gpuInstall.done = true; app.gpuInstall.ok = false; app.gpuInstall.error = t('已取消下载增强包');
    } else {
      gpu.status = t('下载安装失败：') + ((r && r.error) || t('未知'));
      gpuSetProgress(null, '');
      app.gpuInstall.done = true; app.gpuInstall.ok = false; app.gpuInstall.error = (r && r.error) || t('下载安装失败');
    }
    await gpuRefreshInstalled();
    await gpuLoadDetect();
  } catch (e) {
    gpu.status = t('下载安装失败：') + String((e && e.message) || e);
    gpuSetProgress(null, '');
    app.gpuInstall.done = true; app.gpuInstall.ok = false; app.gpuInstall.error = String((e && e.message) || e);
  } finally {
    if (un) un();
    gpu.busy = false;
    app.gpuInstall.active = false;
  }
}
// 切到 GPU 页签时才拉列表（含网络请求，不随设置页打开就发）
watch(tab, (v) => { if (v === 'gpu') gpuLoadPackages(); }, { immediate: true });

/* ---------------- 功能 ---------------- */
async function pickDir(key) {
  if (!bridge || !bridge.pickDirectory) return;
  try {
    const p = await bridge.pickDirectory(form[key] ? { defaultPath: form[key] } : undefined);
    if (p) form[key] = p;
  } catch (e) {}
}
function resetGuide() {
  try { localStorage.removeItem('fufumidi_guide_done'); } catch (e) {}
  if (bridge && bridge.saveSettings) bridge.saveSettings({ guide_done: false }).catch(() => {});
  state.ui.guideOpen = true;
}
/* ---------------- 快捷键 ---------------- */

/* ---------------- 操作系统级全局热键（用户自己录制） ----------------
   与仅窗口内生效的应用快捷键不同，这一组走主进程
   globalShortcut 注册到操作系统，应用在后台/失焦时照样触发。
   ★ 默认一个都不注册 —— 系统级热键会和别的软件抢键，必须用户显式录制并开启。 */
const hkActions = ref([]);                 // [{id,label,fallback}]
const hkMap = reactive({});               // actionId -> { accel, enabled }
const hkActive = ref({});                 // 注册成功的：actionId -> accel
const hkFailed = ref({});                 // 注册失败的：actionId -> 原因（通常是被占用）
const hkRecording = ref('');              // 正在录制的 actionId
const hkBusy = ref(false);
const keyIssues = computed(() => {
  const issues = {};
  for (const { id, code, conflictId } of validateShortcuts(draft).errors) {
    const other = SHORTCUTS.find(a => a.id === conflictId);
    issues[id] = code === 'conflict' && other
      ? t('组合键重复') + ' · ' + shortcutName(other)
      : code === 'reserved' ? t('该组合键已保留') : t('不支持该组合键');
  }
  for (const a of SHORTCUTS) {
    if (!draft[a.id] || issues[a.id]) continue;
    // A temporarily occupied system binding can become active on the next launch.
    const global = hkActions.value.find(g => {
      const item = hkMap[g.id];
      const chord = hkActive.value[g.id] || (item?.enabled && item.accel);
      return normalizeShortcut(chord) === draft[a.id];
    });
    if (global) issues[a.id] = t('与全局热键冲突') + ' · ' + t(global.label);
  }
  return issues;
});
const firstIssue = computed(() => Object.keys(keyIssues.value)[0]);
function showIssue() { gotoSetting({ tab: 'keys', id: 'shortcut_' + firstIssue.value }); }
function stopRecording() { appRecording.value = ''; hkRecording.value = ''; }
function leaveControl(e) {
  if (!e.target.closest('.settings-search')) searchQuery.value = '';
  if (!e.target.closest('[data-action="record"]')) stopRecording();
}
function setShortcut(id, value) { stopRecording(); draft[id] = value; }
function resetKeys() { stopRecording(); Object.assign(draft, defaultShortcuts()); }
function recordShortcut(id) {
  hkRecording.value = '';
  appRecording.value = appRecording.value === id ? '' : id;
}
function changeGroup(group) { stopRecording(); shortcutGroup.value = group; }

/** 键盘事件 → Electron accelerator 字符串（globalShortcut 用的就是这套写法） */
function accelFromEvent(e) {
  const k = e.key;
  if (['Control', 'Shift', 'Alt', 'Meta', 'CapsLock', 'Dead'].includes(k)) return '';
  if (k === 'Escape') return '';                     // Esc = 取消录制
  const parts = [];
  if (e.ctrlKey) parts.push('Control');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  if (e.metaKey) parts.push('Super');
  let key = k;
  if (k === ' ') key = 'Space';
  else if (k === 'ArrowUp') key = 'Up';
  else if (k === 'ArrowDown') key = 'Down';
  else if (k === 'ArrowLeft') key = 'Left';
  else if (k === 'ArrowRight') key = 'Right';
  else if (k === '+' || k === '=') key = 'Plus';
  else if (k.length === 1) key = k.toUpperCase();
  else if (/^F\d{1,2}$/.test(k)) key = k;
  else if (/^[a-zA-Z]+$/.test(k)) key = k[0].toUpperCase() + k.slice(1);
  else return '';                                    // 不认识的键直接忽略
  // 没有修饰键的普通字母/数字容易被别的软件抢，也容易误触，要求至少一个修饰键（F 系列除外）
  const isFn = /^F\d{1,2}$/.test(k);
  if (!parts.length && !isFn && !/^Media/.test(key)) return '';
  parts.push(key);
  return parts.join('+');
}

function hkStartRecord(id) {
  if (!window.fuBridge || typeof window.fuBridge.hotkeysApply !== 'function') {
    toast(t('当前版本不支持系统级热键'));
    return;
  }
  appRecording.value = '';
  hkRecording.value = hkRecording.value === id ? '' : id;
}

function hkOnKeydown(e) {
  const id = hkRecording.value;
  if (!id && !appRecording.value) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  if (e.key === 'Escape') { stopRecording(); return; }
  if (e.repeat || e.isComposing || e.keyCode === 229) return;
  if (appRecording.value) {
    const chord = eventShortcut(e);
    if (chord) setShortcut(appRecording.value, chord);
    else if (!['Control', 'Shift', 'Alt', 'Meta', 'Dead'].includes(e.key)) toast(t('不支持该组合键'));
    return;
  }
  const accel = accelFromEvent(e);
  if (!accel) return;
  stopRecording();
  // Desktop registrations apply immediately. Protect saved bindings even if the draft is cancelled.
  const chord = normalizeShortcut(accel);
  const owner = chord && SHORTCUTS.find(a => draft[a.id] === chord || savedShortcuts[a.id] === chord);
  if (owner) {
    hkFailed.value = { ...hkFailed.value, [id]: t('与应用内快捷键冲突') + ' · ' + shortcutName(owner) };
    return;
  }
  void hkApply(id, { accel, enabled: true });
}
function syncGlobalKeys(r) {
  if (r?.map) {
    settingsStore.setLocal?.({ global_hotkeys: r.map });
    for (const a of hkActions.value) {
      const item = r.map[a.id];
      hkMap[a.id] = { accel: item?.accel || '', enabled: item?.enabled !== false };
    }
  }
  hkActive.value = r?.active || {};
  hkFailed.value = r?.failed || {};
}

async function hkLoad() {
  const b = window.fuBridge;
  if (!b || typeof b.hotkeysGet !== 'function') return;
  try {
    const r = await b.hotkeysGet();
    hkActions.value = (r && r.actions) || [];
    syncGlobalKeys(r);
  } catch (e) { /* 浏览器环境没有这套 API */ }
}

async function hkApply(id, requested) {
  const b = window.fuBridge;
  if (!b || typeof b.hotkeysApply !== 'function') return;
  hkBusy.value = true;
  try {
    const payload = {};
    for (const a of hkActions.value) {
      const it = a.id === id ? requested : hkMap[a.id] || {};
      if (it.accel) payload[a.id] = { accel: it.accel, enabled: it.enabled !== false };
    }
    const r = await b.hotkeysApply(payload);
    if (!r?.map) throw new Error('hotkeysApply');
    syncGlobalKeys(r);
    const failure = hkFailed.value.settings || hkFailed.value[id] || Object.values(hkFailed.value)[0];
    if (r.committed !== true && (r.ok === false || failure)) toast(t(failure || '无法保存全局热键设置'), 'error');
    else toast(t('全局热键已更新'));
  } catch {
    await hkLoad();
    toast(t('无法保存全局热键设置'), 'error');
  } finally { hkBusy.value = false; }
}

function hkClear(id) {
  stopRecording();
  void hkApply(id, { accel: '', enabled: false });
}


/* ---------------- 可选 Rust 核心 ---------------- */
async function loadRust() {
  if (bridge && typeof bridge.rustStatus === 'function') {
    try {
      const r = await bridge.rustStatus();
      rustInfo.value = { available: !!(r && r.available), version: (r && r.version) || '', binary: (r && r.binary) || null };
    } catch (e) {}
  }
}

function onFolderWatch(full) {
  toast(t('监视到新文件：') + String(full || '').split(/[\\/]/).pop());
}

/* ---------------- 完整性检验 ---------------- */
async function runIntegrity() {
  if (!bridge || !bridge.checkIntegrity) return;
  try {
    const r = await bridge.checkIntegrity();
    state.integrity = { ok: !!(r && r.ok), issues: (r && r.issues) || [], error: (r && r.error) || '' };
  } catch (e) { state.integrity = { ok: true, issues: [], error: String(e.message || e) }; }
}
async function repairIntegrity() {
  const issues = (state.integrity && state.integrity.issues || []).filter(i => i.canRepair !== false);
  if (!issues.length || !bridge || !bridge.repairIntegrity) return;
  try {
    const r = await bridge.repairIntegrity(issues.map(i => i.id));
    const re = (r && r.results || []).find(x => x && x.action === 'reinstall');
    if (re) {
      openInstallerDownload();
    } else {
      toast(t('修复完成'));
    }
  } catch (e) { toast(t('修复失败：') + String(e.message || e), 'error'); }
  runIntegrity();
}
const integrityOk = computed(() => !!(state.integrity && state.integrity.ok));

/* ---------------- 保存 / 取消 ---------------- */
async function apply(launch=false) {
  if (initializing.value || loadFailed.value || saving.value || hkBusy.value) return;
  stopRecording();
  if (keysDirty.value && firstIssue.value) { showIssue(); return; }
  saving.value = true;
  try { await saveForm(launch===true); }
  catch { toast(t('设置保存失败'), 'error'); }
  finally { saving.value = false; }
}
async function saveForm(launch) {
  const payload = {
    theme: form.theme, accent: form.accent, ui_mode: form.mode,
    font_size: form.font_size, density: form.density, ui_scale: form.ui_scale, lang: form.lang,
    engine_path: form.engine_path, engine_mode: form.engine_mode,
    perf_mode: form.perf_mode, batch_concurrency: form.batch_concurrency,
    batch_concurrency_manual: form.batch_concurrency !== 'auto',
    output_dir: form.output_dir, 'export.default_dir': form.export_dir, name_rule: form.name_rule,
    watch_dir: form.watch_dir, watch_enabled: form.watch_enabled,
    file_assoc: form.file_assoc, advanced_mode: form.advanced_mode,
  };
  // Include legacy bindings on the first explicit Save. Failed IPC leaves the
  // current session and the browser cache untouched, including explicit unbinds.
  const keys = { ...draft };
  payload.app_shortcuts_v1 = keys;
  const ai = aiFields(provider);
  const change = aiChange(provider);
  const changed = originalProvider!==JSON.stringify(ai) || change.action!=='keep';
  const rejectAi = code => {
    provider.error=AI_ERRORS[code]||'配置检查失败，请重试';
    switchTab('ai');
  };
  const issue = aiIssue(provider);
  if (issue) { rejectAi(issue); return; }
  if (launch || changed && (ai['ai.provider_cmd']||change.action==='replace'||ai['ai.enabled'])) {
    const checked = await bridge?.ai?.checkConfig(...aiPreview(provider));
    if (!checked?.ready) { rejectAi(checked?.code); return; }
  }
  const previous = settingsStore.settings || {};
  const watchChanged = previous.watch_dir !== form.watch_dir || previous.watch_enabled !== form.watch_enabled;
  const associationChanged = (previous.file_assoc !== false) !== form.file_assoc;
  let result;
  if (changed) {
    if (!bridge?.ai?.saveSettings) { rejectAi('save');return; }
    Object.assign(payload,ai);
    result = await bridge.ai.saveSettings(payload,change);
    if (!result?.ok) { rejectAi(result?.code);return; }
    provider.key='';provider.forget=false;originalProvider=JSON.stringify(ai);
    settingsStore.setLocal(payload);
  } else result = await settingsStore.save(payload);
  if (!result?.ok) { toast(t('设置保存失败'), 'error'); return; }
  if (keysDirty.value && !saveShortcuts(keys, { persisted: true }).ok) {
    toast(t('应用内快捷键保存失败，请检查本地存储。'), 'error');
    openSetting('hotkeys');
    return;
  }
  saveTheme(form.theme, form.accent, form.mode);
  applyDisplay(form.font_size, form.density, form.ui_scale);
  setLang(form.lang);
  try { localStorage.setItem('fufumidi_lang', form.lang); } catch (e) {}
  // 监视文件夹（立即应用）
  if (watchChanged && bridge && bridge.setFolderWatch) {
    bridge.setFolderWatch(form.watch_dir, form.watch_enabled).catch(() => {});
  }
  // MIDI 文件关联（Windows 注册表，立即应用）
  if (associationChanged && bridge && bridge.fileAssoc) {
    bridge.fileAssoc(form.file_assoc).catch(() => {});
  }
  toast(t('设置已保存'));
  state.ui.settingsOpen = false;
  if (launch) {
    taskStore.openAssistant=true;
    app.setView('transcribe');
  }
}
function cancel() { if (!saving.value) state.ui.settingsOpen = false; }
/** P1-7：打开「关于与许可」页（关掉设置浮层再跳） */
function openLicenses() {
  state.ui.settingsOpen = false;
  try { location.hash = '#/about'; } catch (e) {}
}

/* ---------------- 生命周期 ---------------- */
// immediate：设置面板是「打开时才挂载」的，而调用方（如转录页的「GPU 加速」按钮）会先写
// state.ui.settingsTab 再打开面板 —— 不 immediate 的话挂载时这次变更已经发生，面板永远停在「外观」。
watch(() => state.ui.settingsTab, v => {
  if (v === 'mcp') tab.value = 'ai';
  else if (TABS.value.some(t => t.id === v)) tab.value = v;
}, { immediate: true });
async function initializeSettings() {
  if (initializing.value) return;
  initializing.value = true;
  loadFailed.value = false;
  try { await Promise.all([load(), hkLoad()]); }
  catch { loadFailed.value = true; }
  finally { initializing.value = false; }
}
let offWatch = null;
onMounted(() => {
  void initializeSettings();
  window.addEventListener('blur', stopRecording);
  if (bridge && bridge.onFolderWatch) offWatch = bridge.onFolderWatch(onFolderWatch);
});
onBeforeUnmount(() => {
  provider.key = '';
  try { offWatch && offWatch(); } catch (e) {}
  clearTimeout(setFlashTimer);
  window.removeEventListener('blur', stopRecording);
  window.removeEventListener('keydown', hkOnKeydown, true);
});
</script>

<template>
  <div class="overlay" :data-shortcut-recording="(hkRecording || appRecording) ? 'true' : null" data-mcp-sensitive v-focus-trap role="dialog" aria-modal="true" :aria-label="t('设置')" @click.self="cancel" @keydown.esc="cancel">
    <div class="overlay-card settings-card" ref="cardRef" @pointerdown.capture="leaveControl" @focusin="leaveControl">
      <div class="settings-head">
        <span class="settings-symbol"><Icon name="gear" :size="18" /></span>
        <span class="settings-title">{{ t('应用设置') }}</span>
        <!-- P1-14 B4：设置搜索 -->
        <div class="settings-search">
          <Icon name="search" :size="13" />
          <input v-model="searchQuery" class="settings-search-input" data-guide="settings-search-input"
                 role="combobox" aria-autocomplete="list" :aria-expanded="!!searchQuery.trim()" aria-controls="setting-hits"
                 :aria-activedescendant="searchHits[searchIndex] ? 'setting-hit-' + searchIndex : undefined"
                 :placeholder="t('搜索设置和快捷键')" :aria-label="t('搜索设置和快捷键')" @keydown="onSearchKey" />
          <button v-if="searchQuery" class="icon-btn" :aria-label="t('清除')" @click="searchQuery = ''; cardRef?.querySelector('.settings-search-input')?.focus()"><Icon name="close" :size="13" /></button>
          <div v-if="searchQuery.trim()" id="setting-hits" role="listbox" class="settings-search-results" data-guide="settings-search-results">
            <button v-for="(h,i) in searchHits" :id="'setting-hit-' + i" :key="h.id" role="option" tabindex="-1"
                    :aria-selected="i === searchIndex" class="settings-search-item" :class="{current: i === searchIndex}"
                    :data-hit="h.id" @click="gotoSetting(h)">
              <b><span>{{ sectionName(h.tab) }}　/　</span>{{ t(h.label) }}</b>
              <span v-if="h.hint">{{ t(h.hint) }}</span>
            </button>
            <div v-if="!searchHits.length" class="settings-search-empty">{{ t('没有找到匹配的设置') }}</div>
          </div>
        </div>
        <button class="icon-btn settings-close" :disabled="saving" :title="t('关闭')" :aria-label="t('关闭')" @click="cancel"><Icon name="close" :size="16" /></button>
      </div>

      <div class="settings-layout">
      <div class="settings-tabs" ref="tabsRef" role="tablist" aria-orientation="vertical" :aria-label="t('设置分区')" v-slide-tabs="'solid'">
        <button class="ov-tab" v-for="(tb,i) in TABS" :key="tb.id" :data-guide="'set-tab-' + tb.id"
                role="tab" aria-controls="settings-content" :aria-selected="tab === tb.id" :tabindex="tab === tb.id ? 0 : -1"
                :class="{ active: tab === tb.id }" @click="switchTab(tb.id)" @keydown="tabKey($event, i)">
          <Icon :name="tb.icon" :size="15" /><span>{{ tb.label }}</span>
        </button>
      </div>
      <select class="ov-input section-select" data-guide="settings-sections" :aria-label="t('设置分区')" :value="tab" @change="switchTab($event.target.value)">
        <option v-for="tb in TABS" :key="tb.id" :value="tb.id">{{ tb.label }}</option>
      </select>

      <div class="settings-main">
      <!-- 完整性检验警告条 -->
      <div class="integrity-bar" v-if="state.integrity && !state.integrity.ok">
        <div class="integrity-head">
          <Icon name="info" :size="14" />
          <span class="integrity-title">{{ t('完整性检查发现以下问题') }}（{{ state.integrity.issues.length }}）</span>
          <button class="btn sm" @click="runIntegrity"><Icon name="redo" :size="13" /> {{ t('重新检查') }}</button>
          <button class="btn sm danger" @click="repairIntegrity">{{ t('一键修复') }}</button>
        </div>
        <div class="integrity-list">
          <div v-for="iss in state.integrity.issues" :key="iss.id">
            · {{ iss.id }} <i v-if="iss.path">{{ iss.path }}</i>
          </div>
        </div>
      </div>

      <div v-if="loadFailed" class="setting-quick" role="alert">
        {{ t('应用设置') }} · {{ t('加载失败') }}
        <button class="btn sm" data-guide="settings-reload" @click="initializeSettings">{{ t('重试') }}</button>
      </div>
      <div class="settings-body" id="settings-content" :inert="saving || initializing || loadFailed" :aria-busy="initializing" role="tabpanel" :aria-label="sectionName(tab)">
        <div v-if="tab === 'sound'" data-setting="sound"><SoundSettings /></div>
        <div v-else-if="tab === 'ai'" data-mcp-sensitive>
          <div class="ai-settings-pages" role="group" :aria-label="t('AI 接入')">
            <button type="button" class="btn sm" data-guide="set-ai-provider"
                    :class="{ primary: !mcpOpen }" :aria-pressed="!mcpOpen" @click="switchTab('ai')">
              <Icon name="spark" :size="15" />{{ t('AI 生成服务') }}
            </button>
            <button type="button" class="btn sm" data-guide="set-ai-mcp"
                    :class="{ primary: mcpOpen }" :aria-pressed="mcpOpen" @click="switchTab('mcp')">
              <Icon name="extension" :size="15" />{{ t('MCP 客户端') }}
            </button>
          </div>
          <AiProviderSettings v-show="!mcpOpen" :draft="provider" @launch="apply(true)" />
          <McpSettings v-if="mcpOpen" data-setting="ai_mcp" />
        </div>

        <!-- ============ GPU 加速 ============ -->
        <div v-else-if="tab === 'gpu'" data-setting="gpu_install">
          <div class="gpu-panel">
            <div v-if="gpu.rvcSupported !== null" class="gpu-pack">
              <div class="gpu-row">
                <strong>{{ t('RVC 推理包') }}</strong>
                <span class="gpu-v">{{ gpu.rvcActive ? t('已安装') : gpu.rvcInstalled ? t('需要修复') : t('未安装') }}</span>
              </div>
              <div class="small muted">{{ t('翻唱专用，支持 CPU。音色、HuBERT 和 RMVPE 可在资源页另行下载。') }}</div>
              <div v-if="!gpu.rvcSupported" class="gpu-warn">{{ t('RVC 推理包需要 Windows x64 和 Python 3.12。') }}</div>
              <div class="gpu-extra">
                <button class="btn sm" @click="gpuAutoInstall('rvc')" :disabled="!gpu.rvcSupported || gpu.busy || app.gpuInstall.active">
                  {{ gpu.rvcInstalled ? t('修复 RVC 推理包') : t('安装 RVC 推理包') }}
                </button>
                <button v-if="gpu.rvcInstalled" class="btn sm danger" @click="gpuUninstall('rvc')" :disabled="gpu.busy || app.gpuInstall.active">{{ t('卸载') }}</button>
                <button v-if="app.gpuInstall.active && app.gpuInstall.kind === 'rvc' && bridge?.gpuCancelInstall"
                  class="btn sm danger" @click="cancelGpuInstall">{{ t('取消安装') }}</button>
              </div>
              <div v-if="app.gpuInstall.active && app.gpuInstall.kind === 'rvc'" class="gpu-prog-text" role="status">
                {{ app.gpuInstall.percent }}% · {{ app.gpuInstall.text || t('正在安装 RVC 推理包') }}
              </div>
            </div>
            <p class="ov-note">{{ t('每次启用一个增强包。验证通过后，新任务将使用所选后端。') }}</p>
            <div class="gpu-detect">
              <div class="gpu-row"><span class="gpu-k">{{ t('显卡') }}</span><span class="gpu-v">{{ gpuCard }}</span></div>
              <div class="gpu-row"><span class="gpu-k">{{ t('推荐加速') }}</span><span class="gpu-v">{{ gpuRecommended }}</span></div>
              <div class="gpu-row"><span class="gpu-k">{{ t('安装状态') }}</span><span class="gpu-v">{{ gpu.installed }}</span></div>
              <div v-if="gpu.currentPython" class="gpu-row"><span class="gpu-k">{{ t('引擎运行时') }}</span><span class="gpu-v">Python {{ gpu.currentPython }}</span></div>
              <div v-if="gpu.detect?.total" class="gpu-row">
                <span class="gpu-k">{{ t('空闲显存') }}</span>
                <span class="gpu-v">{{ gpu.detect.free }} / {{ gpu.detect.total }} MiB<span v-if="gpu.detect.capability"> · SM {{ gpu.detect.capability }}</span></span>
              </div>
              <div v-if="gpu.detect?.plans?.fast" class="gpu-row">
                <span class="gpu-k">{{ t('预计分配上限') }}</span>
                <span class="gpu-v">{{ t('低占用') }} {{ gpu.detect.plans.fast.limit_mb }} · {{ t('均衡') }} {{ gpu.detect.plans.balanced.limit_mb }} · {{ t('高性能') }} {{ gpu.detect.plans.quality.limit_mb }} MiB</span>
              </div>
              <div v-if="gpu.detect?.track==='cu126'" class="gpu-warn">{{ t('自动安装会选择 CUDA 12.6，实际计算通过后启用。') }}</div>
              <div v-if="gpu.detect && gpu.detect.needCu128" class="gpu-warn">{{ t('检测到 RTX 50 系（Blackwell）显卡，将自动安装 CUDA 12.8（cu128）加速包') }}</div>
              <div v-if="gpu.detect && gpu.detect.archSupported === false" class="gpu-warn">{{ gpu.detect.archReason || t('本机显卡算力不在当前 CUDA 推理包支持范围内') }}{{ t(' —— 转录/分离会自动改用 CPU（功能不受影响，只是更慢）。') }}</div>
              <div v-if="gpu.needsPython312" class="gpu-warn">{{ t('ROCm 增强包已安装，但当前引擎运行时是 Python 3.11 —— ROCm 只有 3.12（cp312）的轮子，需装好 Python 3.12 引擎运行时后才会生效（已安装但未启用）。') }}</div>
              <div v-for="pack in gpu.packs" :key="pack.kind" class="gpu-pack">
                <div class="gpu-row">
                  <strong>{{ gpuKindLabel(pack.kind) }}{{ pack.track ? ' · '+pack.track : '' }}</strong>
                  <span class="gpu-v">{{ !pack.fits ? t('包所需的 Python 版本') + ' ' + pack.abi
                    : gpu.active === pack.kind ? t('上次验证通过，当前已选用')
                    : pack.passed ? t('已验证，可切换') : pack.checked ? t('验证未通过') : t('尚未验证设备') }}</span>
                </div>
                <select v-if="pack.adapters?.length" v-model="pack.adapter" class="text-input" :aria-label="t('显卡')" :disabled="gpu.busy || app.gpuInstall.active">
                  <option v-for="a in pack.adapters" :key="a.id" :value="a.id">{{ a.id }} · {{ a.name }} {{ a.memory }}</option>
                </select>
                <div v-if="pack.kind==='cuda' && pack.fits" class="small muted" data-gpu-compute>
                  Torch {{ pack.acceleration?.torch || '' }} · {{ pack.passed ? t('验证通过') : pack.checked ? t('验证未通过') : t('尚未验证设备') }}
                  <template v-if="pack.acceleration">
                    · ONNX {{ pack.acceleration.ort || '' }} · {{ pack.acceleration.ok ? pack.acceleration.provider?.replace('ExecutionProvider','') : t('验证未通过') }}
                    <span v-if="pack.acceleration.cudnn"> · cuDNN {{ pack.acceleration.cudnn }}</span>
                  </template>
                  <template v-else-if="gpu.active===pack.kind && gpu.detect?.onnx"> · ONNX {{ gpu.detect.onnx.replace('ExecutionProvider','') }}<span v-if="gpu.detect.onnxFailed"> · {{ t('验证未通过') }}</span></template>
                  <template v-else> · ONNX {{ t('尚未验证设备') }}</template>
                  <div v-if="pack.acceleration?.issue==='ONNX_CUDA_MISMATCH'" class="gpu-warn">
                    {{ t('CUDA 运行库不匹配') }} · Torch {{ pack.acceleration.cuda }} / ONNX {{ pack.acceleration.ortCuda }}
                  </div>
                  <div v-if="pack.acceleration && (!pack.acceleration.torchvisionPack || !pack.acceleration.torchaudioPack)" class="gpu-warn">
                    {{ t('组件缺失或不兼容') }} · {{ [!pack.acceleration.torchvisionPack && 'torchvision', !pack.acceleration.torchaudioPack && 'torchaudio'].filter(Boolean).join(' / ') }}
                  </div>
                </div>
                <div v-if="pack.error && pack.fits" class="gpu-warn" role="alert">{{ pack.error }}</div>
                <div v-else-if="pack.name" class="small muted">{{ pack.name }}</div>
                <div class="gpu-extra">
                  <button v-if="cudaDependencyFault(pack)" class="btn sm" @click="gpuAutoInstall('cuda')" :disabled="gpu.busy || app.gpuInstall.active">{{ t('修复 CUDA 增强包') }}</button>
                  <button v-if="bridge?.gpuActivate" class="btn sm" :disabled="!pack.fits || gpu.busy || app.gpuInstall.active" @click="activatePack(pack.kind, pack.adapter)">{{ t('验证并启用') }}</button>
                  <button class="btn sm danger" :disabled="gpu.busy || app.gpuInstall.active" @click="gpuUninstall(pack.kind)">{{ t('卸载') }}</button>
                </div>
              </div>
            </div>
            <button class="btn primary gpu-install" @click="gpuAutoInstall()" :disabled="gpu.busy || app.gpuInstall.active">
              {{ (gpu.busy || app.gpuInstall.active) && app.gpuInstall.kind !== 'rvc' ? t('正在安装…') : t('自动选择并安装') }}
            </button>
            <div v-if="bridge?.gpuActivate" class="gpu-extra">
              <button v-if="!gpu.detect?.blackwell && gpu.detect?.track !== 'cpu'" class="btn sm" @click="gpuAutoInstall('cuda-legacy')" :disabled="gpu.busy || app.gpuInstall.active">{{ t('安装 GTX 10 兼容包') }} · cu126</button>
              <button class="btn sm" @click="gpuAutoInstall('xpu')" :disabled="gpu.busy || app.gpuInstall.active">{{ t('安装 Intel XPU') }}</button>
              <button class="btn sm" @click="gpuAutoInstall('dml')" :disabled="gpu.busy || app.gpuInstall.active">{{ t('安装 ONNX DirectML') }}</button>
            </div>
            <p class="ov-note">{{ t('ONNX DirectML 仅加速兼容的 ONNX 模型。其他引擎可能使用 CPU。') }}</p>
            <button v-if="app.gpuInstall.active && app.gpuInstall.kind !== 'rvc' && bridge?.gpuCancelInstall" class="btn sm danger" style="margin-top:8px;width:100%" @click="cancelGpuInstall">{{ t('取消安装') }}</button>
            <div v-if="gpu.status" class="gpu-status" role="status">{{ gpu.status }}</div>
            <div v-if="gpu.progress != null" class="gpu-prog">
              <div style="height:8px;background:var(--surface-soft);border-radius:var(--r-pill);overflow:hidden;border:1px solid var(--hairline)">
                <div style="height:100%;background:linear-gradient(90deg,var(--accent),var(--accent2))" :style="{ transform: 'scaleX(' + ((Math.min(100, (gpu.progress || 0))) / 100) + ')' }"></div>
              </div>
              <div class="gpu-prog-text">{{ gpu.progressText }}</div>
            </div>
            <!-- 预打包增强包：自动安装（pip）失败/无网络时的备用路径，可一键下载并安装 -->
            <div v-if="gpu.packages.length" style="margin-top:12px;border-top:1px solid var(--hairline);padding-top:12px">
              <div style="font-size:var(--fs-sm);color:var(--text-soft);margin-bottom:6px">{{ t('预打包增强包（自动安装失败时备用）') }}</div>
              <div v-for="p in gpu.packages" :key="p.kind + '|' + p.name" style="display:flex;align-items:center;gap:var(--sp-2);margin:6px 0">
                <span style="flex:1;font-size:var(--fs-md)">{{ gpuKindLabel(p.kind) + (p.build ? ' · ' + p.build : '') + (p.split ? t('（分卷）') : '') + (p.requiresPython === '3.12' ? t('（需 Python 3.12 运行时）') : '') + (p.kind === 'xpu' ? t('（未经实机验证）') : '') }}</span>
                <span style="font-size:var(--fs-sm);color:var(--text-soft)">{{ p.sizeText }}</span>
                <!-- ★ Python 版本不匹配不再拦截下载（2026-10-17 用户要求），改成这里的琥珀提示 -->
                <span v-if="p.warn" style="font-size:var(--fs-xs);color:var(--t-warn);max-width:230px">{{ p.warn }}</span>
                <button class="btn sm" @click="gpuDownloadRemote(p)" :disabled="gpu.busy || app.gpuInstall.active" :title="p.warn || t('下载并安装')">{{ t('下载并安装') }}</button>
              </div>
              <div style="font-size:var(--fs-sm);color:var(--text-soft);margin-top:4px">{{ t('国内优先走 CNB 镜像，境外走 GitHub。') }}</div>
              <div style="font-size:var(--fs-sm);color:var(--text-soft);margin-top:2px">{{ t('ROCm 仅适用于较新 Radeon（RX 7000/9000 等），且需 Adrenalin 26.1.1+ 驱动。') }}</div>
              <div style="font-size:var(--fs-sm);color:var(--text-soft);margin-top:2px">{{ t('Intel XPU 面向 Intel Arc 独显 / 部分核显（torch+xpu）。本包尚未在 Intel 显卡实机上验证过：安装后会自动在显卡上跑一次矩阵乘并与 CPU 结果对拍，通不过就判为不可用并自动改用 CPU，不会让转录中途出错。') }}</div>
            </div>
            <div class="gpu-extra">
              <button class="btn sm" @click="gpuImportLocal" :disabled="gpu.busy || app.gpuInstall.active">{{ t('本地导入 ZIP') }}</button>
              <button v-if="gpuInstalled && !gpu.packs.length" class="btn sm danger" @click="gpuUninstall()" :disabled="gpu.busy || app.gpuInstall.active">{{ t('卸载') }}</button>
            </div>
          </div>
        </div>

        <!-- ============ 功能 ============ -->

      <!-- 反馈页：体检 + 反馈 + 诊断包，三项放同一页（用户要求「体检和反馈功能一页」「反馈单独成页」） -->
      <div v-else-if="tab === 'feedback'" data-setting="feedback">
        <!-- ★ 反馈表单（方案 docs/plans/2026-10-16-feedback-upload.md）：填好点上传即进反馈仓库 -->
        <div class="ov-card">
          <div style="font-size:var(--fs-lg);font-weight:600">{{ t('反馈问题') }}</div>
          <div style="font-size:var(--fs-sm);color:var(--text-soft);line-height:1.7;margin:4px 0 10px">
            {{ t('填好点「上传到反馈仓库」即可。体检报告会自动附上（已去掉用户名与机器名）；诊断包含设置与最近日志，默认不带，需要时自己勾。') }}
          </div>
          <div style="display:flex;gap:var(--sp-3);flex-wrap:wrap;margin-bottom:8px">
            <label style="display:flex;align-items:center;gap:var(--sp-2);font-size:var(--fs-sm)">
              {{ t('分类') }}
              <select v-model="fb.kind" class="ov-input" style="width:130px">
                <option v-for="k in FB_KINDS" :key="k.id" :value="k.id">{{ t(k.name) }}</option>
              </select>
            </label>
            <label style="display:flex;align-items:center;gap:var(--sp-2);font-size:var(--fs-sm)">
              {{ t('模块') }}
              <select v-model="fb.area" class="ov-input" style="width:120px">
                <option v-for="a in FB_AREAS" :key="a.id" :value="a.id">{{ t(a.name) }}</option>
              </select>
            </label>
            <label style="display:flex;align-items:center;gap:var(--sp-2);font-size:var(--fs-sm)">
              {{ t('严重度') }}
              <select v-model="fb.severity" class="ov-input" style="width:120px">
                <option value="blocker">{{ t('用不了') }}</option>
                <option value="major">{{ t('很影响') }}</option>
                <option value="minor">{{ t('小问题') }}</option>
              </select>
            </label>
          </div>
          <div style="font-size:var(--fs-sm);color:var(--text-soft);margin-bottom:4px">{{ t('标题') }}</div>
          <input v-model="fb.title" class="ov-input" maxlength="60" style="width:100%;margin-bottom:8px"
                 :placeholder="t('一句话说清问题，例如：识谱第 2 页总是识别失败')" :aria-label="t('标题')" />
          <div style="font-size:var(--fs-sm);color:var(--text-soft);margin-bottom:4px">{{ t('症状（必填，至少 20 字）') }}</div>
          <textarea v-model="fb.symptom" class="ov-input" rows="3" style="width:100%;margin-bottom:8px"
                    :placeholder="t('发生了什么？界面上的原话、报错文本都可以贴进来')" :aria-label="t('症状（必填，至少 20 字）')"></textarea>
          <div style="font-size:var(--fs-sm);color:var(--text-soft);margin-bottom:4px">{{ t('复现步骤（选填）') }}</div>
          <textarea v-model="fb.steps" class="ov-input" rows="2" style="width:100%;margin-bottom:8px"
                    :placeholder="t('1. 打开… 2. 点… 3. 结果…')" :aria-label="t('复现步骤（选填）')"></textarea>
          <div style="font-size:var(--fs-sm);color:var(--text-soft);margin-bottom:4px">{{ t('期望 vs 实际（选填）') }}</div>
          <textarea v-model="fb.expect" class="ov-input" rows="2" style="width:100%;margin-bottom:8px" :aria-label="t('期望 vs 实际（选填）')"></textarea>
          <div style="display:flex;gap:var(--sp-3);flex-wrap:wrap;margin-bottom:8px">
            <label style="display:flex;align-items:center;gap:var(--sp-2);font-size:var(--fs-sm)">
              {{ t('频率') }}
              <select v-model="fb.freq" class="ov-input" style="width:130px">
                <option value="每次">{{ t('每次') }}</option>
                <option value="偶尔">{{ t('偶尔') }}</option>
                <option value="只出现过一次">{{ t('只出现过一次') }}</option>
              </select>
            </label>
            <label style="display:flex;align-items:center;gap:var(--sp-2);font-size:var(--fs-sm);flex:1;min-width:220px">
              {{ t('联系方式（选填，留空即匿名）') }}
              <input v-model="fb.contact" class="ov-input" style="flex:1" :placeholder="t('邮箱或 GitHub ID')" />
            </label>
          </div>
          <label style="display:flex;align-items:center;gap:var(--sp-2);font-size:var(--fs-sm);margin-bottom:10px">
            <input type="checkbox" v-model="fb.includeDiagnostic" />
            {{ t('附带诊断包（含最近日志与设置，上传前会再脱敏一次；约几 MB）') }}
          </label>
          <div style="display:flex;gap:var(--sp-2);flex-wrap:wrap">
            <button class="btn sm primary" :disabled="!!fb.busy" @click="fbUpload">
              {{ fb.busy === 'upload' ? t('上传中…') : t('上传到反馈仓库') }}
            </button>
            <button class="btn sm" :disabled="!!fb.busy" @click="fbPreview">{{ fb.busy === 'preview' ? t('生成中…') : t('预览将要上传的内容') }}</button>
            <button class="btn sm" :disabled="!!fb.busy" @click="fbSaveLocal">{{ t('存到本地') }}</button>
            <button class="btn sm" :disabled="!!fb.busy" @click="fbCopyMd">{{ t('复制内容') }}</button>
            <button class="btn sm" :disabled="!!fb.busy" @click="fbWebFallback">{{ t('网页提交') }}</button>
          </div>
          <div v-if="fb.err" style="color:var(--t-err);font-size:var(--fs-sm);margin-top:8px">{{ fb.err }}</div>
          <div v-if="fb.msg" style="color:var(--text-soft);font-size:var(--fs-sm);margin-top:8px">{{ fb.msg }}</div>
          <div v-if="fb.resultUrl" style="font-size:var(--fs-sm);margin-top:6px">
            <a role="button" tabindex="0" style="cursor:pointer;text-decoration:underline" @click="fbOpen(fb.resultUrl)"
               @keydown.enter.prevent="fbOpen(fb.resultUrl)" @keydown.space.stop.prevent="fbOpen(fb.resultUrl)">{{ fb.resultUrl }}</a>
            <span v-if="fb.issueUrl"> · <a role="button" tabindex="0" style="cursor:pointer;text-decoration:underline" @click="fbOpen(fb.issueUrl)"
               @keydown.enter.prevent="fbOpen(fb.issueUrl)" @keydown.space.stop.prevent="fbOpen(fb.issueUrl)">{{ t('对应议题') }}</a></span>
          </div>
          <div v-if="fb.savedLocal && fb.localPath" style="font-size:var(--fs-sm);margin-top:6px;color:var(--text-soft)">
            {{ t('上传没成功，已自动存到本地：') }}{{ fb.localPath }}
          </div>
          <details v-if="fb.preview" style="margin-top:10px">
            <summary style="cursor:pointer;font-size:var(--fs-sm);color:var(--text-soft)">
              {{ t('将要上传的内容') }}（{{ fb.previewPath }}<span v-if="fb.previewAtts.length"> · {{ t('附件') }} {{ fb.previewAtts.length }}</span>）
            </summary>
            <pre style="max-height:320px;overflow:auto;font-size:var(--fs-xs);line-height:1.5;white-space:pre-wrap;margin-top:6px">{{ fb.preview }}</pre>
          </details>
        </div>

        <!-- 体检与诊断（沿用原有能力：体检报告 / 诊断包 / 已知问题） -->
        <div class="ov-card">
          <div style="font-size:var(--fs-lg);font-weight:600;margin-bottom:4px">{{ t('遇到问题？先跑一次体检') }}</div>
          <div style="font-size:var(--fs-sm);color:var(--text-soft);line-height:1.7;margin-bottom:10px">
            {{ t('体检会把系统、显卡与加速包、运行时依赖、模型资源和最近错误逐条查一遍并给出结论；报告已自动去掉用户名与机器名，可以直接粘贴到反馈里。') }}
          </div>
            <!-- 调试工具 · 全局体检：一键拿到可粘贴的排障报告 -->
            <div style="margin-top:16px;border-top:1px solid var(--hairline);padding-top:12px">
              <div style="font-size:var(--fs-sm);color:var(--text-soft);margin-bottom:6px">{{ t('调试工具 · 全局体检') }}</div>
              <div style="display:flex;align-items:center;gap:var(--sp-2);flex-wrap:wrap">
                <button class="btn sm" @click="runHealth" :disabled="health.busy">{{ health.busy ? t('体检中…') : t('开始体检') }}</button>
                <button class="btn sm" v-if="health.report" @click="copyHealth">{{ t('复制报告') }}</button>
                <button class="btn sm" v-if="health.report" @click="reportIssue">{{ t('反馈问题') }}</button>
                <button class="btn sm" @click="openKnownIssues">{{ t('已知问题') }}</button>
                <button class="btn sm" @click="exportDiag">{{ t('导出诊断包') }}</button>
                <button class="btn sm" v-if="health.report" @click="health.showRaw = !health.showRaw">{{ health.showRaw ? t('看结论') : t('看完整报告') }}</button>
              </div>
              <div style="font-size:var(--fs-sm);color:var(--text-soft);margin-top:4px">{{ t('体检会检查系统、显卡与加速包、运行时依赖、模型资源和最近错误，并逐条给出结论。报告已自动去掉用户名与机器名，可直接粘贴到反馈里。') }}</div>
              <div v-if="health.error" style="color:var(--t-err);font-size:var(--fs-sm);margin-top:6px">{{ health.error }}</div>
              <div v-if="health.report && !health.showRaw" style="margin-top:8px;max-height:280px;overflow:auto;border:1px solid var(--hairline);border-radius:var(--r-sm);padding:8px">
                <div v-for="(v, i) in health.report.verdicts" :key="i" style="display:flex;gap:var(--sp-2);margin:5px 0;font-size:var(--fs-md);align-items:baseline">
                  <span :style="{ color: v.level === 'ok' ? 'var(--t-ok)' : v.level === 'warn' ? 'var(--t-warn)' : v.level === 'error' ? 'var(--t-err)' : 'var(--text-soft)', fontWeight: 600 }">{{ v.level === 'ok' ? '✓' : v.level === 'warn' ? '!' : v.level === 'error' ? '✕' : 'i' }}</span>
                  <span style="color:var(--text-soft);min-width:64px">{{ v.group }}</span>
                  <span style="flex:1">{{ v.msg }}</span>
                </div>
              </div>
              <pre v-if="health.report && health.showRaw" style="margin-top:8px;max-height:340px;overflow:auto;font-size:var(--fs-xs);line-height:1.5;white-space:pre-wrap;border:1px solid var(--hairline);border-radius:var(--r-sm);padding:8px">{{ health.report.report_text }}</pre>
            </div>
          <div style="margin-top:14px;border-top:1px solid var(--hairline);padding-top:12px">
            <div style="display:flex;align-items:center;gap:var(--sp-2);flex-wrap:wrap">
              <button class="btn sm" @click="reportIssue">{{ t('去 GitHub 反馈') }}</button>
              <button class="btn sm" @click="openKnownIssues">{{ t('先看看已知问题') }}</button>
            </div>
            <div style="font-size:var(--fs-sm);color:var(--text-soft);margin-top:6px">{{ t('点「去 GitHub 反馈」会先把体检报告复制到剪贴板，再打开一个预填好标题与正文的 issue 页面 —— 粘贴即可提交。') }}</div>
          </div>
        </div>
      </div>

        <div v-else-if="tab === 'feature'">
          <nav class="setting-quick" :aria-label="t('常用设置')">
            <b>{{ t('常用设置') }}</b>
            <button v-for="item in quickItems" :key="item.id" class="btn sm" :data-quick="item.id" @click="gotoSetting(item)">
              {{ t(item.label) }}
            </button>
          </nav>
          <div v-if="bridge?.windowControls?.answerClose" class="field-row" data-setting="tray">
            <div>
              <div class="fr-label" id="window-close-title">{{ t('关闭主窗口时') }}</div>
              <div class="fr-hint" id="close-action-note">{{ t('选择后立即生效。最小化按钮仍会保留任务栏图标。') }}</div>
            </div>
            <div class="fr-ctl">
              <div id="window-close-action" class="radio-pill" role="radiogroup" aria-labelledby="window-close-title"
                   aria-describedby="close-action-note" :aria-busy="savingClose">
                <span v-for="(name,idx) in CLOSE_ACTIONS" :key="name" :data-close-choice="name" role="radio"
                      :aria-checked="name===closeAction" :aria-disabled="savingClose" :tabindex="name===closeAction?0:-1"
                      :class="{on:name===closeAction}" @click="changeCloseAction(name)"
                      @keydown="radioKey($event,CLOSE_ACTIONS,name,changeCloseAction,closeAction)">{{ closeActionLabels[idx] }}</span>
              </div>
            </div>
          </div>
          <div class="field-row" data-setting="engine_mode">
            <div>
              <div class="fr-label">{{ t('默认引擎模式') }}</div>
              <div class="fr-hint">{{ t('转录新音频时默认使用的识别引擎') }}</div>
            </div>
            <div class="fr-ctl">
              <select v-model="form.engine_mode" class="ov-input" style="width:200px" :aria-label="t('默认引擎模式')">
                <option value="universal">{{ t('通用识别（Dettato）') }}</option>
                <option value="piano">{{ t('钢琴专用（piano_transcription）') }}</option>
                <option value="separate">{{ t('人声分离（demucs）') }}</option>
              </select>
            </div>
          </div>
          <div class="field-row" data-setting="perf_mode">
            <div>
              <div class="fr-label">{{ t('默认性能模式') }}</div>
              <div class="fr-hint">{{ t('最高质量用全部核心，同机上反而最快；低配省资源限 2 核，低配机更稳') }}</div>
            </div>
            <div class="fr-ctl">
              <select v-model="form.perf_mode" class="ov-input" style="width:200px" :aria-label="t('默认性能模式')">
                <option value="quality">{{ t('最高质量') }}</option>
                <option value="balanced">{{ t('均衡') }}</option>
                <option value="fast">{{ t('低配省资源') }}</option>
              </select>
            </div>
          </div>
          <div class="field-row" data-setting="expert_mode" data-guide="expert-mode-row">
            <div>
              <div class="fr-label">{{ t('专家模式') }}</div>
              <div class="fr-hint">{{ t('打开后显示 OMR / 翻唱 / GPU 等高级入口；关闭时界面保持精简（可随时打开）') }}</div>
            </div>
            <div class="fr-ctl">
              <label class="ov-check"><input type="checkbox" v-model="form.advanced_mode" data-guide="expert-mode-toggle" /> {{ t('显示高级入口') }}</label>
            </div>
          </div>
          <div class="field-row" data-setting="output_dir">
            <div>
              <div class="fr-label">{{ t('默认输出目录') }}</div>
              <div class="fr-hint">{{ t('转录结果的保存位置（不影响导出对话框）') }}</div>
            </div>
            <div class="fr-ctl">
              <input v-model="form.output_dir" class="ov-input mono" style="width:240px" :placeholder="t('留空 = 与输入文件同目录')" :aria-label="t('默认输出目录')" />
              <button class="btn sm" @click="pickDir('output_dir')">{{ t('浏览') }}</button>
            </div>
          </div>
          <!-- 导出对话框默认目录：以前所有保存框都写死 app.getPath('downloads')，
               用户批量导出 XML 时每次都要重新选文件夹（B 站 2026-11-09 反馈）。 -->
          <div class="field-row" data-setting="export_dir">
            <div>
              <div class="fr-label">{{ t('导出默认目录') }}</div>
              <div class="fr-hint">{{ t('导出 MusicXML / MIDI / 图片、音频时，保存对话框默认打开的文件夹；留空 = 系统下载目录') }}</div>
            </div>
            <div class="fr-ctl">
              <input v-model="form.export_dir" class="ov-input mono" style="width:240px" :placeholder="t('留空 = 系统下载目录')" :aria-label="t('导出默认目录')" />
              <button class="btn sm" @click="pickDir('export_dir')">{{ t('浏览') }}</button>
              <button class="btn sm ghost" @click="form.export_dir = ''">{{ t('清空') }}</button>
            </div>
          </div>
          <div data-setting="name_rule" class="field-row">
            <div>
              <div class="fr-label">{{ t('导出命名规则') }}</div>
              <div class="fr-hint">{{ t('{name}_{engine}_{date} · 可自定义') }}</div>
            </div>
            <div class="fr-ctl">
              <input v-model="form.name_rule" class="ov-input mono" style="width:240px" placeholder="{name}_{engine}_{date}" :aria-label="t('导出命名规则')" />
            </div>
          </div>
          <div data-setting="batch_concurrency" class="field-row">
            <div>
              <div class="fr-label">{{ t('批量并发转录') }}</div>
              <div class="fr-hint">{{ t('同时处理的任务数，低配建议 1') }}</div>
            </div>
            <div class="fr-ctl">
              <select v-model="form.batch_concurrency" class="ov-input" style="width:160px" :aria-label="t('批量并发转录')">
                <option value="auto">{{ t('自动（推荐）') }}</option>
                <option value="1">1</option>
                <option value="2">2</option>
                <option value="4">4</option>
              </select>
            </div>
          </div>
          <div class="field-row" data-setting="watch_dir">
            <div>
              <div class="fr-label">{{ t('监视文件夹') }}</div>
              <div class="fr-hint">{{ t('放入音频自动加入转录队列') }}</div>
            </div>
            <div class="fr-ctl" style="flex-wrap:wrap">
              <input v-model="form.watch_dir" class="ov-input mono" style="width:200px" :placeholder="t('选择要监视的文件夹')" :aria-label="t('监视文件夹')" />
              <button class="btn sm" @click="pickDir('watch_dir')">{{ t('浏览') }}</button>
              <label class="switch-row">
                <input type="checkbox" v-model="form.watch_enabled" />
                <span></span>
              </label>
            </div>
          </div>
          <div data-setting="guide" class="field-row">
            <div>
              <div class="fr-label">{{ t('新手引导') }}</div>
              <div class="fr-hint">{{ t('重新观看首次启动引导') }}</div>
            </div>
            <div class="fr-ctl">
              <button class="btn sm danger" @click="resetGuide">{{ t('重置引导') }}</button>
            </div>
          </div>
          <div class="field-row">
            <div>
              <div class="fr-label">{{ t('可选 Rust 核心') }}</div>
              <div class="fr-hint">{{ rustInfo.available ? ('v' + rustInfo.version + ' · ' + (rustInfo.binary || '')) : t('未编译/未安装，自动使用 Python + Electron 模式') }}</div>
            </div>
            <div class="fr-ctl">
              <span :class="['plg-tag', rustInfo.available ? 'on' : 'off']">{{ rustInfo.available ? t('已启用') : t('未启用') }}</span>
            </div>
          </div>
          <div data-setting="file_assoc" class="field-row">
            <div>
              <div class="fr-label">{{ t('MIDI 文件关联') }}</div>
              <div class="fr-hint">{{ t('双击 .mid / .midi 文件时自动用 FuFumidi 打开') }}</div>
            </div>
            <div class="fr-ctl">
              <label class="switch-row">
                <input type="checkbox" v-model="form.file_assoc" />
                <span></span>
              </label>
            </div>
          </div>
          <LibraryRepair />
        </div>

        <!-- ============ 快捷键 ============ -->
        <div v-else-if="tab === 'keys'">
          <nav class="setting-quick" :aria-label="t('快捷键')">
            <button class="btn sm" data-quick="global_hotkeys" @click="openSetting('global_hotkeys')">{{ t('全局热键（系统级）') }}</button>
            <button class="btn sm" data-quick="playback" @click="openSetting('playback')">{{ t('播放：跳空白与方向键') }}</button>
          </nav>
          <SettingsShortcuts :draft="draft" :issues="keyIssues" :recording="appRecording" :group="shortcutGroup"
            @record="recordShortcut" @group="changeGroup" @set="setShortcut" @reset="resetKeys" />
          <details class="key-reference" :open="showKeyReference" @toggle="showKeyReference = $event.target.open">
            <summary>{{ t('编辑器与特定页面的快捷键') }}</summary>
            <template v-if="showKeyReference">
              <div class="kbd-row" v-for="k in KEYMAP" :key="k.label">
                <b>{{ k.label }}</b>
                <div class="kbd-keys">
                  <span class="kbd-key" v-for="key in k.keys" :key="key">{{ key }}</span>
                </div>
              </div>
            </template>
          </details>

          <div class="hk-sec" data-setting="playback">
            <div class="hk-head">
              <Icon name="play" :size="15" />
              <b>{{ t('播放：跳空白与方向键') }}</b>
              <span class="sp" />
              <span class="muted small">{{ t('改完立刻生效，不用重启') }}</span>
            </div>
            <div class="kbd-row">
              <b>{{ t('跳过空白片段') }}</b>
              <label class="ov-check"><input type="checkbox" v-model="pb.skipSilence" @change="savePlayback" /> {{ t('播放时自动跳过没有音符的段落') }}</label>
            </div>
            <div class="kbd-row">
              <b>{{ t('最短空档') }}</b>
              <NumSlider v-model="pb.skipSilenceMin" :default-value="2.5" :min="1" :max="30" :step="0.5" unit="s" :input-width="72" :aria-label="t('最短空档')" @update:model-value="savePlayback" />
            </div>
            <div class="kbd-row">
              <b>{{ t('开头静音') }}</b>
              <label class="ov-check"><input type="checkbox" v-model="pb.skipLeadingSilence" @change="savePlayback" /> {{ t('开始播放时自动跳过开头静音') }}</label>
            </div>
            <div class="kbd-row">
              <b>{{ t('方向键步长') }}</b>
              <div style="display:flex;gap:var(--sp-2);align-items:center">
                <NumSlider v-model="pb.seekStep" :default-value="5" :min="1" :max="600" :step="1" :input-width="72" :aria-label="t('方向键步长')" @update:model-value="savePlayback" />
                <select v-model="pb.seekStepUnit" class="ov-input" style="width:120px" @change="savePlayback">
                  <option value="sec">{{ t('秒') }}</option>
                  <option value="percent">{{ t('百分比') }}</option>
                  <option value="bar">{{ t('小节') }}</option>
                </select>
              </div>
            </div>
            <div class="kbd-row">
              <b>{{ t('长按倍数') }}</b>
              <div style="display:flex;gap:var(--sp-2);align-items:center">
                <NumSlider v-model="pb.holdDelayMs" :default-value="400" :min="150" :max="1500" :step="50" unit="ms" :input-width="72" :aria-label="t('长按判定')" @update:model-value="savePlayback" />
                <select v-model.number="pb.holdRate" class="ov-input" style="width:90px" @change="savePlayback">
                  <option :value="1.5">1.5×</option>
                  <option :value="2">2×</option>
                  <option :value="3">3×</option>
                  <option :value="4">4×</option>
                </select>
              </div>
            </div>
            <p class="ov-note">{{ t('短按方向键按步长跳；按住不放则按倍数播放（→ 快进播放，← 快退且不出声）。') }}</p>
          </div>

          <!-- ============ 操作系统级全局热键（用户自己录制） ============ -->
          <div class="hk-sec" data-setting="global_hotkeys">
            <div class="hk-head">
              <Icon name="kbd" :size="15" />
              <b>{{ t('全局热键（系统级）') }}</b>
              <span class="sp" />
              <span class="muted small">{{ t('应用在后台/最小化时同样生效；默认不注册，需自己录制') }}</span>
            </div>
            <p class="ov-note">{{ t('点「录制」后按组合键（需带 Ctrl / Alt / Shift，F1~F12 可单按）；Esc 取消，× 清除。录制后立即生效，无需重启。') }}</p>
            <div class="hk-row" v-for="a in hkActions" :key="a.id">
              <b class="hk-lb">{{ t(a.label) }}</b>
              <div class="hk-val">
                <template v-if="hkRecording === a.id">
                  <span class="kbd-key rec">{{ t('请按组合键…') }}</span>
                </template>
                <template v-else-if="hkMap[a.id] && hkMap[a.id].accel">
                  <span class="kbd-key" :class="{ ok: hkActive[a.id], bad: hkFailed[a.id] }" v-for="key in hkMap[a.id].accel.split('+')" :key="key">{{ key }}</span>
                </template>
                <span v-else class="muted small">{{ t('未设置') }}</span>
                <span v-if="hkFailed[a.id]" class="hk-bad" role="alert">{{ t(hkFailed[a.id]) }}</span>
              </div>
              <button class="btn sm" data-action="record" :disabled="hkBusy" @click="hkStartRecord(a.id)">{{ hkRecording === a.id ? t('取消') : t('录制') }}</button>
              <button class="btn sm ghost" :disabled="hkBusy || !(hkMap[a.id] && hkMap[a.id].accel)" :title="t('清除')" @click="hkClear(a.id)">×</button>
            </div>
          </div>
        </div>

        <!-- ============ 更新 ============ -->
        <div v-else-if="tab === 'update'">
          <p class="ov-note">{{ t('检查更新：发现新版本后弹窗询问，确认后增量下载并自动替换。') }}</p>
          <div data-setting="update_check" class="field-row">
            <div>
              <div class="fr-label">{{ t('当前版本') }}</div>
              <div class="fr-hint">{{ appVersion }}<template v-if="buildTime"> · {{ t('构建于') }} {{ buildTime }}</template>
        <button class="btn sm" style="margin-left:var(--sp-2)" @click="openLicenses">{{ t('许可与溯源') }}</button>
      </div>
            </div>
            <div class="fr-ctl">
              <button class="btn sm primary" :disabled="updateBusy || portableBusy || sourceSaving" @click="updLaunch">{{ t('检查更新') }}</button>
            </div>
          </div>
          <div v-if="updateInfo" class="small" style="margin-top:10px;padding:8px 10px;border:1px solid var(--hairline);border-radius:var(--r-sm);color:var(--stone);white-space:pre-wrap;overflow-wrap:anywhere">
            <div>{{ t('目标版本') }}: {{ updateInfo.latest }} · {{ t('更新通道') }}: {{ updateInfo.channel === 'beta' ? t('测试版') : t('正式版') }}</div>
            <div>{{ t('更新方式') }}: {{ updMethod(updateInfo.kind) }}<template v-if="updateInfo.bytes"> · {{ t('下载量') }}: {{ updSize(updateInfo.bytes) }}</template></div>
            <div v-if="updateInfo.kind === 'delta' && updateInfo.fallbackBytes">{{ t('差分失败时额外下载完整程序包') }}: {{ updSize(updateInfo.fallbackBytes) }}</div>
            <div>{{ t('安装更新会重启应用，请先保存工程。') }}</div>
          </div>
          <div style="display:flex;gap:var(--sp-2);margin-top:10px;flex-wrap:wrap;align-items:center">
            <span role="status" style="font-size:var(--fs-sm);color:var(--stone)">{{ upd.status }}</span>
            <button v-if="upd.failed" class="btn sm" @click="openInstallerDownload">{{ t('打开完整安装包下载页') }}</button>
            <span v-if="stagingMiB">{{ t('程序暂存及回滚所需空间') }} · {{ stagingMiB }} MiB</span>
            <button v-if="updateDetail" class="btn sm" @click="copyUpdateDiagnostics">{{ t('复制更新诊断') }}</button>
            <!-- 走到「失败」或「已启动更新器」都显示重试：更新器窗口内的实际失败应用无法感知，
                 只要更新未让应用重启成功（成功会重启到新版本，此态自然消失），即可点重试重新发起 -->
            <button v-if="upd.failed || upd.launched" class="btn sm primary" :disabled="updateBusy || portableBusy || sourceSaving" @click="updLaunch"><Icon name="redo" :size="13" /> {{ t('重试') }}</button>
          </div>
          <pre v-if="updateDetail" class="small" style="margin:8px 0 0;padding:8px 10px;border:1px solid var(--hairline);border-radius:var(--r-sm);color:var(--stone);white-space:pre-wrap;overflow-wrap:anywhere;font-family:var(--font-num)">{{ updateDetail }}</pre>

          <!-- 热补丁：小文件覆盖，不发版、不改版本号 -->
          <div class="field-row" style="margin-top:18px;border-top:1px solid var(--hairline);padding-top:14px">
            <div>
              <div class="fr-label">{{ t('热补丁') }}</div>
              <div class="fr-hint">{{ t('用于少量可直接覆盖的引擎文件改动：启动时自动验签并静默应用，无需下载完整安装包，也不改变版本号。') }}</div>
              <div class="fr-hint" v-if="hp.applied.length">{{ t('已应用补丁：') }}{{ hp.applied[hp.applied.length - 1].id }}</div>
              <div class="fr-hint" v-if="hp.lastCheck">{{ t('上次检查：') }}{{ hp.lastCheck }}</div>
              <div class="fr-hint" v-if="hp.lastError">{{ t('补丁检查失败：') }}{{ hp.lastError }}</div>
              <div class="fr-hint" v-if="hp.healthy === false">{{ t('补丁文件可能被完整更新覆盖，下次启动会自动重新应用。') }}</div>
            </div>
            <div class="fr-ctl">
              <button class="btn sm" :disabled="hp.busy" @click="hpCheck">{{ t('检查补丁') }}</button>
              <button class="btn sm" style="margin-left:var(--sp-2)" :disabled="hp.busy || !hp.applied.length" @click="hpRollback">{{ t('回滚补丁') }}</button>
            </div>
          </div>
          <div style="display:flex;gap:var(--sp-2);margin-top:8px;flex-wrap:wrap;align-items:center">
            <span style="font-size:var(--fs-sm);color:var(--stone)">{{ hp.status }}</span>
          </div>

          <div data-setting="update_channel" class="field-row" style="margin-top:18px;border-top:1px solid var(--hairline);padding-top:14px">
            <div>
              <div class="fr-label">{{ t('更新通道') }}</div>
              <div class="fr-hint">{{ t('正式版稳定可靠；测试版可抢先体验新功能，但更新较频繁、可能包含较多未修复的 Bug。') }}</div>
            </div>
            <div class="fr-ctl">
              <div class="radio-pill" role="radiogroup" :aria-label="t('更新通道')">
                <span role="radio" :aria-checked="updateChannel !== 'beta'" :tabindex="updateChannel !== 'beta' ? 0 : -1"
                      :class="{ on: updateChannel !== 'beta' }" @click="setChannel('stable')"
                      @keydown="radioKey($event, SEG_UPDATE_CHANNEL, 'stable', setChannel, curChannel)">{{ t('正式版') }}</span>
                <span role="radio" :aria-checked="updateChannel === 'beta'" :tabindex="updateChannel === 'beta' ? 0 : -1"
                      :class="{ on: updateChannel === 'beta' }" @click="setChannel('beta')"
                      @keydown="radioKey($event, SEG_UPDATE_CHANNEL, 'beta', setChannel, curChannel)">{{ t('测试版') }}</span>
              </div>
            </div>
          </div>

          <div class="field-row" data-setting="download_source">
            <div>
              <div class="fr-label">{{ t('下载源') }}</div>
              <div class="fr-hint">{{ t('国内优先使用 CNB，全球优先直连 GitHub。自动优先国内。重新选择下载源会清除测速首选线路，下载失败时会自动换源。') }}</div>
            </div>
            <div class="fr-ctl">
              <div class="radio-pill" role="radiogroup" :aria-label="t('下载源')">
                <span role="radio" :aria-checked="downloadSource === 'auto'" :tabindex="downloadSource === 'auto' ? 0 : -1"
                      :class="{ on: downloadSource === 'auto' }" @click="setSource('auto')"
                      @keydown="radioKey($event, SEG_DOWNLOAD_SOURCE, 'auto', setSource, curSource)">{{ t('自动') }}</span>
                <span role="radio" :aria-checked="downloadSource === 'cnb'" :tabindex="downloadSource === 'cnb' ? 0 : -1"
                      :class="{ on: downloadSource === 'cnb' }" @click="setSource('cnb')"
                      @keydown="radioKey($event, SEG_DOWNLOAD_SOURCE, 'cnb', setSource, curSource)">{{ t('国内') }}</span>
                <span role="radio" :aria-checked="downloadSource === 'github'" :tabindex="downloadSource === 'github' ? 0 : -1"
                      :class="{ on: downloadSource === 'github' }" @click="setSource('github')"
                      @keydown="radioKey($event, SEG_DOWNLOAD_SOURCE, 'github', setSource, curSource)">{{ t('全球') }}</span>
              </div>
            </div>
          </div>

          <div v-if="bridge?.update?.downloadPortable" class="field-row" data-setting="portable_zip">
            <div style="min-width:0">
              <div class="fr-label">{{ t('便携版 ZIP') }}</div>
              <div class="fr-hint">{{ t('选择保存目录后，按当前下载源分段下载并校验文件。不会安装或替换应用。') }}</div>
              <div v-if="portableText" class="fr-hint" role="status" style="overflow-wrap:anywhere;font-variant-numeric:tabular-nums">{{ portableText }}</div>
              <progress v-if="portable.phase === 'downloading' && portable.total" :max="portable.total" :value="portable.bytes || 0"
                        :aria-label="t('下载便携版 ZIP')" style="width:100%;height:5px;accent-color:var(--accent)"></progress>
            </div>
            <div class="fr-ctl">
              <button v-if="portableBusy" class="btn sm" :disabled="['choosing', 'saving'].includes(portable.phase)" @click="cancelPortable">{{ t('取消') }}</button>
              <button v-else class="btn sm" :disabled="updateBusy || sourceSaving" @click="downloadPortable">{{ t('下载便携版 ZIP') }}</button>
            </div>
          </div>

          <!-- 线路测速：把「国内/全球」两档展开成**每条线路一张表**（延迟 + 速率） -->
          <div data-setting="speedtest" class="field-row" style="margin-top:14px">
            <div style="width:100%;min-width:0">
              <div class="fr-label">{{ t('线路测速') }}</div>
              <div class="fr-hint">{{ t('列出当前通道下的每条线路，测首字节延迟与下载速率。每条只取 256 KB 就断开，不会下载整个安装包。') }}</div>
              <div class="sp-table">
                <div class="sp-tr sp-th">
                  <span>{{ t('线路') }}</span><span>{{ t('类型') }}</span><span>{{ t('延迟') }}</span><span>{{ t('速率') }}</span><span></span>
                </div>
                <div v-for="row in speedRows" :key="row.id" class="sp-tr" :class="{ best: row.best, dead: row.ok === false }"
                     :title="row.ok === false && row.error ? row.error : row.label">
                  <span class="sp-name">{{ row.label }}<em v-if="row.best">{{ t('最快') }}</em></span>
                  <span class="sp-kind">{{ kindLabel(row.kind) }}</span>
                  <span class="sp-num">{{ formatLatency(row) }}</span>
                  <span class="sp-num">{{ formatSpeed(row) }}</span>
                  <span class="sp-act">
                    <button class="sp-use" :disabled="row.ok !== true || updateBusy || portableBusy || sourceSaving" @click="useLine(row)">{{ preferredSource === row.id ? t('首选') : t('使用') }}</button>
                  </span>
                </div>
                <div v-if="!speedRows.length" class="sp-empty">{{ t('点「全部测速」开始') }}</div>
              </div>
              <div style="margin-top:8px">
                <button class="btn sm primary" :disabled="speedBusy" @click="runSpeedtest">{{ speedBusy ? t('测速中…') : t('全部测速') }}</button>
              </div>
            </div>
          </div>

          <!-- 维护区：开机自启 / 清除用户数据 / 卸载 -->
          <div data-setting="autostart" class="field-row" style="margin-top:18px;border-top:1px solid var(--hairline);padding-top:14px">
            <div>
              <div class="fr-label">{{ t('开机自启') }}</div>
              <div class="fr-hint">{{ t('登录 Windows 后自动在后台启动 FuFumidi。') }}</div>
            </div>
            <div class="fr-ctl">
              <button class="btn sm" :class="{ primary: autoStart }" @click="toggleAutostart">{{ autoStart ? t('已开启') : t('已关闭') }}</button>
            </div>
          </div>
          <div data-setting="data_root" class="field-row" style="margin-top:18px;border-top:1px solid var(--hairline);padding-top:14px">
            <div>
              <div class="fr-label">{{ t('数据目录') }}</div>
              <div class="fr-hint">{{ t('模型权重、GPU 增强包、音色库、声库、第三方缓存与中间产物都集中在这里，默认位于工具目录旁的 FuFumidiData，不占用 C 盘；应用内更新不会删除该目录。') }}</div>
            </div>
            <div class="fr-ctl col">
              <input :value="dataRoot.root" class="ov-input mono" style="width:100%;max-width:420px" readonly :title="dataRoot.root" :aria-label="t('数据目录')" />
              <div class="dr-meta">
                <span class="dr-badge">{{ dataRoot.reason || t('读取中…') }}</span>
                <span v-if="dataRoot.installRoot" class="dr-path" :title="dataRoot.installRoot">{{ t('工具目录：') }}{{ dataRoot.installRoot }}</span>
              </div>
              <div v-for="entry in dataRoot.entries.filter(item => item.notice)" :key="entry.key" class="small" style="overflow-wrap:anywhere">
                {{ entry.label }} · {{ entry.notice }} · {{ entry.legacyDir }}
              </div>
              <div class="dr-entries">
                <button v-for="e in dataRoot.entries" :key="e.key" class="dr-entry" :title="e.dir + (e.pending ? t('（迁移待完成，当前仍使用旧位置）') : '')" @click="openDataRoot(e.key)">
                  <span class="dr-entry-l">{{ e.label }}</span>
                  <span class="dr-entry-s">{{ e.size ? fmtSize(e.size) : t('空') }}</span>
                  <span v-if="e.pending" class="dr-entry-w">{{ e.conflict ? t('目标已有内容') : t('待迁移') }}</span>
                </button>
              </div>
              <div style="display:flex;gap:var(--sp-2);flex-wrap:wrap">
                <button class="btn sm" @click="openDataRoot('')">{{ t('打开数据目录') }}</button>
                <button class="btn sm ghost" :disabled="dataRoot.busy" @click="cleanTemp">{{ dataRoot.busy ? t('清理中…') : t('清理中间产物') }}</button>
              </div>
            </div>
          </div>
          <div class="field-row">
            <div>
              <div class="fr-label">{{ t('清除用户数据') }}</div>
              <div class="fr-hint">{{ t('清除下载的模型、下载的音色、资源中心安装的依赖（GPU 增强包等）、播放进度/书签等本地数据。不会删除你的 MIDI 曲库、歌单与收藏。') }}</div>
            </div>
            <div class="fr-ctl">
              <button class="btn sm ghost danger" @click="clearUserData">{{ clearBusy ? t('清除中…') : t('清除用户数据') }}</button>
            </div>
          </div>
          <!-- 危险区：卸载 -->
          <div class="field-row" style="margin-top:8px">
            <div>
              <div class="fr-label">{{ t('卸载应用') }}</div>
              <div class="fr-hint">{{ t('启动系统卸载程序并移除本机安装，应用会自动退出。用户数据（歌单 / 设置）保留在本地。') }}</div>
            </div>
            <div class="fr-ctl">
              <button class="btn sm ghost danger" @click="doUninstall">{{ t('卸载') }}</button>
            </div>
          </div>
        </div>
        <div v-else-if="tab === 'cloud'" data-setting="cloud_account">
          <p class="ov-note">{{ t('把电脑端的歌单与 MIDI 歌曲上传到云端，并在手机端同步。') }}</p>

          <template v-if="cloud.account">
            <div class="field-row">
              <div>
                <div class="fr-label">{{ t('当前账号') }}</div>
                <div class="fr-hint">{{ cloud.account.email }}</div>
              </div>
              <div class="fr-ctl">
                <button class="btn sm ghost" @click="cloud.logout()" :disabled="cloud.busy">{{ cloud.busy ? t('处理中…') : t('退出登录') }}</button>
              </div>
            </div>
            <div class="field-row">
              <div>
                <div class="fr-label">{{ t('同步歌单与歌曲') }}</div>
                <div class="fr-hint">{{ t('将本地歌单/歌曲上传云端，并拉取其他设备的新增与修改。') }}</div>
              </div>
              <div class="fr-ctl">
                <button class="btn sm primary" @click="syncChoiceOpen = true" :disabled="cloud.busy">{{ cloud.busy ? t('同步中…') : t('立即同步') }}</button>
              </div>
            </div>
            <div class="field-row">
              <div>
                <div class="fr-label">{{ t('同步曲目存放目录') }}</div>
                <div class="fr-hint">{{ cloud.dir || '—' }}</div>
              </div>
            </div>
            <div v-if="cloud.err" style="font-size:var(--fs-sm);color:var(--t-err);margin-top:6px">{{ cloud.err }}</div>
            <div v-if="cloud.last && cloud.last.ok" style="font-size:var(--fs-sm);color:var(--stone);margin-top:6px">
              {{ t('上传 ') }}{{ cloud.last.uploadedSongs }}{{ t(' 曲 / ') }}{{ cloud.last.uploadedPlaylists }}{{ t(' 单，下载 ') }}{{ cloud.last.downloadedSongs }}{{ t(' 曲，歌单共 ') }}{{ cloud.last.appliedPlaylists }}{{ t(' 个') }}
            </div>
            <div v-if="cloud.last && cloud.last.ok && cloud.last.missingBytes" style="font-size:var(--fs-sm);color:var(--t-warn);margin-top:4px">
              {{ t('注意：有 ') }}{{ cloud.last.missingBytes }}{{ t(' 首曲目在本机找不到 MIDI 内容（曲库记录与本地缓存都没有字节），已跳过备份。请重新导入这些文件后再同步。') }}
            </div>
          </template>

          <template v-else>
            <div class="field-row">
              <div>
                <div class="fr-label">{{ t('未登录') }}</div>
                <div class="fr-hint">{{ t('请点击左下角用户头像登录 / 注册后进行云同步。') }}</div>
              </div>
            </div>
            <div v-if="cloud.err" style="font-size:var(--fs-sm);color:var(--t-err);margin-top:6px">{{ cloud.err }}</div>
          </template>
        </div>
      </div>

      </div><!-- settings-main -->
      </div><!-- settings-layout -->
      <div class="settings-foot">
        <div class="integrity-ok" v-if="state.integrity?.ok">
          <Icon name="check" :size="14" /> {{ t('没有问题，一切正常') }}
        </div>
        <button v-if="keysDirty && firstIssue" class="btn sm issue-link" data-guide="shortcut-issue" @click="showIssue">{{ t('检查快捷键冲突') }}</button>
        <button class="btn" :disabled="saving" @click="cancel">{{ t('取消') }}</button>
        <button class="btn primary" data-guide="settings-save" :disabled="initializing || loadFailed || saving || hkBusy || !!(keysDirty && firstIssue)" @click="apply">{{ t('保存') }}</button>
      </div>
    </div>

    <!-- 立即同步：先选择以本机还是云端存档为准 -->
    <CloudSyncChoiceDialog :open="syncChoiceOpen" @close="syncChoiceOpen = false" />
  </div>
</template>

<style scoped>
.gpu-pack { padding: var(--sp-2) 0; border-top: 1px solid var(--hairline); overflow-wrap: anywhere; }
</style>
<style scoped>
/* ---- 操作系统级全局热键（用户自己录制） ---- */
.hk-sec { margin-top: 18px; padding-top: 14px; border-top: 1px solid var(--border); }
.hk-head { display: flex; align-items: center; gap: var(--sp-2); margin-bottom: 6px; }
.hk-head b { font-size: var(--fs-md); }
.hk-head .sp { flex: 1; }
.hk-row { display: flex; align-items: center; gap: var(--sp-3); padding: 7px 0;
          border-bottom: 1px dashed var(--border); }
.hk-row:last-child { border-bottom: none; }
.hk-lb { flex: none; width: 108px; font-size: var(--fs-md); }
.hk-val { flex: 1; display: flex; align-items: center; gap: var(--sp-1); flex-wrap: wrap; min-width: 0; }
.hk-val .kbd-key.ok { border-color: var(--success-text, var(--t-ok)); color: var(--ink); }
.hk-val .kbd-key.bad { border-color: var(--brand-coral); color: var(--brand-coral); }
.hk-val .kbd-key.rec { border-style: dashed; border-color: var(--accent); color: var(--brand-text); }
  .hk-bad { font-size: var(--fs-xs); color: var(--brand-coral); }
  /* 线路测速表：等宽数字对齐，好横向比较（不是卡片流） */
  .sp-table { margin-top: 8px; border: 1px solid var(--hairline); border-radius: var(--r-md); overflow: hidden; }
  .sp-tr { display: grid; grid-template-columns: minmax(120px, 1.4fr) 84px 82px 96px 62px; align-items: center;
           gap: var(--sp-2); padding: 6px 10px; font-size: var(--fs-md); border-top: 1px solid var(--hairline); }
  .sp-tr:first-child { border-top: 0; }
  .sp-th { color: var(--text-soft); font-size: var(--fs-sm); background: color-mix(in srgb, var(--ink) 4%, transparent); }
  .sp-num { font-variant-numeric: tabular-nums; }
  .sp-name { display: flex; align-items: center; gap: var(--sp-2); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .sp-name em { font-style: normal; font-size: var(--fs-xs); padding: 1px 5px; border-radius: var(--r-pill);
                color: var(--brand-text); border: 1px solid var(--accent); }
  .sp-kind { color: var(--text-soft); }
  .sp-tr.best { background: color-mix(in srgb, var(--accent) 10%, transparent); }
  .sp-tr.dead { opacity: .55; }
  .sp-act { text-align: right; }
  .sp-use { font-size: var(--fs-sm); min-height: 28px; padding: 0 8px; border-radius: var(--r-sm); cursor: pointer;
            border: 1px solid var(--hairline); background: transparent; color: var(--ink); }
  .sp-use:disabled { opacity: .4; cursor: default; }
  .sp-empty { padding: 10px; font-size: var(--fs-sm); color: var(--text-soft); }

  .settings-card.overlay-card {
    container: settings / inline-size;
    width: min(950px, 96vw);
    height: min(704px, 94vh);
    max-width: calc(100vw - 24px);
    max-height: calc(100vh - 24px);
    padding: 0;
    color: var(--text);
    border-radius: var(--r-lg);
  }
  /* The material layer may be translucent, dialogs must not be. */
  .overlay .settings-card.overlay-card {
    background: var(--ui-popover, var(--canvas)) !important;
    border-color: var(--ui-edge) !important;
    backdrop-filter: none;
  }
  .settings-head, .settings-foot {
    flex: none;
    gap: var(--sp-2);
    margin: 0;
    padding: var(--sp-3) var(--sp-4);
    align-items: center;
  }
  .settings-head { position: relative; z-index: 8; border-bottom: 1px solid var(--ui-edge); }
  .settings-symbol { display: grid; place-items: center; flex: none; color: var(--accent); }
  .settings-title { font-size: var(--fs-lg); white-space: nowrap; }
  .settings-close { flex: none; }
  .settings-search {
    margin-left: auto;
    display: flex;
    gap: var(--sp-1);
    align-items: center;
    flex: 0 1 360px;
    min-width: 0;
    padding-inline: var(--sp-2);
    border: 1px solid var(--ui-edge);
    border-radius: var(--r-sm);
    background: var(--ui-field);
    color: var(--ui-muted);
  }
  .settings-search:focus-within { border-color: var(--accent); }
  .settings-search .settings-search-input {
    flex: 1; min-width: 0; min-height: 32px; padding: 0 var(--sp-1);
    border: 0; background: transparent; color: var(--text);
    outline: none; box-shadow: none; font-size: var(--fs-sm);
  }
  .settings-search-results {
    position: absolute; top: calc(100% - var(--sp-1)); right: var(--sp-4);
    width: min(460px, calc(100% - var(--sp-5) * 2)); max-height: min(360px, 56vh);
    overflow: auto; overscroll-behavior: contain; padding: var(--sp-1);
    background: var(--ui-popover, var(--canvas)); border: 1px solid var(--ui-edge);
    box-shadow: var(--sh-3); border-radius: var(--r-md);
  }
  .settings-search-item {
    display: flex; flex-direction: column; align-items: flex-start; gap: 2px; width: 100%;
    padding: var(--sp-2) var(--sp-3); border: 0; background: transparent; color: var(--text);
    cursor: pointer; border-radius: var(--r-sm); text-align: left; overflow-wrap: anywhere;
  }
  .settings-search-item:hover, .settings-search-item.current { background: var(--ui-hover); }
  .settings-search-item.current { box-shadow: inset 3px 0 var(--accent); }
  .settings-search-item span, .settings-search-empty { color: var(--ui-muted); font-size: var(--fs-sm); }
  .settings-search-empty { padding: var(--sp-2); }
  :deep(.set-flash) { outline: 2px solid var(--accent); outline-offset: -2px; border-radius: var(--r-sm); }
  .settings-layout {
    display: grid;
    flex: 1;
    min-height: 0;
    grid-template-columns: minmax(134px, 17%) minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr);
  }
  .settings-tabs {
    flex-flow: column nowrap;
    align-items: stretch;
    min-height: 0;
    margin: 0;
    padding: var(--sp-3) var(--sp-2);
    overflow: hidden auto;
    overscroll-behavior: contain;
    border: 0;
    border-right: 1px solid var(--ui-edge);
    border-radius: 0;
    background: var(--ui-inset) !important;
    backdrop-filter: none;
  }
  .settings-tabs .ov-tab {
    flex: none;
    display: flex;
    align-items: center;
    text-align: left;
    gap: var(--sp-2);
    padding: var(--sp-2) var(--sp-3);
    min-height: 36px;
    font-size: var(--fs-sm);
    color: var(--text2);
    border-radius: var(--r-sm);
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .settings-tabs .ov-tab :deep(svg) { flex: none; }
  .settings-tabs .ov-tab:hover { background: var(--ui-hover); color: var(--text); }
  .settings-tabs :deep(.fu-tab-ind) { border-radius: var(--r-sm); box-shadow: none; }
  .settings-tabs:not(.fu-slide-tabs) .ov-tab.active { background: var(--accent); color: var(--on-accent); }
  .section-select { display: none; }
  .settings-main { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
  .settings-body {
    container: settings-content / inline-size;
    padding: var(--sp-3) var(--sp-4) var(--sp-4);
    overflow: auto;
    overscroll-behavior: contain;
    scrollbar-gutter: stable;
    scroll-padding-block: var(--sp-3);
  }
  .settings-body :deep(.field-row) {
    min-width: 0; min-height: 48px; margin: 0; padding: var(--sp-2) 0;
    border-color: var(--ui-edge); gap: var(--sp-3); overflow-wrap: anywhere;
  }
  .settings-body :deep(.field-row > *) { min-width: 0; }
  .settings-body :deep(.fr-ctl) { flex-wrap: wrap; max-width: 62%; justify-content: flex-end; }
  .settings-body :deep(.fr-ctl > *) { max-width: 100%; }
  #window-close-action {flex-wrap:wrap; row-gap:var(--sp-1);}
  #window-close-action [role=radio] {flex:1 1 auto; text-align:center; white-space:normal;}
  #window-close-action [role=radio]:focus-visible {outline:2px solid var(--accent); outline-offset:2px;}
  .settings-body :deep(.fr-hint) { font-size: var(--fs-xs); color: var(--ui-muted); line-height: 1.5; }
  .settings-body :deep(.fr-label) { font-size: var(--fs-sm); }
  .settings-card :deep(.ov-input) { background: var(--ui-field); border-color: var(--ui-edge); }
  .settings-card :deep(option) { background: var(--ui-popover); color: var(--text); }
  .settings-card :deep(:is(button, summary, [role=radio], .ov-input):focus-visible) {
    outline: 2px solid var(--accent); outline-offset: -2px;
  }
  .settings-foot { flex-wrap: wrap; border-top: 1px solid var(--ui-edge); }
  .settings-foot .btn { min-width: 76px; }
  .settings-foot .integrity-ok {
    margin: 0 auto 0 0;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--ui-muted);
    font-size: var(--fs-xs);
  }
  .integrity-ok :deep(svg) { color: var(--success-text); }
  .integrity-bar { max-height: min(22vh, 10rem); overflow: auto; margin: var(--sp-2) var(--sp-3) 0; }
  .integrity-head { flex-wrap: wrap; }
  .integrity-title { flex-basis: 160px; }
  .ai-settings-pages { display: flex; flex-wrap: wrap; gap: var(--sp-2); padding: 0 0 var(--sp-3); }
  .settings-body :deep(.kbd-key) {
    display: inline-block; background: var(--ui-field); backdrop-filter: none;
  }
  .kbd-keys { flex-wrap: wrap; }
  .kbd-row { gap: var(--sp-2); flex-wrap: wrap; }
  .setting-quick, .hk-head, .hk-row { flex-wrap: wrap; }
  .setting-quick { display: flex; align-items: center; gap: var(--sp-2); margin-bottom: var(--sp-3); font-size: var(--fs-sm); }
  .settings-main > .setting-quick { padding: var(--sp-3); }
  .setting-quick[data-guide], nav.setting-quick {
    padding: var(--sp-2); background: var(--ui-inset); border-radius: var(--r-md);
  }
  .key-reference { margin-top: var(--sp-3); font-size: var(--fs-sm); }
  .key-reference summary { cursor: pointer; padding: var(--sp-2); }
  .issue-link { margin-right: auto; color: var(--t-err); }
  .hk-bad { flex-basis: 100%; overflow-wrap: anywhere; }

  @container settings (max-width: 760px) {
    .settings-layout { grid-template-columns: minmax(0,1fr); grid-template-rows: auto minmax(0,1fr); }
    .settings-tabs { display: none; }
    .settings-layout .section-select {
      display: block; width: calc(100% - var(--sp-3) * 2);
      margin: var(--sp-2) var(--sp-3) 0;
    }
    .settings-head, .settings-foot { gap: var(--sp-2); padding: var(--sp-2) var(--sp-3); }
    .settings-title { font-size: var(--fs-md); }
    .settings-body { padding: var(--sp-3); }
    .settings-head .settings-search-results { width: calc(100% - var(--sp-3) * 2); right: var(--sp-3); }
  }
  @container settings (max-width: 460px) {
    .settings-head { flex-wrap: wrap; }
    .settings-close { margin-left: auto; }
    .settings-head .settings-search { order: 1; flex-basis: 100%; }
    .settings-foot .integrity-ok { font-size: var(--fs-xs); max-width: 37%; }
    .settings-foot .btn { min-width: 0; }
  }
  @container settings-content (max-width: 596px) {
    .settings-body :deep(.field-row) { flex-direction: column; align-items: stretch; gap: var(--sp-2); }
    .settings-body :deep(.fr-ctl) { max-width: 100%; justify-content: flex-start; }
    .settings-body :deep(.ov-input) { max-width: 100%; min-width: 0; }
    .hk-lb { width: 100%; }
    .sp-table { overflow-x: auto; }
  }
</style>
