<script setup>
// 翻唱工作流（一键）：一首歌 → 分离 → 变声 → 混音 → 成品。
// 引擎侧只有一份实现（engine/engine_cover.py），界面只是选参数 + 看进度。
//
// ★ 扒谱与歌词环节已删除：RVC 是「把原唱的人声换成另一个音色」，旋律/节奏/咬字
//   本来就来自原唱，不需要歌词也不需要音符表。
// 音色来自本地 RVC 注册表。GPT-SoVITS 仅提供独立语音入口。
import { ref, shallowRef, computed, watch, onMounted, onBeforeUnmount, onActivated, onDeactivated } from 'vue';
import { useRouter } from 'vue-router';
import { useUpdateGuard } from '../core/updateGuard';
import Icon from '../components/Icon.vue';
import NumSlider from '../components/NumSlider.vue';
import { coverDropPath } from '../core/wave_region.js';
import { focusMenuButton } from '../core/menu.js';
import LogPanel from '../components/LogPanel.vue';
import { restrictedVoiceSource, projectSources, projectSelection, materializeSelection, coverStamps } from '../core/cover_project.js';
import { captureCover, restoreCover, setStudioCover } from '../core/studio_cover.js';
import { useSingerStore } from '../stores/singer';
import { saveVersions, restoreVersions, playableVersion, relinkVersion } from '../core/cover_versions.js';
import { acceptsCoverProgress, comparableTake, updateTakes, previewWindow } from '../core/cover_takes.js';
import CoverCompare from '../components/CoverCompare.vue';
import VoicePicker from '../components/cover/VoicePicker.vue';
import RoleReferences from '../components/cover/RoleReferences.vue';
import { changedRegions } from '../core/cover_timeline.js';
import CoverSegments from '../components/CoverSegments.vue';
import { t } from '../core/i18n.js';
import { engineHint, executionLabel } from '../core/engineHint.js';
import { queueProjectImport } from '../core/project_import_queue.js';
import { takeConversion } from '../core/format-handoff.js';
import { isFileDrag, leftDropZone, watchFileOffer } from '../core/creation/file-drop.js';
import { DEFAULT_PROFILE, voiceProfile, restoreVoiceProfile, restoreCoverModels, coverDraft, DRAFT_MIX_KEYS,
  relinkCoverSource, vocalStyle, protectsConsonants } from '../core/cover_profile.js';
import { useAppStore } from '../stores/app';

const app = useAppStore();
const singerStore = useSingerStore();
const router = useRouter();
const bridge = window.fuBridge;
const isDesktop = !!bridge;

const audio = ref('');
const outdir = ref('');
const name = ref('');
const singers = ref([]);
const singerId = ref('');
const device = ref('auto');
const clarityDb = ref(2.0);
const noResume = ref(false);
/* ---- RVC 参数：常用项 + 高级（默认折叠），全部交给引擎，界面不做任何 DSP ---- */
const transpose = ref(0);
const f0Method = ref('rmvpe');
const indexRate = ref(0.3);
const advOpen = ref(false);
const rvcAssets = ref('');
const rmsMixRate = ref(0.25);
const protect = ref(0.33);
const chunkSec = ref(60);

/* ---- 人声分离：**可选**。'' = 不分离（整曲变声）；选了就用用户指定的那个模型 ---- */
const sepOptions = ref([]);
const selectedSepId = ref('');
/* ★ 不给「中值滤波半径（filter_radius）」旋钮：那是老版 RVC 的参数，当前上游
   pipeline 里已经不存在（0bed2df 的决定）——  upstream 没有的参数就不给旋钮。 */
// 「音频处理」面板分离完可以直接过来：那边把音轨路径写进 localStorage，这里接手
const preVocals = ref('');
const preInst = ref('');

const running = ref(false);
const percent = ref(0);
const stage = ref('');
const logs = ref([]);
const jobId = ref('');
const canceling = ref(false);
let submission = '';
const takes = ref({});
const selectedOutput = ref('');
const history = computed(() => takes.value[takes.value.selected]?.history || []);
const latest = computed(() => history.value.find(item => item.out === selectedOutput.value) || history.value[0]);
const previous = computed(() => comparableTake(history.value, latest.value));
let submittedStamp = '';
const comparingPrevious = ref(false);
watch(latest, () => { comparingPrevious.value = false; }, { flush: 'sync' });
const result = computed(() => comparingPrevious.value && previous.value ? previous.value : latest.value);
const previewStart = ref(0);
const previewSeconds = ref(15);
const voiceMix = ref(1);
const step = ref(0);
// Small workspaces share one side panel. Keep the timeline mounted during switches.
const assetsOpen = ref(true);
watch(audio, value => { assetsOpen.value = !value; });
watch(step, value => { assetsOpen.value = !audio.value && value === 0; });
const lastAction = ref('');
const deactivatedForRun = ref(false);
let submittedSetup = null;
const segments = ref([]);
const sourceDuration = ref(0);
const currentSinger = computed(() => singers.value.find(s => s.id === singerId.value) || null);
const pitchEnabled = computed(() => currentSinger.value?.f0 !== false);
const renderVoices = computed(() => {
  if (!segments.value.length) return currentSinger.value ? [currentSinger.value] : [];
  const used = new Set(segments.value.flatMap(s => [s.model, s.harmony]));
  return singers.value.filter(s => used.has(s.id));
});
const usesPitch = computed(() => !renderVoices.value.length || renderVoices.value.some(s => s.f0 !== false));
const usesIndex = computed(() => !renderVoices.value.length || renderVoices.value.some(s => s.hasIndex !== false));
const preview = computed(() => previewWindow(previewStart.value, sourceDuration.value, previewSeconds.value));
const segmentError = computed(() => {
  const sorted = [...segments.value].sort((a, b) => a.start - b.start);
  const available = new Set(singers.value.filter(s => s.ready).map(s => s.id));
  for (const [i, r] of sorted.entries()) {
    if (!available.has(r.model) || (r.harmony && (!available.has(r.harmony) || r.harmony === r.model)))
      return t('请检查主唱和合唱音色是否可用且不同');
    if (r.transpose && singers.value.some(s => s.f0 === false && (s.id === r.model || s.id === r.harmony)))
      return t('分段含无音高控制的音色，请恢复原调');
    if (!Number.isFinite(r.start) || !Number.isFinite(r.end) || r.start < 0 || r.end > 86400 ||
        r.end - r.start < 0.25 - 1e-8 || !Number.isInteger(r.transpose) || Math.abs(r.transpose) > 24)
      return t('每段至少 0.25 秒，变调范围为正负 24 个半音');
    if (sourceDuration.value && r.end > sourceDuration.value + .01) return t('分段超出音频时长');
    if (i && r.start < sorted[i-1].end) return t('翻唱区间不能重叠');
  }
  return '';
});
const mix = ref({ reverbWet: 0.09, backingDb: 0, vocalPan: 0, doubling: false, ceilingDb: -1, compression: 1, autoLevel: true });
const profile = computed(() => voiceProfile({
  transpose: pitchEnabled.value ? transpose.value : 0, f0Method: f0Method.value, indexRate: usesIndex.value ? indexRate.value : 0,
  rmsMixRate: rmsMixRate.value, protect: protect.value, chunkSec: chunkSec.value,
}));
const storedProfile = ref(null);
const profileKey = computed(() => 'fufumidi_cover_voice_v1:' + singerId.value);
watch(profileKey, key => {
  storedProfile.value = null;
  try { storedProfile.value = restoreVoiceProfile(JSON.parse(localStorage.getItem(key))); }
  catch (e) { console.warn('[cover] invalid voice preset'); }
}, { immediate: true, flush: 'sync' });
function useProfile(p) {
  if (!p) return;
  transpose.value = p.transpose;
  f0Method.value = p.f0Method;
  if (p.migrated) toast(t('旧预设的音高算法不可用，已改用 RMVPE，其他参数保留。'), 'warn');
  indexRate.value = p.indexRate;
  rmsMixRate.value = p.rmsMixRate;
  protect.value = p.protect;
  chunkSec.value = p.chunkSec;
}
function storeProfile(remove = false) {
  if (!singerId.value || (!remove && !profile.value)) return;
  try {
    if (remove) localStorage.removeItem(profileKey.value);
    else localStorage.setItem(profileKey.value, JSON.stringify(profile.value));
    storedProfile.value = remove ? null : profile.value;
    toast(remove ? t('已清除音色预设') : t('已保存音色预设'), 'ok');
  } catch (e) { toast(t('音色预设保存失败'), 'error'); }
}
const missingSeparator = computed(() => !(preVocals.value && preInst.value) &&
  (selectedSepId.value === null || (!!selectedSepId.value && !sepOptions.value.some(x => x.id === selectedSepId.value))));
const draftEnabled = !!bridge?.coverDraftSave && !!bridge?.coverDraftOpen;
const draftPath = ref('');
const savedDraft = ref('');
const attached = shallowRef(null);
const inProject = computed(() => !!attached.value && singerStore.studio?.cover === attached.value);
const draftDirty = computed(() => draftEnabled && !!audio.value &&
  (draftPath.value || inProject.value ? JSON.stringify(snapshotDraft()) !== savedDraft.value : !!attached.value || segments.value.length > 0 || !!takes.value.selected));
const draftBusy = ref(false);
const sourceVersion = ref(0);
const missingFiles = ref([]);
const missingSource = computed(() => missingFiles.value.includes(preVocals.value ? 'preVocals' : 'audio'));
const sourceFields = computed(() => [
  { id: 'audio', label: t('重新关联音频'), file: audio.value },
  { id: 'preVocals', label: t('重新关联人声'), file: preVocals.value },
  { id: 'preInst', label: t('重新关联伴奏'), file: preInst.value },
].filter(x => x.file));

const withBacking = computed(() => !!(preVocals.value && preInst.value) || !!selectedSepId.value);
const retrievalProtection = computed(() => protectsConsonants(renderVoices.value,indexRate.value));
const dynamics = computed({
  get:() => Math.round((1-rmsMixRate.value)*100),
  set:percent => { rmsMixRate.value = (100-percent)/100; },
});
const styleUndo = ref(null);
const styleValues = computed(() => ({...mix.value, clarityDb:clarityDb.value,
  rmsMixRate:rmsMixRate.value,protect:protect.value}));
const styleChoice = computed(() => ['natural','clear'].find(style => Object.entries(
  vocalStyle(style,withBacking.value,retrievalProtection.value)
).every(([key,value]) => styleValues.value[key] === value)));
watch([sourceVersion,singerId,withBacking,retrievalProtection], () => { styleUndo.value = null; });
function setStyle(style) {
  const values = style ? vocalStyle(style,withBacking.value,retrievalProtection.value) : styleUndo.value;
  if (!values) return;
  if (style && !styleUndo.value) styleUndo.value = Object.fromEntries(
    Object.keys(values).map(key => [key,styleValues.value[key]]));
  if (!style) styleUndo.value = null;
  const {rmsMixRate:rms, protect:guard, clarityDb:clarity, ...patch} = values;
  rmsMixRate.value = rms;
  if (guard != null) protect.value = guard;
  if (clarity != null) clarityDb.value = clarity;
  mix.value = {...mix.value,...patch};
  saveOpts();
}
const projectRows = computed(() => projectSources(singerStore));
const leadId = ref('');
const backingId = ref('');
const linkedKeys = ref([]);
const selection = computed(() => projectSelection(projectRows.value, leadId.value, backingId.value));
const projectChanged = computed(() => linkedKeys.value.some(key => !projectRows.value.some(row => row.key === key)));
const authorized = ref(false);
const diskStamp = ref('');
const sourceStamp = computed(() => JSON.stringify([audio.value, preVocals.value, preInst.value,
  linkedKeys.value, diskStamp.value]));
const obsolete = computed(() => projectChanged.value ||
  (!!result.value && result.value.sourceStamp !== sourceStamp.value));
// Old generated files remain playable. A replaced source at the same path
// is no longer the original reference for synchronized A/B playback.
watch(obsolete, () => { comparingPrevious.value = false; }, { flush: 'sync' });
const comparison = computed(() => latest.value ? playableVersion(latest.value, obsolete.value) : {});
const relinkLabels = computed(() => ({
  out: t('重新关联成品或试听'), dry: t('重新关联干声'), vocals: t('重新关联人声'), instrumental: t('重新关联伴奏'),
}));
watch([sourceStamp, projectChanged, singerId, () => JSON.stringify(segments.value.map(r => [r.model, r.harmony]))],
  () => { authorized.value = false; }, { flush: 'sync' });

let inspection = 0;
async function inspectSources() {
  const seq = ++inspection;
  const version = sourceVersion.value;
  const stamp = await coverStamps(bridge, [audio.value, preVocals.value, preInst.value]);
  if (seq !== inspection || version !== sourceVersion.value) return false;
  diskStamp.value = stamp;
  return true;
}
watch(sourceVersion, () => { void inspectSources(); });
watch(running, (busy, wasBusy) => {
  if (!busy && wasBusy) void inspectSources();
});
function focusSources() {
  if (!deactivated && audio.value && !draftBusy.value) void inspectSources();
}
onMounted(function observeSources() {
  window.addEventListener('focus', focusSources);
});
onBeforeUnmount(() => {
  inspection++;
  window.removeEventListener('focus', focusSources);
});

const error = ref('');
const issue = ref('');
function resetSource() {
  attached.value = null;
  linkedKeys.value = [];
  leadId.value = backingId.value = '';
  diskStamp.value = '';
  authorized.value = false;
  // Keep prior outputs visible and mark them stale when switching sources.
  // Closing the draft explicitly ends this in-memory history.
  selectedOutput.value = '';
  comparingPrevious.value = false;
  error.value = issue.value = stage.value = '';
  percent.value = 0;
  logs.value = [];
  previewStart.value = 0;
  previewSeconds.value = 15;
  step.value = 0;
  lastAction.value = '';
  segments.value = [];
  sourceDuration.value = 0;
  sourceVersion.value++;
}
watch([audio, preVocals, preInst], resetSource, { flush: 'sync' });
function mixPreset(wet, doubling) {
  mix.value = { ...mix.value, reverbWet: wet, backingDb: 0, vocalPan: 0, doubling };
  saveOpts();
}
let off = null;

const canRun = computed(() => authorized.value && !projectChanged.value && !draftBusy.value && !missingFiles.value.length && !!audio.value && !!currentSinger.value && !!currentSinger.value.ready && !!outdir.value && !!profile.value && !missingSeparator.value && !segmentError.value && !running.value);
const needsRvcPackage = computed(() => /RVC 推理包|No module named ['"](?:transformers|faiss|parselmouth|tokenizers)/i.test(error.value));
const errorText = computed(() => {
  if (/RVC 推理环境未就绪|RVC 推理代码未就位/.test(error.value)) return t('翻唱的基础运行环境不完整，请检查自定义 Python 路径或修复应用安装。');
  if (/PM 需要 parselmouth/.test(error.value)) return t('PM 音高算法不可用，请改用 RMVPE 或修复 RVC 推理包。');
  if (needsRvcPackage.value) return t('翻唱依赖缺失或版本不兼容。请在设置的 GPU 页安装或修复 RVC 推理包。');
  if (/缺少 RMVPE 权重/.test(error.value)) return t('找不到 rmvpe.pt。请选择推理资源目录，或改用 PM 后重新生成。');
  if (/缺少 HuBERT 权重|未找到 HuBERT 配置/.test(error.value)) return t('未找到 HuBERT 配置，请重新选择包含 hubert_base 的推理资源目录');
  return [engineHint(issue.value), error.value].filter(Boolean).join(' · ');
});
function resetFailure() {
  if (running.value || !error.value) return;
  error.value = issue.value = stage.value = '';
  percent.value = 0;
}
const rvcExecution = computed(() => {
  const info = result.value?.info;
  if (!info?.device || info.rvc_reused) return '';
  return executionLabel({ engine: 'RVC', device: info.device, fallback: info.rvc_fallback || null });
});
function deviceLabel(v) {
  const s = String(v || '').toLowerCase();
  return s === 'auto' ? t('自动') : s.startsWith('cuda') ? 'GPU' : s === 'cpu' ? 'CPU' : String(v || '');
}

function toast(m, type) { try { app.toast(m, type || 'info'); } catch (e) {} }

// Only a deliberate "Use for cover" action from the resource manager
// changes the active voice. Never restore a different file or replace parts.
function adoptPendingVoice() {
  const id = app.pendingCoverVoice;
  if (!id || deactivated) return;
  app.pendingCoverVoice = '';
  if (running.value || draftBusy.value || importBusy.value || segments.value.length) {
    toast(t('保留当前任务与分段，请手动选择音色'), 'warn');
    return;
  }
  const voice = singers.value.find(s=>s.id===id && s.ready);
  if (!voice) return toast(t('请选择可用音色'),'warn');
  singerId.value = voice.id;
  authorized.value = false;
  step.value = 1;
  toast(t('已选择音色')+' · '+voice.name,'ok');
}

let readModels = 0;
let initialized = false;
async function load() {
  if (!isDesktop || !bridge.coverSingers) return;
  const rev = ++readModels;
  try {
    const r = await bridge.coverSingers();
    if (rev !== readModels) return;
    singers.value = r?.ok ? (r.rvc || []) : [];
  } catch (e) {
    if (rev !== readModels) return;
    singers.value = [];
  }
  try {
    // 分离模型是**可选项**：这里只列出「已下载」的，没下载的不出现（不强迫任何人装模型）
    const ml = await bridge.modelList();
    if (rev !== readModels) return;
    sepOptions.value = (ml || []).filter((m) => m.kind === 'separate' && m.exists)
      .map((m) => ({ id: m.id, name: m.name, ready: m.sepReady !== false }));
  } catch (e) {
    if (rev !== readModels) return;
    sepOptions.value = [];
  }
  // Revisiting the model manager must not restore a saved mix over unsaved edits.
  if (initialized) {
    adoptPendingVoice();
    if (draftPath.value || inProject.value) return; // Missing model IDs belong to the file and can become available again.
    if (!currentSinger.value?.ready) singerId.value = '';
    if (selectedSepId.value && !sepOptions.value.some(s => s.id === selectedSepId.value))
      selectedSepId.value = null;
    return;
  }
  initialized = true;
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem('fufumidi_cover_opts') || '{}') || {}; }
  catch (e) { console.warn('[cover] invalid preferences'); }
  const restored = restoreCoverModels(saved, singers.value, sepOptions.value);
  singerId.value = restored.singerId;
  selectedSepId.value = restored.selectedSepId;
  try {
    if (saved.outdir && !preVocals.value) outdir.value = saved.outdir;
    if (saved.device) device.value = saved.device;
    if (typeof saved.rvcAssets === 'string') rvcAssets.value = saved.rvcAssets;
    if (saved.mix) {
      for (const key of Object.keys(mix.value)) {
        if (typeof saved.mix[key] === typeof mix.value[key]) mix.value[key] = saved.mix[key];
      }
    }
    if (Number.isFinite(saved.voiceMix) && saved.voiceMix >= 0 && saved.voiceMix <= 1) voiceMix.value = saved.voiceMix;
    if (saved.clarityDb != null) clarityDb.value = saved.clarityDb;
    useProfile(restoreVoiceProfile({ ...DEFAULT_PROFILE, ...saved }) || DEFAULT_PROFILE);
  } catch (e) {}
  adoptPendingVoice();
}

function coverName(path) {
  return String(path).split(/[\\/]/).pop().replace(/\.[^.]+$/, '') + '_翻唱';
}

let deactivated = false;
// Only cancel pending source choices. A conversion or draft save can continue
// while this view is cached and owns its own busy state.
let sourceRequest = null;
function beginSourceRead() {
  draftBusy.value = true;
  sourceRequest = Symbol();
  return sourceRequest;
}
function endSourceRead(request) {
  if (!request || request !== sourceRequest) return;
  sourceRequest = null;
  draftBusy.value = false;
}
async function applyPrefill() {
  const recording=!deactivated&&takeConversion('library-cover');
  if(recording){
    if(running.value || draftBusy.value || importBusy.value)
      return toast(t('当前任务进行中，请稍后重试'),'warn');
    return pickAudio('',false,recording);
  }
  if (running.value || draftBusy.value || importBusy.value || deactivated) return;
  let pre;
  try {
    const key = 'fufumidi_cover_prefill';
    const text = localStorage.getItem(key);
    if (!text) return;
    // Claim this transfer once. Mounted and activated can fire in the same
    // tick, and a later transfer may arrive while the dialog is open.
    localStorage.removeItem(key);
    pre = JSON.parse(text);
  } catch { return; }
  if (!pre?.vocals || !pre.instrumental || pre.vocals === pre.instrumental) return;
  const request = beginSourceRead();
  try {
    if (audio.value && !await app.confirmDialog({
      msg:t('带入分离结果会替换当前翻唱音频和分段，是否继续？'),
    })) return;
    if (sourceRequest !== request) return;
    draftPath.value = '';
    replaceSources({audio:pre.audio || pre.vocals,preVocals:pre.vocals,preInst:pre.instrumental},[],0,[]);
    name.value = coverName(audio.value);
    step.value = 1;
    if (pre.outdir) outdir.value = pre.outdir;
    toast(t('已带入音频处理面板的分离结果，可直接开始翻唱'), 'ok');
  } finally { endSourceRead(request); }
}
function leaveCover() {
  deactivated = true;
  deactivatedForRun.value = true;
  audioOver.value = '';
  endSourceRead(sourceRequest);
}
onDeactivated(leaveCover);
onBeforeUnmount(leaveCover);
onActivated(() => {
  deactivated = false;
  focusSources();
  void applyPrefill();
  if (initialized) void load();
});

function saveOpts() {
  if (missingSeparator.value || selectedSepId.value === null || !currentSinger.value?.ready || !profile.value) return;
  try {
    localStorage.setItem('fufumidi_cover_opts', JSON.stringify({
      outdir: outdir.value, device: device.value, clarityDb: clarityDb.value, mix: mix.value, voiceMix: voiceMix.value,
      singerId: singerId.value, rvcAssets: rvcAssets.value, ...profile.value,
      selectedSepId: selectedSepId.value,
    }));
  } catch (e) {}
}

function snapshotDraft() {
  const draft = coverDraft({
    audio: audio.value, preVocals: preVocals.value, preInst: preInst.value, name: name.value,
    singerId: singerId.value, selectedSepId: selectedSepId.value, previewStart: previewStart.value,
    previewSeconds: previewSeconds.value, voiceMix: voiceMix.value,
    segments: segments.value, clarityDb: clarityDb.value, ...profile.value, ...mix.value,
  });
  if (draft && takes.value.selected) draft.versions = saveVersions(takes.value, selectedOutput.value,
    sourceStamp.value, diskStamp.value, projectChanged.value || !!missingFiles.value.length);
  return draft;
}
function replaceSources(next, rows, start, missing, seconds = 15) {
  // Reset the waveform and permissions before restoring editable data.
  // Restore editable data only after replacing all three source fields.
  resetSource();
  audio.value = next.audio;
  preVocals.value = next.preVocals;
  preInst.value = next.preInst;
  segments.value = rows;
  previewStart.value = start;
  previewSeconds.value = seconds;
  missingFiles.value = missing;
}
async function confirmDiscard() {
  return !draftDirty.value || await app.confirmDialog({
    msg: t('翻唱有未另存的改动。放弃这些改动并继续吗？'),
  });
}
async function closeDraft() {
  if (running.value || draftBusy.value || importBusy.value) return;
  draftBusy.value = true;
  try {
    if (!await confirmDiscard()) return;
    draftPath.value = savedDraft.value = name.value = '';
    takes.value = {};
    replaceSources({audio:'',preVocals:'',preInst:''},[],0,[]);
  } finally { draftBusy.value = false; }
}
function clearStems() {
  replaceSources({audio:audio.value,preVocals:'',preInst:''},segments.value,previewStart.value,
    missingFiles.value.filter(k => k === 'audio'), previewSeconds.value);
}
function applyDraft(next,versions,missing,stamp) {
  initialized = true;
  replaceSources(next,next.segments,next.previewStart,missing,next.previewSeconds);
  voiceMix.value = next.voiceMix ?? 1;
  step.value = missing.length ? 0 : versions ? 3 : next.segments.length ? 2 : 1;
  diskStamp.value = stamp;
  const restored = restoreVersions(versions, next.audio, sourceStamp.value, stamp, !!missing.length);
  takes.value = restored.takes;
  selectedOutput.value = restored.selectedOutput;
  comparingPrevious.value = false;
  authorized.value = false;
  name.value = next.name;
  singerId.value = next.singerId;
  selectedSepId.value = next.selectedSepId;
  useProfile(next);
  clarityDb.value = next.clarityDb;
  mix.value = Object.fromEntries(DRAFT_MIX_KEYS.map(k => [k,next[k]]));
}
async function projectDraft(action) {
  const studio = singerStore.studio;
  if (!studio || singerStore.busy || running.value || importBusy.value || draftBusy.value) return;
  const prior = studio.cover;
  const active = () => studio === singerStore.studio && prior === studio.cover && !singerStore.busy;
  draftBusy.value = true;
  try {
    if (action === 'load') {
      if (!prior || !await confirmDiscard() || !active()) return;
      const {draft,stamp} = await restoreCover(prior,bridge);
      if (!active()) return;
      applyDraft(draft,draft.versions,[],stamp);
      outdir.value = '';
      draftPath.value = '';
      attached.value = prior;
      savedDraft.value = JSON.stringify(snapshotDraft());
      toast(t('已读取工程翻唱，请重新选择输出目录并确认授权。'),'ok');
      return;
    }
    if (action === 'remove') {
      if (prior && await app.confirmDialog({msg:t('从工程移除翻唱方案？不会删除原音频或当前工作副本。')}) && active()) {
        setStudioCover(studio,null);
        toast(t('工程已更改，请保存工程。'),'ok');
      }
      return;
    }
    if (!await app.confirmDialog({msg:t('保存工程时将打包本次翻唱的源音频、分段及历史音频，并替换工程中的旧方案。不会打包模型或授权。')}) || !active()) return;
    if (!await inspectSources() || missingFiles.value.length || !active()) throw Error('Missing input');
    const draft = snapshotDraft();
    if (!draft) return toast(t('翻唱草稿无效'),'warn');
    const snapshot = JSON.stringify(draft);
    const current = await captureCover(draft,bridge);
    if (!active() || JSON.stringify(snapshotDraft()) !== snapshot) return toast(t('工程保存期间内容已变更，请再次保存。'),'warn');
    setStudioCover(studio,current);
    attached.value = studio.cover;
    savedDraft.value = snapshot;
    draftPath.value = '';
    toast(t('工程已更改，请保存工程。'),'ok');
  } catch {
    toast(t('翻唱素材无效或已更改，请重新关联后写入工程。'),'error');
  } finally { draftBusy.value = false; }
}
async function draftAction(open) {
  if (!draftEnabled || running.value || importBusy.value || draftBusy.value) return;
  draftBusy.value = true;
  try {
    if (open && audio.value && !await app.confirmDialog({msg:t('打开草稿会替换当前翻唱设置和分段，是否继续？')})) return;
    const draft = open ? null : snapshotDraft();
    if (!open && !draft) return toast(t('翻唱草稿无效'), 'warn');
    const r = open ? await bridge.coverDraftOpen() : await bridge.coverDraftSave({draft, currentPath:draftPath.value});
    if (r?.canceled) return;
    if (!r?.ok || !r.filePath) return toast(r?.error ? t(r.error) : t('翻唱草稿无效'), 'error');
    if (open) {
      const next = coverDraft(r.draft);
      const missing = r.missing ?? [];
      if (!next || !Array.isArray(missing) || missing.some(k => !['audio','preVocals','preInst'].includes(k)))
        return toast(t('翻唱草稿无效'), 'error');
      const versions = r.draft.versions;
      const inputs = [...new Set([next.audio, next.preVocals, next.preInst].filter(Boolean))];
      const count = versions ? versions.full.length + versions.preview.length : 0;
      if (!await app.confirmDialog({
        title: t('确认草稿素材'),
        msg: t('仅打开可信草稿。读取以下本机素材及其历史版本？') +
          '\n' + inputs.join('\n') + '\n' + t('历史版本数') + ' · ' + count,
      })) return;
      const stamp = await coverStamps(bridge, inputs);
      applyDraft(next,versions,missing,stamp);
    }
    savedDraft.value = JSON.stringify(open ? snapshotDraft() : draft);
    attached.value = null;
    draftPath.value = r.filePath;
    toast(open ? t('翻唱草稿已打开') : t('翻唱草稿已保存'), 'ok');
  } catch (e) {
    toast(t('翻唱草稿无效'), 'error');
  } finally { draftBusy.value = false; }
}
async function linkMissingResult(field) {
  const item = latest.value;
  if (running.value || draftBusy.value || !item?.missing?.includes(field)) return;
  draftBusy.value = true;
  try {
    const picked = await bridge.coverPickAudio();
    if (!picked?.ok || !picked.path) return;
    const probe = await bridge.audioDuration(picked.path);
    if (!probe?.ok || !(probe.seconds > 0) || item !== latest.value ||
        !relinkVersion(takes.value, item, field, picked.path))
      return toast(t('请为成品和干声选择独立的 WAV 音频文件。'), 'warn');
    if (field === 'out') {
      item.info.seconds = probe.seconds;
      selectedOutput.value = history.value[0] === item ? '' : picked.path;
    }
    comparingPrevious.value = false;
    toast(t('已重新关联，请另存翻唱草稿。'), 'ok');
  } catch { toast(t('读取文件失败'), 'error'); }
  finally { draftBusy.value = false; }
}

const audioOver=ref('');
function allowAudioDrop(e,target) {
  const allowed=!busy.value && !deactivated && isFileDrag(e.dataTransfer,true) && (target!=='backing' || !!audio.value);
  if (e.dataTransfer) e.dataTransfer.dropEffect=allowed?'copy':'none';
  if(allowed)watchFileOffer(e,()=>{if(audioOver.value===target)audioOver.value='';});
  audioOver.value=allowed?target:'';
}
function leaveAudioDrop(e,target) {
  if (audioOver.value===target && leftDropZone(e)) audioOver.value='';
}
async function dropAudio(e,target) {
  audioOver.value='';
  if (busy.value || deactivated) return;
  let path;
  try { path=coverDropPath(e.dataTransfer?.files,bridge?.pathForFile); } catch {}
  if (!path) return toast(t('请拖入一个本地音频文件'),'warn');
  if (target==='backing') await pickBacking(path);
  else await pickAudio('',target==='lead',{path});
}
async function pickAudio(field = '', dry = false, recording = null) {
  if (!bridge?.coverPickAudio) return toast(t('请使用桌面版 FuFumidi'), 'warn');
  if (busy.value || deactivated) return;
  const request = beginSourceRead();
  try {
    const r = recording ? {ok:true,path:recording.path} : await bridge.coverPickAudio();
    if (!r?.ok || !r.path || request !== sourceRequest) return;
    const info=await bridge.audioDuration(r.path);
    if(request !== sourceRequest)return;
    if(!info?.ok || !Number.isFinite(info.seconds) || info.seconds<=0) return toast(t('读取文件失败'),'warn');
    if (field) {
      const linked = relinkCoverSource({audio:audio.value,preVocals:preVocals.value,preInst:preInst.value},
        field, r.path, missingFiles.value);
      if (!linked) return toast(t('翻唱草稿无效'), 'warn');
      replaceSources(linked,segments.value,previewStart.value,linked.missing,previewSeconds.value);
      toast(t('重新关联将保留原分段，请核对时长和音色。'), 'info');
      return;
    }
    if (!await confirmDiscard() || request !== sourceRequest) return;
    if (!name.value || name.value === coverName(audio.value)) name.value = coverName(r.path);
    draftPath.value = '';
    replaceSources({audio:r.path,preVocals:'',preInst:''},[],0,[]);
    sourceDuration.value=info.seconds;
    if(recording)step.value=0;
    if (dry) {
      selectedSepId.value = '';
      step.value = 1;
    } else if (!selectedSepId.value || missingSeparator.value) {
      selectedSepId.value = (sepOptions.value.find(m => m.ready) || sepOptions.value[0])?.id || '';
    }
    if (!outdir.value) {
      const dir = String(r.path).replace(/[\\/][^\\/]*$/, '');
      outdir.value = dir + '\\' + (name.value || 'cover');
    }
  } catch { if (request === sourceRequest) toast(t('读取文件失败'),'warn'); }
  finally { endSourceRead(request); }
}

async function useProjectSource() {
  const picked = selection.value;
  if (!picked || deactivated || busy.value || singerStore.busy) return;
  const request = beginSourceRead();
  try {
    if (!await confirmDiscard() || request !== sourceRequest) return;
    const linked = await materializeSelection(bridge, picked);
    if (!linked || request !== sourceRequest) return;
    if (!picked.keys.every(key => projectRows.value.some(row => row.key === key)))
      return toast(t('工程音轨已变化，请重新带入。'), 'warn');
    draftPath.value = savedDraft.value = '';
    replaceSources(linked, [], 0, []);
    linkedKeys.value = picked.keys;
    name.value = coverName(linked.audio);
    if (picked.lead.take || picked.backing) { selectedSepId.value = ''; step.value = 1; }
  } catch (e) { if (request === sourceRequest) toast(t(e?.message || '保存失败'), 'error'); }
  finally { endSourceRead(request); }
}

async function startCover(isPreview = false) {
  if (!canRun.value || deactivated) return;
  draftBusy.value = true;
  let checked;
  try { checked = await inspectSources(); }
  finally { draftBusy.value = false; }
  if (!checked || !canRun.value || deactivated) return toast(t('来源已变化，请重新确认授权。'), 'warn');
  submittedStamp = sourceStamp.value;
  await run(isPreview);
}

async function returnToProject(kind = 'out') {
  if (draftBusy.value || running.value || obsolete.value || takes.value.selected !== 'full' || !result.value?.[kind]) return;
  const chosen = result.value;
  if (chosen.missing?.includes(kind)) return;
  const project = singerStore.renderByTrack;
  draftBusy.value = true;
  try {
    if (bridge.audioDuration) {
      const probe = await bridge.audioDuration(chosen[kind]).catch(() => null);
      if (!probe?.ok || !(probe.seconds > 0)) return toast(t('读取文件失败'), 'error');
    }
    if (!await inspectSources() || obsolete.value || result.value !== chosen || project !== singerStore.renderByTrack)
      return toast(t('来源已变化，此版本已过期。'), 'warn');
    addResultToProject(kind);
  } finally { draftBusy.value = false; }
}

async function pickDir() {
  const r = await bridge.coverPickDir();
  if (r?.ok && !running.value) outdir.value = r.path;
}

async function chooseRvcAssets() {
  const picked = await bridge.coverPickDir('rvcAssets');
  if (!picked?.ok || running.value) return;
  rvcAssets.value = picked.path;
  resetFailure();
  advOpen.value = true;
  saveOpts();
}

async function run(isPreview = false, separateOnly = false) {
  if (separateOnly ? !canSeparate.value : !canRun.value || (isPreview && !preview.value)) return;
  deactivatedForRun.value = false;
  lastAction.value = separateOnly ? 'stems' : isPreview ? 'preview' : 'full';
  const attempt = submission = crypto.randomUUID();
  jobId.value = '';
  canceling.value = false;
  running.value = true; percent.value = 0; stage.value = ''; logs.value = []; error.value = ''; issue.value = '';
  saveOpts();
  const singer = currentSinger.value;
  const payload = {
    requestId: attempt,
    audio: audio.value, outdir: outdir.value, name: name.value || undefined,
    separateOnly,
    singer: separateOnly ? undefined : { kind: 'rvc', id: singer.id, path: singer.dir },
    device: device.value, clarityDb: Number(clarityDb.value) || 0,
    noResume: noResume.value, rvcAssets: !separateOnly && rvcAssets.value || undefined,
    voiceMix: voiceMix.value,
    ...(withBacking.value ? mix.value : {}),
    ...(!separateOnly && segments.value.length ? { segments: segments.value.map(row => ({ ...row })) } : {}),
    ...(isPreview ? { previewStart: Number(previewStart.value), previewSeconds: previewSeconds.value } : {}),
    vocals: preVocals.value || undefined, instrumental: preInst.value || undefined,
    sepMode: selectedSepId.value ? undefined : 'off',
    sepModel: selectedSepId.value ? { id: selectedSepId.value } : undefined,
    transpose: pitchEnabled.value ? Number(transpose.value) || 0 : 0,
    f0Method: f0Method.value,
    indexRate: usesIndex.value ? Number(indexRate.value) : 0,
    rmsMixRate: Number(rmsMixRate.value),
    protect: Number(protect.value),
    chunkSec: Number(chunkSec.value) || 60,
  };
  try {
    const r = await bridge.coverRun(payload);
    if (submission !== attempt || !running.value) return;
    if (r?.ok && r.id) jobId.value = r.id;
    if (!r?.ok || !r.id) { running.value = false; stage.value = t('启动失败'); error.value = (r && r.error) || stage.value; toast(errorText.value, 'error'); }
  } catch (e) {
    if (submission !== attempt || !running.value) return;
    running.value = false; error.value = String(e && e.message || e); toast(error.value, 'error');
  }
}

async function cancel() {
  const id = jobId.value;
  if (!id || canceling.value || !running.value) return;
  canceling.value = true;
  try {
    const reply = await bridge.coverCancel(id);
    if (reply?.canceled) return;
  } catch (e) { /* report below if the job is still active */ }
  if (jobId.value === id && running.value) {
    canceling.value = false;
    toast(t('取消失败，请重试'), 'warn');
  }
}

function openPath(p) { try { bridge.coverOpen(p); } catch (e) {} }
function addResultToProject(kind = 'out') {
  if (takes.value.selected !== 'full' || result.value?.info?.preview_start != null) return;
  if (result.value?.missing?.includes(kind)) return;
  const out = result.value?.[kind];
  if (!out) return;
  queueProjectImport({
    kind: 'audio', path: String(out),
    fileName: String(out).split(/[\\/]/).pop() || 'cover.wav',
    durationMs: Math.round((Number(result.value?.info?.seconds) || 0) * 1000),
  });
  app.setView('singer');
  toast(t('已发送到调教工程'), 'ok');
}

/** 没有模型时给一条能走的路：直接去模型管理的翻唱模型页 */
function gotoModels() {
  try { router.push({ path: '/resources', query: { tab: 'model', m: 'rvc' } }); } catch (e) {}
}

/* ---- 直接导入 RVC 模型：不用跳去模型管理页 ----
   语义与 RvcModelPanel 完全一致（登记引用 / 逐个文件 / zip），导入后刷新本页的音色下拉。 */
const importBusy = ref(false);
useUpdateGuard(() => running.value || importBusy.value || draftBusy.value
  ? 'WORK_ACTIVE' : draftDirty.value ? 'UNSAVED' : null);

async function importRvcFolder() {
  if (importBusy.value) return;
  if (!bridge || !bridge.rvcPickFolder) return toast(t('请使用桌面版 FuFumidi'), 'warn');
  const picked = await bridge.rvcPickFolder();
  if (!picked || picked.canceled) return;
  importBusy.value = true;
  try {
    const r = await bridge.rvcImportFolder(picked.dir, {}).catch((e) => ({ ok: false, error: String(e && e.message || e) }));
    if (r && r.ok) { await selectImported(r.model); }
    else toast((r && r.error) || t('失败'), 'warn');
  } finally { importBusy.value = false; }
}

async function importRvcFiles() {
  if (importBusy.value) return;
  if (!bridge || !bridge.rvcPickFiles) return toast(t('请使用桌面版 FuFumidi'), 'warn');
  const picked = await bridge.rvcPickFiles();
  if (!picked || picked.canceled || !picked.files) return;
  const weights = picked.files.filter(p => /\.pth?$/i.test(p));
  const indexes = picked.files.filter(p => /\.index$/i.test(p));
  if (weights.length !== 1 || indexes.length > 1) return toast(t('请选择一份 .pth 或 .pt 权重，最多搭配一份 .index 索引。'), 'warn');
  const files = { model: weights[0], index: indexes[0] };
  importBusy.value = true;
  try {
    const r = await bridge.rvcImportFiles(files, { name: String(files.model).replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '') })
      .catch((e) => ({ ok: false, error: String(e && e.message || e) }));
    if (r && r.ok) { await selectImported(r.model); }
    else toast((r && r.error) || t('失败'), 'warn');
  } finally { importBusy.value = false; }
}

async function importRvcZip() {
  if (importBusy.value) return;
  if (!bridge || !bridge.rvcPickZip) return toast(t('请使用桌面版 FuFumidi'), 'warn');
  const picked = await bridge.rvcPickZip();
  if (!picked || picked.canceled) return;
  importBusy.value = true;
  try {
    const r = await bridge.rvcImportZip(picked.path, {}).catch((e) => ({ ok: false, error: String(e && e.message || e) }));
    if (r && r.ok) { await selectImported(r.model); }
    else toast((r && r.error) || t('失败'), 'warn');
  } finally { importBusy.value = false; }
}

const timeline = ref(null);
const parts = ref(null);
const refs = ref(null);
const suggestions = ref([]);
const steps = computed(() => [t('导入与分离'),t('选声试唱'),t('分句修整'),t('混音导出')]);
const busy = computed(() => running.value || importBusy.value || draftBusy.value);
watch(busy,()=>{audioOver.value='';});
const canSeparate = computed(() => !busy.value && !!audio.value && !!outdir.value && !preVocals.value &&
  !projectChanged.value && !missingFiles.value.length && !!selectedSepId.value && !missingSeparator.value);
const canPreview = computed(() => !!preview.value && (!segments.value.length ||
  segments.value.some(r => r.end > previewStart.value && r.start < preview.value.end)));
const canRetry = computed(() => lastAction.value === 'stems' ? canSeparate.value :
  canRun.value && (lastAction.value !== 'preview' || canPreview.value));
const phrase = computed(() => preview.value?.known && !missingSource.value ?
  {start:previewStart.value,end:preview.value.end} : null);
const referenceClip = computed(() => {
  const path = preVocals.value || (!selectedSepId.value && audio.value);
  return path && phrase.value ? {path,...phrase.value} : null;
});
async function tryPhrase(range) {
  if (!canRun.value || busy.value) return;
  timeline.value?.mark(range);
  if (canPreview.value) await startCover(true);
}
const elapsed = ref('');
const taskType = computed(() => lastAction.value === 'stems' ? t('人声分离') :
  lastAction.value === 'preview' ? t('试唱') : t('翻唱并导出'));
watch(running, (active, _, onCleanup) => {
  if (!active) return;
  const started = performance.now();
  function refresh() {
    const seconds = Math.floor((performance.now()-started)/1000);
    elapsed.value = Math.floor(seconds/60) + ':' + String(seconds%60).padStart(2,'0');
  }
  refresh();
  const timer = setInterval(refresh,1000);
  onCleanup(() => clearInterval(timer));
}, {flush:'sync'});
const currentVoice = computed(() => JSON.stringify([singerId.value,profile.value,selectedSepId.value,rvcAssets.value]));
const currentMix = computed(() => JSON.stringify([mix.value,voiceMix.value,clarityDb.value]));
const changes = computed(() => changedRegions(currentVoice.value,segments.value,currentMix.value,
  obsolete.value ? null : result.value?.setup));
const outputFiles = computed(() => {
  const item = result.value;
  if (!item) return [];
  return [
    {id:'out',name:item.instrumental ? t('混音') : t('干声')},
    {id:'dry',name:t('干声')}, {id:'instrumental',name:t('伴奏')},
    {id:'vocals',name:t('原始人声')}, {id:'readme',name:t('说明')},
  ].filter(f => item[f.id] && (f.id !== 'dry' || item.out !== item.dry));
});
const pending = computed(() => {
  if (!audio.value) return t('请选择音频');
  if (missingFiles.value.length) return t('源文件缺失，请重新关联后再生成。');
  if (projectChanged.value) return t('工程音轨已变化，请重新带入。');
  if (!outdir.value) return t('请选择输出目录');
  if (missingSeparator.value) return t('请选择分离模型');
  if (!currentSinger.value?.ready) return t('请选择可用音色');
  if (segmentError.value) return segmentError.value;
  if (!profile.value) return t('请检查音色参数');
  if (changes.value.base) return t('音色或分段已修改');
  if (changes.value.mix) return t('混音已修改');
  return '';
});
watch(running, started => {
  if (!started) return;
  submittedSetup = {
    voice:currentVoice.value, mix:currentMix.value,
    rows:segments.value.map(r => JSON.stringify(r)),
  };
  refs.value?.stop();
  timeline.value?.pause();
}, {flush:'sync'});
watch(sourceVersion, () => { suggestions.value = []; });
async function selectImported(model) {
  toast(t('已导入') + ' · ' + model?.name, 'ok');
  await load();
  if (!singers.value.some(s => s.ready && s.id === model?.id)) return;
  singerId.value = model.id;
  step.value = 1;
}
function baseName(file) { return String(file || '').replaceAll('\\','/').split('/').pop(); }
function voicePicked() {
  resetFailure();
  if (audio.value && !segments.value.length) step.value = 1;
  saveOpts();
}
function reveal(file) {
  if (file) openPath(String(file).slice(0,-baseName(file).length));
}
function rangeSelected({start,end}) {
  if (busy.value) return;
  previewStart.value = start;
  previewSeconds.value = end > start ? Math.min(15, Math.round((end-start)*100)/100) : 15;
}
function setRange() {
  if (preview.value && sourceDuration.value) timeline.value?.mark({start:previewStart.value,end:preview.value.end});
}
function assign(range) {
  if (busy.value || !parts.value) return;
  if (!currentSinger.value?.ready) {
    toast(t('请先选择音色'),'warn');
    step.value = 1;
    return;
  }
  step.value = 2;
  parts.value.assign(range);
}
function pair(vocals,backing) {
  const keys = linkedKeys.value;
  replaceSources({audio:audio.value, preVocals:vocals, preInst:backing},
    segments.value, previewStart.value, [], previewSeconds.value);
  linkedKeys.value = keys;
  selectedSepId.value = '';
  step.value = 1;
}
async function pickBacking(dropped='') {
  if (!audio.value || busy.value || deactivated) return;
  const origin=audio.value;
  const request = beginSourceRead();
  try {
    const r = dropped?{ok:true,path:dropped}:await bridge.coverPickAudio();
    if (!r?.ok || !r.path || request !== sourceRequest) return;
    if (r.path.toLowerCase() === audio.value.toLowerCase()) return toast(t('请为伴奏选择另一份音频'),'warn');
    const info = await bridge.audioDuration(r.path);
    if (request !== sourceRequest) return;
    if (!info?.ok || !(info.seconds > 0)) return toast(t('读取文件失败'),'error');
    if (sourceDuration.value && Math.abs(sourceDuration.value - info.seconds) > .25 &&
        !await app.confirmDialog({msg:t('伴奏和人声长度不同，仍要从头对齐吗？')})) return;
    if (request === sourceRequest && audio.value===origin) pair(origin,r.path);
  } catch { if (request === sourceRequest) toast(t('读取文件失败'),'error'); }
  finally { endSourceRead(request); }
}
async function startSeparate() {
  if (!canSeparate.value || deactivated) return;
  draftBusy.value = true;
  let checked;
  try { checked = await inspectSources(); }
  finally { draftBusy.value = false; }
  if (!checked || !canSeparate.value || deactivated) return;
  submittedStamp = sourceStamp.value;
  await run(false,true);
}
function attachStems(res) {
  if (sourceStamp.value !== submittedStamp || projectChanged.value || !res.vocals || !res.instrumental) {
    error.value = t('来源已变化，此版本已过期。');
    return;
  }
  const log = logs.value;
  pair(res.vocals,res.instrumental);
  logs.value = log;
  percent.value = 100;
  stage.value = t('分离完成');
  toast(stage.value,'ok');
}
function retry() {
  return lastAction.value === 'stems' ? startSeparate() : startCover(lastAction.value === 'preview');
}
function selectKey(value) {
  transpose.value = value;
  saveOpts();
}

watch([running,draftBusy,importBusy], () => { void applyPrefill(); });
onMounted(() => {
  applyPrefill();
  load();
  if (bridge && bridge.onCoverProgress) {
    off = bridge.onCoverProgress((p) => {
      if (!running.value || !acceptsCoverProgress(p, submission, jobId.value)) return;
      if (!jobId.value) jobId.value = p.id;
      if (p.log) { logs.value.push(p.log); if (logs.value.length > 300) logs.value.shift(); }
      if (typeof p.percent === 'number' && p.percent >= 0) percent.value = p.percent;
      if (p.text) stage.value = p.text;
      if (p.done) {
        running.value = canceling.value = false;
        if (!p.aborted && p.ok && p.result?.stage === 'analyze') {
          attachStems(p.result);
        } else if (!p.aborted && p.ok && p.result?.out) {
          const next = { ...p.result, sourceStamp: submittedStamp, setup: submittedSetup };
          if (!deactivatedForRun.value) step.value = next.info?.preview_start != null ? 2 : 3;
          selectedOutput.value = '';
          takes.value = updateTakes(takes.value, next);
          percent.value = 100;
          stage.value = t('完成');
          toast(next.info?.preview_start != null ? t('试听片段已生成') : t('翻唱完成'), 'ok');
        } else if (p.aborted) {
          stage.value = t('已取消');
        } else {
          stage.value = t('失败');
          issue.value = p.issue || '';
          error.value = p.error || t('失败');
          toast(errorText.value, 'error');
        }
      }
    });
  }
});
onBeforeUnmount(() => { if (off) { try { off(); } catch (e) {} off = null; } });
</script>

<template>
  <div class="page cv-wrap" :inert="draftBusy" :aria-busy="busy">
    <div v-if="!isDesktop" class="card">{{t('请使用桌面版 FuFumidi')}}</div>
    <template v-else>
      <header class="cv-head">
        <nav class="cv-nav" :aria-label="t('翻唱')" @keydown="focusMenuButton">
          <button v-for="(label,i) in steps" :key="i" :aria-current="step===i?'step':undefined" :title="label"
            :data-cover-step="i" @click="step=i; assetsOpen=!audio && i===0">
            <b>{{i+1}}</b><span>{{label}}</span>
          </button>
        </nav>
        <button type="button" class="btn sm cv-panel-switch" data-guide="cover-assets-toggle"
          aria-controls="cover-assets" :aria-expanded="assetsOpen" @click="assetsOpen=!assetsOpen">
          <Icon :name="assetsOpen?'sliders':'audioFile'" :size="13"/>{{assetsOpen?t('参数'):t('音频素材')}}
        </button>
        <div v-if="draftEnabled" class="cv-row cv-draft" :inert="busy">
          <span class="cv-ellipsis small" :title="draftPath || name">{{draftDirty?'● ':''}}{{baseName(draftPath) || name}}</span>
            <button class="btn sm" data-guide="cover-draft-open" :aria-label="t('打开草稿')" :title="t('打开草稿')" :disabled="importBusy" @click="draftAction(true)">
              <Icon name="folder" :size="13" /><span>{{ t('打开草稿') }}</span>
            </button>
            <button class="btn sm" data-guide="cover-draft-save" :aria-label="t('另存草稿')" :title="t('另存草稿')" :disabled="!audio || importBusy" @click="draftAction(false)">
              <Icon name="save" :size="13" /><span>{{ t('另存草稿') }}</span>
            </button>
          <button v-if="audio" class="btn sm ghost" data-guide="cover-draft-close"
            :title="t('关闭草稿')" :aria-label="t('关闭草稿')" @click="closeDraft"><Icon name="close" :size="14"/></button>
        </div>
      </header>

      <div class="cv-grid" :class="{ 'assets-open': assetsOpen }">
        <aside id="cover-assets" class="cv-rail cv-assets" :inert="busy">
          <section>
            <div class="cv-title"><Icon name="audioFile" :size="15"/>{{t('音频素材')}}</div>
            <div class="cv-pair">
              <button class="btn" data-guide="cover-pick-audio" @click="pickAudio()" :disabled="busy"
                :class="{'drop-ready':audioOver==='source'}" :title="t('拖入音频 / 点击选择')"
                @dragover.prevent.stop="allowAudioDrop($event,'source')" @dragleave="leaveAudioDrop($event,'source')"
                @drop.prevent.stop="dropAudio($event,'source')">{{t('导入整曲')}}</button>
              <button class="btn" data-guide="cover-pick-lead" @click="pickAudio('',true)" :disabled="busy"
                :class="{'drop-ready':audioOver==='lead'}" :title="t('拖入音频 / 点击选择')"
                @dragover.prevent.stop="allowAudioDrop($event,'lead')" @dragleave="leaveAudioDrop($event,'lead')"
                @drop.prevent.stop="dropAudio($event,'lead')">{{t('已有干声')}}</button>
            </div>
            <div v-if="audio" class="file-list">
              <button v-for="item in sourceFields" :key="item.id" class="file-row" :class="{missing:missingFiles.includes(item.id)}"
                :data-relink="item.id" :title="item.label+' · '+item.file" @click="pickAudio(item.id)">
                <Icon :name="item.id==='preInst'?'music':item.id==='preVocals'?'mic':'audioFile'" :size="14"/>
                <span class="cv-ellipsis">{{baseName(item.file)}}</span>
                <Icon name="refresh" :size="12"/>
              </button>
            </div>
            <small v-else class="muted">WAV · FLAC · MP3 · M4A · OGG</small>
          <div v-if="missingFiles.length" class="cv-err" role="alert">{{ t('源文件缺失，请重新关联后再生成。') }}</div>
            <button v-if="audio && !preInst && !missingFiles.length" class="btn sm" data-cover-pick-backing @click="pickBacking()" :disabled="busy"
              :class="{'drop-ready':audioOver==='backing'}" :title="t('拖入音频 / 点击选择')"
              @dragover.prevent.stop="allowAudioDrop($event,'backing')" @dragleave="leaveAudioDrop($event,'backing')"
              @drop.prevent.stop="dropAudio($event,'backing')">
              <Icon name="plus" :size="13"/>{{t('配对伴奏')}}
            </button>
            <button v-if="preInst" class="btn sm ghost" @click="clearStems">{{t('取消配对')}}</button>
          </section>
          <section>
            <div class="cv-title"><Icon name="mic" :size="15"/>{{t('角色音色')}} <small>RVC</small>
              <button class="btn sm ghost" :aria-label="t('刷新模型列表')" @click="load()"><Icon name="refresh" :size="13"/></button>
            </div>
            <VoicePicker :singers="singers" v-model="singerId" @picked="voicePicked"/>
            <div class="cv-row">
              <button class="btn sm" @click="gotoModels"><Icon name="download" :size="13" />{{t('下载 RVC 音色')}}</button>
              <button class="btn sm ghost" @click="router.push({ path: '/resources', query: { tab: 'model', m: 'gpt' } })">{{t('GPT-SoVITS 语音')}}</button>
            </div>
            <details :open="!singers.length">
              <summary>{{t('导入模型')}}</summary>
              <div class="cv-row">
          <button class="btn sm" :disabled="importBusy" @click="importRvcFolder"><Icon name="folder" :size="13" /> {{ t('文件夹') }}</button>
          <button class="btn sm" :disabled="importBusy" @click="importRvcFiles"><Icon name="import" :size="13" /> {{ t('文件') }}</button>
          <button class="btn sm" :disabled="importBusy" @click="importRvcZip"><Icon name="box" :size="13" /> {{ t('ZIP') }}</button>
              </div>
            </details>
            <RoleReferences v-if="currentSinger?.ready" ref="refs" :singer-id="singerId" :busy="busy" :clip="referenceClip"
              @listen="timeline?.pause()" />
          </section>
          <details v-if="singerStore.studio || projectRows.length || linkedKeys.length || singerStore.tracks.some(restrictedVoiceSource)">
            <summary>{{t('工程来源')}}</summary>
        <p class="muted small" v-if="singerStore.tracks.some(restrictedVoiceSource)">{{ t('Ria 声库不允许将合成结果用于变声，已从工程来源排除。') }}</p>
        <div v-if="projectRows.length || linkedKeys.length" class="cv-project">
          <div class="cv-row">
            <label class="cv-field">{{ t('工程来源') }}
              <select class="text-input" v-model="leadId" @change="backingId = ''">
                <option value="">{{ t('选择音频或已渲染声部') }}</option>
                <option v-for="row in projectRows" :key="row.id" :value="row.id">
                  {{ row.name }} · {{ row.role === 'voice' ? t('已渲染声部') : row.role === 'backing' ? t('伴奏轨') : t('音频轨') }}
                </option>
              </select>
            </label>
            <label v-if="leadId" class="cv-field">{{ t('配对伴奏') }}
              <select class="text-input" v-model="backingId">
                <option value="">{{ t('不配对') }}</option>
                <option v-for="row in projectRows.filter(r => r.path && r.id !== leadId)" :key="row.id" :value="row.id">{{ row.name }}</option>
              </select>
            </label>
            <button class="btn sm" data-guide="cover-project-source" :disabled="!selection || importBusy || singerStore.busy" @click="useProjectSource">
              {{ selection?.lead.clip || selection?.backing?.clip ? t('另存对齐的音轨并带入') : selection?.lead.take ? t('另存声部 WAV 并带入') : t('带入工程音轨') }}
            </button>
          </div>
          <div v-if="projectChanged" class="cv-err" role="alert">{{ t('工程音轨已变化，请重新带入。') }}</div>
        </div>
            <div class="cv-row" v-if="draftEnabled">
            <template v-if="singerStore.studio">
              <button class="btn sm" data-guide="cover-embed" :disabled="!audio || importBusy || draftBusy || singerStore.busy" @click="projectDraft('put')">
                <Icon name="save" :size="13" /> {{ t('写入当前工程') }}
              </button>
              <button v-if="singerStore.studio.cover" class="btn sm" data-guide="cover-restore" :disabled="importBusy || draftBusy || singerStore.busy" @click="projectDraft('load')">
                <Icon name="folder" :size="13" /> {{ t('读取工程翻唱') }}
              </button>
              <button v-if="singerStore.studio.cover" class="btn sm ghost" :disabled="importBusy || draftBusy || singerStore.busy" @click="projectDraft('remove')">{{ t('移出工程') }}</button>
            </template>
            </div>
          </details>
          <section>
            <div class="cv-title"><Icon name="folder" :size="15"/>{{t('输出目录')}}</div>
            <button class="btn sm cv-path" :title="outdir" @click="pickDir">
              <span class="cv-ellipsis">{{outdir || t('请选择输出目录')}}</span>
            </button>
            <input class="text-input" v-model="name" :placeholder="t('成品文件名')" :aria-label="t('成品文件名')" />
          </section>
        </aside>

        <main class="cv-center">
          <div class="cv-versions" v-if="latest">
            <span v-if="!takes.full || !takes.preview" class="small">{{takes.selected==='full'?t('整曲'):t('试听片段')}}</span>
        <div v-if="takes.full && takes.preview" class="cv-row choice-row" role="group" :aria-label="t('切换结果')">
          <span class="cv-label">{{ t('生成版本') }}</span>
          <button v-for="key in ['full', 'preview']" :key="key" class="btn sm"
            :aria-pressed="takes.selected === key"
            @click="selectedOutput = ''; takes.selected = key">
            {{ key === 'full' ? t('整曲') : t('试听片段') }}
          </button>
        </div>
        <label v-if="history.length > 1" class="cv-row">
          <span class="cv-label">{{ t('历史版本') }}</span>
          <select class="text-input" v-model="selectedOutput">
            <option v-for="(item, i) in history" :key="item.out" :value="i ? item.out : ''">
              {{ item.missing?.length ? t('需重新关联') : '' }} #{{ history.length - i }} · {{ item.out.split(/[\\/]/).pop() }}
            </option>
          </select>
        </label>
            <span class="cv-ellipsis muted small" v-if="history.length===1" :title="latest.out">{{baseName(latest.out)}}</span>
            <button class="btn sm" data-cover-output :title="result.out"
              :disabled="result.missing?.includes('out')" @click="reveal(result.out)">
              <Icon name="folder" :size="14"/>{{t('打开文件夹')}}
            </button>
          </div>
          <CoverCompare ref="timeline" follow-position :key="sourceVersion" :result="comparison" :previous="previous"
            :recording="missingFiles.includes('audio') ? '' : audio" :lead="missingSource ? '' : preVocals"
            :backing="missingFiles.includes('preInst') ? '' : preInst" :duration="sourceDuration"
            :initial="previewStart" :phrase="step===1 || step===2 || step===3 && result?.out ? phrase : null" :busy="busy" :obsolete="obsolete" :segments="segments"
            :proposals="step===2?suggestions:[]" :changed="changes.changed"
            @pick="pickAudio()" @range="rangeSelected" @assign="assign" @duration="sourceDuration=$event"
            @playing="v=>{if(v)refs?.stop()}" @compare-previous="comparingPrevious=$event">
            <template #reference>
              <button v-if="refs?.selected" class="btn sm cv-ref" :disabled="busy" :aria-pressed="refs.playingActive"
                :title="refs.selected.path" @click="refs.listen()">
                <Icon :name="refs.playingActive?'pause':'play'" :size="12"/>
                <span class="cv-ellipsis">{{t('参考')}} · {{refs.selected.label}}</span>
              </button>
            </template>
          </CoverCompare>
        </main>

        <aside class="cv-rail cv-inspector">
          <section v-if="step===1 || step===3" :inert="busy">
            <div class="cv-title"><Icon name="fx" :size="15"/>{{t('人声方案')}}</div>
            <div class="cv-row choice-row">
              <button class="btn sm" data-vocal-style="natural" :aria-pressed="styleChoice==='natural'"
                @click="setStyle('natural')">{{t('自然动态')}}</button>
              <button class="btn sm" data-vocal-style="clear" :aria-pressed="styleChoice==='clear'"
                @click="setStyle('clear')">{{t('清晰靠前')}}</button>
              <button v-if="styleUndo" data-vocal-style="undo" class="btn sm ghost"
                @click="setStyle(null)">{{t('撤销方案')}}</button>
            </div>
            <div class="cv-faders">
              <label :title="t('同步抑制过强齿音，0% 保留模型动态')">{{t('跟随原声动态')}} <b>{{dynamics}}%</b>
                <NumSlider v-model="dynamics" :min="0" :max="100" :step="1" @change="saveOpts" :default-value="75" :aria-label="t('跟随原声动态')" no-input />
              </label>
            </div>
          </section>
          <div v-if="step===0" class="cv-group" :inert="busy">
            <div class="cv-title"><Icon name="splitAudio" :size="15"/>{{t('人声分离')}}</div>
            <template v-if="!preVocals || !preInst">
          <select class="text-input" v-model="selectedSepId" :aria-label="t('人声分离')" @change="saveOpts">
            <option v-if="missingSeparator" disabled :value="selectedSepId">{{ t('原分离模型不可用，请重新选择') }}</option>
            <option value="">{{ t('不分离') }}</option>
            <option v-for="m in sepOptions" :key="m.id" :value="m.id">{{ m.name }}<template v-if="m.ready === false">（{{ t('加速未就绪，将用 CPU') }}）</template></option>
          </select>
              <button class="btn sm" v-if="!sepOptions.length || missingSeparator"
                @click="router.push({path:'/resources',query:{tab:'model',m:'separate'}})">{{t('管理分离模型')}}</button>
              <button v-if="selectedSepId" class="btn primary" :disabled="!canSeparate" @click="startSeparate">
                <Icon name="splitAudio" :size="15"/>{{t('分离人声与伴奏')}}
              </button>
            </template>
            <div v-else class="file-list">
              <span class="muted small">{{t('复用分离结果')}}</span>
              <button v-for="file in [preVocals,preInst]" :key="file" class="file-row"
                :title="file" @click="reveal(file)"><Icon name="folder" :size="14"/><span class="cv-ellipsis">{{baseName(file)}}</span></button>
            </div>
            <button class="btn" :disabled="!audio || missingSeparator || !!missingFiles.length" @click="step=1">{{steps[1]}} →</button>
          </div>

          <div v-if="step===1" class="cv-group" :inert="busy">
            <div class="cv-title"><Icon name="mic" :size="15"/>{{t('音域与移调')}}</div>
            <span v-if="!pitchEnabled" class="muted small">{{t('此音色无音高控制')}}</span>
            <div v-else class="cv-row choice-row">
              <button v-for="n in [-12,0,12]" :key="n" class="btn sm" :aria-pressed="transpose===n" @click="selectKey(n)">
                {{n===0?t('原调'):n===-12?t('低八度'):t('高八度')}}
              </button>
            </div>
            <div v-if="pitchEnabled" class="cv-faders">
              <label>{{t('变调（半音）')}} <b>{{transpose>0?'+':''}}{{transpose}}</b>
                <NumSlider v-model="transpose" :min="-24" :max="24" :step="1" @change="saveOpts" :default-value="0" :aria-label="t('变调（半音）')" no-input />
              </label>
            </div>
            <div class="cv-pair">
          <label v-if="usesPitch" class="cv-field">
            <span class="cv-label">{{ t('f0 算法') }}</span>
            <select class="text-input" v-model="f0Method" style="max-width:120px" @change="saveOpts">
              <option value="rmvpe">RMVPE</option>
              <option value="pm">PM</option>
            </select>
          </label>
          <label v-if="usesIndex" class="cv-field">
            <span class="cv-label">{{ t('index 检索') }}</span>
            <input class="text-input cv-num" type="number" v-model.number="indexRate" step="0.05" min="0" max="1" @change="saveOpts" />
          </label>
        </div>
        <div class="cv-adv">
          <button class="btn sm ghost" @click="advOpen = !advOpen">{{ t('高级') }} {{ advOpen ? '▲' : '▼' }}</button>
          <div v-if="advOpen" class="cv-adv-grid" @change="saveOpts">
            <label v-if="retrievalProtection" class="cv-field" :title="t('数值越小，清辅音保护越强')"><span>{{ t('清辅音保护') }}</span><input class="text-input cv-num" type="number" v-model.number="protect" step="0.01" min="0" max="0.5" /></label>
            <label class="cv-field"><span>{{ t('分块秒数') }}</span><input class="text-input cv-num" type="number" v-model.number="chunkSec" step="1" min="5" max="600" /></label>
          </div>
        </div>
        <div class="cv-row" v-if="advOpen || rvcAssets">
          <button class="btn sm" :disabled="running" @click="chooseRvcAssets">
            <Icon name="folder" :size="13" /> {{ t('推理资源目录') }}
          </button>
          <span v-if="rvcAssets" class="muted small cv-ellipsis" :title="rvcAssets">{{ rvcAssets }}</span>
          <button v-if="rvcAssets" class="btn sm ghost" :disabled="running"
            @click="rvcAssets = ''; resetFailure(); saveOpts()">{{ t('恢复自动查找') }}</button>
          <span v-else class="muted small">{{ t('自动查找音色和推理包中的资源') }}</span>
            </div>
        <div class="cv-row" v-if="singerId">
          <span class="cv-label">{{ t('当前音色预设') }}</span>
          <button class="btn sm" :disabled="!profile || running" @click="storeProfile()">{{ storedProfile ? t('更新预设') : t('保存预设') }}</button>
          <button class="btn sm" :disabled="!storedProfile || running" @click="useProfile(storedProfile); saveOpts()">{{ t('应用预设') }}</button>
          <button class="btn sm ghost" :disabled="!storedProfile || running" @click="storeProfile(true)">{{ t('清除预设') }}</button>
          <button class="btn sm ghost" :disabled="running" @click="useProfile(DEFAULT_PROFILE); saveOpts()">{{ t('恢复默认参数') }}</button>
        </div>
        <div v-if="!profile" role="alert" class="cv-err">{{ t('请检查音色参数，变调为正负 24 以内的整数，分块为 5 至 600 秒。') }}</div>
          </div>

          <div v-show="step===2" class="cv-group">
            <CoverSegments v-if="audio" ref="parts" :key="sourceVersion" v-model="segments" :file-draft="!!draftPath || inProject"
              :audio="missingSource ? '' : (preVocals || audio)" :singers="singers" :model="singerId"
              :transpose="pitchEnabled ? Number(transpose) : 0" :disabled="busy" :changed="changes.changed"
              @duration="sourceDuration=$event" @preview="timeline?.mark($event)" :can-render="canRun" @render="tryPhrase" @suggestions="suggestions=$event" />
            <span v-else class="muted small">{{t('请选择音频')}}</span>
            <small v-if="segments.length" class="muted">{{t('分段之外保留原唱')}}</small>
            <small v-else-if="audio" class="muted">{{t('在波形上拖选乐句')}}</small>
          </div>

          <div v-if="step===3" class="cv-group" :inert="busy">
            <div class="cv-title"><Icon name="fx" :size="15"/>{{t('人声混音')}}</div>
        <div v-if="withBacking" class="cv-mixer" :inert="running" @change="saveOpts">
          <div class="cv-row">
            <button class="btn sm" @click="mixPreset(0, false)">{{ t('无混响') }}</button>
            <button class="btn sm" @click="mixPreset(0.09, false)">{{ t('自然人声') }}</button>
            <button class="btn sm" @click="mixPreset(0.22, true)">{{ t('舞台空间') }}</button>
          </div>
          <div class="cv-faders">
            <label>{{ t('混响比例') }} <b>{{ Math.round(mix.reverbWet * 100) }}%</b>
              <NumSlider v-model="mix.reverbWet" :min="0" :max="0.6" :step="0.01" :default-value="0.09" :aria-label="t('混响比例')" no-input /></label>
            <label>{{ t('伴奏增益') }} <b>{{ mix.backingDb }} dB</b>
              <NumSlider v-model="mix.backingDb" :min="-24" :max="12" :step="0.5" :default-value="0" :aria-label="t('伴奏增益')" no-input /></label>
            <label>{{ t('人声声像') }} <b>{{ mix.vocalPan < 0 ? 'L' : mix.vocalPan > 0 ? 'R' : 'C' }} {{ Math.round(Math.abs(mix.vocalPan) * 100) }}</b>
              <NumSlider v-model="mix.vocalPan" :min="-1" :max="1" :step="0.01" :default-value="0" :aria-label="t('人声声像')" no-input /></label>
            <label>{{ t('人声压缩混合比例') }} <b>{{ Math.round(mix.compression * 100) }}%</b>
              <NumSlider v-model="mix.compression" :min="0" :max="1" :step="0.05" :default-value="1" :aria-label="t('人声压缩混合比例')" no-input /></label>
            <label>{{ t('采样峰值上限') }} <b>{{ mix.ceilingDb }} dBFS</b>
              <NumSlider v-model="mix.ceilingDb" :min="-12" :max="-0.5" :step="0.5" :default-value="-1" :aria-label="t('采样峰值上限')" no-input /></label>
            <label class="cv-check"><input v-model="mix.autoLevel" type="checkbox" /> {{ t('自动提升输出电平（最多 12 dB）') }}</label>
            <label class="cv-check"><input v-model="mix.doubling" type="checkbox" /> {{ t('人声加厚') }}</label>
          </div>
        </div>
            <div v-else-if="audio" class="cv-row">
              <button class="btn sm" :disabled="busy" @click="pickBacking()">{{t('配对伴奏')}}</button>
              <span class="muted small">{{t('仅导出干声')}}</span>
            </div>
            <div v-if="withBacking" class="cv-row">
          <label class="cv-field">
            <span class="cv-label">{{ t('清晰度') }}</span>
            <select class="text-input" v-model.number="clarityDb" style="max-width:100px" @change="saveOpts">
              <option :value="0">{{ t('关') }}</option>
              <option :value="1.5">+1.5 dB</option>
              <option :value="2">+2 dB</option>
              <option :value="2.5">+2.5 dB</option>
              <option :value="3">+3 dB</option>
            </select>
          </label>
        </div>
          </div>

          <section v-if="step===1 || step===3" class="cv-faders" :inert="busy">
            <label>{{t('变声比例')}} <b>{{Math.round(voiceMix*100)}}%</b>
              <NumSlider v-model="voiceMix" :min="0" :max="1" :step=".01" @change="saveOpts" :default-value="1" :aria-label="t('变声比例')" no-input />
            </label>
          </section>
          <section v-if="step===1 || step===2" :inert="busy">
            <div class="cv-pair">
              <label class="cv-field">{{t('试听起点（秒）')}}
                <input v-model.number="previewStart" @change="setRange" type="number" min="0" max="86400" step=".01" class="text-input"/>
              </label>
              <label class="cv-field">{{t('试听时长（秒）')}}
                <input v-model.number="previewSeconds" @change="setRange" type="number" min=".1" max="15" step=".01" class="text-input"/>
              </label>
            </div>
            <small v-if="!canPreview" role="alert">{{preview?t('试听范围与翻唱分段没有交集'):t('请检查试听起点和时长')}}</small>
          </section>
          <section :inert="busy">
            <div class="cv-row">
          <label class="cv-field">
            <span class="cv-label">{{ t('设备') }}</span>
            <select class="text-input" v-model="device" style="max-width:120px" @change="saveOpts">
              <option value="auto">{{ t('自动') }}</option>
              <option value="cuda">GPU</option>
              <option value="cpu">CPU</option>
            </select>
          </label>
              <label class="cv-check"><input type="checkbox" v-model="noResume"/>{{t('全部重算')}}</label>
            </div>
          </section>
          <section v-if="result?.out">
            <div class="cv-title"><Icon name="export" :size="15"/>{{takes.selected==='preview'?t('试听片段'):t('成品')}}</div>
        <p v-if="obsolete" role="alert" class="cv-err">{{ t('来源已变化，此版本已过期。') }}</p>
        <div v-if="latest.missing?.length" role="alert" class="cv-err">
          {{ t('此版本的音频缺失或已被替换。') }}
          <div v-for="slot in latest.missing" :key="slot" class="cv-row">
            <button class="btn sm" :disabled="running" @click="linkMissingResult(slot)">{{ relinkLabels[slot] }}</button>
            <span class="cv-ellipsis" :title="latest[slot]">{{ latest[slot] }}</span>
          </div>
        </div>
            <div class="file-list">
              <button v-for="file in outputFiles" :key="file.id" class="file-row" :title="result[file.id]"
                :disabled="result.missing?.includes(file.id)" @click="reveal(result[file.id])">
                <b>{{file.name}}</b><span class="cv-ellipsis">{{baseName(result[file.id])}}</span><Icon name="folder" :size="13"/>
              </button>
            </div>
        <div v-if="result.info?.segments" class="cv-row muted small">
          <span>{{ t('分段缓存命中') }} {{ result.info.cached }} / {{ result.info.renders }}</span>
          <span v-if="result.info.voice_loads != null">{{ t('音色加载次数') }} {{ result.info.voice_loads }}</span>
        </div>
        <div v-if="takes.selected === 'full'" class="cv-row">
          <span v-if="comparingPrevious" class="cv-label">{{ t('上次结果') }}</span>
          <button class="btn sm" data-guide="cover-add-result" :disabled="obsolete || running || result.missing?.includes('out')" @click="returnToProject()">{{ t('加入工程') }}</button>
          <button v-if="result.dry && result.dry !== result.out" class="btn sm" :disabled="obsolete || running || result.missing?.includes('dry')" @click="returnToProject('dry')">{{ t('干声加入调教工程') }}</button>
          <button class="btn sm" v-if="result.instrumental" :disabled="obsolete || running || result.missing?.includes('instrumental')" @click="returnToProject('instrumental')">{{ t('伴奏加入调教工程') }}</button>
        </div>
            <details class="small">
              <summary>{{t('生成详情')}}</summary>
        <div class="cv-row" v-if="result.info?.ceiling_db != null">
          <span class="cv-label">{{ t('成品电平') }}</span>
          <span>{{ t('采样峰值') }} {{ result.info.peak_dbfs ?? '−∞' }} dBFS · RMS {{ result.info.rms_dbfs ?? '−∞' }} dBFS</span>
          <span>{{ t('总增益') }} {{ result.info.master_gain_db }} dB</span>
          <small v-if="result.info.match_limited">{{ t('人声补偿已受限，请检查干声音量。') }}</small>
        </div>
        <div class="cv-row" v-if="result.info?.device">
          <span class="cv-label">{{ result.info.rvc_reused ? t('缓存生成设备') : t('变声设备') }}</span>
          <span v-if="!result.info.rvc_reused">{{ rvcExecution || String(result.info.device).toUpperCase() }}</span>
          <span v-else>{{ String(result.info.device).toUpperCase() }}</span>
          <span v-if="result.info.requested_device" class="muted small">· {{ t('请求设备') }}：{{ deviceLabel(result.info.requested_device) }}</span>
        </div>
        <div class="cv-row" v-if="result.info?.separate_device">
          <span class="cv-label">{{ t('分离设备') }}</span>
          <span>{{ String(result.info.separate_device).toUpperCase() }}</span>
        </div>
        <div class="cv-row" v-if="result.info">
          <span class="muted small">
            {{ t('音色') }} {{ result.info.singer || '—' }} ·
            <template v-if="!result.info.segments?.length">{{ t('变调（半音）') }} {{ result.info.transpose }} ·</template>
            {{ t('f0 算法') }} {{ result.info.f0_method }}
            <template v-if="result.info.level_match_db != null"> · {{ t('配平') }} {{ result.info.level_match_db }} dB</template>
            <span v-for="part in result.info.segments" :key="part.start" class="cv-row">
              {{ part.start }}–{{ part.end }} s · {{ part.model }}{{ part.harmony ? ' + ' + part.harmony : '' }} ·
              {{ t('变调（半音）') }} {{ part.transpose }}
              <template v-if="part.harmony"> · {{ t('合唱电平') }} {{ part.harmonyDb ?? 0 }} dB</template>
            </span>
          </span>
        </div>
            </details>
          </section>
        </aside>
      </div>

      <footer class="cv-footer">
        <div v-if="running" class="cv-row cv-progress">
          <b class="cv-task">{{taskType}} · {{elapsed}}</b>
          <span class="cv-ellipsis small" role="status">{{stage || t('准备推理')}}</span>
        <div class="cv-bar" role="progressbar" :aria-label="stage || t('翻唱')" :aria-valuenow="Math.round(percent)"><i :style="{ transform: 'scaleX(' + ((Math.max(0, Math.min(100, percent))) / 100) + ')' }"></i></div>
          <b>{{Math.round(percent)}}%</b>
          <button class="btn danger" v-if="running" :disabled="canceling || !jobId" @click="cancel">{{ canceling ? t('正在取消') : t('取消') }}</button>
        </div>
        <div v-if="errorText" class="cv-err" role="alert">
          {{ errorText }}
          <div class="cv-row" v-if="!running">
            <button v-if="needsRvcPackage" class="btn sm" @click="app.openGpuSettings()">{{ t('RVC 推理包设置') }}</button>
            <button v-else-if="/hubert|rmvpe|contentvec/i.test(error)" class="btn sm"
              @click="chooseRvcAssets">{{ t('推理资源目录') }}</button>
            <template v-else-if="issue === 'MODEL_MISSING'">
              <button class="btn sm" @click="load()">{{ t('刷新模型列表') }}</button>
              <button class="btn sm ghost" @click="gotoModels">{{ t('去模型管理') }}</button>
            </template>
            <button v-if="f0Method === 'rmvpe' && /rmvpe/i.test(error)" class="btn sm"
              @click="f0Method = 'pm'; resetFailure()">{{ t('改用 PM') }}</button>
            <button v-if="issue === 'GPU_MEMORY' && device !== 'cpu'" class="btn sm"
              @click="device = 'cpu'; resetFailure()">{{ t('改用 CPU') }}</button>
          </div>
        </div>
        <div v-if="!running" class="cv-row cv-actions">
        <label class="cv-check"><input data-guide="cover-authorized" data-mcp-sensitive type="checkbox" v-model="authorized"
          :disabled="!audio || busy || !currentSinger?.ready || projectChanged" />
          {{ t('我已获得所选音频和全部音色模型的使用授权。') }}
        </label>
          <span class="small cv-status" role="status">{{pending || stage}}</span>
          <button v-if="lastAction && (error || stage===t('已取消'))" class="btn sm" :disabled="!canRetry" @click="retry">{{t('重试')}}</button>
          <button class="btn" :disabled="busy || !canRun || !canPreview" @click="startCover(true)">{{t('试听一句')}}</button>
          <button class="btn primary" data-guide="cover-run" :disabled="busy || !canRun" @click="startCover()">
            <Icon name="export" :size="14" /> {{segments.length && takes.full && !noResume ? t('更新并导出') :
              withBacking ? t('翻唱并导出混音与干声') : t('翻唱并导出干声')}}
          </button>
        </div>
        <LogPanel v-if="logs.length" :title="t('运行日志')" :lines="logs" @clear="logs = []" />
      </footer>
    </template>
  </div>
</template>

<style scoped>
.cv-wrap.page {
  display:flex; flex-direction:column; min-width:0; min-height:0; max-width:none; width:100%; flex:1 1 0;
  padding:var(--sp-3); gap:var(--sp-2); container:cover / inline-size; font-size:var(--fs-md);
}
.cv-head,.cv-nav,.cv-row,.cv-title,.cv-versions,.cv-check,.file-row,.cv-nav button { display:flex; align-items:center; gap:var(--sp-2); min-width:0; }
.cv-head { justify-content:space-between; }
.cv-head .cv-panel-switch { display:none; }
.cv-nav { flex:none; gap:2px; padding:3px; background:var(--surface-soft); border-radius:var(--r-lg); }
.cv-nav button {
  padding:6px 11px; font-weight:600; font-size:var(--fs-sm); color:var(--text2);
  background:none; cursor:pointer; border-radius:var(--r-md); white-space:nowrap;
}
.cv-nav b { display:grid; place-items:center; width:18px; height:18px; font-size:var(--fs-xs); border-radius:50%; background:var(--canvas); color:var(--text2); }
.cv-nav button:hover { background:var(--canvas); }
.cv-nav [aria-current="step"] { background:var(--canvas); color:var(--accent); box-shadow:0 1px 4px var(--hairline); }
.cv-nav [aria-current="step"] b { background:var(--accent); color:var(--canvas); }
.cv-row { flex-wrap:wrap; }
.cv-draft { flex-wrap:nowrap; justify-content:flex-end; }
.cv-draft .cv-ellipsis { color:var(--text2); }
.cv-grid { flex:1 0 382px; min-height:0; display:grid; gap:var(--sp-2); grid-template-columns:clamp(189px,19%,275px) minmax(305px,1fr) clamp(230px,23%,325px); grid-template-rows:minmax(0,1fr); }
.cv-rail,.cv-center,.cv-footer { border:1px solid var(--hairline); border-radius:var(--r-lg); background:var(--canvas); min-width:0; padding:var(--sp-3); }
.cv-rail,.cv-center { overflow:auto; min-height:0; scrollbar-width:thin; }
.cv-rail { overflow-anchor:none; }
.cv-center { display:flex; flex-direction:column; gap:var(--sp-2); }
.cv-rail section,.cv-group,.cv-mixer,.cv-field,.cv-faders,.cv-footer { display:flex; flex-direction:column; gap:var(--sp-2); min-width:0; }
.cv-rail>:not(:first-child) { border-top:1px solid var(--hairline); padding-top:var(--sp-3); margin-top:var(--sp-3); }
.cv-title { font-size:var(--fs-md); font-weight:600; }
.cv-title :deep(svg) { color:var(--accent); }
.cv-title small { color:var(--text2); font-weight:500; }
.cv-title .btn { margin-left:auto; padding:4px; }
.cv-rail,.cv-versions,.cv-field,.cv-check { font-size:var(--fs-sm); }
.cv-rail .text-input,.cv-versions .text-input { padding:5px 7px; min-height:30px; min-width:0; width:100%; font-size:var(--fs-sm); }
.cv-rail .btn,.cv-versions .btn,.cv-head .btn { font-size:var(--fs-sm); padding:5px 8px; max-width:100%; }
.cv-rail .btn { white-space:normal; }
.cv-rail details>summary { cursor:pointer; color:var(--text2); }
.cv-rail details[open]>summary { margin-bottom:var(--sp-2); }
.cv-pair { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:var(--sp-2); }
.cv-pair .btn { padding:8px 4px; }
.cv-path { justify-content:start; }
.cv-field { gap:var(--sp-1); }
.cv-row>.cv-field { flex:1 1 90px; }
.cv-adv-grid { display:grid; gap:var(--sp-2); margin-top:var(--sp-2); }
.cv-adv-grid .cv-field { flex-direction:row; align-items:center; justify-content:space-between; }
.cv-adv-grid .text-input { width:40%; }
.cv-faders label:not(.cv-check) { display:grid; grid-template-columns:minmax(0,1fr) auto; gap:3px; }
.cv-faders b { font-variant-numeric:tabular-nums; font-weight:500; }
.cv-faders .numslider { grid-column:1/-1; width:100%; margin:0; }
.cv-rail button.drop-ready { outline:2px solid var(--accent); background:color-mix(in srgb,var(--accent) 14%,var(--surface)); }
.cv-wrap input { accent-color:var(--accent); }
.cv-check { gap:var(--sp-1); }
.cv-check input { margin:0; }
.file-list { display:grid; gap:var(--sp-1); }
.file-row { color:var(--ink); padding:6px; border-radius:var(--r-md); background:var(--surface-soft); cursor:pointer; font-size:var(--fs-sm); }
.file-row:hover,.choice-row [aria-pressed=true] { background:var(--accent-dim); color:var(--accent); border-color:transparent; }
.file-row :deep(svg) { flex:none; color:var(--text2); }
.file-row b { flex:none; font-weight:500; }
.file-row span { flex:1; text-align:left; }
.cv-versions { flex-wrap:wrap; gap:var(--sp-1); }
.cv-versions label { flex:1 1 155px; flex-wrap:nowrap; }
.cv-versions .text-input { flex:1; }
.cv-versions>.btn { margin-left:auto; }
.cv-ellipsis { min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.cv-err,.file-row.missing { color:var(--danger); font-size:var(--fs-sm); overflow-wrap:anywhere; }
.cv-footer { flex:none; padding:var(--sp-2) var(--sp-3); max-height:30vh; overflow:auto; }
.cv-footer .cv-actions,.cv-footer .cv-progress { flex-wrap:nowrap; }
.cv-status { color:var(--text2); flex:1; min-width:0; overflow-wrap:anywhere; }
.cv-progress span { max-width:50%; }
.cv-task { flex:none; color:var(--accent); font-variant-numeric:tabular-nums; }
.cv-ref { max-width:150px; font-size:var(--fs-sm); padding:4px 8px; }
.cv-ref[aria-pressed=true] { background:var(--accent-dim); color:var(--accent); }
.cv-progress b { font-size:var(--fs-sm); }
.cv-bar { flex:1; border-radius:var(--r-sm); height:6px; overflow:hidden; background:var(--surface-soft); }
.cv-bar i { display:block; width:100%; height:100%; background:var(--accent); transform-origin:left; transition:transform var(--motion-base); }
@container cover (max-width:970px) {
  .cv-grid { grid-template-columns:184px minmax(0,1fr) 218px; }
  .cv-nav button { padding:5px 7px; gap:var(--sp-1); }
  .cv-draft .cv-ellipsis { display:none; }
  .cv-rail,.cv-center { padding:var(--sp-2); }
  .cv-footer .cv-actions { flex-wrap:wrap; }
  .cv-versions .cv-label { display:none; }
}
@container cover (max-width:795px) {
  .cv-nav { flex:0 1 auto; }
  .cv-nav span { overflow:hidden; text-overflow:ellipsis; }
  .cv-nav b,.cv-head .cv-panel-switch,.cv-draft { flex:none; }
  .cv-head .cv-panel-switch { display:inline-flex; margin-left:auto; }
  .cv-draft .btn span { display:none; }
  .cv-grid { grid-template-columns:minmax(0,1fr) minmax(200px,33%); }
  .cv-center { grid-area:1/1; }
  .cv-rail { grid-area:1/2; }
  .assets-open .cv-inspector,.cv-grid:not(.assets-open) .cv-assets { display:none; }
  .cv-actions .btn { padding-inline:var(--sp-2); font-size:var(--fs-sm); }
  .cv-footer .cv-actions { flex-wrap:nowrap; }
  .cv-actions .cv-check { flex:0 1 auto; min-width:96px; }
  .cv-actions .cv-check input { flex:none; }
  .cv-versions .cv-ellipsis { flex:1; }
  .cv-status { flex:1 0 76px; }
  .cv-status:empty { flex-basis:0; }
}
@container cover (max-width:710px) {
  .cv-nav b { display:none; }
}
@container cover (max-width:575px) {
  .cv-head,.cv-footer .cv-actions { flex-wrap:wrap; }
  .cv-nav { display:grid; grid-template-columns:1fr 1fr; width:100%; }
  .cv-grid { display:flex; flex-direction:column; flex-basis:auto; }
  .cv-rail { min-height:auto; max-height:none; order:1; }
  .cv-center { flex:1 0 360px; }
  .cv-status { order:3; flex-basis:100%; }
}
@media (max-height:760px) {
  .cv-wrap.page { padding-block:var(--sp-1); gap:var(--sp-1); }
  .cv-grid { flex-basis:280px; }
  .cv-center { padding:var(--sp-1); gap:var(--sp-1); }
  .cv-footer { padding:var(--sp-1) var(--sp-2); }
  .cv-versions .btn { padding-block:var(--sp-1); }
  @container cover (max-width:575px) {
    .cv-grid { flex-basis:auto; }
  }
}
</style>
