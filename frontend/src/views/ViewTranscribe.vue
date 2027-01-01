<script setup>
import NativeDettatoImport from '../components/models/NativeDettatoImport.vue';
import {dettatoSettings,readDettatoSettings,isNative,saveRun} from '../core/native-dettato.js';
import {convertRecoverable,recoveryInbox,readCpuChoice,saveCpuChoice} from '../core/transcribe-recovery.js';
import { guideActions } from '../core/guide_actions.js';
import TranscribeModelBar from '../components/TranscribeModelBar.vue';
import { focusMenuButton } from '../core/menu.js';
import ModelCatalogLinks from '../components/ModelCatalogLinks.vue';
import { rememberModelRun } from '../core/resource-models.js';
import { arrangeBytes,generateTakes,takeOptions,takeDigest } from '../core/creation/takes.js';
import { inspectionModels,inspectTake } from '../core/creation/inspection.js';
import { catalogId, pianoOptions, drumStrategy } from '../core/transcribe-models.js';
import { migrateTranscribeQueue } from '../core/transcribe-migration.js';
import { onActivated, onDeactivated } from 'vue';
import { useCreationStore } from '../stores/creation.js';
import { cacheFeedback, readSource } from '../core/creation/repository.js';
import { ensureAudio } from '../audio.js';
import { takeConversion } from '../core/format-handoff.js';
import { checkOutput, deliverMidi } from '../core/transcription-delivery.js';
import { recordingForTool } from '../core/media-library/workflow.js';
import { useListening } from '../stores/listening.js';
import TranscriptionSource from '../components/audio/TranscriptionSource.vue';
import { engineHint, executionLabel, executionRequestedLabel, missingPythonModule } from '../core/engineHint.js';
import { queueProjectImport } from '../core/project_import_queue.js';
import { themeColor } from '../core/palette.js';
// 转录视图：音频 → MIDI（本地 Python 引擎，桌面端通过 fuBridge 桥接）
import { ref, reactive, computed, watch, nextTick, onMounted, onBeforeUnmount } from 'vue';
import Icon from '../components/Icon.vue';
import CreationHeading from '../components/creation/CreationHeading.vue';
import LogPanel from '../components/LogPanel.vue';
import AiStudio from '../components/AiStudio.vue';
import StudioMidiButton from '../components/StudioMidiButton.vue';
import { useAppStore } from '../stores/app';
import { usePlaylistStore } from '../stores/playlist';
import { clamp, esc, fmtTime } from '../core/util.js';
import { t } from '../core/i18n.js';
import { confirmModelDownload } from '../core/model-terms.js';
import { playDoneChime } from '../core/sfx.js';
import NumSlider from '../components/NumSlider.vue';
import QueueOrder from '../components/creation/QueueOrder.vue';
import {drainPending,jobPositions,mediaInput,reorderJobs,sourceKey} from '../core/creation-queue.js';
import { isFileDrag, leftDropZone, watchFileOffer } from '../core/creation/file-drop.js';
import { fidelityDefaults, normalizeFidelity, fidelityOptions, canReviewDrums } from '../core/transcribe-fidelity.js';
import { parseMidi, buildSong, encodeMidi } from '../core/midi.js';

const app = useAppStore();
const library = useListening();
const playlist = usePlaylistStore();
const creation = useCreationStore();
const toast = (m, t) => app.toast(m, t);
// 转录结果属于后台产物：正在播放时只入库，不抢切当前曲目（避免打断播放）
// target：队列指定的歌单 id | 'all'（只进全部曲目）| undefined（跟随当前歌单）
const setView = (v) => app.setView(v);
async function addResultToProject(it) {
  if (!it?.out || !bridge?.readBinary) { toast(t('请先完成转录并保留输出文件'), 'warn'); return; }
  try {
    // file:readBinary 经 IPC 回传的是 ArrayBuffer（只有 byteLength，没有 .length）；
    // 之前用 `!bytes.length` 判断会把合法结果当成空文件（L59「加入工程」无反应）。
    const raw = await bridge.readBinary(it.out);
    const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw || []);
    if (!bytes.byteLength) { toast(t('转录结果文件不存在或为空'), 'warn'); return; }
    queueProjectImport({ kind: 'midi', bytes, name: String(it.name || '').replace(/\.[^.]+$/, '') });
    setView('singer');
    toast(t('已发送到调教工程'), 'ok');
  } catch (e) {
    toast(t('加入工程失败：') + String((e && e.message) || e), 'warn');
  }
}

const bridge = window.fuBridge;
const recovery=ref(null),rememberRecovery=ref(false),savedCpuChoice=ref(readCpuChoice(localStorage));
const recoveryBusy=ref(false);
const gpuInbox=recoveryInbox(item=>{
  recovery.value=item; rememberRecovery.value=false;
  if(item)persistQueues();
});
onBeforeUnmount(()=>gpuInbox.close());
function answerRecovery(choice){
  const row=recovery.value;
  if(!row)return;
  const remember=rememberRecovery.value&&!row.batch&&row.canCpu;
  if(remember && ['skip','cpu'].includes(choice))savedCpuChoice.value=choice;
  gpuInbox.reply(row.id,{choice,remember});
}
function clearCpuChoice(){
  saveCpuChoice(localStorage,'');
  savedCpuChoice.value='';
}
async function managedGpuRepair(action){
  return gpuInbox.once(action,async()=>{
    if(!bridge?.gpuStatus||app.gpuInstall.active)return false;
    const status=await bridge.gpuStatus();
    const kind=status?.active || status?.selected || status?.packs?.find(p=>p.fits&&p.kind==='cuda')?.kind;
    if(!kind || !status?.kinds?.includes(kind) || kind==='rvc')return false;
    if(action==='probe'){
      const probe=await bridge.gpuActivate?.(kind);
      const caps=probe?.verified?.acceleration;
      // A broken tool-managed CUDA stack can be repaired in place. Never
      // attempt to install system drivers or introduce a new accelerator.
      if(kind!=='cuda'||!caps||(!caps.error && caps.ok!==false && caps.torchvisionPack!==false && caps.torchaudioPack!==false))
        return !!probe?.ok;
    }
    if(!bridge.gpuInstallAuto || !['cuda','cuda-legacy','xpu','dml','rocm'].includes(kind))return false;
    recoveryBusy.value=true;
    try{
      const r=await bridge.gpuInstallAuto(kind);
      if(!r?.ok&&r?.error)logLine(String(r.error),true);
      return !!r?.ok;
    }finally{recoveryBusy.value=false;}
  });
}
const retryMessages={
  retry:'正在用小批量重试 GPU', probe:'正在重新检查 GPU 增强包',
  cpu:'仅本曲切换到 CPU', repair:'正在修复已安装的 GPU 增强包',
  repairFailed:'修复未完成，请在设置中检查 GPU 增强包和驱动',
};
const isDesktop = !!(bridge && bridge.convert);

/* ---------------- 状态 ---------------- */
const mode = ref('universal');           // universal | piano | separate
let recognitionMode = 'universal';
const umodel = ref('dettato');
const msSize = ref('medium');            // MuScriptor 规格：small | medium | large
// 官方 instruments= 硬约束（对照官方 API / 第三方 --instrument）。
// 'probe' = 默认：整曲预分析后锁定（2026-10-18 A/B：音色切换 5→0、F1 0.49→0.77）；
// 'none' = 官方自动识别；逗号分隔组名 = 手动硬约束。
// 6.4.8 回退时把这一项连同其它补丁一起删了，于是模型逐 5 秒块自由改判乐器，
// 用户报「同一段旋律突然换音色、鼓点断断续续」——这里按 A/B 固化过的默认恢复。
const msInstruments = ref('adaptive');
const originalDetail=fidelityDefaults(), originalPiano=pianoOptions();
const detail = reactive({...originalDetail});
const keyDetails = reactive({...originalPiano});
const supportsPedal = computed(() => mode.value === 'piano' && ['piano_pt','piano_onnx'].includes(pmodel.value));
const showThresholds = computed(() => mode.value === 'piano' && (supportsPedal.value || pmodel.value === 'hft'));
const useModelMemory = computed(() => !(mode.value === 'piano' && pmodel.value === 'piano_onnx')
  && !(mode.value === 'universal' && umodel.value === 'dettato' && dettatoDevice.value !== 'auto'));
const modelEntries = reactive({});
const installs = reactive({});
function recordProgress(p) {
  if (!p?.id) return;
  const active = !(p.done || p.error || p.canceled || p.paused);
  installs[p.id] = { ...p, active, percent: Math.round(Number(p.percent) || 0) };
  if (!active) refreshModelStatus();
}
async function installModel(id) {
  if (!id || installs[id]?.active || !bridge?.modelDownload || !modelEntries[id]?.downloadable) return;
  const model=modelEntries[id];
  if (!await confirmModelDownload(app,model,t) || installs[id]?.active) return;
  installs[id] = { active:true, percent:0 };
  const guide=guideActions.followJob('create.engines',id,'模型正在下载，完成校验后再继续。');
  try {
    const r = await bridge.modelDownload(id, 'huggingface', !!model.termsRequired);
    if (r?.active){guide('打开模型详情，确认文件校验状态。',false,true);return;}
    if (!r?.ok && !r?.canceled && !r?.paused) toast(r?.error || t('下载失败'), 'warn');
    installs[id] = { active:false, percent:r?.ok ? 100 : 0 };
    const refreshed=await refreshModelStatus();
    const item=refreshed?.find(m=>m.id===id);
    if(r?.ok&&item?.exists&&!item.needsRepair&&(!item.builtin||item.verified)&&activeModelId.value===id)
      guide('',true,false,{ready:true});
    else guide(r?.ok?'打开模型详情，确认文件校验状态。':'下载未完成。可检查资源中心的错误提示并重试。',false,true);
  } catch (error) {
    guide('下载未完成。可检查资源中心的错误提示并重试。',false,true);
    installs[id] = { active:false };
    toast(error.message || t('下载失败'),'warn');
  }
}
function cancelInstall(id) { bridge?.modelCancel?.(id); }
const drumMethod = computed({
  get: () => drumStrategy(detail.drum_review,umodel.value,!msManual.value),
  set: value => { detail.drum_review = value; }
});
const activeModelId = computed(() => nativeMode.value ? nativeWeightId.value : mode.value === 'separate' ? sepModel.value :
  catalogId(mode.value === 'piano' ? pmodel.value : umodel.value, msSize.value));
const activeModelMissing = computed(() => nativeMode.value ?
  !modelStatus.dettato_native || !modelStatus[nativeWeightId.value] :
  mode.value !== 'separate' && modelEntries[activeModelId.value]?.downloadable && modelStatus[activeModelId.value] === false);
const useDrumPack = computed(() => mode.value === 'universal' &&
  (umodel.value === 'miros' || (umodel.value === 'muscriptor' && canReviewDrums(msInstruments.value))));

function detailPayload() {
  return fidelityOptions(umodel.value, detail, msInstruments.value, msDecode.value,
    autoBpm.value ? null : exportTempo.value);
}
/* ★ 2026-11-13 用户反馈「6.6.0 的限定乐器用不懂了」：旧界面要手打
   drums,acoustic_piano 这类英文 ID，普通用户根本不知道有哪些合法组名；
   而「清空（自动识别）」把值设成 'none' 会直接跳档、整个输入区收起来，
   于是「清空重填」变成「只能用自动识别了」。改成中文点选 + 保留自由输入，
   并把「清空」与「切回自动识别」拆成两个语义明确的按钮。 */
// 中文标签复用 i18n 里已有的乐器名词表（三语齐全），不要另造一套。
const MS_GROUPS = [
  ['voice', '人声'],
  ['drums', '鼓组'],
  ['acoustic_piano', '钢琴'],
  ['electric_piano', '电钢琴'],
  ['chromatic_percussion', '色彩打击乐'],
  ['organ', '风琴'],
  ['acoustic_guitar', '原声吉他'],
  ['clean_electric_guitar', '清音电吉他'],
  ['distorted_electric_guitar', '失真电吉他'],
  ['acoustic_bass', '原声贝斯'],
  ['electric_bass', '电贝斯'],
  ['violin', '小提琴'],
  ['string_ensemble', '弦乐组'],
  ['synth_lead', '合成主音'],
  ['synth_pad', '合成铺底'],
  ['flutes', '长笛'],
  ['trumpet', '小号'],
];
// 官方 MT3_FULL_PLUS_GROUP_NAMES 全 35 组；无效名由引擎 _valid_instruments 过滤并写日志。
const MS_GROUPS_ALL = [
  'acoustic_piano', 'electric_piano', 'chromatic_percussion', 'organ',
  'acoustic_guitar', 'clean_electric_guitar', 'distorted_electric_guitar',
  'acoustic_bass', 'electric_bass', 'violin', 'viola', 'cello', 'contrabass',
  'orchestral_harp', 'timpani', 'string_ensemble', 'synth_strings', 'voice',
  'orchestra_hit', 'trumpet', 'trombone', 'tuba', 'french_horn', 'brass_section',
  'soprano_and_alto_sax', 'tenor_sax', 'baritone_sax', 'oboe', 'english_horn',
  'bassoon', 'clarinet', 'flutes', 'synth_lead', 'synth_pad', 'drums',
];
const msMoreGroups = ref(false);
const msManual = computed(() => !['adaptive', 'probe', 'none'].includes(msInstruments.value));
const msSelected = computed(() => msManual.value
  ? String(msInstruments.value || '').split(',').map(s => s.trim()).filter(Boolean)
  : []);
function toggleMsGroup(id) {
  const cur = msSelected.value.slice();
  const i = cur.indexOf(id);
  if (i >= 0) cur.splice(i, 1); else cur.push(id);
  msInstruments.value = cur.join(',');
}
function msGroupLabel(id) {
  const hit = MS_GROUPS.find(g => g[0] === id);
  return hit ? t(hit[1]) : id;
}
// 官方解码方式：'greedy' = 官方 Quickstart 默认（贪心，结果可复现，保持不变）；
// 'sample' = 官方 use_sampling=True + temperature=0.9。2026-11-10 A/B（NightTheater
// 前 30s，medium/CPU）：采样档把「逐块漏鼓」的空块 2→0、镲占比 75%→70%，耗时相当；
// 代价是每次结果略有不同。只做可选档位，不偷偷改默认。
const msDecode = ref('greedy');
const msSegmentBatch = ref(0);
const msBeam = ref(1);
const pmodel = ref('piano_pt');          // 钢琴子模型：piano_pt | aria | transkun | hft
/* ★ Aria-AMT 需要 CUDA（2026-10-17 用户：「Aria-AMT 在转录页标注需要 CUDA」）。
   实测：没有 CUDA 时它直接抛 AssertionError: CUDA device not found，而界面只说「未下载」，
   用户会以为是模型没装。这里把"要不要 CUDA"和"当前有没有 CUDA"都摆到台面上。 */
const cudaReady = ref(false);
void (async () => {
  try {
    const b = window.fuBridge;
    if (b && typeof b.gpuStatus === 'function') {
      const st = await b.gpuStatus();
      cudaReady.value = !!(st && (st.cudaActive ?? st.cuda));
    }
  } catch (e) { /* 取不到就当没有，提示会显示出来，不会误报可用 */ }
})();
const perf = ref('quality');             // quality | balanced | fast
const perfHint = ref('');

/* 转录前降噪：默认 off（保持旧输出完全一致）。选项来自引擎 audio_chain：
   off / light（谱减）/ strong（UVR-DeNoise 模型，需资源中心下载）。
   2026-10-15 实测降噪在部分素材会增加噪声引起的假音符，所以默认关、并写明代价。 */
const denoiseMode = ref('off');
/* 显存策略（硬件相关，存 localStorage，不进参数预设）：
   auto=默认；low=低显存自动降批（推荐，避免驱动共享内存溢出慢 5–10×）；
   allow=允许驱动借用系统内存（能跑完但可能明显变慢）。 */
const memoryMode = ref(localStorage.getItem('fufumidi_memory_mode') || 'auto');
function setMemoryMode(v) {
  memoryMode.value = ['auto', 'low', 'allow'].includes(v) ? v : 'auto';
  try { localStorage.setItem('fufumidi_memory_mode', memoryMode.value); } catch (e) {}
}


// 开了以后同一音符可以挂多条弯音（颤音/滑音），**会真的落进导出的 MIDI**。
// 默认关 —— 对钢琴/鼓这类素材它只会让 MIDI 多出大量无用事件。
// ④ 批 A：引擎早就有、界面一直没入口的模型选项。默认值一律保持「原来的行为」，
// 所以不碰这些控件时输出与旧版一致（质量相关的开关默认关，见计划文档 §6）。
const exportTempo = ref(0);              // 导出 BPM（0 = 用引擎默认 120 / 自动 BPM 优先）
// ★ 2026-11-07：MuScriptor 的生成参数（采样温度 / 引导系数 / 束搜索 / 跨块延音 / 精度）、
//   乐器组约束（限定 · 自动探测 · 标签模型 · 探测段长）、节拍网格开关**全部删除**。
//   引擎已整体回退成官方用法（load_model + transcribe_to_midi 等价调用，默认参数），
//   这些开关不再有任何消费方 —— 留着只会让人以为「调了它就会变」。
const busy = ref(false);
const done = ref(false);
const progress = ref(0);
const stage = ref('');
const jobId = ref(0);
const logs = ref([]);
const lastOut = ref('');
const lastSource = ref('');
/** 最近一首转录结果的结构体检（analyzeQuality 填充；0.4.0 加时漏了声明导致批量完成 ReferenceError） */
const quality = ref(null);
let srcAudio = null,previewEpoch=0;
const previewing=ref('');
const profile=ref('auto');
const profiles=computed(()=>[
  ['auto',t('按当前参数')],['voice',t('人声')],['solo',t('独奏')],['piano',t('钢琴')],['drums',t('鼓组')],['mix',t('混音')],
]);
function pickProfile(){
  if(profile.value==='auto')return;
  if(profile.value==='piano'){
    mode.value='piano';pmodel.value='piano_pt';
  }else{
    const multi=['mix','drums'].includes(profile.value);
    const supported=['muscriptor','miros','dettato','yourmt3'].find(id=>modelStatus[id]||
      id==='muscriptor'&&['medium','small','large'].some(s=>modelStatus['muscriptor_'+s]));
    if(multi&&!supported){
      toast(t('未找到多乐器模型。可在资源页安装后再试，当前设置已保留。'),'warn');
      profile.value='auto';return;
    }
    mode.value='universal';
    if(multi && supported==='muscriptor') msSize.value=['medium','small','large'].find(s=>modelStatus['muscriptor_'+s])||'medium';
    umodel.value=multi?supported:'dettato';
  }
}
const doneInfo = ref('');
const dettatoDevice = ref('auto');
const nativePrecision=ref('f16'),nativeIndex=ref('');
const nativeMode=computed(()=>mode.value==='universal'&&umodel.value==='dettato'&&
  ['native-cpu','vulkan'].includes(dettatoDevice.value));
const nativeWeightId=computed(()=>'dettato_'+nativePrecision.value);
function selectedDettato(){return dettatoSettings(dettatoDevice.value,nativePrecision.value,nativeIndex.value);}
const gpuState = ref(null);
const vramPlan = computed(() => {
  const g = gpuState.value;
  if (!g?.memory_plans || !/^(cuda|xpu)(:|$)/.test(g.device || '')) return null;
  const mode = memoryMode.value === 'low' ? 'fast' : perf.value;
  return (memoryMode.value === 'allow' && g.memory_borrow?.[mode]) || g.memory_plans[mode];
});
const gpuInfo = ref('');
const gpuDetail = ref('');          // 驱动版本 / 共享显存回退支持（P2 驱动检测）
const umBusy = ref(false);
const umResult = ref('');          // CUDA 统一内存实验输出（P2 实验，不改变转录）

/* ---------------- 模型下载状态（用于标记哪些模型已安装） ---------------- */
// Unknown until the local catalog has been read.
const modelStatus = reactive({});
const outputPolicy=ref('dual'),arrangementStep=ref(4),arrangementStrength=ref(45);
function outputSettings(){
  return {output_policy:outputPolicy.value,arrangement_step:arrangementStep.value,
    arrangement_strength:arrangementStrength.value,review_mode:reviewMode.value,review_model:reviewModel.value};
}
const reviewMode=ref('smart'),reviewModel=ref('auto');
const reviewJobs=new Map();
function stopReview(it){
  it.skipReview=true;
  const job=reviewJobs.get(it.id);
  if(job)void bridge.cancel(job);
}
function reviewStatus(info){
  const label={unavailable:'缺少合适的辅助模型，已保留主结果',clear:'未发现需追加识别的片段',
    tooLarge:'原音较长，请在校对页选段复核',manual:'可在校对页手动复核',partial:'部分复核未完成，已保留主结果',
    canceled:'已取消复核，主结果已保留',ready:'复核候选已就绪',failed:'复核未完成，已保留主结果'};
  return [t(label[info.state]||'正在复核选段…'),info.voices?t('音色存疑')+' × '+info.voices:'',info.aux,
    info.total?((info.index||info.count||0)+'/'+info.total):'',info.device,info.elapsed?info.elapsed+' ms':''].filter(Boolean).join(' · ');
}
async function inspectCandidates(it,cfg,checked,evidence){
  it.skipReview=false;it.inspecting=true;
  try{
    it.review.inspection=await inspectTake({cfg,item:it,bytes:checked.checkedMidi.bytes,evidence,installed:modelStatus,bridge,
      canceled:()=>it.skipReview||cancelAll.value,
      update:info=>{reviewJobs.set(it.id,info.id);it.review.inspection=info;}});
  }catch(error){
    it.review.inspection={state:'failed',error:String(error.message||error).slice(0,180)};
    logLine(reviewStatus(it.review.inspection)+' · '+it.review.inspection.error,true);
  }finally{it.inspecting=false;reviewJobs.delete(it.id);}
}
const sourceChords=ref(false);
async function refreshModelStatus() {
  try {
    if (bridge && bridge.modelList) {
      const arr = await bridge.modelList() || [];
      for (const m of arr) {
        if (!m?.id) continue;
        modelEntries[m.id] = m;
        modelStatus[m.id] = !!m.exists && !m.needsRepair;
        if (m.id==='piano_transcription')modelStatus.piano_pt=modelStatus[m.id];
        if (m.active && !installs[m.id]?.active) installs[m.id] = { active:true, percent:0 };
      }
      // 音频处理可选模型（分离 + 修复·VR）：kind 为 separate（人声分离）或 other（修复·VR）均可选用
      const sepArr = (arr || []).filter(m => m.kind === 'separate' || m.kind === 'other').map(m => ({ ...m }));
      sepModels.value = sepArr;
    if (!sepArr.some(m => m.id === sepModel.value)) {
      sepModel.value = (sepArr.find(m => m.exists && m.sepReady!==false) || sepArr[0] || {}).id || '';
      if (sepModel.value) applyMsPresetForModel(sepModel.value);
    }
      return arr;
    }
  } catch (e) {}
}
function modelInstalled(key) {
  // 返回 true（已就绪）/ false（未下载）/ null（未知）
  return modelStatus[key] === true || modelStatus[key] === false ? modelStatus[key] : null;
}
// 当前激活模型的可读名称（供日志标注）
function currentModelLabel() {
  if (mode.value === 'separate') return currentSep.value?.name || t('音频处理');
  if (mode.value === 'piano' && pmodel.value === 'piano_onnx') return 'Piano CRNN · ONNX';
  if (mode.value === 'universal' && umodel.value === 'dettato') return nativeMode.value?'Dettato.cpp · '+selectedDettato().dettato_native.toUpperCase()+' · '+nativePrecision.value.toUpperCase():'Dettato';
  if (mode.value === 'universal') {
    if (umodel.value === 'muscriptor') return 'MuScriptor ' + msSize.value.toUpperCase();
    if (umodel.value === 'yourmt3') return 'YourMT3+';
    if (umodel.value === 'miros') return 'MIROS';
    return umodel.value;
  }
  // piano
  if (pmodel.value === 'hft') return 'hFT-Transformer';
  if (pmodel.value === 'piano_pt') return 'piano-transcription';
  return pmodel.value === 'aria' ? 'Aria-AMT' : pmodel.value === 'transkun_v2_aug' ? 'TransKun V2 Aug' : 'Transkun';
}


const drumtoast = false;
const sepModel = ref('demucs_htdemucs');           // 音频处理模型 id
const sepModels = ref([]);                          // 可选模型列表（含介绍/安装态）
const sepPickerOpen = ref(false);                   // 模型选择抽屉
const currentSep = computed(() => sepModels.value.find(m => m.id === sepModel.value));
function sepKindIcon(m) { return (m && m.id !== 'demucs_htdemucs') ? 'mic' : 'music'; }
// ★ 别复用 '修复·VR' —— 那个 key 在 i18n 里是「恢复默认」按钮的文案
//   （EN 译成 "Repair · Restore defaults"），用在这里英文/日文都是错的。凡「模型类别」一律走下面两条。
// 分类按**用途**判，不按 manifest 分类：vr 分类里既有 UVR-DeNoise（修复）也有 1_HP-UVR（人声分离），
// 全塞进一个标签下用户找不到东西；名字本身是可靠的判据（模型名都写明 Denoise / De-Echo / DeReverb）。
function sepPurposeOf(m) {
  if (m?.splitCat==='multi' || /^(?:scnet-(?:tran|masked)|htdemucs)/i.test(m?.arch || '')) return 'multi';
  const s = String((m && m.name) || '') + ' ' + String((m && m.id) || '');
  return /denoise|de-?echo|dereverb|noise/i.test(s) ? 'repair' : 'separate';
}
function sepKindName(m) { return sepPurposeOf(m) === 'multi' ? t('多轨分离') : sepPurposeOf(m) === 'repair' ? t('修复 · 去噪') : t('人声分离'); }
/* ---------------- 模型选择抽屉：搜索 + 分类 + 只看已下载 ---------------- */
// 模型目录里 vocal / multi / single / vr 全列出来有几十条，单列长列表滚半天才找到目标。
const sepQuery = ref('');
const sepCat = ref('all');            // all | separate（人声分离） | other（修复 · 去噪）

const sepOnlyReady = ref(false);
function sepCatOf(m) { return sepPurposeOf(m); }
const sepModelsFiltered = computed(() => {
  const q = sepQuery.value.trim().toLowerCase();
  return sepModels.value.filter((m) => {
    if (!m.exists && String(m.sepWhy || '').includes('下载后也用不了')) return false;
    if (sepCat.value !== 'all' && sepCatOf(m) !== sepCat.value) return false;
    // 「只显示可用」= 已下载 **且** 能真跑起来（缺配置的排除掉）
    if (sepOnlyReady.value && !(m.exists && m.sepReady !== false)) return false;
    if (!q) return true;
    return [m.name, m.arch, m.use, m.note, m.id].some((v) => String(v || '').toLowerCase().includes(q));
  });
});
const sepCatCounts = computed(() => {
  const c = { all: sepModels.value.length, separate: 0, repair: 0, multi: 0 };
  for (const m of sepModels.value) c[sepCatOf(m)]++;
  return c;
});
// VR / UVR 去噪模型的音轨名来自权重本身（pymss 的 primary/secondary_stem，通常「Noise / No No Noise」），
// 不是人声/伴奏那一套 —— 面板上别再摆出「人声 / 伴奏」让用户以为能选。
const sepIsVr = computed(() => /(^|[^a-z])(vr|uvr)/i.test(String((currentSep.value && currentSep.value.arch) || '')));
function closePickers(e) {
  if (e?.defaultPrevented || e?.isComposing) return;
  e?.preventDefault();
  e?.stopPropagation();
  sepPickerOpen.value=false;
  presetMgrOpen.value=false;
}
function pickSep(m) {
  if (!m || locked.value || mode.value!=='separate') return;
  if (!m.exists) { toast(t('该模型未下载，请先到') + t('模型管理') + t('下载'), 'warn'); return; }
  // 已下载但跑不动（缺 .yaml 配置）的模型：在这里拦住并说清原因，
  // 不要等用户点了「开始分离」才在引擎里炸「该模型缺少配置文件」。
  if (m.sepReady === false) {
    const why = String(m.sepWhy || '');
    toast(t('该模型暂时不可用：') + (why.indexOf('配置') >= 0 ? t('缺少配置文件（本机没有它的 .yaml，下载后也加载不了）') : t('未下载')), 'warn');
    return;
  }
  sepModel.value = m.id;
  msStems.value = [];      // 空 = 输出该模型全部音轨
  applyMsPresetForModel(m.id);
  sepPickerOpen.value = false;
}
function fmtSize2(b) {
  if (!b) return '—';
  if (b >= 1e9) return (b / 1e9).toFixed(2) + ' GB';
  if (b >= 1e6) return (b / 1e6).toFixed(0) + ' MB';
  return (b / 1024).toFixed(0) + ' KB';
}
const onset = ref(0.5);
const frame = ref(0.3);

/* ---------------- 音频处理（MSST 分离）面板 ---------------- */
const sepFile = ref('');              // 待分离音频
const sepDur = ref(0);                // 待分离音频时长(s)
const sepBusy = ref(false);
const sepProgress = ref(0);
const sepStage = ref('');
const sepMissingModule = ref('');
const sepStartAt = ref(0);
const sepOutputs = ref([]);
const sepOutDir = ref('');
const sepLogs = ref([]);
const sepJobId = ref(0);
const sepCanceled = ref(false);        // 用户点了「取消分离」——结束时要说"已取消"，不许报"失败"
const advOpen = ref(true);

/* ---------------- 模式切换：方向 + 整页高度过渡 ----------------
   为什么还要管"整页高度"：三种模式的内容高度差好几百像素（音频处理比通用识别矮 ~360px，
   展开高级参数时差得更多）。只做淡入淡出的话，新内容一挂上整页会"咯噔"跳一下 —— 那正是
   "切换太突兀"的来源。做法是经典的 FLIP：切之前把整页高度钉在旧值，等新内容挂上后量出新高度，
   再用 height 的 transition 平滑滑过去；期间 overflow: hidden 把溢出裁掉。 */
const pageEl = ref(null);
const MODE_ORDER = ['universal', 'piano', 'separate'];
const swapDir = ref('fwd');            // fwd=往后切（右侧进） / back=往回切（左侧进）
let _flipToken = 0;
let _flipH0 = 0;
let _flipSafety = 0;

function _clearFlip() {
  const el = pageEl.value;
  if (!el) return;
  el.style.transition = '';
  el.style.height = '';
  el.style.overflow = '';
}

watch(mode, (nv, ov) => {
  if(nv!=='separate')recognitionMode=nv;
  stopSourceAudio();
  swapDir.value = MODE_ORDER.indexOf(nv) >= MODE_ORDER.indexOf(ov) ? 'fwd' : 'back';
  const el = pageEl.value;
  if (!el) return;
  const token = ++_flipToken;
  _flipH0 = el.offsetHeight;
  el.style.overflow = 'hidden';
  el.style.height = _flipH0 + 'px';
  // 安全网：万一 Transition 没跑（没有动画/被跳过），900ms 后一定要把内联样式清掉
  window.clearTimeout(_flipSafety);
  _flipSafety = window.setTimeout(() => { if (token === _flipToken) _clearFlip(); }, 900);
});

/* ★ 时机要用 Transition 的事件，不能靠"等 150ms"猜：out-in 里如果离场还没结束，
   pageEl.scrollHeight 量到的仍是旧内容的高度（实测会误判成"高度没变"而直接跳变）。 */
async function onSwapLeft() {
  const el = pageEl.value;
  if (!el) return;
  const token = _flipToken;
  await nextTick();                          // 这一刻新内容刚挂上
  if (token !== _flipToken || !el.isConnected) return;
  // ★ 量"内容自然高度"不能用 scrollHeight：高度被钉在旧值上时，scrollHeight 取的是
  //   max(内容, 已钉高度) —— 变矮的情况会量到旧值，于是误判成"高度没变"而直接跳变（实测）。
  //   先临时 height:auto 量一次再钉回去，中间是同步的、不会闪。
  el.style.height = 'auto';
  const h1 = el.offsetHeight;
  el.style.height = _flipH0 + 'px';
  if (Math.abs(h1 - _flipH0) < 2) { _clearFlip(); return; }
  void el.offsetHeight;                      // 强制回流：让下面的 transition 从 _flipH0 起跑
  // 2026-12-26：高度过渡也走全局弹簧曲线（原为写死 .34s / cubic-bezier），清理时机按实际时长算
  el.style.transition = 'height var(--spring-dur-base, .38s) var(--spring-ease-base, cubic-bezier(.22,.7,.28,1))';
  el.style.height = h1 + 'px';
  const durMs = Math.round((parseFloat(getComputedStyle(el).transitionDuration) || 0.4) * 1000);
  window.setTimeout(() => { if (token === _flipToken) _clearFlip(); }, Math.max(400, durMs + 60));
}
// MSST 推理参数（无预设体系，逐项独立）
const msChunk = ref(926100);          // 分块大小（样本数，建议 44100 整数倍）
const msOverlap = ref(4);             // 重叠数 N → step = chunk // N
const msBatch = ref(2);               // 批次大小
const msNormalize = ref(true);        // 音频归一化
const msTta = ref(false);             // 启用 TTA
const msFormat = ref('wav');          // wav / flac / mp3
const msStems = ref([]);              // 勾选的输出音轨（空=全部）
const chunkSec = computed({
  get: () => Math.max(1, Math.round(msChunk.value / 44100)),
  set: v => { msChunk.value = Math.max(1, Math.round(v || 1)) * 44100; },
});

// ★ 模块作用域里的 t() 会被冻结在启动语言上（语言切换只重渲染，不重跑模块）。
//   这类表一律写成函数，渲染时求值 —— 下同（MODE_NAMES / PERF_NAMES / WEB_BUILTIN_PRESETS）。
const SEP_STEM_LABELS = () => ({ vocals: t('人声'), other: t('其他'), instrumental: t('伴奏'), drums: t('鼓组'), bass: t('贝斯'), guitar: t('吉他'), piano: t('钢琴') });
function sepStemLabel(s) { return SEP_STEM_LABELS()[s] || s; }
function sepArchStems(arch) {
  const a = String(arch || '').toLowerCase();
  if (a.includes('drumsep')) return ['drums', 'other'];
  if (/^scnet-(tran|masked)$/i.test(a)) return ['vocals', 'drums', 'bass', 'other', 'instrumental'];
  if (a.includes('htdemucs') || a.includes('demucs')) return ['drums', 'bass', 'other', 'vocals'];
  return ['vocals', 'other'];
}
const msStemOptions = computed(() => sepIsVr.value ? [] : sepArchStems(currentSep.value && currentSep.value.arch));
function toggleStem(s) { const i = msStems.value.indexOf(s); if (i >= 0) msStems.value.splice(i, 1); else msStems.value.push(s); }
function allStems() { msStems.value = msStemOptions.value.slice(); }
function logSep(txt, isErr) { sepLogs.value.push({ txt, isErr: !!isErr }); if (sepLogs.value.length > 200) sepLogs.value.splice(0, sepLogs.value.length - 200); }
async function pickSepFile() {
  if (sepBusy.value || selecting.value) return;
  if(!bridge?.pickAudio)return toast(t('请使用桌面版 FuFumidi 选择音频'),'warn');
  selecting.value=true;
  try {
    const path=await bridge.pickAudio();
    if(path&&mode.value==='separate')selectSeparateFile(path);
  } catch(err){toast(t('选择音频失败：')+String(err.message||err),'warn');}
  finally{selecting.value=false;}
}
function resetSeparateResult() {
  sepProgress.value = 0; sepLogs.value = []; sepOutputs.value = [];
  sepOutDir.value = ''; sepStage.value = ''; sepMissingModule.value = '';
}
let separationSource=null;
function selectSeparateFile(p,recording=null) {
  if (sepBusy.value || !p) return;
  if(!recording&&sourceKey(p)===sourceKey(sepFile.value)){
    toast(t('已跳过队列中的重复文件'),'info');return;
  }
  stopSourceAudio();
  resetSeparateResult();
  separationSource=recording;
  sepFile.value = p; sepDur.value = recording?.duration||0; stemCue.value = 0;
  if(recording)sepProbeId++;
  else decodeSepDur(p);
  nextTick(() => previewWave(p));
}
let sepProbeId = 0;
async function decodeSepDur(p) {
  const id = ++sepProbeId;
  const current = () => id === sepProbeId && sepFile.value === p;
  // ★ 先问主进程（ffmpeg 读头信息，毫秒级、不占内存）。以前无条件 readBinary + decodeAudioData：
  //   1.4 GB 的演唱会 flac 会把整文件读进渲染进程再解码，界面直接假死（长音频分离必踩）。
  try {
    if (bridge && bridge.audioDuration) {
      const r = await bridge.audioDuration(p);
      if (!current()) return;
      if (r?.ok && Number.isFinite(r.seconds) && r.seconds > 0) { sepDur.value = r.seconds; return; }
    }
  } catch (e) {}
  // 兜底：只有拿不到时长的小文件才走解码（>48MB 直接放弃，别把内存撑爆）
  try {
    if (!current()) return;
    const buf = await bridge.readBinary(p, 48 * 1024 * 1024);
    if (!current() || !buf) return;
    // IPC 返回 ArrayBuffer（只有 byteLength）；用 .length 比较恒为 false，会绕过 48MB 保护。
    const bufBytes = buf.byteLength ?? buf.length ?? 0;
    if (bufBytes > 48 * 1024 * 1024) return;
    const AC = window.AudioContext || window.webkitAudioContext; const actx = new AC();
    await new Promise(res => { try { actx.decodeAudioData(buf.slice(0), ab => { if (current()) sepDur.value = ab.duration || 0; res(); }, () => res()); } catch (e) { res(); } });
    if (actx.close) actx.close();
  } catch (e) {}
}
// 长音频（预计 > 30 分钟）要提前说清楚：主进程已放宽超时（无进展 20 分钟才判卡死），
// 不然用户会以为程序挂了（2026-10-17 实测：演唱会 FLAC 被判「引擎执行超时」）。
const sepLong = computed(() => { const s = sepEstSec(); return !!s && s > 30 * 60; });
// 单轨降噪模型（denoise_*，training.target_instrument 非空）不是分离模型：输出≈原音，先说明白
const sepIsDenoise = computed(() => /^denoise[_-]/i.test(String(sepModel.value || '')));
function sepEstSec() {
  if (!sepDur.value) return null;
  // Free VRAM alone does not mean the separation model can run on a GPU.
  const isGpu = /^(cuda|xpu|mps|privateuseone)(:|$)/.test(gpuState.value?.device || '');
  let rtf = isGpu ? 1.5 : 10;   // GPU(如 5060)≈0.65x 实时；CPU 兜底较大
  if (currentSep.value && /scnet|htdemucs|mdx23c|apollo/i.test(currentSep.value.arch || '')) rtf = isGpu ? 1.2 : 6;
  if (msTta.value) rtf *= 3;
  return sepDur.value * rtf;
}
function showSeparateError(msg, issue) {
  sepMissingModule.value = missingPythonModule(msg);
  const hint = sepMissingModule.value
    ? t('缺少依赖') + ' · ' + sepMissingModule.value
    : engineHint(issue);
  sepStage.value = hint || t('失败');
  logSep(msg, true);
  toast(hint || msg, 'warn');
}
async function runSeparate() {
  if (!isDesktop || !bridge.separateAudio) { toast(t('请使用桌面版 FuFumidi 进行分离'), 'warn'); return; }
  if (!sepFile.value) { toast(t('请先选择要分离的音频'), 'warn'); return; }
  if (!currentSep.value || !currentSep.value.exists) { toast(t('请先选择/下载处理模型'), 'warn'); return; }
  if (msChunk.value < 44100) { toast(t('分块大小 chunk_size 至少 44100'), 'warn'); return; }
  resetSeparateResult();
  sepBusy.value = true; sepCanceled.value = false;
  sepStartAt.value = Date.now(); sepJobId.value++;
  const stems = msStems.value.length ? msStems.value.slice() : null;
  const cfg = { id: 'sep' + sepJobId.value, audio: sepFile.value, sep_model: sepModel.value,
    chunk_size: msChunk.value, num_overlap: msOverlap.value, batch_size: msBatch.value,
    normalize: msNormalize.value, tta: msTta.value, format: msFormat.value, stems };
  try {
    if(separationSource)cfg.audio=await recordingPath(separationSource);
    if(sepCanceled.value)return;
    const res = await bridge.separateAudio(cfg);
    if (res && res.ok) {
      sepOutputs.value = res.outputs || []; sepOutDir.value = res.out_dir || ''; sepProgress.value = 100; sepStage.value = [t('分离完成'), executionLabel(res.execution)].filter(Boolean).join(' · ');
      toast(t('分离完成，共 ') + (res.outputs || []).length + t(' 个音轨'), 'ok');
    } else if (sepCanceled.value || res?.canceled) {
      // 取消**不是**失败：引擎被杀掉后 onDone 会带非 0 code 回来，别把"已取消"报成"失败"
      sepStage.value = t('已取消'); toast(t('已取消分离'), 'ok');
    } else {
      const msg = (res && res.error) || t('分离失败');
      showSeparateError(msg, res?.issue);
    }
  } catch (e) {
    if (sepCanceled.value) { sepStage.value = t('已取消'); toast(t('已取消分离'), 'ok'); return; }
    showSeparateError((e && e.message) || String(e), e?.issue);
  }
  finally { sepBusy.value = false; }
}
function openSepOut() { if (sepOutDir.value && bridge.openOutput) bridge.openOutput(sepOutDir.value); else toast(t('请使用桌面版打开输出文件夹'), 'warn'); }
function addSepToProject(o) {
  if (!o) return;
  queueProjectImport({
    kind: 'audio', path: String(o),
    fileName: String(o).split(/[\\/]/).pop() || 'stem.wav',
    durationMs: Math.round((Number(sepDur.value) || 0) * 1000),
  });
  setView('singer');
  toast(t('已发送到调教工程'), 'ok');
}
/* 取消分离：主进程 engine:cancel 杀的正是 convertChildren 里登记的 'sep<N>'（见 main/task-queue.js），
   面板以前没给按钮 —— 长曲分离要等几十分钟，用户只能干看着。 */
function cancelSeparate() {
  if (!sepBusy.value) return;
  sepCanceled.value = true;
  try { if (bridge && bridge.cancel) bridge.cancel('sep' + sepJobId.value); } catch (e) {}
  sepStage.value = t('已请求取消…');
  logSep(t('已请求取消分离…'), true);
}
/* 分离结果 → 翻唱工作流：把音轨路径交给「翻唱」页（那边读 localStorage 接手），
   省掉「再选一次歌、再分离一遍」。人声/伴奏按文件名认，认不出就不带。 */
function coverFromSep() {
  const filename = path => String(path).split(/[\\/]/).pop();
  const accompaniment = /(?:^|[ _(-])(?:instrumental|accompaniment|no[ _-]?vocals?|伴奏)[ )]*\.[^.]+$/i;
  const pick = re => sepOutputs.value.find(path => re.test(filename(path))) || '';
  const inst = pick(accompaniment) || pick(/(?:^|_)other\./i);
  const vocals = sepOutputs.value.find(path => path !== inst && !accompaniment.test(filename(path)) &&
    /(?:^|[ _(-])(?:vocals?|人声)[ )]*\.[^.]+$/i.test(filename(path))) || '';
  if (!vocals || !inst) { toast(t('这里需要同时有「人声」和「伴奏」两条轨'), 'warn'); return; }
  try {
    localStorage.setItem('fufumidi_cover_prefill', JSON.stringify({ audio: sepFile.value, vocals, instrumental: inst, outdir: sepOutDir.value || '' }));
  } catch (e) { toast(String(e), 'warn'); return; }
  const app = useAppStore();
  app.setView('cover');
}

/* ---------------- MSST 参数预设（按模型保存 / 还原 / 应用） ---------------- */
const MS_PRESET_KEY = 'fufumidi_msst_presets';
const msSaved = ref([]);
const msPresetSel = ref('');
function persistMsPresets() { try { localStorage.setItem(MS_PRESET_KEY, JSON.stringify(msSaved.value)); } catch (e) {} }
function loadMsPresets() { try { const a = JSON.parse(localStorage.getItem(MS_PRESET_KEY) || '[]'); msSaved.value = Array.isArray(a) ? a : []; } catch (e) { msSaved.value = []; } }
const msPresetOptions = computed(() => msSaved.value.filter(p => p.modelId === sepModel.value));
// MSST 分离的**每模型默认参数**。判据同预设：最高质量 + 保证稳定性，不考虑速度性能。
//   · tta: true —— 引擎文档写明「小幅提升质量，推理时间 ×3」= 纯速度代价，按政策取最重的一档；
//   · format 'wav' —— 无损；
//   · stems [] —— 空 = 输出该模型全部音轨（含鼓组）。
// 切 MSST 模型时 applyMsPresetForModel 会套这套默认（用户为这个模型存过预设就用用户的）。
const msDefaults = () => /^scnet_(?:tran|masked)$/.test(sepModel.value)
  ? { chunk:485100, overlap:sepModel.value === 'scnet_tran' ? 2 : 4, batch:1, normalize:false, tta:false, format:'wav', stems:[] }
  : { chunk:926100, overlap:4, batch:2, normalize:true, tta:true, format:'wav', stems:[] };
function collectMsParams() { return { chunk: msChunk.value, overlap: msOverlap.value, batch: msBatch.value, normalize: msNormalize.value, tta: msTta.value, format: msFormat.value, stems: msStems.value.slice(), chunkSec: chunkSec.value }; }
function applyMsParams(params) {
  const d = msDefaults();
  msChunk.value = Math.max(44100, Math.round(params.chunk || d.chunk));
  msOverlap.value = Math.max(1, Math.round(params.overlap || d.overlap));
  msBatch.value = Math.max(1, Math.round(params.batch || d.batch));
  msNormalize.value = typeof params.normalize === 'boolean' ? params.normalize : d.normalize;
  msTta.value = !!params.tta;
  msFormat.value = ['wav', 'flac', 'mp3'].includes(params.format) ? params.format : d.format;
  msStems.value = Array.isArray(params.stems) ? params.stems.slice() : [];
}
function applyMsPresetForModel(id) {
  const saved = msSaved.value.filter(p => p.modelId === id).sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
  const p = saved[0];
  if (p) { applyMsParams(p.params); msPresetSel.value = p.name; }
  else { applyMsParams(msDefaults()); msPresetSel.value = ''; }
}
async function saveMsPreset() {
  if (!currentSep.value) { toast(t('请先选择处理模型'), 'warn'); return; }
  const def = msDefaults();
  if (msChunk.value === def.chunk && msOverlap.value === def.overlap && msBatch.value === def.batch && msNormalize.value === def.normalize && !msTta.value && msFormat.value === def.format && !msStems.value.length) {
    toast(t('当前参数即为默认，无需保存'), 'warn'); return;
  }
  const name = await app.promptDialog({ title: t('保存「') + currentSep.value.name + t('」参数预设'), value: '' });
  if (!name || !name.trim()) return;
  msSaved.value.push({ name: name.trim(), modelId: sepModel.value, params: collectMsParams(), savedAt: Date.now() });
  persistMsPresets(); msPresetSel.value = name.trim();
  toast(t('参数预设已保存'), 'ok');
}
function applyMsPreset() {
  const p = msPresetOptions.value.find(x => x.name === msPresetSel.value);
  if (!p) { toast(t('请选择已保存的预设'), 'warn'); return; }
  applyMsParams(p.params); toast(t('已应用预设：') + p.name, 'ok');
}
function resetMsParams() { applyMsParams(msDefaults()); msPresetSel.value = ''; toast(t('已还原默认参数'), 'ok'); }
function delMsPreset() {
  if (!msPresetSel.value) return;
  msSaved.value = msSaved.value.filter(p => !(p.modelId === sepModel.value && p.name === msPresetSel.value));
  persistMsPresets(); msPresetSel.value = ''; toast(t('预设已删除'), 'ok');
}
const minNote = ref(128);
const mergeGap = ref(30);
const pedal = ref(true);
const drums = ref(false);
const stemExport = ref(false);
const stemFormat = ref('wav');
// 降噪：2026-10-15 实测两档降噪都会增加噪声引起的假音符（12 dB 素材 1 → 14/39），
// 所以默认关闭；2026-10-18 用户要求补回选项，高级参数里提供 off/light/strong 并写明代价。
// 电平统一恒定执行（audio_chain 的 −16 dBFS），不设开关。
const autoBpm = ref(true);   // 默认开启：转写出的 MIDI 按源音频自动测速，播放/导出与原曲速度一致

// 转录队列（**当前激活队列**的条目；多队列见下方「多队列」一节）
const queue = reactive([]);
let nextId = 1;
const sort = ref('default');
const running = ref(false);
const paused = ref(false);
const cancelAll = ref(false);
let countWaitingCancellation=null;
const currentJobId = ref(null);
/* 运行中的队列 id：运行中允许切换**视图**，但正在跑的队列始终是这个 id；
   顺序转录（chainMode）默认关，用户显式打开后才会一个队列接一个队列跑。 */
const runningQueueId = ref(0);
const chainMode = ref(false);
try { chainMode.value = localStorage.getItem('fufumidi_chain_queues') === '1'; } catch (e) {}
function setChainMode(v) {
  chainMode.value = !!v;
  try { localStorage.setItem('fufumidi_chain_queues', chainMode.value ? '1' : '0'); } catch (e) {}
}
let userPinnedQueue = false;     // 运行中用户手动切过视图 → 顺序转录不再自动跟随 */
function pendingItemsOf(q) { return (q && Array.isArray(q.items) ? q.items : []).filter((i) => i.status === 'pending'); }
/** 顺序转录的队列顺序：从当前激活队列开始、按列表顺序绕一圈 */
function queueOrderFrom(activeId) {
  const list = queues.slice();
  const i = list.findIndex((q) => q.id === activeId);
  if (i > 0) return list.slice(i).concat(list.slice(0, i));
  return list;
}

// 音频信息 + 波形
const audioInfo = ref('');
const duration = ref(0);
const audioPath = ref('');
const waveEl = ref(null);
const waveBox = ref(null);

// 参数预设
const presets = reactive({ list: [], builtins: [] });
const presetSel = ref('');
const presetMgrOpen = ref(false);
// 预设按**模型**归属（见下方「参数预设」一节）
let presetApplying = false;      // 正在套用预设 → watch 不要再插一脚（防回环）
let lastModelKey = '';           // 上次的模型键，用来判断"模型真的换了"

/* ---------------- 多队列：每个队列各自带一份「模型 + 参数」设置 ----------------
 * 用户要求（2026-10-14）：转录队列要能建多个，用来区分**用什么模型、用什么参数**。
 * 设计：队列 = { 名字, 模型选择, 参数快照, 条目 }。
 *   · 切队列 = 先把当前界面的模型/参数存回旧队列（snapshotIntoQueue），
 *     再把新队列的设置加载到界面（loadQueueSettings）—— 于是"切队列"就是"切模型与参数"；
 *   · 参数快照直接用 P1 的 collectPresetParams / applyPresetParams，**不另立一套序列化**；
 *   · 运行中禁止切/新建/删除队列（半路换设置会让同一批条目用两套参数，结果无法解释）。
 */
const QUEUES_KEY = 'fufumidi_queues_v1';
const queues = reactive([]);
const activeQid = ref(0);

// 智能修正
const rf = reactive({ audio: '', midi: '', mode: 'auto', stem: true, busy: false, jobId: 0, progress: 0, logs: [], info: '' });

const MODE_NAMES = () => ({ universal: t('通用识别'), piano: t('钢琴专用'), separate: t('音频处理') });
const PERF_NAMES = () => ({ quality: t('最高质量'), balanced: t('均衡'), fast: t('低配省资源') });
// ★ 每个档位下面必须写清代价（用户原则：不许只给开关不给代价说明）。
//   注意 fast 的真实语义是「资源最少」，在正常机器上它**比 quality 慢** ——
//   引擎侧 PERF_MODES/PERF_BATCH 就是「quality 全核+批量32 / fast 2核+批量8」。
const PERF_DESC = () => ({
  quality: t('全部核心 + 最大批量：同一台机器上最快，占内存/显存最多'),
  balanced: t('限制到 4 核、批量减半：折中'),
  fast: t('限制到 2 核 + 最小批量：低配/小显存机器更稳，正常机器上会更慢'),
}[perf.value] || '');

/* ★ 2026-11-07：原「速度组」（束搜索宽度 / 计算精度）两项都随 MuScriptor 回退删除，
 *   组标题的 showSpeedGroup 判断一并去掉。以后再加「只花时间、不改结果」的控件时，
 *   记得同时加回它的显隐判断，别留下「只有标题、没有控件」的空组。 */

// 模型键 → 内置默认预设名。★ 权威表在 engine/presets.py:MODEL_DEFAULT_PRESET，
// 桌面端由 presets.list 下发（model_defaults）；下面这份是**网页版兜底**（无桥接时用），
// 两边名字必须逐字一致，否则网页版「切模型自动套默认」找不到预设。
const WEB_MODEL_DEFAULTS = () => ({
  yourmt3: 'YourMT3+ · 最优',
  miros: 'MIROS · 最优', dettato:'Dettato', piano_onnx:'Piano CRNN · ONNX',
  muscriptor_small: 'MuScriptor · 最优',
  muscriptor_medium: 'MuScriptor · 最优',
  muscriptor_large: 'MuScriptor · 最优',
  piano_pt: '钢琴 · 最优',
  aria: 'Aria-AMT · 最优',
  transkun: 'Transkun · 最优', transkun_v2_aug:'TransKun V2 Aug',
  hft: 'hFT-Transformer · 最优',
  separate: '分离 · 最优',
});

// 网页版内置预设（与 engine/presets.py 的 _builtin_presets 一一对应；名字必须逐字一致）。
// 无桥接时 loadPresets 用这份数据填充，避免「应用预设」因列表为空而失效。
// 判据同引擎侧：最高质量 + 保证稳定性，不考虑速度性能（perf=quality / fp32 / 中性解码值）。
const WEB_BUILTIN_PRESETS = () => {
  const common = {
    tempo: 0, perf: 'quality',
    auto_bpm: true, denoise_mode: 'off',
  };
  const piano = {
    onset_threshold: 0.3, frame_threshold: 0.1, min_note_ms: 60, merge_gap_ms: 30,
    include_pedal: true, perf: 'quality',
    auto_bpm: true, denoise_mode: 'off',
  };
  return [
    { name: 'YourMT3+ · 最优', mode: 'universal', params: { ...common,
      model: 'yourmt3' } },
    { name: 'MIROS · 最优', mode: 'universal', params: { ...common,
      model: 'miros' } },
    { name:'Dettato', mode:'universal', params:{...common,model:'dettato',dettato_parts:'adaptive'} },
    { name:'Piano CRNN · ONNX', mode:'piano', params:{...piano,model:'piano_onnx',merge_gap_ms:0,min_pedal_ms:120} },
    { name: 'MuScriptor · 最优', mode: 'universal', params: { ...common,
      model: 'muscriptor', model_size: 'medium',

      muscriptor_instruments: 'adaptive',
      } },
    { name: '钢琴 · 最优', mode: 'piano', params: { ...piano, model: 'piano_pt' } },
    { name: 'Aria-AMT · 最优', mode: 'piano', params: { ...piano, model: 'aria' } },
    { name: 'Transkun · 最优', mode: 'piano', params: { ...piano, model: 'transkun' } },
    { name: 'TransKun V2 Aug', mode: 'piano', params: { ...piano, model: 'transkun_v2_aug' } },
    { name: 'hFT-Transformer · 最优', mode: 'piano', params: { ...piano, model: 'hft' } },
    { name: '分离 · 最优', mode: 'separate', params: {
      onset_threshold: 0.5, frame_threshold: 0.3, minimum_note_length: 128,
      include_drums: true, stem_format: 'wav', perf: 'quality',
      auto_bpm: true } },
  ];
};

const fileInput = ref(null);

function estSec() {
  return trEstimateSec(currModelKey(), duration.value, collectPresetParams());
}
/* 转录时长估算：按模型窗口长度 + 实测「单窗口耗时」校准。
   · 每种模型先给一个窗口长度（MuScriptor 5s / 钢琴等按各自原生窗口）
   · 每次跑完一首，记录实际耗时 / 窗口数，写回本地校准表
   · 单曲、队列、多队列顺序都用同一套窗口估算，不再用固定的「倍速」猜。 */
const TR_ETA_KEY = 'fufumidi_tr_eta_v1';
const TR_WINDOW_SEC = {
  yourmt3: 5, miros: 5, dettato: 8, piano_onnx: 10,
  muscriptor_small: 5, muscriptor_medium: 5, muscriptor_large: 5,
  piano_pt: 10, aria: 30, transkun: 16, transkun_v2_aug:16, hft: 5,
};
const TR_DEFAULT_SEC_PER_WINDOW = {
  yourmt3: 10, miros: 14, dettato: 12, piano_onnx: 4,
  muscriptor_small: 6, muscriptor_medium: 11, muscriptor_large: 20,
  piano_pt: 20, aria: 30, transkun: 18, transkun_v2_aug:18, hft: 10,
};
function trWindowSec(key, params) {
  const seg = Number(params && params.segment_sec);
  if (seg > 0 && String(key).startsWith('muscriptor_')) return seg;
  return TR_WINDOW_SEC[key] || 5;
}
function trLoadEta() { try { const a = JSON.parse(localStorage.getItem(TR_ETA_KEY) || '{}'); return (a && typeof a === 'object') ? a : {}; } catch (e) { return {}; } }
let trEtaCache = trLoadEta();
const trEtaVersion = ref(0);
function trEtaKey(key) { return String(key) + '|' + String(perf.value || 'quality'); }
function trSecPerWindow(key) {
  const v = Number(trEtaCache[trEtaKey(key)]);
  return Number.isFinite(v) && v > 0 ? v : (TR_DEFAULT_SEC_PER_WINDOW[key] || 8);
}
function trEstimateSec(key, dur, params) {
  const d = Number(dur);
  if (!Number.isFinite(d) || d <= 0) return null;
  const n = Math.max(1, Math.ceil(d / trWindowSec(key, params)));
  return Math.max(2, Math.round(n * trSecPerWindow(key)));
}
function trRecordEtaWindows(key, windows, elapsedSec) {
  const n = Number(windows);
  if (!Number.isFinite(n) || n <= 0 || !Number.isFinite(elapsedSec) || elapsedSec <= 0) return;
  const actual = elapsedSec / n;
  const k = trEtaKey(key);
  const old = Number(trEtaCache[k]);
  trEtaCache[k] = old > 0 ? (old * 0.6 + actual * 0.4) : actual;
  try { localStorage.setItem(TR_ETA_KEY, JSON.stringify(trEtaCache)); } catch (e) {}
  trEtaVersion.value++;
}
function trRecordEta(key, dur, elapsedSec, params) {
  const d = Number(dur);
  if (!Number.isFinite(d) || d <= 0 || !Number.isFinite(elapsedSec) || elapsedSec <= 0) return;
  trRecordEtaWindows(key, Math.max(1, Math.ceil(d / trWindowSec(key, params))), elapsedSec);
}
const sumTime = computed(() => {
  trEtaVersion.value;
  const qs = chainMode.value ? queues : [currentQueue()];
  let total = 0;
  let any = false;
  for (const q of qs) {
    if (!q) continue;
    const key = q.modelKey || currModelKey();
    const items = (q.id === activeQid.value) ? queue : (q.items || []);
    for (const it of items) {
      if (it.status !== 'pending' && it.status !== 'running') continue;
      const dur = Number(it.duration) || (it.status === 'running' ? Number(duration.value) : 0);
      const e = trEstimateSec(key, dur, q.params || {});
      if (e == null) continue;
      any = true;
      if (it.status === 'running' && it.startedAt) {
        const elapsed = (Date.now() - it.startedAt) / 1000;
        total += Math.max(0, e - elapsed);
      } else {
        total += e;
      }
    }
  }
  return any ? t('约 ') + fmtTime(Math.max(2, Math.round(total))) : null;
});

const pendingCount = computed(() => queue.filter(i => i.status === 'pending').length);
const selecting=ref(false), confirming=ref(false);
const locked=computed(()=>running.value || busy.value || sepBusy.value || confirming.value);
watch([mode,locked],()=>closePickers());
const lockText=computed(()=>locked.value?t('处理中，设置已锁定'):'');
const canStart=computed(()=>isDesktop&&!locked.value&&!activeModelMissing.value&&
  (pendingCount.value>0 || (chainMode.value&&queues.some(q=>q.id!==activeQid.value&&pendingItemsOf(q).length))));
const mediaHint=()=>t('支持多选 · MP3 / WAV / FLAC / M4A / 视频');
const waitingForInfo=[], probingCount=ref(0);
let probingWorkers=0;
function probePending(){
  // A folder can hold 2,000 sources. Keep native probes and browser decoders bounded.
  if(probingWorkers>=2||!waitingForInfo.length)return;
  probingWorkers++;
  void (async()=>{
    try {
      while(waitingForInfo.length) {
        const [owner,item,report]=waitingForInfo.shift();
        try {
          if(queues.includes(owner)&&owner.items?.includes(item)){
            await decodeDuration(item);
            if(report && queues.includes(owner)&&owner.items?.includes(item))report(item.id,{seconds:item.duration});
          }
        } finally {probingCount.value--;}
      }
    } finally {probingWorkers--;}
  })();
}

/* ---------------- 队列 ---------------- */
function addPaths(paths,recording=null,files=null) {
  const q=currentQueue(), known=new Map();
  const report=guideActions.observe('create.queue');
  for(const item of queue)if(!recording || item.status!=='done')known.set(sourceKey(item.path),item);
  const added=[];
  for(const [index,p] of (paths||[]).entries()) {
    if(!p)continue;
    const key=sourceKey(p),existing=known.get(key);
    if(existing && (!recording || existing.status==='running' || existing.retrying))continue;
    const it={id:existing?.id??nextId++,path:p,name:String(p).replace(/^.*[\\/]/,''),status:'pending',progress:0,
      realPct:0,duration:0,out:'',note_count:0,error:''};
    if(recording){
      it.recording={audioId:recording.audioId,audioVersion:recording.audioVersion};
      it.duration=recording.duration;
      it.channels=recording.channels;
      it.sampleRate=recording.sampleRate;
    } else if(!isDesktop&&files?.[index])it._file=files[index];
    if(existing)Object.assign(existing,it);
    else queue.push(it);
    const item=existing||queue.at(-1);
    known.set(key,item);added.push(item);
    if(q&&bridge&&!item.duration){waitingForInfo.push([q,item,report]);probingCount.value++;}
    else if(report&&item.duration>0)report(item.id,{seconds:item.duration});
  }
  if(added.length) {
    saveQueue();
    probePending();probePending();
  }
  return added;
}
function batchStatus(it) {
  if(it.status==='done'&&it.delivery?.pending)return t('已生成，待入库');
  if(it.status==='running'){
    if(it.waitingForRecovery)return t('转录等待处理');
    if(it.inspecting)return t('复核中');
    if(it.analyzingHarmony && !it.finalizing)return t('原音和弦分析');
    if(it.finalizing)return t('校验与入库');
    if(it.realPct>=99)return t('收尾中');
  }
  return statusTxt(it.status);
}
function statusTxt(s) {
  return { pending: t('等待'), running: t('转录中'), done: t('完成'), error: t('失败'), canceled: t('已取消') }[s] || s;
}
/* ---------------- 多队列 ---------------- */
const MODEL_SHORT = () => ({
  yourmt3: 'YourMT3+', miros: 'MIROS', dettato: 'Dettato', piano_onnx: 'Piano CRNN · ONNX',
  muscriptor_small: 'MuScriptor Small', muscriptor_medium: 'MuScriptor Medium',
  muscriptor_large: 'MuScriptor Large', piano_pt: 'piano-transcription', aria: 'Aria-AMT',
  transkun: 'Transkun', transkun_v2_aug:'TransKun V2 Aug', hft: 'hFT-Transformer', separate: t('音频处理'),
});
function currentQueue() { return queues.find((q) => q.id === activeQid.value) || queues[0] || null; }
/* 每个队列的「转录产物加入哪个歌单」：
   ''      = 跟随当前歌单（旧队列/旧版本行为，保持兼容）
   'all'   = 只进「全部曲目」，不归入任何歌单
   其它    = 歌单 id */
function queueTarget(q) { return (q && q.playlistTarget) || ''; }
function targetName(target) {
  if (target === 'all') return t('全部曲目');
  if (!target) return t('跟随当前歌单');
  const pl = playlist.playlists.find((x) => x.id === target);
  return pl ? pl.name : t('已删除的歌单');
}
function setQueueTarget(ev) {
  const q = currentQueue();
  if (!q) return;
  q.playlistTarget = String(ev && ev.target ? ev.target.value : '');
  persistQueues();
}
/** 真正传给 importFiles 的 target；歌单被删/无效时回退旧行为（跟随当前歌单） */
function effectiveTarget(q) {
  const v = queueTarget(q);
  if (v === 'all' || v === '') return v;
  return playlist.playlists.some((x) => x.id === v) ? v : '';
}
/** 队列摘要 —— 用户要的就是"一眼看出这个队列用什么模型、什么参数跑"。 */
function queueSummary(q) {
  if (!q) return '';
  const label = MODEL_SHORT()[q.modelKey] || (MODE_NAMES()[q.mode] || '');
  return [label, q.preset].filter(Boolean).join(' · ');
}
function queueCount(q) { return (q && q.id === activeQid.value) ? queue.length : ((q && q.items) ? q.items.length : 0); }

/** 把当前界面的模型 + 参数 + 条目存回队列对象。所有 saveQueue() 都会先走这一步。 */
function snapshotIntoQueue(q) {
  if (!q) return;
  q.profile = profile.value;
  q.mode = mode.value; q.umodel = umodel.value; q.msSize = msSize.value; q.pmodel = pmodel.value;
  q.perf = perf.value; q.preset = presetSel.value;
  q.params = collectPresetParams();       // 与预设共用同一套序列化
  q.modelKey = currModelKey();
  q.items = queue.slice();
}

/** 把队列的模型 + 参数 + 条目加载到界面。 */
function loadQueueSettings(q) {
  if (!q) return;
  presetApplying = true;
  try {
    profile.value=q.profile||'auto';
    if (q.mode) mode.value = q.mode;
    if (q.umodel) umodel.value = q.umodel;
    if (q.msSize) msSize.value = q.msSize;
    if (q.pmodel) pmodel.value = q.pmodel;
    sourceChords.value = q.params?.chord_analysis === 'tsumugi';
    if (q.params) applyPresetParams(q.params, { keepModel: true });
    if (q.preset) presetSel.value = q.preset;
  } finally { presetApplying = false; }
  // 队列自带设置 → 别让「切模型自动套默认」再覆盖一遍；没有参数快照（老数据）才交给它套默认。
  // ★ watch 是异步的，所以这里必须先摆好 lastModelKey，不能只靠 presetApplying。
  lastModelKey = q.params ? currModelKey() : '';
  queue.splice(0, queue.length, ...(q.items || []));
  if (!running.value) queue.forEach((it) => { if (it.status === 'running') it.status = 'pending'; });
  autoApplyForCurrentModel();
}

function persistQueues() {
  try {
    const dump = queues.map((q) => ({
      id: q.id, name: q.name, profile:q.profile, mode: q.mode, umodel: q.umodel, msSize: q.msSize, pmodel: q.pmodel,
      perf: q.perf, preset: q.preset, modelKey: q.modelKey, params: q.params,
      migration786:q.migration786,
      playlistTarget: q.playlistTarget || '',
      // 上限 500 条/队列：localStorage 只有几 MB，别让一个超大队列把配额撑爆
      items: ((q.id === activeQid.value ? queue : (q.items || []))).map((it) => ({
        id: it.id, path: it.path, name: it.name, duration: it.duration || 0,
        checkpoint: it.status === 'done' ? undefined : it.checkpoint,
        status: ['done', 'error', 'canceled'].includes(it.status) ? it.status : 'pending',
        issue: it.status === 'error' ? it.issue : undefined,
        execution: it.status === 'done' ? it.execution : undefined,
        review: it.review, channels:it.channels, sampleRate:it.sampleRate,
        recording:it.recording, receipt:it.receipt, delivery:it.delivery,
        out: it.out || '', note_count: it.note_count || 0, error: it.error || '',
        progress: it.status === 'done' ? 100 : 0, realPct: 0,
      })),
    }));
    localStorage.setItem(QUEUES_KEY, JSON.stringify({
      v: 2, active: activeQid.value,
      nextId,
      queues: dump,
    }));
  } catch (e) {}
}

function saveQueue(){
  const q=currentQueue();
  if(running.value&&q?.id===runningQueueId.value)q.items=queue.slice();
  else snapshotIntoQueue(q);
  persistQueues();
}

function switchQueue(q) {
  if (!q || q.id === activeQid.value) return;
  if (running.value) {
    // 运行中允许切换视图：不打断正在跑的队列，也不拿当前界面覆盖运行队列的设置。
    const cur = currentQueue();
    if (cur && cur.id !== runningQueueId.value) snapshotIntoQueue(cur);
    userPinnedQueue = true;
    activeQid.value = q.id;
    loadQueueSettings(q);
    persistQueues();
    const still = (q.id === runningQueueId.value) ? t('（这就是正在转录的队列）') : t('（后台仍在转录另一个队列，完成后可切回）');
    toast(t('已切换到队列：') + q.name + still, 'ok');
    return;
  }
  snapshotIntoQueue(currentQueue());
  activeQid.value = q.id;
  loadQueueSettings(q);
  persistQueues();
  toast(t('已切换到队列：') + q.name + t('（模型与参数已同步切换）'), 'ok');
}
async function addQueue() {
  const whileRunning = running.value;
  const name = await app.promptDialog({ title: t('新建队列'), value: t('队列 ') + (queues.length + 1) });
  if (!name || !name.trim()) return;
  const old = currentQueue();
  snapshotIntoQueue(old);            // 只复制快照，不动正在跑的条目
  const q = {
    id: queues.reduce((m, x) => Math.max(m, (x.id || 0) + 1), 1),
    name: name.trim(), items: [],
    mode: mode.value, umodel: umodel.value, msSize: msSize.value, pmodel: pmodel.value,
    perf: perf.value, preset: presetSel.value, modelKey: currModelKey(),
    params: collectPresetParams(),
    playlistTarget: (old && old.playlistTarget) || '',
  };
  queues.push(q);
  if (whileRunning) {
    // 运行中只“加入队列列表”，不能切过去（切走会清空正在跑的 queue → 这一批条目丢失）。
    // 当前这一批结束后再切；设置已按当时界面复制，切过去后还能改。
    persistQueues();
    toast(t('已新建队列：') + q.name + t('（当前转录结束后可切换）'), 'ok');
    return;
  }
  activeQid.value = q.id;
  queue.splice(0, queue.length);     // 新队列从空开始（旧队列的条目已经在它自己身上了）
  snapshotIntoQueue(q);              // 但沿用当前界面的模型/参数 —— 想改直接在界面上改
  persistQueues();
  toast(t('已新建队列：') + q.name + t('（当前模型与参数已复制过来）'), 'ok');
}
async function renameQueue(q) {
  if (!q) return;
  const name = await app.promptDialog({ title: t('重命名队列'), value: q.name });
  if (!name || !name.trim()) return;
  q.name = name.trim();
  persistQueues();
  toast(t('已重命名队列'), 'ok');
}
function duplicateQueue(q) {
  if (!q) return;
  if (running.value) { toast(t('队列运行中，请先停止再复制'), 'warn'); return; }
  if (q.id === activeQid.value) snapshotIntoQueue(q);
  const copy = { ...q, id: queues.reduce((m, x) => Math.max(m, (x.id || 0) + 1), 1), name: q.name + t(' 副本') };
  copy.items = (q.items || []).map((it) => ({ ...it, id: nextId++, status: it.status === 'done' ? 'done' : 'pending', progress: it.status === 'done' ? 100 : 0 }));
  queues.push(copy);
  persistQueues();
  toast(t('已复制队列：') + copy.name, 'ok');
}
async function removeQueue(q) {
  if (!q) return;
  if (running.value) { toast(t('队列运行中，请先停止再删除'), 'warn'); return; }
  if (queues.length <= 1) { toast(t('至少要保留一个队列'), 'warn'); return; }
  if (!await app.confirmDialog({ msg: t('删除队列「') + q.name + t('」？队列里的条目会一起删掉。') })) return;
  if(running.value)return;
  const wasActive = q.id === activeQid.value;
  if (wasActive) snapshotIntoQueue(q);
  const i = queues.indexOf(q);
  if (i >= 0) queues.splice(i, 1);
  if (wasActive) {
    activeQid.value = queues[Math.min(i, queues.length - 1)].id;
    loadQueueSettings(currentQueue());
  }
  persistQueues();
  toast(t('队列已删除'), 'ok');
}

function loadQueue() {
  try {
    const raw = localStorage.getItem(QUEUES_KEY);
    if (raw) {
      const d = JSON.parse(raw) || {};
      const arr = Array.isArray(d.queues) ? d.queues.filter((q) => q && q.name) : [];
      if (arr.length) {
        queues.splice(0, queues.length, ...arr.map(q => migrateTranscribeQueue(q,d.v)));
        activeQid.value = queues.some((q) => q.id === d.active) ? d.active : queues[0].id;
        nextId = Math.max(d.nextId || 1, 1 + queues.reduce((m, q) => Math.max(m, ...(q.items || []).map((i) => i.id || 0)), 0));
        loadQueueSettings(currentQueue());
        const n = queues.reduce((s, q) => s + q.items.length, 0);
        if (n) toast(t('已恢复 ') + queues.length + t(' 个转录队列，共 ') + n + t(' 个条目'), 'ok');
        return;
      }
    }
    // 老版本只有「一个队列 + 路径数组」→ 迁移成第一个队列，别把没跑完的东西丢了
    let paths = [];
    const legacy = localStorage.getItem('fufumidi_batch_queue');
    if (legacy) { const a = JSON.parse(legacy); if (Array.isArray(a)) paths = a.filter(Boolean); }
    const q = { id: 1, name: t('默认队列'), items: [] };
    queues.push(q);
    activeQid.value = q.id;
    queue.splice(0, queue.length);
    if (paths.length) {
      q.migration786={previous:{},confirm:true};
      addPaths(paths);
      toast(t('已恢复上次未完成的转录队列，共 ') + paths.length + t(' 个'), 'ok');
    }
    localStorage.removeItem('fufumidi_batch_queue');
    saveQueue();
  } catch (e) {}
}
function removeItem(it) {
  if(locked.value||it.retrying)return;
  const i=queue.indexOf(it);
  if(i>=0)queue.splice(i,1);
  saveQueue();
}
function cancelItem(it) {
  if(!running.value||cancelAll.value||!queue.includes(it))return;
  if(it.status==='pending'){
    countWaitingCancellation?.(currentQueue(),it);
    it.status='canceled';
    saveQueue();
  } else if(it.status==='running'&&!it.cancelRequested&&!it.finalizing){
    it.cancelRequested=true;
    gpuInbox.cancel(it.id);
    Promise.resolve(bridge?.cancel?.('batch'+it.id)).catch(err=>{
      it.cancelRequested=false;
      toast(String(err.message||err),'warn');
    });
  }
}
function retryItems(items) {
  if(locked.value||!isDesktop||activeModelMissing.value)return;
  const selected=items.filter(it=>queue.includes(it)&&['error','canceled'].includes(it.status));
  if(!selected.length)return;
  for(const it of selected){
    it.status='pending';it.progress=0;it.realPct=0;it.error='';it.issue='';
  }
  void runBatch(new Set(selected.map(it=>it.id)));
}
function retryItem(it){retryItems([it]);}
function retryAll(){retryItems(queue);}
function clearDone() {
  if (running.value) { toast(t('队列运行中，请先停止'), 'warn'); return; }
  const before = queue.length;
  for (let i = queue.length - 1; i >= 0; i--) if (queue[i].status === 'done') queue.splice(i, 1);
  if (queue.length !== before) saveQueue();
}
function clearQueue() {
  if (running.value) { toast(t('队列运行中，请先取消'), 'warn'); return; }
  queue.length = 0;
  saveQueue();
  toast(t('已清空转录队列'), 'ok');
}
/* ---------------- 并行数（1-4，持久化） ---------------- */
const parallelN = ref(Math.max(1, Math.min(4, parseInt(localStorage.getItem('fufumidi_parallel') || '1', 10) || 1)));
function setParallel(n) {
  parallelN.value = Math.max(1, Math.min(4, n));
  try { localStorage.setItem('fufumidi_parallel', String(parallelN.value)); } catch (e) {}
  toast(t('并行数已设为 ') + parallelN.value + t('（下次开始转录时生效）'), 'ok');
}
const sortedQueue = computed(() => {
  const arr = queue.slice();
  if (sort.value === 'name') arr.sort((a, b) => (a.name || '').localeCompare(b.name || '', 'zh'));
  else if (sort.value === 'type') arr.sort((a, b) => (String(a.name || '').split('.').pop() || '').localeCompare(String(b.name || '').split('.').pop() || ''));
  else if (sort.value === 'duration') arr.sort((a, b) => (a.duration || 0) - (b.duration || 0));
  return arr;
});
// Display sorts do not change processing order. During work, move only
// waiting slots. Even a pointer already held cannot relocate a running item.
const queuePositions=computed(()=>jobPositions(locked.value?[]:queues.map(q=>q.id)));
const filePositions=computed(()=>jobPositions(sort.value!=='default'||confirming.value||running.value&&cancelAll.value?[]:
  queue.filter(it=>!it.retrying&&(!running.value||it.status==='pending')).map(it=>it.id)));
function invalidDrop(message){toast(message,'warn');}
function moveQueue(from,to,before){
  if(locked.value)return;
  if(reorderJobs(queues,queues.map(q=>q.id),from,to,before)){
    persistQueues();
    toast(t('队列顺序已更新'),'ok');
  }
}
function moveFile(from,to,before){
  const ids=Array.from(filePositions.value.values(),v=>v.id);
  if(reorderJobs(queue,ids,from,to,before))saveQueue();
}

const queueStat = computed(() => {
  const n = queue.length, d = queue.filter(i => i.status === 'done').length, e = queue.filter(i => i.status === 'error').length;
  const c=queue.filter(i=>i.status==='canceled').length;
  const canceled=c?' · '+t('已取消')+' '+c:'';
  if (paused.value||running.value) return (recovery.value?t('转录等待处理'):paused.value?t('已暂停'):t('队列运行中'))+' · '+(d+e+c)+' / '+n+canceled;
  if (!n) return t('队列为空');
  return t('共 ') + n + t(' 首 · 完成 ') + d + (e ? t(' · 失败 ') + e : '') + canceled;
});

/* ---------------- 音频选择 / 波形 ---------------- */
function enqueue(paths,files=null){
  const accepted=[], sources=[];
  let ignored=0;
  paths.forEach((path,i)=>{
    if(!mediaInput(path)){ignored++;return;}
    accepted.push(path);
    if(files)sources.push(files[i]);
  });
  if(!accepted.length){toast(mediaHint(),'warn');return;}
  const added=addPaths(accepted,null,sources);
  const messages=[];
  if(added.length){
    setPrimary(added[0].path);
    messages.push(t('已添加 ')+added.length+t(' 个音频到队列'));
  }
  if(accepted.length>added.length)messages.push(t('已跳过队列中的重复文件')+' × '+(accepted.length-added.length));
  if(ignored)messages.push(t('未添加')+' × '+ignored+' · '+mediaHint());
  toast(messages.join(' · '),ignored?'warn':added.length?'ok':'info');
}
async function selectPaths(pick){
  if(selecting.value||confirming.value)return;
  const owner=activeQid.value;
  selecting.value=true;
  try {
    const paths=await pick();
    if(!paths?.length)return;
    if(owner!==activeQid.value||mode.value==='separate'){
      toast(t('队列已切换，请重新选择文件'),'warn');return;
    }
    enqueue(paths);
  } catch(err){toast(t('选择音频失败：')+String(err.message||err),'warn');}
  finally{selecting.value=false;}
}
function pickAudio() {
  if(isDesktop&&bridge.pickAudioFiles)return selectPaths(()=>bridge.pickAudioFiles());
  fileInput.value?.click();
}
function droppedPath(f){
  try{return bridge?.pathForFile?.(f)||f.path||(isDesktop?'':f.name);}
  catch{return '';}
}
function onFileChange(e) {
  const files=Array.from(e.target.files||[]);
  if(files.length)enqueue(files.map(droppedPath),files);
  e.target.value='';
}
function pickFolder(){
  if(!bridge?.pickDirectory||!bridge.listAudioFiles)return toast(t('请使用桌面版选择文件夹'),'warn');
  return selectPaths(async()=>{
    const dir=await bridge.pickDirectory();
    if(!dir)return [];
    const files=await bridge.listAudioFiles(dir);
    if(!files?.length)toast(t('文件夹里没有找到音频文件'),'warn');
    return files;
  });
}
const dropOver=ref(false);
watch([mode,sepBusy,selecting,confirming],()=>{dropOver.value=false;});
function allowFiles(e){
  const allowed=!sepBusy.value&&!selecting.value&&!confirming.value&&isFileDrag(e.dataTransfer,mode.value==='separate');
  if(allowed)watchFileOffer(e,()=>{dropOver.value=false;});
  dropOver.value=allowed;
  if(e.dataTransfer)e.dataTransfer.dropEffect=allowed?'copy':'none';
}
function leaveFiles(e){
  if(leftDropZone(e))dropOver.value=false;
}
function onDrop(e) {
  dropOver.value=false;
  if(sepBusy.value||selecting.value||confirming.value)return toast(lockText.value||t('正在识别文件'),'warn');
  const files=Array.from(e.dataTransfer?.files||[]);
  const paths=files.map(droppedPath);
  if(mode.value==='separate'){
    if(paths.length!==1)return toast(t('音频处理一次只接受一个文件'),'warn');
    if(!mediaInput(paths[0]))return toast(t('请拖入音频文件')+' · MP3 / WAV / FLAC / M4A / MP4','warn');
    return selectSeparateFile(paths[0]);
  }
  enqueue(paths,files);
}
function updateAudioInfo() {
  if (!audioPath.value) { audioInfo.value = ''; return; }
  const q = queue.find(i => i.path === audioPath.value);
  audioInfo.value = (q ? q.name : String(audioPath.value).replace(/^.*[\\/]/, '')) + (duration.value ? ' · ' + fmtTime(duration.value) : '');
}
function refreshSourceWave() {
  const p = mode.value === 'separate' ? sepFile.value : audioPath.value;
  if (p) previewWave(p);
}
const queueCue = ref(0), stemCue = ref(0);
const sourceDuration = computed(() => mode.value==='separate' ? sepDur.value : duration.value);
const cue = computed({
  get: () => mode.value==='separate' ? stemCue.value : queueCue.value,
  set(value) {
    stopSourceAudio();
    const dest = mode.value==='separate' ? stemCue : queueCue;
    dest.value = Math.max(0, Math.min(Number(value)||0, sourceDuration.value-.1));
  },
});
function setPrimary(p, force = false) {
  if (audioPath.value && (!force || audioPath.value === p)) return;
  if (mode.value!=='separate') stopSourceAudio();
  queueCue.value=0;
  audioPath.value=p || '';
  duration.value=queue.find(i=>i.path===p)?.duration || 0;
  updateAudioInfo();
  if (mode.value!=='separate') nextTick(()=>previewWave(audioPath.value));
}
watch(()=>queue.map(it=>it.path), paths=>{
  if (!paths.includes(audioPath.value)) setPrimary(paths[0],true);
});
let waveformId = 0;
async function previewWave(pathOrName) {
  const token = ++waveformId;
  const box = waveBox.value, cv = waveEl.value;
  if (!box || !cv) return;
  box.classList.add('hidden');
  if (!pathOrName) return;
  if (bridge?.audioDuration) {
    // The engine streams an 8 kHz proxy. Never bring a whole video or
    // multichannel recording into the renderer just to draw peaks.
    try {
      const info = await bridge.audioDuration(pathOrName, true);
      if (token !== waveformId || !info?.ok || !info.peaks?.length || cv !== waveEl.value) return;
      if (mode.value === 'separate') sepDur.value = info.seconds;
      else { duration.value = info.seconds; updateAudioInfo(); }
      const w = info.peaks.length;
      cv.width=w; cv.height=92;
      const g=cv.getContext('2d');
      g.fillStyle=themeColor('--brand-blue', '#3478e8');
      for(let x=0; x<w; x+=3) {
        const peak=Math.max(...info.peaks.slice(x,x+3));
        const height=Math.max(1,Math.min(44,44*Math.sqrt(peak)));
        g.fillRect(x,46-height,2,2*height);
      }
      box.classList.remove('hidden');
    } catch { /* metadata is optional */ }
    return;
  }
  if((separationSource&&sepFile.value===pathOrName)||queue.some(i=>i.path===pathOrName&&i.recording))return;
  let ab = null;
  try {
    if (isDesktop && bridge.readBinary) ab = await bridge.readBinary(pathOrName);
    else {
      // 浏览器回退：从队列项拿 File
      const it = queue.find(i => i.path === pathOrName);
      if (it && it._file) ab = await it._file.arrayBuffer();
    }
  } catch (e) {}
  if (!ab) { box.classList.add('hidden'); return; }
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    const actx = new AC();
    actx.decodeAudioData(ab.slice(0), abuf => {
      duration.value = abuf.duration || 0;
      const w = cv.clientWidth || 700; cv.width = w; cv.height = 64;
      const g = cv.getContext('2d');
      g.clearRect(0, 0, w, 64);
      g.fillStyle = 'rgba(20,86,240,0.08)'; g.fillRect(0, 0, w, 64);
      const ch = abuf.getChannelData(0), n = ch.length, step = Math.max(1, Math.floor(n / w));
      g.fillStyle = themeColor('--t-info', '#3daeff');
      for (let x = 0; x < w; x++) {
        let mn = 1, mx = -1;
        for (let i = x * step; i < (x + 1) * step && i < n; i++) { const v = ch[i]; if (v < mn) mn = v; if (v > mx) mx = v; }
        const y1 = 32 - mx * 29, y2 = 32 - mn * 29;
        g.fillRect(x, Math.min(y1, y2), 1, Math.max(1, Math.abs(y2 - y1)));
      }
      box.classList.remove('hidden');
      updateAudioInfo();
      if (actx.close) actx.close();
    }, () => box.classList.add('hidden'));
  } catch (e) { box.classList.add('hidden'); }
}

/* ---------------- 引擎探测 / 性能推荐 ---------------- */
let perfUserSet = false;
async function loadPerfDefault() {
  if (perfUserSet || !bridge || !bridge.getSettings) return;
  try {
    const s = await bridge.getSettings() || {};
    if (s.perf_mode) {
      perf.value = s.perf_mode;
      perfHint.value = '';
    }
  } catch (e) {}
}
async function probeEngine() {
  if (!bridge || !bridge.probe) return;
  try {
    const p = await bridge.probe();
    if (!perfUserSet && p && p.perf && p.perf.recommended) {
      perf.value = p.perf.recommended;
      perfHint.value = t('自动推荐：') + (PERF_NAMES()[p.perf.recommended] || p.perf.recommended);
    }
    if (p && p.gpu) {
      const g = p.gpu;
      gpuState.value = g;
      let _base = '';
      if (g.rocm) _base = 'GPU · AMD (ROCm) ✓';
      else if (g.cuda && g.cuda_usable !== false && g.arch_supported !== false) _base = 'GPU · ' + (g.vendor === 'nvidia' ? 'NVIDIA' : 'CUDA') + ' ✓';
      else if (g.onnx_provider === 'CUDAExecutionProvider') _base = 'ONNX · CUDA ✓';
      else if (g.mps) _base = 'GPU · Apple (MPS) ✓';
      else if (g.xpu) _base = 'GPU · Intel (XPU) ✓';
      else if (g.onnx_provider === 'DmlExecutionProvider' && g.device === 'cpu') _base = 'ONNX · DirectML ✓';
      else if (g.directml) _base = 'GPU · ' + (g.vendor === 'amd' ? 'AMD' : g.vendor === 'intel' ? 'Intel' : 'DirectML') + ' (DirectML) ✓';
      if (g.vram_total_mb) {
        const _gb = (x) => (Math.round(x / 102.4) / 10).toFixed(1);
        _base += (_base ? ' · ' : '') + t('空闲显存') + ' ' + _gb(g.vram_free_mb || 0) + '/' + _gb(g.vram_total_mb) + ' GB';
      }
      gpuInfo.value = _base;
      const _parts = [];
      if (g.driver_version) _parts.push(t('驱动 ') + g.driver_version);
      if (g.sysmem_fallback_supported === true) _parts.push(t('共享显存回退：支持（驱动 ≥536.40；≥546.01 可按应用关闭）'));
      else if (g.sysmem_fallback_supported === false) _parts.push(t('共享显存回退：不支持（显存不足会直接报 OOM）'));
      gpuDetail.value = _parts.join(' · ');
    }
  } catch (e) {}
}
function selectPerf(p) { perfUserSet = true; perf.value = p; }
async function runUnifiedMemoryExperiment() {
  if (!bridge || typeof bridge.gpuUnifiedMemoryExperiment !== 'function') { toast(t('当前版本不支持统一内存实验'), 'warn'); return; }
  if (umBusy.value) return;
  umBusy.value = true;
  umResult.value = '';
  try {
    const r = await bridge.gpuUnifiedMemoryExperiment();
    if (r && r.ok) {
      umResult.value = t('统一内存：可用 · 分配 ') + (r.alloc_ms || 0) + 'ms · ' + t('主机写入 ') + (r.host_touch_ms || 0) + 'ms · ' + t('同步 ') + (r.sync_ms || 0) + 'ms（仅实验，不改变转录分配器）';
      toast(t('统一内存实验通过（仅实验，不改变转录）'), 'ok');
    } else {
      umResult.value = t('统一内存：不可用：') + ((r && (r.error || r.code)) || '');
      toast(t('统一内存不可用：') + ((r && (r.error || r.code)) || ''), 'warn');
    }
  } catch (e) {
    umResult.value = t('统一内存：不可用：') + String((e && e.message) || e);
    toast(t('统一内存实验失败'), 'warn');
  } finally { umBusy.value = false; }
}

/* ---------------- 参数预设（**按模型归属**） ---------------- */
// 用户要求（2026-10-14）：
//   ① 内置预设按**模型**给（每个模型一套「最优」），不再按"用途"命名；
//   ② 切模型 / 切规格 → 自动套该模型的默认预设；
//   ③ 用户手动应用某个预设 = 指定"当前模型用它" → 写回 presets.json 的 model_preset，
//      以后切回这个模型就用它（**以用户为准**）；
//   ④ 「恢复该模型默认」= 解绑，回到内置默认。
// 记忆落在**数据根**的 presets.json（与预设同一文件），整包更新不会碰它。
const modelDefaults = ref({});   // 模型键 → 内置默认预设名（权威表在 engine/presets.py）
const modelPreset = ref({});     // 模型键 → **用户指定**的预设名

/** 当前模型的键。★ 必须与 engine/presets.py:MODEL_DEFAULT_PRESET 的键逐字一致。 */
function currModelKey() {
  if (mode.value === 'separate') return 'separate';
  if (mode.value === 'universal') {
    if (umodel.value === 'muscriptor') return 'muscriptor_' + msSize.value;
    if (umodel.value === 'yourmt3') return 'yourmt3';
    if (umodel.value === 'miros' || umodel.value === 'dettato') return umodel.value;
    return umodel.value;
  }
  return pmodel.value;                                  // piano_pt | aria | transkun
}

/** 该模型该用哪个预设：用户指定 > 后端下发的内置默认 > 网页版兜底。找不到返回空串。 */
function presetForModel(key) {
  const want = modelPreset.value[key] || modelDefaults.value[key] || WEB_MODEL_DEFAULTS()[key] || '';
  return (want && presets.list.some((x) => x.name === want)) ? want : '';
}

/** 当前模型用的是哪套预设（写进界面，让"现在生效的是哪一套"看得见）。 */
const presetModelHint = computed(() => {
  const key = currModelKey();
  const nm = presetForModel(key);
  if (!nm) return '';
  return (modelPreset.value[key] ? t('本模型使用你指定的预设：') : t('本模型默认预设：')) + nm;
});

// The bridge writes all presets and bindings to the same file. Keep local
// changes immediate, and persist them in the order the user made them.
let presetWrites=Promise.resolve(), presetRead=0;
function writePreset(operation) {
  const result=presetWrites.then(operation);
  presetWrites=result.catch(()=>{});
  return result;
}
async function loadPresets() {
  const request=++presetRead;
  const local = !bridge || !bridge.presets;
  let list = [], builtins = [];
  const useWebFallback = () => {
    list = WEB_BUILTIN_PRESETS();
    builtins = list.map((p) => p.name);
    modelDefaults.value = WEB_MODEL_DEFAULTS();
  };
  if (local) {
    // 网页版无桥接：用前端内置预设，保证「应用预设」可用（保存/删除仅桌面版支持）
    useWebFallback();
  } else {
    try {
      const pending=presetWrites;
      await pending;
      if (request!==presetRead) return;
      const r = await bridge.presets.list();
      if (request!==presetRead) return;
      if (r && r.ok && r.presets && Object.keys(r.presets).length) {
        list = Object.entries(r.presets).map(([name, val]) => ({ name, ...val }));
        builtins = r.builtins || [];
        modelDefaults.value = r.model_defaults || {};
        if (pending===presetWrites) modelPreset.value = r.model_preset || {};
      } else {
        // 桌面端后端预设意外为空/失败时兜底前端内置，避免预设列表空导致「应用」无反应
        toast(t('加载预设失败：') + ((r && r.error) || t('返回空列表')) + t('，已使用内置预设'), 'warn');
        useWebFallback();
      }
    } catch (e) {
      if (request!==presetRead) return;
      useWebFallback();
    }
  }
  presets.list.splice(0, presets.list.length, ...list);
  presets.builtins.splice(0, presets.builtins.length, ...builtins);
  const want = presetForModel(currModelKey());
  if (want) presetSel.value = want;
  else if (presets.list.length) presetSel.value = presets.list[0].name;
  autoApplyForCurrentModel();     // 首次进来就把当前模型的默认预设套上
  // ★ 预设刚生效 → 当前队列的快照必须跟着刷新。
  //   否则首次启动时 loadQueue() 早于 loadPresets()，落盘的会是"预设生效前"的那份参数，
  //   下次启动就会拿旧参数覆盖掉模型默认。
  snapshotIntoQueue(currentQueue());
  persistQueues();
}

/** 预设参数快照：**全量**（与 collectParams 的稀疏 cfg 不同 —— 预设要能完整还原界面）。
 *  只收当前模型适用的键；应用时按「预设没给就保留当前值」处理。 */
function collectPresetParams() {
  const n2 = (v) => parseFloat(Number(v).toFixed(2));
  const iv = (v) => parseInt(v, 10) || 0;
  const p = {
    ...(mode.value!=='separate'?{...outputSettings(),chord_analysis:sourceChords.value?'tsumugi':'off'}:{}),
    perf: perf.value,
    auto_bpm: autoBpm.value,
    tempo: iv(exportTempo.value),
    denoise_mode: denoiseMode.value || 'off',
  };
  if (mode.value === 'universal') {
    p.model = umodel.value;
    if (umodel.value==='dettato') Object.assign(p,selectedDettato());
    Object.assign(p, detailPayload());

    if (umodel.value === 'muscriptor') {
      p.model_size = msSize.value;
      p.muscriptor_decode = msDecode.value;
      p.muscriptor_batch = msSegmentBatch.value;
      p.beam_size = msBeam.value;
      // 必须始终显式写：漏了这个键，引擎与队列会把 None 当默认 'probe'（自动锁定）。
      p.muscriptor_instruments = String(msInstruments.value || '').trim() || 'none';
    }
  } else if (mode.value === 'piano') {
    Object.assign(p, {
      model: pmodel.value,
      onset_threshold: n2(onset.value), frame_threshold: n2(frame.value),
      min_note_ms: iv(minNote.value), merge_gap_ms: iv(mergeGap.value),
      ...(supportsPedal.value ? pianoOptions(keyDetails) : {}),
      include_pedal: pedal.value,
    });
  } else {
    Object.assign(p, {
      onset_threshold: n2(onset.value), frame_threshold: n2(frame.value),
      minimum_note_length: iv(minNote.value),
      include_drums: drums.value, stem_format: stemFormat.value || 'wav',
    });
  }
  return p;
}

/** 应用预设参数（只覆盖预设里给了的键）。
 *
 *  ★ opts.keepModel：**不写回 mode / model / model_size**。
 *    这条路径是「切模型/切规格 → 自动套默认」，此刻模式与子模型是用户刚选的；
 *    MuScriptor 三个规格**共用同一套预设**，写回去就会把规格打回 medium
 *    （契约见 engine/presets.py 的 ★ 前端契约）。用户手动点「应用」时才允许连子模型一起切。
 */
function applyPresetParams(p, opts) {
  const pr = p || {};
  const keep = !!(opts && opts.keepModel);
  const has = (k) => pr[k] !== undefined && pr[k] !== null;
  const num = (k) => parseFloat(pr[k]);
  const numOr = (k, d) => (isNaN(num(k)) ? d : num(k));
  if(mode.value!=='separate'){
    const opts=takeOptions(pr);
    if(has('output_policy'))outputPolicy.value=opts.mode;
    if(has('arrangement_step'))arrangementStep.value=opts.step;
    if(has('arrangement_strength'))arrangementStrength.value=opts.strength;
    if(['smart','manual','full'].includes(pr.review_mode))reviewMode.value=pr.review_mode;
    if(pr.review_model==='auto'||inspectionModels.some(m=>m.key===pr.review_model))reviewModel.value=pr.review_model;
  }
  if (!keep && has('model')) {
    if (['muscriptor','yourmt3','miros','dettato'].includes(pr.model)) umodel.value = pr.model;
    else if (['piano_pt','piano_onnx','aria','transkun','transkun_v2_aug','hft'].includes(pr.model)) pmodel.value = pr.model;
  }
  if (!keep && has('model_size') && ['small', 'medium', 'large'].indexOf(pr.model_size) >= 0) msSize.value = pr.model_size;
  // 官方乐器组硬约束：老预设/旧队列没有这个键时回到 A/B 固化的默认 probe
  if (mode.value === 'universal') Object.assign(detail, normalizeFidelity(pr));
  if (mode.value === 'piano') Object.assign(keyDetails, pianoOptions(pr));
  if (has('muscriptor_instruments')) msInstruments.value = String(pr.muscriptor_instruments || 'adaptive');
  else if (!keep && umodel.value === 'muscriptor') msInstruments.value = 'adaptive';
  // 解码档：老预设/旧队列没有这个键时回到官方默认贪心（不擅自改用户已有任务的行为）
  if (has('muscriptor_batch') || !keep) msSegmentBatch.value = Math.max(0, Math.min(4, Math.round(Number(pr.muscriptor_batch) || 0)));
  if (has('beam_size') || !keep) msBeam.value = Math.max(1, Math.min(3, Math.round(Number(pr.beam_size) || 1)));
  if (has('muscriptor_decode') && ['greedy', 'sample'].indexOf(pr.muscriptor_decode) >= 0) msDecode.value = pr.muscriptor_decode;
  else if (!keep && umodel.value === 'muscriptor') msDecode.value = 'greedy';
  // 性能档：用户手动选过就尊重用户的选择（自动套预设不改它）
  if (has('perf') && ['quality', 'balanced', 'fast'].indexOf(pr.perf) >= 0 && !(keep && perfUserSet)) perf.value = pr.perf;
  if (has('onset_threshold')) onset.value = clamp(num('onset_threshold'), 0, 1);
  if (has('frame_threshold')) frame.value = clamp(num('frame_threshold'), 0, 1);
  const mn = has('minimum_note_length') ? num('minimum_note_length') : (has('min_note_ms') ? num('min_note_ms') : null);
  if (mn !== null && !isNaN(mn)) minNote.value = clamp(Math.round(mn), 10, 300);
  if (has('merge_gap_ms')) mergeGap.value = clamp(Math.round(num('merge_gap_ms')) || 0, 0, 200);
  if (has('include_pedal')) pedal.value = pr.include_pedal !== false;
  // 鼓组：历史预设写 include_drums，界面 cfg 用 with_drums —— 两个都认
  const dr = has('include_drums') ? pr.include_drums : (has('with_drums') ? pr.with_drums : null);
  if (dr !== null) drums.value = !!dr;
  // 旧预设里的 denoise / denoise_mode / normalize 一律忽略：降噪已从转录页移除，
  // 电平统一恒定开启（见 collectParams 上方的说明）。
  // ★ 2026-10-15：这里原来还有一行 `if (has('normalize')) normalize.value = ...`，
  //   `normalize` 这个 ref 早已随降噪开关一起删掉 —— 运行时会抛 ReferenceError，
  //   把本函数后半段（auto_bpm / tempo / 节拍网格 / 弯音 / 旋律增强）全部吃掉。
  //   实测在「套用带 normalize 键的预设」时必然触发，故整行删除。
  // 预设未显式指定 auto_bpm 时保留当前值（默认开），避免把自动测速关掉
  if (has('auto_bpm')) autoBpm.value = !!pr.auto_bpm;
  if (has('chord_analysis')) sourceChords.value = pr.chord_analysis === 'tsumugi';
  if (has('stem_format') && ['wav', 'flac', 'mp3'].indexOf(pr.stem_format) >= 0) stemFormat.value = pr.stem_format;
  if (has('tempo')) exportTempo.value = Math.max(0, Math.round(numOr('tempo', 0)));
  if (mode.value==='universal' && umodel.value==='dettato'){
    const option=readDettatoSettings(pr);
    dettatoDevice.value=option.program;
    nativePrecision.value=option.precision;
    nativeIndex.value=option.index;
  }
  // ★ MuScriptor 的生成参数 / 乐器组 / 标签模型 / 精度键一律不再读取：引擎已回退成
  //   官方默认调用，老预设里残留的这些键会被静默忽略（不报错、不影响结果）。
  // 降噪档位：只认引擎支持的三个值；老预设没有这个键时保持当前值（默认 off）
  if (has('denoise_mode') && ['off', 'light', 'strong'].indexOf(String(pr.denoise_mode)) >= 0) {
    denoiseMode.value = String(pr.denoise_mode);
  }
}

function applyPreset(name, opts) {
  const p = presets.list.find((x) => x.name === name);
  if (!p) return false;
  if (p.previous_786) toast(t('已迁移至 Dettato，旧阈值、音域及弯音仅保留在历史设置中。'),'warn');
  presetApplying = true;                       // 阻断 watch 的自动套用（防回环）
  try {
    // 手动应用时才跟着切模式；自动套用（keepModel）连模式都不动
    if (!(opts && opts.keepModel) && p.mode) mode.value = p.mode;
    applyPresetParams(p.params || {}, opts);
  } finally { presetApplying = false; }
  presetSel.value = name;
  lastModelKey = currModelKey();
  return true;
}

/** 切模型 / 切规格 → 自动套该模型的默认（或用户指定的）预设。
 *  预设还没加载出来时**不推进 lastModelKey**，等 loadPresets() 末尾再来一次。 */
function autoApplyForCurrentModel() {
  if (presetApplying) return;
  const key = currModelKey();
  if (key === lastModelKey) return;
  const want = presetForModel(key);
  if (!want) return;
  lastModelKey = key;
  applyPreset(want, { keepModel: true });
}
watch([mode, umodel, msSize, pmodel], autoApplyForCurrentModel);

// 行内「应用」按钮：应用当前选中的预设并给出反馈
async function applySelectedPreset() {
  const name=presetSel.value;
  if (!name) { toast(t('请先选择预设'), 'warn'); return; }
  if (!locked.value && applyPreset(name)) {
    toast(t('已应用预设：') + name, 'ok');
    await bindPresetToCurrentModel(name);
  }
}

/** 用户手动应用预设 = 指定「当前模型用它」→ 写回 model_preset。这就是「记住用户的选择」。 */
async function bindPresetToCurrentModel(name) {
  const key = currModelKey();
  const map = { ...modelPreset.value };
  if (name) map[key] = name;
  else delete map[key];
  modelPreset.value = map;
  if (!bridge?.presets?.setModelPreset) return;
  const r=await writePreset(()=>bridge.presets.setModelPreset(key,name)).catch(()=>null);
  if (!r?.ok || r.saved===false) toast(t('设置保存失败，请重试。'),'warn');
}

/** 「恢复该模型默认」：解绑本模型的用户指定，回到内置默认。 */
function restoreModelDefault() {
  if (locked.value) return;
  void bindPresetToCurrentModel('');
  lastModelKey = '';                     // 强制重新套用
  autoApplyForCurrentModel();
  toast(t('已恢复该模型默认预设'));
}

// With out-in transitions the old picker remains mounted during the fade.
// Retire its mouse, keyboard and drop targets before the new mode is usable.
const modePanelTransition = {
  onBeforeLeave(panel) { panel.inert = true; },
  onBeforeEnter(panel) { panel.inert = false; },
};
function onModeChange(m) {
  if(locked.value||selecting.value)return;
  // 切模式后交给 watch：新模式的模型默认预设会自动套上
  //（旧版是查一张"模式 → 预设名"的表，现在那张表已经删了 —— 预设按模型归属）
  mode.value = m;
}
async function savePreset() {
  if (!bridge || !bridge.presets) { toast(t('请使用桌面版保存预设'), 'warn'); return; }
  const sourceMode=mode.value;
  const params = collectPresetParams();
  const name = await app.promptDialog({ title: t('保存预设'), value: '' });
  if (!name || !name.trim()) return;
  // ★ 预设存**全量快照**（collectPresetParams），不是发给引擎的稀疏 cfg ——
  //   否则"保存当前参数"只会存下被显式改动过的那几项，应用时还原不回来。
  try {
    const r = await writePreset(()=>bridge.presets.save(name.trim(), sourceMode, params));
    if (r && r.ok) { toast(t('预设已保存'), 'ok'); loadPresets(); }
    else toast(t('保存预设失败：') + ((r && r.error) || ''), 'warn');
  } catch (e) {}
}
async function delPreset() {
  const name=presetSel.value;
  if (!name || presets.builtins.includes(name)) return;
  await mgrDelete(name);
}
const orderingPreset=ref(false);
async function openPresetMgr() {
  if(locked.value)return;
  presetMgrOpen.value=true;
  await loadPresets();
}
async function mgrApply(name) {
  if (locked.value || orderingPreset.value || !applyPreset(name)) return;
  presetMgrOpen.value = false;
  toast(t('已应用预设：') + name, 'ok');
  const saved=bindPresetToCurrentModel(name);
  if (bridge?.presets?.lastUsed) {
    try { await writePreset(()=>bridge.presets.lastUsed(name)); } catch (e) {}
  }
  await saved;
}
async function mgrDelete(name) {
  if (!bridge || !bridge.presets) return;
  if (!await app.confirmDialog({ msg: t('删除预设「') + name + t('」') + t('？') })) return;
  try {
    const r = await writePreset(()=>bridge.presets.delete(name));
    if (r && r.ok) { toast(t('预设已删除'), 'ok'); await loadPresets(); }
    else toast(t('删除失败：') + ((r && r.error) || ''), 'warn');
  } catch (e) {}
}
async function mgrRestore() {
  if (!bridge || !bridge.presets || !bridge.presets.restore) return;
  try {
    const r = await writePreset(()=>bridge.presets.restore());
    if (r && r.ok) { toast(t('已恢复全部内置预设'), 'ok'); await loadPresets(); }
    else toast(t('恢复失败'), 'warn');
  } catch (e) {}
}
const presetPositions=computed(()=>jobPositions(orderingPreset.value?[]:presets.list.map(p=>p.name)));
async function movePreset(from,target,before) {
  if(orderingPreset.value||!bridge?.presets)return;
  const copy=presets.list.slice();
  if(!reorderJobs(copy,copy.map(p=>p.name),from,target,before,p=>p.name))return;
  orderingPreset.value=true;
  try {
    const reply=await writePreset(()=>bridge.presets.reorderTo(from,copy.findIndex(p=>p.name===from)));
    if(reply?.ok)await loadPresets();
    else toast(t('排序失败'),'warn');
  } catch {toast(t('排序失败'),'warn');}
  finally{orderingPreset.value=false;}
}

/* ---------------- 参数收集 ---------------- */
function collectParams() {
  const cfg = {
    ...(mode.value!=='separate'?outputSettings():{}),
    ...(sourceChords.value && modelStatus.tsumugi_chords && mode.value!=='separate' ? {chord_analysis:'tsumugi'} : {}),
    auto_bpm: autoBpm.value,
  };
  if (mode.value === 'piano') {
    cfg.onset_threshold = parseFloat(onset.value.toFixed(2));
    cfg.frame_threshold = parseFloat(frame.value.toFixed(2));
    cfg.min_note_ms = parseInt(minNote.value, 10);
    cfg.no_pedal = !pedal.value;
    cfg.merge_gap_ms = parseInt(mergeGap.value, 10);
    cfg.model = pmodel.value;
    if (supportsPedal.value) Object.assign(cfg, pianoOptions(keyDetails));
  }
  if (mode.value === 'universal') {
    cfg.model = umodel.value;
    Object.assign(cfg, detailPayload());

    if (umodel.value==='dettato'){
      Object.assign(cfg,selectedDettato());
      if(isNative(cfg))delete cfg.dettato_parts;
    }
    if (umodel.value === 'muscriptor') {

      cfg.model_size = msSize.value;
      cfg.muscriptor_decode = msDecode.value;
      cfg.muscriptor_batch = msSegmentBatch.value;
      cfg.beam_size = msBeam.value;
      // ★ 2026-11-13：始终显式传值。留空时若不传这个键，引擎会把 None 解释成
      //   默认 'probe'（自动锁定），与界面「留空 = 官方自动识别」恰好相反 ——
      //   用户点「手动限定」却什么都不填，跑出来仍是会挡掉人声的自动锁定。
      cfg.muscriptor_instruments = String(msInstruments.value || '').trim() || 'none';
    }
  }
  // ④ 批 A：上面三个 if 之外，还有一批「引擎早就有、界面没入口」的选项。
  // 默认值都保持原行为：不勾不改时发出去的请求与旧版一致。
  if (mode.value === 'universal') {
    if (exportTempo.value > 0) cfg.tempo = exportTempo.value;
  }
  // 转录前降噪（默认 off = 旧行为；只有显式选择才发送）
  if (mode.value !== 'separate' && denoiseMode.value && denoiseMode.value !== 'off') cfg.denoise_mode = denoiseMode.value;
  if (mode.value !== 'separate' && !isNative(cfg) && memoryMode.value) cfg.memory_mode = memoryMode.value;
  if (mode.value === 'separate') {
    cfg.with_drums = drums.value;
    cfg.export_stems = stemExport.value;
    cfg.stem_format = stemFormat.value || 'wav';
    cfg.sep_model = sepModel.value;
  }
  if(profile.value==='drums'){
    cfg.with_drums=true;
    if(cfg.model==='muscriptor')cfg.muscriptor_instruments='drums';
  }
  return cfg;
}

/* ---------------- 日志 ---------------- */
function logLine(txt, isErr) {
  logs.value.push({ txt, isErr: !!isErr });
  if (logs.value.length > 500) logs.value.splice(0, logs.value.length - 500);
}
function clearLog() { logs.value = []; }

/* ---------------- 转录运行 ---------------- */
let trTimer = null;
async function decodeDuration(it) {
  if (!it || it.duration || !bridge) return;
  // 优先走 main 的 ffprobe（只读文件头）；旧版没有 audioDuration 才退回整文件解码。
  try {
    if (bridge.audioDuration) {
      const r = await bridge.audioDuration(it.path);
      if (r && r.ok && Number(r.seconds) > 0) {
        it.duration = Number(r.seconds); it.channels = r.channels; it.sampleRate = r.sampleRate; return;
      }
      return;
    }
  } catch (e) {}
  if (bridge.audioDuration || it.recording || !bridge.readBinary) return;
  try {
    const buf = await bridge.readBinary(it.path, 48 * 1024 * 1024);
    if (!buf || buf.byteLength > 48 * 1024 * 1024) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    const actx = new AC();
    await new Promise(res => {
      try { actx.decodeAudioData(buf.slice(0), ab => { it.duration = ab.duration || 0; res(); }, () => res()); } catch (e) { res(); }
    });
    if (actx.close) actx.close();
  } catch (e) {}
}
async function recordingPath(source) {
  const row=library.byId.get(source.audioId);
  if(row && source.audioVersion===row.fp){
    try{return (await recordingForTool(bridge.formats,row)).path;}
    catch{ /* report the recoverable library action below */ }
  }
  throw Error(t('请到音频曲库重新定位原文件'));
}
function logDelivery(it) {
  if(!it.delivery) return;
  const labels={queue:'排队',beat_grid:'节拍网格',probe:'预分析',tempo:'自动测速',decode:'解码',load:'加载',infer:'推理',review:'复核',write:'写出',notes:'音符',evidence:'证据',drums:'鼓轨',instruments:'乐器',melody:'旋律',harmony:'和声',bass:'低音'};
  const summary=(it.review?.stages||[]).filter(s=>Object.hasOwn(labels,s.name)).map(s=>
    [t(labels[s.name]),s.device?.toUpperCase(),s.ms+' ms',s.ok===false?'×':''].filter(Boolean).join(' '));
  if(Number.isFinite(it.review?.checkMs))summary.push(t('校验')+' '+it.review.checkMs+' ms');
  if(Number.isFinite(it.delivery.importMs))summary.push(t(it.delivery.pending?'已生成，待入库':'入库')+' '+it.delivery.importMs+' ms');
  logLine(summary.join(' · '));
}
function newDelivery(target) {
  return {id:crypto.randomUUID(),target:target || playlist.activePlaylist?.id || 'default',pending:true};
}
async function deliverTakes(it,checked,cfg){
  const d=it.delivery;
  d.pending=true;
  const takes=await generateTakes({item:it,checked,cfg,bridge,validate:b=>checkOutput(b,t)});
  if(d.arrangementError)logLine(t('编排未完成，原演奏已保留')+' · '+d.arrangementError,true);
  if(!d.primary){d.pending=false;return false;}
  await deliverMidi(it,takes[d.primary],app,library,t,takes);
  return true;
}
function guideDelivery(it){
  const d=it.delivery;
  return {midiId:d?.midiId,dual:d?.policy==='dual'&&!!d.files?.arranged,pending:!!d?.pending};
}
const arrangementSource=computed(()=>queue.find(it=>it.path===audioPath.value&&it.status==='done'&&
  it.delivery?.midiId&&!it.delivery.pending&&it.delivery.baseline));
const arranging=ref(false);
async function addArrangement(){
  const it=arrangementSource.value;
  if(!it||locked.value||arranging.value)return;
  const d=it.delivery;
  const cfg=outputSettings();
  arranging.value=true;
  try{
    const base=checkOutput(await bridge.readBinary(d.baseline),t);
    const raw=base.checkedMidi.bytes;
    if(d.sourceDigest&&await takeDigest(raw)!==d.sourceDigest)
      throw Error(t('原演奏文件已被替换，已保留现有版本'));
    const current=d.primary==='arranged'?checkOutput(await bridge.readBinary(d.files.arranged.path),t):base;
    const arranged=checkOutput(arrangeBytes(raw,cfg),t);
    if(arranged.quality.notes!==base.quality.notes)throw Error(t('编排前后音符数不一致'));
    await app.addArrangementTake(d,current.checkedMidi,arranged.checkedMidi,takeOptions(cfg));
    toast(t('编排已存入原曲，可在演奏页切换版本。'),'ok');
  }catch(e){toast(e.message||t('编排失败'),'warn');}
  finally{arranging.value=false;}
}
async function retryImport(it){
  if(it.retrying || running.value || !it.out)return;
  const guide=guideActions.followJob('create.run',it.id,'已开始处理。实际设备和每段耗时会显示在结果及日志中。');
  it.retrying=true;
  try{
    const checked=checkOutput(await bridge.readBinary(it.delivery?.baseline||it.out),t);
    it.delivery ||= newDelivery(effectiveTarget(currentQueue()));
    it.delivery.target=effectiveTarget({playlistTarget:it.delivery.target}) || playlist.activePlaylist?.id || 'default';
    const cfg=it.review?.settings||{output_policy:'performance'};
    if(!await deliverTakes(it,checked,cfg))throw Error(it.delivery.arrangementError);
    logDelivery(it);
    guide('',true,false,guideDelivery(it));
    toast(t('已加入 MIDI 曲库'),'ok');
  }catch(e){toast(e.message,'warn');}
  finally{guide('文件已写出，点击重试入库，无需重新转录。',false,true);it.retrying=false;persistQueues();}
}
async function runBatch(only=null) {
  if(locked.value)return;
  const selected=only instanceof Set?only:null;
  const itemsOf=q=>selected?(q.items||[]).filter(it=>selected.has(it.id)):(q.items||[]);
  // 当前界面是用户刚选的最终设置（例如 Medium）：先写回当前队列，
  // 否则 runQueue 里的 loadQueueSettings(q) 会用旧快照把 Large 切回来。
  saveQueue();
  if (!isDesktop) { toast(t('请使用桌面版 FuFumidi 进行转录'), 'warn'); return; }
  const activeQ = currentQueue();
  const chain=!selected&&!!chainMode.value;
  let work = [];
  if (chain) {
    work = queueOrderFrom(activeQ && activeQ.id).filter((q) => pendingItemsOf(q).length);
  } else if (activeQ && pendingItemsOf(activeQ).length) {
    work = [activeQ];
  }
  if (!work.length) {
    const doneN = (activeQ && Array.isArray(activeQ.items) ? activeQ.items : []).filter((i) => i.status === 'done').length;
    toast(doneN ? t('队列已完成，可清空后继续添加音频') : t('请先选择音频文件'), doneN ? 'ok' : 'warn');
    return;
  }
  const migrated=work.filter(q=>q.migration786?.confirm);
  if (migrated.length) {
    const summary=migrated.map(q=>q.name+' · '+(MODEL_SHORT()[q.modelKey]||q.modelKey||'Dettato')).join('\n');
    confirming.value=true;
    try {
      if(!await app.confirmDialog({title:t('确认旧队列使用的模型'),
        msg:summary+'\n'+t('旧通用模型已下线。仅处理待转录文件，已完成的 MIDI 保持不变。'),
        okText:t('开始转录')}) || currentQueue()!==activeQ) return;
      for(const q of migrated) q.migration786.confirm=false;
      persistQueues();
    } finally { confirming.value=false; }
  }
  running.value = true; paused.value = false; cancelAll.value = false; busy.value = true; done.value = false; progress.value = 3; stage.value = '';
  userPinnedQueue = false;
  if (!await setPauseFlag(false) || cancelAll.value) {
    running.value=false;
    busy.value=false;
    return;
  }
  const para = Math.max(1, Math.min(4, parseInt(localStorage.getItem('fufumidi_parallel') || '1', 10) || 1));
  const totals = {
    total: work.reduce((s,q)=>s+itemsOf(q).filter(it=>it.status==='pending').length,0),
    done: 0, pendingImport: 0, err: 0, canceled: 0, queueIndex: 0, queueCount: work.length,
  };
  logLine(chain
    ? t('顺序转录：共 ') + work.length + t(' 个队列 / ') + totals.total + t(' 首')
    : t('转录队列：共 ') + totals.total + t(' 首') + (para > 1 ? t('，并行 ') + para + t(' 路') : t('，顺序处理')));
  let runQ = null;
  const remainingQueues=()=>work.slice(Math.max(0,totals.queueIndex-1));
  // Pending rows never reach processOne. Count them here only when this
  // batch still owns them, including upcoming queues and targeted retries.
  countWaitingCancellation=(owner,it)=>{
    if(remainingQueues().some(q=>q.id===owner?.id&&itemsOf(q).includes(it)))totals.canceled++;
  };
  const totalNow=()=>{
    const left=remainingQueues().reduce((n,q)=>n+itemsOf(q).filter(it=>it.status==='pending'||it.status==='running').length,0);
    return totals.done+totals.err+totals.canceled+left;
  };
  let lastCompleted=null;
  const t0 = Date.now();
  clearInterval(trTimer);
  trTimer = setInterval(() => {
    const runItems=runQ?itemsOf(runQ):[];
    totals.total=totalNow();
    if (paused.value) {
      const left = runItems.filter((i) => i.status === 'pending').length;
      stage.value = t('已暂停') + (left ? ' · ' + t('已暂停：还剩 {n} 首').replace('{n}', String(left)) : '') + (chain ? ' · ' + t('队列 ') + totals.queueIndex + '/' + totals.queueCount : '');
      return;
    }
    const cur = runItems.find((i) => i.status === 'running');
    let curP = 0;
    if (cur) {
      // ★ 真实进度优先；没有真实进度、或真实进度已停滞 ≥20s（整曲一次性推理的引擎，
      //   如 Aria / TransKun / hFT 只有一个阶段点）→ 用「已用时间 / 预估耗时」
      //   兜底爬升，与已有值取 max 保证单调，上限 92%（完成后由结果跳到 100）。
      //   原来把估算值写回 cur.progress 后，下一轮 `else if (cur.progress > 0)` 就先命中
      //   这个死值，估算只生效一次 —— 表现就是不支持进度透传的引擎一直停在 3%。
      const _est = (cur.startedAt && cur.estMs)
        ? Math.min(92, Math.round((Date.now() - cur.startedAt) / cur.estMs * 100)) : 0;
      const _staleMs = cur._realPctAt ? (Date.now() - cur._realPctAt) : Infinity;
      const estimate=cur.realPct>0 && _staleMs<20000 ? 0 : _est;
      curP = Math.min(99, Math.max(cur.realPct || 0, cur.progress || 0, estimate));
      cur.progress = curP;
      const elS = (Date.now() - (cur.startedAt || Date.now())) / 1000;
      const estS = ((cur.estMs || estSec() * 1000 || 60000)) / 1000;
      const remains = (curP > 0 && curP < 100 && elS > 0) ? Math.max(0, Math.round(elS / (curP / 100) - elS)) : Math.max(0, Math.round(estS - elS));
      stage.value = (chain ? t('队列 ') + totals.queueIndex + '/' + totals.queueCount + ' · ' : '')
        + t('已用 ') + fmtTime(elS) + (cur.finalizing||cur.realPct>=99 ? ' · ' + batchStatus(cur)
          : remains > 0 ? ' · ' + t('剩余约 ') + fmtTime(remains) : '');
    }
    const _allDone = Math.max(1, totals.total);
    const fractional=runItems.reduce((sum,it)=>sum+(it.status==='running'?Math.min(1,(it.progress||0)/100):0),0);
    progress.value=Math.max(3,Math.min(99,Math.round(((totals.done+totals.err+totals.canceled)+fractional)/_allDone*100)));
    if (!cur) stage.value = t('完成 ') + (totals.done + totals.err + totals.canceled) + ' / ' + totals.total + (totals.err ? t(' · 失败 ') + totals.err : '') + (totals.canceled?' · '+t('已取消')+' '+totals.canceled:'') + ' · ' + fmtTime((Date.now() - t0) / 1000);
  }, 500);

  const runningJobIds = new Set();
  try { window.__fufumidiRunningJobs = runningJobIds; } catch (e) {}
  const processOne = async (it, cfgBase, target) => {
    it.status = 'running'; it.analyzingHarmony=false; it.progress = 0; it.realPct = 0; it.error = ''; it.issue = ''; it.execution = undefined;
    it.delivery=undefined;it.receipt=undefined;it.review=undefined;it.out='';it.note_count=0;
    it.cancelRequested=false;it.finalizing=false;it.analyzingHarmony=false;
    it.startedAt = Date.now();
    it._etaMeasured = false; it._etaLastAt = 0; it._etaLastCompleted = 0;
    await decodeDuration(it);
    const _etaKey = (runQ && runQ.modelKey) || currModelKey();
    const _etaParams = (runQ && runQ.params) || collectPresetParams();
    it.estMs = Math.max(5000, (trEstimateSec(_etaKey, it.duration || duration.value, _etaParams) || 60) * 1000);
    const jid = 'batch' + it.id;
    const guide=guideActions.followJob('create.run',it.id,'已开始处理。实际设备和每段耗时会显示在结果及日志中。');
    runningJobIds.add(jid); currentJobId.value = jid;
    logLine('→ ' + it.name);
    try {
      const cfg = Object.assign({}, cfgBase);
      if(it.recording)it.path=await recordingPath(it.recording);
      if(cancelAll.value||it.cancelRequested){it.status='canceled';totals.canceled++;return;}
      cfg.audio = it.path; cfg.id = jid; cfg.out = null;
      cfg.mode = (runQ && runQ.mode) || mode.value;
      cfg.perf = (runQ && runQ.perf) || perf.value;
      if (cfg.mode==='universal' && cfg.model==='dettato') {
        if (!/^[a-f0-9]{32}$/.test(it.checkpoint || '')) {
          it.checkpoint=crypto.randomUUID().replaceAll('-','');
          persistQueues();
        }
        cfg.checkpoint_id=it.checkpoint;
      }
      cfg.__slots = para;
      const res = await convertRecoverable(cfg,{
        run:attempt=>bridge.convert(attempt),
        ask:async problem=>{
          it.waitingForRecovery=true;
          try {
            guide('任务需要处理，请查看设备提示或任务中心。');
            return await gpuInbox.ask({...problem,name:it.name,id:it.id});
          } finally { it.waitingForRecovery=false; }
        },
        notify:key=>{logLine(it.name+' · '+t(retryMessages[key]),key==='repairFailed');stage.value=t(retryMessages[key]);},
        batch:totals.total>1,store:localStorage,repair:managedGpuRepair,
        cancel:()=>cancelAll.value||it.cancelRequested,
      });
      it.finalizing=true;
      if(cancelAll.value||it.cancelRequested||res?.canceled){it.status='canceled';totals.canceled++;}
      else if (res && res.ok && res.out) {
        it.progress = 99; it.execution = res.execution; it.out = res.out; it.note_count = res.note_count || 0;
        try { if (!it._etaMeasured) trRecordEta(_etaKey, it.duration || duration.value, (Date.now() - it.startedAt) / 1000, _etaParams); } catch (e) {}
        it.review = {engine:cfg.mode,sampleRate:it.sampleRate,duration:it.duration,model:cfg.model||'',elapsed:Date.now()-it.startedAt,stages:res.stage_times,sourceHarmony:res.source_harmony,harmonyError:res.harmony_error,
          settings:Object.fromEntries(Object.entries(cfg).filter(([k,v])=>!['id','audio','out','checkpoint_id'].includes(k)&&
            !k.startsWith('_')&&['boolean','number','string'].includes(typeof v))),
          measured:res.note_evidence?.values?.length||0};
        const readAt=performance.now();
        const checked=checkOutput(await bridge.readBinary(res.out),t);
        it.review.checkMs=Math.round(performance.now()-readAt);
        it.review.quality=checked.quality;
        it.note_count=checked.quality.notes;
        saveRun(cfg,modelEntries,catalogId,rememberModelRun,it.execution);
        it.delivery={...newDelivery(target),exportStem:res.exportStem||''};
        if(res.note_evidence){
          try{await cacheFeedback(checked.checkedMidi.bytes,res.note_evidence);}
          catch(err){logLine(it.name+' · '+String(err?.message||err),true);}
        }
        try { await deliverTakes(it,checked,cfg); }
        catch (e) {
          totals.pendingImport++;
          logLine(it.name+' · '+t('已生成，待入库')+' · '+String(e.message||e),true);
        }
        logDelivery(it);
        await inspectCandidates(it,cfg,checked,res.note_evidence);
        it.progress=100;it.status='done';lastCompleted=it;totals.done++;
      } else {
        it.issue = res?.issue || '';
        if(it.issue)saveRun(cfg,modelEntries,catalogId,rememberModelRun,res?.execution,it.issue);
        it.status = 'error'; it.error = (res && res.error) || (res ? 'code ' + res.code : '');
        totals.err += 1;
        logLine(it.name + t('：') + it.error, true);
      }
    } catch (e) {
      if(cancelAll.value||it.cancelRequested){it.status='canceled';totals.canceled++;}
      else { it.status = 'error'; it.error = (e && e.message) || String(e); totals.err += 1; logLine(it.name + t('：') + it.error, true); }
    } finally {
      if(it.status==='done'&&it.delivery?.midiId&&!it.delivery.pending)guide('',true,false,guideDelivery(it));
      else guide(it.delivery?.pending?'文件已写出，点击重试入库，无需重新转录。':'任务需要处理，请查看设备提示或任务中心。',false,true);
      it.cancelRequested=false;it.finalizing=false;
      runningJobIds.delete(jid);
      const rest = [...runningJobIds];
      currentJobId.value = rest.length ? rest[rest.length - 1] : null;
      persistQueues();
    }
  };
  const runQueue = async (q, qi) => {
    runQ = q; runningQueueId.value = q.id; totals.queueIndex = qi + 1;
    if (!userPinnedQueue) { activeQid.value = q.id; loadQueueSettings(q); }
    // 取这个队列自己的参数快照：如果用户把视图切到了别的队列，临时加载本队列设置取完再切回
    let cfgBase;
    if (activeQid.value === q.id) {
      cfgBase = collectParams();
    } else {
      const prevId = activeQid.value; const prevQ = currentQueue();
      loadQueueSettings(q);
      cfgBase = collectParams();
      if (prevQ) { activeQid.value = prevId; loadQueueSettings(prevQ); }
    }
    if (activeQid.value === q.id) q.items = queue.slice();
    q.items = Array.isArray(q.items) ? q.items : [];
    const target = effectiveTarget(q);
    const targetLabel = targetName(target);
    logLine(t('开始队列：') + q.name + (chain ? '（' + totals.queueIndex + '/' + totals.queueCount + '）' : '') + t(' · 产物：') + targetLabel);
    const worker=()=>drainPending({
      items:()=>itemsOf(q),paused:()=>paused.value||!!recovery.value||recoveryBusy.value,stopped:()=>cancelAll.value,
      run:it=>processOne(it,cfgBase,target),
    });
    await Promise.all(Array.from({ length: para }, () => worker()));
    if (activeQid.value === q.id) queue.splice(0, queue.length, ...(q.items || []));
    persistQueues();
    // 暂停时不要启动下一个队列（继续按钮会解除暂停）
    while (paused.value && !cancelAll.value) await new Promise((r) => setTimeout(r, 200));
  };
  let fatal=false;
  try {
    for(let qi=0;qi<work.length;qi++){
      if(cancelAll.value)break;
      await runQueue(work[qi],qi);
    }
  } catch(err){
    fatal=true;
    const issue=String(err.message||err);
    logLine(issue,true);
    toast(issue,'warn');
  } finally {
    countWaitingCancellation=null;
    totals.total=totalNow();
    running.value=false;busy.value=false;runningQueueId.value=0;
    clearInterval(trTimer);
    if(runQ&&activeQid.value===runQ.id)queue.splice(0,queue.length,...(runQ.items||[]));
    persistQueues();
  }
  if(fatal)return;
  const dN = totals.done; const eN = totals.err;
  if (totals.canceled) {
    const summary = t('本次转录已取消的任务') + ' · ' + totals.canceled;
    stage.value=summary;
    logLine(summary);
    toast(summary, 'warn');
  }
  progress.value = Math.round((dN+eN+totals.canceled) / Math.max(1, totals.total) * 100);
  if(dN&&!eN&&!totals.canceled&&!cancelAll.value){
    const last = lastCompleted;
    if (last) { lastOut.value = last.out; lastSource.value = last.path || ''; doneInfo.value = t('成功 ') + dN + t(' 首') + (last.note_count != null ? ' · ' + last.note_count + t(' 个音符') : ''); logLine(doneInfo.value); await analyzeQuality(last.out); }
    done.value = true;
    if(totals.pendingImport)toast(t('已生成，待入库')+' · '+totals.pendingImport+t(' 首'),'warn');
    else toast(chain ? t('顺序转录完成：成功 ') + dN + t(' 首（各队列产物已按各自歌单加入）') : t('批量转录完成：成功 ') + dN + t(' 首'), 'ok');
  } else if(dN&&eN){
    logLine(t('[失败] ') + eN + t(' 首失败，可在队列中点击「重试」。'), true);
    toast(t('批量转录完成：成功 ') + dN + t(' 首，失败 ') + eN + t(' 首'), 'warn');
  } else if (eN) {
    logLine(t('[失败] ') + eN + t(' 首失败，可在队列中点击「重试」。'), true);
    const reason = work.flatMap(itemsOf).find(item => item.status === 'error')?.error;
    toast([t('转录失败'), String(reason || '').trim().split('\n').pop()?.slice(0, 180)].filter(Boolean).join(' · '), 'warn');
  }
  if (cancelAll.value && !paused.value) logLine(t('已取消转录队列…'), true);
  if(!cancelAll.value&&!totals.canceled&&(dN||eN))playDoneChime(eN>0);
}
/** 转录结果结构体检：音符/轨道/长音/最大同时发声。MIDI 已落盘，不在主线程重跑模型。 */
async function analyzeQuality(path) {
  quality.value = null;
  try {
    const bytes = await bridge.readBinary(path);
    if (!bytes) return;
    quality.value=inspectOutput(bytes);
  } catch (e) { quality.value = { error: String(e && e.message || e) }; }
}
function inspectOutput(bytes) { return checkOutput(bytes,t).quality; }
/** 6.3.2：长音修复 —— 把超过 15 秒的音符截到 15 秒，写回原 MIDI。 */
async function repairLongNotes() {
  if (!lastOut.value || !quality.value || !quality.value.longNotes) return;
  try {
    const bytes = await bridge.readBinary(lastOut.value);
    const song = buildSong(parseMidi(bytes));
    let n = 0;
    for (const tr of song.tracks) for (const note of tr.notes) {
      if (song.baseSec(note.end) - song.baseSec(note.start) > 15) {
        note.end = Math.max(note.start + 1, Math.round(song.secToTick(song.baseSec(note.start) + 15)));
        n++;
      }
    }
    if (!n) { toast(t('没有需要修剪的长音'), 'ok'); return; }
    const out = encodeMidi(song.tracks,{division:song.tpb,smpte:song.smpte,tempoMap:song.tempoMap,sigMap:song.sigMap,preserveScoreStaff:true});
    const r = await bridge.saveBinary({name:String(lastOut.value).replace(/^.*[\\/]/,'').replace(/\.midi?$/i,'-trim.mid'),data:out,saveCopy:true});
    if(r?.canceled)return;
    if(r?.ok&&r.path)lastOut.value=r.path;
    if (!r || !r.ok) throw new Error((r && r.error) || 'write failed');
    await analyzeQuality(lastOut.value);
    toast(t('已修剪 ') + n + t(' 个超长音'), 'ok');
  } catch (e) { toast(t('修剪失败：') + (e.message || e), 'warn'); }
}
async function reviewResult(it){
  if(!it?.out||creation.busy)return;
  const guideDone=guideActions.begin('create.review',it.id);
  stopSourceAudio();
  try{
    const bytes=await bridge.readBinary(it.delivery?.baseline||it.out);
    if(!bytes)throw Error(t('转录结果文件不存在或为空'));
    const alt=it.delivery?.files?.arranged;
    let alternate=null;
    if(alt){
      try{
        const reviewed=checkOutput(await bridge.readBinary(alt.path),t);
        alternate={title:t('智能编排'),bytes:reviewed.checkedMidi.bytes,settings:{step:alt.step,strength:alt.strength}};
      }catch{toast(t('编排未完成，原演奏已保留'),'warn');}
    }
    const evidenceData=it.review?.measured?await cacheFeedback(bytes).catch(()=>null):null;
    const report=it.review||{};
    const source={kind:'audio',name:it.name,path:it.path};
    const ok=await creation.create({bytes,name:String(it.out).replace(/^.*[\\/]/,''),path:it.out,source,
      model:report.model||'',engine:report.engine||it.execution?.engine||'',evidenceData,report,operation:'transcribe',take:t('原演奏'),alternate});
    if(ok)guideDone(it.id,{...guideDelivery(it),project:creation.project?.id});else creation.open();
  }catch(e){toast(String(e.message||e),'warn');}
}
function stopSourceAudio(){
  previewEpoch++;
  previewing.value='';
  if(!srcAudio)return;
  srcAudio.onended=null;
  try{srcAudio.stop();srcAudio.disconnect();}catch{}
  srcAudio=null;
}
async function previewItem(it){
  if(previewing.value===it.path){stopSourceAudio();return;}
  if(mode.value!=='separate')setPrimary(it.path,true);
  stopSourceAudio();
  const epoch=previewEpoch;
  previewing.value=it.path;
  try{
    if(app.playing)await app.togglePlay();
    const {ctx}=ensureAudio();await ctx.resume();
    if(epoch!==previewEpoch)return;
    const from=cue.value;
    const clipped=!!bridge?.previewAudioClip;
    if(!clipped && (it.recording || (separationSource&&it.path===sepFile.value)))throw Error(t('无法读取原音频'));
    const bytes=clipped ? await bridge.previewAudioClip(it.path,from) : await readSource(it.path,'audio');
    if(epoch!==previewEpoch)return;
    if(!bytes)throw Error(t('无法读取原音频'));
    const audio=await ctx.decodeAudioData(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
    if(epoch!==previewEpoch)return;
    srcAudio=ctx.createBufferSource();srcAudio.buffer=audio;srcAudio.connect(ctx.destination);
    srcAudio.onended=()=>{if(epoch===previewEpoch)stopSourceAudio();};
    const offset=clipped ? 0 : from;
    srcAudio.start(0,offset,Math.min(15,audio.duration-offset));
  }catch(e){
    if(epoch===previewEpoch){stopSourceAudio();toast(t('原音频试听失败：')+e.message,'warn');}
  }
}
onDeactivated(()=>{stopSourceAudio();dropOver.value=false;closePickers();});
watch(()=>creation.opened,value=>{if(value){stopSourceAudio();closePickers();}});
/** 试听转录 MIDI：结果已自动入库，按输出路径找到对应曲目直接播放。 */
function playMidiResult() {
  if (!lastOut.value) return;
  const result=queues.flatMap(q=>q.items||[]).find(i=>i.out===lastOut.value)?.receipt;
  const hit = app.midiSongs.find(x=>result?x.id===result.midiId&&x.meta?.fp===result.midiVersion:x.meta?.path===lastOut.value);
  if (!hit) { toast(t('转录结果尚未入库，请先载入校对'), 'warn'); return; }
  stopSourceAudio();
  app.playSongById(hit.id);
}
async function openTranscribedForEdit() {
  if (!lastOut.value) return;
  try {
    const bytes = await bridge.readBinary(lastOut.value);
    if (!bytes) { toast(t('输出文件不存在或已被删除'), 'warn'); return; }
    await importFiles([{ name: String(lastOut.value).replace(/^.*[\\/]/, ''), bytes }]);
    setView('edit');
    toast(t('已载入转录结果，可校对'), 'ok');
  } catch (e) { toast(t('载入失败：') + (e.message || e), 'warn'); }
}
async function startTranscribe() {
  if(!canStart.value||selecting.value)return;
  const chain = !!chainMode.value;
  const activeQ = currentQueue();
  const activePending = activeQ ? pendingItemsOf(activeQ).length : 0;
  const pending = chain ? queues.reduce((s, q) => s + pendingItemsOf(q).length, 0) : activePending;
  if (!pending) { toast(t('请先选择音频文件'), 'warn'); return; }
  const est = estSec();
  const first = activeQ && pendingItemsOf(activeQ)[0] ? pendingItemsOf(activeQ)[0].name : '';
  const msg = chain
    ? t('确认开始转录？') + '\n' + t('顺序转录全部队列：') + queues.filter((q) => pendingItemsOf(q).length).length + t(' 个队列，共 ') + pending + t(' 首')
    : t('确认开始转录？\n文件：') + first + t('\n模式：') + (MODE_NAMES()[mode.value] || mode.value) + t('\n质量：') + (PERF_NAMES()[perf.value] || perf.value) + (est ? t('\n预计耗时：约 ') + fmtTime(est) : '');
  confirming.value=true;
  let ok;
  try {ok=await app.confirmDialog({title:t('开始转录'),msg,okText:t('开始')});}
  finally{confirming.value=false;}
  if(ok&&activeQ===currentQueue())void runBatch();
}
/* ---------------- 暂停 / 继续（用户 2026-10-14 要求） ----------------
   语义：**当前这首跑完就停**。中途硬停会白扔这一首已经算的部分（引擎只在收尾时落盘 MIDI，
   没有单文件断点），所以暂停落在「不再启动下一首」这个边界上；继续 = 从剩下的 pending 接着跑。 */
async function setPauseFlag(on) {
  if (!bridge?.setTranscribePause) return true;
  try {
    const result=await bridge.setTranscribePause(on);
    if (result?.ok===false) throw Error(result.error || t('操作失败'));
    return true;
  } catch (error) {
    const message=t('无法更新转录暂停状态')+' · '+String(error?.message||error);
    logLine(message,true);
    toast(message,'warn');
    return false;
  }
}

async function pauseBatch() {
  if (!running.value || paused.value) return;
  paused.value = true;
  if (!await setPauseFlag(true)) { paused.value=false; return; }
  if (!paused.value || cancelAll.value || !running.value) return;
  // 暂停点在哪取决于引擎（引擎侧见 engine/pause_gate.py 的表）：
  //  · MuScriptor 卡在 5 秒块之间、Dettato 在分段边界 → 当场停住，继续时从原处接着跑；
  //  · 钢琴 piano_pt 卡在我们自己的分批前向之间 → 手里这一批算完就停（秒级），同样不重算；
  //  · Aria-AMT / Transkun 是外部工具、一次调用跑完整首 → 这一首跑完再停（下一首不再启动）。
  const _rq = queues.find((q) => q.id === runningQueueId.value) || currentQueue();
  const _rmode = (_rq && _rq.mode) || mode.value;
  const _rpmodel = (_rq && _rq.pmodel) || pmodel.value;
  const pianoFast = _rmode === 'piano' && _rpmodel === 'piano_pt';
  const midFile = _rmode !== 'piano' || pianoFast;
  stage.value = t('已暂停');
  logLine(pianoFast
    ? t('已暂停：当前这首算完手里这一批就停住，点「继续」接着跑')
    : midFile ? t('已暂停：当前这首当场停住，点「继续」接着跑')
              : t('已暂停：当前这首跑完停住，点「继续」接着跑'));
  toast(t('已暂停'), 'ok');
}
async function resumeBatch() {
  if (!paused.value || !await setPauseFlag(false)) return;
  if (!paused.value || cancelAll.value) return; // The user may have cancelled while IPC was pending.
  paused.value = false;
  logLine(t('继续转录…'));
  toast(t('继续转录'), 'ok');
  // 正常情况下 worker 还挂在原来的那一首上（不重启、不重算）；只有「暂停恰好落在两首之间、
  // worker 已退出」这种边界情况才需要重新起跑。
  if (!running.value) runBatch();
}
function cancelTranscribe() {
  if((!busy.value&&!paused.value)||cancelAll.value)return;
  cancelAll.value = true;
  gpuInbox.close();
  paused.value = false;
  void setPauseFlag(false);   // 引擎不能卡在暂停里
  stage.value = '';
  // 并行模式下取消所有在跑任务
  const jobs=new Set([...(window.__fufumidiRunningJobs||[]),...reviewJobs.values()]);
  if(currentJobId.value)jobs.add(currentJobId.value);
  for(const jid of jobs)if(bridge?.cancel)void bridge.cancel(jid);
  logLine(t('已请求取消转录队列…'), true);
}
function openOutput() {
  if (!lastOut.value) return;
  if (bridge && bridge.openOutput) bridge.openOutput(lastOut.value);
  else toast(t('请使用桌面版打开输出文件夹'), 'warn');
}

/* ---------------- 智能修正 ---------------- */
async function pickRfAudio() {
  if (bridge && bridge.pickAudio) { try { const p = await bridge.pickAudio(); if (p) rf.audio = p; } catch (e) {} }
  else toast(t('请使用桌面版 FuFumidi 选择音频'), 'warn');
}
async function pickRfMidi() {
  if (bridge && bridge.pickFile) {
    try { const p = await bridge.pickFile({ filters: [{ name: 'MIDI', extensions: ['mid', 'midi', 'kar', 'rmi'] }] }); if (p) rf.midi = p; } catch (e) {}
  } else toast(t('请使用桌面版 FuFumidi 选择 MIDI'), 'warn');
}
function rl(txt, isErr) {
  rf.logs.push({ txt, isErr: !!isErr });
  if (rf.logs.length > 500) rf.logs.splice(0, rf.logs.length - 500);
}
async function startRefine() {
  if (rf.busy) return;
  if (!rf.midi || !rf.audio) { toast(t('请先导入原音频与 MIDI 文件'), 'warn'); return; }
  if (!bridge || !bridge.refine) { toast(t('请使用桌面版 FuFumidi 进行修正'), 'warn'); return; }
  rf.busy = true; rf.jobId++; rf.progress = 0; rf.logs = [];
  rl(t('开始智能修正…（对齐起音 / 还原力度 / ') + (rf.mode === 'vocal' ? t('声部平衡') : t('清理杂音')) + t('）'));
  try {
    const res = await bridge.refine({ id: rf.jobId, audio: rf.audio, midi: rf.midi, mode: rf.mode, stemBalance: rf.stem });
    rf.progress = res.ok ? 100 : 0;
    if (res.ok && res.out) {
      const s = res.stats || {};
      rl(t('完成！起音吸附 ') + (s.onset_moved || 0) + t(' 个 · 尾音修正 ') + (s.offset_moved || 0) + ' · ' +
        (s.pitch_fixed ? t('音高修正 ') + s.pitch_fixed + ' · ' : '') +
        (s.micro_removed ? t('清理微音符 ') + s.micro_removed + ' · ' : '') +
        (s.lead_track ? t('主奏=[') + s.lead_track + '] · ' : '') +
        (s.vel_balanced ? t('力度调整 ') + s.vel_balanced + t(' 个音符 · ') : '') +
        t('输出 ') + (s.notes_out || '') + t(' 音符'));
      rf.midi = res.out;
      rf.info = t('输出 ') + String(res.out).replace(/^.*[\\/]/, '') + t(' · 耗时 ') + (s.elapsed_s != null ? s.elapsed_s + 's' : '');
      toast(t('智能修正完成'), 'ok');
    } else {
      rl(t('[失败] 修正未成功：') + (res.error || t('请查看上方日志。')), true);
      toast(t('修正失败'), 'warn');
    }
  } catch (e) {
    rl(t('[错误] ') + (e.message || String(e)), true);
    toast(t('修正失败'), 'warn');
  } finally {
    rf.busy = false;
  }
}
async function openRefineResult() {
  try {
    const bytes = await bridge.readBinary(rf.midi);
    if (!bytes) { toast(t('修正输出文件不存在或已被删除'), 'warn'); return; }
    await importFiles([{ name: String(rf.midi).replace(/^.*[\\/]/, ''), bytes }]);
    setView('edit');
    toast(t('已载入修正结果'), 'ok');
  } catch (err) { toast(t('载入失败：') + err.message, 'warn'); }
}

/* ---------------- 引擎日志 ---------------- */
let firstActivation = true;
onActivated(() => {
  if (!firstActivation) void refreshModelStatus();
  firstActivation = false;
  const job = takeConversion('transcribe');
  if (job) addPaths(job.map(file => file.path));
  const recording=takeConversion('library-transcribe');
  if(!recording)return;
  if(running.value||busy.value||sepBusy.value)return toast(t('当前任务进行中，请稍后重试'),'warn');
  if(recording.tool==='separate'){
    onModeChange('separate');
    selectSeparateFile(recording.path,recording);
  }else{
    if(mode.value==='separate')onModeChange(recognitionMode);
    addPaths([recording.path],recording);
    setPrimary(recording.path,true);
  }
});
let offLog = null, offRefine = null, offModelProg = null, offSeparate = null, offSepProg = null;
onMounted(() => {
  loadQueue();
  loadPresets();
  loadMsPresets();
  loadPerfDefault();
  probeEngine();
  refreshModelStatus();
  if (bridge && bridge.onEngineLog) {
    offLog = bridge.onEngineLog(p => {
      if (!p) return;
      // MuScriptor 真实分块进度（引擎侧 ###PROG 前缀）：只更新进度，不进日志面板
      const ln = p.line ? String(p.line).trim() : '';
      if (ln.indexOf('###PROG ') === 0) {
        try {
          const d = JSON.parse(ln.slice(8));
          const qid = parseInt(String(p.id).replace(/^batch/, ''), 10);
          const current = queues.find(q=>q.id===runningQueueId.value);
          const it = (current?.items || queue).find(x=>x.id===qid);
          if (it && d) {
            if(d.stage==='harmony')it.analyzingHarmony=true;
            // percent 优先：引擎给的是**总进度**（阶段权重已计入，如 MIROS 的
            // 加载模型 3% / 推理 20→90 / 整理音符 90→98）。只给 completed/total
            // 的老引擎（MuScriptor）走分块比例。两者都只前进不后退。
            if (d.percent != null) {
              const pp = Math.max(0, Math.min(99, Math.round(Number(d.percent) || 0)));
              if (pp > (it.realPct || 0)) it.realPct = pp;
              it._realPctAt = Date.now();
            } else if (d.total > 0) {
              const pp = Math.min(99, Math.round(d.completed / d.total * 100));
              if (pp > (it.realPct || 0)) it.realPct = pp;
              it._realPctAt = Date.now();
              const _now = Date.now();
              const _comp = Number(d.completed) || 0;
              if (it._etaLastAt && _comp > (it._etaLastCompleted || 0)) {
                const _q = queues.find((x) => (x.items || []).some((y) => y.id === it.id)) || currentQueue();
                trRecordEtaWindows((_q && _q.modelKey) || currModelKey(),
                                   _comp - (it._etaLastCompleted || 0),
                                   (_now - it._etaLastAt) / 1000);
                it._etaMeasured = true;
              }
              it._etaLastAt = _now; it._etaLastCompleted = _comp;
            }
          }
        } catch (e) {}
        return;
      }
      if (p.id === currentJobId.value || String(p.id).indexOf('batch') === 0) {
        if (p.line) logLine(p.line);   // 详细引擎日志进日志面板；stage 由统一进度信息接管
      }
    });
  }
  if (bridge && bridge.onRefineLog) {
    offRefine = bridge.onRefineLog(p => { if (p && p.id === rf.jobId && p.line) rl(p.line); });
  }
  if (bridge && bridge.onModelProgress) {
    offModelProg = bridge.onModelProgress(recordProgress);
  }
  if (bridge && bridge.onSeparateLog) {
    offSeparate = bridge.onSeparateLog(p => { if (sepBusy.value && p && p.id === 'sep' + sepJobId.value && p.line) logSep(p.line); });
  }
  if (bridge && bridge.onSeparateProgress) {
    offSepProg = bridge.onSeparateProgress(p => {
      if (!sepBusy.value || !p || p.id !== 'sep' + sepJobId.value || p.percent == null) return;
      const pct = Math.round(p.percent);
      sepProgress.value = Math.max(sepProgress.value, Math.min(100, pct));
      const el = (Date.now() - sepStartAt.value) / 1000;
      const frac = Math.max(0.01, p.percent / 100);
      const eta = Math.max(0, Math.round(el / frac * (1 - frac)));
      sepStage.value = t('分块处理 ') + pct + '% · ' + t('已用 ') + fmtTime(el) + (eta > 0 ? ' · ' + t('剩余约 ') + fmtTime(eta) : '');
    });
  }
  // E2E/调试钩子：只暴露队列操作，不改变正常交互；用于无文件对话框验证
  // 「运行中切换队列」「顺序转录」两条真实流程（见 scripts/e2e/cases/transcribe-queue-chain.mjs）。
  try {
    window.__fufumidiTranscribe = {
      addPaths,
      runBatch,
      switchQueue,
      setChainMode,
      state: () => ({
        running: running.value, paused: paused.value, runningQueueId: runningQueueId.value,
        activeQid: activeQid.value, chainMode: chainMode.value,
        queues: queues.map((q) => ({ id: q.id, name: q.name, playlistTarget: q.playlistTarget || '', items: (q.items || []).map((i) => ({ id: i.id, name: i.name, status: i.status, note_count: i.note_count || 0 })) })),
      }),
    };
  } catch (e) {}
});
onBeforeUnmount(() => {
  stopSourceAudio();
  try { delete window.__fufumidiTranscribe; } catch (e) {}
  if (trTimer) clearInterval(trTimer);
  if (offLog) offLog();
  if (offRefine) offRefine();
  if (offModelProg) { try { offModelProg(); } catch (e) {} offModelProg = null; }
  if (offSeparate) { try { offSeparate(); } catch (e) {} offSeparate = null; }
  if (offSepProg) { try { offSepProg(); } catch (e) {} offSepProg = null; }
});
</script>

<template>
  <div ref="pageEl" class="page tr-view tr-desk">
    <CreationHeading tab="transcribe">
      <AiStudio :blocked="running || sepBusy || rf.busy" />
      <button v-if="isDesktop" class="btn sm ghost" @click="app.ui.settingsTab = 'gpu'; app.ui.settingsOpen = true">{{ t('GPU 加速') }}</button>
      <div class="tr-device">
        <span v-if="!isDesktop" class="tag warn-tag">{{ t('请使用桌面版') }}</span>
        <span v-if="gpuInfo" class="tag accent">{{ gpuInfo }}</span>
        <span v-if="gpuDetail" class="tag" data-guide="gpu-detail" :title="gpuDetail">{{ gpuDetail }}</span>
      </div>
    </CreationHeading>

      <div class="tr-modes" :data-guide-mode="mode" :data-guide-model="activeModelId" :data-guide-ready="modelStatus[activeModelId]===true" :data-guide-installing="!!installs[activeModelId]?.active"
      :data-guide-missing="!!activeModelMissing" :data-guide-repair="!!modelEntries[activeModelId]?.needsRepair"
      :data-guide-paused="!!paused" :title="lockText" role="group" :aria-label="t('引擎模式')" @keydown="focusMenuButton">
        <button class="tr-mode" :disabled="locked||selecting" :class="{ active: mode === 'universal' }" :aria-pressed="mode === 'universal'" data-guide="mode-universal" @click="onModeChange('universal')">
          <Icon name="transcribe" :size="18" /><b>{{ t('通用识别') }}</b>
        </button>
        <button class="tr-mode" :disabled="locked||selecting" :class="{ active: mode === 'piano' }" :aria-pressed="mode === 'piano'" data-guide="mode-piano" @click="onModeChange('piano')">
          <Icon name="roll" :size="18" /><b>{{ t('钢琴专用') }}</b>
        </button>
        <button class="tr-mode" :disabled="locked||selecting" :class="{ active: mode === 'separate' }" :aria-pressed="mode === 'separate'" data-guide="mode-separate" @click="onModeChange('separate')">
          <Icon name="splitAudio" :size="18" /><b>{{ t('音频处理') }}</b>
        </button>
      </div>
    <div class="tr-layout">
    <aside class="tr-inputs" :class="{'tr-accept':dropOver}" @dragover.stop.prevent="allowFiles" @dragleave="leaveFiles" @drop.stop.prevent="onDrop">
    <Transition name="trSwap" mode="out-in" v-bind="modePanelTransition" @after-enter="refreshSourceWave">
    <div v-if="mode === 'separate'" class="card tr-drop-card">
        <div class="tr-drop" :class="{ over: dropOver }" data-guide="audio-drop" role="button" :aria-disabled="sepBusy||selecting" :title="lockText" :tabindex="sepBusy||selecting ? -1 : 0"
          @click="pickSepFile" @keydown.enter.self.prevent="pickSepFile" @keydown.space.self.prevent="pickSepFile">
        <div class="td-ic"><Icon name="transcribe" :size="26" /></div>
        <div class="td-txt">
          <b>{{ sepFile ? String(sepFile).replace(/^.*[\\/]/, '') : t('拖入音频 / 点击选择') }}</b>
            <span>{{ sepDur ? fmtTime(sepDur) : 'MP3 · WAV · FLAC · M4A' }}</span>
        </div>
      </div>
      <div ref="waveBox" class="tr-wave hidden">
        <canvas ref="waveEl" width="700" height="64"></canvas>
        <input v-model.number="cue" type="range" min="0" :max="Math.max(.1, sourceDuration-.1)" step=".1"
          :aria-label="t('试听起点')" :title="t('试听起点') + ' · ' + fmtTime(cue)">
        <span>{{fmtTime(cue)}}</span>
      </div>
        <button v-if="sepFile" class="btn sm ghost tr-original" :title="t('试听选段')" @click="previewItem({path:sepFile})">
          <Icon :name="previewing===sepFile?'stop':'play'" :size="14" />{{ t('原音') }} · 15 s
        </button>
      </div>
    <div v-else class="card tr-drop-card">
      <div class="tr-drop" :class="{ over: dropOver }" data-guide="audio-drop" role="button"
        :aria-disabled="selecting||confirming" :tabindex="selecting||confirming?-1:0" @keydown.enter.self.prevent="pickAudio" @keydown.space.self.prevent="pickAudio"
           @click="pickAudio">
        <div class="td-ic"><Icon name="transcribe" :size="26" /></div>
        <div class="td-txt">
          <b>{{ dropOver ? t('松开添加文件') : t('拖入音频 / 点击选择') }}</b>
          <span>{{ t('支持多选 · MP3 / WAV / FLAC / M4A / 视频') }}</span>
        </div>
        <input ref="fileInput" type="file" accept="audio/*,video/*" hidden multiple @click.stop @change="onFileChange">
      </div>
      <label class="tr-profile" v-if="queue.length">{{t('音源类型')}}
        <select class="select-input" data-source-profile v-model="profile" @change="pickProfile" :disabled="running">
          <option v-for="[key,name] in profiles" :key="key" :value="key">{{name}}</option>
        </select>

      </label>
      <div v-if="audioInfo" class="tr-audio-info"><Icon name="music" :size="13" /> {{ audioInfo }}</div>
      <div ref="waveBox" class="tr-wave hidden">
        <canvas ref="waveEl" width="700" height="64"></canvas>
        <input v-model.number="cue" type="range" min="0" :max="Math.max(.1, sourceDuration-.1)" step=".1"
          :aria-label="t('试听起点')" :title="t('试听起点') + ' · ' + fmtTime(cue)">
        <span>{{fmtTime(cue)}}</span>
      </div>
      <div class="tr-batch-head">
        <div>
          <div class="fb-label">{{ t('转录队列') }}</div>

        </div>
        <div class="tr-batch-ctls">
          <button class="btn sm" :disabled="selecting||confirming" @click="pickAudio"><Icon name="plus" :size="13" />{{ t('文件') }}</button>
          <button class="btn sm" :disabled="selecting||confirming" @click="pickFolder"><Icon name="folder" :size="13" /> {{ t('文件夹') }}</button>
          <button v-if="busy && !paused" class="btn sm" :disabled="cancelAll" @click="pauseBatch"><Icon name="pause" :size="13" />{{ t('暂停') }}</button>
          <button v-else-if="paused" class="btn sm" @click="resumeBatch"><Icon name="play" :size="13" />{{ t('继续') }}</button>
          <button v-if="queue.some(i => ['error','canceled'].includes(i.status))" class="btn sm ghost" :disabled="locked||!isDesktop||activeModelMissing" :title="lockText" @click="retryAll">{{ t('重试全部') }}</button>
          <button v-if="queue.some(i => i.status === 'done')" class="btn sm ghost" :disabled="locked" :title="lockText" @click="clearDone">{{ t('清空完成') }}</button>
          <select v-if="queue.length>1" class="select-input" :aria-label="t('排序')" v-model="sort" style="width:auto;padding:4px 8px;font-size:var(--fs-xs)">
            <option value="default">{{ t('默认顺序') }}</option><option value="name">{{ t('按名称') }}</option>
            <option value="type">{{ t('按类型') }}</option><option value="duration">{{ t('按时长') }}</option>
          </select>
          <button v-if="queue.length" class="btn sm danger" :disabled="locked" :title="lockText" @click="clearQueue">{{ t('清空') }}</button>
        </div>
      </div>
      <section v-if="recovery" class="tr-recover" role="group" data-guide="gpu-recovery" :data-recovery-job="recovery.id" :data-recovery-kind="recovery.issue" :data-recovery-can-cpu="!!recovery.canCpu" :aria-label="t('转录等待处理')">
          <b role="alert">{{ t('转录等待处理') }} · {{recovery.name}}</b>
          <p>{{ recovery.issue==='GPU_MEMORY' ? t('小批量重试后显存仍不足') : recovery.canCpu ? t('GPU 初始化或运行失败，队列已暂停') : t('模型运行依赖不完整，请先到资源中心修复') }}</p>
          <details v-if="recovery.detail"><summary>{{t('查看原因')}}</summary><code>{{recovery.detail}}</code></details>
          <div class="tr-recover-actions">
            <button v-if="recovery.canCpu" class="btn primary sm" @click="answerRecovery('cpu')">{{t('本曲用 CPU 继续')}}</button>
            <button class="btn sm" @click="answerRecovery('retry')">{{t('重试本曲')}}</button>
            <button v-if="!recovery.vulkan && recovery.issue==='GPU_RUNTIME'" class="btn sm" @click="answerRecovery('repair')">{{t('修复增强包并重试')}}</button>
            <a v-if="!recovery.canCpu" class="btn sm" href="#/resources?tab=model">{{t('前往资源中心')}}</a>
            <button class="btn ghost sm" @click="answerRecovery('skip')">{{t('跳过本曲')}}</button>
            <label v-if="!recovery.batch&&recovery.canCpu"><input type="checkbox" v-model="rememberRecovery"> {{t('单曲任务记住 CPU 或跳过选择')}}</label>
          </div>
        </section>
        <div class="fb-hint" v-if="queue.length && sort !== 'default'" style="margin:-4px 0 6px">{{ t('拖动排序需切回「默认顺序」') }}</div>
      <!-- 多队列：切队列 = 切模型与参数（每个队列自带一份设置） -->
      <div v-if="queues.length" class="tr-queues">
        <span class="fb-label" style="margin:0">{{ t('队列') }}</span>
        <div v-for="q in queues" :key="q.id" class="tr-queue-choice" :data-job-id="q.id">
          <QueueOrder v-if="queues.length>1" horizontal :row-id="q.id" :name="q.name" :positions="queuePositions"
            :reason="lockText" @move="moveQueue" @invalid="invalidDrop"/>
          <button class="fu-ctl fu-ctl--sm tr-pill" :class="{active:q.id===activeQid}" :aria-pressed="q.id===activeQid"
            :title="queueSummary(q)" @click="switchQueue(q)" data-grab>
            {{q.name}}<i v-if="q.id===runningQueueId" class="tr-q-run" :title="t('正在转录')">▶</i><i v-if="queueCount(q)" class="tr-q-n">{{queueCount(q)}}</i>
          </button>
        </div>
        <button class="btn sm ghost" @click="addQueue"><Icon name="plus" :size="13" />{{ t('新建队列') }}</button>
          <details class="tr-manage">
            <summary>{{t('管理')}}</summary>
            <div>        <button class="btn sm ghost" :disabled="!currentQueue()" @click="renameQueue(currentQueue())">{{ t('重命名') }}</button>
        <button class="btn sm ghost" :disabled="!currentQueue()" @click="duplicateQueue(currentQueue())">{{ t('复制') }}</button>
        <button class="btn sm ghost danger" :title="lockText" :disabled="locked || queues.length <= 1 || !currentQueue()" @click="removeQueue(currentQueue())">{{ t('删除队列') }}</button>
            </div>
          </details>
        <label v-if="queues.length>1" class="tr-chain" data-guide="chain-queues" :title="t('打开后按队列顺序：一个队列跑完自动接着跑下一个（默认关）')">
          <input type="checkbox" :checked="chainMode" :disabled="running" @change="setChainMode($event.target.checked)">
          <span>{{ t('依次转录全部队列') }}</span>
        </label>
        <label class="tr-queue-target" data-guide="queue-playlist" :title="t('这个队列的转录产物完成后加入哪个歌单')">
          <span>{{ t('产物歌单') }}</span>
          <select class="select-input" :value="queueTarget(currentQueue())" :disabled="running || busy" @change="setQueueTarget">
            <option value="">{{ t('跟随当前歌单') }}</option>
            <option value="all">{{ t('仅加入全部曲目') }}</option>
            <option v-for="pl in playlist.playlists" :key="pl.id" :value="pl.id">{{ pl.name }}</option>
          </select>
        </label>
      </div>
      <TransitionGroup v-if="queue.length" name="fade" tag="div" class="tr-batch-list">
        <div class="tr-batch-item" v-for="it in sortedQueue" :key="it.id" :data-job-id="it.id" :data-job-status="it.status"
             :data-guide-pending="!!it.delivery?.pending"
             :data-guide-dual="it.delivery?.policy==='dual'&&!!it.delivery.files?.arranged"
             :data-guide-loaded="it.duration>0">
          <QueueOrder v-if="queue.length>1" :row-id="it.id" :name="it.name" :positions="filePositions"
            :reason="sort!=='default'?t('拖动排序需切回「默认顺序」'):lockText" @move="moveFile" @invalid="invalidDrop"/>
          <button type="button" class="tb-name" data-grab :title="it.path" :aria-pressed="it.path===audioPath" @click="setPrimary(it.path,true)">{{ it.name }}
            <small class="tb-fileinfo" v-if="it.duration">{{fmtTime(it.duration)}} <template v-if="it.sampleRate"> · {{it.sampleRate}} Hz</template><template v-if="it.channels"> · {{it.channels}} ch</template>
              <template v-if="it.review?.quality"> · {{t('复音峰值')}} {{it.review.quality.maxPoly}} · {{t('超长音')}} {{it.review.quality.longNotes}}</template>
            </small>
            <small v-if="it.status === 'done' && it.execution" class="muted tb-execution">{{ [executionLabel(it.execution), executionRequestedLabel(it.execution)].filter(Boolean).join(' · ') }}</small>
            <small v-if="it.delivery?.arrangementError" class="tb-issue" :title="it.delivery.arrangementError">{{t('编排未完成，原演奏已保留')}}</small>
                    <small v-else-if="it.delivery?.policy==='dual'&&it.delivery?.files?.arranged">{{t('原演奏')}} + {{t('智能编排')}}</small>
                    <small v-if="it.review?.inspection" class="tb-issue" :title="it.review.inspection.error||''">{{reviewStatus(it.review.inspection)}}</small>
                    <small v-if="it.status==='done' && it.review?.harmonyError" class="tb-issue" :title="it.review.harmonyError">{{t('和弦分析未完成，MIDI 已保留')}}</small>
            <small v-if="it.status === 'error'" class="tb-issue" :title="it.error">{{ engineHint(it.issue) || it.error }}</small>
          </button>
          <button class="btn sm ghost" data-transcribe-audition :aria-label="t('试听选段')" :title="t('试听选段')" @click="previewItem(it)">
            <Icon :name="previewing===it.path?'stop':'play'" :size="13"/>15s
          </button>
          <span class="tb-bar" role="progressbar" :aria-label="it.name" :aria-valuenow="Math.round(it.progress||0)"><i :style="{ transform:'scaleX('+Math.round(it.progress||0)/100+')' }"></i></span>
          <span class="tb-badge" :class="it.status">{{batchStatus(it)}}{{it.status==='done'&&it.note_count?' · '+it.note_count:it.status==='running'&&!it.finalizing&&!it.waitingForRecovery&&!it.analyzingHarmony?' · '+Math.round(it.progress||0)+'%':''}}</span>
          <button v-if="it.status==='error'||it.status==='canceled'" data-guide-retry class="btn sm ghost" :title="lockText" :disabled="locked||!isDesktop||activeModelMissing" @click="retryItem(it)">{{ t('重试') }}</button>
          <template v-else-if="it.status === 'done' && it.out">
            <button v-if="it.delivery?.arrangementError" data-guide-retry class="btn sm" :disabled="it.retrying||running" @click="retryImport(it)">{{t('重试编排')}}</button>
                      <TranscriptionSource v-else-if="it.receipt" :result="it.receipt"/>
            <button v-else-if="it.recording||it.delivery?.pending" data-guide-retry class="btn sm" :disabled="it.retrying||running" @click="retryImport(it)">{{t('重试入库')}}</button>
            <button class="btn sm" data-review-result :title="t('创作工程')+' · '+t('校对与编排')" :disabled="creation.busy" @click="reviewResult(it)"><Icon name="roll" :size="13"/>{{t('校对与编排')}}</button>
            <StudioMidiButton :path="it.out" />
            <button class="btn sm ghost" @click="addResultToProject(it)">{{ t('作为新轨送到调教') }}</button>
          </template>
          <button v-if="it.inspecting" class="btn sm ghost" :disabled="it.skipReview" @click="stopReview(it)">{{t('取消复核')}}</button>
                    <button v-else-if="running&&['pending','running'].includes(it.status)" class="btn sm ghost danger"
            :disabled="cancelAll||it.cancelRequested||it.finalizing" :aria-label="t('取消')+' · '+it.name" @click="cancelItem(it)">{{it.status==='pending'?t('取消排队'):t('取消')}}</button>
          <button v-else-if="!locked" class="btn sm ghost danger" :disabled="it.retrying" :aria-label="t('移除')+' · '+it.name" @click="removeItem(it)">{{ t('移除') }}</button>
        </div>
      </TransitionGroup>
      <div v-if="queue.length" class="tr-batch-stat muted small" role="status">{{queueStat}}
        <span v-if="probingCount" aria-live="off"> · {{t('正在识别文件')}} {{probingCount}}</span>
      </div>
    </div>
    </Transition>
    </aside>
    <div class="card tr-card tr-settings">
      <p v-if="locked" class="tr-lock" role="status">{{lockText}}</p>
      <!-- ★ 切换动画：只包"随模式变化"的内容（引擎模式三张选择卡本身不动）
           方向感：往后切（通用→钢琴→音频）从右进、往回切从左进，比单纯淡入淡出"有说法" -->
      <Transition :name="swapDir === 'fwd' ? 'trSwapFwd' : 'trSwapBack'" mode="out-in" v-bind="modePanelTransition" @after-leave="onSwapLeft">
      <fieldset :key="mode" class="tr-mode-body" :disabled="locked" :title="lockText" :aria-label="t('引擎模式')">

      <div v-if="mode === 'universal'" class="tr-submodels">
        <ModelCatalogLinks group="transcribe"><div class="fb-label">{{ t('通用模型') }}</div></ModelCatalogLinks>
          <TranscribeModelBar mode="universal" v-model="umodel" :size="msSize" :available="modelStatus"
            :progress="installs" :entries="modelEntries" @download="installModel" @cancel="cancelInstall" />
        <div v-if="umodel === 'dettato'" class="tr-queues" data-guide="dettato-device">
          <span class="muted small">{{ t('推理设备') }}</span>
          <button v-for="d in ['auto','cpu']" :key="d" class="fu-ctl tr-pill" :class="{active:dettatoDevice===d}"
            :aria-pressed="dettatoDevice===d" @click="dettatoDevice=d">{{ d==='auto'?t('自动'):t('仅 CPU') }}</button>
          <button v-for="backend in ['native-cpu','vulkan']" :key="backend" class="fu-ctl tr-pill"
            :class="{active:dettatoDevice===backend}" :aria-pressed="dettatoDevice===backend"
            @click="dettatoDevice=backend">Dettato.cpp · {{backend==='vulkan'?'Vulkan':'CPU'}}</button>
        </div>
        <div v-if="nativeMode" class="tr-native" data-native-settings>
          <div class="tr-queues">
            <span class="muted small">{{t('原生权重')}}</span>
            <button v-for="p in ['f16','f32']" :key="p" class="fu-ctl tr-pill" :class="{active:nativePrecision===p}"
              :aria-pressed="nativePrecision===p" @click="nativePrecision=p">{{p.toUpperCase()}} · {{p==='f16'?'70.3':'124'}} MiB</button>
            <label v-if="dettatoDevice==='vulkan'" class="small">Vulkan ID
              <input type="number" class="select-input" v-model="nativeIndex" min="0" max="999" :placeholder="t('自动')" />
            </label>
          </div>
          <p class="muted small">{{t('实验性原生转录。分轨与音色可能不同，Vulkan 设备编号取自原生引擎。')}}</p>
          <div class="tr-queues">
            <span class="small">Dettato.cpp · {{modelStatus.dettato_native?t('文件已校验'):t('需要原生引擎包')}}</span>
            <button v-if="installs.dettato_native?.active" class="btn sm" @click="cancelInstall('dettato_native')">{{t('取消')}} · {{installs.dettato_native.percent}}%</button>
            <template v-else>
              <button v-if="!modelStatus.dettato_native" class="btn sm primary" @click="installModel('dettato_native')">{{t('下载')}} Dettato.cpp</button>
              <NativeDettatoImport @installed="refreshModelStatus"/>
            </template>
            <span v-if="modelStatus[nativeWeightId]" class="small">{{nativePrecision.toUpperCase()}} · {{t('文件已校验')}}</span>
            <button v-else-if="installs[nativeWeightId]?.active" class="btn sm" @click="cancelInstall(nativeWeightId)">{{t('取消')}} · {{installs[nativeWeightId].percent}}%</button>
            <button v-else class="btn sm" @click="installModel(nativeWeightId)">{{t('下载')}} {{nativePrecision.toUpperCase()}}</button>
          </div>
        </div>
        <div v-if="umodel === 'muscriptor'" class="fu-ctl tr-pills">
          <button class="fu-ctl tr-pill" :class="{ active: msSize === 'small' }" @click="msSize = 'small'">Small · 100M</button>
          <button class="fu-ctl tr-pill" :class="{ active: msSize === 'medium' }" @click="msSize = 'medium'">Medium · 300M</button>
          <button class="fu-ctl tr-pill" :class="{ active: msSize === 'large' }" @click="msSize = 'large'">Large · 1.3B</button>
        </div>
        <div v-if="umodel === 'muscriptor'" class="tr-ms-instruments">
          <div class="fu-ctl tr-pills">
            <button class="fu-ctl tr-pill" :class="{ active: msInstruments === 'adaptive' }" @click="msInstruments = 'adaptive'">{{ t('自适应') }}</button>
            <button class="fu-ctl tr-pill" :class="{ active: msInstruments === 'probe' }" @click="msInstruments = 'probe'">{{ t('锁定配器') }}</button>
            <button class="fu-ctl tr-pill" :class="{ active: msInstruments === 'none' }" @click="msInstruments = 'none'">{{ t('自由识别') }}</button>
            <button class="fu-ctl tr-pill" :class="{ active: msManual }" @click="msInstruments = ''; msMoreGroups = false">{{ t('手选乐器') }}</button>
          </div>
          <template v-if="msManual">
            <div class="fu-ctl tr-pills">
              <button v-for="g in MS_GROUPS" :key="g[0]" class="fu-ctl tr-pill" :class="{ active: msSelected.includes(g[0]) }" :title="g[0]" @click="toggleMsGroup(g[0])">{{ t(g[1]) }}</button>
            </div>
            <div class="fu-ctl tr-pills">
              <button class="fu-ctl tr-pill" @click="msMoreGroups = !msMoreGroups">{{ msMoreGroups ? t('收起更多乐器') : t('更多乐器（官方 35 组）') }}</button>
              <button class="fu-ctl tr-pill" @click="msInstruments = ''">{{ t('清空所选') }}</button>
              <button class="fu-ctl tr-pill" @click="msInstruments = 'none'">{{ t('切回自动识别') }}</button>
            </div>
            <div v-if="msMoreGroups" class="fu-ctl tr-pills">
              <button v-for="id in MS_GROUPS_ALL" :key="id" class="fu-ctl tr-pill" :class="{ active: msSelected.includes(id) }" @click="toggleMsGroup(id)">{{ id }}</button>
            </div>
            <input class="text-input" v-model="msInstruments"
                   :placeholder="t('限定乐器组（留空 = 官方自动识别），例：drums,acoustic_piano,electric_bass')">

            <div class="fu-ctl tr-pills">
              <button class="fu-ctl tr-pill" @click="msInstruments = 'voice,drums,acoustic_piano,acoustic_guitar,clean_electric_guitar,electric_bass'">{{ t('人声 + 伴奏（带唱的歌）') }}</button>
              <button class="fu-ctl tr-pill" @click="msInstruments = 'drums,acoustic_piano,acoustic_guitar,clean_electric_guitar,electric_bass,voice'">{{ t('常用编制 + 鼓') }}</button>
              <button class="fu-ctl tr-pill" @click="msInstruments = 'drums,acoustic_piano'">{{ t('钢琴 + 鼓') }}</button>
            </div>

          </template>

        </div>
        <div v-if="umodel === 'muscriptor'" class="tr-ms-instruments">
          <div class="fu-ctl tr-pills">
            <button class="fu-ctl tr-pill" :class="{ active: msDecode === 'greedy' }" @click="msDecode = 'greedy'">{{ t('稳定解码') }}</button>
            <button class="fu-ctl tr-pill" :class="{ active: msDecode === 'sample' }" @click="msDecode = 'sample'">{{ t('采样解码') }}</button>
          </div>

        </div>

      </div>

      <!-- 钢琴子模型：piano-transcription / Aria-AMT / Transkun -->
      <div v-if="mode === 'piano'" class="tr-submodels">
        <ModelCatalogLinks group="transcribe"><div class="fb-label">{{ t('钢琴模型') }}</div></ModelCatalogLinks>
          <TranscribeModelBar mode="piano" v-model="pmodel" :size="msSize" :available="modelStatus"
            :progress="installs" :entries="modelEntries" @download="installModel" @cancel="cancelInstall" />

          <div v-if="pmodel === 'transkun_v2_aug'" class="tr-perf-hint">{{ t('此版本的音符时值已包括踏板延音。要保留原始按键时值，请选 No Ext。') }}</div>
          <div v-if="pmodel === 'aria' && !cudaReady" class="tr-perf-hint tr-warn">{{ t('Aria 需要 CUDA') }}</div>
      </div>

      <!-- 音频处理：当前模型 + 选择模型（与「通用模型 / 钢琴模型」同一种 pill 行） -->
      <div v-if="mode === 'separate'" class="tr-submodels">
        <ModelCatalogLinks group="audio"><div class="fb-label">{{ t('处理模型') }}</div></ModelCatalogLinks>
        <div class="fu-ctl tr-pills">
          <button class="fu-ctl tr-pill active" aria-haspopup="dialog" :aria-expanded="sepPickerOpen" @click="sepPickerOpen = true">
            {{ currentSep ? currentSep.name : t('内置 Demucs') }}
            <i v-if="currentSep" class="fu-badge ms-badge">{{ currentSep.exists ? fmtSize2(currentSep.size) : t('未下载') }}</i>
          </button>
          <button class="fu-ctl tr-pill ghost-like" aria-haspopup="dialog" :aria-expanded="sepPickerOpen" @click="sepPickerOpen = true"><Icon name="search" :size="13" />{{ t('更换模型') }}</button>
        </div>

      </div>

      <!-- 模型选择抽屉（搜索 + 分类 + 网格） -->
      <Teleport to="body">
      <Transition name="sepFade">
        <div v-if="sepPickerOpen" class="sep-scrim" v-focus-trap role="dialog" aria-modal="true"
             :aria-label="t('选择音频处理模型')" @keydown.esc="closePickers" @click.self="sepPickerOpen = false">
          <div class="sep-pane">
            <div class="sep-head">
              <b><Icon name="box" :size="15" /> {{ t('选择音频处理模型') }}</b>
              <span class="sep-head-n">{{ sepModelsFiltered.length }} / {{ sepModels.length }}</span>
              <button class="icon-btn" style="margin-left:auto" :aria-label="t('关闭')" @click="sepPickerOpen = false"><Icon name="close" :size="15" /></button>
            </div>
            <div class="sep-tools">
              <label class="sep-search">
                <Icon name="search" :size="14" />
                <input class="text-input" ref="sepSearch" autofocus v-model="sepQuery" :aria-label="t('搜索模型名称 / 架构 / 用途…')" :placeholder="t('搜索模型名称 / 架构 / 用途…')">
                <button v-if="sepQuery" class="icon-btn" :aria-label="t('清空搜索')" @click="sepQuery = ''; $refs.sepSearch.focus()"><Icon name="close" :size="12" /></button>
              </label>
              <div class="fu-ctl tr-pills" @keydown="focusMenuButton">
                <button v-for="[id,label] in [['all','全部'],['separate','人声分离'],['multi','多轨分离'],['repair','修复 · 去噪']]" :key="id"
                  class="fu-ctl tr-pill" :class="{ active: sepCat===id }" :aria-pressed="sepCat===id" @click="sepCat=id">{{ t(label) }}<i class="sep-cnt">{{ sepCatCounts[id] }}</i></button>
                <button class="fu-ctl tr-pill ghost-like" :class="{ active: sepOnlyReady }" :aria-pressed="sepOnlyReady" :title="t('已下载但缺配置文件的模型跑不起来，勾上就看不到它们')" @click="sepOnlyReady = !sepOnlyReady">{{ t('只显示可用') }}</button>
              </div>
            </div>

            <div class="sep-list">
              <div v-for="m in sepModelsFiltered" :key="m.id" class="sep-item" role="group" :aria-label="m.name"
                :class="{ sel: sepModel === m.id, off: !m.exists && !m.downloadable, available: m.exists && !installs[m.id]?.active }"
                @click="m.exists && !installs[m.id]?.active && pickSep(m)">
                <div class="si-head">
                  <span class="si-ic"><Icon :name="sepKindIcon(m)" :size="14" /></span>
                  <span class="si-arch">{{ m.arch }}</span>
                  <span class="si-kind" :class="m.kind === 'other' ? 'vr' : ''">{{ sepKindName(m) }}</span>
                  <span class="fu-badge si-pill" :class="(m.exists && m.sepReady !== false) ? 'on' : 'off'"
                        :title="m.sepWhy && m.sepWhy.indexOf('配置') >= 0 ? t('本机没有这个模型的配置文件（.yaml），下载后也加载不了') : (m.sepWhy ? t(m.sepWhy) : '')">{{
                    !m.exists ? (String(m.sepWhy || '').indexOf('配置') >= 0 ? t('缺配置') : t('未下载'))
                              : (m.sepReady === false ? t('不可用') : t('已下载')) }}</span>
                </div>
                    <div class="si-name" :title="m.name">{{ m.name }}</div>
                    <div class="si-use">{{ m.useLabel ? t(m.useLabel) : (m.use || m.note) }}</div>
                <div class="si-foot">
                      <span>{{ fmtSize2(m.downloadBytes || m.size) }}</span>
                      <button v-if="installs[m.id]?.active" class="btn sm" @click.stop="cancelInstall(m.id)">{{ installs[m.id].percent }}% · {{ t('取消') }}</button>
                      <button v-else-if="!m.exists && m.downloadable" class="btn sm" @click.stop="installModel(m.id)">
                        <Icon name="download" :size="13"/>{{ t('下载') }}
                      </button>
                      <button v-else-if="m.exists && m.sepReady!==false" class="btn sm" :aria-pressed="sepModel===m.id" @click.stop="pickSep(m)">{{ sepModel===m.id ? t('使用中') : t('使用') }}</button>
                      <button v-else-if="m.exists" class="btn sm ghost" @click.stop="pickSep(m)">{{ t('不可用') }}</button>
                </div>
              </div>
              <div v-if="!sepModelsFiltered.length" class="sep-none">{{ sepModels.length ? (sepOnlyReady && !sepQuery.trim() && sepCat === 'all' ? t('本机没有「已下载且可用」的处理模型（缺配置的下载后也跑不起来）；取消勾选「只显示可用」可查看全部') : t('没有匹配的模型（清空搜索或换分类）')) : t('没有可选模型（请到模型管理查看）') }}</div>
            </div>
          </div>
        </div>
      </Transition>
      </Teleport>

      <!-- 音频处理（MSST 分离）工作区 -->
      <div v-if="mode === 'separate'" class="tr-msst">
        <div class="tr-submodels">
            <div class="fb-label">{{ t('推理参数') }}</div>

          <div class="tr-slider">
            <label for="ts-chunkSec">{{ t('分块大小') }}</label>
            <NumSlider v-model="chunkSec" :default-value="21" :disabled="locked" input-id="ts-chunkSec" :aria-label="t('分块大小')" :min="1" :max="30" :step="1" unit="s" />
          </div>
          <div class="tr-slider">
            <label for="ts-msOverlap">{{ t('重叠数') }}</label>
            <NumSlider v-model="msOverlap" :default-value="4" :disabled="locked" input-id="ts-msOverlap" :aria-label="t('重叠数')" :min="1" :max="10" :step="1" />
          </div>
          <div class="tr-slider">
            <label for="ts-msBatch">{{ t('批次大小') }}</label>
            <NumSlider v-model="msBatch" :default-value="2" :disabled="locked" input-id="ts-msBatch" :aria-label="t('批次大小')" :min="1" :max="8" :step="1" />
          </div>
          <div class="tr-switch"><label><span><b>{{ t('音频归一化') }}</b></span><input type="checkbox" v-model="msNormalize"></label></div>
          <div class="tr-switch"><label><span><b>TTA</b></span><input type="checkbox" v-model="msTta"></label></div>

          <div class="tr-preset-row">
            <label class="fb-label" style="margin:0">{{ t('参数预设') }}</label>
            <div class="row">
              <select class="select-input" v-model="msPresetSel" :aria-label="t('参数预设')">
                <option value="" disabled>{{ t('选择已保存预设') }}</option>
                <option v-for="p in msPresetOptions" :key="p.name" :value="p.name">{{ t(p.name) }}</option>
              </select>
              <button class="btn sm" @click="applyMsPreset">{{ t('应用') }}</button>
              <button class="btn sm" @click="saveMsPreset"><Icon name="plus" :size="13" />{{ t('保存预设') }}</button>
              <button class="btn sm ghost" @click="resetMsParams">{{ t('还原默认') }}</button>
              <button class="btn sm ghost danger" v-if="msPresetSel" @click="delMsPreset">{{ t('删除') }}</button>
            </div>
          </div>
        </div>

        <div class="tr-submodels">
            <div class="fb-label">{{ t('输出') }} <small v-if="!msStems.length" class="ms-mut">{{ t('全部音轨') }}</small></div>
          <div class="fu-ctl tr-pills" v-if="msStemOptions.length">
            <button class="fu-ctl tr-pill" v-for="s in msStemOptions" :key="s" :class="{ active: msStems.includes(s) }" @click="toggleStem(s)">{{ sepStemLabel(s) }}</button>
            <button class="fu-ctl tr-pill ghost-like" @click="allStems()">{{ t('全选') }}</button>
          </div>

          <div class="tr-switch">
            <label><span><b>{{ t('输出格式') }}</b></span>
              <select class="select-input" v-model="msFormat">
                <option value="wav">{{ t('WAV（默认）') }}</option><option value="flac">FLAC</option><option value="mp3">MP3</option>
              </select></label>
          </div>
        </div>

      </div>

      <div v-if="mode !== 'separate'" class="tr-delivery" data-guide="review-output">
        <label>{{t('MIDI 输出')}}<select v-model="outputPolicy" class="fu-ctl" :disabled="locked" data-take-policy>
          <option value="dual">{{t('双版本')}}</option>
          <option value="performance">{{t('仅原演奏')}}</option>
          <option value="arranged">{{t('仅智能编排')}}</option>
        </select></label>
        <label>{{t('复核方式')}}<select v-model="reviewMode" class="fu-ctl" :disabled="locked">
          <option value="smart">{{t('智能局部')}}</option>
          <option value="full">{{t('全曲多模型')}}</option>
          <option value="manual">{{t('手动选段')}}</option>
        </select></label>
        <label v-if="reviewMode!=='manual'">{{t('辅助模型')}}<select v-model="reviewModel" class="fu-ctl" :disabled="locked">
          <option value="auto">{{t('自动选择已安装模型')}}</option>
          <option v-for="m in inspectionModels" :key="m.key" :value="m.key" :disabled="!modelStatus[catalogId(m.id,m.size)]">{{m.name}}</option>
        </select></label>
        <small>{{t('复核只生成候选，在校对页试听后决定是否合并。')}}</small>
        <details v-if="outputPolicy!=='performance'" class="tr-arrange-opts">
          <summary>{{t('编排参数')}} · 1/{{arrangementStep*4}} · {{arrangementStrength}}%</summary>
          <div class="row">
            <label>{{t('量化网格')}}<select v-model.number="arrangementStep" class="fu-ctl" :disabled="locked">
              <option v-for="step in [2,3,4,6,8]" :key="step" :value="step">1/{{step*4}}</option>
            </select></label>
            <label>{{t('量化强度')}} {{arrangementStrength}}%<input type="range" min="0" max="100" v-model.number="arrangementStrength" :disabled="locked"/></label>
          </div>
          <div class="row" v-if="arrangementSource">
            <button class="btn sm" data-save-arrangement :disabled="locked||arranging" @click="addArrangement">{{t('用原演奏另存编排')}}</button>
            <small>{{arrangementSource.name}} · {{t('仅生成本地版本，无需重新转录。')}}</small>
          </div>
        </details>
      </div>
      <div v-if="mode !== 'separate'" class="tr-perf">
        <div class="fb-label">{{ t('性能模式') }}</div>
        <div class="fu-ctl tr-pills">
          <button class="fu-ctl tr-pill" :class="{ active: perf === 'quality' }" @click="selectPerf('quality')">{{ t('最高质量') }}</button>
          <button class="fu-ctl tr-pill" :class="{ active: perf === 'balanced' }" @click="selectPerf('balanced')">{{ t('均衡') }}</button>
          <button class="fu-ctl tr-pill" :class="{ active: perf === 'fast' }" @click="selectPerf('fast')">{{ t('低配省资源') }}</button>
        </div>
      </div>

      <div v-if="mode !== 'separate'" class="tr-adv" :class="{ open: advOpen }" data-guide="adv-panel">
        <button type="button" class="tr-adv-head" :aria-expanded="advOpen" aria-controls="transcribe-options" @click="advOpen = !advOpen">
          <Icon name="sliders" :size="16" />{{ t('高级参数') }}
          <Icon name="chevron" class="adv-arr" :class="{open:advOpen}" :size="16" />
        </button>
        <div class="tr-adv-body" id="transcribe-options" :inert="!advOpen">
        <div class="tr-adv-inner">
        <div class="tr-params">
          <section class="tr-fields" v-if="mode === 'universal' && ['muscriptor', 'miros', 'dettato'].includes(umodel)">
            <div class="tr-group">{{ t('原音还原') }}</div>
            <div class="tr-slider">
              <label for="ts-detail.velocity_detail">{{ t('力度跟随') }}</label>
              <NumSlider v-model="detail.velocity_detail" :default-value="originalDetail.velocity_detail" :disabled="locked" input-id="ts-detail.velocity_detail" :aria-label="t('力度跟随')" :min="0" :max="100" :step="1" unit="%" />
            </div>
            <div class="tr-slider">
              <label for="ts-detail.onset_detail_ms">{{ t('起音微调上限') }}<small v-if="!detail.onset_detail_ms">{{ t('关闭') }}</small></label>
              <NumSlider v-model="detail.onset_detail_ms" :default-value="originalDetail.onset_detail_ms" :disabled="locked" input-id="ts-detail.onset_detail_ms" :aria-label="t('起音微调上限')" :min="0" :max="40" :step="5" unit="ms" />
            </div>
            <template v-if="umodel === 'muscriptor'">
              <div class="tr-slider">
                <label for="ts-ms-batch">{{ t('每批分段上限') }} <small v-if="!msSegmentBatch">{{ t('自动') }}</small>
                  <small v-else-if="msSegmentBatch>1">{{ t('并行可能影响跨段长音') }}</small></label>
                <NumSlider v-model="msSegmentBatch" :default-value="0" :disabled="locked" input-id="ts-ms-batch" :aria-label="t('每批分段上限')" :min="0" :max="4" :step="1" />
              </div>
              <div v-if="msDecode === 'greedy'" class="tr-slider">
                <label for="ts-ms-beam">{{ t('解码候选数') }} <small>{{ t('越高越耗显存') }}</small></label>
                <NumSlider v-model="msBeam" :default-value="1" :disabled="locked" input-id="ts-ms-beam" :aria-label="t('解码候选数')" :min="1" :max="3" :step="1" />
              </div>
              <div v-if="msInstruments === 'adaptive'" class="tr-slider">
                <label for="ts-detail.probe_segment_sec">{{ t('配器分析窗口') }}</label>
                <NumSlider v-model="detail.probe_segment_sec" :default-value="originalDetail.probe_segment_sec" :disabled="locked" input-id="ts-detail.probe_segment_sec" :aria-label="t('配器分析窗口')" :min="5" :max="20" :step="1" unit="s" />
              </div>
              <div v-if="msDecode === 'sample'" class="tr-slider">
                <label for="ts-detail.temperature">{{ t('采样温度') }}</label>
                <NumSlider v-model="detail.temperature" :default-value="originalDetail.temperature" :disabled="locked" input-id="ts-detail.temperature" :aria-label="t('采样温度')" :min=".1" :max="1.2" :step=".05" />
              </div>
            </template>
            <template v-else-if="umodel === 'miros'">
              <div class="tr-slider">
                <label for="ts-detail.miros_batch">{{ t('每批分段上限') }}<small v-if="!detail.miros_batch">{{ t('自动') }}</small></label>
                <NumSlider v-model="detail.miros_batch" :default-value="originalDetail.miros_batch" :disabled="locked" input-id="ts-detail.miros_batch" :aria-label="t('每批分段上限')" :min="0" :max="8" :step="1" />
              </div>
              <div class="tr-switch"><label>
                <span><b>{{ t('计算精度') }}</b></span>
                <select class="select-input" v-model="detail.miros_precision">
                  <option value="auto">{{ t('自动') }}</option><option value="fp32">FP32</option>
                </select>
              </label></div>
            </template>
            <div class="tr-switch"><label><span><b>{{ t('剔除静音区误音') }}</b></span>
              <input type="checkbox" v-model="detail.silence_guard" :true-value="1" :false-value="0">
            </label></div>
            <div v-if="!nativeMode && umodel==='dettato'" class="tr-switch"><label>
              <span><b>{{t('短声部分轨')}}</b></span>
              <select v-model="detail.dettato_parts" class="select-input" data-dettato-parts>
                <option value="adaptive">{{t('自适应')}}</option>
                <option value="short">{{t('保留短奏')}}</option>
                <option value="official">{{t('原始分轨')}}</option>
              </select>
            </label></div>
            <div v-if="useDrumPack" class="tr-switch"><label>
              <span><b>{{ t('辅助复核') }}</b></span>
              <select v-model="drumMethod" class="select-input" data-drum-review>
                <option value="off">{{ t('关闭') }}</option>
                <option v-if="umodel==='muscriptor'" value="gaps">{{ t('仅疑似断层') }}</option>
                <option v-if="umodel==='muscriptor'" value="full">{{ t('整曲复核') }}</option>
                <option :disabled="!modelStatus.dettato" value="dettato">
                  Dettato · {{ modelStatus.dettato ? t('鼓轨') : t('未下载') }}
                </option>
                <option v-if="umodel==='miros'||!msManual" :disabled="!modelStatus.dettato" value="dettato_all">
                  Dettato · {{ t('鼓轨与乐器') }}
                </option>
              </select>
            </label></div>
            <div v-if="umodel==='dettato' || (useDrumPack && (!modelStatus.dettato || ['dettato','dettato_all'].includes(drumMethod)))" class="tr-source-check">
              <span v-if="(umodel==='dettato' || ['dettato','dettato_all'].includes(drumMethod)) && queue.some(item=>item.sampleRate && item.sampleRate<40000)" class="tr-warn">{{ t('低于 40 kHz 的原音无法使用 Dettato 鼓轨') }}</span>
              <button v-if="!modelStatus.dettato && umodel!=='dettato'" class="btn sm" :disabled="installs.dettato?.active" @click="installModel('dettato')">{{ installs.dettato?.active ? (installs.dettato?.percent || 0)+'%' : t('下载') }} Dettato</button>
            </div>
          </section>
          <section class="tr-fields" v-if="showThresholds">
          <div class="tr-group">{{ t('音符识别') }}</div>
          <div class="tr-slider">
            <label for="ts-onset">{{ t('起音阈值') }}</label>
            <NumSlider v-model="onset" :default-value="0.5" :disabled="locked" input-id="ts-onset" :aria-label="t('起音阈值')" :min="0" :max="1" :step="0.01" />
          </div>
          <div class="tr-slider">
            <label for="ts-frame">{{ t('音符判定阈值') }}</label>
            <NumSlider v-model="frame" :default-value="0.3" :disabled="locked" input-id="ts-frame" :aria-label="t('音符判定阈值')" :min="0" :max="1" :step="0.01" />
          </div>
          <div class="tr-slider" v-if="mode==='universal' || supportsPedal">
            <label for="ts-minNote">{{ t('最短音符') }}</label>
            <NumSlider v-model="minNote" :default-value="128" :disabled="locked" input-id="ts-minNote" :aria-label="t('最短音符')" :min="10" :max="300" :step="1" unit="ms" />
            <!-- ★ 钢琴模型的碎音护栏（engine_pt._sane_min_note_ms）：10ms 等于关掉过滤器，
                 实测 30 秒样例 71 → 8037 个音符、3 分钟样例 47967 个 / 517 秒。 -->
          </div>
          </section>
          <section class="tr-fields" v-if="supportsPedal">
          <div class="tr-group">{{ t('触键与踏板') }}</div>
          <div class="tr-slider">
            <label for="ts-keyDetails.release_threshold">{{ t('松键阈值') }}</label>
            <NumSlider v-model="keyDetails.release_threshold" :default-value="originalPiano.release_threshold" :disabled="locked" input-id="ts-keyDetails.release_threshold" :aria-label="t('松键阈值')" :min="0.01" :max="0.99" :step="0.01" />
          </div>
          <div class="tr-slider">
            <label for="ts-keyDetails.piano_velocity">{{ t('力度倍率') }}</label>
            <NumSlider v-model="keyDetails.piano_velocity" :default-value="originalPiano.piano_velocity" :disabled="locked" input-id="ts-keyDetails.piano_velocity" :aria-label="t('力度倍率')" :min="0.5" :max="2" :step="0.05" />
          </div>
          <div class="tr-slider">
            <label for="ts-mergeGap">{{ t('音符合并间隔') }}</label>
            <NumSlider v-model="mergeGap" :default-value="30" :disabled="locked" input-id="ts-mergeGap" :aria-label="t('音符合并间隔')" :min="0" :max="200" :step="1" unit="ms" />
          </div>
          <div class="tr-switch">
            <label><span><b>{{ t('包含踏板事件') }}</b></span><input type="checkbox" v-model="pedal"></label>
          </div>
          <div class="tr-slider" v-if="pedal">
            <label for="ts-keyDetails.pedal_release">{{ t('抬踏板阈值') }}</label>
            <NumSlider v-model="keyDetails.pedal_release" :default-value="originalPiano.pedal_release" :disabled="locked" input-id="ts-keyDetails.pedal_release" :aria-label="t('抬踏板阈值')" :min="0.01" :max="0.99" :step="0.01" />
          </div>
          <div class="tr-slider" v-if="pedal">
            <label for="ts-keyDetails.min_pedal_ms">{{ t('最短踏板时长') }}</label>
            <NumSlider v-model="keyDetails.min_pedal_ms" :default-value="originalPiano.min_pedal_ms" :disabled="locked" input-id="ts-keyDetails.min_pedal_ms" :aria-label="t('最短踏板时长')" :min="0" :max="1000" :step="20" unit="ms" />
          </div>
          </section>
          <section class="tr-fields tr-engine">
            <div class="tr-group">{{ t('处理与输出') }}</div>
          <div class="tr-switch" v-if="supportsPedal" data-guide="denoise-mode">
            <label>
              <span><b>{{ t('转录前降噪') }}</b></span>
              <select class="select-input" v-model="denoiseMode">
                <option value="off">{{ t('关闭（默认）') }}</option>
                <option value="light">{{ t('轻降噪（谱减）') }}</option>
                <option value="strong">{{ t('强降噪（UVR 模型）') }}</option>
              </select>
            </label>
          </div>
          <div class="tr-switch">
            <label><span><b>{{ t('自动检测 BPM') }}</b></span><input type="checkbox" v-model="autoBpm"></label>
          </div>
          <div class="tr-switch" v-if="mode!=='separate'" data-guide="source-chords">
            <label v-if="modelStatus.tsumugi_chords"><span><b>{{t('原音和弦分析')}}</b><small>Tsumugi-Chords · CPU · {{t('仅限非商业使用')}}</small></span><input v-model="sourceChords" :disabled="locked" type="checkbox"></label>
            <a v-else class="btn sm ghost" href="#/resources?tab=model">{{t('原音和弦分析')}} · {{t('前往资源中心')}}</a>
          </div>
          <div class="tr-slider" v-if="mode === 'universal' && !autoBpm">
            <label for="ts-exportTempo">{{ t('导出速度') }}<small v-if="!exportTempo">{{ t('默认 120 BPM') }}</small></label>
            <NumSlider v-model="exportTempo" :default-value="0" :disabled="locked" input-id="ts-exportTempo" :aria-label="t('导出速度')" :min="0" :max="240" :step="1" unit="BPM" />
          </div>
          <div v-if="savedCpuChoice" class="tr-switch">
            <button class="btn sm ghost" @click="clearCpuChoice">{{ savedCpuChoice==='cpu'?t('单曲失败改用 CPU'):t('单曲失败跳过') }} · {{t('恢复每次询问')}}</button>
          </div>
          <div class="tr-switch" v-if="useModelMemory" data-guide="memory-mode">
            <label>
              <span><b>{{ t('显存策略') }}</b></span>
              <select class="select-input" :value="memoryMode" @change="setMemoryMode($event.target.value)">
                <option value="auto">{{ t('自动（默认）') }}</option>
                <option value="low">{{ t('低显存模式（推荐）') }}</option>
                <option value="allow">{{ t('允许借用系统内存') }}</option>
              </select>
            </label>
          </div>
            <div class="tr-memory" v-if="useModelMemory && (vramPlan || cudaReady)">
          <p v-if="vramPlan" class="small muted" data-vram-plan>
            {{ t('预计分配上限') }} <b>{{ vramPlan.limit_mb.toLocaleString() }} MiB</b>
            <span v-if="currModelKey().includes('miros')"> · MIROS {{ t('每批分段上限') }} {{ vramPlan.miros_batch }}</span>

          </p>
              <button v-if="cudaReady" data-guide="unified-memory" class="btn sm" :disabled="umBusy" @click="runUnifiedMemoryExperiment" :title="t('运行统一内存实验（CUDA Managed Memory）')">
                {{ umBusy ? t('实验中…') : t('统一内存实验') }}
              </button>
              <small v-if="umResult" role="status">{{ umResult }}</small>
            </div>
          </section>
          <div class="tr-preset-row">
            <label class="tr-group">{{ t('参数预设') }}</label>
            <div class="row">
              <select class="select-input" v-model="presetSel" :title="t('选择预设并应用')" :aria-label="t('参数预设')">
                <option v-for="p in presets.list" :key="p.name" :value="p.name">{{ t(p.name) }}{{ presets.builtins.includes(p.name) ? '' : ' ✎' }}</option>
              </select>
              <button class="btn sm" @click="applySelectedPreset()">{{ t('应用') }}</button>
              <button class="btn sm" @click="savePreset"><Icon name="plus" :size="13" />{{ t('保存') }}</button>
              <button class="btn sm ghost danger" :disabled="!presetSel || presets.builtins.includes(presetSel)" @click="delPreset"><Icon name="trash" :size="13" />{{ t('删除') }}</button>
              <button class="btn sm ghost" aria-haspopup="dialog" :aria-expanded="presetMgrOpen" @click="openPresetMgr"><Icon name="menu" :size="13" /> {{ t('管理') }}</button>
              <button class="btn sm ghost tr-reset" @click="restoreModelDefault" :title="t('解绑本模型的自定义预设，回到内置默认')">{{ t('恢复该模型默认') }}</button>
            </div>
          </div>
        </div>
      </div>
      </div>
      </div>

      </fieldset>
      </Transition>
    </div>

    <aside v-if="mode !== 'separate'" class="card tr-card tr-run-panel">
      <div class="tr-run-info">
        <b>{{ currentModelLabel() }}</b>
        <span v-if="sumTime" class="muted small">{{ t('预计耗时：') }}{{ sumTime }}</span>
        <label class="tr-par">
          {{ t('并行数') }}
          <select class="select-input" :value="parallelN" @change="setParallel(parseInt($event.target.value, 10) || 1)">
            <option v-for="n in 4" :key="n" :value="n">{{ n }}</option>
          </select>
        </label>
      </div>
        <button class="btn primary big" style="width:100%;justify-content:center;margin-top:0" data-guide="start-transcribe" @click="startTranscribe" :title="lockText" :disabled="!canStart||selecting">
          <Icon name="transcribe" :size="16" />{{ busy ? t('转录中…') : t('开始转录') }}
        </button>
        <div v-if="busy || paused" class="row" style="gap:var(--sp-2);margin-top:8px">
          <button v-if="busy && !paused" class="btn ghost" style="flex:1;justify-content:center" :disabled="cancelAll" @click="pauseBatch"><Icon name="pause" :size="14" /> {{ t('暂停') }}</button>
          <button v-else data-guide-resume class="btn" style="flex:1;justify-content:center" @click="resumeBatch"><Icon name="play" :size="14" /> {{ t('继续') }}</button>
          <button v-if="busy" class="btn ghost" style="flex:1;justify-content:center" :disabled="cancelAll" @click="cancelTranscribe"><Icon name="stop" :size="14" /> {{ t('取消转录') }}</button>
        </div>
  
        <Transition name="fade">
        <div v-if="busy || done" class="tr-progress">
          <div class="pfill" :style="{ transform: 'scaleX(' + ((progress) / 100) + ')' }"></div><span>{{ progress }}%</span>
        </div>
        </Transition>
        <div v-if="stage || recovery" class="tr-stage muted small">{{ recovery ? t('转录等待处理') : stage }}</div>
        <Transition name="fade">
        <div v-if="done" class="tr-done">
          <button class="btn sm" @click="setView('play')"><Icon name="play2" :size="13" /> {{ t('打开播放') }}</button>
          <button class="btn sm ghost" @click="openOutput"><Icon name="folder" :size="13" /> {{ t('打开输出文件夹') }}</button>
          <span class="muted small">{{ doneInfo }}</span>
        </div>
        </Transition>
  
        <!-- 运行日志 -->
        <Transition name="fade">
        <LogPanel v-if="logs.length" :title="t('运行日志')" :lines="logs" @clear="clearLog" />
        </Transition>
    </aside>
    <aside v-else class="card tr-card tr-run-panel tr-run-separate">
      <b>{{ currentModelLabel() }}</b>
        <template v-if="currentSep && !currentSep.exists">
          <button v-if="installs[sepModel]?.active" class="btn sm" @click="cancelInstall(sepModel)">{{installs[sepModel].percent}}% · {{ t('取消') }}</button>
          <button v-else-if="currentSep.downloadable" class="btn sm" @click="installModel(sepModel)">
            <Icon name="download" :size="14" /> {{ t('下载') }} {{fmtSize2(currentSep.downloadBytes || currentSep.size)}}
          </button>
        </template>
        <div v-if="sepFile && currentSep" class="tr-sum">
          <span v-if="sepEstSec()">{{ t('预计耗时：') }}<b>{{ fmtTime(sepEstSec()) }}</b></span>
        </div>
        <button class="btn primary big" style="width:100%;justify-content:center;margin-top:8px" @click="runSeparate"
                :disabled="!sepFile || !currentSep?.exists || currentSep.sepReady===false || sepBusy">
          <Icon name="splitAudio" :size="15" />{{ sepBusy ? t('处理中…') : t('开始处理') }}
        </button>
        <!-- 取消：主进程 engine:cancel 本来就认 'sep<N>' 这个 jobId，只是面板以前没给按钮 -->
        <div v-if="sepBusy" class="row" style="gap:var(--sp-2);margin-top:8px">
          <button class="btn ghost" style="flex:1;justify-content:center" @click="cancelSeparate"><Icon name="stop" :size="14" /> {{ t('取消分离') }}</button>
        </div>
        <div v-if="sepBusy || (sepStage && !sepMissingModule)" class="tr-progress" style="margin-top:8px">
          <div class="pfill" :style="{ transform: 'scaleX(' + ((sepProgress) / 100) + ')' }"></div><span>{{ sepProgress }}%</span>
        </div>
        <div v-if="sepStage" class="tr-stage muted small">{{ sepStage }}</div>
        <button v-if="sepMissingModule" class="btn sm" @click="$router.push({ path: '/resources', query: { tab: 'resources' } })">
          <Icon name="layers" :size="13" /> {{ t('资源管理') }} → {{ t('模型运行时') }}
        </button>

        <div v-if="sepOutputs.length" class="tr-done">
          <span class="muted small">{{ t('已生成 ') }}{{ sepOutputs.length }}{{ t(' 个音轨：') }}</span>
          <button class="btn sm ghost" v-if="sepOutDir" @click="openSepOut"><Icon name="folder" :size="13" /> {{ t('打开输出文件夹') }}</button>
          <button class="btn sm primary" v-if="sepOutDir" @click="coverFromSep"><Icon name="mic" :size="13" /> {{ t('用分离结果做翻唱') }}</button>
        </div>
        <Transition name="fade">
        <div v-if="sepOutputs.length" class="ms-out-list">
          <div v-for="o in sepOutputs" :key="o" class="ms-out-item"><Icon name="music" :size="12" /> {{ String(o).replace(/^.*[\\/]/, '') }}
            <button class="btn sm ghost" :title="t('试听选段')" @click="previewItem({path:o})">
              <Icon :name="previewing===o?'stop':'play'" :size="13"/>15 s
            </button>
            <button class="btn sm ghost" @click="addSepToProject(o)">{{ t('加入工程') }}</button></div>
        </div>
        </Transition>

        <Transition name="fade">
        <LogPanel v-if="sepLogs.length" :title="t('分离日志')" :lines="sepLogs" @clear="sepLogs = []" />
        </Transition>
    </aside>
    </div>

    <!-- 预设管理 -->
    <Transition name="ov">
      <div v-if="presetMgrOpen" class="preset-mgr-overlay" @click.self="presetMgrOpen = false">
      <div class="preset-mgr-card" v-focus-trap role="dialog" aria-modal="true" :aria-label="t('参数预设管理')" @keydown.esc="closePickers">
        <div class="preset-mgr-head">
          <b>{{ t('参数预设管理') }}</b>
          <button class="icon-btn" @click="presetMgrOpen = false" :aria-label="t('关闭')" :title="t('关闭')"><Icon name="plus" :size="14" style="transform:rotate(45deg)" /></button>
        </div>
        <div class="preset-mgr-list">
          <div v-if="!presets.list.length" class="muted small" style="padding:16px">{{ t('暂无预设') }}</div>
          <div v-for="p in presets.list" :key="p.name" class="preset-mgr-row" :data-job-id="p.name">
            <QueueOrder :row-id="p.name" :name="p.name" :positions="presetPositions" @move="movePreset" @invalid="invalidDrop"/>
            <button class="pm-name" :disabled="orderingPreset||locked" @click="mgrApply(p.name)" data-grab :title="t('点击应用')">{{ t(p.name) }}</button>
            <span class="pm-mode">{{ p.mode }}</span>
            <button class="btn sm ghost danger" :disabled="orderingPreset||locked" :title="t('删除')" @click="mgrDelete(p.name)">{{ t('删除') }}</button>
          </div>
        </div>
        <div class="preset-mgr-foot">
          <button class="btn sm" :disabled="orderingPreset||locked" @click="mgrRestore">{{ t('恢复全部内置') }}</button>
          <span style="flex:1"></span>
          <button class="btn sm primary" @click="presetMgrOpen = false">{{ t('完成') }}</button>
        </div>
      </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.tr-native { display:grid; gap:var(--sp-2); padding:var(--sp-2) var(--sp-3); border:1px solid var(--hairline); border-radius:var(--r-md); }
.tr-native .select-input { max-width:7em; }
.tr-native .tr-queues { flex-wrap:wrap; }
.tr-native p { margin:0; }
.tr-delivery{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,180px),1fr));gap:var(--sp-2) var(--sp-3);padding-block:var(--sp-2);align-items:end}
.tr-delivery label{display:grid;gap:var(--sp-1);min-width:0;font-size:var(--fs-sm);font-weight:600}
.tr-delivery select{width:100%;min-width:0;height:32px}
.tr-arrange-opts{grid-column:1/-1;font-size:var(--fs-sm)}
.tr-arrange-opts summary{cursor:pointer}
.tr-arrange-opts .row{gap:var(--sp-3);margin-top:var(--sp-2);flex-wrap:wrap}
.tr-arrange-opts label{flex:1;min-width:100px}
.tr-delivery small{grid-column:1/-1;opacity:.8;line-height:1.5}

.tr-view { overflow-x: hidden; max-width: 900px; padding: var(--page-pad-y) var(--page-pad-x) var(--page-pad-b); }
.tr-device { flex: 1 0 100%; display:flex; flex-wrap:wrap; align-items:center; gap:var(--sp-2); min-width:0; }
.tr-device .tag { max-width:100%; white-space:normal; overflow-wrap:anywhere; }
.warn-tag { color: var(--amber); border-color: rgba(245, 158, 11, 0.4); background: rgba(245, 158, 11, 0.1); }
.tr-drop-card { padding: 16px; display: flex; flex-direction: column; gap: var(--sp-3); }
.tr-drop { display: flex; align-items: center; gap: var(--sp-4); padding: 22px; border: 1.5px dashed var(--border-strong); border-radius: var(--r-lg); background: var(--canvas); cursor: pointer; transition: border-color var(--motion-fast) var(--ease-out), background var(--motion-fast) var(--ease-out), transform var(--motion-base) var(--ease-out), box-shadow var(--motion-base) var(--ease-out); }
.tr-drop:hover, .tr-drop.over { border-color: var(--brand-blue); background: var(--surface-soft); }
.td-ic { width: 46px; height: 46px; border-radius: var(--r-md); background: var(--surface); display: flex; align-items: center; justify-content: center; color: var(--brand-blue); flex: none; }
.td-txt b { display: block; font-size: var(--fs-md); color: var(--ink); }
.td-txt span { font-size: var(--fs-sm); color: var(--stone); }
.tr-audio-info { display: flex; align-items: center; gap: var(--sp-2); font-size: var(--fs-sm); color: var(--slate); }
.tr-wave { border: 1px solid var(--hairline); border-radius: var(--r-md); overflow: hidden; background: var(--canvas); }
.tr-wave canvas { display: block; width: 100%; height: 64px; }
.tr-batch-head { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3); flex-wrap: wrap; margin-top: 4px; }
.fb-label { font-size: var(--fs-md); font-weight: 600; color: var(--ink); }
.fb-hint { font-size: var(--fs-xs); color: var(--stone); margin-top: 1px; }
.tr-batch-ctls { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; }
.tr-batch-list { border: 1px solid var(--hairline); border-radius: var(--r-md); background: var(--canvas); overflow-y: auto; overflow-x: hidden; max-height: min(48vh, 420px); scrollbar-width: thin; scrollbar-gutter: stable; }
.tr-profile { display:flex;gap:var(--sp-2);align-items:center;flex-wrap:wrap;font-weight:600;font-size:var(--fs-sm);margin:6px 0 12px; }
.tr-profile select { width:auto;max-width:220px; }
.tb-execution { display:block; overflow-wrap:anywhere; }
.tb-fileinfo { display:block;color:var(--steel);text-overflow:ellipsis;overflow:hidden; }
.tr-batch-item { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); padding: 6px 10px; border-bottom: 1px solid var(--hairline-soft); font-size: var(--fs-sm); }
.tr-batch-item:last-child { border-bottom: none; }
.tr-queue-choice{display:inline-flex;align-items:center;max-width:100%;gap:2px}
.tr-queue-choice .tr-pill{min-width:0;overflow-wrap:anywhere}
.tr-batch-item[data-sorting],.tr-queue-choice[data-sorting],.preset-mgr-row[data-sorting]{opacity:.55}
.tr-mode-body{border:0;padding:0;margin:0;min-width:0}
.tr-lock{color:var(--ui-muted);font-size:var(--fs-xs);margin:0 0 8px}
.tr-inputs.tr-accept{outline:2px dashed var(--accent);outline-offset:-2px}
.tr-modes button:disabled,.tr-layout :is(button,select):disabled,.tr-layout [aria-disabled="true"]{opacity:.58;cursor:not-allowed}
.tr-layout :is(button,select,input,summary,[role="button"]):focus-visible,.preset-mgr-card button:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
.tb-issue { display: block; color: var(--error); white-space: normal; overflow-wrap: anywhere; }
.tb-name { flex: 1; min-width: 80px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ink); }
.tb-bar { width: 120px; height: 6px; border-radius: var(--r-pill); background: var(--surface-soft); overflow: hidden; flex: none; }
.tb-bar i { display: block; height: 100%; background: var(--brand-blue); border-radius: var(--r-pill); transition: transform var(--motion-base) var(--ease-out); }
.tb-badge { font-size: var(--fs-xs); padding: 2px 8px; border-radius: var(--r-pill); background: var(--surface-soft); color: var(--stone); flex: none; }
.tb-badge.running { background: rgba(20,86,240,.1); color: var(--brand-blue); }
.tb-badge.done { background: var(--success-bg); color: var(--success-text); }
.tb-badge.error { background: rgba(212,86,86,.1); color: var(--error); }
.tb-badge.canceled { color: var(--muted); }
.tr-batch-stat { margin-top: 6px; }
.tr-card { padding: 18px 20px; display: flex; flex-direction: column; gap: var(--sp-3); margin-top: 14px; }
/* ===== 模式切换动画：只包"随模式变化"的那块，里面的间距与 .tr-card 保持一致 ===== */
.tr-mode-body { display: flex; flex-direction: column; gap: var(--sp-3); }
.trSwap-enter-active, .trSwapFwd-enter-active, .trSwapBack-enter-active {
  transition: opacity 120ms var(--ease-out), transform 120ms var(--ease-out);
}
.trSwap-leave-active, .trSwapFwd-leave-active, .trSwapBack-leave-active {
  transition: opacity 60ms var(--ease-out);
}
.trSwap-leave-to, .trSwapFwd-leave-to, .trSwapBack-leave-to { opacity: .84; }
.trSwap-enter-from { opacity: .8; }
.trSwapFwd-enter-from { opacity: .8; transform: translateX(4px); }
.trSwapBack-enter-from { opacity: .8; transform: translateX(-4px); }
.tr-modes { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--sp-3); }
.tr-mode { border: 1px solid var(--border); border-radius: var(--r-md); padding: 12px 14px; background: var(--surface); text-align: left; cursor: pointer; transition: background-color var(--motion-fast) var(--ease-out), border-color var(--motion-fast) var(--ease-out), color var(--motion-fast) var(--ease-out), box-shadow var(--motion-fast) var(--ease-out), transform var(--motion-fast) var(--ease-out), opacity var(--motion-fast) var(--ease-out); }
.tr-mode { min-width: 0; overflow-wrap: anywhere; }
@container transcribe (max-width: 545px) {
  .tr-modes { grid-template-columns: 1fr; gap: var(--sp-2); }
  .tr-mode { display:flex; flex-wrap:wrap; gap:var(--sp-2); align-items:baseline; }
  .tr-view .tag { max-width:100%; white-space:normal; overflow-wrap:anywhere; }
}
.tr-mode b { display: block; font-size: var(--fs-md); color: var(--ink); margin-bottom: 2px; }
.tr-mode span { font-size: var(--fs-xs); color: var(--stone); line-height: 1.4; }
.tr-mode:hover { border-color: var(--border-strong); }
.tr-mode.active { border-color: var(--ink); background: var(--canvas); box-shadow: 0 0 0 1px var(--ink); }
.tr-mode.active b { color: var(--brand-coral); }
.tr-pills { display: flex; gap: var(--sp-2); flex-wrap: wrap; }
/* .tr-pill 的形状（盒/内边距/圆角/悬停/选中）一律由 styles/controls.css 的 .fu-ctl 提供，
   这里只留语义偏差（ghost-like 的虚线描边）。原先本地那份是 5px 14px，与其它页面的胶囊不一致。 */
.tr-pill .ms-badge { height: 15px; }   /* 形状交给 .fu-badge，只钉高度 */
.tr-pill .ms-badge.ok { background: rgba(72, 187, 120, 0.16); color: var(--t-ok); }
.tr-pill .ms-badge.miss { background: rgba(212, 86, 86, 0.16); color: var(--t-err); }
.tr-pill.active .ms-badge.ok, .tr-pill.active .ms-badge.miss { background: rgba(255,255,255,0.2); color: var(--on-accent); }
.tr-submodels { margin-top: 10px; padding: 10px 12px; border: 1px dashed var(--hairline); border-radius: var(--r-md); background: var(--surface-soft); }
.tr-submodels .fb-label { margin-bottom: 8px; }
.tr-perf-hint { font-size: var(--fs-sm); color: var(--success-text); }
.tr-slider-hint { margin-top: 4px; font-size: var(--fs-sm); color: var(--stone); line-height: 1.5; }
.tr-perf-desc { margin-top: 6px; font-size: var(--fs-sm); color: var(--stone); line-height: 1.5; }
.tr-settings { container: trform / inline-size; }
.tr-adv { border-top:1px solid var(--hairline); }
.tr-adv-head {
  border:0; background:none; font:inherit; font-weight:600; color:var(--ink); cursor:pointer;
  display:flex; align-items:center; gap:var(--sp-2); width:100%; padding:var(--sp-3) 0;
}
.tr-adv-head > :first-child { color:var(--accent); }
.adv-arr { margin-inline-start:auto; color:var(--steel); transition:transform var(--motion-base) var(--ease-out); }
.adv-arr.open { transform:rotate(180deg); }
.tr-adv-body { display:grid; grid-template-rows:0fr; opacity:0; transition:grid-template-rows var(--motion-base) var(--ease-out), opacity var(--motion-base) var(--ease-out); }
.tr-adv.open .tr-adv-body { grid-template-rows:1fr; opacity:1; }
.tr-adv-inner { min-height:0; min-width:0; overflow:hidden; }
.tr-params { display:grid; gap:var(--sp-2); }
.tr-fields,.tr-layout .tr-msst > .tr-submodels,.tr-params > .tr-preset-row {
  display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:var(--sp-3) var(--sp-5); align-items:center;
  border:1px solid var(--ui-edge,var(--hairline)); border-radius:var(--r-md); min-width:0;
  background:var(--ui-inset,var(--glass)); padding:var(--sp-3) var(--sp-4);
}
.tr-fields > *,.tr-layout .tr-msst > .tr-submodels > * { min-width:0; }
.tr-group,.tr-layout .tr-msst .fb-label {
  display:flex; align-items:center; gap:var(--sp-2); color:var(--ink); font-size:var(--fs-sm); font-weight:650;
}
.tr-group::before,.tr-msst .fb-label::before { content:''; width:3px; height:1em; background:var(--accent); border-radius:var(--r-pill); }
.tr-group,.tr-preset-row,.tr-preset-row .row,.tr-memory,.tr-msst .fb-label,.tr-msst .tr-pills { grid-column:1/-1; }
.tr-source-check:empty { display:none; }
.tr-source-check { display:flex; gap:var(--sp-2); flex-wrap:wrap; }
.tr-source-check:has(.tr-warn) { grid-column:1/-1; }
.tr-slider { display:flex; flex-direction:column; gap:var(--sp-1); }
.tr-slider label,.tr-switch label {
  display:flex; align-items:center; gap:var(--sp-2); font-size:var(--fs-sm); font-weight:500;
  color:var(--slate); line-height:1.4; cursor:pointer; overflow-wrap:anywhere;
}
.tr-slider small,.tr-memory small { color:var(--steel); font-size:var(--fs-xs); }
.tr-slider :deep(.numslider) { width:100%; }
.tr-slider :deep(.numslider-range) { margin-inline:2px; width:0; accent-color:var(--accent); cursor:pointer; }
.tr-slider :deep(.numslider-num) { height:27px; font-variant-numeric:tabular-nums; padding-inline:var(--sp-2); }
.tr-slider :deep(.numslider-unit) { min-width:1.35em; color:var(--steel); font-size:var(--fs-xs); }
.tr-switch label { justify-content:space-between; min-height:32px; }
.tr-switch b { font-weight:500; }
.tr-switch .select-input { width:auto; min-width:0; max-width:65%; min-height:30px; padding:var(--sp-1) var(--sp-2); font-size:var(--fs-sm); }
.tr-switch input[type=checkbox] {
  flex:none; appearance:none; cursor:pointer; margin:0; width:32px; height:18px; padding:2px;
  border:1px solid var(--ui-edge,var(--hairline)); border-radius:var(--r-pill);
  background:color-mix(in srgb,var(--ink) 18%,transparent);
  transition:background-color var(--motion-fast);
}
.tr-switch input[type=checkbox]::before {
  content:''; display:block; width:12px; height:12px; background:var(--ink); border-radius:50%;
  transition:transform var(--motion-base) var(--ease-out);
}
.tr-switch input[type=checkbox]:checked { background:var(--accent); border-color:transparent; }
.tr-switch input[type=checkbox]:checked::before { transform:translateX(14px); background:var(--on-accent,white); }
.tr-memory { display:flex; align-items:center; gap:var(--sp-2); flex-wrap:wrap; }
.tr-memory [data-vram-plan] { margin:0; color:var(--steel); font-variant-numeric:tabular-nums; }
.tr-memory b { color:var(--ink); font-weight:550; }
.tr-memory small { flex-basis:100%; overflow-wrap:anywhere; }
.tr-preset-row,.tr-params > .tr-preset-row { display:flex; flex-direction:column; align-items:stretch; gap:var(--sp-2); }
.tr-msst .tr-preset-row { padding-top:var(--sp-3); border-top:1px solid var(--hairline); }
.tr-preset-row .row { flex-wrap:wrap; gap:var(--sp-2); }
.tr-preset-row .select-input { flex:1 1 140px; min-width:0; max-width:100%; }
.tr-preset-row .btn { min-height:30px; padding:var(--sp-1) var(--sp-2); }
@container trform (min-width: 790px) {
  .tr-fields:not(.tr-engine),.tr-layout .tr-msst > .tr-submodels:first-child { grid-template-columns:repeat(3,minmax(0,1fr)); }
}
@container trform (max-width: 550px) {
  .tr-fields,.tr-layout .tr-msst > .tr-submodels,.tr-params > .tr-preset-row {
    grid-template-columns:minmax(0,1fr); gap:var(--sp-2); padding:var(--sp-3);
  }
  .tr-preset-row .select-input { flex-basis:100%; }
}
@media (forced-colors:active) {
  .tr-switch input[type=checkbox] { appearance:auto; }
  .tr-switch input[type=checkbox]::before { display:none; }
}
/* 多队列条：切队列 = 切模型与参数 */
.tr-queues { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; margin: 0 0 8px; }
.tr-queues .tr-pill { padding: 2px var(--sp-2); font-size: var(--fs-xs); }   /* 与 .fu-ctl--sm 同值 */
.tr-queues .tr-q-n { font-style: normal; margin-left: 6px; font-size: var(--fs-xs); opacity: .72; }
.tr-chain { display: inline-flex; align-items: center; gap: var(--sp-1); font-size: var(--fs-xs); color: var(--stone); cursor: pointer; }
.tr-chain input { accent-color: var(--accent); }
.tr-q-run { font-style: normal; margin-left: 4px; color: var(--accent); font-size: var(--fs-xs); }
.tr-queue-target { display: inline-flex; align-items: center; gap: var(--sp-1); font-size: var(--fs-xs); color: var(--stone); }
.tr-queue-target select { max-width: 160px; padding: 2px 6px; font-size: var(--fs-xs); }
.tr-sum { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; background: var(--surface-soft); border-radius: var(--r-md); padding: 10px 14px; font-size: var(--fs-sm); color: var(--slate); }
.tr-sum b { color: var(--ink); font-weight: 600; }
.tr-progress { position: relative; display: flex; align-items: center; justify-content: flex-end; height: 20px; background: var(--surface-soft); border-radius: var(--r-pill); overflow: hidden; margin-top: 8px; }
.tr-progress .pfill { position: absolute; left: 0; top: 0; bottom: 0; width: 100%; background: var(--accent-grad, var(--accent)); border-radius: var(--r-pill); transition: transform var(--motion-base) var(--ease-out); }
.tr-progress span { position: relative; z-index: 1; padding: 0 12px; font-size: var(--fs-xs); color: var(--steel); }
.tr-stage { margin-top: 4px; text-align: center; }
.tr-done { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; margin-top: 8px; }
.tr-quality { display:flex; align-items:center; gap:var(--sp-2); flex-wrap:wrap; margin-top:6px; padding:6px 8px; border:1px solid var(--hairline); border-radius:var(--r-sm); background:var(--surface-soft); font-size:var(--fs-xs); color:var(--text2); }
.tq-title { font-weight:600; color:var(--text); }
.tq-ok { color:var(--t-ok); }
.tq-warn, .bad { color:var(--t-err); }
.tr-rf-row { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; }
.rf-path { max-width: 100%; overflow-wrap: anywhere; word-break: break-word; }
.preset-mgr-overlay { position: fixed; inset: 0; z-index: 120; background: rgba(0,0,0,0.35); -webkit-backdrop-filter: blur(8px) saturate(1.4); backdrop-filter: blur(8px) saturate(1.4); display: flex; align-items: center; justify-content: center; padding: 24px; }
.preset-mgr-card { width: 560px; max-width: 94vw; max-height: 82vh; background: var(--ui-popover); -webkit-backdrop-filter: var(--glass-blur); backdrop-filter: var(--glass-blur); border: 1px solid color-mix(in srgb, var(--on-accent) 26%, transparent); border-radius: var(--r-lg); box-shadow: var(--shadow-lg); display: flex; flex-direction: column; overflow: hidden; }
.preset-mgr-head { display: flex; align-items: center; justify-content: space-between; padding: 12px 16px; border-bottom: 1px solid var(--hairline); color: var(--ink); font-size: var(--fs-lg); }
.preset-mgr-list { flex: 1; overflow-y: auto; padding: 10px 14px; display: flex; flex-direction: column; gap: var(--sp-2); }
.preset-mgr-row { display: flex; align-items: center; gap: var(--sp-2); padding: 8px 10px; border: 1px solid var(--hairline); border-radius: var(--r-md); background: var(--surface); }
.pm-name{flex:1;min-width:0;cursor:pointer;background:none;border:0;color:var(--ink);font-weight:600;text-align:left;overflow-wrap:anywhere}
.pm-mode { font-size: var(--fs-xs); color: var(--stone); background: var(--surface-soft); padding: 2px 8px; border-radius: var(--r-pill); }
.preset-mgr-foot { display: flex; align-items: center; gap: var(--sp-2); padding: 10px 14px; border-top: 1px solid var(--hairline); }

/* ===== 音频处理：模型选择 ===== */
.sep-pick { display: flex; align-items: center; gap: var(--sp-3); padding: 10px 12px; border: 1px solid var(--hairline); border-radius: var(--r-md); background: var(--surface); cursor: pointer; transition: border-color var(--motion-fast) var(--ease-out), box-shadow var(--motion-fast) var(--ease-out); }
.sep-pick:hover { border-color: var(--brand-coral); box-shadow: var(--shadow-sm); }
.sep-pick-ic { display: inline-flex; width: 30px; height: 30px; align-items: center; justify-content: center; border-radius: var(--r-md); background: linear-gradient(135deg, var(--brand-coral), color-mix(in srgb, var(--brand-coral) 70%, var(--data-6))); color: var(--on-accent); }
.sep-pick .grow { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.sep-pick .grow b { font-size: var(--fs-md); color: var(--ink); }
.sep-pick .grow small { font-size: var(--fs-xs); color: var(--stone); }
.sep-scrim { position: fixed; inset: 0; z-index: 140; background: rgba(8,10,16,.45); -webkit-backdrop-filter: blur(8px) saturate(1.4); backdrop-filter: blur(8px) saturate(1.4); display: flex; align-items: center; justify-content: center; padding: 24px; }
.sep-pane { width: 940px; max-width: 94vw; max-height: 84vh; background: var(--glass-bg-strong); -webkit-backdrop-filter: var(--glass-blur); backdrop-filter: var(--glass-blur); border: 1px solid color-mix(in srgb, var(--on-accent) 26%, transparent); border-radius: var(--r-lg); box-shadow: var(--shadow-lg); display: flex; flex-direction: column; overflow: hidden; }
.sep-head { display: flex; align-items: center; gap: var(--sp-2); padding: 13px 16px; border-bottom: 1px solid var(--hairline); font-size: var(--fs-lg); color: var(--ink); }
/* 搜索 + 分类：模型一多（vocal/multi/single/vr 全列）单列长列表滚很久，改成「搜索 + 分类 + 网格」 */
.sep-head-n { font-size: var(--fs-xs); color: var(--stone); font-family: var(--mono); font-variant-numeric: tabular-nums; }
.sep-tools { display: flex; align-items: center; gap: var(--sp-3); flex-wrap: wrap; padding: 10px 16px 0; }
.sep-tools .tr-pills { flex: 1; min-width: 240px; }
.sep-search { flex: 1; min-width: 240px; display: flex; align-items: center; gap: var(--sp-2); padding: 0 8px 0 10px; border: 1px solid var(--border); border-radius: var(--r-md); background: var(--surface); color: var(--stone); }
.sep-search:focus-within { border-color: var(--brand-coral); box-shadow: var(--shadow-sm); }
.sep-search .text-input { flex: 1; min-width: 0; border: 0; background: transparent; padding: 7px 0; font-size: var(--fs-md); }
.sep-search .text-input:focus { outline: none; }
.sep-cnt { font-style: normal; margin-left: 5px; font-size: var(--fs-xs); opacity: .72; font-variant-numeric: tabular-nums; }
.sep-hint { font-size: var(--fs-sm); color: var(--stone); padding: 8px 16px; background: var(--surface-soft); border-bottom: 1px solid var(--hairline); margin-top: 10px; }
.sep-list { flex: 1; overflow-y: auto; padding: 12px 14px; display: grid; grid-template-columns: repeat(auto-fill, minmax(258px, 1fr)); gap: var(--sp-2); align-content: start; }
.sep-item { border: 1px solid var(--hairline); border-radius: var(--r-md); padding: 10px 12px; background: var(--surface); transition: border-color var(--motion-fast) var(--ease-out), box-shadow var(--motion-fast) var(--ease-out), opacity var(--motion-fast) var(--ease-out); }
.sep-item.available { cursor:pointer; }
.sep-item.available:hover,.sep-item:focus-within { border-color: var(--brand-coral); box-shadow: var(--shadow-sm); }
.sep-item.sel { border-color: var(--brand-coral); box-shadow: 0 0 0 2px color-mix(in srgb, var(--brand-coral) 30%, transparent); }
.sep-item.off { opacity: .45; cursor: not-allowed; }
.si-head { display: flex; align-items: center; gap: var(--sp-2); }
.si-ic { display: inline-flex; width: 22px; height: 22px; align-items: center; justify-content: center; border-radius: var(--r-sm); background: var(--surface-soft); color: var(--accent); }
.si-arch { font-size: var(--fs-xs); font-weight: 600; color: var(--stone); text-transform: uppercase; letter-spacing: .2px; font-family: var(--mono); }
.si-kind { margin-left: auto; font-size: var(--fs-xs); font-weight: 700; padding: 1px 7px; border-radius: var(--r-lg); background: color-mix(in srgb, var(--brand-coral) 12%, transparent); color: var(--brand-coral); }
.si-kind.vr { background: color-mix(in srgb, var(--data-6) 14%, transparent); color: var(--data-6); }
.si-pill { padding: 1px 7px; border-radius: var(--r-lg); font-weight: var(--fw-strong); }   /* 形状交给 .fu-badge */
.si-pill.on { background: color-mix(in srgb, var(--ok,var(--t-ok)) 16%, transparent); color: var(--ok,var(--t-ok)); }
.si-pill.off { background: var(--surface-soft); color: var(--stone); }
.si-name { font-size: var(--fs-md); font-weight: 700; color: var(--ink); margin-top: 5px; display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; }
.si-best { display: inline-flex; align-items: center; gap:var(--sp-1); font-size: var(--fs-xs); font-weight: 700; color: var(--t-warn); background: linear-gradient(135deg, var(--data-2), var(--data-3)); padding: 0 6px; border-radius: var(--r-lg); line-height: 15px; }
.si-use { font-size: var(--fs-xs); color: var(--slate); line-height: 1.55; margin-top: 2px; -webkit-box-orient: vertical; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; }
.si-usage { font-size: var(--fs-xs); color: var(--accent); line-height: 1.5; margin-top: 3px; }
.si-notfor { font-size: var(--fs-xs); color: var(--t-warn); line-height: 1.5; margin-top: 1px; }
.sep-uselabel { color: var(--slate); font-size: var(--fs-xs); }
.si-foot { display: flex; align-items: center; justify-content: space-between; margin-top: 6px; font-size: var(--fs-xs); color: var(--stone); font-family: var(--mono); }
.si-auto { font-style: normal; margin-left: 6px; font-size: var(--fs-xs); font-weight: 700; padding: 1px 6px; border-radius: var(--r-lg); background: color-mix(in srgb, var(--brand-blue) 14%, transparent); color: var(--brand-blue); font-family: system-ui; }
.si-check { font-size: var(--fs-xs); font-weight: 700; color: var(--stone); font-family: system-ui; }
.si-check.cur { color: var(--brand-coral); }
.sep-none { grid-column: 1 / -1; text-align: center; color: var(--stone); padding: 30px 0; font-size: var(--fs-sm); }
.sepFade-enter-active, .sepFade-leave-active { transition: opacity var(--motion-fast) var(--ease-out); }
.sepFade-enter-from, .sepFade-leave-to { opacity: 0; }
.sepFade-enter-active .sep-pane, .sepFade-leave-active .sep-pane { transition: transform var(--motion-base) var(--ease-out), opacity var(--motion-fast) var(--ease-out); }
.sepFade-enter-from .sep-pane, .sepFade-leave-to .sep-pane { transform: scale(.94); opacity: 0; }

/* ===== 音频处理：MSST 工作区 ===== */
.tr-msst { display: flex; flex-direction: column; gap: var(--sp-3); padding: 4px 0; }
.tr-msst .tr-submodels { margin-top: 0; }
/* 音频处理的分组框与「通用识别 / 钢琴专用」的分组框用同一套间距，避免第三页看起来是另一个页面 */
.tr-msst .ms-grid { margin-top: 8px; }
.ms-mut { color: var(--stone); font-weight: 400; }
.ms-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: var(--sp-3); }
@media (max-width: 640px) { .ms-grid { grid-template-columns: 1fr; } }
.ms-field { display: flex; flex-direction: column; gap: var(--sp-1); border: 1px solid var(--hairline); border-radius: var(--r-md); padding: 8px 10px; background: var(--surface); font-size: var(--fs-sm); color: var(--slate); }
.ms-field small { color: var(--stone); font-size: var(--fs-xs); line-height: 1.4; }
.ms-field .text-input { width: 100%; padding: 5px 8px; font-size: var(--fs-md); }
.ms-range-row { display: flex; align-items: center; gap: var(--sp-2); }
.ms-range-row input[type=range] { flex: 1; accent-color: var(--ink); }
.ms-range-row b { flex: none; min-width: 30px; text-align: right; color: var(--ink); font-size: var(--fs-md); font-variant-numeric: tabular-nums; }
.tr-pill.ghost-like { background: transparent; border: 1px dashed var(--border-strong); color: var(--stone); }
.tr-pill.ghost-like:hover { border-color: var(--brand-coral); color: var(--brand-coral); }
.ms-out-list { display: flex; flex-wrap: wrap; gap: var(--sp-2); margin-top: 4px; }
.ms-out-item { display: inline-flex; align-items: center; gap: var(--sp-1); font-size: var(--fs-sm); color: var(--success-text); background: var(--success-bg); padding: 3px 9px; border-radius: var(--r-pill); font-family: var(--mono); }
/* Aria-AMT 的「需 CUDA」徽标与不可用提示 */
.tr-cuda { margin-left: var(--sp-2); padding: 0 var(--sp-1); border-radius: var(--r-sm);
  font-size: var(--fs-xs); font-weight: 600; color: var(--t-warn);
  border: 1px solid color-mix(in srgb, var(--t-warn) 45%, var(--border)); background: color-mix(in srgb, var(--t-warn) 12%, transparent); }
.tr-recover {margin:8px 0;padding:var(--sp-3);border:1px solid var(--hairline);border-inline-start:3px solid var(--t-warn);border-radius:var(--r-md);background:var(--surface);overflow-wrap:anywhere;font-size:var(--fs-sm);}
.tr-recover p {margin:4px 0;color:var(--text2);}
.tr-recover-actions {display:flex;gap:var(--sp-2);flex-wrap:wrap;align-items:center;margin-top:var(--sp-2);}
.tr-perf-hint.tr-warn { color: var(--t-warn); }

/* 文件与任务同列，参数在宽屏并排，窄窗口保留自然阅读顺序。 */
.tr-desk { overflow-x: clip; container: trdesk / inline-size; }
.tr-desk .tr-device { flex: 0 1 auto; }
.tr-device [data-guide="gpu-detail"] { white-space: nowrap; text-overflow: ellipsis; overflow: hidden; max-width: 24ch; }
.tr-desk .tr-modes {
  width: 100%; display: grid; grid-template-columns: repeat(3,minmax(0,1fr));
  gap:var(--sp-1); padding: 4px; border-radius: var(--r-lg);
  background: var(--surface); border: 1px solid var(--hairline); margin-bottom: var(--sp-3);
}
.tr-desk .tr-mode {
  display: flex; align-items: center; justify-content: center; text-align:center; gap: var(--sp-2);
  min-height: 40px; padding: var(--sp-2); color: var(--steel); background: transparent;
  border-color: transparent; box-shadow: none;
}
.tr-desk .tr-mode b { color: inherit; margin: 0; line-height: 1.35; }
.tr-desk .tr-mode:hover { background: var(--surface-soft); color: var(--ink); }
.tr-desk .tr-mode.active { color: var(--on-accent, white); background: var(--brand-blue); }
.tr-layout { display: grid; gap: var(--sp-3); align-items: start; grid-template-columns: minmax(0,1fr); }
.tr-inputs, .tr-layout > * { min-width: 0; }
.tr-layout .card { margin: 0; padding: var(--sp-4); }
.tr-layout .tr-drop {
  min-height: 112px; padding: var(--sp-3); margin: 0; gap: var(--sp-3);
  border-color: color-mix(in srgb, var(--brand-blue) 46%, var(--hairline));
  background: color-mix(in srgb, var(--brand-blue) 5%, var(--canvas)); justify-content: center;
}
.tr-layout .tr-drop:hover, .tr-layout .tr-drop.over { border-color: var(--brand-blue); background: var(--surface-soft); }
.td-txt, .tr-audio-info { min-width: 0; overflow-wrap: anywhere; }
.tr-layout .tr-wave { border: 0; }
.tr-wave.hidden { display:none; }
.tr-wave { position:relative; }
.tr-wave input { position:absolute;inset:0;width:100%;height:100%;margin:0;appearance:none;background:transparent;cursor:crosshair; }
.tr-wave input::-webkit-slider-thumb { appearance:none;width:3px;height:48px;background:var(--ink); }
.tr-wave span { position:absolute;top:0;right:0;background:var(--surface);padding:1px 4px;font-size:var(--fs-xs);font-variant-numeric:tabular-nums;pointer-events:none; }
.tr-layout .tb-name { text-align:left;cursor:pointer;font:inherit;background:none;border:0;padding:0; }
.tr-layout .tb-name[aria-pressed=true] { color:var(--brand-blue); }
.tr-layout .tr-queues .tr-chain { justify-content:flex-start; gap:var(--sp-2); }
.tr-layout .tr-chain input { margin:0; }
.tr-layout .tr-queue-target select { width:auto; }
.tr-layout :is(.tr-perf,.tr-queues) .fu-ctl { margin:0; }
.tr-layout .tr-batch-item .tb-name { flex-basis: 54%; }
.sep-pane .si-name { display:block; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.sep-item .si-arch { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.sep-pane .sep-item { min-width:0; }
.sep-pane .sep-tools .tr-pills { flex:1 1 440px; flex-wrap:wrap; min-width:0; }
.sep-pane .sep-tools { gap:var(--sp-2); }
.sep-pane .sep-search { flex:1 1 210px; min-width:0; }
.sep-list .si-foot { gap:var(--sp-1); flex-wrap:wrap; }
.sep-pane .sep-list { grid-template-columns:repeat(auto-fill,minmax(min(254px,100%),1fr)); min-width:0; }
.sep-pane .sep-item.sel { border-color:var(--brand-blue); box-shadow:0 0 0 2px color-mix(in srgb,var(--brand-blue) 20%,transparent); }
@media(max-width:600px),(max-height:540px){
  .sep-scrim,.preset-mgr-overlay { padding:var(--sp-2); }
  .sep-pane,.preset-mgr-card { max-height:calc(100dvh - 2 * var(--sp-2)); max-width:100%; }
  .preset-mgr-row,.preset-mgr-foot { flex-wrap:wrap; padding:var(--sp-2); }
  .preset-mgr-row .pm-name { flex-basis:120px; }
  .preset-mgr-list { padding:var(--sp-2); min-height:0; }
  .sep-pane .sep-head { padding:var(--sp-2); flex-wrap:wrap; }
  .sep-pane .sep-tools { padding:var(--sp-2); max-height:36dvh; overflow:auto; }
  .sep-pane .tr-pills .tr-pill { max-width:100%; white-space:normal; overflow-wrap:anywhere; }
  .sep-pane .sep-list { padding:var(--sp-2); min-height:min(120px,32dvh); }
  .sep-pane .si-head { flex-wrap:wrap; }
}
@container trdesk (max-width: 639px) {
  .tr-layout .tr-drop { min-height:68px; padding:var(--sp-2); }
  .tr-layout .tr-drop-card { gap:var(--sp-2); }
  .tr-layout .tr-queue-target { width:auto; flex: 1 1 180px; }
  .tr-layout .tr-run-panel { grid-row:2; }
  .tr-layout .tr-run-panel:not(:has(.row,.tr-progress,.tr-done,.tr-stage,.tr-sum)) { display:grid;grid-template-columns:minmax(0,1fr) minmax(112px,32%);align-items:center; }
  .tr-layout .tr-run-panel .btn.big { margin-block:0 !important; }
  .tr-layout .tr-queues { column-gap:var(--sp-1); }
}
@container trdesk (max-width: 932px) {
  .tr-layout .tr-pills { padding:var(--sp-1); }
  .tr-layout .tr-pills .tr-pill { padding:var(--sp-2); }
  .tr-layout .tr-params { gap:var(--sp-2); }
}

.tr-layout .tr-wave canvas { height: 48px; }
.tr-layout .tr-profile, .tr-layout .tr-queues { margin: 0; gap: var(--sp-2); }
.tr-layout .tr-batch-head { gap: var(--sp-2); }
.tr-queue-target { flex-wrap: wrap; }
.tr-layout .tr-queue-target, .tr-layout .tr-chain { width: 100%; justify-content: space-between; margin-left: 0; }
.tr-layout .tr-queue-target select { flex: 1 1 100px; max-width: 18em; min-width: 0; }
.tr-layout .tr-batch-list { max-height: min(36vh,350px); }
.tr-layout .tb-name { flex-basis: 120px; }
.tr-layout .tb-bar { width: 40px; }
.tr-manage summary { color: var(--steel); cursor:pointer; font-size:var(--fs-sm); }
.tr-manage[open] { width: 100%; }
.tr-manage[open] div { display: flex; flex-wrap: wrap; gap: var(--sp-1); margin-top: var(--sp-1); }
.tr-layout .tr-submodels {
  display: flex; flex-direction: column; gap: var(--sp-2);
  margin: 0; padding: 0; border: 0; background: transparent;
}
.tr-layout .tr-submodels .fb-label { margin: 0; }
.tr-ms-instruments, .tr-pills, .tr-msst, .tr-mode-body { min-width: 0; }
.tr-layout .tr-pills { width:100%; max-width:100%; justify-content:flex-start; gap:var(--sp-1); flex-wrap:wrap; }
.tr-layout .tr-pills .tr-pill { min-width:0; max-width:100%; white-space:normal; overflow-wrap:anywhere; flex:1 1 auto; }
.tr-perf { display:flex; flex-wrap:wrap; align-items:center; gap:var(--sp-2); }
.tr-perf .tr-pills { flex:1 1 285px; }
.tr-layout .tr-run-panel { max-width:100%; gap:var(--sp-2); min-width:0; }
.tr-run-info, .tr-par { display:flex; align-items:center; gap:var(--sp-2); flex-wrap:wrap; font-size:var(--fs-sm); }
.tr-par { margin-left:auto; color:var(--steel); }
.tr-par select { width:auto; }
.tr-layout .ms-out-item { max-width:100%; overflow-wrap:anywhere; flex-wrap:wrap; border-radius:var(--r-md); }
.tr-layout .tr-run-panel .btn { max-width:100%; white-space:normal; }
.tr-layout .tr-run-panel .tr-stage { overflow-wrap:anywhere; }
@container trdesk (min-width: 640px) {
  .tr-layout { grid-template-columns:minmax(235px,36%) minmax(0,1fr); grid-template-rows:min-content 1fr; }
  .tr-inputs { grid-column:1; grid-row:1; }
  .tr-settings { grid-column:2; grid-row:1/3; }
  .tr-layout .tr-run-panel { grid-column:1; grid-row:2; position:sticky; top:var(--sp-2); }
}
@container trdesk (max-width: 490px) {
  .tr-desk .tr-mode { flex-direction:column; gap:var(--sp-1); padding:6px 2px; }
  .tr-desk .tr-mode b { font-size:var(--fs-sm); }
  .tr-layout .card { padding:var(--sp-3); }
  .tr-desk .tr-device .tag { max-width: 124px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
}

@media (max-height: 780px), (max-width: 1180px) {
  .page.tr-desk { padding:var(--sp-2) var(--sp-3) var(--sp-4); }
  .tr-desk .tr-modes { margin-bottom:var(--sp-2); }
  .tr-desk .tr-mode { min-height:30px; padding-block:var(--sp-1); }
  .tr-layout .card { padding:var(--sp-2); gap:var(--sp-2); }
  .tr-layout .tr-drop { min-height:52px; padding:var(--sp-2); }
  .tr-layout .tr-drop .td-ic { width:28px;height:28px; }
  .tr-layout .tr-batch-list { max-height:min(25vh,165px); }
  .tr-layout .tr-queues,.tr-layout .tr-batch-ctls { gap:var(--sp-1); }
  .tr-layout .tr-batch-head { flex-wrap:wrap; }
  .tr-layout .tr-queues .tr-queue-target { flex-wrap:nowrap; }
  .tr-desk .tr-device { margin-left:auto; }
}
@container trdesk (max-width:850px) {
  .tr-layout { gap:var(--sp-2); }
  .tr-layout .tr-drop .td-txt span { display:none; }
  .tr-layout .tr-run-info > b,.tr-run-separate > b { overflow-wrap:anywhere; }
  .tr-layout .tr-queues .tr-queue-target select { min-width:80px; max-width:100%; }
  .tr-layout .tr-batch-ctls { flex-wrap:wrap; }
  .tr-desk .tr-device [data-guide="gpu-detail"] { display:none; }
}
@container trdesk (max-width:450px) {
  .tr-layout .tr-run-panel:not(:has(.row,.tr-progress,.tr-done,.tr-stage,.tr-sum)) { grid-template-columns:minmax(0,1fr); }
}
</style>
