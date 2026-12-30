<script setup lang="ts">
import { onActivated, onDeactivated, watch } from 'vue';
import { isFileDrag, leftDropZone, watchFileOffer } from '../core/creation/file-drop.js';
import { useRoute, useRouter } from 'vue-router';
import { takeConversion } from '../core/format-handoff.js';
import { CHART_RAMP } from '../core/palette.js';
import { scoreSelection } from '../core/score-selection.js';
// ============================================================
// 变谱：谱面 → MIDI（全格式）
// ============================================================
// 四条输入路径都在这里会合：
//   MusicXML / MXL  → 引擎 MusicXML 解析器（divisions、<backup> 多声部、连音线、速度表）
//   图片            → 引擎光学识谱（engine_omr.py）
//   PDF             → 本页用 pdf.js 先栅格化成 PNG，再交给同一条识谱链路
//   MIDI            → 直通
//
// ★ 为什么 PDF 的栅格化放在渲染进程：Electron 内置 PDF 查看器翻页拿不到（#page= 不生效，
//   第二页截出来和第一页一模一样，实测），而 pdf.js 还能把矢量 PDF 渲到任意分辨率 ——
//   对识谱来说分辨率就是识别率。
// ★ 识别结果永远配一张「识别对照图」：红圈=认到的符头、绿/蓝/橙框=变化音、品红=小节线。
//   识谱不可能 100% 准，用户得能一眼看出哪里错了，再导入编辑器手工修。
import { ref, shallowRef, onMounted, onBeforeUnmount, nextTick, computed } from 'vue';
import ScorePageDesk from '../components/creation/ScorePageDesk.vue';
import ScoreTaskQueue from '../components/creation/ScoreTaskQueue.vue';
import { createScoreQueue } from '../core/score-queue.js';
import { sourceKey } from '../core/creation-queue.js';
import ModelCatalogLinks from '../components/ModelCatalogLinks.vue';
import Icon from '../components/Icon.vue';
import CreationHeading from '../components/creation/CreationHeading.vue';
import { useAppStore } from '../stores/app';
import { t } from '../core/i18n.js';
import { readScoreFile, importScoreBytes } from '../core/score-import.js';
const directResults = ref<any[]>([]);
const direct = createScoreQueue();
const directKind = ref('');
const addInput = ref<HTMLInputElement|null>(null);
let directController: AbortController | undefined;
let disposed = false;
import { parseMidi } from '../core/midi.js';
import { retryablePages, pagesSummary } from '../core/score-pages.js';

const app = useAppStore();
const busy = ref(false);
const err = ref('');
const srcName = ref('');
const info = ref<any>(null);
const desk = ref<any>(null), sheetInputs = ref<any[]>([]);
function resetSheets() {
  info.value=null; midiBytes.value=null; tracks.value=[]; pages.value=[]; lastRun.value=null;
}
function sheetActivity(value:boolean) {
  busy.value=value;canceling.value=false;err.value='';progress.value=0;progressText.value='';
}
function sheetProgress(n:number,label:string){progress.value=n;progressText.value=label;}
async function sheetResult(r:any,index:number){
  await applyResult(r);
  ovIndex.value=index;
}
import {useCreationStore} from '../stores/creation.js';
const creation=useCreationStore();
const sourcePaths=ref<string[]>([]);
const directIndex=computed(()=>Math.max(0,directResults.value.findIndex(row=>row.sourcePath===sourcePaths.value[0])));
const canAppend=computed(()=>!!directKind.value&&(!busy.value||!!direct.current&&!direct.stopping));
const midiBytes = ref<Uint8Array | null>(null);
async function reviewInProject(){
  if(!midiBytes.value)return;
  const sources=sourcePaths.value.map(path=>({kind:'score',path,name:path.split(/[\\/]/).pop()}));
  const name=(srcName.value||'Score').replace(/\.[^.]+$/,'')+'.mid';
  const ok=await creation.create({bytes:midiBytes.value,name,engine:kind.value||'OMR',operation:'score',sources});
  if(!ok)creation.open();
}
const tracks = ref<any[]>([]);
const previewEl = ref<HTMLCanvasElement | null>(null);
const overlays = ref<string[]>([]);        // 对照图 objectURL（带红圈/彩框，用来验收识别质量）
const pages = ref<string[]>([]);            // 同顺序的**未标注**原谱页图路径（§6.4 拿它当工作台底图）
const files = ref<string[]>([]);            // 本次转换吃进去的文件（多选/拖拽时是多个）
// 识谱增强引擎（Audiveris）：没装就在卡片下方给一条「装了会好一个量级」的可操作提示
const omrEngine = ref<any>(null);
const homrEngine = ref<any>(null);
const srEngine = ref<any>(null);              // 超分辨率组件（M3-2，低清扫描用）
const omrBusy = ref(false);
const omrText = ref('');
let offOmr: null | (() => void) = null;
async function refreshOmr() {
  try { omrEngine.value = await bridge().omrEngine?.status(); } catch (e) { omrEngine.value = null; }
  // homr（AI 识谱）：用户自行安装的第二个引擎，模型卡上要如实标「装没装」
  try { homrEngine.value = await bridge().omrEngine?.homrStatus?.(); } catch (e) { homrEngine.value = null; }
  // 超分辨率（M3-2）：同上，低清扫描才用得到
  try { srEngine.value = await bridge().omrEngine?.srStatus?.(); } catch (e) { srEngine.value = null; }
}

/** ★ 变谱要用到的四样组件 —— 提示就放在**用它的这一页**（用户实测反馈：
 *  「变谱用到的模型和 OCR 语言包」在资源中心找不到；它们确实不在资源中心默认打开的
 *  「模型管理」页签里，而在「资源管理」页签）。这里列出状态，缺哪项一句话说清，并给直达按钮。 */
const omrComponents = computed(() => {
  const av = !!(omrEngine.value && omrEngine.value.installed);
  const hm = !!(homrEngine.value && homrEngine.value.ready);
  const sr = !!(srEngine.value && srEngine.value.installed);
  const lg = ocrLangs.value.length > 0;
  return [
    { id: 'audiveris', name: t('Audiveris 增强引擎'), on: av, size: '158 MB', note: t('印刷谱首选：小节结构与变化音更准') },
    { id: 'homr', name: t('homr（AI 识谱）'), on: hm, size: '300 MB', note: t('扫描件 / 拍照首选：神经网络整页识谱') },
    { id: 'sr', name: t('超分辨率（低清扫描）'), on: sr, size: '40 MB', note: t('谱表量不出来或行距 < 5px 时先神经放大') },
    { id: 'ocr', name: t('OCR 语言包'), on: lg, size: '23 MB', note: t('读乐器名 / 速度记号 / 和弦名') },
  ];
});
const omrMissing = computed(() => omrComponents.value.filter((x: any) => !x.on).length);
const dropOn = ref(false);                  // 拖拽悬停高亮
const ovIndex = ref(0);
const progress = ref(0);
const progressText = ref('');
const kind = ref('');

// 识谱参数（只对图片 / PDF 生效）
// ★ 拍号/速度默认「自动」：谱面自己写的优先，用户填了才覆盖。
//   以前这两个控件在 Audiveris 路径上根本传不到引擎（只用于经典后端），
//   也就是「做了但没作用」—— 现在 --beats auto / --tempo auto 是真读的。
const beats = ref('auto');
const beatType = ref(4);
const autoTempo = ref(true);
const tempo = ref(120);
// 预处理与后处理参数（真接到引擎：--upscale / --thicken / --quantize / --min-note-ms / --dedupe）
const upscale = ref('auto');          // auto | 1 | 2 | 3 | 4（auto = 按实测谱线间距推，上限 19M 像素）
const thicken = ref(false);           // 二值化后加粗：只对「谱线断裂的扫描件」有利
// ★ M3-3 共用影像预处理层：去倾斜 + Sauvola 局部二值化 + 去噪点。
//   auto = 逐页判断「像不像扫描件/照片」，像才上（干净印刷谱实测与旧路径逐像素一致）。
const prep = ref('auto');             // off | auto | scan
// ★ M3-2 超分辨率：off | auto（只在谱表量不出来 / 行距 < 5px 时才开）| on（强制）
const sr = ref('auto');               // 需要用户在资源中心装 waifu2x（约 40 MB），没装则自动跳过
/** ★ M2-4「一键重试该页」：记下这次跑到的东西（页图路径 / workdir / 参数），
 *  失败页点一下就只重跑那一页，其余页从引擎的按页缓存读回来。 */
const lastRun = ref<any>(null);
const quantize = ref('off');          // off | 1/4 | 1/8 | 1/16 | 1/32
const minNoteMs = ref(0);             // 丢掉过短音符（毫秒）0 = 不过滤
const dedupe = ref(true);             // 同一个符头被识别两次时去重
// 移调乐器：谱面上写的是「记谱音高」（Horn in F 差纯五度），MIDI 里一般要实际音高
const sounding = ref(true);           // true = 实际音高（推荐） / false = 按谱面记谱音高
// OCR 语言包状态：没装的话 Audiveris 读不出乐器名 / 速度记号 / 和弦名（TEXTS 步直接跳过）
const ocrLangs = ref<string[]>([]);
async function loadOcrLangs() {
  try {
    const b = bridge();
    const r = (b && b.omrEngine && b.omrEngine.langStatus) ? await b.omrEngine.langStatus() : null;
    ocrLangs.value = ((r && r.installed) || []).map((x: any) => String(x.code));
  } catch (e) { ocrLangs.value = []; }
}
/** 在变谱页直接下载组件，不再要求用户跳到资源中心。 */
async function installOne(id: string) {
  const b = bridge();
  if (!b || !b.omrEngine) throw new Error(t('当前环境不支持组件安装'));
  if (id === 'audiveris') return await b.omrEngine.install();
  if (id === 'homr') return await b.omrEngine.homrInstall();
  if (id === 'sr') return await b.omrEngine.srInstall();
  if (id === 'ocr') return await b.omrEngine.langInstall(['eng', 'chi_sim']);
  throw new Error('unknown component');
}

async function installComponent(id: string) {
  if (omrBusy.value) return;
  omrBusy.value = true; omrText.value = t('准备下载…');
  try {
    const r = await installOne(id);
    const ok = !!(r && r.ok !== false && (r.installed || r.ready || r.added));
    if (ok) { app.toast(t('组件已安装'), 'ok'); await refreshOmr(); await loadOcrLangs(); }
    else app.toast(t('组件下载失败：') + String((r && r.error) || ''), 'warn');
  } catch (e: any) {
    app.toast(t('组件下载失败：') + String((e && e.message) || e), 'warn');
  } finally { omrBusy.value = false; omrText.value = ''; }
}

async function installAllMissing() {
  if (omrBusy.value || !omrMissing.value) return;
  omrBusy.value = true;
  try {
    for (const c of omrComponents.value.filter((x: any) => !x.on)) {
      omrText.value = t('正在下载：') + c.name;
      await installOne(c.id);
      await refreshOmr();
    }
    await loadOcrLangs();
    app.toast(t('缺失组件已全部安装'), 'ok');
  } catch (e: any) {
    app.toast(t('组件下载失败：') + String((e && e.message) || e), 'warn');
  } finally { omrBusy.value = false; omrText.value = ''; }
}

async function refreshOmrComponents() {
  await refreshOmr();
  await loadOcrLangs();
}

/** 识别模型 = 后端（Audiveris / 内置）+ 内置后端的模式。
 *  图片与 PDF 才有模型可选；MusicXML / MIDI 是直通或精确解析，不经过识谱。 */
const model = ref('auto');
// Consume the resource card selection once. A cached editor can receive the
// same link again, but a normal return must preserve the user's last edit.
const route = useRoute(), router = useRouter();
watch(() => route?.path === '/transcode' && route.query.tab === 'score' ? route.query.engine : null, engine => {
  if (typeof engine !== 'string' || !['classical','audiveris','homr','notelia'].includes(engine)) return;
  if (!busy.value) model.value = engine;
  const query = { ...route.query };
  delete query.engine;
  void router.replace({ path:route.path, query, hash:route.hash });
}, { immediate:true });
const noteliaReady = ref(false);
const noteliaBusy = ref(false);
const lineMargin = ref(1.6);
const lineTranspose = ref(0);
async function refreshNotelia() {
  try {
    const rows = await bridge()?.modelList?.();
    noteliaReady.value = !!rows?.find((m: any) => m.id === 'notelia')?.exists;
  } catch { noteliaReady.value = false; }
}
async function installNotelia() {
  if (noteliaBusy.value || noteliaReady.value) return;
  noteliaBusy.value = true;
  try {
    const result = await bridge().modelDownload('notelia', 'huggingface');
    await refreshNotelia();
    if (noteliaReady.value) app.toast(t('组件已安装'), 'ok');
    else if (!result?.canceled) app.toast(t('组件下载失败：') + (result?.error || 'NOTELIA'), 'warn');
  } catch (e: any) { app.toast(t('组件下载失败：') + String(e.message || e), 'warn'); }
  finally { noteliaBusy.value = false; }
}
function setMeter(meter: string) {
  const [num, den] = meter.split('/');
  beats.value = num;
  beatType.value = Number(den) || 4;
}
const MODELS = [
  { id: 'auto', name: '自动', sub: '有增强引擎就用它，没有就内置识谱', need: false },
  { id: 'audiveris', name: 'Audiveris 增强', sub: '印刷谱首选：小节结构与变化音更准', need: true },
  { id: 'homr', name: 'homr（AI 识谱）', sub: '扫描件 / 拍照首选：神经网络整页识谱', needHomr: true },
  { id: 'notelia', name: 'NOTELIA', sub: '单声部 · 逐行识谱', need: false },
  { id: 'classical', name: '内置识谱 · 通用', sub: '离线可用，不装任何东西也能跑', need: false },
  { id: 'piano', name: '内置识谱 · 钢琴谱', sub: '按大谱表分组，适合单乐器钢琴谱', need: false },
  { id: 'melody', name: '内置识谱 · 单旋律', sub: '只抽主旋律，适合单声部曲谱', need: false },
];
const curModel = computed(() => MODELS.find((m) => m.id === model.value) || MODELS[0]);
function modelArgs() {
  const id = model.value;
  if (id === 'audiveris') return { backend: 'audiveris', mode: 'auto' };
  if (id === 'homr') return { backend: 'homr', mode: 'auto' };
  if (id === 'notelia') return { backend: id, mode: 'melody',
    lineMargin: Math.max(.8, Math.min(2.5, Number(lineMargin.value) || 1.6)),
    lineTranspose: Math.max(-24, Math.min(24, Math.round(Number(lineTranspose.value) || 0))) };
  if (id === 'classical') return { backend: 'classical', mode: 'auto' };
  if (id === 'piano') return { backend: 'classical', mode: 'piano' };
  if (id === 'melody') return { backend: 'classical', mode: 'melody' };
  return { backend: 'auto', mode: 'auto' };
}
/** 谱面类型一键预设：单乐器 / 总谱 / 扫描件的参数差别很大，直接给三套。 */
const SCENES = [
  { id: 'single', icon: 'performance', name: '单乐器 · 钢琴谱', desc: '2 行大谱表、页宽通常够，别加粗',
    set: { model: 'audiveris', upscale: 'auto', thicken: false, prep: 'off', quantize: 'off', dedupe: true } },
  { id: 'full', icon: 'score', name: '管弦乐总谱', desc: '一页几十行谱表，个别页可能识别失败（会列出来）',
    set: { model: 'audiveris', upscale: 'auto', thicken: false, prep: 'off', quantize: 'off', dedupe: true } },
  { id: 'scan', icon: 'scan', name: '扫描件 · 手机拍照', desc: '歪的 / 有阴影 / 有灰点：先摆正再二值化',
    set: { model: 'audiveris', upscale: 4, thicken: false, prep: 'auto', sr: 'auto', quantize: '1/16', dedupe: true } },
];
function applyScene(s: any) {
  const v = s.set || {};
  if (s.id === 'scan' && homrEngine.value?.ready) model.value = 'homr';
  else if (omrEngine.value?.installed) model.value = v.model;
  else model.value = s.id === 'single' ? 'piano' : 'auto';
  if (v.upscale !== undefined) upscale.value = v.upscale;
  if (v.thicken !== undefined) thicken.value = !!v.thicken;
  if (v.prep) prep.value = v.prep;
  sr.value = v.sr || 'off';
  if (v.quantize) quantize.value = v.quantize;
  if (v.dedupe !== undefined) dedupe.value = !!v.dedupe;
  app.toast(t('已套用：') + t(s.name), 'ok');
}

let offProgress: null | (() => void) = null;
const overlayUrls: string[] = [];

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64 || '');
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bridge(): any { return (window as any).fuBridge; }

/** 图片兜底栅格化：Pillow 打不开的格式（如 AVIF）交给 Chromium 解码。 */
async function rasterizeImage(path: string): Promise<string[]> {
  const b = bridge();
  const buf = await b.readBinary(path);
  if (!buf) throw new Error(t('读取图片失败'));
  const blob = new Blob([buf]);
  const bmp = await createImageBitmap(blob);
  const cv = document.createElement('canvas');
  const scale = Math.min(3, Math.max(1, 2400 / Math.max(1, bmp.width)));
  cv.width = Math.round(bmp.width * scale);
  cv.height = Math.round(bmp.height * scale);
  const ctx = cv.getContext('2d') as CanvasRenderingContext2D;
  ctx.fillStyle = '#ffffff';   // ui-tokens-allow: 取景画布的纸面白（PDF/图片栅格化），导出内容不该随界面主题变
  ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.drawImage(bmp, 0, 0, cv.width, cv.height);
  return [cv.toDataURL('image/png').split(',')[1]];
}

async function loadOverlays(paths: string[]) {
  for (const u of overlayUrls) URL.revokeObjectURL(u);
  overlayUrls.length = 0;
  overlays.value = [];
  ovIndex.value = 0;
  for (const p of paths) {
    try {
      const buf = await bridge().readBinary(p);
      if (!buf) continue;
      const url = URL.createObjectURL(new Blob([buf], { type: 'image/png' }));
      overlayUrls.push(url);
      overlays.value.push(url);
    } catch (e) { /* 单页失败不影响其它页 */ }
  }
}

async function run(cfg: any) {
  const b = bridge();
  if (!b || typeof b.scoreToMidi !== 'function') { err.value = t('桌面版才能用「变谱」'); return null; }
  return await b.scoreToMidi(cfg);
}

function selectedInputs(items:any[],expected='') {
  const selected=scoreSelection(items);
  if (selected.error || expected&&selected.kind!==expected) {
    err.value=selected.error==='mixed'||!selected.error ? t('不要混着选：图片 / PDF 是一类，MusicXML 是一类，MIDI 是一类。') :
      selected.error==='format' ? t('PNG · JPG · PDF · MusicXML / MXL · MIDI · 支持多选') : t('拖进来的文件拿不到路径');
    return null;
  }
  return selected.inputs;
}

async function presentInputs(picked:any[]) {
  info.value=null;midiBytes.value=null;tracks.value=[];directResults.value=[];
  files.value=picked.map(it=>it.name||String(it.path||'').split(/[\\/]/).pop()||'page');
  await loadOverlays([]);
  sheetInputs.value=[];lastRun.value=null;pages.value=[];
  sourcePaths.value=picked.map(item=>item?.path||'').filter(Boolean);
}
function directRows(inputs:any[],start=0) {
  return inputs.map(({path},i)=>({id:start+i+1,path,name:path.split(/[\\/]/).pop()}));
}
function directName(row:{id:number,name:string}){return row.id+' · '+row.name;}
function cancelDirect(row:any){
  if(!row||direct.current!==row||row.cancelRequested)return;
  row.cancelRequested=true;
  directController?.abort();
}
async function processDirect(){
  const b=bridge(),type=directKind.value;
  busy.value=true;canceling.value=false;err.value='';
  try{
    while(!disposed){
      const row=direct.next();
      if(!row)break;
      const {name,path}=row;
      progress.value=0;progressText.value=name;
      // Each file gets its own signal. Canceling one reader does not stop
      // the remaining queue or discard files already converted.
      const controller=directController=new AbortController();
      try{
        const bytes=type==='score'?await readScoreFile(b,path):await b.readBinary(path);
        controller.signal.throwIfAborted();
        if(!bytes)throw new Error(t('读取文件失败'));
        let result:any;
        if(type==='score'){
          result=await importScoreBytes(bytes,name,controller.signal,(v:number)=>{progress.value=v;});
        }else{
          const midi=new Uint8Array(bytes),mid=parseMidi(midi);
          result={bytes:midi,info:{notes:mid.tracks.reduce((n:number,tr:any)=>n+tr.notes.length,0)}};
        }
        controller.signal.throwIfAborted();
        row.result={...result,kind:type,fileName:name,sourcePath:path};
        direct.finish(row,'done');
      }catch(e:any){
        if(controller.signal.aborted||e?.name==='AbortError')direct.finish(row,'canceled');
        else{
          const message=e?.message||(typeof e==='string'?e:'');
          row.error=type==='score'?message||t('转换失败'):t('无法解析 MIDI');
          direct.finish(row,'error');
        }
      }finally{directController=undefined;progress.value=0;}
    }
    if(disposed)return;
    const sources=[...direct.rows].sort((a,b)=>a.id-b.id);
    const successes=sources.filter(row=>row.status==='done').map(row=>row.result);
    if(successes.length){
      // Retain the selected preview across a retry or append. A failed
      // replacement also leaves the previous document and its sources intact.
      const keep=successes.includes(directResults.value[directIndex.value]);
      if(keep)files.value=sources.map(row=>row.name);
      else await presentInputs(sources);
      directResults.value=successes;
      if(!keep)await applyResult(successes[0]);
    }
  }catch(e:any){
    err.value=String(e?.message||e);
  }finally{
    direct.stopping=false;canceling.value=false;busy.value=false;progressText.value='';
  }
}
function retryDirect(row:any){
  if(!busy.value&&direct.retry(row))void processDirect();
}
function appendDirect(inputs:any[]){
  if(!canAppend.value)return;
  const valid=selectedInputs(inputs,directKind.value);
  if(!valid)return;
  const known=new Set(direct.rows.map(row=>sourceKey(row.path)));
  const fresh=valid.filter(item=>!known.has(sourceKey(item.path)));
  if(fresh.length<valid.length)app.toast(t('已跳过队列中的重复文件'),'info');
  if(!fresh.length)return;
  err.value='';
  direct.append(directRows(fresh,direct.rows.length));
  if(!busy.value)void processDirect();
}

/** 单选/多选/拖拽都汇到这里。空列表表示调起文件选择器。 */
async function convert(inputs: any[], label?: string) {
  if(busy.value)return;
  const b = bridge();
  if (!b || typeof b.scoreToMidi !== 'function') { err.value = t('桌面版才能用「变谱」'); return; }
  busy.value = true; err.value = '';
  progress.value = 0; progressText.value = t('读取文件…');
  try {
    if (inputs.length) {
      const valid=selectedInputs(inputs);
      if (!valid) return;
      inputs=valid;
    }
    const base = baseOpts();
    canceling.value = false;
    let r = await run({ ...base, inputs, sharedReader:true,previewRaster:true });
    if(!r||r.canceled||canceling.value||disposed)return;
    // A picker can also supply unsupported paths via a typed filename.
    if (r.errorCode==='mixed') {
      err.value=t('不要混着选：图片 / PDF 是一类，MusicXML 是一类，MIDI 是一类。');
      return;
    }
    if ((r.direct||r.previewRaster||r.needRaster) && Array.isArray(r.inputs) && !r.inputs.some((x:any)=>x.pages)) {
      const valid=selectedInputs(r.inputs);
      if (!valid) return;
      if (valid.length!==r.inputs.length) r={...r,inputs:valid,names:valid.map((it:any)=>it.name||it.path.split(/[\\/]/).pop())};
    }
    // Opening a picker is provisional. Preserve the last usable result if it
    // is cancelled or the dropped selection is invalid.
    if(!r.ok && !r.direct && !r.previewRaster && !r.needRaster && r.kind!=='raster'){
      err.value=r.errorCode==='mixed'?t('不要混着选：图片 / PDF 是一类，MusicXML 是一类，MIDI 是一类。'):String(r.error||t('转换失败'));
      return;
    }
    async function replaceSource() {
      direct.reset();
      directKind.value='';
      await presentInputs(r.inputs||inputs||[]);
    }
    if (r?.direct) {
      directKind.value=r.kind;
      direct.reset(directRows(r.inputs));
      await processDirect();
      return true;
    }
    if ((r.previewRaster||r.needRaster) && Array.isArray(r.inputs)) {
      await replaceSource();
      srcName.value = r.fileName || label || '';
      files.value = r.names?.slice()||[];
      await nextTick();
      sheetInputs.value=r.inputs;
      return true;
    }
    if (!r.ok && !r.canceled && r.kind === 'raster' && Array.isArray(r.inputs)) {
      const filled: any[] = [];
      for (const it of r.inputs) {
        if (it.pages && it.pages.length) { filled.push(it); continue; }
        filled.push({ pages: await rasterizeImage(it.path) });
      }
      progress.value = 62; progressText.value = t('识谱中…');
      r = await run({ ...base, inputs: filled, name: r.fileName });
    }
    if (!r || !r.ok) {
      err.value = r && r.errorCode === 'mixed' ? t('不要混着选：图片 / PDF 是一类，MusicXML 是一类，MIDI 是一类。') : String((r && r.error) || t('转换失败'));
      return;
    }
    await replaceSource();
    await applyResult(r, label, base);
    return true;
  } catch (e: any) {
    err.value = String((e && e.message) || e);
  } finally {
    directController = undefined;
    canceling.value = false;
    busy.value = false;
    progressText.value = '';
  }
}

const canceling = ref(false);
/** 取消当前识别：主进程标记 canceled + 杀掉引擎子进程；界面在结果回来时收尾（busy 由 finally 复位）。 */
async function cancelRun() {
  if(direct.current){
    canceling.value=true;
    direct.stop();
    cancelDirect(direct.current);
    return;
  }
  const b = bridge();
  if (!b || typeof b.scoreCancel !== 'function') return;
  canceling.value = true;
  if(desk.value){desk.value.cancel();return;}
  try { await b.scoreCancel(); app.toast(t('正在取消…'), 'warn'); } catch (e) { /* 忽略 */ }
}

/** 当前界面上的全部识别参数（首次转换与「重试该页」共用，所以重试前改参数是生效的）。 */
function baseOpts() {
  return {
    beats: beats.value, beatType: beatType.value,
    tempo: autoTempo.value ? 'auto' : tempo.value,
    ...modelArgs(),
    upscale: upscale.value, thicken: !!thicken.value, prep: prep.value, sr: sr.value,
    quantize: quantize.value, minNoteMs: Number(minNoteMs.value) || 0,
    dedupe: !!dedupe.value,
    sounding: !!sounding.value,
  };
}

/** 结果落地（首次转换与「重试该页」共用同一条收尾）。 */
async function applyResult(r: any, label?: string, base?: any) {
  if(r.sourcePath)sourcePaths.value=[r.sourcePath];
  kind.value = r.kind || '';
  const bytes = r.bytes instanceof Uint8Array ? r.bytes : b64ToBytes(r.bytes || '');
  midiBytes.value = bytes;
  info.value = r.info || null;
  srcName.value = r.fileName || srcName.value;
  progress.value = 88; progressText.value = t('生成试看…');
  try {
    loadOcrLangs();
    const mid = parseMidi(bytes);
    tracks.value = (mid.tracks || []).filter((x: any) => (x.notes || []).length);
    await nextTick();
    drawPreview();
  } catch (e) { /* 预览失败不影响导入 */ }
  if (r.overlays && r.overlays.length) await loadOverlays(r.overlays);
  pages.value = (r.pages && r.pages.length) ? r.pages.slice() : [];
  if (r.names && r.names.length) files.value = r.names.slice();
  progress.value = 100;
  const n = (r.info && (r.info.notes || r.info.noteCount)) || 0;
  app.toast(t('已转换：') + String(n) + t(' 个音符'), 'ok');
  if (label) srcName.value = label;
  // 只有「每页一个文件」的栅格输入才能单页重跑（PDF 已逐页栅格化成独立文件）
  const pg: string[] = (r.pages || []).slice();
  const wd = (r.info && r.info.workdir) || r.workdir || '';
  lastRun.value = (pg.length > 1 && wd && base) ? { pages: pg, workdir: wd, opts: base, name: srcName.value } : null;
}

/** 没解析出音符的页（含被跳过的页）—— 这些才给「重试该页」。
 *  判据在 core/score-pages.js 里（纯函数，有单测）；没有上次的页图/workdir 就不给按钮。 */
const failedPages = computed(() => (lastRun.value
  ? retryablePages(info.value, pageRows.value.map((x: any) => x.page)) : []));

/** 只重跑第 n 页（引擎按页缓存，其余页读缓存后整份重新合并）。 */
async function retryPage(n: number) {
  const lr = lastRun.value;
  if (!lr) { app.toast(t('这次没有留下可重试的页'), 'warn'); return; }
  busy.value = true; err.value = '';
  progress.value = 20; progressText.value = t('只重跑第 ') + n + t(' 页…');
  // ★ 用**当前界面上的参数**重跑（不是上次那份）：用户往往是先改了参数再点重试
  //   （例如「这页太糊 → 打开超分 → 重试该页」）。输入页集与 workdir 沿用上次的。
  const opts = baseOpts();
  try {
    const r = await run({ ...opts, inputs: lr.pages.map((p) => ({ path: p })), name: lr.name,
      retryPage: n, workdir: lr.workdir });
    if (!r || !r.ok) {
      err.value = String((r && r.error) || t('重试失败'));
      app.toast(String((r && r.error) || t('重试失败')), 'warn');
      return;
    }
    await applyResult(r, undefined, opts);
  } catch (e: any) {
    err.value = String((e && e.message) || e);
  } finally {
    busy.value = false;
    progressText.value = '';
  }
}

async function pick() { await convert([]); }

/** 拖拽导入：Electron 里 File 对象拿不到路径，走 preload 的 webUtils 桥。 */
// A short MIDI read can finish between dragenter and drop. Keep the original
// append target so that releasing the files never replaces that batch.
let appendDrop:any[]|null=null;
function leaveDrop(){
  dropOn.value=false;
  appendDrop=null;
}
function dragFiles(e:DragEvent) {
  dropOn.value=(!busy.value||canAppend.value) && isFileDrag(e.dataTransfer);
  if(dropOn.value)watchFileOffer(e,()=>{dropOn.value=false;});
  if(dropOn.value&&busy.value&&!appendDrop)appendDrop=direct.rows;
  if(e.dataTransfer) e.dataTransfer.dropEffect=dropOn.value?'copy':'none';
}
function dragOut(e:DragEvent) {
  if(leftDropZone(e))leaveDrop();
}
onDeactivated(leaveDrop);
watch([busy,canAppend],()=>{dropOn.value=false;});
function fileInputs(list:File[]){
  const b=bridge();
  try {
    return list.map(f=>({path:b?.pathForFile?.(f),name:f.name}));
  }catch{
    err.value=t('拖进来的文件拿不到路径');
    return null;
  }
}
function addFiles(e:Event){
  const input=e.target as HTMLInputElement;
  const files=Array.from(input.files||[]);
  input.value='';
  if(!files.length)return;
  const inputs=fileInputs(files);
  if(inputs)appendDirect(inputs);
}
async function onDrop(e: DragEvent) {
  const target=appendDrop;
  leaveDrop();
  if(target&&target!==direct.rows){app.toast(t('队列已切换，请重新选择文件'),'warn');return;}
  if (busy.value&&!canAppend.value) { app.toast(progressText.value||t('转换中…'),'warn'); return; }
  const list = Array.from(e.dataTransfer?.files || []);
  if (!list.length) { err.value=t('拖进来的文件拿不到路径');return; }
  const inputs=fileInputs(list);
  if(!inputs)return;
  if(target||busy.value)appendDirect(inputs);
  else await convert(inputs);
}

/** 试看：把所有声部画成一条紧凑的钢琴卷帘（按声部着色） */
function drawPreview() {
  const cv = previewEl.value;
  if (!cv) return;
  const W = cv.clientWidth || 720, H = 190;
  cv.width = W * 2; cv.height = H * 2;
  const g = cv.getContext('2d') as CanvasRenderingContext2D;
  g.setTransform(2, 0, 0, 2, 0, 0);
  g.clearRect(0, 0, W, H);
  const all = tracks.value.flatMap((tr: any) => tr.notes || []);
  if (!all.length) return;
  let lo = 127, hi = 0, end = 0;
  for (const n of all) { lo = Math.min(lo, n.midi); hi = Math.max(hi, n.midi); end = Math.max(end, n.end || n.start || 0); }
  const pad = 8, span = Math.max(1, hi - lo);
  const px = (tm: number) => pad + (tm / Math.max(1, end)) * (W - pad * 2);
  const py = (m: number) => H - pad - ((m - lo) / span) * (H - pad * 2);
  const colors = CHART_RAMP;
  tracks.value.forEach((tr: any, i: number) => {
    g.fillStyle = colors[i % colors.length];
    for (const n of (tr.notes || [])) {
      const x0 = px(n.start || 0), x1 = Math.max(x0 + 1.5, px(n.end || (n.start || 0) + 0.1));
      g.fillRect(x0, py(n.midi) - 1.2, x1 - x0, 2.6);
    }
  });
}

const isRaster = computed(() => kind.value === 'raster' || kind.value === 'pdf');
/** 识别引擎显示名：Audiveris 是外部增强引擎，classical 是自带离线识谱。 */
const engineName = computed(() => {
  const b = String((info.value && (info.value.backend || info.value.engine)) || '');
  if (b === 'audiveris') return 'Audiveris';
  if (b === 'notelia') return 'NOTELIA';
  if (b === 'homr') return 'homr (AI)';
  if (b === 'classical') return t('内置识谱');
  return b || '—';
});
/** 轨名一律显示引擎给的 label（中文名），拿不到就用 MIDI 里的 ASCII 轨名。 */
const trackChips = computed(() => {
  const it = (info.value && info.value.tracks) || [];
  if (it.length) return it.map((x: any) => ({ name: x.label || x.name, n: Number(x.notes) || 0, range: x.range || null }));
  return (tracks.value || []).map((x: any) => ({ name: x.name || '', n: (x.notes || []).length, range: null }));
});
/** parseMidi 回的 notes 是数组，引擎回的 tracks[].notes 是数字 —— 两种都要能显示。 */
function noteCountOf(tr: any): number {
  if (!tr) return 0;
  if (Array.isArray(tr.notes)) return tr.notes.length;
  return Number(tr.notes) || 0;
}
/** 引擎回的是警告代码，这里按当前语言翻译（全语言适配）。 */
const warnings = computed<string[]>(() => {
  const raw = (info.value && info.value.warnings) || [];
  return raw.map((w: any) => {
    if (typeof w === 'string') return w;
    if (w && w.code === 'lowres') return t('页面分辨率偏低（谱线间距 ') + w.spacing + t(' 像素）：变化音记号可能识别不全，建议每页宽度 1200 像素以上。');
    if (w && w.code === 'no-barlines') return t('没有识别到小节线，节奏只能按整页平均估算。');
    if (w && w.code === 'no-accidentals') return t('没有识别到变化音记号：如果原谱有升/降号，请调高分辨率后重试。');
    if (w && w.code === 'only-first') return t('一次只能转换一个这种文件，只用了第一个（共选了 ') + w.n + t(' 个）。');
    if (w && w.code === 'page-cap') return t('页数超过上限，只取了前 ') + w.n + t(' 页。');
    if (w && w.code === 'backend-missing') return t('没装识谱增强引擎（Audiveris），已用内置识谱；可在「资源中心 → 识谱引擎」安装后重试。');
    if (w && w.code === 'classical-fallback') return t('已回退到内置识谱：离线可用，但变化音与节奏精度低于增强引擎。');
    if (w && w.code === 'audiveris-failed') return t('识谱增强引擎失败，已回退内置识谱。');
    if (w && w.code === 'page-failed') {
      // 引擎已把原因归类（fail），这里翻成「下一步怎么做」；拿不准就把原文附上
      const why = Array.isArray(w.reasons) && w.reasons.length ? '（' + String(w.reasons[0]).slice(0, 90) + '）' : '';
      const hint = ({
        lowres: t('分辨率不足：把「放大倍数」调到 4×，或换更高清的图。'),
        oom: t('内存不足（已自动降档重试）：仍失败就把放大倍数调小一档。'),
        timeout: t('识别超时：这一页太密，建议拆页或把放大倍数调小。'),
        'no-staves': t('没找到五线谱：确认这一页是谱面，而不是封面或纯文字页。'),
        'beam-guess': t('符杠厚度估算不可靠：常见于符杠很少的页，可试「加粗谱线」。'),
        export: t('识别完成但导出失败：多为分辨率或内存问题，已自动降档重试过。'),
      } as any)[w.fail] || '';
      return t('第 ') + w.page + t(' 页识别失败，已跳过') + (hint ? '：' + hint : why) + '。';
    }
    if (w && w.code === 'page-partial') return t('只成功了 ') + w.ok + '/' + w.total + t(' 页，其余页没有解析出音符。');
    if (w && w.code === 'page-unreadable') return t('第 ') + w.page + t(' 页的 MusicXML 解析失败，已跳过。');
    if (w && w.code === 'no-ocr-lang') return t('没装 OCR 语言包：乐器名、速度记号、和弦名都读不出来（声部只能叫「声部 N」）。可在「资源中心 → 识谱引擎」装英语包，约 23 MB。');
    if (w && w.code === 'raw-timing') return t('时值未做网格对齐：识谱抖动大时可以打开「量化」。');
    if (w && w.code === 'postprocess-failed') return t('后处理（量化/去重）失败，已按原始时值输出。');
    return String((w && w.code) || w || '');
  });
});
const noteTotal = computed(() => (info.value && (info.value.notes || info.value.noteCount)) || 0);
/** 后处理明细（量化/去重/丢短音），让「参数真的生效了」看得见。 */
const ppStats = computed(() => (info.value && info.value.stats) || null);
/** 体检项 → 人话（M2-4：结构问题要一眼看得见，错几个音是小事、丢小节是大事）。 */
function issueText(x: any) {
  if (!x) return '';
  if (x.code === 'empty-page') return t('这一页没识别到音符');
  if (x.code === 'bar-count-mismatch') return t('各声部小节数不一致（') + x.min + '~' + x.max + t(' 小节）');
  if (x.code === 'neg-duration') return t('有非正时值的音符 ') + x.n + t(' 个');
  if (x.code === 'long-hold') return t('超长音 ') + x.n + t(' 个（可能是连音线没闭合）');
  if (x.code === 'same-pitch-dup') return t('同刻同音重复 ') + x.n + t(' 处');
  return String(x.code);
}
/** 逐页：小节数 + 音符数 + 放大倍数 + 体检结论（哪页出问题一眼看得出）。 */
const pageRows = computed(() => {
  const r = info.value || {};
  const per = r.notesPerPage || [];
  const scales = r.scales || [];
  const checks = r.pageChecks || [];
  return per.map((n: number, i: number) => {
    const c = checks[i] || {};
    return {
      page: c.page || i + 1, system: c.system || 0, notes: n, scale: scales[i] || 0,
      bars: c.bars || 0, issues: ((c.issues || []) as any[]).map((x) => issueText(x)),
    };
  });
});
const durSec = computed(() => {
  const ms = (info.value && info.value.durationMs) || 0;
  return ms ? (ms / 1000).toFixed(1) + 's' : '—';
});

/** §6.4 校对：把原谱页图交给编辑页当半透明底图，并把这个 MIDI 载入工作台。
 *  交接走 window.__fufumidiUnderlay（一次性），编辑页在 onMounted/onActivated 里取走。 */
async function proofreadInWorkbench() {
  if (!midiBytes.value || !srcName.value) { app.toast(t('请先转换出一份 MIDI'), 'warn'); return; }
  const page = pages.value[ovIndex.value] || pages.value[0] || overlays.value[ovIndex.value] || overlays.value[0] || '';
  if (!page) { app.toast(t('这次没留下页图：请用图片或 PDF 转换后再校对'), 'warn'); return; }
  (window as any).__fufumidiUnderlay = page;
  try {
    await app.importFiles([{ name: srcName.value.replace(/\.[^.]+$/, '') + '.mid', bytes: midiBytes.value }]);
  } catch (e: any) { app.toast(t('导入失败：') + String((e && e.message) || e), 'warn'); return; }
  app.setView('edit');
  app.toast(t('已把谱面页图垫到工作台底图'), 'ok');
}

async function importToLibrary() {
  if (!midiBytes.value || !srcName.value) return;
  try {
    await app.importFiles([{ name: srcName.value.replace(/\.[^.]+$/, '') + '.mid', bytes: midiBytes.value }]);
    app.toast(t('已导入曲库'), 'ok');
  } catch (e: any) { app.toast(t('导入失败：') + String((e && e.message) || e), 'warn'); }
}

/** 一键「以总谱查看」：把刚转出来的 MIDI 存进曲库并切到乐谱页的总谱模式。
 *  交接走 window.__fufumidiScoreMode（一次性），乐谱页激活时取走 —— 与页图底图同一套做法。 */
async function openAsFullScore() {
  if (!midiBytes.value || !srcName.value) { app.toast(t('请先转换出一份 MIDI'), 'warn'); return; }
  (window as any).__fufumidiScoreMode = 'score';
  try {
    await app.importFiles([{ name: srcName.value.replace(/.[^.]+$/, '') + '.mid', bytes: midiBytes.value }]);
  } catch (e: any) { app.toast(t('导入失败：') + String((e && e.message) || e), 'warn'); return; }
  app.setView('score');
  app.toast(t('已按总谱打开'), 'ok');
}

async function saveAs() {
  if (!midiBytes.value || !srcName.value) return;
  try {
    const r = await bridge().saveBinary({
      name: srcName.value.replace(/\.[^.]+$/, '') + '.mid',
      data: midiBytes.value,
      filters: [{ name: 'MIDI', extensions: ['mid'] }],
    });
    if (r && r.ok) app.toast(t('已保存到：') + r.path, 'ok');
    else if (!(r && r.canceled)) app.toast(t('保存失败'), 'warn');
  } catch (e: any) { app.toast(t('保存失败') + '：' + String((e && e.message) || e), 'warn'); }
}

// Take every one-shot handoff on activation, even during recognition. Keep
// file groups intact and unproxied for IPC. Never replace a just-finished
// result before the user has had a chance to save it.
type IncomingScore={id:number,files:{path:string,name:string}[]};
const incoming=shallowRef<IncomingScore[]>([]);
const openingIncoming=ref(0);
let incomingId=0;
function removeIncoming(item:IncomingScore){
  incoming.value=incoming.value.filter(value=>value!==item);
}
async function openIncoming(item:IncomingScore){
  if(busy.value||openingIncoming.value||disposed||!incoming.value.includes(item))return;
  openingIncoming.value=item.id;
  try{
    if(await convert(item.files))removeIncoming(item);
  }finally{openingIncoming.value=0;}
}
let firstActivation = true;
onActivated(() => {
  if (!firstActivation) {
    void refreshOmrComponents();
    void refreshNotelia();
  }
  firstActivation = false;
  const batch = takeConversion('score');
  if(!Array.isArray(batch)||!batch.length)return;
  if(busy.value||incoming.value.length){
    incoming.value=[...incoming.value,{id:++incomingId,files:batch}];
  }else void convert(batch);
});
onMounted(() => {
  const b = bridge();
  refreshOmr();
  void refreshNotelia();
  loadOcrLangs();
  if (b && b.omrEngine && typeof b.omrEngine.onProgress === 'function') {
    offOmr = b.omrEngine.onProgress((p: any) => { if (p && p.text) omrText.value = String(p.text) + (p.percent ? ' ' + p.percent + '%' : ''); });
  }
  if (b && typeof b.onScoreProgress === 'function') {
    offProgress = b.onScoreProgress((p: any) => {
      if (!p || sheetInputs.value.length) return;
      if (typeof p.percent === 'number') progress.value = 55 + Math.round(p.percent * 0.3);
      if (p.text) progressText.value = String(p.text);
    });
  }
});
onBeforeUnmount(() => {
  disposed=true;
  if(direct.current){direct.stop();cancelDirect(direct.current);}
  if (offProgress) offProgress();
  if (offOmr) offOmr();
  for (const u of overlayUrls) URL.revokeObjectURL(u);
});
</script>

<template>
  <div class="page sc-wrap">
    <CreationHeading tab="score" :detail="t(curModel.name) + ' · MIDI / MusicXML'">
      <template #picker>
        <select class="select-input sc-quick-model" :aria-label="t('识别模型')" v-model="model" :disabled="busy">
          <option v-for="m in MODELS" :key="m.id" :value="m.id">{{ t(m.name) }}</option>
        </select>
      </template>
      <span v-if="omrBusy" class="tag" role="status">{{ omrText }}</span>
      <span v-else class="tag sc-hint">{{ t('多选 / 拖拽 / PDF 按页识别') }}</span>
    </CreationHeading>

    <div class="sc-row" v-if="directResults.length>1">
      <select class="select" :aria-label="t('识谱')" :value="directIndex" :disabled="busy" @change="applyResult(directResults[Number(($event.target as HTMLSelectElement).value)])">
        <option v-for="(row,i) in directResults" :key="i" :value="i">{{ row.fileName }} · {{ row.info.notes }}</option>
      </select>
      <button class="btn sm" :disabled="busy" @click="app.importFiles(directResults.map(o=>({name:o.name||o.fileName, bytes:o.bytes})))">{{ t('全部导入') }}</button>
    </div>
    <div class="sc-grid">
    <div class="sc-col">
    <div class="card sc-card sc-in" :class="{ 'sc-drop-on': dropOn }"
         @dragenter.prevent.stop="dragFiles" @dragover.prevent.stop="dragFiles"
         @dragleave.stop="dragOut" @drop.prevent.stop="onDrop">
      <section v-if="incoming.length" class="sc-incoming" data-score-incoming :aria-label="t('来自格式转换的待识别文件')">
        <strong role="status">{{t('来自格式转换的待识别文件')}} · {{incoming.length}}</strong>
        <span v-if="midiBytes" class="sc-hint">{{t('打开新谱面前，请先保存当前结果。')}}</span>
        <div v-for="item in incoming" :key="item.id" class="sc-row">
          <span class="sc-incoming-name" :title="item.files[0]?.path">{{item.files[0]?.name}}</span>
          <span v-if="item.files.length>1">× {{item.files.length}}</span>
          <button class="btn sm" :disabled="busy" :aria-label="t('打开')+' · '+item.files[0]?.name" @click="openIncoming(item)">{{t('打开')}}</button>
          <button class="btn sm ghost" :disabled="openingIncoming===item.id" :aria-label="t('取消排队')+' · '+item.files[0]?.name" @click="removeIncoming(item)">{{t('取消排队')}}</button>
        </div>
      </section>
      <button v-if="!files.length&&!direct.rows.length" type="button" class="sc-dropzone" :disabled="busy" :class="{ over: dropOn }" @click="pick">
        <span class="sc-dz-ic"><Icon name="scan" :size="26" /></span>
        <span class="sc-dz-tx">
          <b>{{ dropOn ? t('释放以导入') : t('拖入谱面 / 点击选择') }}</b>
          <span>{{ t('PNG · JPG · PDF · MusicXML / MXL · MIDI · 支持多选') }}</span>
        </span>
      </button>
      <div class="sc-row">
        <button class="btn primary sc-main" :disabled="busy" @click="pick">
          <Icon name="import" :size="14" />
          <span>{{ busy ? progressText || t('转换中…') : t('选择谱面文件…') }}</span>
        </button>
        <template v-if="directKind">
          <input ref="addInput" type="file" hidden multiple :accept="directKind==='score'?'.musicxml,.xml,.mxl':'.mid,.midi'" @change="addFiles">
          <button type="button" class="btn sm" data-score-append :disabled="!canAppend" @click="addInput?.click()">
            {{t('添加文件')}} · {{directKind==='score'?'MusicXML / MXL':'MIDI'}}
          </button>
        </template>
        <button v-if="busy" class="btn sc-cancel" :disabled="canceling" :aria-label="t('取消')+' · '+t('队列')" :title="t('取消这次识别')" @click="cancelRun">
          <Icon name="close" :size="13" /> {{ canceling ? t('正在取消…') : t('取消') }}
        </button>
        <span v-if="model === 'notelia' && !noteliaReady" class="tag warn-tag">NOTELIA · {{ t('未安装') }}</span>
      </div>
      <div class="sc-prog" v-if="busy" role="progressbar" :aria-label="progressText||t('转换中…')" :aria-valuenow="Math.round(progress)">
        <div class="sc-prog-bar" :style="{ transform: 'scaleX(' + ((Math.max(4, progress)) / 100) + ')' }"></div>
      </div>
      <ScoreTaskQueue v-if="direct.rows.length>1||direct.rows.length===1&&direct.rows[0].status!=='done'"
        :queue="direct" :name="directName" :busy="busy" :progress="direct.current?progress:0"
        @select="applyResult($event.result)" @skip="direct.skip" @cancel="cancelDirect" @retry="retryDirect"
        @invalid="app.toast($event,'warn')"/>
      <TransitionGroup v-if="files.length&&(direct.rows.length<2||sheetInputs.length)" name="sc-file" tag="ul" class="sc-files">
        <li v-for="(f, i) in files" :key="f + i">
          <Icon name="score" :size="11" /> <span>{{ f }}</span>
        </li>
      </TransitionGroup>
      <ScorePageDesk v-if="sheetInputs.length" ref="desk" :inert="!!direct.current" :blocked="model === 'notelia' && !noteliaReady" :inputs="sheetInputs" :options="baseOpts" :name="srcName"
        @busy="sheetActivity" @progress="sheetProgress" @result="sheetResult" @reset="resetSheets" @focus="ovIndex = Math.max(0,$event)"/>
    </div>

    <div v-if="err" class="sc-err sc-in" role="alert"><Icon name="warn" :size="14" /> {{ err }}</div>

    <!-- ★ 识别参数（用户：「识别参数模块应该放到第一张图片的两个模块之间」）：
         原先在右栏，调参时看不到结果；现在夹在「导入」卡与「结果」卡之间，
         并摊成多列 —— 主栏比右栏宽得多，一列排十行会把结果卡挤出屏幕。 -->
      <div class="card sc-card sc-params">
      <div class="sc-side-head"><Icon name="sliders" :size="14" />{{ t('识别参数') }}
        <span class="tag">{{ t(curModel.name) }}</span>
      </div>
      <div class="sc-param-grid">
      <label class="sc-field">
        <span class="sc-field-nm">{{ t('拍号') }}</span>
        <select :value="beats === 'auto' ? 'auto' : beats + '/' + beatType" :disabled="busy"
          @change="setMeter(($event.target as HTMLSelectElement).value)">
          <option value="auto">{{ t('自动') }}</option>
          <option v-for="meter in ['2/2','2/4','3/4','4/4','5/4','3/8','6/8','9/8','12/8']" :key="meter" :value="meter">{{ meter }}</option>
        </select>
      </label>
      <label v-if="model === 'notelia'" class="sc-field">
        <span class="sc-field-nm">{{ t('谱行留白') }}</span>
        <input type="number" min="0.8" max="2.5" step="0.1" v-model.number="lineMargin" :disabled="busy" />
        <span class="sc-unit">×</span>
      </label>
      <label v-if="model === 'notelia'" class="sc-field">
        <span class="sc-field-nm">{{ t('移调') }}</span>
        <input type="number" min="-24" max="24" step="1" v-model.number="lineTranspose" :disabled="busy" />
        <span class="sc-unit">{{ t('半音') }}</span>
      </label>
      <label class="sc-field">
        <span class="sc-field-nm">{{ t('速度') }}</span>
        <select v-model="autoTempo" :disabled="busy">
          <option :value="true">{{ t('自动') }}</option>
          <option :value="false">{{ t('指定') }}</option>
        </select>
        <input v-if="!autoTempo" type="number" min="20" max="300" step="1" v-model.number="tempo" :disabled="busy || autoTempo" />
        <span v-if="!autoTempo" class="sc-unit">BPM</span>
      </label>
      <label v-if="model !== 'notelia'" class="sc-field">
        <span class="sc-field-nm">{{ t('放大倍数') }}</span>
        <select v-model="upscale" :disabled="busy">
          <option value="auto">{{ t('自动') }}</option>
          <option value="1">1×</option>
          <option value="2">2×</option>
          <option value="3">3×</option>
          <option value="4">4×</option>
        </select>
      </label>
      <label v-if="model !== 'notelia'" class="sc-field">
        <span class="sc-field-nm">{{ t('加粗谱线') }}</span>
        <select v-model="thicken" :disabled="busy">
          <option :value="false">{{ t('关') }}</option>
          <option :value="true">{{ t('开') }}</option>
        </select>
      </label>
      <label v-if="model !== 'notelia'" class="sc-field">
        <span class="sc-field-nm">{{ t('超分辨率') }}</span>
        <select v-model="sr" :disabled="busy">
          <option value="off">{{ t('关') }}</option>
          <option value="auto">{{ t('自动') }}</option>
          <option value="on">{{ t('强制') }}</option>
        </select>
      </label>
      <label class="sc-field">
        <span class="sc-field-nm">{{ t('影像预处理') }}</span>
        <select v-model="prep" :disabled="busy">
          <option value="off">{{ t('关') }}</option>
          <option value="auto">{{ t('自动') }}</option>
          <option value="scan">{{ t('强制') }}</option>
        </select>
      </label>
      <label class="sc-field">
        <span class="sc-field-nm">{{ t('量化网格') }}</span>
        <select v-model="quantize" :disabled="busy">
          <option value="off">{{ t('不对齐') }}</option>
          <option value="1/4">1/4</option>
          <option value="1/8">1/8</option>
          <option value="1/16">1/16</option>
          <option value="1/32">1/32</option>
        </select>
      </label>
      <label class="sc-field">
        <span class="sc-field-nm">{{ t('最短音符') }}</span>
        <select v-model.number="minNoteMs" :disabled="busy">
          <option :value="0">{{ t('不过滤') }}</option>
          <option :value="30">30 ms</option>
          <option :value="60">60 ms</option>
          <option :value="120">120 ms</option>
        </select>
      </label>
      <label class="sc-field">
        <span class="sc-field-nm">{{ t('去重') }}</span>
        <select v-model="dedupe" :disabled="busy">
          <option :value="true">{{ t('开') }}</option>
          <option :value="false">{{ t('关') }}</option>
        </select>
      </label>
      <div v-if="model !== 'notelia'" class="sc-field">
        <span class="sc-field-nm">{{ t('移调乐器') }}</span>
        <select v-model="sounding" :disabled="busy">
          <option :value="true">{{ t('实际音高') }}</option>
          <option :value="false">{{ t('记谱音高') }}</option>
        </select>
      </div>
      </div>
    </div>

    <div v-if="info" class="card sc-card sc-in">
      <div class="sc-stats">
        <span v-if="tracks.length"><b>{{ tracks.length }}</b>{{ t(' 个声部') }}</span>
        <span><b>{{ noteTotal }}</b>{{ t(' 个音符') }}</span>
        <span>{{ t('时长') }} <b>{{ durSec }}</b></span>
        <span v-if="info.backend || info.engine">{{ t('识别引擎') }} <b>{{ engineName }}</b></span>
        <span v-if="info.accidentals !== undefined">{{ t('变化音') }} <b>{{ info.accidentals }}</b></span>
        <span v-if="info.spacing">{{ t('谱线间距') }} <b>{{ info.spacing }}px</b></span>
        <span v-if="info.tempoChanges > 1" class="muted">{{ t('速度变化 ') }}{{ info.tempoChanges }}{{ t(' 次') }}</span>
        <span v-if="info.bpm" class="muted">{{ t('速度 ') }}<b>{{ Math.round(info.bpm) }}</b>
          <template v-if="info.bpmSource === 'metronome'"> {{ t('（谱面记号）') }}</template>
          <template v-else-if="info.bpmSource === 'metronome-unreadable'"> {{ t('（谱面记号没读准，可在右栏手填）') }}</template>
        </span>
        <span v-if="info.transposedTracks" class="muted">{{ t('移调校正 ') }}{{ info.transposedTracks }}{{ t(' 个声部') }}</span>
        <!-- 拍号是**推**出来的（Audiveris 不导出 <time>），要如实标注，别让用户以为是读出来的 -->
        <span v-if="info.timeSig" class="muted">{{ t('拍号 ') }}<b>{{ info.timeSig }}</b><template v-if="info.meterInferred"> {{ t('推断值') }}</template></span>
        <span v-if="Number(info.pageTotal) > 1" class="muted">{{ pagesSummary(info) }}{{ t(' 页') }}</span>
      </div>
      <div v-if="pageRows.length || ppStats || failedPages.length" class="sc-pages">
        <span v-for="r in pageRows" :key="r.page + '-' + r.system" class="sc-pg" :class="{ warn: r.issues.length }"
              :title="r.issues.join('；')">
          {{ t('第') }}{{ r.page }}{{ t('页') }}<template v-if="r.system">·{{ t('系统') }}{{ r.system }}</template>
          <template v-if="r.bars"> · {{ r.bars }}{{ t(' 小节') }}</template> · {{ r.notes }}{{ t(' 音') }}<template v-if="r.scale"> · {{ r.scale }}×</template>
          <Icon v-if="r.issues.length" name="warn" :size="11" />
        </span>
        <!-- ★ M2-4：没解析出音符的页 —— 点一下**只重跑这一页**（其余页用上次结果，整份重新合并） -->
        <button v-for="n in failedPages" :key="'retry' + n" type="button" class="sc-pg retry" :disabled="busy"
                :title="t('只重跑这一页：其余页沿用上次结果，不需要整批重来')" @click="retryPage(n)">
          <Icon name="refresh" :size="11" /> {{ t('第 ') }}{{ n }}{{ t(' 页重试') }}
        </button>
        <span v-if="ppStats && ppStats.dup" class="sc-pg dim">{{ t('去重 ') }}{{ ppStats.dup }}</span>
        <span v-if="ppStats && ppStats.quantized" class="sc-pg dim">{{ t('量化 ') }}{{ ppStats.quantized }}</span>
        <span v-if="ppStats && ppStats.short" class="sc-pg dim">{{ t('滤除过短 ') }}{{ ppStats.short }}</span>
      </div>
      <ul v-if="warnings.length" class="sc-warn">
        <li v-for="(w, i) in warnings" :key="i"><Icon name="warn" :size="12" /> {{ w }}</li>
      </ul>
      <div class="sc-preview"><canvas ref="previewEl"></canvas></div>
      <div class="sc-tracks">
        <span v-for="(tr, i) in trackChips" :key="i" class="sc-tr">
          {{ tr.name }} · {{ tr.n }}{{ t(' 音') }}
        </span>
      </div>

      <div v-if="overlays.length" class="sc-ov">
        <div class="sc-ov-head">
          <span>{{ t('识别对照图') }}</span>
          <span class="sc-ov-tabs" v-slide-tabs>
            <button v-for="(u, i) in overlays" :key="i" :class="{ on: i === ovIndex }" @click="ovIndex = i">{{ i + 1 }}</button>
          </span>
        </div>
        <div class="sc-ov-box">
          <img :src="overlays[ovIndex]" :key="ovIndex" class="sc-ov-img" alt="" />
        </div>
        <div class="sc-ov-legend">
          <span class="lg lg-note">{{ t('符头') }}</span>
          <span class="lg lg-acc">{{ t('变化音') }}</span>
          <span class="lg lg-bar">{{ t('小节线') }}</span>
        </div>
      </div>

      <div class="sc-actions">
        <button class="btn primary" @click="importToLibrary"><Icon name="import" :size="14" /> {{ t('导入曲库并打开') }}</button>
        <button class="btn" data-score-review :disabled="creation.busy" @click="reviewInProject"><Icon name="roll" :size="14"/>{{t('音符复核')}}</button>
        <button class="btn" data-guide="sc-proofread" :title="t('把原谱页图半透明垫到工作台的钢琴卷帘下，对着谱面逐音校对')" @click="proofreadInWorkbench">
          <Icon name="wallpaper" :size="14" /> {{ t('在工作台校对') }}
        </button>
        <button class="btn" data-guide="sc-fullscore" :title="t('把这份 MIDI 按总谱排版打开（每个声部一行谱表）')" @click="openAsFullScore">
          <Icon name="score" :size="14" /> {{ t('以总谱查看') }}
        </button>
        <button class="btn" @click="saveAs"><Icon name="save" :size="14" /> {{ t('另存为 MIDI…') }}</button>
      </div>
    </div>

    <div v-else class="card sc-card sc-empty sc-in">
      <div class="sc-side-head"><Icon name="score" :size="14" /> {{ t('谱面预设') }}</div>
      <div class="sc-presets">
        <button v-for="s in SCENES" :key="s.id" type="button" class="sc-preset"
          :title="t(s.desc)" :disabled="busy" @click="applyScene(s)">
          <span class="sc-preset-ic"><Icon :name="s.icon" :size="15" /></span>
          <span class="sc-preset-nm">{{ t(s.name) }}</span>
        </button>
      </div>
    </div>
    </div>

    <aside class="sc-side">
      <div class="card sc-side-card">
        <ModelCatalogLinks group="omr">
          <div class="sc-side-head"><Icon name="spark" :size="13" /> {{ t('识别模型') }}</div>
        </ModelCatalogLinks>
        <button v-for="m in MODELS" :key="m.id" type="button" class="sc-model"
                :class="{ on: model === m.id }" :disabled="busy" :title="t(m.sub)" :data-engine="m.id" :aria-pressed="model === m.id"
                @click="model = m.id">
          <span class="sc-model-nm">{{ t(m.name) }}</span>
          <span v-if="m.need" class="sc-model-tag" :class="{ warn: !!(omrEngine && !omrEngine.installed) }">
            {{ omrEngine && omrEngine.installed ? t('已安装') : t('未安装') }}
          </span>
          <span v-else-if="m.needHomr" class="sc-model-tag" :class="{ warn: !(homrEngine && homrEngine.ready) }">
            {{ (homrEngine && homrEngine.ready) ? t('已安装') : t('未安装') }}
          </span>
          <span v-else-if="m.id === 'notelia'" class="sc-model-tag" :class="{ warn: !noteliaReady }">
            {{ noteliaReady ? t('已安装') : t('未安装') }}
          </span>
          <span v-else-if="m.id === 'auto'" class="sc-model-tag">{{ t('推荐') }}</span>
        </button>
        <div v-if="model === 'notelia'" class="sc-notelia">
          <strong>{{ t('单声部 · 逐行识谱') }}</strong>
          <small>HM Soft · CC BY-NC 4.0 · {{ t('仅限非商业用途') }}</small>
          <button v-if="!noteliaReady&&!noteliaBusy" class="btn primary sm" @click="installNotelia">
            <Icon name="download" :size="13" /> {{ t('下载') }} NOTELIA
          </button>
          <button v-else-if="noteliaBusy" class="btn sm" @click="bridge().modelCancel('notelia')">{{ t('取消') }} · NOTELIA</button>
        </div>
        <button v-else-if="(model==='homr'&&!homrEngine?.ready)||(model==='audiveris'&&!omrEngine?.installed)"
          class="btn sm primary" :disabled="omrBusy" @click="installComponent(model)">
          <Icon name="download" :size="12" /> {{ t('下载') }} {{ t(curModel.name) }}
        </button>
      </div>

      <!-- ★ 组件状态提示（用户：「在变谱页添加提示，而不是资源中心」）：
           这四样都要单独装，且都不随安装包分发。缺哪项在这一页就说清楚，并给直达按钮。 -->
      <div class="card sc-side-card">
        <div class="sc-side-head">
          <Icon name="download" :size="13" /> {{ t('识谱组件') }}
          <span class="sc-cmp-tag" :class="{ warn: omrMissing > 0 }">
            {{ omrMissing ? t('缺 ') + omrMissing + t(' 项') : t('齐备') }}
          </span>
        </div>
        <div v-for="c in omrComponents" :key="c.id" class="sc-cmp">
          <Icon :name="c.on ? 'check' : 'plus'" :size="11" :class="c.on ? 'sc-cmp-ok' : 'sc-cmp-no'" />
          <span class="sc-cmp-nm">{{ c.name }}<small class="sc-cmp-size">{{ c.size }}</small></span>
          <button v-if="!c.on" class="btn sm" :disabled="omrBusy" @click="installComponent(c.id)"><Icon name="download" :size="11" /> {{ t('下载') }}</button>
        </div>
        <div v-if="omrText" class="sc-cmp-progress">{{ omrText }}</div>
        <div class="sc-cmp-actions">
          <button v-if="omrMissing" class="btn sm primary" :disabled="omrBusy" @click="installAllMissing">
            <Icon name="download" :size="12" /> {{ omrBusy ? t('安装中…') : t('一键安装缺失组件') }}
          </button>
        </div>
      </div>


    </aside>
    </div>
  </div>
</template>

<style scoped>
/* 与「转录」「转换」同一条规矩：外边距由全局 .page 给，这里只限宽 */
.sc-wrap { width: 100%; min-width: 0; box-sizing: border-box; container: score-page / inline-size; }
/* 两栏：左边导入 + 结果，右边模型 / 参数。
   原来这些控件全塞在一张卡里，页面下半截是一大片空白（用户：「太空旷」）。 */
.sc-grid { display: grid; grid-template-columns: minmax(0, 1fr) 282px; gap: var(--sp-4); align-items: start; }
.sc-col { min-width: 0; }
.sc-side { display: flex; flex-direction: column; gap: var(--sp-2); position: sticky; top: 10px; min-width: 0; }
.sc-side-card { padding: 12px 14px; margin-bottom: 0; gap: var(--sp-2); }
.sc-side-head { display: flex; align-items: center; gap: var(--sp-2); font-size: var(--fs-md); font-weight: 700; color: var(--ink); margin-bottom: 2px; }
.sc-side-hint { margin-top: 6px; font-size: var(--fs-sm); color: var(--stone); line-height: 1.55; }
/* 识别参数卡（主栏内）：摊成多列，字段之间只留 2px 行距 */
.sc-params { padding: 12px 14px; }
.sc-param-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(240px,100%), 1fr)); gap: 2px var(--sp-4); margin-top: 6px; }
.sc-param-grid .sc-field { margin-bottom: 0; }
.sc-param-note { grid-column: 1 / -1; }
/* 识谱组件状态行：左边一个对勾/加号，中间组件名，右边「已安装」或体积 */
.sc-cmp-tag { margin-left: auto; font-size: var(--fs-xs); font-weight: 600; color: var(--steel);
  background: var(--surface); border: 1px solid var(--hairline); border-radius: var(--r-pill); padding: 0 8px; }
.sc-cmp-tag.warn { color: var(--t-warn); border-color: color-mix(in srgb, var(--t-warn) 55%, var(--line));
  background: color-mix(in srgb, var(--t-warn) 12%, transparent); }
.sc-cmp { display: flex; align-items: center; gap: var(--sp-2); font-size: var(--fs-sm); padding: 2px 0; }
.sc-cmp-ok { color: var(--accent); flex: none; }
.sc-cmp-no { color: var(--t-warn); flex: none; }
.sc-cmp-nm { color: var(--ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sc-cmp-st { margin-left: auto; flex: none; font-size: var(--fs-xs); color: var(--accent); }
.sc-cmp-st.off { color: var(--stone); font-variant-numeric: tabular-nums; }
.sc-model { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 1px var(--sp-2); width: 100%; text-align: left;
  padding: 8px 10px; margin-bottom: 5px; border: 1px solid var(--border); border-radius: var(--r-md); background: var(--surface); cursor: pointer;
  transition: border-color var(--motion-fast) var(--ease-out), background var(--motion-fast) var(--ease-out), transform var(--motion-fast) var(--ease-out); }
.sc-model:hover { border-color: var(--border-strong); }
.sc-model.on { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 12%, transparent); box-shadow: 0 6px 16px rgba(10, 10, 10, 0.14); }
.sc-model-nm { grid-column: 1; font-size: var(--fs-md); font-weight: 600; color: var(--ink); }
.sc-model-tag { grid-column: 2; grid-row: 1; align-self: start; font-size: var(--fs-xs); color: var(--steel);
  background: var(--surface); border: 1px solid var(--hairline); border-radius: var(--r-pill); padding: 1px 9px; }
.sc-model-tag.warn { color: var(--t-warn); border-color: color-mix(in srgb, var(--t-warn) 45%, var(--line)); }
.sc-empty { display: flex; flex-direction: column; gap: var(--sp-3); }
.sc-presets { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--sp-3); }
.sc-preset { display: flex; flex-direction: column; gap: var(--sp-1); text-align: left; padding: 12px 13px 14px;
  border: 1.5px solid var(--border-strong); border-radius: var(--radius-md); background: var(--surface); cursor: pointer;
  box-shadow: 0 1px 2px rgba(10, 10, 10, 0.05), 0 4px 12px rgba(10, 10, 10, 0.06);
  transition: border-color var(--motion-fast) var(--ease-out), background-color var(--motion-fast) var(--ease-out),
    box-shadow var(--motion-fast) var(--ease-out), transform var(--motion-fast) var(--ease-out); }
.sc-preset:hover { border-color: var(--accent); transform: translateY(-1px);
  box-shadow: 0 2px 4px rgba(10, 10, 10, 0.06), 0 8px 20px rgba(10, 10, 10, 0.10); }
.sc-preset-ic { color: var(--accent); }
.sc-preset-nm { font-size: var(--fs-md); font-weight: 600; color: var(--ink); }
.sc-notelia { display: grid; gap: var(--sp-2); padding: var(--sp-2); background: var(--canvas); border-radius: var(--r-md); color: var(--ink); font-size: var(--fs-sm); }
.sc-notelia small { line-height: 1.5; color: var(--steel); }
.sc-model.on .sc-model-nm { color: var(--ink); font-weight: 700; }
.sc-preset { flex-direction: row; align-items: center; gap: var(--sp-2); padding: 10px; }
/* 壁纸打开时全局 .card 是 78% 白玻璃：这一页信息密度高，文字压到壁纸亮部会发花 ——
   单独提到 92%（玻璃感保留，可读性回来）。 */
.sc-wrap .card { background: color-mix(in srgb, var(--canvas) 92%, transparent); }
.sc-opts-line { display: flex; gap: var(--sp-4); flex-wrap: wrap; font-size: var(--fs-sm); color: var(--stone); }
.sc-opts-line b { margin-left: 5px; color: var(--ink); font-weight: 600; }
.sc-pages { display: flex; gap: var(--sp-2); flex-wrap: wrap; font-size: var(--fs-xs); color: var(--steel); }
.sc-pg { border: 1px solid var(--hairline); border-radius: var(--r-pill); padding: 1px 9px; background: var(--surface); }
/* 失败页的「重试该页」按钮：可点、悬停变强调色（与只读胶囊区分开） */
.sc-pg.retry { display: inline-flex; align-items: center; gap: var(--sp-1); cursor: pointer; font: inherit;
  border-color: color-mix(in srgb, var(--t-warn) 60%, var(--line)); color: var(--t-warn); font-size: var(--fs-xs); }
.sc-pg.retry:hover { border-color: var(--accent); color: var(--accent);
  background: color-mix(in srgb, var(--accent) 10%, transparent); }
.sc-pg.retry:disabled { opacity: .55; cursor: default; }
.sc-pg.dim { border-style: dashed; opacity: .85; }
/* 体检有问题的页：琥珀色边框 + 悬停看原因（M2-4） */
.sc-pg.warn { border-color: color-mix(in srgb, var(--t-warn) 55%, var(--line)); color: var(--t-warn); }
@container score-page (max-width: 639px) {
  .sc-grid { grid-template-columns: minmax(0, 1fr); }
  .sc-side { position: static; display: grid; grid-template-columns: repeat(auto-fit,minmax(min(260px,100%),1fr)); }
  .sc-params .sc-param-grid { grid-template-columns: repeat(auto-fit,minmax(min(218px,100%),1fr)); }
}
@container score-page (max-width: 555px) {
  .sc-presets { grid-template-columns: 1fr; }
  .sc-hint { display: none; }
}
/* 外观（白底 / hairline / 圆角 / 阴影）由全局 .card 提供，这里只补排布 */
.sc-card { display: flex; flex-direction: column; gap: var(--sp-3); margin-bottom: 14px; }
.sc-in { animation: scIn var(--motion-slow) var(--ease-out) both; }
@keyframes scIn { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
.sc-row { display: flex; align-items: center; gap: var(--sp-3); flex-wrap: wrap; }
.sc-incoming { display:grid; gap:var(--sp-2); padding-bottom:var(--sp-2); border-bottom:1px solid var(--hairline); }
.sc-incoming-name { flex:1 1 132px; min-width:0; white-space:nowrap; text-overflow:ellipsis; overflow:hidden; }
/* 与转录的 .tr-drop 同一套几何：1.5px 虚线 + 14 圆角 + 22 内边距 */
.sc-dropzone { width:100%; color:inherit; font:inherit; text-align:start; display: flex; align-items: center; gap: var(--sp-4); padding: 20px 22px; border: 1.5px dashed var(--border-strong);
  border-radius: var(--r-lg); background: var(--canvas); cursor: pointer;
  transition: border-color var(--motion-base) var(--ease-out), background var(--motion-base) var(--ease-out); }
.sc-dropzone:enabled:hover, .sc-dropzone.over { border-color: var(--accent); background: var(--surface-soft); }
.sc-dropzone:focus-visible { outline:2px solid var(--brand);outline-offset:2px; }
.sc-dropzone:disabled { opacity:.65;cursor:not-allowed; }
.sc-dz-ic { width: 46px; height: 46px; border-radius: var(--r-md); background: var(--surface); display: grid; place-items: center; color: var(--accent); flex: none; }
.sc-card.sc-drop-on { border-color: var(--accent); }
.sc-dz-tx { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.sc-dz-tx b { font-size: var(--fs-md); color: var(--ink); }
.sc-dz-tx span { font-size: var(--fs-sm); color: var(--stone); }
.sc-main { min-width: 168px; }
.sc-fmt { display: flex; gap: var(--sp-2); flex-wrap: wrap; }
.sc-chip { font-size: var(--fs-xs); color: var(--muted); border: 1px solid var(--line); border-radius: var(--r-pill); padding: 2px 9px; }
.sc-prog { height: 4px; border-radius: var(--r-sm); background: color-mix(in srgb, var(--hairline) 70%, transparent); overflow: hidden; }
.sc-prog-bar { height: 100%; border-radius: var(--r-sm); background: linear-gradient(90deg, var(--t-info), var(--data-6), var(--t-info)); background-size: 200% 100%; animation: scFlow 1.1s linear infinite; transition: transform var(--motion-base) var(--ease-out); }
@keyframes scFlow { from { background-position: 0 0; } to { background-position: 200% 0; } }
.sc-hint { font-size: var(--fs-sm); color: var(--stone); line-height: 1.6; }
/* 拖拽悬停：整卡描边亮起（时长/缓动跟全局一致：0.2~0.34s + var(--ease-out)） */
.sc-card.sc-drop-on { transition: border-color var(--motion-base) var(--ease-out); }
/* 文件列表：多选/拖拽进来的文件逐个滑入 */
.sc-files { list-style: none; margin: 10px 0 0; padding: 0; display: flex; flex-wrap: wrap; gap: var(--sp-2); }
.sc-files li { display: inline-flex; align-items: center; gap: var(--sp-1); max-width: 260px;
  padding: 2px 10px; border-radius: var(--r-pill); border: 1px solid var(--hairline); background: var(--surface);
  font-size: var(--fs-xs); color: var(--steel); }
.sc-files li span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sc-file-enter-active { transition: opacity var(--motion-base) var(--ease-out), transform var(--motion-base) var(--ease-out); }
.sc-file-leave-active { transition: opacity var(--motion-fast) var(--ease-out), transform var(--motion-fast) var(--ease-out); position: absolute; }
.sc-file-enter-from { opacity: 0; transform: translateY(-6px) scale(.96); }
.sc-file-leave-to { opacity: 0; transform: scale(.96); }
.sc-file-move { transition: transform var(--motion-base) var(--ease-out); }
.sc-engine { display: flex; align-items: center; gap: var(--sp-3); padding: 10px 12px;
  border: 1px solid color-mix(in srgb, var(--accent) 45%, var(--hairline)); border-radius: var(--r-md);
  background: linear-gradient(100deg, color-mix(in srgb, var(--accent) 10%, transparent), transparent 70%);
  animation: scIn var(--motion-slow) var(--ease-out) both; }
.sc-engine.on { border-color: var(--hairline); background: none; font-size: var(--fs-sm); color: var(--stone); }
.sc-engine-tx { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.sc-engine-tx b { font-size: var(--fs-md); color: var(--ink); }
.sc-engine-tx span { font-size: var(--fs-sm); color: var(--stone); line-height: 1.5; }
.sc-engine-prog { font-variant-numeric: tabular-nums; color: var(--t-info) !important; }
.sc-engine .btn { margin-left: auto; flex: none; }
.sc-field { display: flex; align-items: center; gap: var(--sp-2); margin-bottom: 4px; font-size: var(--fs-sm); color: var(--stone); }
.sc-field-nm { flex: 1; min-width: 0; }
.sc-field select, .sc-field input { background: var(--canvas); color: var(--ink); border: 1px solid var(--hairline); border-radius: var(--r-md); padding: 4px 8px; font-size: var(--fs-sm); }
.sc-field input { width: 72px; }
.sc-field { flex-wrap: wrap; }
.sc-field-nm { min-width: max-content; }
.sc-unit { opacity: 0.7; }
/* OCR 语言包状态：装了显示语言代码，没装标红提示去资源中心 */
.sc-ocr { font-size: var(--fs-sm); color: var(--success-text); font-variant-numeric: tabular-nums; }
.sc-ocr.off { color: var(--stone); }
.sc-err { display: flex; align-items: center; gap: var(--sp-2); padding: 10px 14px; border-radius: var(--r-md); background: color-mix(in srgb, var(--t-err) 14%, transparent); border: 1px solid color-mix(in srgb, var(--t-err) 40%, transparent); color: var(--t-err); font-size: var(--fs-md); margin-bottom: 12px; }
.sc-stats { display: flex; gap: var(--sp-4); flex-wrap: wrap; font-size: var(--fs-md); color: var(--stone); }
.sc-stats b { color: var(--ink); font-weight: 600; }
.sc-warn { margin: 10px 0 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: var(--sp-1); }
.sc-warn li { display: flex; align-items: flex-start; gap: var(--sp-2); font-size: var(--fs-sm); color: var(--t-warn); line-height: 1.5; }
.sc-preview { height: 190px; background: var(--surface); border: 1px solid var(--hairline); border-radius: var(--r-md); overflow: hidden; }
.sc-preview canvas { width: 100%; height: 100%; display: block; }
.sc-tracks { display: flex; gap: var(--sp-2); flex-wrap: wrap; font-size: var(--fs-sm); color: var(--steel); }
.sc-tr { border: 1px solid var(--hairline); border-radius: var(--r-pill); padding: 2px 10px; background: var(--surface); }
.sc-ov { margin-top: 14px; }
.sc-ov-head { display: flex; align-items: center; justify-content: space-between; font-size: var(--fs-md); font-weight: 700; color: var(--ink); }
.sc-ov-tabs { display: flex; gap: var(--sp-1); }
.sc-ov-tabs button { min-width: 24px; height: 22px; border-radius: var(--r-sm); border: 1px solid var(--line); background: var(--bg); color: var(--muted); font-size: var(--fs-sm); cursor: pointer; transition: background-color var(--motion-fast) var(--ease-out), border-color var(--motion-fast) var(--ease-out), color var(--motion-fast) var(--ease-out), box-shadow var(--motion-fast) var(--ease-out), transform var(--motion-fast) var(--ease-out), opacity var(--motion-fast) var(--ease-out); }
.sc-ov-tabs button.on { color: var(--on-accent); background: var(--t-info); border-color: var(--t-info); }
.sc-ov-box { margin-top: 8px; max-height: 460px; overflow: auto; border: 1px solid var(--hairline); border-radius: var(--r-md); background: var(--surface); }
.sc-ov-img { display: block; width: 100%; animation: scFade var(--motion-base) var(--ease-out) both; }
@keyframes scFade { from { opacity: 0; } to { opacity: 1; } }
.sc-ov-tabs button:hover { border-color: color-mix(in srgb, var(--t-info) 55%, var(--line)); color: var(--text); }
.sc-ov-legend { margin-top: 6px; display: flex; gap: var(--sp-4); font-size: var(--fs-xs); color: var(--muted); }
.lg::before { content: ''; display: inline-block; width: 10px; height: 10px; border-radius: var(--r-sm); margin-right: 5px; vertical-align: -1px; }
.lg-note::before { background: var(--t-err); }
.lg-acc::before { background: var(--t-ok); }
.lg-bar::before { background: var(--data-7); }
.sc-actions { display: flex; gap: var(--sp-3); flex-wrap: wrap; }
.sc-cmp-size { margin-left: 6px; color: var(--stone); font-size: var(--fs-xs); font-weight: 400; }
.sc-cmp .btn { margin-left: auto; flex: none; padding: 2px 8px; min-height: 22px; }
.sc-cmp-progress { margin: 6px 0 2px; color: var(--t-info); font-size: var(--fs-xs); }
.sc-cmp-actions { display: flex; gap: var(--sp-2); margin-top: 8px; }

.sc-quick-model { display:none; }
@container score-page (min-width:640px) and (max-width:900px) {
  .sc-grid { grid-template-columns:minmax(0,1fr) 230px; gap:var(--sp-2); }
  .sc-side { position:static; }
  .sc-side-card { padding:var(--sp-2); }
  .sc-param-grid { grid-template-columns:repeat(auto-fit,minmax(min(205px,100%),1fr)); }
  .sc-model { flex-wrap:wrap; row-gap:2px; padding-block:5px; }
  .sc-presets { grid-template-columns:repeat(auto-fit,minmax(min(160px,100%),1fr)); }
}
@container score-page (max-width:639px) {
  .sc-quick-model { display:block;max-width:min(56%, 220px); }
}
@media(max-width:1180px),(max-height:780px) {
  .page.sc-wrap { padding:var(--sp-2) var(--sp-3); }
  .sc-wrap .sc-card { margin-bottom:var(--sp-2); }
  .sc-wrap .sc-card { padding:var(--sp-2); gap:var(--sp-2); }
  .sc-wrap .sc-dropzone { padding:var(--sp-2); gap:var(--sp-2); }
  .sc-wrap .sc-side-head { margin-bottom:var(--sp-1); }
  .sc-wrap .sc-field { min-width:0; }
  .sc-wrap .sc-row { flex-wrap:wrap; }
  .sc-wrap .sc-model { padding-block:6px; }
}
</style>
