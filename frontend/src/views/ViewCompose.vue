<script setup>
import AcePrecision from '../components/models/AcePrecision.vue';
function openAceCredit() { window.fuBridge?.openExternal('https://acemusic.ai'); }
import { computed, reactive, ref, watch, onMounted, onActivated, onDeactivated, onBeforeUnmount, nextTick } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import Icon from '../components/Icon.vue';
import CreationHeading from '../components/creation/CreationHeading.vue';
import AceWaveform from '../components/ace/AceWaveform.vue';
import { useAppStore } from '../stores/app';
import { useListening } from '../stores/listening.js';
import { t } from '../core/i18n.js';
import { sendConversion } from '../core/format-handoff.js';
import { AcePcmPlayer, decodePcm } from '../core/ace/player.js';
import { startersFrom } from '../core/ace/starters.js';
import {
  createAceProgress, applyAceEvent, isAceFinalStatus, ACE_TERMINAL_STATUSES, estimateAcePercent, stripLyricTimestamps,
} from '../core/ace/events.js';

const bridge = typeof window !== 'undefined' ? window.fuBridge?.ace : null;
const app = useAppStore();
const listening = useListening();
const router = useRouter();
const route = useRoute();
const player = new AcePcmPlayer();
const previewPlayer = new AcePcmPlayer();

const STREAM_CHUNK = 48000 * 10;
const ACTIVE_STATUSES = ['created', 'queued', 'running', 'pausing'];
const KEY_CHOICES = ['', 'C major', 'A minor', 'G major', 'E minor', 'D major', 'B minor', 'F major', 'D minor', 'B♭ major', 'E♭ major', 'A major', 'F♯ minor'];
const DURATION_MARKS = [30, 60, 90, 120, 180, 240, 300];
const AUDIO_FORMATS = ['flac', 'mp3', 'wav'];
const LANGUAGE_LABEL = {
  zh: '中文', en: '英文', ja: '日文', ko: '韩文', es: '西语', fr: '法语', de: '德语', ru: '俄语',
};

function isActiveStatus(st) { return ACTIVE_STATUSES.includes(String(st || '')); }
function errorText(r) {
  const code = r && r.code;
  if (code === 'ACE_NOT_INSTALLED') return t('未找到 acemusic 命令行，请在服务设置里指定路径');
  if (code === 'ACE_NOT_CONFIGURED') return t('未找到模型目录，请在服务设置里填写 models 路径');
  if (code === 'ACE_OFFLINE') return t('ACE Music 服务未启动');
  if (code === 'ACE_WARMING' || (r && r.status === 503)) return t('模型仍在加载，请稍候再试');
  if (code === 'ACE_TIMEOUT') return t('ACE 服务响应超时');
  if (code === 'ACE_TOO_LARGE') return t('音频文件超过 300 MB 上限');
  if (code === 'ACE_WARM' || (r && r.status === 502)) return t('模型进程出错，请查看 ACE 服务状态');
  if (code === 'ACE_UNSUPPORTED') return t('当前平台没有可用的 ACE Music 预编译命令行，请手动安装');
  if (code === 'ACE_NO_SPACE') return (r && r.error) || t('磁盘空间不足');
  if (code === 'ACE_CANCELLED') return t('已取消安装');
  if (code === 'ACE_SCORE_FAILED') {
    const msg = String((r && r.error) || '');
    if (/abc2midi/i.test(msg)) return t('MIDI 导出需要 abc2midi（abcMIDI 套件）。安装后加入 PATH，或在服务设置里指定 abc2midi 路径；当前可先「复制 ABC」。');
    if (/abc2xml/i.test(msg)) return t('MusicXML 导出需要 abc2xml。安装后加入 PATH，或在服务设置里指定 abc2xml 路径；当前可先「复制 ABC」。');
    return (r && r.error) || t('乐谱导出失败');
  }
  return (r && r.error) || t('操作失败');
}
function toast(msg, type = 'ok') { app.toast(msg, type); }

// ---------- 服务状态 ----------
const status = ref(null);
const statusBusy = ref(false);
const configOpen = ref(false);
const config = reactive({ cli: '', models: '', out: '', endpoint: '', abc2midi: '', abc2xml: '' });
const startedAt = ref(0);
const nowTick = ref(Date.now());
let statusTimer = null;
let clockTimer = null;

const online = computed(() => !!(status.value && status.value.found && status.value.readiness === 'ready'));
const found = computed(() => !!(status.value && status.value.found));
const warming = computed(() => found.value && (status.value.readiness === 'warming' || status.value.readiness === 'cold' || status.value.readiness === 'unknown'));
const failed = computed(() => found.value && status.value.readiness === 'failed');
const installed = computed(() => !!(status.value && status.value.installed));
const serviceBusy = computed(() => !!(status.value && (status.value.busy || (status.value.running && status.value.running.length))));
const startupPercent = computed(() => {
  const models = (status.value && status.value.startup && status.value.startup.models) || [];
  if (!models.length) return 0;
  const loaded = models.filter((m) => m.status === 'loaded').length;
  if (loaded === models.length) return 100;
  return Math.max(4, Math.round((loaded / models.length) * 96));
});
const warmElapsed = computed(() => {
  const base = Number(status.value && status.value.startup && status.value.startup.seconds) || 0;
  const extra = startedAt.value ? Math.max(0, Math.round((nowTick.value - startedAt.value) / 1000)) : 0;
  return Math.max(base, extra);
});
const statusTone = computed(() => {
  if (!status.value) return 'idle';
  if (online.value) return serviceBusy.value ? 'live' : 'ok';
  if (warming.value) return 'warn';
  if (failed.value) return 'err';
  return 'idle';
});
const statusText = computed(() => {
  const s = status.value;
  if (!s) return t('正在连接 ACE Music…');
  if (!s.found) {
    const inst = s.install;
    if (inst && inst.running) return t('正在安装 ACE Music 组件');
    if (inst && !inst.ready) return s.installed ? t('ACE Music 组件未安装完整') : t('未安装 ACE Music');
    return s.installed ? t('ACE Music 服务未启动') : t('未安装 ACE Music');
  }
  if (s.readiness === 'ready') return serviceBusy.value ? t('服务就绪 · 正在生成') : t('服务就绪');
  if (s.readiness === 'warming' || s.readiness === 'cold') return t('模型加载中') + ' ' + startupPercent.value + '%';
  if (s.readiness === 'failed') return t('模型加载失败');
  return t('服务连接中…');
});
const hardware = computed(() => (status.value && status.value.hardware) || null);
const hardwareLabel = computed(() => {
  const h = hardware.value;
  if (!h) return '';
  const parts = [];
  parts.push(h.gpuName || t('本机 GPU'));
  if (h.gpuBytes > 0) parts.push(Math.max(1, Math.round(h.gpuBytes / 1024 ** 3)) + ' GB');
  if (h.precision) parts.push(String(h.precision).toUpperCase());
  if (status.value && status.value.lmBackend) parts.push(status.value.lmBackend);
  return parts.join(' · ');
});

// 安装状态
const installInfo = computed(() => (status.value && status.value.install) || null);
const installReady = computed(() => !!(installInfo.value && installInfo.value.ready));
const installRunning = computed(() => !!(installInfo.value && installInfo.value.running));
const installPct = computed(() => Math.max(0, Math.min(100, Math.round(Number(installInfo.value && installInfo.value.percent) || 0))));
const installStep = computed(() => (installInfo.value && installInfo.value.step) || '');
const installNeeds = computed(() => (installInfo.value && Array.isArray(installInfo.value.needs) ? installInfo.value.needs : []));
const INSTALL_STEP_LABEL = { cli: '命令行', runtime: 'Python 运行环境', models: '模型' };
const installStepLabel = computed(() => {
  const key = installStep.value;
  return key ? t(INSTALL_STEP_LABEL[key] || key) : '';
});
const precision = ref('');
const installSource = ref('auto');
const installBusy = ref(false);
const installCancelling = ref(false);
const installErr = ref('');
const installError = computed(() => installErr.value || (installInfo.value && installInfo.value.error) || '');

async function refreshStatus({ silent = false } = {}) {
  if (!bridge) return;
  if (!silent) statusBusy.value = true;
  try {
    const r = await bridge.status();
    if (r && (r.ok || r.found !== undefined)) {
      status.value = r;
      if (!configOpen.value) {
        config.cli = (r.config && r.config.cli) || '';
        config.models = (r.config && r.config.models) || '';
        config.out = (r.config && r.config.out) || '';
        config.endpoint = (r.config && r.config.endpoint) || '';
        config.abc2midi = (r.config && r.config.abc2midi) || '';
        config.abc2xml = (r.config && r.config.abc2xml) || '';
      }
      if (r.found && r.readiness === 'ready' && !current.value && (r.running?.length || r.queued?.length)) {
        void attach(r.running[0] || r.queued[0]);
      }
    } else if (!silent) {
      toast(errorText(r), 'warn');
    }
  } finally {
    statusBusy.value = false;
  }
  scheduleStatusPoll();
}

function scheduleStatusPoll() {
  if (statusTimer) { clearTimeout(statusTimer); statusTimer = null; }
  if (!bridge) return;
  const delay = installRunning.value ? 1500 : ((warming.value || (status.value && !status.value.found)) ? 2000 : 12000);
  statusTimer = setTimeout(() => { void refreshStatus({ silent: true }); }, delay);
}

async function startService() {
  if (!bridge || statusBusy.value) return;
  statusBusy.value = true;
  try {
    const r = await bridge.start();
    if (!r || !r.ok) { toast(errorText(r), 'warn'); return; }
    if (r.already) { toast(t('服务已在运行')); return; }
    startedAt.value = Date.now();
    toast(t('已请求启动 ACE 服务，模型加载约需数分钟'));
    await refreshStatus({ silent: true });
    scheduleStatusPoll();
  } finally { statusBusy.value = false; }
}

async function stopService() {
  if (!bridge || statusBusy.value) return;
  if (serviceBusy.value && !await app.confirmDialog({ title: t('停止 ACE 服务'), msg: t('仍有歌曲在生成，停止服务会中断当前任务，确定继续？'), okText: t('停止服务') })) return;
  statusBusy.value = true;
  try {
    const r = await bridge.stop();
    if (!r || !r.ok) { toast(errorText(r), 'warn'); return; }
    startedAt.value = 0;
    stopEventLoop();
    pauseAllPlayback();
    current.value = null;
    toast(t('已请求停止 ACE 服务'));
    await refreshStatus({ silent: true });
  } finally { statusBusy.value = false; }
}

async function saveConfig() {
  if (!bridge || statusBusy.value) return;
  statusBusy.value = true;
  try {
    const r = await bridge.config({ cli: config.cli, models: config.models, out: config.out, endpoint: config.endpoint, abc2midi: config.abc2midi, abc2xml: config.abc2xml });
    if (!r || r.error) { toast(errorText(r), 'warn'); return; }
    status.value = r;
    config.cli = (r.config && r.config.cli) || '';
    config.models = (r.config && r.config.models) || '';
    config.out = (r.config && r.config.out) || '';
    config.endpoint = (r.config && r.config.endpoint) || '';
    config.abc2midi = (r.config && r.config.abc2midi) || '';
    config.abc2xml = (r.config && r.config.abc2xml) || '';
    configOpen.value = false;
    toast(t('ACE 服务设置已保存'));
    scheduleStatusPoll();
  } finally { statusBusy.value = false; }
}

// 应用内安装
async function startInstall() {
  if (!bridge || installBusy.value || installRunning.value) return;
  installErr.value = '';
  installBusy.value = true;
  try {
    const r = await bridge.install({ source: installSource.value, precision: precision.value || installInfo.value?.precision || 'auto' });
    if (!r || !r.ok) { installErr.value = errorText(r); toast(installErr.value, 'warn'); return; }
    if (r.already) toast(t('ACE Music 组件已就绪'));
    else toast(t('已开始安装 ACE Music，可在任务中心查看进度'));
    await refreshStatus({ silent: true });
    scheduleStatusPoll();
  } catch (e) {
    installErr.value = String((e && e.message) || e);
    toast(installErr.value, 'warn');
  } finally { installBusy.value = false; }
}

async function cancelInstall() {
  if (!bridge || installCancelling.value) return;
  installCancelling.value = true;
  try {
    const r = await bridge.installCancel();
    if (!r || !r.ok) { toast(errorText(r), 'warn'); return; }
    toast(t('已请求取消安装'));
    await refreshStatus({ silent: true });
  } finally { installCancelling.value = false; }
}

// 使用本机已有安装（手动选择 → 校验 → 启用）
const existingCheck = ref(null);
const existingBusy = ref(false);
const existingApplying = ref(false);
const configPicking = ref('');

async function pickExistingInstall() {
  if (!bridge || existingBusy.value || installRunning.value) return;
  existingBusy.value = true;
  existingCheck.value = null;
  try {
    const r = await bridge.pickExisting();
    if (!r || r.cancelled) return;
    if (!r.ok) { toast(errorText(r), 'warn'); return; }
    existingCheck.value = r;
  } catch (e) { toast(String((e && e.message) || e), 'warn'); }
  finally { existingBusy.value = false; }
}

async function useExistingInstall() {
  const check = existingCheck.value;
  if (!bridge || !check || !check.dir || existingApplying.value) return;
  existingApplying.value = true;
  try {
    const r = await bridge.useExisting({ dir: check.dir });
    if (!r || !r.ok) {
      if (r && r.check) existingCheck.value = r.check;
      toast(errorText(r), 'warn');
      return;
    }
    existingCheck.value = null;
    installErr.value = '';
    toast(t('已启用本机已有的 ACE Music 安装'));
    await refreshStatus({ silent: true });
    scheduleStatusPoll();
  } catch (e) { toast(String((e && e.message) || e), 'warn'); }
  finally { existingApplying.value = false; }
}

async function pickConfigPath(kind) {
  if (!bridge || configPicking.value) return;
  configPicking.value = kind;
  try {
    const r = await bridge.pickPath(kind);
    if (!r || r.cancelled) return;
    if (!r.ok) { toast(errorText(r), 'warn'); return; }
    if (kind === 'cli') { config.cli = r.path || ''; toast(t('已选择并校验 acemusic 命令行')); }
    else if (kind === 'models') { config.models = r.path || ''; toast(t('已选择并校验模型目录')); }
    else if (kind === 'out') { config.out = r.path || ''; toast(t('已选择作品库目录')); }
  } catch (e) { toast(String((e && e.message) || e), 'warn'); }
  finally { configPicking.value = ''; }
}

// ---------- 作曲表单 ----------
const caption = ref('');
const lyrics = ref('');
const instrumental = ref(false);
const durationSec = ref(120);
const durationAuto = ref(false);
const bpm = ref('');
const keyscale = ref('');
const timesignature = ref('');
const seed = ref('');
const wantAbc = ref(false);
const streaming = ref(true);
const advOpen = ref(false);
const coverSource = ref(null);
const generating = ref(false);
const promptName = ref('');
const savingPrompt = ref(false);
const showPromptSave = ref(false);
const inspirationOffset = ref(0);

const inspiration = computed(() => startersFrom(inspirationOffset.value, 3));
const durationValue = computed(() => Math.max(30, Math.min(300, Math.round(Number(durationSec.value) || 120))));
const durationFill = computed(() => ((durationValue.value - 30) / 270) * 100);
const captionCount = computed(() => caption.value.trim().length);
const lyricsCount = computed(() => lyrics.value.replace(/\[[^\]]*\]/g, '').trim().length);
const canGenerate = computed(() => captionCount.value > 0);
const writeSeconds = computed(() => Math.max(1, Math.round(durationValue.value / 2)));
const coverLabel = computed(() => (coverSource.value ? (coverSource.value.title || coverSource.value.id.slice(0, 8)) : ''));

function durationMarkLabel(s) {
  if (s < 60) return s + 's';
  return (s % 60 === 0 ? String(s / 60) : (s / 60).toFixed(1)) + 'm';
}

function reshuffleInspiration() {
  inspirationOffset.value += 3;
}

function pickStarter(st) {
  if (!st) return;
  caption.value = st.caption || '';
  if (st.lyrics) {
    lyrics.value = st.lyrics;
    instrumental.value = false;
  }
  advOpen.value = advOpen.value || false;
}

function clearCover() { coverSource.value = null; }
function setCoverSource(src) {
  coverSource.value = src;
  const s = Number(src && src.seconds);
  if (Number.isFinite(s) && s > 0) { durationSec.value = Math.max(30, Math.min(300, Math.round(s))); durationAuto.value = false; }
}

function sanitizeBpmInput(e) {
  bpm.value = String((e && e.target && e.target.value) || '').replace(/[^\d.]/g, '').slice(0, 6);
}
function sanitizeSeedInput(e) {
  seed.value = String((e && e.target && e.target.value) || '').replace(/[^\d]/g, '').slice(0, 10);
}
function randomSeed() {
  seed.value = String(Math.floor(1 + Math.random() * 2147483646));
}

// ---------- 示例库 ----------
const examples = ref([]);
const examplesLoaded = ref(false);
const showExamples = ref(false);
const exampleQuery = ref('');
const exampleLang = ref('');
const exampleFiltered = computed(() => {
  const q = exampleQuery.value.trim().toLowerCase();
  return examples.value.filter((ex) => {
    if (exampleLang.value && ex.language !== exampleLang.value) return false;
    if (!q) return true;
    return [ex.id, ex.style, ex.caption, ex.family].some((v) => String(v || '').toLowerCase().includes(q));
  }).slice(0, 60);
});
const exampleLangs = computed(() => [...new Set(examples.value.map((ex) => ex.language).filter(Boolean))].sort());

async function openExamples() {
  showExamples.value = !showExamples.value;
  if (!showExamples.value || examplesLoaded.value || !bridge) return;
  const r = await bridge.examples();
  if (r && r.ok && Array.isArray(r.examples)) {
    examples.value = r.examples;
    examplesLoaded.value = true;
  } else {
    toast(errorText(r), 'warn');
  }
}

function pickExample(ex) {
  caption.value = ex.caption || '';
  if (ex.lyrics) { lyrics.value = ex.lyrics; instrumental.value = false; }
  showExamples.value = false;
}

// ---------- 已存提示词 ----------
const prompts = ref([]);
const pickedPrompt = ref('');
async function loadPrompts() {
  if (!bridge) return;
  const r = await bridge.prompts('list');
  if (r && r.ok && Array.isArray(r.prompts)) prompts.value = r.prompts;
}
function applyPrompt() {
  const p = prompts.value.find((x) => x.id === pickedPrompt.value);
  if (!p) return;
  caption.value = p.caption || '';
  lyrics.value = p.lyrics || '';
  if (lyrics.value.trim()) instrumental.value = false;
}
async function savePrompt() {
  const name = promptName.value.trim();
  if (!name || !caption.value.trim()) { toast(t('请填写提示词名称和歌曲描述'), 'warn'); return; }
  if (!bridge || savingPrompt.value) return;
  savingPrompt.value = true;
  try {
    const r = await bridge.prompts('save', { name, caption: caption.value, lyrics: lyrics.value, language: '', style: '' });
    if (!r || !r.ok) { toast(errorText(r), 'warn'); return; }
    toast(t('提示词已保存'));
    promptName.value = '';
    showPromptSave.value = false;
    await loadPrompts();
  } finally { savingPrompt.value = false; }
}
async function deletePrompt(id) {
  if (!bridge || !id) return;
  const r = await bridge.prompts('delete', { id });
  if (r && r.ok) { if (pickedPrompt.value === id) pickedPrompt.value = ''; await loadPrompts(); }
  else toast(errorText(r), 'warn');
}

// ---------- 当前作品 / 生成与试听 ----------
const current = ref(null);
const livePlay = ref(true);
const audioReady = ref(false);
const currentPlaying = ref(false);
const previewPlaying = ref(false);
const previewId = ref('');
const playheadSec = ref(0);
const retaking = ref(false);
const scoreOpen = ref(false);
const scoreCopied = ref(false);
const coverOpen = ref(false);
const coverCaption = ref('');
const coverBpm = ref('');
const covering = ref(false);
let pollToken = 0;
let eventTimer = null;
let previewToken = 0;
let streamFetched = 0;
let pullingToken = 0;
let rafClock = 0;
let scoreCopyTimer = null;
let unsubPlayer = null;
let unsubPreview = null;

const currentProgress = computed(() => current.value && current.value.progress ? current.value.progress : null);
const currentFinal = computed(() => !!(current.value && isAceFinalStatus(current.value.status)));
const currentActive = computed(() => !!(current.value && isActiveStatus(current.value.status)));
const currentStatusLabel = computed(() => {
  const st = (current.value && current.value.status) || '';
  if (st === 'complete') return t('已完成');
  if (st === 'failed') return t('失败');
  if (st === 'stopped') return t('已停止');
  if (st === 'paused') return t('已暂停');
  if (st === 'pausing') return t('正在暂停…');
  if (st === 'queued' || st === 'created') return t('排队中');
  if (st === 'running') return t('生成中');
  return t('准备中');
});
const stageText = computed(() => {
  const p = currentProgress.value;
  if (!p) return '';
  if (p.error) return p.error;
  const st = current.value && current.value.status;
  if (st === 'queued' || st === 'created') return t('等待空闲模型');
  if (st === 'complete') return t('生成完成');
  if (st === 'stopped') return t('生成已停止，保留已生成部分');
  if (st === 'paused') return t('已暂停');
  if (p.stageKey === 'plan') return t('规划曲式与配器');
  if (p.stageKey === 'abc') return t('编写乐谱') + (p.tokens ? ' · ' + p.tokens : '');
  if (p.stageKey === 'music') return t('生成音乐') + (p.tokens ? ' · ' + p.tokens : '');
  if (p.stageKey === 'dit') return t('渲染音频窗口');
  if (p.stageKey === 'decoder') return t('解码音频');
  return t('生成中');
});
const phaseText = computed(() => {
  const st = (current.value && current.value.status) || '';
  if (st === 'complete') return t('已完成');
  if (st === 'queued' || st === 'created') return t('排队中');
  if (st === 'failed') return t('失败');
  if (st === 'stopped') return t('已停止');
  if (st === 'paused') return t('已暂停');
  if (audioSeconds.value > 0) return t('渲染音频');
  const p = currentProgress.value || {};
  if (p.stageKey === 'abc') return t('写乐谱');
  if (p.stageKey === 'plan') return t('规划结构');
  if (p.tokens || p.metadata || p.abc) return t('写音符');
  return t('加载中');
});
const targetSeconds = computed(() => {
  const cur = current.value;
  if (!cur) return 0;
  const meta = cur.progress && cur.progress.metadata;
  if (meta && Number(meta.duration) > 0) return Number(meta.duration);
  if (cur.options && Number(cur.options.duration) > 0) return Number(cur.options.duration);
  return 0;
});
const audioSeconds = computed(() => {
  const p = currentProgress.value;
  return p ? p.audioEnd / (p.sampleRate || 48000) : 0;
});
const percent = computed(() => currentProgress.value ? estimateAcePercent(currentProgress.value, targetSeconds.value) : 0);
const elapsedSec = computed(() => Math.max(0, Math.round((currentProgress.value && currentProgress.value.elapsed) || 0)));
const timelineSeconds = computed(() => Math.max(targetSeconds.value, audioSeconds.value, 1));
const liveAudioAvailable = computed(() => audioSeconds.value > 0.05 || (player.durationFrames > 0));
const hasAudio = computed(() => liveAudioAvailable.value);
const firstAudio = computed(() => !!(currentProgress.value && (currentProgress.value.audioEnd > 0 || currentProgress.value.firstPcm)));

const fullCaption = computed(() => {
  const cur = current.value;
  if (!cur) return '';
  return (cur.song && cur.song.title) || (cur.options && cur.options.caption) || '';
});
const shortTitle = computed(() => {
  const full = fullCaption.value;
  if (!full) return '';
  const first = full.split(/[，,。;；\n]/)[0];
  return first.slice(0, 28);
});
const subtitle = computed(() => {
  const full = fullCaption.value;
  const short = shortTitle.value;
  if (!full || full.length <= short.length) return '';
  const rest = full.slice(short.length);
  return rest.replace(/^[，,。;；\n\s]+/, '');
});
const planMeta = computed(() => {
  const cur = current.value;
  const meta = (cur && cur.progress && cur.progress.metadata) || {};
  const opts = (cur && cur.options) || {};
  return {
    bpm: meta.bpm != null && meta.bpm !== '' ? meta.bpm : opts.bpm,
    keyscale: meta.keyscale || opts.keyscale || '',
    timesignature: meta.timesignature != null && meta.timesignature !== '' ? meta.timesignature : opts.timesignature,
    language: String(meta.language || '').toLowerCase(),
  };
});
const voiceLabel = computed(() => {
  const lang = planMeta.value.language;
  const cur = current.value;
  if (!lang || lang === 'unknown' || lang === 'zxx' || lang === 'und') {
    return cur && cur.options && cur.options.lyrics ? t('自动') : t('纯音乐');
  }
  return LANGUAGE_LABEL[lang] || lang.toUpperCase();
});
const voiceShort = computed(() => {
  const lang = planMeta.value.language;
  return LANGUAGE_LABEL[lang] || (lang ? lang.toUpperCase() : '');
});
const currentLiked = computed(() => {
  const cur = current.value;
  if (!cur) return false;
  if (cur.song && typeof cur.song.rating === 'number') return cur.song.rating === 1;
  const row = library.value.find((x) => x.id === cur.id);
  return !!(row && Number(row.rating) === 1);
});
const canRetake = computed(() => !!(current.value && !busy.value && hasAudio.value));
const errorBox = computed(() => {
  const cur = current.value;
  if (!cur) return '';
  if (cur.error) return cur.error;
  const p = cur.progress;
  return (p && (p.error || p.warning)) || '';
});

function fmtClock(sec) {
  const raw = Number(sec);
  if (!Number.isFinite(raw) || raw < 0) return '0:00';
  const s = Math.floor(raw);
  const m = Math.floor(s / 60);
  return m + ':' + String(s % 60).padStart(2, '0');
}
function fmtDur(sec) {
  const s = Number(sec) || 0;
  if (s <= 0) return '';
  return fmtClock(s);
}
function relTime(epochSeconds) {
  const sec = Number(epochSeconds) || 0;
  if (!sec) return '';
  const diff = Date.now() / 1000 - sec;
  if (diff < 0) return t('刚刚');
  if (diff < 60) return t('刚刚');
  if (diff < 3600) return Math.floor(diff / 60) + ' ' + t('分钟前');
  if (diff < 86400) return Math.floor(diff / 3600) + ' ' + t('小时前');
  return Math.floor(diff / 86400) + ' ' + t('天前');
}

function stopEventLoop() {
  if (eventTimer) { clearTimeout(eventTimer); eventTimer = null; }
}
function stopPreview() {
  previewToken += 1;
  previewPlayer.pause();
  previewPlayer.reset();
  previewId.value = '';
  previewPlaying.value = false;
}
function pauseAllPlayback() {
  livePlay.value = false;
  player.pause();
  stopPreview();
}
function resetStream() {
  player.reset();
  streamFetched = 0;
  pullingToken = 0;
  playheadSec.value = 0;
  currentPlaying.value = false;
}
async function enableAudio() {
  const ok = await player.resume();
  if (ok) audioReady.value = true;
  return ok;
}

async function pullCurrentAudio(token) {
  if (pullingToken === token || !current.value || !bridge) return;
  const cur = current.value;
  const id = cur.id;
  pullingToken = token;
  try {
    for (;;) {
      if (token !== pollToken || !current.value || current.value.id !== id) break;
      const target = cur.progress.audioEnd || 0;
      if (streamFetched >= target) break;
      const start = streamFetched;
      const end = Math.min(target, start + STREAM_CHUNK);
      let r = null;
      try { r = await bridge.pcm(id, start, end); } catch (e) { break; }
      if (token !== pollToken || !current.value || current.value.id !== id) break;
      if (!r || !r.ok || !r.data) break;
      const { left, right } = decodePcm(r.data);
      if (!left.length) break;
      player.append(left, right, start);
      streamFetched = start + left.length;
      if (start === 0) ensureCover(id, true);
      if (livePlay.value && !player.playing && isActiveStatus(cur.status)) {
        void player.play();
      }
    }
  } finally { if (pullingToken === token) pullingToken = 0; }
  if (token === pollToken && current.value && current.value.id === id && livePlay.value && !player.playing
      && isActiveStatus(current.value.status) && player.durationFrames > 0) {
    void player.play();
  }
}

let pollErrors = 0;
async function pollOnce(token) {
  if (token !== pollToken || !current.value || !bridge) return;
  const cur = current.value;
  try {
    const r = await bridge.events(cur.id, cur.progress.seq || 0);
    if (token !== pollToken || !current.value) return;
    if (!r || !r.ok) {
      if (r && (r.code === 'ACE_OFFLINE' || r.code === 'ACE_TIMEOUT')) {
        pollErrors += 1;
        eventTimer = setTimeout(() => { void pollOnce(token); }, 2000);
        void refreshStatus({ silent: true });
      } else {
        // 单次失败不终止流水线：退避重试，连续失败才把错误上屏。
        pollErrors += 1;
        if (pollErrors >= 3) cur.error = errorText(r || { code: 'ACE_TIMEOUT' });
        eventTimer = setTimeout(() => { void pollOnce(token); }, pollErrors >= 5 ? 3000 : 1500);
      }
      return;
    }
    pollErrors = 0;
    const list = Array.isArray(r.events) ? r.events : [];
    for (const ev of list) applyAceEvent(cur.progress, ev);
    if (r.status) cur.status = r.status;
    if (cur.progress.status) cur.status = cur.progress.status;
    if (cur.progress.error) cur.error = cur.progress.error;

    if (cur.progress.audioEnd > streamFetched) pullCurrentAudio(token).catch(() => {});

    const st = cur.status;
    if (ACE_TERMINAL_STATUSES.includes(st)) {
      if (list.length >= 256) { void pollOnce(token); return; }
      await finishAttached(token);
      return;
    }
    // paused/pausing 不是终态：保持轮询，恢复生成后事件无缝续上。
    const delay = st === 'queued' || st === 'created' ? 1000 : (st === 'paused' || st === 'pausing' ? 1500 : 650);
    eventTimer = setTimeout(() => { void pollOnce(token); }, delay);
  } catch (e) {
    // 任何异常（网络抖动、解析失败）都不允许杀死轮询链路。
    if (token !== pollToken || !current.value) return;
    pollErrors += 1;
    if (pollErrors >= 3 && !cur.error) cur.error = t('ACE 服务响应超时');
    eventTimer = setTimeout(() => { void pollOnce(token); }, pollErrors >= 5 ? 3000 : 1500);
  }
}

async function finishAttached(token) {
  const cur = current.value;
  if (!cur || token !== pollToken) return;
  try {
    const r = await bridge.session(cur.id);
    if (r && r.ok && r.session && token === pollToken && current.value) {
      current.value.song = r.session.song || current.value.song;
      current.value.options = r.session.options || current.value.options;
      if (r.session.status) current.value.status = r.session.status;
      // 事件日志里没有 audio 记录（如上传的音频）时，用会话时长兜底时间轴
      if (r.session.song && Number(r.session.song.seconds) > 0 && current.value.progress.audioEnd < 1) {
        current.value.progress.audioEnd = Math.round(Number(r.session.song.seconds) * (current.value.progress.sampleRate || 48000));
      }
    }
  } catch (e) { /* 收尾查询失败不覆盖已有结果 */ }
  if (current.value && token === pollToken) {
    ensureCover(cur.id, true);
    if (current.value.progress.audioEnd > streamFetched) pullCurrentAudio(token).catch(() => {});
  }
  // 成曲自动加入音频曲库：仅 complete 且有音频时触发；按 id 去重，失败不打扰。
  if (cur.status === 'complete' && cur.progress.audioEnd > 0 && !importedAudio[cur.id]) {
    void doImportAudio(cur.id, { auto: true }).catch(() => {});
  }
  void loadLibrary({ append: false, quiet: true });
}

function attach(id) {
  if (!bridge || !id) return;
  stopEventLoop();
  stopPreview();
  pollToken += 1;
  const token = pollToken;
  resetStream();
  scoreOpen.value = false;
  coverOpen.value = false;
  current.value = {
    id,
    status: 'running',
    song: null,
    options: null,
    error: '',
    progress: createAceProgress(),
  };
  ensureCover(id, true);
  try { localStorage.setItem('fufumidi_ace_active', id); } catch (e) { /* 本地偏好写入失败不影响生成 */ }
  void (async () => {
    let r = null;
    try { r = await bridge.session(id); } catch (e) { r = null; }
    if (token !== pollToken || !current.value) return;
    if (r && r.ok && r.session) {
      current.value.song = r.session.song || null;
      current.value.options = r.session.options || null;
      if (r.session.status) current.value.status = r.session.status;
    } else if (r && r.code === 'ACE_OFFLINE') {
      current.value.error = errorText(r);
    } else if (r) {
      current.value.error = errorText(r);
    }
    // 会话查询失败也不阻断：事件轮询照样可以拉到状态。
    void pollOnce(token);
  })();
}

function detachCurrent() {
  pollToken += 1;
  stopEventLoop();
  resetStream();
  stopPreview();
  current.value = null;
  try { localStorage.removeItem('fufumidi_ace_active'); } catch (e) { /* 忽略 */ }
}

async function togglePlay() {
  if (!current.value) return;
  if (currentPlaying.value) {
    player.pause();
    livePlay.value = false;
    return;
  }
  if (previewPlaying.value) stopPreview();
  const ok = await player.resume();
  if (!ok) { toast(t('浏览器音频尚未解锁，请再点一次试听'), 'warn'); return; }
  audioReady.value = true;
  if (!player.durationFrames) { toast(t('音频尚未到达，请稍候'), 'warn'); return; }
  livePlay.value = true;
  await player.play();
}

function onSeek(seconds) {
  if (!current.value) return;
  player.seek(Number(seconds) || 0);
  playheadSec.value = Math.max(0, Math.min(timelineSeconds.value, Number(seconds) || 0));
}

async function control(action) {
  if (!bridge || !current.value) return;
  const id = current.value.id;
  const r = await bridge.control(id, action);
  if (!r || !r.ok) { toast(errorText(r), 'warn'); return; }
  if (r.session && r.session.status) current.value.status = r.session.status;
  if (action === 'pause') { toast(t('已请求暂停')); livePlay.value = false; player.pause(); }
  else if (action === 'resume') toast(t('已继续生成'));
  else if (action === 'stop') { toast(t('已停止生成，保留已生成部分')); livePlay.value = false; player.pause(); }
}

async function generate() {
  if (!bridge || generating.value) return;
  if (!canGenerate.value) { toast(t('请先填写歌曲描述'), 'warn'); return; }
  if (!online.value) {
    if (warming.value) toast(t('模型仍在加载，请稍候'), 'warn');
    else toast(t('请先启动 ACE 服务'), 'warn');
    return;
  }
  generating.value = true;
  try {
    const payload = { caption: caption.value.trim(), streaming: streaming.value };
    if (!durationAuto.value) payload.duration = durationValue.value;
    if (!instrumental.value && lyrics.value.trim()) payload.lyrics = lyrics.value;
    if (coverSource.value) {
      const sc = await bridge.score(coverSource.value.id);
      if (!sc || !sc.ok || !sc.abc) { toast(errorText(sc), 'warn'); return; }
      payload.score = sc.abc;
    }
    const seedText = String(seed.value == null ? '' : seed.value).trim();
    if (seedText) {
      const sv = Number(seedText);
      if (Number.isFinite(sv)) payload.seed = Math.max(0, Math.min(2147483647, Math.round(sv)));
    }
    if (wantAbc.value && !payload.score) payload.abc = true;
    const bpmVal = Number(bpm.value);
    if (bpm.value !== '' && Number.isFinite(bpmVal) && bpmVal >= 20 && bpmVal <= 300) payload.bpm = Math.round(bpmVal * 10) / 10;
    if (keyscale.value.trim()) payload.keyscale = keyscale.value.trim().slice(0, 48);
    const tsVal = Number(timesignature.value);
    if (timesignature.value !== '' && Number.isInteger(tsVal) && tsVal >= 1 && tsVal <= 16) payload.timesignature = tsVal;
    const audioOk = await enableAudio();
    if (!audioOk) { /* 声音未解锁不阻止提交，出声后点播放即可 */ }
    const r = await bridge.create(payload);
    if (!r || !r.ok || !r.session) { toast(errorText(r), 'warn'); return; }
    livePlay.value = true;
    attach(r.session.id);
    toast(t('已提交生成任务'));
    void loadLibrary({ append: false, quiet: true });
  } catch (e) {
    toast(String(e && e.message || e), 'warn');
  } finally { generating.value = false; }
}

function useCurrentOptions() {
  const cur = current.value;
  if (!cur) return;
  const opts = cur.options || {};
  const captionText = opts.caption || (cur.song && cur.song.title) || '';
  if (captionText) caption.value = String(captionText);
  if (typeof opts.lyrics === 'string') {
    lyrics.value = opts.lyrics;
    instrumental.value = !opts.lyrics.trim() && !opts.score;
  }
  if (Number(opts.bpm) > 0) bpm.value = String(opts.bpm);
  if (opts.keyscale) keyscale.value = String(opts.keyscale);
  if (Number(opts.timesignature) > 0) timesignature.value = String(opts.timesignature);
  if (opts.seed != null && opts.seed !== '') seed.value = String(opts.seed);
  if (Number(opts.duration) > 0) { durationSec.value = Math.max(30, Math.min(300, Math.round(Number(opts.duration)))); durationAuto.value = false; }
  toast(t('已把描述与参数填回作曲台'));
}

async function retakeFromHere() {
  const cur = current.value;
  if (!bridge || !cur || retaking.value || busy.value || !hasAudio.value) return;
  const raw = Math.max(8, Math.max(playheadSec.value, timelineSeconds.value * 0.3));
  const seconds = Math.max(8, Math.floor(raw / 0.08) * 0.08);
  retaking.value = true;
  try {
    player.pause();
    livePlay.value = true;
    await enableAudio();
    const r = await bridge.retake(cur.id, { seconds: Number(seconds.toFixed(2)) });
    if (!r || !r.ok || !r.session) { toast(errorText(r), 'warn'); return; }
    const nid = r.session.id;
    if (nid) {
      attach(nid);
      toast(t('已从这里重唱'));
      void loadLibrary({ append: false, quiet: true });
    }
  } catch (e) {
    toast(String((e && e.message) || e), 'warn');
  } finally { retaking.value = false; }
}

async function toggleCurrentLike() {
  const cur = current.value;
  if (!bridge || !cur) return;
  const next = currentLiked.value ? 0 : 1;
  const r = await bridge.update(cur.id, { rating: next });
  if (!r || !r.ok) { toast(errorText(r), 'warn'); return; }
  if (cur.song) cur.song.rating = next;
  else cur.song = { id: cur.id, title: cur.options && cur.options.caption, rating: next };
  const row = library.value.find((x) => x.id === cur.id);
  if (row) row.rating = next;
}

async function coverCurrent() {
  const cur = current.value;
  if (!bridge || !cur || covering.value || !coverCaption.value.trim()) return;
  covering.value = true;
  try {
    const score = await bridge.score(cur.id);
    if (!score || !score.ok || !score.abc) {
      toast((score && score.error) ? errorText(score) : t('这首歌没有谱，SheetSage2 也没能听出来'), 'warn');
      return;
    }
    const lyricsText = (cur.options && typeof cur.options.lyrics === 'string') ? cur.options.lyrics : '';
    const dur = Math.max(30, Math.min(600, Math.round(Number(score.seconds) || audioSeconds.value || targetSeconds.value || 120)));
    const payload = { caption: coverCaption.value.trim(), lyrics: lyricsText, duration: dur, score: score.abc, streaming: true };
    const bpmRaw = Number(coverBpm.value);
    if (Number.isFinite(bpmRaw) && bpmRaw > 0) payload.bpm = Math.round(bpmRaw * 10) / 10;
    await enableAudio();
    livePlay.value = true;
    const r = await bridge.create(payload);
    if (!r || !r.ok || !r.session) { toast(errorText(r), 'warn'); return; }
    coverOpen.value = false;
    coverCaption.value = '';
    coverBpm.value = '';
    attach(r.session.id);
    toast(t('已提交翻唱'));
    void loadLibrary({ append: false, quiet: true });
  } catch (e) {
    toast(String((e && e.message) || e), 'warn');
  } finally { covering.value = false; }
}

async function copyScore() {
  const text = currentProgress.value && currentProgress.value.abc;
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    scoreCopied.value = true;
    if (scoreCopyTimer) clearTimeout(scoreCopyTimer);
    scoreCopyTimer = setTimeout(() => { scoreCopied.value = false; }, 1600);
  } catch (e) { toast(t('复制失败'), 'warn'); }
}

// ---------- 成曲动作（与 FuFumidi 曲库 / 转录 / 乐谱互通） ----------
const actionBusy = ref('');
const importedAudio = reactive({});
const importedMidi = reactive({});
const importInflight = Object.create(null);
const importPending = reactive({});

async function doImportAudio(id, { silent = false, auto = false } = {}) {
  if (!bridge || !id) return null;
  if (importedAudio[id]) return { ok: true, duplicate: true };
  if (importInflight[id]) return importInflight[id];
  const p = (async () => {
    if (!auto) actionBusy.value = 'audio';
    importPending[id] = true;
    try {
      const r = await bridge.importAudio(id);
      if (!r || !r.ok) { if (!silent) toast(errorText(r), 'warn'); return null; }
      importedAudio[id] = r.audioId || true;
      if (!silent) toast(auto ? t('已自动加入音频曲库') : (r.duplicate ? t('已在音频曲库中') : t('已导入音频曲库')));
      return r;
    } finally {
      if (!auto) actionBusy.value = '';
      delete importPending[id];
      delete importInflight[id];
    }
  })();
  importInflight[id] = p;
  return p;
}
async function importAudioAction(id) { await doImportAudio(id); }

async function openAudioLibrary() {
  try { listening.browse('audio'); } catch (e) { /* 曲库偏好写入失败不阻止跳转 */ }
  await router.push({ path: '/music' });
}

async function sendToTranscribe(id) {
  if (!bridge || actionBusy.value) return;
  const r = await doImportAudio(id, { silent: true });
  if (!r || !r.path) return;
  sendConversion('transcribe', [{ path: r.path }]);
  toast(t('已送入转录队列'));
  pauseAllPlayback();
  await router.push({ path: '/transcode', query: { tab: 'transcribe' } });
}

async function importMidiAction(id) {
  if (!bridge || actionBusy.value) return;
  actionBusy.value = 'midi';
  try {
    const r = await bridge.exportScore(id, 'midi');
    if (!r || !r.ok || !r.data) { toast(errorText(r), 'warn'); return; }
    const title = (current.value && current.value.id === id && current.value.song && current.value.song.title)
      || (library.value.find((x) => x.id === id)?.title) || 'ACE Music';
    const clean = String(title).replace(/[\\/:*?"<>|]/g, ' ').trim().slice(0, 60) || 'ACE Music';
    await app.importFiles([{ name: clean + '.mid', bytes: r.data }]);
    importedMidi[id] = true;
    toast(t('MIDI 已加入曲库'));
  } catch (e) {
    toast(String(e && e.message || e), 'warn');
  } finally { actionBusy.value = ''; }
}

async function saveAudioAction(id, title, format = 'flac') {
  if (!bridge || actionBusy.value) return;
  actionBusy.value = 'save';
  try {
    const r = await bridge.saveAudio(id, title || '', format);
    if (!r || !r.ok) { toast(errorText(r), 'warn'); return; }
    if (r.cancelled) return;
    toast(t('音频已保存'));
  } finally { actionBusy.value = ''; }
}

async function deleteSong(song) {
  if (!bridge || !song || actionBusy.value) return;
  if (!await app.confirmDialog({ title: t('删除作品'), msg: t('删除后无法恢复，确定从 ACE 作品库删除？'), okText: t('删除') })) return;
  actionBusy.value = 'delete';
  try {
    const r = await bridge.remove(song.id);
    if (!r || !r.ok) { toast(errorText(r), 'warn'); return; }
    if (current.value && current.value.id === song.id) detachCurrent();
    if (previewId.value === song.id) stopPreview();
    delete covers[song.id];
    toast(t('已从 ACE 作品库删除'));
    await loadLibrary({ append: false, quiet: true });
  } finally { actionBusy.value = ''; }
}

async function toggleRating(song) {
  if (!bridge || !song) return;
  const next = Number(song.rating) === 1 ? 0 : 1;
  const r = await bridge.update(song.id, { rating: next });
  if (r && r.ok) {
    song.rating = next;
    if (r.song && typeof r.song.rating === 'number') song.rating = r.song.rating;
    if (current.value && current.value.id === song.id && current.value.song) current.value.song.rating = song.rating;
  } else toast(errorText(r), 'warn');
}

function useAsBase(song) {
  if (!song) return;
  setCoverSource({ id: song.id, title: song.title || song.id.slice(0, 8), seconds: Number(song.seconds) || 0 });
  toast(t('已设为底稿：修改描述后生成即可重编'));
}

// ---------- 作品库 ----------
const library = ref([]);
const libMore = ref(false);
const libLoading = ref(false);
const libQuery = ref('');
const libSort = ref('newest');
const covers = reactive({});
const coverLoading = new Set();
let libSeq = 0;
let libSearchTimer = null;

function ensureCover(id, force = false) {
  if (!bridge || !id) return;
  if (!force && Object.prototype.hasOwnProperty.call(covers, id)) return;
  if (!Object.prototype.hasOwnProperty.call(covers, id)) covers[id] = '';
  if (coverLoading.has(id)) return;
  coverLoading.add(id);
  void bridge.cover(id).then((r) => {
    if (r && r.ok) covers[id] = r.data || '';
  }).catch(() => { /* 封面加载失败用占位 */ }).finally(() => coverLoading.delete(id));
}

async function loadLibrary({ append = false, quiet = false } = {}) {
  if (!bridge) return;
  if (!online.value) return;
  const seq = ++libSeq;
  if (!quiet) libLoading.value = true;
  try {
    const offset = append ? library.value.length : 0;
    const r = await bridge.sessions({ q: libQuery.value.trim(), sort: libSort.value, offset });
    if (seq !== libSeq) return;
    if (!r || !r.ok) { if (!quiet) toast(errorText(r), 'warn'); return; }
    const list = Array.isArray(r.sessions) ? r.sessions : [];
    library.value = append ? library.value.concat(list) : list;
    libMore.value = !!r.more;
    for (const s of list) ensureCover(s.id);
  } finally { if (!quiet) libLoading.value = false; }
}

function queueSearch() {
  if (libSearchTimer) clearTimeout(libSearchTimer);
  libSearchTimer = setTimeout(() => { void loadLibrary({ append: false }); }, 280);
}

function libStatusLabel(st) {
  if (st === 'complete') return t('已完成');
  if (st === 'failed') return t('失败');
  if (st === 'stopped') return t('已停止');
  if (st === 'paused' || st === 'pausing') return t('已暂停');
  if (st === 'queued' || st === 'created') return t('排队中');
  return t('生成中');
}

async function previewSong(song) {
  if (!bridge || !song) return;
  if (previewId.value === song.id && previewPlayer.playing) { previewPlayer.pause(); return; }
  stopPreview();
  if (currentPlaying.value) { player.pause(); livePlay.value = false; }
  const okP = await previewPlayer.resume();
  if (!okP) { toast(t('浏览器音频尚未解锁，请再点一次试听'), 'warn'); return; }
  const token = ++previewToken;
  previewId.value = song.id;
  previewPlayer.reset();
  let total = Math.round((Number(song.seconds) || 0) * 48000);
  if (!total) {
    const d = await bridge.session(song.id);
    if (token !== previewToken) return;
    if (d && d.ok && d.session) {
      total = Math.round((Number(d.session.song && d.session.song.seconds) || 0) * 48000);
      if (!song.seconds && d.session.song) song.seconds = Number(d.session.song.seconds) || 0;
    }
  }
  if (!total) { toast(t('该作品还没有可用音频'), 'warn'); previewId.value = ''; return; }
  let fetched = 0;
  let started = false;
  while (token === previewToken && previewId.value === song.id && fetched < total) {
    const end = Math.min(total, fetched + STREAM_CHUNK);
    const r = await bridge.pcm(song.id, fetched, end);
    if (token !== previewToken || !r || !r.ok || !r.data) break;
    const { left, right } = decodePcm(r.data);
    if (!left.length) break;
    previewPlayer.append(left, right, fetched);
    fetched += left.length;
    if (!started) { started = true; void previewPlayer.play(0); }
  }
  if (!started && fetched > 0) void previewPlayer.play(0);
}

function openSong(song) {
  if (!song || !song.id) return;
  stopPreview();
  attach(song.id);
}

function previewing(song) { return !!(song && previewId.value === song.id && previewPlaying.value); }

async function uploadFromFile() {
  if (!bridge || attachUploading.value) return;
  attachUploading.value = true;
  try {
    const r = await bridge.uploadFile();
    if (!r || r.cancelled) return;
    if (!r.ok) { toast(errorText(r), 'warn'); return; }
    toast(t('已上传到 ACE 作品库'));
    void loadLibrary({ append: false, quiet: true });
    const id = r.id || (r.session && r.session.id);
    if (id) { livePlay.value = true; attach(id); }
  } catch (e) { toast(String((e && e.message) || e), 'warn'); }
  finally { attachUploading.value = false; }
}
const attachUploading = ref(false);

// ---------- 与 FuFumidi 现状互通 ----------
const audioRow = computed(() => {
  const cur = app.currentSong;
  if (cur && cur.kind === 'audio') return cur.audio || (listening && listening.current) || null;
  return null;
});
const audioRowTitle = computed(() => {
  const row = audioRow.value;
  if (!row) return '';
  return row.title || row.displayName || row.name || '';
});

async function fillLyricsFromAudio() {
  const row = audioRow.value;
  if (!row || !row.id) { toast(t('当前没有正在使用的音频曲目'), 'warn'); return; }
  const detail = await window.fuBridge?.localAudio?.detail(row.id, 'lyrics');
  const text = stripLyricTimestamps(detail && detail.data ? detail.data : '');
  if (!text) { toast(t('当前音频没有可用歌词'), 'warn'); return; }
  lyrics.value = text;
  instrumental.value = false;
  toast(t('已带入当前音频歌词'));
}

const uploadingAudio = ref(false);
async function useAudioAsCover() {
  const row = audioRow.value;
  if (!row || !row.id) { toast(t('当前没有正在使用的音频曲目'), 'warn'); return; }
  if (!bridge || uploadingAudio.value) return;
  if (Number(row.duration || row.durationSec || 0) > 300) {
    if (!await app.confirmDialog({ title: t('上传音频做底稿'), msg: t('音频超过 5 分钟，ACE 分析乐谱会比较久，确定继续？'), okText: t('继续') })) return;
  }
  uploadingAudio.value = true;
  try {
    const r = await bridge.uploadAudio(row.id);
    if (!r || !r.ok) { toast(errorText(r), 'warn'); return; }
    const uploaded = r.session || {};
    setCoverSource({
      id: r.id || uploaded.id,
      title: uploaded.title || audioRowTitle.value || t('音频曲库'),
      seconds: Number(uploaded.seconds) || Number(row.duration || row.durationSec) || 0,
    });
    toast(t('已将当前音频上传为 ACE 底稿'));
    void loadLibrary({ append: false, quiet: true });
  } catch (e) {
    toast(String(e && e.message || e), 'warn');
  } finally { uploadingAudio.value = false; }
}

// ---------- 任务中心跳转：打开指定成曲 ----------
let openedAceToken = '';
function openFromRoute() {
  const sid = String(route.query.ace || '').trim();
  if (!sid) return;
  const token = sid + '|' + String(route.query.aceOpen || '');
  if (token === openedAceToken) return;
  openedAceToken = token;
  stopPreview();
  attach(sid);
}
watch(() => [route.query.ace, route.query.aceOpen], () => {
  if (route.path === '/transcode' && String(route.query.tab || '') === 'compose') openFromRoute();
});

// ---------- 生命周期 ----------
let active = true;
let wasActivated = false;
function startClock() {
  if (clockTimer) return;
  clockTimer = setInterval(() => {
    if (warming.value || statusTone.value === 'warn') nowTick.value = Date.now();
  }, 1000);
  const tick = () => {
    rafClock = requestAnimationFrame(tick);
    if (current.value) {
      const sec = player.currentSeconds || 0;
      if (Math.abs(sec - playheadSec.value) > 0.12 || sec === 0 && playheadSec.value !== 0) playheadSec.value = sec;
    }
  };
  if (typeof requestAnimationFrame === 'function') rafClock = requestAnimationFrame(tick);
}
function stopClock() {
  if (clockTimer) { clearInterval(clockTimer); clockTimer = null; }
  if (rafClock && typeof cancelAnimationFrame === 'function') { cancelAnimationFrame(rafClock); rafClock = 0; }
}

onMounted(async () => {
  active = true;
  unsubPlayer = player.subscribe(() => { currentPlaying.value = player.playing; });
  unsubPreview = previewPlayer.subscribe(() => { previewPlaying.value = previewPlayer.playing; });
  startClock();
  if (!bridge) return;
  await refreshStatus();
  if (online.value) {
    void loadLibrary({ append: false, quiet: true });
    void loadPrompts();
  }
  openFromRoute();
});

onActivated(() => {
  active = true;
  if (!bridge) return;
  if (wasActivated) {
    void refreshStatus({ silent: true });
    if (online.value && !library.value.length) void loadLibrary({ append: false, quiet: true });
    if (current.value && !currentFinal.value) {
      const id = current.value.id;
      const prevStatus = current.value.status;
      stopEventLoop();
      pollToken += 1;
      const token = pollToken;
      resetStream();
      current.value.progress = createAceProgress();
      current.value.status = prevStatus || 'running';
      current.value.error = '';
      livePlay.value = true;
      eventTimer = setTimeout(() => { void pollOnce(token); }, 50);
      void id;
    }
  }
  openFromRoute();
  wasActivated = true;
});

onDeactivated(() => {
  active = false;
  stopEventLoop();
  player.pause();
  previewPlayer.pause();
  if (statusTimer) { clearTimeout(statusTimer); statusTimer = null; }
});

onBeforeUnmount(() => {
  active = false;
  stopEventLoop();
  stopClock();
  if (statusTimer) clearTimeout(statusTimer);
  if (libSearchTimer) clearTimeout(libSearchTimer);
  if (scoreCopyTimer) clearTimeout(scoreCopyTimer);
  pollToken += 1;
  previewToken += 1;
  if (unsubPlayer) { try { unsubPlayer(); } catch (e) { /* 已取消订阅 */ } }
  if (unsubPreview) { try { unsubPreview(); } catch (e) { /* 已取消订阅 */ } }
  player.close();
  previewPlayer.close();
});

const safety = computed(() => {
  const cur = current.value;
  if (!cur || !cur.progress) return '';
  return cur.progress.warning || '';
});

function onComposerKeydown(e) {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    if (canGenerate.value && !busy.value && online.value) void generate();
  }
}

const busy = computed(() => generating.value || !!(current.value && isActiveStatus(current.value.status)));
const generateDisabled = computed(() => !canGenerate.value || busy.value || generating.value || !online.value);
const disabledReason = computed(() => {
  if (!online.value) return t('模型加载中，就绪后即可生成');
  return '';
});
</script>

<template>
  <div class="page ace-page">
    <CreationHeading tab="compose" :detail="t('ACE Music V1 Flash · 本机生成整首歌')">
      <a href="https://acemusic.ai" style="color:inherit;font-size:var(--fs-lg);text-decoration:underline" @click.prevent="openAceCredit">ACE Music</a>
      <div v-if="online && hardwareLabel" class="ace-pill ace-pill-hw" :title="hardwareLabel">
        <Icon name="performance" :size="12" />
        <span class="ace-pill-text">{{ hardwareLabel }}</span>
      </div>
      <div class="ace-status" :data-tone="statusTone" data-ace-status>
        <i class="ace-dot"></i>
        <span class="ace-status-text">{{ statusText }}</span>
        <span v-if="online && (!hardware || !hardware.precision) && status.flashPrecision" class="chip">{{ status.lmBackend }} · {{ status.flashPrecision }}</span>
      </div>
      <button v-if="online" class="btn sm ghost" :disabled="statusBusy" @click="stopService">{{ t('停止服务') }}</button>
      <button v-else-if="installed && installReady && !installRunning" class="btn sm primary" :disabled="statusBusy || !bridge" @click="startService">{{ t('启动服务') }}</button>
      <button class="btn sm ghost" @click="configOpen = !configOpen">{{ t('服务设置') }}</button>
    </CreationHeading>

    <section v-if="configOpen" class="card ace-config">
      <details class="ace-paths" open><summary>{{ t('服务设置') }}</summary>
      <div class="ace-config-grid">
        <div class="ace-field">
          <span>{{ t('acemusic 命令行') }}</span>
          <span class="ace-inline ace-inline-full">
            <input v-model="config.cli" class="ace-input ace-grow" type="text" spellcheck="false" :placeholder="t('留空自动查找（~/.local/bin/acemusic）')" />
            <button type="button" class="btn sm ghost" :disabled="configPicking === 'cli'" @click="pickConfigPath('cli')">{{ t('选择…') }}</button>
          </span>
        </div>
        <div class="ace-field">
          <span>{{ t('模型目录') }}</span>
          <span class="ace-inline ace-inline-full">
            <input v-model="config.models" class="ace-input ace-grow" type="text" spellcheck="false" placeholder="…/ACE Music v1 Flash/models" />
            <button type="button" class="btn sm ghost" :disabled="configPicking === 'models'" @click="pickConfigPath('models')">{{ t('选择…') }}</button>
          </span>
        </div>
        <div class="ace-field">
          <span>{{ t('作品库目录') }}</span>
          <span class="ace-inline ace-inline-full">
            <input v-model="config.out" class="ace-input ace-grow" type="text" spellcheck="false" placeholder="…/ACE Music v1 Flash/outputs" />
            <button type="button" class="btn sm ghost" :disabled="configPicking === 'out'" @click="pickConfigPath('out')">{{ t('选择…') }}</button>
          </span>
        </div>
        </div></details>
      <details class="ace-paths"><summary>{{ t('高级设置') }}</summary>
      <div class="ace-config-grid"><label class="ace-field">
          <span>{{ t('服务地址（可选）') }}</span>
          <input v-model="config.endpoint" class="ace-input" type="text" spellcheck="false" placeholder="http://127.0.0.1:23765" />
        </label>
        <label class="ace-field">
          <span>{{ t('abc2midi（MIDI 导出，可选）') }}</span>
          <input v-model="config.abc2midi" class="ace-input" type="text" spellcheck="false" :placeholder="t('留空用 PATH；MIDI 导出需要 abcMIDI 套件')" />
        </label>
        <label class="ace-field">
          <span>{{ t('abc2xml（MusicXML 导出，可选）') }}</span>
          <input v-model="config.abc2xml" class="ace-input" type="text" spellcheck="false" :placeholder="t('留空用 PATH；MusicXML 导出需要 abc2xml')" />
        </label>
      </div>
      <p class="ace-hint">{{ t('仅在自动发现失败时需要填写；地址只接受本机回环地址。') }}</p></details>
      <div class="ace-row-end">
        <button class="btn sm ghost" @click="configOpen = false">{{ t('取消') }}</button>
        <button class="btn sm primary" :disabled="statusBusy" @click="saveConfig">{{ t('保存') }}</button>
      </div>
    </section>

    <section v-if="!online" class="card ace-gate">
      <Transition name="ace-swap" mode="out-in">
      <div v-if="warming" key="warming" class="ace-gate-body">
        <div class="ace-gate-head">
          <span class="ace-spinner"></span>
          <b class="ace-gate-title">{{ t('ACE Music 模型正在加载') }} · {{ startupPercent }}%</b>
          <span class="ace-muted">{{ fmtClock(warmElapsed) }}</span>
        </div>
        <p class="ace-hint">{{ t('本机 8 GB 显存档冷启动约 3–8 分钟，加载完成前无法提交新歌；可以先写好描述与歌词。') }}</p>
        <div class="ace-bars">
          <div v-for="m in (status && status.startup && status.startup.models) || []" :key="m.name" class="ace-bar-row">
            <span class="ace-bar-name">{{ m.name }}</span>
            <div class="ace-bar"><i :class="{ on: m.status === 'loaded', bad: m.status === 'failed' }"></i></div>
            <span class="ace-muted">{{ m.status === 'loaded' ? fmtClock(m.seconds) : (m.status === 'failed' ? t('失败') : t('加载中')) }}</span>
          </div>
        </div>
      </div>
      <div v-else-if="found && failed" key="failed" class="ace-gate-body">
        <b class="ace-gate-title">{{ t('ACE Music 模型加载失败') }}</b>
        <p class="ace-hint">{{ t('请查看 ACE Music 服务日志，或在服务设置里修正模型目录后重启服务。') }}</p>
        <div class="ace-row-end">
          <button class="btn sm primary" :disabled="statusBusy" @click="stopService">{{ t('停止服务') }}</button>
        </div>
      </div>
      <div v-else-if="installRunning" key="installing" class="ace-gate-body">
        <div class="ace-gate-head">
          <span class="ace-spinner"></span>
          <b class="ace-gate-title">{{ t('正在安装 ACE Music 组件') }} · {{ installPct }}%</b>
          <span class="ace-muted">{{ installStepLabel }}</span>
        </div>
        <div class="ace-progress-bar"><i :style="{ width: installPct + '%' }"></i></div>
        <p class="ace-hint">{{ (installInfo && installInfo.text) || t('正在准备安装…') }}</p>
        <p class="ace-hint">{{ t('安装过程在后台继续，可在任务中心查看进度或取消。') }}</p>
        <div class="ace-row-end">
          <button class="btn sm ghost" :disabled="installCancelling" @click="cancelInstall">{{ t('取消安装') }}</button>
        </div>
      </div>
      <div v-else-if="installed && installReady" key="stopped" class="ace-gate-body ace-gate-center">
        <span class="ace-gate-ico"><Icon name="spark" :size="26" /></span>
        <b class="ace-gate-title">{{ t('ACE Music 服务未启动') }}</b>
        <p class="ace-hint">{{ t('检测到本机已安装 acemusic。启动后模型会常驻约 7.8 GB 显存；生成歌曲期间请避免同时运行其它大型 GPU 任务。') }}</p>
        <div class="ace-gate-actions">
          <button class="btn primary" :disabled="statusBusy" @click="startService">{{ statusBusy ? t('正在请求…') : t('启动 ACE 服务') }}</button>
        </div>
      </div>
      <div v-else key="install" class="ace-gate-body">
        <b class="ace-gate-title">{{ installed ? t('ACE Music 组件未安装完整') : t('未找到 ACE Music V1 Flash') }}</b>
        <p class="ace-hint">{{ t('应用内可一键安装命令行、Python 运行环境与约 8–13 GB 模型；也可在服务设置里指定已有目录。') }}</p>
        <AcePrecision v-model="precision" :info="installInfo" :disabled="installBusy" />
        <div class="ace-bars">
          <div class="ace-bar-row">
            <span class="ace-bar-name">{{ t('命令行') }}</span>
            <div class="ace-bar"><i :class="{ on: !!(installInfo && installInfo.cli && installInfo.cli.ready) }"></i></div>
            <span class="ace-muted">{{ installInfo && installInfo.cli && installInfo.cli.ready ? t('已就绪') : t('待安装') }}</span>
          </div>
          <div class="ace-bar-row">
            <span class="ace-bar-name">{{ t('Python 运行环境') }}</span>
            <div class="ace-bar"><i :class="{ on: !!(installInfo && installInfo.runtime && installInfo.runtime.ready) }"></i></div>
            <span class="ace-muted">{{ installInfo && installInfo.runtime && installInfo.runtime.ready ? t('已就绪') : t('待安装') }}</span>
          </div>
          <div class="ace-bar-row">
            <span class="ace-bar-name">{{ t('模型') }}</span>
            <div class="ace-bar"><i :class="{ on: !!(installInfo && installInfo.models && installInfo.models.ready) }"></i></div>
            <span class="ace-muted">{{ installInfo && installInfo.models && installInfo.models.ready ? t('已就绪') : t('待下载') }}</span>
          </div>
        </div>
        <p v-if="installError" class="ace-err">{{ installError }}</p>
        <p v-if="installInfo && installInfo.dirs" class="ace-hint ace-ellipsis" :title="installInfo.dirs.models">{{ t('安装位置') }}：{{ installInfo.dirs.models }}</p>
        <div v-if="existingCheck" class="ace-existing">
          <div class="ace-row">
            <b :class="existingCheck.valid ? 'ace-ok' : 'ace-bad'">{{ existingCheck.valid ? t('校验通过') : t('校验未通过') }}</b>
            <span class="ace-muted ace-ellipsis" :title="existingCheck.dir">{{ existingCheck.dir }}</span>
          </div>
          <div class="ace-check-list">
            <span class="ace-check-item" :data-ok="!!(existingCheck.checks && existingCheck.checks.cli && existingCheck.checks.cli.ok)">
              {{ t('命令行') }}：{{ existingCheck.checks && existingCheck.checks.cli && existingCheck.checks.cli.ok ? (existingCheck.checks.cli.version || t('可用')) : (t('不可用') + (existingCheck.checks && existingCheck.checks.cli && existingCheck.checks.cli.error ? ' · ' + existingCheck.checks.cli.error : '')) }}
            </span>
            <span class="ace-check-item" :data-ok="!!(existingCheck.checks && existingCheck.checks.models && existingCheck.checks.models.ok)">
              {{ t('模型') }}：{{ existingCheck.checks && existingCheck.checks.models && existingCheck.checks.models.ok ? t('完整') : (t('缺少') + ' ' + ((existingCheck.checks && existingCheck.checks.models && existingCheck.checks.models.missing) || []).join(' / ')) }}
            </span>
            <span class="ace-check-item" :data-ok="!!(existingCheck.checks && existingCheck.checks.runtime && existingCheck.checks.runtime.ok)">
              {{ t('Python 运行环境') }}：{{ existingCheck.checks && existingCheck.checks.runtime && existingCheck.checks.runtime.ok ? t('可用') : t('未就绪（启动服务时会自动准备）') }}
            </span>
          </div>
          <div class="ace-row-end">
            <button class="btn sm ghost" @click="existingCheck = null">{{ t('取消') }}</button>
            <button class="btn sm primary" :disabled="!existingCheck.valid || existingApplying" @click="useExistingInstall">{{ existingApplying ? t('正在应用…') : t('使用此安装') }}</button>
          </div>
        </div>
        <div class="ace-row-end">
          <button class="btn" :disabled="existingBusy || installRunning || statusBusy" @click="pickExistingInstall">{{ existingBusy ? t('正在校验…') : t('使用本机已有安装') }}</button>
          <select v-model="installSource" class="ace-input ace-select" :aria-label="t('模型下载源')">
            <option value="auto">{{ t('自动选择源') }}</option>
            <option value="cnb">CNB</option>
          <option value="modelscope">{{ t('国内源 ModelScope') }}</option>
            <option value="huggingface">{{ t('国外源 Hugging Face') }}</option>
          </select>
          <button v-if="!configOpen" class="btn" @click="configOpen = true">{{ t('服务设置') }}</button>
          <button class="btn ghost" :disabled="statusBusy" @click="refreshStatus()">{{ t('重新检测') }}</button>
          <button class="btn primary" :disabled="installBusy || statusBusy" @click="startInstall">
            {{ installBusy ? t('正在启动安装…') : (installNeeds.includes('cli') || !installNeeds.length ? t('一键安装') : t('继续安装')) }}
          </button>
        </div>
      </div>
      </Transition>
    </section>

    <template v-else>
      <div class="ace-grid">
        <!-- 作曲台 -->
        <section class="card ace-compose" aria-label="作曲" @keydown="onComposerKeydown">
          <header class="ace-compose-head">
            <div class="ace-heading">
              <span class="ace-heading-ic"><Icon name="spark" :size="15" /></span>
              <div class="ace-heading-text">
                <h3>{{ t('作曲台') }}</h3>
                <p class="ace-eyebrow">Compose</p>
              </div>
            </div>
            <div class="ace-compose-tools">
              <button type="button" class="ace-text-btn" :disabled="generating" @click="reshuffleInspiration"><Icon name="refresh" :size="12" />{{ t('换一批灵感') }}</button>
              <button type="button" class="btn sm ghost" @click="openExamples"><Icon name="bookmark" :size="13" />{{ t('示例库') }}</button>
            </div>
          </header>
          <div class="ace-rule"></div>

          <div v-if="showExamples" class="ace-examples ace-pop-in">
            <div class="ace-examples-head">
              <input v-model="exampleQuery" class="ace-input" type="search" :placeholder="t('搜索风格、描述或编号')" />
              <select v-model="exampleLang" class="ace-input ace-select">
                <option value="">{{ t('全部语言') }}</option>
                <option v-for="lang in exampleLangs" :key="lang" :value="lang">{{ lang }}</option>
              </select>
              <button class="btn sm ghost" @click="showExamples = false">{{ t('收起') }}</button>
            </div>
            <div class="ace-example-list">
              <button v-for="ex in exampleFiltered" :key="ex.id" type="button" class="ace-example" @click="pickExample(ex)">
                <span class="ace-example-id">{{ ex.id }}</span>
                <span class="ace-example-style">{{ ex.language }} · {{ ex.style }}</span>
                <span class="ace-example-caption">{{ ex.caption }}</span>
              </button>
              <p v-if="!exampleFiltered.length" class="ace-muted ace-empty-line">{{ t('没有匹配的示例') }}</p>
            </div>
          </div>

          <div class="ace-field">
            <div class="ace-field-head">
              <span class="ace-label">{{ t('风格描述') }}</span>
              <span class="ace-mono-muted">{{ captionCount }}</span>
            </div>
            <textarea v-model="caption" class="ace-input ace-textarea ace-caption" rows="4" maxlength="2000" data-ace-caption
              :placeholder="t('例：温暖爵士钢琴三重奏，刷鼓，慢速贝斯线条，女声轻唱，96 BPM，录音室混响')"></textarea>
            <div v-if="inspiration.length" class="ace-chips">
              <button v-for="st in inspiration" :key="st.id" type="button" class="ace-chip" :title="st.caption"
                :disabled="busy" @click="pickStarter(st)">{{ st.title }}</button>
            </div>
          </div>

          <div class="ace-field ace-lyrics-field">
            <div class="ace-field-head">
              <span class="ace-label ace-label-ic"><Icon name="mic" :size="11" />{{ t('歌词') }}</span>
              <span class="ace-inline">
                <span class="ace-mono-muted">{{ lyricsCount }} {{ t('字') }}</span>
                <button type="button" class="ace-switch" role="switch" :aria-checked="instrumental" :aria-label="t('纯音乐')"
                  @click="instrumental = !instrumental">
                  <span class="ace-switch-track"><span class="ace-switch-thumb"></span></span>
                  <span class="ace-switch-label">{{ t('纯音乐') }}</span>
                </button>
              </span>
            </div>
            <textarea v-model="lyrics" class="ace-input ace-textarea ace-lyrics" rows="6" maxlength="16000" data-ace-lyrics
              :disabled="instrumental"
              :placeholder="t('[Verse]\n霓虹落在水面\n\n[Chorus]\n再留一会儿')"></textarea>
            <p class="ace-hint">{{ t('用 [Verse] [Chorus] 标段落，模型会更懂结构。') }}</p>
          </div>

          <div v-if="coverSource" class="ace-base ace-pop-in">
            <Icon name="layers" :size="14" />
            <span>{{ t('重编底稿') }}：{{ coverLabel }}</span>
            <button class="ace-chip-x" :title="t('移除底稿')" @click="clearCover">×</button>
          </div>

          <div class="ace-field" :class="{ 'ace-field-off': durationAuto }">
            <div class="ace-field-head">
              <span class="ace-label">{{ t('时长') }}</span>
              <span class="ace-inline">
                <span class="ace-time">{{ durationAuto ? t('自动') : fmtClock(durationValue) }}</span>
                <button type="button" class="ace-switch" role="switch" :aria-checked="durationAuto" :aria-label="t('自动时长')"
                  :disabled="busy" @click="durationAuto = !durationAuto">
                  <span class="ace-switch-track"><span class="ace-switch-thumb"></span></span>
                  <span class="ace-switch-label">{{ t('自动') }}</span>
                </button>
              </span>
            </div>
            <input v-model.number="durationSec" class="ace-range" type="range" min="30" max="300" step="10"
              :disabled="durationAuto || busy" :style="{ '--fill': durationFill + '%' }" :aria-label="t('时长')" :aria-valuetext="fmtClock(durationValue)" />
            <div class="ace-range-marks" aria-hidden="true">
              <button v-for="m in DURATION_MARKS" :key="m" type="button" class="ace-mark" :class="{ on: !durationAuto && durationValue === m }"
                :disabled="durationAuto || busy" @click="durationSec = m; durationAuto = false">{{ durationMarkLabel(m) }}</button>
            </div>
          </div>

          <div class="ace-adv-panel">
            <button type="button" class="ace-fold-toggle" :aria-expanded="advOpen" @click="advOpen = !advOpen">
              <span>{{ t('更多控制 · 语言 / BPM / 种子') }}</span>
              <Icon name="chevron" :size="13" class="ace-caret" :class="{ up: advOpen }" />
            </button>
            <div class="ace-fold" :class="{ open: advOpen }">
              <div class="ace-fold-inner">
                <div class="ace-adv-body">
                  <div class="ace-lang-row">
                    <span class="ace-label">{{ t('演唱语言') }}</span>
                    <span class="ace-hint ace-lang-hint">{{ t('跟随歌词自动判定，纯音乐则留空') }}</span>
                  </div>
                  <div class="ace-adv-grid">
                    <label class="ace-mini-field">
                      <span class="ace-label">BPM</span>
                      <input :value="bpm" class="ace-input ace-input-mono" inputmode="decimal" :placeholder="t('自动')" :disabled="busy" @input="sanitizeBpmInput" />
                    </label>
                    <label class="ace-mini-field">
                      <span class="ace-label">{{ t('种子') }}</span>
                      <span class="ace-inline ace-inline-full">
                        <input :value="seed" class="ace-input ace-input-mono ace-grow" inputmode="numeric" :placeholder="t('随机')" :disabled="busy" @input="sanitizeSeedInput" />
                        <button type="button" class="btn sm ghost" :disabled="busy" @click="randomSeed">{{ t('随机') }}</button>
                      </span>
                    </label>
                  </div>
                  <div class="ace-adv-grid">
                    <label class="ace-mini-field">
                      <span class="ace-label">{{ t('调号') }}</span>
                      <input v-model="keyscale" class="ace-input" type="text" list="ace-keys" :placeholder="t('自动')" :disabled="busy" />
                      <datalist id="ace-keys">
                        <option v-for="k in KEY_CHOICES.filter(Boolean)" :key="k" :value="k"></option>
                      </datalist>
                    </label>
                    <label class="ace-mini-field">
                      <span class="ace-label">{{ t('拍号') }}</span>
                      <select v-model="timesignature" class="ace-input ace-select" :disabled="busy">
                        <option value="">{{ t('自动') }}</option>
                        <option value="4">4/4</option>
                        <option value="3">3/4</option>
                        <option value="2">2/4</option>
                        <option value="6">6/8</option>
                      </select>
                    </label>
                  </div>
                  <div class="ace-switch-rows">
                    <div class="ace-switch-row">
                      <div>
                        <p class="ace-switch-title">{{ t('先写乐谱') }}</p>
                        <p class="ace-hint">{{ t('更稳的结构与咬字，首段会慢约 20 秒') }}</p>
                      </div>
                      <button type="button" class="ace-switch" role="switch" :aria-checked="wantAbc" :aria-label="t('先写乐谱')"
                        :disabled="!!coverSource" @click="wantAbc = !wantAbc">
                        <span class="ace-switch-track"><span class="ace-switch-thumb"></span></span>
                      </button>
                    </div>
                    <div class="ace-switch-row">
                      <div>
                        <p class="ace-switch-title">{{ t('流式生成') }}</p>
                        <p class="ace-hint">{{ t('边写边播，首段约 12 秒出声') }}</p>
                      </div>
                      <button type="button" class="ace-switch" role="switch" :aria-checked="streaming" :aria-label="t('流式生成')"
                        @click="streaming = !streaming">
                        <span class="ace-switch-track"><span class="ace-switch-thumb"></span></span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div class="ace-row ace-lyric-tools">
            <button type="button" class="btn sm ghost" @click="fillLyricsFromAudio"><Icon name="lyrics" :size="14" />{{ t('带入当前音频歌词') }}</button>
            <button type="button" class="btn sm ghost" :disabled="uploadingAudio || !audioRow" @click="useAudioAsCover">
              <Icon name="upload" :size="14" />{{ uploadingAudio ? t('上传中…') : t('用当前音频做底稿') }}
            </button>
            <span v-if="audioRow" class="ace-muted ace-ellipsis" :title="audioRowTitle">{{ t('当前音频') }}：{{ audioRowTitle }}</span>
          </div>

          <div class="ace-prompts">
            <select v-model="pickedPrompt" class="ace-input ace-select" @change="applyPrompt">
              <option value="">{{ t('已存提示词') }}</option>
              <option v-for="p in prompts" :key="p.id" :value="p.id">{{ p.name || p.caption }}</option>
            </select>
            <button v-if="pickedPrompt" type="button" class="btn sm ghost" @click="deletePrompt(pickedPrompt)">{{ t('删除') }}</button>
            <button type="button" class="btn sm ghost" @click="showPromptSave = !showPromptSave">{{ t('保存提示词') }}</button>
            <template v-if="showPromptSave">
              <input v-model="promptName" class="ace-input ace-prompt-name" type="text" maxlength="60" :placeholder="t('提示词名称')" />
              <button type="button" class="btn sm primary" :disabled="savingPrompt" @click="savePrompt">{{ t('保存') }}</button>
            </template>
          </div>

          <div class="ace-submit">
            <button type="button" class="btn primary ace-generate" :disabled="generateDisabled" data-ace-generate @click="generate">
              <template v-if="busy || generating"><span class="ace-gen-spin"></span>{{ t('正在写歌…') }}</template>
              <template v-else><Icon name="spark" :size="16" />{{ coverSource ? t('按底稿重新编曲') : t('生成') }}<span class="ace-kbd">⌘↵</span></template>
            </button>
            <p class="ace-submit-hint">
              <template v-if="disabledReason">{{ disabledReason }}</template>
              <template v-else-if="durationAuto">{{ t('由模型自动决定长度，首段约 12 秒出声 —— 边写边播') }}</template>
              <template v-else>{{ t('首段约 12 秒出声，整首约') }} {{ writeSeconds }} {{ t('秒写完 —— 边写边播') }}</template>
            </p>
          </div>
        </section>

        <!-- 舞台：空状态 / 当前作品 -->
        <section class="ace-stage" aria-live="polite">
          <Transition name="ace-swap" mode="out-in">
            <div v-if="!current" key="empty" class="card ace-welcome">
              <div class="ace-welcome-rings" aria-hidden="true"><i></i><i></i><i></i></div>
              <div class="ace-welcome-body">
                <span class="ace-welcome-mark"><Icon name="spark" :size="30" /></span>
                <h2 class="ace-welcome-title">{{ t('用一句话，刻一张唱片') }}</h2>
                <p class="ace-welcome-desc">{{ t('ACE Music v1 Flash 在本机显卡上写歌。填好风格与歌词，出声后立刻能听，音频还在生成时就已经在播放了。') }}</p>
                <div class="ace-start-cards">
                  <button v-for="(st, i) in inspiration" :key="st.id" type="button" class="ace-start-card fu-lift"
                    :style="{ '--fu-i': i }" @click="pickStarter(st)">
                    <span class="ace-start-title">{{ st.title }}</span>
                    <span class="ace-start-caption">{{ st.caption }}</span>
                    <span class="ace-start-go">{{ t('用这个开头 →') }}</span>
                  </button>
                </div>
                <div class="ace-steps">
                  <div class="ace-step"><span class="ace-step-no">01</span><span>{{ t('写一句描述') }}</span></div>
                  <div class="ace-step"><span class="ace-step-no">02</span><span>{{ t('约 12 秒出声') }}</span></div>
                  <div class="ace-step"><span class="ace-step-no">03</span><span>{{ t('边听边改乐谱') }}</span></div>
                </div>
              </div>
            </div>

            <div v-else :key="'song-' + current.id" class="card ace-job" data-ace-job>
              <header class="ace-job-head">
                <span class="ace-cover">
                  <img v-if="covers[current.id]" :src="covers[current.id]" alt="" class="ace-cover-img" />
                  <Icon v-else name="music" :size="26" />
                </span>
                <div class="ace-job-title">
                  <p class="ace-eyebrow">{{ t('当前作品') }}</p>
                  <h2 class="ace-job-name" :title="fullCaption">{{ shortTitle || t('未命名') }}</h2>
                  <p class="ace-job-sub">{{ subtitle || '—' }}</p>
                </div>
                <div class="ace-job-side">
                  <span class="ace-stat" :data-state="current.status">
                    <i class="ace-stat-dot" :class="{ live: currentActive }"></i>
                    <span>{{ currentStatusLabel }}</span>
                  </span>
                  <div class="ace-row">
                    <button type="button" class="ace-like" :class="{ liked: currentLiked }" :title="currentLiked ? t('取消收藏') : t('收藏')"
                      :aria-label="currentLiked ? t('取消收藏') : t('收藏')" @click="toggleCurrentLike">
                      <Icon name="heart" :size="14" />
                    </button>
                    <button type="button" class="btn sm ghost" v-if="current.options || (current.song && current.song.caption)" @click="useCurrentOptions">{{ t('填入描述') }}</button>
                    <button type="button" class="btn sm ghost" :title="t('关闭')" @click="detachCurrent"><Icon name="close" :size="14" /></button>
                  </div>
                </div>
              </header>

              <div class="ace-meta-grid">
                <div class="ace-meta">
                  <span class="ace-eyebrow">BPM</span>
                  <span class="ace-meta-val">{{ planMeta.bpm ? planMeta.bpm : '—' }}</span>
                </div>
                <div class="ace-meta">
                  <span class="ace-eyebrow">{{ t('调式') }}</span>
                  <span class="ace-meta-val">{{ planMeta.keyscale || '—' }}</span>
                </div>
                <div class="ace-meta">
                  <span class="ace-eyebrow">{{ t('拍号') }}</span>
                  <span class="ace-meta-val">{{ planMeta.timesignature ? planMeta.timesignature + '/4' : '—' }}</span>
                </div>
                <div class="ace-meta">
                  <span class="ace-eyebrow">{{ t('人声') }}</span>
                  <span class="ace-meta-val" :title="voiceShort || voiceLabel">{{ voiceLabel }}</span>
                </div>
              </div>

              <div class="ace-progress">
                <div class="ace-progress-head">
                  <span class="ace-label ace-label-ic"><Icon name="clock" :size="11" />{{ phaseText }}</span>
                  <span class="ace-mono-muted">{{ fmtClock(timelineSeconds) }} · {{ fmtClock(audioSeconds) }}<template v-if="currentProgress && currentProgress.tokens"> · {{ currentProgress.tokens }} tokens</template></span>
                </div>
                <div class="ace-progress-bar" :class="{ live: currentActive }"><i :style="{ width: Math.max(1.5, percent) + '%' }" :class="{ done: current.status === 'complete' }"></i></div>
                <div class="ace-progress-foot">
                  <span>{{ firstAudio ? t('首段已出声') : (current.status === 'complete' ? t('音频已就绪') : t('等待首段音频…')) }}</span>
                  <span v-if="elapsedSec > 0" class="ace-mono-muted">{{ t('用时') }} {{ elapsedSec }}s</span>
                </div>
                <p v-if="errorBox" class="ace-err-box">{{ errorBox }}</p>
              </div>

              <div class="ace-wave-card">
                <div class="ace-wave-wrap">
                  <AceWaveform :player="player" :total-seconds="timelineSeconds" :generated-seconds="audioSeconds" :label="t('波形时间轴')" @seek="onSeek" />
                </div>
                <div class="ace-transport">
                  <button type="button" class="ace-play" :class="{ on: currentPlaying }" :disabled="!hasAudio" :aria-label="currentPlaying ? t('暂停') : t('播放')" @click="togglePlay">
                    <Icon :name="currentPlaying ? 'pause' : 'play'" :size="16" />
                  </button>
                  <div class="ace-time">
                    <span>{{ fmtClock(playheadSec) }}</span>
                    <span class="ace-muted">/ {{ fmtClock(Math.max(player.durationSeconds || 0, timelineSeconds)) }}</span>
                  </div>
                  <span class="ace-transport-meta"><Icon name="music" :size="12" />48 kHz · {{ t('立体声') }}</span>
                </div>
              </div>

              <div class="ace-actions ace-actions-main">
                <div class="ace-download" role="group" :aria-label="t('下载音频')">
                  <Icon name="download" :size="12" />
                  <button v-for="fmt in AUDIO_FORMATS" :key="fmt" type="button" class="ace-fmt-btn" :disabled="actionBusy === 'save' || !currentFinal"
                    :title="t('保存音频') + ' · ' + fmt.toUpperCase()" @click="current && saveAudioAction(current.id, (current.song && current.song.title) || shortTitle, fmt)">{{ fmt }}</button>
                </div>
                <button type="button" class="btn sm ghost" :disabled="!canRetake || retaking" @click="retakeFromHere">
                  <Icon name="refresh" :size="13" />{{ retaking ? t('处理中…') : t('从这里重唱') }}
                </button>
                <button type="button" class="btn sm ghost" :class="{ on: scoreOpen }" :aria-expanded="scoreOpen" @click="scoreOpen = !scoreOpen">
                  <Icon name="score" :size="13" />{{ t('乐谱') }}
                </button>
                <button type="button" class="btn sm ghost" :class="{ on: coverOpen }" :aria-expanded="coverOpen" :disabled="covering || currentActive" @click="coverOpen = !coverOpen">
                  <Icon name="mic" :size="13" />{{ t('翻唱') }}
                </button>
                <span class="ace-grow"></span>
                <span v-if="currentActive" class="ace-row">
                  <button type="button" class="btn sm ghost" @click="control('pause')">{{ t('暂停生成') }}</button>
                  <button type="button" class="btn sm danger" @click="control('stop')"><Icon name="stop" :size="12" />{{ t('停止') }}</button>
                </span>
                <span v-else-if="current.status === 'pausing' || current.status === 'paused'" class="ace-row">
                  <button type="button" class="btn sm ghost" @click="control('resume')">{{ t('继续生成') }}</button>
                  <button type="button" class="btn sm danger" @click="control('stop')"><Icon name="stop" :size="12" />{{ t('停止') }}</button>
                </span>
              </div>

              <div class="ace-fold" :class="{ open: scoreOpen }">
                <div class="ace-fold-inner">
                  <div class="ace-panel-soft">
                    <div class="ace-panel-head">
                      <span class="ace-label ace-label-ic"><Icon name="score" :size="11" />{{ t('ABC 乐谱') }}</span>
                      <button type="button" class="ace-text-btn" :disabled="!(currentProgress && currentProgress.abc)" @click="copyScore">
                        <Icon name="copy" :size="11" />{{ scoreCopied ? t('已复制') : t('复制') }}
                      </button>
                    </div>
                    <pre class="ace-abc-pre">{{ (currentProgress && currentProgress.abc) || (current.options && current.options.abc ? t('乐谱还在写…') : t('这一版没有先写乐谱。下一版打开「先写乐谱」，或生成完成后由 SheetSage2 反听出谱。')) }}</pre>
                  </div>
                </div>
              </div>

              <div class="ace-fold" :class="{ open: coverOpen }">
                <div class="ace-fold-inner">
                  <div class="ace-panel-soft ace-cover-panel">
                    <span class="ace-label">{{ t('翻唱 · 沿用这首歌的旋律与和弦') }}</span>
                    <textarea v-model="coverCaption" class="ace-input ace-textarea" rows="2" maxlength="2000" :disabled="covering"
                      :placeholder="t('换成什么风格：钢琴叙事曲，慢速，女声贴耳轻唱，68 BPM')"></textarea>
                    <div class="ace-cover-row">
                      <span class="ace-hint">{{ covering ? t('正在听谱（CPU 约 1 倍实时，首次较慢）…') : t('时长沿用') + ' ' + fmtClock(timelineSeconds) + '；' + t('没有谱会先由 SheetSage2 反听') }}</span>
                      <div class="ace-inline">
                        <label class="ace-bpm-mini">
                          <span class="ace-label">BPM</span>
                          <input :value="coverBpm" class="ace-bpm-input" inputmode="numeric" :placeholder="planMeta.bpm ? String(planMeta.bpm) : t('原曲')" :disabled="covering" @input="coverBpm = String($event.target.value || '').replace(/[^\d]/g, '').slice(0, 4)" />
                        </label>
                        <button type="button" class="btn sm primary" :disabled="covering || !coverCaption.trim()" @click="coverCurrent">{{ covering ? t('处理中…') : t('生成翻唱') }}</button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <div v-if="currentFinal && current.status !== 'failed'" class="ace-actions ace-actions-extra">
                <button type="button" class="btn sm primary" :disabled="actionBusy === 'audio'" @click="current && importAudioAction(current.id)">
                  <Icon name="audioFile" :size="14" />{{ importedAudio[current.id] ? t('已在音频曲库') : (importPending[current.id] ? t('正在加入曲库…') : t('导入音频曲库')) }}
                </button>
                <button type="button" class="btn sm" :disabled="actionBusy !== ''" @click="current && sendToTranscribe(current.id)">
                  <Icon name="transcribe" :size="14" />{{ t('送入转录') }}
                </button>
                <button type="button" class="btn sm" :disabled="actionBusy === 'midi'" @click="current && importMidiAction(current.id)">
                  <Icon name="score" :size="14" />{{ importedMidi[current.id] ? t('MIDI 已入库') : t('MIDI 乐谱入库') }}
                </button>
                <button type="button" class="btn sm ghost" @click="current && useAsBase({ id: current.id, title: (current.song && current.song.title) || '', seconds: (current.song && current.song.seconds) || audioSeconds })">
                  <Icon name="layers" :size="14" />{{ t('用作重编底稿') }}
                </button>
                <button v-if="importedAudio[current.id]" type="button" class="btn sm ghost" @click="openAudioLibrary">
                  <Icon name="music" :size="14" />{{ t('在音频曲库查看') }}
                </button>
              </div>
            </div>
          </Transition>
        </section>

        <!-- ACE 作品库 -->
        <aside class="card ace-library" data-ace-library>
          <div class="ace-lib-head">
            <div class="ace-heading">
              <div class="ace-heading-text">
                <h3>{{ t('ACE 作品库') }}</h3>
                <p class="ace-eyebrow">Library · {{ library.length }}</p>
              </div>
            </div>
            <div class="ace-row">
              <button type="button" class="btn sm ghost" :disabled="attachUploading" :title="t('上传音频做翻唱')" @click="uploadFromFile">
                <Icon name="upload" :size="13" />{{ attachUploading ? t('上传中…') : t('上传') }}
              </button>
              <button type="button" class="btn sm ghost" :disabled="libLoading" :title="t('刷新')" @click="loadLibrary({ append: false })"><Icon name="refresh" :size="14" :class="{ spin: libLoading }" /></button>
            </div>
          </div>
          <div class="ace-lib-tools">
            <input v-model="libQuery" class="ace-input" type="search" :placeholder="t('搜索作品')" @input="queueSearch" />
            <select v-model="libSort" class="ace-input ace-select" @change="loadLibrary({ append: false })">
              <option value="newest">{{ t('最新') }}</option>
              <option value="oldest">{{ t('最早') }}</option>
              <option value="liked">{{ t('喜欢') }}</option>
            </select>
          </div>
          <div class="ace-rule"></div>
          <div v-if="libLoading && !library.length" class="ace-muted ace-empty-line">{{ t('正在读取作品库…') }}</div>
          <div v-else-if="!library.length" class="ace-muted ace-empty-line">{{ t('作品库为空，生成第一首歌吧') }}</div>
          <TransitionGroup v-else tag="ul" name="ace-lib-item" class="ace-lib-list">
            <li v-for="s in library" :key="s.id" class="ace-lib-item" :class="{ on: current && current.id === s.id }">
              <button type="button" class="ace-lib-cover" :title="t('查看与处理')" @click="openSong(s)">
                <img v-if="covers[s.id]" :src="covers[s.id]" alt="" loading="lazy" />
                <Icon v-else name="music" :size="20" />
              </button>
              <div class="ace-lib-main">
                <button type="button" class="ace-lib-title" :title="s.title" @click="openSong(s)">{{ s.title || s.caption || t('未命名作品') }}</button>
                <p class="ace-lib-meta-line">
                  <span class="ace-lib-status"><i class="ace-lib-dot" :class="s.status"></i>{{ libStatusLabel(s.status) }}</span>
                  <span v-if="s.seconds" class="ace-mono-muted">{{ fmtDur(s.seconds) }}</span>
                  <span v-if="relTime(s.updated)" class="ace-mono-muted">{{ relTime(s.updated) }}</span>
                </p>
                <div class="ace-lib-meta">
                  <button type="button" class="ace-mini" :class="{ liked: Number(s.rating) === 1 }" :title="t('喜欢')" @click="toggleRating(s)"><Icon name="heart" :size="13" /></button>
                  <button type="button" class="ace-mini" :title="previewing(s) ? t('停止试听') : t('试听')" @click="previewSong(s)"><Icon :name="previewing(s) ? 'pause' : 'play'" :size="13" /></button>
                  <span class="ace-grow"></span>
                  <button type="button" class="btn sm ghost ace-lib-btn" @click="useAsBase(s)">{{ t('重编') }}</button>
                  <button type="button" class="btn sm ghost ace-lib-btn" :disabled="actionBusy !== '' || s.status !== 'complete'" @click="importAudioAction(s.id)">{{ importedAudio[s.id] ? t('已导入') : t('导入曲库') }}</button>
                  <button type="button" class="ace-mini ace-mini-del" :title="t('删除')" @click="deleteSong(s)"><Icon name="trash" :size="13" /></button>
                </div>
              </div>
            </li>
          </TransitionGroup>
          <button v-if="libMore" type="button" class="btn sm ace-lib-more" :disabled="libLoading" @click="loadLibrary({ append: true })">{{ libLoading ? t('加载中…') : t('加载更多') }}</button>
        </aside>
      </div>

      <footer class="ace-footer">
        <span>{{ t('模型权重 ACE Music v1 Flash · Community License · 代码 Apache-2.0') }}</span>
        <span class="ace-footer-meta">{{ t('本地推理') }} · 48 kHz {{ t('立体声') }} · {{ t('最长 10 分钟') }}</span>
      </footer>
    </template>
  </div>
</template>

<style scoped>
.ace-page { max-width: 1520px; container-type: inline-size; container-name: ace-page; }

/* ---------- 顶栏药丸与状态 ---------- */
.ace-pill { display: inline-flex; align-items: center; gap: var(--sp-1); padding: var(--sp-1) var(--sp-3); border: 1px solid var(--hairline); border-radius: var(--r-pill); background: var(--surface); font-size: var(--fs-xs); color: var(--text2); max-width: 340px;
  transition: border-color var(--spring-dur-fast, var(--dur-fast)) var(--spring-ease-fast, var(--ease)),
              background-color var(--spring-dur-fast, var(--dur-fast)) var(--spring-ease-fast, var(--ease)),
              color var(--spring-dur-fast, var(--dur-fast)) var(--spring-ease-fast, var(--ease)); }
.ace-pill-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ace-pill-hw { font-family: var(--font-num); }
.ace-status { display: inline-flex; align-items: center; gap: var(--sp-2); padding: var(--sp-1) var(--sp-3); border: 1px solid var(--hairline); border-radius: var(--r-pill); background: var(--surface); font-size: var(--fs-sm); color: var(--text2);
  transition: border-color var(--spring-dur-fast, var(--dur-fast)) var(--spring-ease-fast, var(--ease)),
              background-color var(--spring-dur-fast, var(--dur-fast)) var(--spring-ease-fast, var(--ease)),
              color var(--spring-dur-fast, var(--dur-fast)) var(--spring-ease-fast, var(--ease)); }
.ace-status .chip { margin-left: var(--sp-1); font-size: var(--fs-xs); color: var(--text3); }
.ace-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--stone); flex: none; }
.ace-status[data-tone="ok"] .ace-dot { background: var(--t-ok); box-shadow: 0 0 0 4px color-mix(in srgb, var(--t-ok) 16%, transparent); }
.ace-status[data-tone="live"] .ace-dot { background: var(--accent); box-shadow: 0 0 0 4px color-mix(in srgb, var(--accent) 18%, transparent); animation: ace-pulse 1.4s ease-in-out infinite; }
.ace-status[data-tone="warn"] .ace-dot { background: var(--t-warn); animation: ace-pulse 1.2s ease-in-out infinite; }
.ace-status[data-tone="err"] .ace-dot { background: var(--t-err); }
@keyframes ace-pulse { 0%, 100% { opacity: 1; } 50% { opacity: .35; } }

/* ---------- 服务设置 / 安装门 ---------- */
.ace-paths summary {cursor:pointer;font-weight:600;padding:6px 0 12px;color:var(--text)}
.ace-config,.ace-gate {background:var(--surface);border:1px solid var(--hairline)}
.ace-config { padding: var(--sp-4); margin-bottom: var(--sp-3); display: flex; flex-direction: column; gap: var(--sp-3); animation: ace-rise var(--spring-dur-base, var(--dur-3)) var(--spring-ease-base, var(--ease)) backwards; }
.ace-config-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--sp-3) var(--sp-4); }
.ace-gate { padding: var(--sp-6) var(--sp-5); display: flex; flex-direction: column; gap: var(--sp-3); max-width: 960px; width: 100%; margin-inline: auto; animation: ace-rise var(--spring-dur-base, var(--dur-3)) var(--spring-ease-base, var(--ease)) backwards; }
.ace-gate-body { display: flex; flex-direction: column; gap: var(--sp-3); min-width: 0; }
.ace-gate-center { align-items: center; text-align: center; padding-block: var(--sp-4); }
.ace-gate-ico { display: grid; place-items: center; width: 56px; height: 56px; border-radius: var(--r-lg); background: color-mix(in srgb, var(--accent) 12%, var(--surface)); color: var(--accent); border: 1px solid color-mix(in srgb, var(--accent) 30%, var(--hairline)); animation: fu-pop-bouncy var(--spring-dur-bouncy, var(--dur-3)) var(--spring-ease-bouncy, var(--ease)) backwards; }
.ace-gate-actions { display: flex; flex-wrap: wrap; gap: var(--sp-2); justify-content: center; }
.ace-gate-title { font-size: var(--fs-lg); font-weight: 600; color: var(--text); line-height: var(--lh-tight); }
.ace-gate-head { display: flex; align-items: center; gap: var(--sp-3); flex-wrap: wrap; }
.ace-spinner { width: 16px; height: 16px; border-radius: 50%; border: 2px solid var(--hairline); border-top-color: var(--accent); animation: ace-spin .9s linear infinite; flex: none; }
@supports (corner-shape: squircle) {
  .ace-spinner, .ace-gen-spin, .ace-dot, .ace-ping, .ace-play, .ace-switch-thumb { corner-shape: round; }
}
@keyframes ace-spin { to { transform: rotate(360deg); } }
.ace-bars { display: flex; flex-direction: column; gap: var(--sp-2); }
.ace-bar-row { display: grid; grid-template-columns: minmax(80px, 140px) 1fr minmax(56px, 72px); align-items: center; gap: var(--sp-3); font-size: var(--fs-sm); }
.ace-bar-name { color: var(--text2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ace-bar { height: 6px; border-radius: var(--r-pill); background: var(--surface-soft); overflow: hidden; }
.ace-bar i { display: block; height: 100%; width: 35%; border-radius: var(--r-pill); background: var(--accent); opacity: .55; animation: ace-indeterminate 1.3s ease-in-out infinite; }
.ace-bar i.on { width: 100%; opacity: 1; animation: none; }
.ace-bar i.bad { width: 100%; opacity: 1; background: var(--t-err); animation: none; }
@keyframes ace-indeterminate { 0% { transform: translateX(-110%); } 100% { transform: translateX(300%); } }

/* ---------- 三栏布局 ---------- */
.ace-grid { display: grid; grid-template-columns: minmax(320px, 390px) minmax(0, 1fr) minmax(264px, 300px); gap: var(--sp-4); align-items: start; }
.ace-stage { min-width: 0; display: flex; flex-direction: column; gap: var(--sp-4); container-type: inline-size; container-name: ace-stage; }
.ace-compose { padding: var(--sp-5); display: flex; flex-direction: column; gap: var(--sp-4); }
.ace-heading { display: flex; align-items: center; gap: var(--sp-2); min-width: 0; }
.ace-heading-ic { display: grid; place-items: center; width: 30px; height: 30px; border-radius: var(--r-sm); background: color-mix(in srgb, var(--accent) 14%, transparent); color: var(--accent); flex: none; }
.ace-heading-text { min-width: 0; }
.ace-heading-text h3 { margin: 0; font-size: var(--fs-lg); font-weight: 600; line-height: var(--lh-tight); }
.ace-eyebrow { margin: 0; font-family: var(--font-num); font-size: var(--fs-xs); letter-spacing: .14em; text-transform: uppercase; color: var(--text3); line-height: var(--lh-tight); }
.ace-compose-head { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-2); flex-wrap: wrap; }
.ace-compose-tools { display: flex; align-items: center; gap: var(--sp-1); flex-wrap: wrap; }
.ace-rule { height: 1px; background: linear-gradient(90deg, transparent, var(--hairline) 18%, color-mix(in srgb, var(--accent) 45%, var(--hairline)) 50%, var(--hairline) 82%, transparent); }
.ace-text-btn { display: inline-flex; align-items: center; gap: var(--sp-1); border: 0; background: transparent; color: var(--text3); font-size: var(--fs-xs); padding: var(--sp-1) var(--sp-2); border-radius: var(--r-sm); cursor: pointer; transition: color var(--dur-1) var(--ease), background var(--dur-1) var(--ease), transform var(--spring-dur-fast, var(--dur-1)) var(--spring-ease-fast, var(--ease)); }
.ace-text-btn:hover { color: var(--accent); background: var(--surface-soft); }
.ace-text-btn:active { transform: scale(.96); }
.ace-text-btn:disabled { opacity: .45; cursor: default; }

/* ---------- 表单 ---------- */
.ace-field { display: flex; flex-direction: column; gap: var(--sp-2); font-size: var(--fs-sm); color: var(--text2); min-width: 0; }
.ace-field-head { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-2); }
.ace-label { font-family: var(--font-num); font-size: var(--fs-xs); letter-spacing: .12em; text-transform: uppercase; color: var(--text3); }
.ace-label-ic { display: inline-flex; align-items: center; gap: var(--sp-1); }
.ace-mono-muted { font-family: var(--font-num); font-variant-numeric: tabular-nums; font-size: var(--fs-xs); color: var(--text3); }
.ace-input { width: 100%; box-sizing: border-box; padding: var(--sp-2) var(--sp-3); border: 1px solid var(--hairline); border-radius: var(--r-sm); background: var(--surface); color: var(--text); font: inherit; font-size: var(--fs-sm); line-height: var(--lh-base); outline: none; transition: border-color var(--dur-1) var(--ease), box-shadow var(--dur-1) var(--ease), background var(--dur-1) var(--ease); }
.ace-input:focus { border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 16%, transparent); }
.ace-input:disabled { opacity: .55; cursor: not-allowed; }
.ace-input-mono { font-family: var(--font-num); font-variant-numeric: tabular-nums; }
.ace-textarea { resize: vertical; min-height: 64px; }
.ace-caption { min-height: 92px; }
.ace-lyrics { min-height: 150px; font-family: inherit; line-height: 1.7; }
.ace-select { width: auto; min-width: 96px; max-width: 100%; }
.ace-field .ace-select, .ace-mini-field .ace-select { width: 100%; }
.ace-check { display: inline-flex; align-items: center; gap: var(--sp-1); font-size: var(--fs-sm); color: var(--text2); cursor: pointer; white-space: nowrap; }
.ace-hint { margin: 0; color: var(--text3); font-size: var(--fs-xs); line-height: var(--lh-base); }
.ace-muted { color: var(--text3); font-size: var(--fs-xs); }
.ace-ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ace-row { display: flex; align-items: center; flex-wrap: wrap; gap: var(--sp-2); }
.ace-row-end { display: flex; justify-content: flex-end; align-items: center; flex-wrap: wrap; gap: var(--sp-2); }
.ace-inline { display: inline-flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; }
.ace-inline-full { display: flex; width: 100%; }
.ace-grow { flex: 1; min-width: 0; }
.ace-num { width: 84px; text-align: right; }
.ace-num-wide { width: 132px; }

.ace-chips { display: flex; flex-wrap: wrap; gap: var(--sp-1); }
.ace-chip { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: var(--sp-1) var(--sp-3); border-radius: var(--r-pill); border: 1px solid var(--hairline); background: var(--surface-soft); color: var(--text2); font-size: var(--fs-xs); cursor: pointer; transition: border-color var(--dur-1) var(--ease), color var(--dur-1) var(--ease), transform var(--spring-dur-fast, var(--dur-1)) var(--spring-ease-bouncy, var(--ease)), background var(--dur-1) var(--ease); }
.ace-chip:hover:not(:disabled) { border-color: color-mix(in srgb, var(--accent) 55%, var(--hairline)); color: var(--accent); transform: translateY(-1px); }
.ace-chip:active:not(:disabled) { transform: scale(.96); }
.ace-chip:disabled { opacity: .45; cursor: not-allowed; }

/* 开关 */
.ace-switch { display: inline-flex; align-items: center; gap: var(--sp-1); border: 0; background: transparent; padding: 0; color: var(--text2); font-size: var(--fs-xs); cursor: pointer; }
.ace-switch:disabled { opacity: .45; cursor: not-allowed; }
.ace-switch-track { position: relative; width: 32px; height: 18px; border-radius: var(--r-pill); background: var(--surface-soft); border: 1px solid var(--hairline); transition: background var(--dur-2) var(--ease), border-color var(--dur-2) var(--ease), box-shadow var(--dur-2) var(--ease); flex: none; }
.ace-switch-thumb { position: absolute; top: 50%; left: 2px; width: 12px; height: 12px; margin-top: -6px; border-radius: 50%; background: var(--text3); transition: transform var(--spring-dur-fast, var(--dur-2)) var(--spring-ease-bouncy, var(--ease)), background var(--dur-2) var(--ease); }
.ace-switch[aria-checked="true"] .ace-switch-track { background: var(--accent); border-color: var(--accent); box-shadow: 0 0 12px -4px color-mix(in srgb, var(--accent) 70%, transparent); }
.ace-switch[aria-checked="true"] .ace-switch-thumb { transform: translateX(14px); background: var(--on-accent); }
.ace-switch-label { white-space: nowrap; }

/* 时长滑杆 */
.ace-time { font-family: var(--font-num); font-variant-numeric: tabular-nums; font-size: var(--fs-md); color: var(--accent); }
.ace-range { -webkit-appearance: none; appearance: none; width: 100%; height: 6px; border-radius: var(--r-pill); background: linear-gradient(90deg, var(--accent) 0 var(--fill, 33%), var(--surface-soft) var(--fill, 33%) 100%); outline: none; cursor: pointer; }
.ace-range::-webkit-slider-thumb { -webkit-appearance: none; appearance: none; width: 16px; height: 16px; border-radius: 50%; background: var(--canvas); border: 2px solid var(--accent); box-shadow: 0 1px 4px color-mix(in srgb, var(--text) 18%, transparent); transition: transform var(--spring-dur-fast, var(--dur-1)) var(--spring-ease-bouncy, var(--ease)); }
.ace-range::-webkit-slider-thumb:hover { transform: scale(1.16); }
.ace-range:active::-webkit-slider-thumb { transform: scale(1.05); }
.ace-field-off .ace-range,
.ace-field-off .ace-range-marks { opacity: .38; }
.ace-range, .ace-range-marks { transition: opacity var(--spring-dur-base, var(--dur-base)) var(--spring-ease-base, var(--ease)); }
.ace-field-off .ace-range { cursor: default; }
.ace-range:disabled::-webkit-slider-thumb { cursor: default; }
.ace-mark:disabled { cursor: default; }
.ace-range-marks { display: flex; justify-content: space-between; margin-top: calc(var(--sp-1) * -1); }
.ace-mark { border: 0; background: transparent; padding: var(--sp-1) var(--sp-1); color: var(--text3); font-family: var(--font-num); font-size: var(--fs-xs); cursor: pointer; border-radius: var(--r-sm); transition: color var(--dur-1) var(--ease), background var(--dur-1) var(--ease); }
.ace-mark:hover { color: var(--text2); }
.ace-mark.on { color: var(--accent); }

/* 折叠面板（grid-template-rows 高度动画） */
.ace-fold { display: grid; grid-template-rows: 0fr; opacity: 0; transition: grid-template-rows var(--spring-dur-base, var(--dur-3)) var(--spring-ease-base, var(--ease)), opacity var(--dur-2) var(--ease); }
.ace-fold.open { grid-template-rows: 1fr; opacity: 1; }
.ace-fold-inner { overflow: hidden; min-height: 0; }
.ace-adv-panel { border: 1px solid var(--hairline); background: var(--surface-soft); border-radius: var(--r-md); margin-bottom: var(--sp-1); overflow: hidden; transition: border-color var(--dur-2) var(--ease); }
.ace-adv-panel:focus-within { border-color: color-mix(in srgb, var(--accent) 35%, var(--hairline)); }
.ace-fold-toggle { display: flex; width: 100%; align-items: center; justify-content: space-between; gap: var(--sp-2); border: 0; background: transparent; color: var(--text2); font-size: var(--fs-xs); padding: var(--sp-2) var(--sp-3); cursor: pointer; transition: color var(--dur-1) var(--ease); }
.ace-fold-toggle:hover { color: var(--text); }
.ace-caret { transition: transform var(--spring-dur-base, var(--dur-3)) var(--spring-ease-bouncy, var(--ease)); }
.ace-caret.up { transform: rotate(180deg); }
.ace-adv-body { display: flex; flex-direction: column; gap: var(--sp-3); padding: var(--sp-1) var(--sp-3) var(--sp-3); }
.ace-lang-row { display: flex; align-items: baseline; justify-content: space-between; gap: var(--sp-3); }
.ace-lang-hint { text-align: right; }
.ace-adv-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--sp-2) var(--sp-3); }
.ace-mini-field { display: flex; flex-direction: column; gap: var(--sp-1); min-width: 0; }
.ace-switch-rows { display: flex; flex-direction: column; gap: var(--sp-2); }
.ace-switch-row { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3); }
.ace-switch-title { margin: 0; font-size: var(--fs-sm); color: var(--text); }

.ace-examples { border: 1px solid var(--hairline); border-radius: var(--r-md); background: var(--surface); padding: var(--sp-3); display: flex; flex-direction: column; gap: var(--sp-2); }
.ace-examples-head { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; }
.ace-examples-head .ace-input { flex: 1 1 160px; min-width: 0; }
.ace-example-list { max-height: 220px; overflow: auto; display: flex; flex-direction: column; gap: 2px; }
.ace-example { display: grid; grid-template-columns: 34px minmax(64px, 110px) 1fr; gap: var(--sp-2); align-items: baseline; padding: var(--sp-2); border: 0; border-radius: var(--r-sm); background: transparent; text-align: left; color: var(--text2); cursor: pointer; font-size: var(--fs-sm); transition: background var(--dur-1) var(--ease), color var(--dur-1) var(--ease); }
.ace-example:hover { background: var(--surface-soft); color: var(--text); }
.ace-example-id { font-family: var(--font-num); font-size: var(--fs-xs); color: var(--text3); }
.ace-example-style { color: var(--text3); font-size: var(--fs-xs); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ace-example-caption { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ace-empty-line { text-align: center; padding: var(--sp-5) var(--sp-2); line-height: var(--lh-base); }
.ace-pop-in { animation: ace-pop-in var(--spring-dur-base, var(--dur-3)) var(--spring-ease-bouncy, var(--ease)) backwards; }
@keyframes ace-pop-in { from { opacity: 0; transform: translateY(6px) scale(.98); } to { opacity: 1; transform: none; } }
@keyframes ace-rise { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; } }

.ace-base { display: flex; align-items: center; gap: var(--sp-2); padding: var(--sp-2) var(--sp-3); border-radius: var(--r-sm); background: color-mix(in srgb, var(--accent) 8%, var(--surface)); border: 1px solid color-mix(in srgb, var(--accent) 24%, var(--hairline)); color: var(--text2); font-size: var(--fs-sm); }
.ace-base span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ace-chip-x { border: 0; background: transparent; color: var(--text3); cursor: pointer; font-size: var(--fs-lg); line-height: 1; padding: 0 var(--sp-1); transition: color var(--dur-1) var(--ease), transform var(--spring-dur-fast, var(--dur-1)) var(--spring-ease-bouncy, var(--ease)); }
.ace-chip-x:hover { color: var(--text); transform: rotate(90deg); }
.ace-prompts { display: flex; align-items: center; flex-wrap: wrap; gap: var(--sp-2); }
.ace-prompts .ace-select { min-width: 140px; max-width: 220px; }
.ace-prompt-name { width: 150px; }
.ace-lyric-tools { gap: var(--sp-2); }
.ace-lyric-tools .ace-ellipsis { min-width: 0; flex: 1 1 120px; }

/* 提交 */
.ace-submit { display: flex; flex-direction: column; gap: var(--sp-2); padding-top: var(--sp-1); }
.ace-generate { width: 100%; min-height: 42px; padding-inline: var(--sp-5); font-size: var(--fs-md); font-weight: 500; letter-spacing: .04em; display: inline-flex; align-items: center; justify-content: center; gap: var(--sp-2); }
.ace-kbd { font-family: var(--font-num); font-size: var(--fs-xs); opacity: .65; margin-left: var(--sp-1); }
.ace-gen-spin { width: 14px; height: 14px; border-radius: 50%; border: 2px solid color-mix(in srgb, var(--on-accent) 35%, transparent); border-top-color: var(--on-accent); animation: ace-spin .8s linear infinite; }
.ace-submit-hint { margin: 0; text-align: center; color: var(--text3); font-size: var(--fs-xs); line-height: var(--lh-base); }

/* ---------- 空状态 / 欢迎 ---------- */
.ace-welcome { position: relative; overflow: hidden; display: grid; place-items: center; min-height: 520px; padding: var(--sp-6) var(--sp-5); }
.ace-welcome-rings { position: absolute; inset: 0; pointer-events: none; opacity: .16; }
.ace-welcome-rings i { position: absolute; right: -60px; top: -80px; width: 280px; height: 280px; border: 1px solid var(--accent); border-radius: 50%; animation: ace-drift 9s ease-in-out infinite; }
.ace-welcome-rings i:nth-child(2) { right: -24px; top: -40px; width: 220px; height: 220px; animation-delay: -3s; }
.ace-welcome-rings i:nth-child(3) { right: -8px; top: 24px; width: 160px; height: 160px; animation-delay: -6s; }
@keyframes ace-drift { 0%, 100% { transform: translate3d(0, 0, 0); } 50% { transform: translate3d(-6px, 6px, 0); } }
.ace-welcome-body { position: relative; display: flex; flex-direction: column; align-items: center; text-align: center; gap: var(--sp-3); max-width: 560px; }
.ace-welcome-mark { display: grid; place-items: center; width: 62px; height: 62px; border-radius: var(--r-lg); background: color-mix(in srgb, var(--accent) 12%, var(--surface)); border: 1px solid color-mix(in srgb, var(--accent) 30%, var(--hairline)); color: var(--accent); animation: fu-pop-bouncy var(--spring-dur-bouncy, var(--dur-3)) var(--spring-ease-bouncy, var(--ease)) backwards; }
.ace-welcome-title { margin: var(--sp-1) 0 0; font-family: var(--font-display); font-size: var(--fs-2xl); line-height: var(--lh-tight); color: var(--text); text-wrap: balance; }
.ace-welcome-desc { margin: 0; max-width: 440px; color: var(--text3); font-size: var(--fs-sm); line-height: var(--lh-base); }
.ace-start-cards { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--sp-2); width: 100%; margin-top: var(--sp-3); }
.ace-start-card { display: flex; flex-direction: column; gap: var(--sp-2); text-align: left; padding: var(--sp-3); border-radius: var(--r-md); border: 1px solid var(--hairline); background: var(--surface-soft); color: var(--text); cursor: pointer; min-width: 0; min-height: 120px; animation: ace-rise var(--spring-dur-base, var(--dur-3)) var(--spring-ease-base, var(--ease)) backwards; animation-delay: calc(var(--fu-i, 0) * 70ms); transition: border-color var(--dur-2) var(--ease), background var(--dur-2) var(--ease), transform var(--spring-dur-base, var(--dur-2)) var(--spring-ease-base, var(--ease)); }
.ace-start-card:hover { border-color: color-mix(in srgb, var(--accent) 50%, var(--hairline)); }
.ace-start-card:active { transform: scale(.98); }
.ace-start-title { font-size: var(--fs-sm); font-weight: 600; }
.ace-start-caption { font-size: var(--fs-xs); color: var(--text3); line-height: var(--lh-base); display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.ace-start-go { margin-top: auto; font-family: var(--font-num); font-size: var(--fs-xs); color: var(--text3); transition: color var(--dur-1) var(--ease); }
.ace-start-card:hover .ace-start-go { color: var(--accent); }
.ace-steps { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3); width: 100%; margin-top: var(--sp-4); color: var(--text3); font-size: var(--fs-xs); }
.ace-step { display: flex; align-items: center; gap: var(--sp-2); }
.ace-step-no { font-family: var(--font-num); color: var(--accent); opacity: .75; }

/* ---------- 当前作品 ---------- */
.ace-job { padding: var(--sp-5); display: flex; flex-direction: column; gap: var(--sp-4); }
.ace-job-head { display: flex; align-items: flex-start; gap: var(--sp-3); }
.ace-cover { width: 74px; height: 74px; flex: none; border-radius: var(--r-md); overflow: hidden; border: 1px solid var(--hairline); background: var(--surface-soft); color: var(--text3); display: grid; place-items: center; }
.ace-cover-img { width: 100%; height: 100%; object-fit: cover; display: block; animation: ace-pop-in var(--spring-dur-base, var(--dur-3)) var(--spring-ease-base, var(--ease)) backwards; }
.ace-job-title { min-width: 0; flex: 1; }
.ace-job-name { margin: var(--sp-1) 0 0; font-family: var(--font-display); font-size: var(--fs-xl); line-height: var(--lh-tight); color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ace-job-sub { margin: var(--sp-1) 0 0; color: var(--text3); font-size: var(--fs-xs); line-height: var(--lh-base); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.ace-job-side { display: flex; flex-direction: column; align-items: flex-end; gap: var(--sp-2); flex: none; }
.ace-stat { display: inline-flex; align-items: center; gap: var(--sp-1); padding: var(--sp-1) var(--sp-3); border-radius: var(--r-pill); border: 1px solid var(--hairline); background: var(--surface-soft); font-size: var(--fs-xs); color: var(--text); }
.ace-stat-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--text3); position: relative; flex: none; }
.ace-stat[data-state="complete"] .ace-stat-dot { background: var(--t-ok); }
.ace-stat[data-state="failed"] .ace-stat-dot { background: var(--t-err); }
.ace-stat-dot.live { background: var(--accent); }
.ace-stat-dot.live::after { content: ''; position: absolute; inset: 0; border-radius: 50%; background: var(--accent); animation: ace-ping 1.5s cubic-bezier(0, 0, 0.2, 1) infinite; }
@keyframes ace-ping { 0% { transform: scale(1); opacity: .65; } 100% { transform: scale(2.6); opacity: 0; } }
.ace-like { width: 28px; height: 28px; display: grid; place-items: center; border-radius: 50%; border: 1px solid var(--hairline); background: var(--surface-soft); color: var(--text3); cursor: pointer; transition: color var(--dur-1) var(--ease), border-color var(--dur-1) var(--ease), background var(--dur-1) var(--ease), transform var(--spring-dur-fast, var(--dur-1)) var(--spring-ease-bouncy, var(--ease)); }
.ace-like:hover { color: var(--text); transform: scale(1.06); }
.ace-like:active { transform: scale(.92); }
.ace-like.liked { color: var(--accent); border-color: color-mix(in srgb, var(--accent) 45%, var(--hairline)); background: color-mix(in srgb, var(--accent) 12%, var(--surface)); }

.ace-meta-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--sp-3); padding: var(--sp-3) var(--sp-4); border-radius: var(--r-md); border: 1px solid var(--hairline); background: var(--surface-soft); }
.ace-meta { display: flex; flex-direction: column; gap: var(--sp-1); min-width: 0; }
.ace-meta-val { font-family: var(--font-num); font-variant-numeric: tabular-nums; font-size: var(--fs-sm); color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.ace-progress { display: flex; flex-direction: column; gap: var(--sp-2); }
.ace-progress-head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--sp-3); flex-wrap: wrap; }
.ace-progress-bar { height: 6px; border-radius: var(--r-pill); background: var(--surface-soft); overflow: hidden; position: relative; }
.ace-progress-bar i { display: block; height: 100%; border-radius: var(--r-pill); background: var(--accent-grad, var(--accent)); transition: width var(--dur-2) linear; position: relative; }
.ace-progress-bar.live i::after { content: ''; position: absolute; inset: 0; background: linear-gradient(90deg, transparent, color-mix(in srgb, var(--on-accent) 45%, transparent), transparent); background-size: 200% 100%; animation: fu-shimmer 1.4s linear infinite; }
.ace-progress-bar i.done { background: var(--t-ok); }
.ace-progress-foot { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-2); color: var(--text3); font-size: var(--fs-xs); }
.ace-err-box { margin: 0; padding: var(--sp-2) var(--sp-3); border-radius: var(--r-sm); border: 1px solid color-mix(in srgb, var(--t-err) 36%, var(--hairline)); background: color-mix(in srgb, var(--t-err) 10%, transparent); color: var(--t-err); font-size: var(--fs-xs); line-height: var(--lh-base); }
.ace-err { margin: 0; color: var(--t-err); font-size: var(--fs-sm); }

.ace-wave-card { display: flex; flex-direction: column; gap: var(--sp-2); padding: var(--sp-3); border-radius: var(--r-md); border: 1px solid var(--hairline); background: var(--surface-soft); }
.ace-wave-wrap { height: 128px; min-height: 96px; }
.ace-transport { display: flex; align-items: center; gap: var(--sp-3); }
.ace-play { width: 40px; height: 40px; border-radius: 50%; border: 0; background: var(--accent-grad, var(--accent)); color: var(--on-accent); display: grid; place-items: center; cursor: pointer; flex: none; box-shadow: 0 4px 14px -6px color-mix(in srgb, var(--accent) 70%, transparent); transition: transform var(--spring-dur-fast, var(--dur-1)) var(--spring-ease-bouncy, var(--ease)), filter var(--dur-1) var(--ease), opacity var(--dur-1) var(--ease); }
.ace-play:hover:not(:disabled) { transform: scale(1.06); filter: brightness(1.05); }
.ace-play:active:not(:disabled) { transform: scale(.94); }
.ace-play:disabled { opacity: .45; cursor: not-allowed; }
.ace-play.on { animation: ace-breathe 2.6s ease-in-out infinite; }
@keyframes ace-breathe { 0%, 100% { box-shadow: 0 4px 14px -6px color-mix(in srgb, var(--accent) 70%, transparent); } 50% { box-shadow: 0 4px 22px -2px color-mix(in srgb, var(--accent) 60%, transparent); } }
.ace-time { font-family: var(--font-num); font-variant-numeric: tabular-nums; font-size: var(--fs-sm); color: var(--text); display: inline-flex; gap: var(--sp-1); align-items: baseline; }
.ace-transport-meta { margin-left: auto; display: inline-flex; align-items: center; gap: var(--sp-1); color: var(--text3); font-size: var(--fs-xs); white-space: nowrap; }

.ace-actions { display: flex; align-items: center; flex-wrap: wrap; gap: var(--sp-2); }
.ace-actions-main { padding-top: var(--sp-1); }
.ace-actions-extra { padding-top: var(--sp-3); border-top: 1px solid var(--hairline); animation: fu-reveal-up var(--spring-dur-base, var(--dur-base)) var(--spring-ease-base, var(--ease)) backwards; }
.ace-err-box { animation: fu-pop-in var(--spring-dur-fast, var(--dur-fast)) var(--spring-ease-bouncy, var(--ease-emphasized)) backwards; }
.ace-download { display: inline-flex; align-items: center; gap: var(--sp-1); padding: var(--sp-1) var(--sp-1) var(--sp-1) var(--sp-3); border-radius: var(--r-sm); border: 1px solid var(--hairline); background: var(--surface-soft); color: var(--text3); }
.ace-fmt-btn { border: 0; background: transparent; color: var(--text); font-family: var(--font-num); font-size: var(--fs-xs); text-transform: uppercase; letter-spacing: .04em; padding: var(--sp-1) var(--sp-2); border-radius: var(--r-sm); cursor: pointer; transition: background var(--dur-1) var(--ease), color var(--dur-1) var(--ease), transform var(--spring-dur-fast, var(--dur-1)) var(--spring-ease-bouncy, var(--ease)); }
.ace-fmt-btn:hover:not(:disabled) { background: var(--surface); color: var(--accent); }
.ace-fmt-btn:active:not(:disabled) { transform: scale(.94); }
.ace-fmt-btn:disabled { opacity: .4; cursor: not-allowed; }
.ace-actions .btn.on { color: var(--accent); border-color: color-mix(in srgb, var(--accent) 45%, var(--hairline)); }

.ace-panel-soft { margin-top: var(--sp-2); padding: var(--sp-3); border-radius: var(--r-md); border: 1px solid var(--hairline); background: var(--surface-soft); display: flex; flex-direction: column; gap: var(--sp-2); }
.ace-cover-panel { border-color: color-mix(in srgb, var(--accent) 28%, var(--hairline)); }
.ace-panel-head { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-2); }
.ace-abc-pre { margin: 0; max-height: 260px; overflow: auto; white-space: pre-wrap; font-family: var(--font-num); font-size: var(--fs-xs); line-height: var(--lh-base); color: var(--text); background: var(--surface); border: 1px solid var(--hairline); border-radius: var(--r-sm); padding: var(--sp-3); }
.ace-cover-row { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-2); flex-wrap: wrap; }
.ace-bpm-mini { display: inline-flex; align-items: center; gap: var(--sp-1); padding: var(--sp-1) var(--sp-2); border: 1px solid var(--hairline); border-radius: var(--r-sm); background: var(--surface); }
.ace-bpm-input { width: 44px; border: 0; background: transparent; color: var(--text); font-family: var(--font-num); font-size: var(--fs-xs); outline: none; }
.ace-bpm-input::placeholder { color: var(--text3); }

/* 切换过渡：空状态 ↔ 歌曲 */
.ace-swap-enter-active, .ace-swap-leave-active { transition: opacity var(--spring-dur-base, var(--dur-3)) var(--spring-ease-base, var(--ease)), transform var(--spring-dur-base, var(--dur-3)) var(--spring-ease-base, var(--ease)), filter var(--dur-2) var(--ease); }
.ace-swap-enter-from { opacity: 0; transform: translate3d(0, 12px, 0) scale(.985); filter: blur(4px); }
.ace-swap-leave-to { opacity: 0; transform: translate3d(0, -8px, 0) scale(.99); filter: blur(3px); }

/* ---------- 作品库 ---------- */
.ace-library { padding: var(--sp-4); display: flex; flex-direction: column; gap: var(--sp-3); position: sticky; top: var(--sp-2); max-height: calc(100vh - 180px); }
.ace-lib-head { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-2); flex-wrap: wrap; }
.ace-lib-tools { display: flex; gap: var(--sp-2); }
.ace-lib-tools .ace-input { min-width: 0; }
.ace-lib-tools input { flex: 1; }
.ace-lib-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--sp-2); overflow: auto; min-height: 0; position: relative; }
.ace-lib-item { display: flex; gap: var(--sp-2); padding: var(--sp-2); border-radius: var(--r-md); border: 1px solid transparent; background: var(--surface-soft); transition: border-color var(--dur-2) var(--ease), background var(--dur-2) var(--ease), transform var(--spring-dur-base, var(--dur-2)) var(--spring-ease-base, var(--ease)); }
.ace-lib-item:hover { border-color: var(--hairline); transform: translateY(-1px); }
.ace-lib-item.on { border-color: color-mix(in srgb, var(--accent) 42%, var(--hairline)); background: color-mix(in srgb, var(--accent) 7%, var(--surface-soft)); }
.ace-lib-item-enter-active { transition: opacity var(--dur-2) var(--ease), transform var(--spring-dur-base, var(--dur-3)) var(--spring-ease-base, var(--ease)); }
.ace-lib-item-leave-active { transition: opacity var(--dur-1) var(--ease), transform var(--dur-1) var(--ease); position: absolute; width: 100%; }
.ace-lib-item-enter-from { opacity: 0; transform: translateY(8px); }
.ace-lib-item-leave-to { opacity: 0; transform: translateX(-8px); }
.ace-lib-cover { width: 48px; height: 48px; flex: none; border-radius: var(--r-sm); overflow: hidden; border: 1px solid var(--hairline); background: var(--surface); color: var(--text3); display: grid; place-items: center; cursor: pointer; padding: 0; transition: transform var(--spring-dur-fast, var(--dur-1)) var(--spring-ease-bouncy, var(--ease)); }
.ace-lib-cover:hover { transform: scale(1.05); }
.ace-lib-cover img { width: 100%; height: 100%; object-fit: cover; display: block; }
.ace-lib-main { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: var(--sp-1); }
.ace-lib-title { border: 0; background: transparent; padding: 0; text-align: left; color: var(--text); font-size: var(--fs-sm); font-weight: 600; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; transition: color var(--dur-1) var(--ease); }
.ace-lib-title:hover { color: var(--accent); }
.ace-lib-meta-line { margin: 0; display: flex; align-items: center; flex-wrap: wrap; gap: var(--sp-2); font-size: var(--fs-xs); color: var(--text3); }
.ace-lib-status { display: inline-flex; align-items: center; gap: var(--sp-1); }
.ace-lib-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--text3); display: inline-block; }
.ace-lib-dot.complete { background: var(--t-ok); }
.ace-lib-dot.failed { background: var(--t-err); }
.ace-lib-dot.running, .ace-lib-dot.queued, .ace-lib-dot.created { background: var(--accent); }
.ace-lib-meta { display: flex; align-items: center; flex-wrap: wrap; gap: var(--sp-1); }
.ace-lib-btn { padding-inline: var(--sp-2); }
.ace-mini { width: 24px; height: 24px; display: grid; place-items: center; border: 1px solid var(--hairline); border-radius: var(--r-sm); background: var(--surface); color: var(--text3); cursor: pointer; padding: 0; transition: color var(--dur-1) var(--ease), border-color var(--dur-1) var(--ease), transform var(--spring-dur-fast, var(--dur-1)) var(--spring-ease-bouncy, var(--ease)); }
.ace-mini:hover { color: var(--text); transform: scale(1.08); }
.ace-mini:active { transform: scale(.92); }
.ace-mini.liked { color: var(--accent); border-color: color-mix(in srgb, var(--accent) 40%, var(--hairline)); }
.ace-mini-del:hover { color: var(--t-err); border-color: color-mix(in srgb, var(--t-err) 40%, var(--hairline)); }
.ace-lib-more { width: 100%; }
.ace-muted.spin, .spin { animation: ace-spin .9s linear infinite; }

/* 安装面板复用 */
.ace-existing { display: flex; flex-direction: column; gap: var(--sp-2); padding: var(--sp-3); border: 1px solid var(--hairline); border-radius: var(--r-md); background: var(--surface); }
.ace-check-list { display: flex; flex-wrap: wrap; gap: var(--sp-2) var(--sp-4); font-size: var(--fs-sm); color: var(--text2); }
.ace-check-item { min-width: 0; }
.ace-check-item[data-ok="true"] { color: var(--t-ok); }
.ace-check-item[data-ok="false"] { color: var(--t-err); }
.ace-ok { color: var(--t-ok); }
.ace-bad { color: var(--t-err); }

/* 页脚 */
.ace-footer { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--sp-2); margin-top: var(--sp-4); padding-top: var(--sp-3); border-top: 1px solid var(--hairline); color: var(--text3); font-size: var(--fs-xs); }
.ace-footer-meta { font-family: var(--font-num); }

/* 响应式 */
/* ---------- 响应式：按作曲页自身可用宽度（扣掉侧栏与曲库栏）而非视口宽度 ---------- */
@container ace-page (max-width: 1120px) {
  .ace-grid { grid-template-columns: minmax(280px, 360px) minmax(0, 1fr); }
  .ace-library { grid-column: 1 / -1; position: static; max-height: 300px; }
  .ace-compose { position: static; }
}
@container ace-page (max-width: 760px) {
  .ace-grid { grid-template-columns: minmax(0, 1fr); }
  .ace-compose { position: static; }
  .ace-config-grid { grid-template-columns: minmax(0, 1fr); }
}
@container ace-stage (max-width: 460px) {
  .ace-welcome { min-height: 360px; padding: var(--sp-5) var(--sp-4); }
  .ace-welcome-title { font-size: var(--fs-xl); }
  .ace-start-cards { grid-template-columns: minmax(0, 1fr); }
  .ace-meta-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .ace-job-side { align-items: flex-start; }
}
</style>
