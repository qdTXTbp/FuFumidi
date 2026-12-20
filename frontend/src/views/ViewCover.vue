<script setup>
// 翻唱工作流（一键）：一首歌 → 分离 → 变声 → 混音 → 成品。
// 引擎侧只有一份实现（engine/engine_cover.py），界面只是选参数 + 看进度。
//
// ★ 扒谱与歌词环节已删除：RVC 是「把原唱的人声换成另一个音色」，旋律/节奏/咬字
//   本来就来自原唱，不需要歌词也不需要音符表。
// ★ 音色 = 导入的 RVC 模型（模型管理 → 翻唱模型）。应用不内置、不代下载。
import { ref, shallowRef, computed, watch, onMounted, onBeforeUnmount, onActivated, onDeactivated } from 'vue';
import { useRouter } from 'vue-router';
import { useUpdateGuard } from '../core/updateGuard';
import Icon from '../components/Icon.vue';
import LogPanel from '../components/LogPanel.vue';
import { restrictedVoiceSource, projectSources, projectSelection, materializeSelection, coverStamps } from '../core/cover_project.js';
import { captureCover, restoreCover, setStudioCover } from '../core/studio_cover.js';
import { useSingerStore } from '../stores/singer';
import { saveVersions, restoreVersions, playableVersion, relinkVersion } from '../core/cover_versions.js';
import { acceptsCoverProgress, comparableTake, updateTakes, previewWindow } from '../core/cover_takes.js';
import CoverCompare from '../components/CoverCompare.vue';
import CoverSegments from '../components/CoverSegments.vue';
import { t } from '../core/i18n.js';
import { engineHint, executionLabel } from '../core/engineHint.js';
import { queueProjectImport } from '../core/project_import_queue.js';
import { DEFAULT_PROFILE, voiceProfile, restoreVoiceProfile, restoreCoverModels, coverDraft, DRAFT_MIX_KEYS, relinkCoverSource } from '../core/cover_profile.js';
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
const segments = ref([]);
const sourceDuration = ref(0);
const preview = computed(() => previewWindow(previewStart.value, sourceDuration.value));
const segmentError = computed(() => {
  const sorted = [...segments.value].sort((a, b) => a.start - b.start);
  const available = new Set(singers.value.filter(s => s.ready).map(s => s.id));
  for (const [i, r] of sorted.entries()) {
    if (!available.has(r.model) || (r.harmony && (!available.has(r.harmony) || r.harmony === r.model)))
      return t('请检查主唱和合唱音色是否可用且不同');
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
  transpose: transpose.value, f0Method: f0Method.value, indexRate: indexRate.value,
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
const comparison = computed(() => playableVersion(latest.value, obsolete.value));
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

const currentSinger = computed(() => singers.value.find((s) => s.id === singerId.value) || null);
const canRun = computed(() => authorized.value && !projectChanged.value && !draftBusy.value && !missingFiles.value.length && !!audio.value && !!currentSinger.value && !!currentSinger.value.ready && !!outdir.value && !!profile.value && !missingSeparator.value && !segmentError.value && !running.value);
const errorText = computed(() => {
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
    if (saved.clarityDb != null) clarityDb.value = saved.clarityDb;
    useProfile(restoreVoiceProfile({ ...DEFAULT_PROFILE, ...saved }) || DEFAULT_PROFILE);
  } catch (e) {}
}

function coverName(path) {
  return String(path).split(/[\\/]/).pop().replace(/\.[^.]+$/, '') + '_翻唱';
}

let deactivated = false;
async function applyPrefill() {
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
  draftBusy.value = true;
  try {
    if (audio.value && !await app.confirmDialog({
      msg:t('带入分离结果会替换当前翻唱音频和分段，是否继续？'),
    })) return;
    draftPath.value = '';
    replaceSources({audio:pre.audio || pre.vocals,preVocals:pre.vocals,preInst:pre.instrumental},[],0,[]);
    name.value = coverName(audio.value);
    if (pre.outdir) outdir.value = pre.outdir;
    toast(t('已带入音频处理面板的分离结果，可直接开始翻唱'), 'ok');
  } finally { draftBusy.value = false; }
}
onDeactivated(() => { deactivated = true; });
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
      outdir: outdir.value, device: device.value, clarityDb: clarityDb.value, mix: mix.value,
      singerId: singerId.value, rvcAssets: rvcAssets.value, ...profile.value,
      selectedSepId: selectedSepId.value,
    }));
  } catch (e) {}
}

function snapshotDraft() {
  const draft = coverDraft({
    audio: audio.value, preVocals: preVocals.value, preInst: preInst.value, name: name.value,
    singerId: singerId.value, selectedSepId: selectedSepId.value, previewStart: previewStart.value,
    segments: segments.value, clarityDb: clarityDb.value, ...profile.value, ...mix.value,
  });
  if (draft && takes.value.selected) draft.versions = saveVersions(takes.value, selectedOutput.value,
    sourceStamp.value, diskStamp.value, projectChanged.value || !!missingFiles.value.length);
  return draft;
}
function replaceSources(next, rows, start, missing) {
  // Reset the waveform and permissions before restoring editable data.
  // Restore editable data only after replacing all three source fields.
  resetSource();
  audio.value = next.audio;
  preVocals.value = next.preVocals;
  preInst.value = next.preInst;
  segments.value = rows;
  previewStart.value = start;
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
    missingFiles.value.filter(k => k === 'audio'));
}
function applyDraft(next,versions,missing,stamp) {
  initialized = true;
  replaceSources(next,next.segments,next.previewStart,missing);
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

async function pickAudio(field = '') {
  if (!bridge.coverPickAudio) return toast(t('请使用桌面版 FuFumidi'), 'warn');
  if (draftBusy.value || running.value) return;
  draftBusy.value = true;
  try {
    const r = await bridge.coverPickAudio();
    if (!r?.ok || !r.path) return;
    if (field) {
      const linked = relinkCoverSource({audio:audio.value,preVocals:preVocals.value,preInst:preInst.value},
        field, r.path, missingFiles.value);
      if (!linked) return toast(t('翻唱草稿无效'), 'warn');
      replaceSources(linked,segments.value,previewStart.value,linked.missing);
      toast(t('重新关联将保留原分段，请核对时长和音色。'), 'info');
      return;
    }
    if (!await confirmDiscard()) return;
    if (!name.value || name.value === coverName(audio.value)) name.value = coverName(r.path);
    draftPath.value = '';
    replaceSources({audio:r.path,preVocals:'',preInst:''},[],0,[]);
    if (!outdir.value) {
      const dir = String(r.path).replace(/[\\/][^\\/]*$/, '');
      outdir.value = dir + '\\' + (name.value || 'cover');
    }
  } finally { draftBusy.value = false; }
}

async function useProjectSource() {
  const picked = selection.value;
  if (!picked || running.value || draftBusy.value || importBusy.value || singerStore.busy) return;
  draftBusy.value = true;
  try {
    if (!await confirmDiscard()) return;
    const linked = await materializeSelection(bridge, picked);
    if (!linked) return;
    if (!picked.keys.every(key => projectRows.value.some(row => row.key === key)))
      return toast(t('工程音轨已变化，请重新带入。'), 'warn');
    draftPath.value = savedDraft.value = '';
    replaceSources(linked, [], 0, []);
    linkedKeys.value = picked.keys;
    name.value = coverName(linked.audio);
    if (picked.lead.take || picked.backing) selectedSepId.value = '';
  } catch (e) { toast(t(e?.message || '保存失败'), 'error'); }
  finally { draftBusy.value = false; }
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

async function run(isPreview = false) {
  if (!canRun.value || (isPreview && !preview.value)) return;
  const attempt = submission = crypto.randomUUID();
  jobId.value = '';
  canceling.value = false;
  running.value = true; percent.value = 0; stage.value = ''; logs.value = []; error.value = ''; issue.value = '';
  saveOpts();
  const singer = currentSinger.value;
  const payload = {
    requestId: attempt,
    audio: audio.value, outdir: outdir.value, name: name.value || undefined,
    singer: { kind: 'rvc', id: singer.id, path: singer.dir },
    device: device.value, clarityDb: Number(clarityDb.value) || 0,
    noResume: noResume.value, rvcAssets: rvcAssets.value || undefined,
    ...(withBacking.value ? mix.value : {}),
    ...(segments.value.length ? { segments: segments.value.map(row => ({ ...row })) } : {}),
    ...(isPreview ? { previewStart: Number(previewStart.value) } : {}),
    vocals: preVocals.value || undefined, instrumental: preInst.value || undefined,
    sepMode: selectedSepId.value ? undefined : 'off',
    sepModel: selectedSepId.value ? { id: selectedSepId.value } : undefined,
    transpose: Number(transpose.value) || 0,
    f0Method: f0Method.value,
    indexRate: Number(indexRate.value),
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
    if (r && r.ok) { toast(t('已导入') + '：' + (r.model && r.model.name), 'ok'); await load(); }
    else toast((r && r.error) || t('失败'), 'warn');
  } finally { importBusy.value = false; }
}

async function importRvcFiles() {
  if (importBusy.value) return;
  if (!bridge || !bridge.rvcPickFiles) return toast(t('请使用桌面版 FuFumidi'), 'warn');
  const picked = await bridge.rvcPickFiles();
  if (!picked || picked.canceled || !picked.files) return;
  // 按扩展名归类（与面板同一套规则：认得出的先认，认不出的去卡片上「校正」）
  const files = {};
  for (const pth of picked.files) {
    const low = String(pth).toLowerCase();
    if (low.endsWith('.pth') || low.endsWith('.pt')) files.model = files.model || pth;
    else if (low.endsWith('.index')) files.index = pth;
    else if (low.endsWith('.yaml') || low.endsWith('.yml')) files.config = pth;
  }
  if (!files.model) return toast(t('没认出权重文件（.pth / .pt）'), 'warn');
  importBusy.value = true;
  try {
    const r = await bridge.rvcImportFiles(files, { name: String(files.model).replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '') })
      .catch((e) => ({ ok: false, error: String(e && e.message || e) }));
    if (r && r.ok) { toast(t('已导入') + '：' + (r.model && r.model.name), 'ok'); await load(); }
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
    if (r && r.ok) { toast(t('已导入') + '：' + (r.model && r.model.name), 'ok'); await load(); }
    else toast((r && r.error) || t('失败'), 'warn');
  } finally { importBusy.value = false; }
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
        if (!p.aborted && p.ok && p.result?.out) {
          const next = { ...p.result, sourceStamp: submittedStamp };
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
  <div class="page cv-wrap" :inert="draftBusy" :aria-busy="draftBusy">
    <div class="page-head">
      <div class="page-ic"><Icon name="mic" :size="20" /></div>
      <div>
        <div class="page-title">{{ t('翻唱') }}</div>
        <div class="page-sub">{{ t('一首歌 → 分离 → 变声 → 混音 → 成品。音色来自你导入的 RVC 模型（应用不内置、不代下载）。') }}</div>
      </div>
    </div>

    <div v-if="!isDesktop" class="card"><div class="card-title">{{ t('请使用桌面版 FuFumidi') }}</div></div>

    <template v-else>
      <div class="card" :inert="running">
        <div class="card-title"><span class="dot"></span>{{ t('① 选歌') }}</div>
        <template v-if="draftEnabled">
          <div class="cv-row cv-draft">
            <button class="btn sm" data-guide="cover-draft-open" :disabled="importBusy" @click="draftAction(true)">
              <Icon name="folder" :size="13" /> {{ t('打开翻唱草稿') }}
            </button>
            <button class="btn sm" data-guide="cover-draft-save" :disabled="!audio || importBusy" @click="draftAction(false)">
              <Icon name="save" :size="13" /> {{ t('另存翻唱草稿') }}
            </button>
            <template v-if="singerStore.studio">
              <button class="btn sm" data-guide="cover-embed" :disabled="!audio || importBusy || draftBusy || singerStore.busy" @click="projectDraft('put')">
                <Icon name="save" :size="13" /> {{ t('写入当前工程') }}
              </button>
              <button v-if="singerStore.studio.cover" class="btn sm" data-guide="cover-restore" :disabled="importBusy || draftBusy || singerStore.busy" @click="projectDraft('load')">
                <Icon name="folder" :size="13" /> {{ t('读取工程翻唱') }}
              </button>
              <button v-if="singerStore.studio.cover" class="btn sm ghost" :disabled="importBusy || draftBusy || singerStore.busy" @click="projectDraft('remove')">{{ t('移出工程') }}</button>
            </template>
            <button v-if="audio" class="btn sm ghost" data-guide="cover-draft-close"
              :disabled="importBusy || running" @click="closeDraft">{{ t('关闭草稿') }}</button>
            <span v-if="draftDirty" class="cv-dirty small" role="status">{{ t('改动尚未另存') }}</span>
            <span class="muted small cv-ellipsis" v-if="draftPath" :title="draftPath">{{ draftPath.split(/[\\/]/).pop() }}</span>
          </div>
          <small class="muted">{{ t('草稿仅引用本机音频和音色，不包含音频或模型文件。') }} {{ t('整曲和试听各保留最近 12 个版本，重开后需要重新授权。') }}</small>
          <div v-if="missingFiles.length" class="cv-err" role="alert">{{ t('源文件缺失，请重新关联后再生成。') }}</div>
          <div v-if="draftPath && !outdir" class="muted small">{{ t('请重新选择输出目录。') }}</div>
        </template>
        <div class="cv-row">
          <button class="btn" data-guide="cover-pick-audio" :disabled="running" @click="pickAudio()"><Icon name="import" :size="14" /> {{ t('选择音频') }}</button>
          <span class="muted small cv-ellipsis">{{ audio || t('支持 flac / wav / mp3 / m4a / ogg') }}</span>
        </div>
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
          <small class="muted">{{ t('已移位或裁剪的音轨将按工程起点另存 WAV，保留淡入淡出，不含轨道混音。') }}</small>
          <div v-if="projectChanged" class="cv-err" role="alert">{{ t('工程音轨已变化，请重新带入。') }}</div>
        </div>
        <div class="cv-row" v-if="audio && draftEnabled">
          <button v-for="item in sourceFields" :key="item.id" class="btn sm" :class="{ primary:missingFiles.includes(item.id) }"
            :data-relink="item.id" :title="item.file" @click="pickAudio(item.id)">{{ item.label }}</button>
        </div>
        <div class="cv-row" v-if="preVocals || preInst">
          <span class="cv-label">{{ t('复用分离结果') }}</span>
          <span class="muted small cv-ellipsis">{{ preVocals || '—' }} / {{ preInst || '—' }}</span>
          <button class="btn sm ghost" :disabled="running" @click="clearStems">{{ t('清除') }}</button>
        </div>
        <!-- 人声分离：可选。不选 = 整曲直接变声；选了 = 先分离再只变声人声（需要已下载分离模型） -->
        <div v-if="!preVocals || !preInst" class="cv-row">
          <span class="cv-label">{{ t('人声分离') }}</span>
          <select class="text-input" v-model="selectedSepId" style="max-width:420px" @change="saveOpts">
            <option v-if="missingSeparator" disabled :value="selectedSepId">{{ t('原分离模型不可用，请重新选择') }}</option>
            <option value="">{{ t('不分离 —— 变声整曲') }}</option>
            <option v-for="m in sepOptions" :key="m.id" :value="m.id">{{ m.name }}<template v-if="m.ready === false">（{{ t('加速未就绪，将用 CPU') }}）</template></option>
          </select>
          <span class="muted small">{{ t('分离模型需要先在「模型管理」里下载；不选就整曲直接变声') }}</span>
        </div>
      </div>

      <div class="card" :inert="running">
        <div class="card-title"><span class="dot"></span>{{ t('② 选音色') }}</div>
        <div class="cv-row">
          <select class="text-input" data-guide="cover-singer" v-model="singerId" style="max-width:420px" @change="saveOpts">
            <option v-if="!singerId" value="" disabled>{{ t('请选择可用音色') }}</option>
            <option v-if="singerId && !currentSinger" disabled :value="singerId">{{ t('不可用') }} · {{ singerId }}</option>
            <option v-for="s in singers" :key="s.id" :value="s.id" :disabled="!s.ready">{{ s.name }}<template v-if="s.arch"> —— {{ s.arch }}</template><template v-if="s.note"> · {{ s.note }}</template></option>
          </select>
          <span v-if="!singers.length" class="muted small">{{ t('还没有导入 RVC 模型：可直接在这里导入，也可以去「模型管理 → RVC 模型」里管理') }}</span>
        </div>
        <!-- 导入行：常驻，不跟空列表联动 —— 想加第二个模型时不必先删一个 -->
        <div class="cv-row">
          <span class="cv-label">{{ t('导入模型') }}</span>
          <button class="btn sm" :disabled="importBusy" @click="importRvcFolder"><Icon name="folder" :size="13" /> {{ t('选文件夹（登记引用，不复制）') }}</button>
          <button class="btn sm" :disabled="importBusy" @click="importRvcFiles"><Icon name="import" :size="13" /> {{ t('逐个选文件（手填元数据）') }}</button>
          <button class="btn sm" :disabled="importBusy" @click="importRvcZip"><Icon name="box" :size="13" /> {{ t('导入 zip') }}</button>
          <button class="btn sm ghost" :disabled="importBusy || running" @click="load()">{{ t('刷新模型列表') }}</button>
          <button class="btn sm ghost" @click="gotoModels">{{ t('去模型管理') }}</button>
        </div>
        <div class="cv-row">
          <label class="cv-field">
            <span class="cv-label">{{ t('变调（半音）') }}</span>
            <input class="text-input cv-num" type="number" v-model.number="transpose" min="-24" max="24" step="1" @change="saveOpts" />
          </label>
          <label class="cv-field">
            <span class="cv-label">{{ t('f0 算法') }}</span>
            <select class="text-input" v-model="f0Method" style="max-width:120px" @change="saveOpts">
              <option value="rmvpe">RMVPE</option>
              <option value="pm">PM</option>
            </select>
          </label>
          <label class="cv-field">
            <span class="cv-label">{{ t('index 检索') }}</span>
            <input class="text-input cv-num" type="number" v-model.number="indexRate" step="0.05" min="0" max="1" @change="saveOpts" />
          </label>
        </div>
        <div class="cv-adv">
          <button class="btn sm ghost" @click="advOpen = !advOpen">{{ t('高级') }} {{ advOpen ? '▲' : '▼' }}</button>
          <div v-if="advOpen" class="cv-adv-grid" @change="saveOpts">
            <label class="cv-field"><span>{{ t('包络混入') }}</span><input class="text-input cv-num" type="number" v-model.number="rmsMixRate" step="0.05" min="0" max="1" /></label>
            <label class="cv-field"><span>{{ t('清辅音保护') }}</span><input class="text-input cv-num" type="number" v-model.number="protect" step="0.01" min="0" max="0.5" /></label>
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
        <div v-if="advOpen" class="muted small">
          {{ t('只选择可信的本地资源。目录内需有 hubert_base 文件夹，使用 RMVPE 时还需 rmvpe.pt。') }}
        </div>
        <div class="cv-row" v-if="singerId">
          <span class="cv-label">{{ t('当前音色预设') }}</span>
          <button class="btn sm" :disabled="!profile || running" @click="storeProfile()">{{ storedProfile ? t('更新预设') : t('保存预设') }}</button>
          <button class="btn sm" :disabled="!storedProfile || running" @click="useProfile(storedProfile); saveOpts()">{{ t('应用预设') }}</button>
          <button class="btn sm ghost" :disabled="!storedProfile || running" @click="storeProfile(true)">{{ t('清除预设') }}</button>
          <button class="btn sm ghost" :disabled="running" @click="useProfile(DEFAULT_PROFILE); saveOpts()">{{ t('恢复默认参数') }}</button>
        </div>
        <div v-if="!profile" role="alert" class="cv-err">{{ t('请检查音色参数，变调为正负 24 以内的整数，分块为 5 至 600 秒。') }}</div>
        <CoverSegments v-if="audio" :key="sourceVersion" v-model="segments" :file-draft="!!draftPath || inProject" :audio="missingSource ? '' : (preVocals || audio)" @duration="sourceDuration = $event" :singers="singers"
          :model="singerId" :transpose="Number(transpose)" :disabled="running" @preview="previewStart = $event" />
        <div class="cv-err" role="alert" v-if="segmentError">{{ segmentError }}</div>
      </div>

      <div class="card" :inert="running">
        <div class="card-title"><span class="dot"></span>{{ t('③ 输出与选项') }}</div>
        <div class="cv-row">
          <button class="btn sm" @click="pickDir"><Icon name="folder" :size="13" /> {{ t('输出目录') }}</button>
          <span class="muted small cv-ellipsis">{{ outdir || t('未选择') }}</span>
        </div>
        <div class="cv-row">
          <label class="cv-field">
            <span class="cv-label">{{ t('名称') }}</span>
            <input class="text-input" v-model="name" style="max-width:260px" :placeholder="t('成品文件名')" />
          </label>
          <small>{{ t('同名成品会自动编号，保留已有文件') }}</small>
        </div>
        <div class="cv-row">
          <label class="cv-field">
            <span class="cv-label">{{ t('设备') }}</span>
            <select class="text-input" v-model="device" style="max-width:120px" @change="saveOpts">
              <option value="auto">{{ t('自动') }}</option>
              <option value="cuda">GPU</option>
              <option value="cpu">CPU</option>
            </select>
          </label>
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
        <label class="cv-check"><input type="checkbox" v-model="noResume" /> {{ t('不复用上次的中间结果（分离 / 变声全部重算）') }}</label>
      </div>

      <div class="card">
        <div class="card-title"><span class="dot"></span>{{ t('④ 试听与生成') }}</div>
        <label class="cv-check"><input data-guide="cover-authorized" type="checkbox" v-model="authorized"
          :disabled="!audio || running || !currentSinger?.ready || projectChanged" />
          {{ t('我已获得所选音频和全部音色模型的使用授权。') }}
        </label>
        <div v-if="withBacking" class="cv-mixer" :inert="running" @change="saveOpts">
          <div class="cv-row">
            <span class="cv-label">{{ t('人声混音') }}</span>
            <button class="btn sm" @click="mixPreset(0, false)">{{ t('无混响') }}</button>
            <button class="btn sm" @click="mixPreset(0.09, false)">{{ t('自然人声') }}</button>
            <button class="btn sm" @click="mixPreset(0.22, true)">{{ t('舞台空间') }}</button>
          </div>
          <div class="cv-faders">
            <label>{{ t('混响比例') }} <b>{{ Math.round(mix.reverbWet * 100) }}%</b>
              <input v-model.number="mix.reverbWet" type="range" min="0" max="0.6" step="0.01" /></label>
            <label>{{ t('伴奏增益') }} <b>{{ mix.backingDb }} dB</b>
              <input v-model.number="mix.backingDb" type="range" min="-24" max="12" step="0.5" /></label>
            <label>{{ t('人声声像') }} <b>{{ mix.vocalPan < 0 ? 'L' : mix.vocalPan > 0 ? 'R' : 'C' }} {{ Math.round(Math.abs(mix.vocalPan) * 100) }}</b>
              <input v-model.number="mix.vocalPan" type="range" min="-1" max="1" step="0.01" /></label>
            <label>{{ t('人声压缩混合比例') }} <b>{{ Math.round(mix.compression * 100) }}%</b>
              <input v-model.number="mix.compression" type="range" min="0" max="1" step="0.05" /></label>
            <label>{{ t('采样峰值上限') }} <b>{{ mix.ceilingDb }} dBFS</b>
              <input v-model.number="mix.ceilingDb" type="range" min="-12" max="-0.5" step="0.5" /></label>
            <label class="cv-check"><input v-model="mix.autoLevel" type="checkbox" /> {{ t('自动提升输出电平（最多 12 dB）') }}</label>
            <label class="cv-check"><input v-model="mix.doubling" type="checkbox" /> {{ t('人声加厚') }}</label>
          </div>
        </div>
        <div class="cv-row">
          <label class="cv-label">{{ t('试听起点（秒）') }}
            <input v-model.number="previewStart" :disabled="running" type="number" min="0" max="86400" step="0.1" class="text-input cv-num" />
          </label>
          <button class="btn" :disabled="!canRun || !preview" @click="startCover(true)">{{ t('生成试听') }}</button>
          <small v-if="preview" class="muted">
            {{ preview.known ? previewStart.toFixed(2) + ' – ' + preview.end.toFixed(2) + ' s' : t('最长 15 秒') }}
            · {{ t('片段单独保存，不覆盖整曲缓存') }}
          </small>
          <small v-else role="alert">{{ t('请填写有效起点，结尾至少保留 0.1 秒') }}</small>
        </div>
        <div class="cv-row">
          <button class="btn primary" data-guide="cover-run" :disabled="!canRun" @click="startCover()">
            <Icon name="play2" :size="14" /> {{ t('开始翻唱') }}
          </button>
          <button class="btn danger" v-if="running" :disabled="canceling || !jobId" @click="cancel">{{ canceling ? t('正在取消') : t('取消') }}</button>
          <span class="muted small">{{ stage }}</span>
        </div>
        <div class="cv-bar" role="progressbar" :aria-label="stage || t('翻唱')" :aria-valuenow="Math.round(percent)"><i :style="{ transform: 'scaleX(' + ((Math.max(0, Math.min(100, percent))) / 100) + ')' }"></i></div>
        <div v-if="errorText" class="cv-err" role="alert">
          {{ errorText }}
          <div class="cv-row" v-if="!running">
            <button v-if="/hubert|rmvpe|contentvec/i.test(error)" class="btn sm"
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
        <LogPanel v-if="logs.length" :title="t('运行日志')" :lines="logs" @clear="logs = []" />
      </div>

      <div v-if="result && result.out" class="card">
        <div class="card-title"><span class="dot"></span>{{ t('⑤ 结果对比') }}</div>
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
        <p v-if="obsolete" role="alert" class="cv-err">{{ t('来源已变化，此版本已过期。') }}</p>
        <div v-if="latest.missing?.length" role="alert" class="cv-err">
          {{ t('此版本的音频缺失或已被替换。') }}
          <div v-for="slot in latest.missing" :key="slot" class="cv-row">
            <button class="btn sm" :disabled="running" @click="linkMissingResult(slot)">{{ relinkLabels[slot] }}</button>
            <span class="cv-ellipsis" :title="latest[slot]">{{ latest[slot] }}</span>
          </div>
        </div>
        <CoverCompare v-if="comparison.out" :key="latest.out + obsolete + (latest.missing || []).join(',')"
          :result="comparison" :previous="previous" @compare-previous="comparingPrevious = $event" />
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
        <div class="cv-row"><span class="cv-label">{{ takes.selected === 'preview' ? t('试听片段') : t('成品') }}</span><span class="cv-ellipsis">{{ result.out }}</span>
          <button class="btn sm" :disabled="result.missing?.includes('out')" @click="openPath(String(result.out).replace(/[^\\/]*$/, ''))">{{ t('打开文件夹') }}</button></div>
        <div class="cv-row" v-if="result.dry && result.dry !== result.out"><span class="cv-label">{{ t('干声') }}</span><span class="cv-ellipsis">{{ result.dry }}</span></div>
        <div class="cv-row" v-if="result.readme"><span class="cv-label">{{ t('说明') }}</span><span class="cv-ellipsis">{{ result.readme }}</span></div>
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
      </div>
    </template>
  </div>
</template>

<style scoped>
.cv-wrap { display: flex; flex-direction: column; gap: var(--sp-4); }
.cv-row { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; margin-top: 8px; }
.cv-label { font-size: var(--fs-sm); color: var(--stone); flex: none; }
.cv-project { margin-top: var(--sp-2); padding: 0 var(--sp-3) var(--sp-2); border: 1px solid var(--hairline); border-radius: var(--r-md); }
.cv-project select { max-width: min(100%, 36ch); }
.cv-draft { margin-bottom: var(--sp-1); }
.cv-dirty { color: var(--accent); font-weight: 600; }
.cv-draft .btn { max-width: 100%; white-space: normal; }
.cv-row > select.text-input { width: min(100%, 420px); }
.cv-ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: min(60ch, 100%); }
.cv-num { max-width: 92px; }
.cv-mixer { margin-bottom: 12px; padding: 8px 12px 14px; border: 1px solid var(--hairline); border-radius: var(--r-md); }
.cv-faders { display: grid; grid-template-columns: repeat(auto-fit, minmax(145px, 1fr)); align-items: center; gap: var(--sp-4); }
.cv-faders label { font-size: var(--fs-sm); }
.cv-faders b { float: right; font-variant-numeric: tabular-nums; }
.cv-faders input[type=range] { display: block; width: 100%; margin: 8px 0 0; }
.cv-adv { margin-top: 10px; padding-top: 8px; border-top: 1px dashed var(--hairline); }
.cv-adv-grid { display: flex; gap: var(--sp-3); flex-wrap: wrap; margin-top: var(--sp-2); }
.cv-field { display: flex; max-width: 100%; align-items: center; gap: var(--sp-1); font-size: var(--fs-sm); color: var(--steel); }
.cv-field > .text-input { min-width: 0; }
.cv-check { display: flex; align-items: center; gap: var(--sp-2); font-size: var(--fs-sm); color: var(--steel); margin-top: 10px; }
.cv-bar { height: 8px; border-radius: var(--r-sm); background: var(--surface-soft); overflow: hidden; margin-top: 10px; }
.cv-bar i { display: block; height: 100%; background: linear-gradient(90deg, var(--brand-blue, var(--t-info)), var(--t-info)); transform-origin: left; transition: transform var(--motion-base) var(--ease-out); }
.cv-err { margin-top: 10px; font-size: var(--fs-sm); color: var(--error); white-space: pre-wrap; }
/* 运行日志改用通用 LogPanel 组件（自动滚底 / 完整弹窗 / 一键复制），不再本地渲染 */
</style>
