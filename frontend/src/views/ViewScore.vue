<script setup>
import { useUpdateGuard } from '../core/updateGuard';
import { focusMenuButton } from '../core/menu.js';
import { ref, reactive, computed, watch, onMounted, onBeforeUnmount, onActivated, onDeactivated, nextTick } from 'vue';
import ScorePositionInput from '../components/ScorePositionInput.vue';
import ExportCompatibility from '../components/ExportCompatibility.vue';
import ExportHistory from '../components/ExportHistory.vue';
import Icon from '../components/Icon.vue';
import { useAppStore, libraryAudioElement } from '../stores/app';
import { getPlayer } from '../audio.js';

const app = useAppStore();
const state = app;
import {useLinked} from '../core/media-library/linked.js';
const linked=useLinked('practice');
const currentSong = computed(() => linked.choice.value.midi || app.currentSong);
function seekScore(sec) {
  if(!linked.clock.value){app.seekSec(sec);return;}
  const target=linked.clock.value.map.midiToAudio(sec);
  if(target!==null){
    const loop=audioLoop.value;
    if(loop&&(target<loop.a||target>=loop.b))audioLoop.value=null;
    app.seekSec(target);
  }
  else app.toast(t('超出音频范围'),'warn');
}
const toast = (m, t) => app.toast(m, t);
const importFiles = (items) => app.importFiles(items);
const setView = (v) => app.setView(v);
import { t } from '../core/i18n.js';
import { esc, clamp } from '../core/util.js';
import { workbenchRange, setWorkbenchRange } from '../core/workbench_range.js';
import { trackColorOf } from '../core/palette.js';
import { drawPage, publishPages } from '../core/score-publish.js';
import { importScoreBytes, readScoreFile } from '../core/score-import.js';
import { detectSf, ABC_KEY_NAMES } from '../core/score.js';
import { splitPitchLabel } from '../core/piano-staff.js';
import { scoreMeasureMap } from '../core/measure_map.js';
import {createNotationSession, printDocument} from '../core/notation-session.js';
import {pageForBar} from '../core/notation-data.js';
import {scorePageCache} from '../core/score-lru.js';
import { createScoreViewport, pageInfo } from '../core/score-viewport.js';
import { scoreGestures, edgePosition, edgeIndex, linkedLoop, keyboardRange, clampZoom } from '../core/score-gestures.js';
import { openXmlBatch } from '../core/xml_batch_state.js';
import { recordExport } from '../core/export_history.js';

const mode = ref('staff');       // staff | score(总谱) | jianpu | guitar | bass
const modeLabel = computed(() => ({ staff: t('五线谱'), score: t('总谱'), jianpu: t('简谱'), guitar: t('吉他六线谱'), bass: t('贝斯四线谱') }[mode.value] || ''));
// 总谱模式与单轨五线谱共用同一个 Verovio 容器与刻版流程，差别只在喂哪份 MusicXML：
//   staff → songToMusicXMLTrack(当前轨)；score → buildFullScore(全曲所有声部，带谱表括号)
const isStaffLike = computed(() => mode.value === 'staff' || mode.value === 'score');
const fullScoreParts = computed(() => tracks.value.length);
/** 工具栏右侧状态：总谱模式报「声部数 / 小节数 / 拍号」，单轨模式报「轨名 / 拍号 / 调号 / 音符数」。 */
const defStatus = computed(() => {
  const s = song.value;
  if (!s) return t('未加载');
  const sig = currentBar.value.num + '/' + currentBar.value.den;
  if (mode.value === 'score') {
    return t('总谱') + ' · ' + fullScoreParts.value + t(' 个声部') + ' · ' + (s.bars || 0) + t(' 小节') + ' · ' + sig;
  }
  const tr = selTrack.value;
  const key = ABC_KEY_NAMES[clamp((s.keySig && s.keySig.sf != null) ? s.keySig.sf : trackFifths.value, -7, 7)] || 'C';
  return (tr ? (tr.name || t('音轨 ') + (trackSel.value + 1)) : '') + ' · ' + sig + ' · ' + key + ' · ' + (tr ? tr.notes.length : 0) + t(' 音符');
});
const track = ref(0);
const fontSz = ref(22);
const follow = ref(true);
const zoom = ref(0.55);
const opts = reactive({
  grid:false, multi:false, density:'normal', beams:true, chords:true, tidy:false, hideEmpty:true,
  paper:false, cursor:true,
  tuning:'standard', capo:0, position:'auto', fold:true, fixed:false, lyrics:true,
});
const focusReading = ref(false);
const notation = computed(() => ({ beams:opts.beams, chords:opts.chords, tidy:opts.tidy, hideEmpty:mode.value==='score' && opts.hideEmpty }));
const readingPrefs = computed(() => ({
  density:opts.density, fixed:opts.fixed, lyrics:opts.lyrics, tuning:opts.tuning,
  capo:opts.capo, position:opts.position, fold:opts.fold,
}));
const engravingPrefs = computed(() => [opts.density, opts.beams, opts.chords, opts.tidy, opts.hideEmpty,
  isStaffLike.value ? '' : JSON.stringify(readingPrefs.value)].join('/'));
const handMode = ref('auto');
const splitPitch = ref(null);
const studioRevision = ref(0);
const singlePart = computed(() => mode.value === 'staff' || (mode.value === 'score' && fullScoreParts.value === 1));
const readyHand=ref(null);
const trackFifths=computed(()=>selTrack.value?detectSf(selTrack.value.notes):0);
const handLayout = computed(() => {
  void studioRevision.value;
  if (!singlePart.value || !selTrack.value || selTrack.value.isDrum) return null;
  return readyHand.value || {mode:'single',staff:false};
});
function notationSettings(full=mode.value==='score',whole=false) {
  return {full,part:full&&fullScoreParts.value>1?-1:selTrackIdx.value,
    hand:whole&&['left','right'].includes(handMode.value)?'both':handMode.value,
    split:splitPitch.value,notation:{...notation.value},
    reading:isStaffLike.value?{}:{...readingPrefs.value},
    manual:isStaffLike.value?'':mode.value,multi:opts.multi,fontSize:fontSz.value};
}
const soloEmpty = computed(() => {
  const layout = handLayout.value;
  return layout && ['left', 'right'].includes(layout.mode) && !layout[layout.mode];
});
const handSuffix = computed(() => handLayout.value?.mode === 'left' ? '-LH' : handLayout.value?.mode === 'right' ? '-RH' : '');
const staffChoices = ['staff', 'score', 'jianpu', 'guitar', 'bass'];
const staffLabel = id => ({ staff: t('五线谱'), score: t('总谱'), jianpu: t('简谱'), guitar: t('吉他六线谱'), bass: t('贝斯四线谱') }[id]);
const showOpts = ref(false), showExport = ref(false);
const optionsButton = ref(null), exportButton = ref(null);
function closePanels(restore = false) {
  const trigger = showOpts.value ? optionsButton.value : showExport.value ? exportButton.value : null;
  showOpts.value = false;
  showExport.value = false;
  if (restore && trigger?.isConnected) trigger.focus({preventScroll:true});
}
function openPanel(event,kind) {
  const exportingPanel = kind === 'export';
  const panel = exportingPanel ? showExport : showOpts;
  if (event.defaultPrevented || event.isComposing || (exportingPanel && exporting.value)) return;
  const keyboard = event.type === 'keydown';
  if (keyboard) {
    if (!['ArrowDown','ArrowUp'].includes(event.key) || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    event.stopPropagation();
  } else if (panel.value) return closePanels(true);
  const root = event.currentTarget.parentElement;
  closePanels();
  panel.value = true;
  nextTick(() => {
    if (!panel.value || !root.isConnected) return;
    const items = root.querySelectorAll(exportingPanel ? '.score-output button:enabled' :
      '.score-options :is(input,select,button):enabled');
    const next = items[event.key === 'ArrowUp' ? items.length - 1 : 0];
    next?.focus({preventScroll:true});
    next?.scrollIntoView({block:'nearest',inline:'nearest'});
  });
}
function outsideScoreMenu(e) {
  if (!showOpts.value && !showExport.value) return;
  const trigger = showOpts.value ? optionsButton.value : exportButton.value;
  if (!trigger?.parentElement.contains(e.target)) closePanels();
}
function dismissScore(e) {
  if (e.defaultPrevented || e.isComposing || e.repeat) return;
  if (previewOpen.value) previewOpen.value = false;
  else if (splitOpen.value) splitOpen.value = false;
  else if (showOpts.value || showExport.value) closePanels(true);
  else if (gestures.active) gestures.cancel();
  else if (focusReading.value) toggleReading();
  else return;
  e.preventDefault();
  e.stopPropagation();
}
function setHandSplit(value) {
  splitPitch.value = value === '' ? null : Number(value);
  if (value !== '' && handMode.value === 'auto') handMode.value = 'both';
}
function selectHandMode(value) {
  handMode.value = value;
  if (value === 'auto') splitPitch.value = null;
}
function resetScoreZoom() {
  if (mode.value === 'score') setZoom(fitZoomForScore());
  else setZoom((scrollEl.value?.clientWidth || 1000) < 760 ? 0.45 : 0.55);
}
const status = ref('');

const scoreEl = ref(null);
const scrollEl = ref(null);
const exporting = ref(false);
const exportCancel = ref(null), previewCancel = ref(null);
let returnAfterExport;
watch(exporting,busy => {
  const doc = exportButton.value?.ownerDocument;
  const active = doc?.activeElement;
  if (!active) return;
  const cancel = previewOpen.value ? previewCancel : exportCancel;
  // Disable the initiating action but keep the keyboard on a usable control.
  // Never pull focus away from another control chosen during the export.
  if (busy) {
    if (!active.hasAttribute('data-score-export')) return;
    returnAfterExport = active;
  } else if (active !== cancel.value) {
    returnAfterExport = null;
    return;
  }
  const origin = returnAfterExport;
  if (!busy) returnAfterExport = null;
  nextTick(() => {
    const next = busy ? cancel.value : origin;
    if (!next?.isConnected || next.disabled || (doc.activeElement !== active && doc.activeElement !== doc.body)) return;
    next.focus({preventScroll:true});
  });
});
useUpdateGuard(() => exporting.value ? 'WORK_ACTIVE' : null);
function rememberExport(kind, name, path = '') {
  recordExport({ kind, name, path });
}
const midiBusy = ref(false);
const xmlProgress = ref(0);
let xmlImport;
function cancelXml() { xmlImport?.abort(); }

const previewOpen = ref(false);
const previewBusy = ref(false);
const previewPages = ref([]);
const previewIdx = ref(0);
const previewFitPage = ref(false);
const previewDialog = ref(null), splitDialog = ref(null);
const splitOpen = ref(false);
const splitContent = ref(null);
const splitPage = ref(0);
let previewEpoch=0;
const previewWindow=computed(()=>{
  const end=previewPages.value.length;
  const start=Math.max(0,Math.min(end-7,previewIdx.value-3));
  return Array.from({length:Math.min(end,7)},(_,k)=>k+start);
});
function clearPreview() {
  previewEpoch++;
  for(const key of Object.keys(previewPages.value)){
    const url=previewPages.value[key];
    if(url)URL.revokeObjectURL(url);
  }
  previewPages.value = [];
  previewSource = null;
}
watch(previewOpen, open => { if (!open) clearPreview(); });

let engraver = null, viewport = null;
let layoutEpoch = 0, scrollFrame = 0;
let lastNotation=null, resizeDelay=0, laidOutZoom=0;
let measureAnchor = null, readingAnchor = 0;
let tune = null;
let measureFlow = [];
let lastLine = null, lastTick = -1;
const paged = ref(false), page = ref(0), pageCount = ref(0);
let lastStaffKey = '';   // 最近一次五线谱刻版的条件指纹（自验证复用：指纹+谱面实况一致才跳过重刻）
let activationTimer = 0;     // 激活后延迟重刻定时器（避开切页 enter 过渡，防卡顿）
let engraving = false;       // Verovio 刻版进行中（异步全程，含 timemap 构建）
let engraveDirty = false;    // 刻版期间条件又变了 → 完成后重调度一次
let playingSet = new Set(); // 当前高亮的 SVG 元素
let resizeObserver = null;   // 滚动容器宽度监听（折叠侧栏等布局变化触发重排）
let _scoreRO = null;         // 关闭/复用辅助句柄

const song = computed(() => linked.clock.value?.song || (app.isAudio ? null : currentSong.value?.song) || null);
const meters = computed(() => {
  void studioRevision.value;
  return scoreMeasureMap(song.value);
});
const currentBar = computed(() => {
  const map = meters.value;
  return map.at(Math.min(map.count-1, map.indexAt((song.value?.secToTick(linked.clock.value ? linked.clock.value.map.audioToMidi(state.curSec)??0 : state.curSec) || 0) + 1e-7)));
});
function goToBar(number) {
  if (!song.value || !Number.isFinite(number)) return;
  const bar = meters.value.at(clamp(Math.round(number)-1, 0, meters.value.count-1));
  seekScore(midiToSec(song.value, bar.start));
  lastTick = -1;
  tickFollow(true);
}
const shared = computed(() => workbenchRange(song.value));
// Practice on a linked recording owns no synthesizer. The bounds are in
// real media seconds, derived once from the confirmed MIDI mapping.
const audioLoop=ref(null);
const practicing=computed(()=>app.isAudio?audioLoop.value:app.practice);
const edgePreview=ref(null),edgeHandles=ref([]),moving=ref(false);
const scoreRange=computed(()=>edgePreview.value||shared.value||
  (app.isAudio?audioLoop.value:workbenchRange(song.value,app.practice)));
function startLoop(from,to){
  if(!app.isAudio)return app.setPracticeLoop(from,to);
  const clock=linked.clock.value;
  if(!clock||clock.record.audioId!==app.currentId||!libraryAudioElement())return false;
  const range=linkedLoop(clock.song,clock.map,from,to);
  if(!range)return false;
  audioLoop.value=range;
  app.seekSec(range.a);
  return true;
}
function clearLoop(){
  if(app.isAudio)audioLoop.value=null;
  else app.clearPracticeLoop();
}
function followAudioLoop(){
  const range=audioLoop.value;
  if(!range||!app.isAudio||!state.playing||linked.clock.value?.record.audioId!==app.currentId)return;
  const el=libraryAudioElement();
  if(!el||el.seeking||el.paused)return;
  if(el.currentTime>=range.b||el.currentTime<range.a-.01)app.seekSec(range.a);
}
watch([()=>app.currentId,linked.clock],()=>{audioLoop.value=null;});
function loopWarning(){
  toast(app.isAudio?t('请检查联动范围及最短时长 0.1 秒'):t('练习区间至少需要 0.1 秒'),'warn');
}
function selectBar() {
  const bar = currentBar.value;
  setWorkbenchRange(song.value, { from: bar.start, to: bar.end });
}
function loopSelection() {
  const range = shared.value;
  if (!range) return;
  if (!startLoop(range.from, range.to)) return loopWarning();
  setWorkbenchRange(song.value, null);
}
const paletteRevision = ref(0);
function refreshColors() { paletteRevision.value++; }
const scoreColors = computed(() => {
  void paletteRevision.value;
  const s = song.value;
  return s ? s.tracks.map((tr, i) => trackColorOf(tr, i, { total:s.tracks.length, seed:s.name || currentSong.value?.name || '' })) : [];
});
function loopBar() {
  const bar = currentBar.value;
  if (startLoop(bar.start, bar.end)) setWorkbenchRange(song.value,null);
  else loopWarning();
}
function displayPage(index, end = index) {
  page.value = clamp(index, 0, Math.max(0, pageCount.value-1));
  viewport?.show(page.value, paged.value, Math.max(page.value,end));
  viewport?.select(scoreRange.value);
  queueHandles();
}
function browsePage(delta) {
  jumpPage(page.value+delta+1);
}
function jumpPage(n) {
  if(!Number.isFinite(n)||!pageCount.value)return;
  follow.value = false;
  displayPage(Math.round(n)-1);
  pendingFollow=-1;
  const sc=scrollEl.value,sheet=viewport.pages[page.value]?.sheet;
  sc.scrollTop=paged.value||!sheet?0:sc.scrollTop+sheet.getBoundingClientRect().top-sc.getBoundingClientRect().top-6;
  lastTick = -1;
  tickFollow();
}
function onScoreScroll() {
  if (scrollFrame || paged.value || !viewport || !tune) return;
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0;
    if (!viewport || !scrollEl.value || paged.value || !tune) return;
    const box = scrollEl.value.getBoundingClientRect();
    const start = viewport.pageAt(box.top + Math.min(70,box.height/4));
    if(pendingFollow===page.value&&!viewport.pages[page.value]?.sheet?.querySelector('.measure'))return;
    const end = viewport.pageAt(box.bottom);
    if (start !== page.value || end > start+1) {
      displayPage(start,end);
      viewport.mark(currentBar.value.index,lastTick);
    }
  });
}
watch(scoreRange,range=>{viewport?.select(range);queueHandles();});
watch(paged, () => {
  displayPage(page.value);
  if (follow.value) tickFollow(true);
  else if (scrollEl.value && viewport) {
    const sc = scrollEl.value;
    const sheet = viewport.pages[page.value]?.sheet;
    sc.scrollTop = paged.value || !sheet ? 0 : sc.scrollTop + sheet.getBoundingClientRect().top - sc.getBoundingClientRect().top;
  }
});
watch(follow, on => { if (on) tickFollow(true); });
let handleFrame=0,zoomAnchor=null,zoomTimer=0,wheelZoom=null;
function queueHandles(){
  if(handleFrame)return;
  handleFrame=requestAnimationFrame(()=>{
    handleFrame=0;
    const sc=scrollEl.value,range=scoreRange.value,edges=[];
    if(sc?.isConnected&&range&&viewport){
      const r=sc.getBoundingClientRect();
      for(const edge of ['from','to']){
        const i=edgeIndex(meters.value,range[edge],edge);
        const hit=viewport.box(i);
        if(!hit)continue;
        // Controls live outside the engraved SVG, so exports remain clean.
        const x=edgePosition(hit,range[edge])-r.left-sc.clientLeft+sc.scrollLeft;
        const y=hit.rect.top-r.top-sc.clientTop+sc.scrollTop;
        const top=Math.max(0,y-9);
        const bottom=Math.min(sc.scrollHeight,Math.max(top+24,y+hit.rect.height+9));
        const left=clamp(x,12,Math.max(12,sc.clientWidth-12));
        edges.push({edge,tick:range[edge],bar:i+1,style:{left:left+'px',top:top+'px',height:(bottom-top)+'px'}});
      }
    }
    edgeHandles.value=edges;
  });
}
function commitRange(next,active){
  edgePreview.value=null;
  const prev=scoreRange.value;
  if(!next||!prev||next.from===prev.from&&next.to===prev.to)return;
  if(active){
    if(!startLoop(next.from,next.to))loopWarning();
  }else setWorkbenchRange(song.value,next);
}
function edgeKey(e,edge){
  const range=keyboardRange(scoreRange.value,edge,meters.value,song.value,e.key,e);
  if(!range)return;
  e.stopPropagation();e.preventDefault();
  if(!gestures.active)commitRange(range,!shared.value&&!!practicing.value);
}
function anchorAt(x,y){
  const hit=viewport?.barAt(x,y),sc=scrollEl.value;
  if(!hit||!sc)return null;
  const box=sc.getBoundingClientRect(),r=hit.rect;
  return {index:hit.index,fx:clamp((x-r.left)/r.width,0,1),fy:clamp((y-r.top)/r.height,0,1),
    x:x-box.left,y:y-box.top};
}
function anchoredZoom(value,anchor,dx=0,dy=0){
  const next=clampZoom(value);
  if(next===zoom.value)return;
  follow.value=false;
  zoomAnchor=anchor&&{...anchor,x:anchor.x+dx,y:anchor.y+dy};
  setZoom(next);
}
function stopZoom(){
  clearTimeout(zoomTimer);
  wheelZoom=null;
}
const gestures=scoreGestures({
  reading:()=>focusReading.value,score:()=>scoreEl.value,viewport:()=>viewport,
  song:()=>song.value,map:()=>meters.value,range:()=>scoreRange.value,looping:()=>!shared.value&&!!practicing.value,
  follow:()=>follow.value,setFollow:on=>{follow.value=on;},moving:on=>{moving.value=on;},
  level:()=>zoom.value,anchor:anchorAt,zoom:anchoredZoom,
  preview:range=>{edgePreview.value=range;},
  finish:(accept,active)=>commitRange(accept?edgePreview.value:null,active)
});
function stopGestures(){
  gestures.cancel();stopZoom();zoomAnchor=null;edgePreview.value=null;
  cancelAnimationFrame(handleFrame);handleFrame=0;edgeHandles.value=[];
}
watch([song,mode,track,paged,focusReading],()=>{stopGestures();measureAnchor=null;queueHandles();});
const allTracks = computed(() => {
  void studioRevision.value;
  return song.value?.tracks?.slice() || [];
});
// 乐谱只显示有音符的轨道，空轨道（如轨道1）自动隐藏
const tracks = computed(() => allTracks.value
  .map((tr, idx) => ({ tr, idx, name: tr.name, notes: tr.notes, noteCount: tr.notes.length }))
  .filter(x => x.notes && x.notes.length));

const trackSel = computed({
  get: () => mode.value === 'score' && singlePart.value ? 0
    : clamp(track.value, 0, Math.max(0, tracks.value.length - 1)),
  set: v => { track.value = parseInt(v, 10) || 0; },
});
const selTrack = computed(() => tracks.value[trackSel.value]?.tr || null);
const selTrackIdx = computed(() => tracks.value[trackSel.value]?.idx ?? 0);

/* ---------------- 状态 ---------------- */
// 乐谱只有一个渲染器：Verovio（见下方 loadVerovio / renderStaff）。
// 这里原来还挂着 abcjs 的加载函数，但它没有任何调用点，abcjs 也已从 vendor 删除 ——
// 保留一个永远不会被调用的「备用渲染器」只会让人以为有第二条路径。
function setStatus(x) { status.value = x; }
function cssVar(name, fb) {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fb;
  } catch (e) { return fb; }
}

function midiToSec(s, tick) {
  return s.baseSec ? s.baseSec(tick) : (tick / Math.max(1, s.tpb)) * (60000 / (s.initialBpm || 120)) / 1000;
}

/* ---------------- 五线谱（Verovio / v2.1 乐谱引擎） ---------------- */
let pendingFollow=-1;
function clearView(){
  pendingFollow=-1;
  viewport=null;tune=null;measureFlow=[];lastNotation=null;
  playingSet.clear();pageCount.value=page.value=0;
  lastLine=null;lastTick=-1;
}

async function renderStaff() {
  const el = scoreEl.value, s = song.value;
  const tr = selTrack.value;
  const sc = scrollEl.value;
  const isFull = mode.value === 'score';
  if (!el) return;
  const epoch = ++layoutEpoch;
  const started=performance.now();
  const key=renderKeyOf();
  edgeHandles.value=[];
  splitOpen.value=false;
  clearView();
  if (!s) focusReading.value = false;
  if (!s || (!isFull && (!tr || !tr.notes.length))) { el.innerHTML = '<div class="score-empty">' + esc(t('该轨道没有音符')) + '</div>'; setStatus(t('暂无数据')); return; }
  if (isFull && !fullScoreParts.value) { el.innerHTML = '<div class="score-empty">' + esc(t('没有可刻入总谱的声部')) + '</div>'; setStatus(t('暂无数据')); return; }
  if(!isStaffLike.value&&(opts.multi?tracks.value.every(x=>x.tr.isDrum):tr.isDrum)){
    el.style.cssText='';
    el.innerHTML='<div class="score-empty">'+esc(t(mode.value==='jianpu'?'鼓组轨道不适合简谱显示，请切换其它轨道':'鼓组轨道不适合弦乐 TAB，请切换其它轨道'))+'</div>';
    setStatus(t('暂无数据'));return;
  }
  setStatus(t('正在生成…'));
  const valid = () => epoch === layoutEpoch && el === scoreEl.value && el.isConnected
    && s === song.value && key === renderKeyOf();
  try {
    const vpW = sc ? sc.clientWidth : 900;
    const padL = sc ? (parseFloat(getComputedStyle(sc).paddingLeft) || 0) : 0;
    const padR = sc ? (parseFloat(getComputedStyle(sc).paddingRight) || 0) : 0;
    const pageW = Math.max(300, vpW - padL - padR - 8);
    const scalePct = Math.max(30, Math.round(100 * zoom.value));
    /* ★ Verovio 的 pageWidth 是**排版宽度（单位）**，输出 SVG 的像素宽 = pageWidth × scale/100。
       所以缩放到 45% 时必须把 pageWidth 放大回去，否则谱面只占容器的一半宽 ——
       实测那个状态下 Verovio 会因为"纸太窄"把行数翻好几倍（76 行 → 10 页），
       「预览总谱」直接变成一屏看两小节。 */
    const layoutW = Math.round(pageW * 100 / scalePct);
    const settings=notationSettings();
    const compact = opts.density === 'compact', loose = opts.density === 'loose';
    const options = {
      pageWidth: layoutW,
      pageHeight: Math.min(60000, Math.max(1100, Math.round(layoutW * Math.SQRT2), isFull ? fullScoreParts.value*230 : 0)),
      // ★ 下限从 100 放到 30：总谱一行有二十几行谱表，只能放大不能缩小的话
      //   一屏连三行谱表都看不全，「预览总谱」就无从谈起（实测就是这样）。
      scale: scalePct,
      adjustPageHeight: true,
      pageMarginLeft: 30, pageMarginRight: 20, pageMarginTop: 50, pageMarginBottom: 24,
      footer: 'none', header: 'none',
      spacingLinear: compact ? 0.23 : loose ? 0.36 : 0.29,
      spacingNonLinear: compact ? 0.52 : loose ? 0.68 : 0.6,
      // 总谱一行有十几到二十几行谱表：行距要留够，否则符头/连音线会黏在一起
      spacingStaff: (isFull ? 8 : 5) + (loose ? 3 : 0),
      spacingSystem: (isFull ? 6 : 4) + (loose ? 5 : 0),
      // 总谱不做垂直压缩（压缩会把小字号的乐器名与力度记号叠在一起）
      condense:isFull?'none':'auto',
    };
    const session=engraver??=createNotationSession();
    const info=await session.configure(s,settings,options);
    if(!valid())return;
    readyHand.value=info.layout;
    if(soloEmpty.value){
      el.style.cssText='';
      el.innerHTML='<div class="score-empty">'+esc(t('此手没有音符，请调整分界键或切换双手。'))+'</div>';
      setStatus(t('暂无数据'));
      return;
    }
    const {breaks}=info;
    const total=breaks.length-1;
    const cache=scorePageCache(session.page);
    const anchor=zoomAnchor;
    const target=clamp(anchor?.index??(follow.value?currentBar.value.index:readingAnchor),0,breaks[total]-1);
    const initial=pageForBar(breaks,target);
    setStatus(t('正在生成…')+' '+(initial+1)+' / '+total);
    let prime=await cache.read(initial,valid);
    if(!valid())return;
    const firstSize=pageInfo(prime.svg);
    const loadedAt=performance.now();
    const demand={
      breaks,width:pageW,scroll:sc,valid,read:cache.read,
      estimate:firstSize.height*Math.min(1,pageW/firstSize.width)+10,
      peek(i){return (i===initial&&prime)||cache.peek(i);},
      error(e,i){if(i===pendingFollow)pendingFollow=-1;setStatus(t('乐谱解析失败：')+(i+1)+' · '+String(e.message||e));},
      changed(i){
        if(i===page.value){
          setStatus(t('渲染完成'));
          lastTick=-1;
          tickFollow(pendingFollow===i);
          queueHandles();
        }
      },
      metrics(i,row){
        el.dataset.scoreLayout=JSON.stringify({page:i+1,pages:total,
          xml:Math.round(row.xmlMs),load:Math.round(row.loadMs),svg:Math.round(row.svgMs),
          cached:cache.size,bytes:cache.bytes});
      }
    };
    el.style.cssText='';
    el.style.width=pageW+'px';
    laidOutZoom=zoom.value;
    lastNotation={song:s,settings,options,signature:key};
    const next=createScoreViewport(el,meters.value,new Map(),total,s.tpb,demand);
    viewport=next;
    measureFlow=next.bars;
    pageCount.value=total;
    tune=next.visit;
    zoomAnchor=null;
    displayPage(initial);
    prime=null;
    const active=next.pages[initial].sheet;
    if(sc){
      sc.scrollTop=paged.value?0:sc.scrollTop+active.getBoundingClientRect().top-sc.getBoundingClientRect().top-6;
      sc.scrollLeft=0;
    }
    el.dataset.scoreFirst=JSON.stringify({pack:Math.round(info.packMs),data:info.transferBytes,
      compile:Math.round(info.compileMs),ready:Math.round(info.readyMs),svg:Math.round(loadedAt-started),
      interactive:Math.round(performance.now()-started)});
    const focused=anchor&&viewport.box(target)?.rect;
    if(focused&&sc){
      const box=sc.getBoundingClientRect();
      sc.scrollTop+=focused.top+focused.height*anchor.fy-box.top-anchor.y;
      sc.scrollLeft+=focused.left+focused.width*anchor.fx-box.left-anchor.x;
    }else if (!follow.value) {
      const line = measureFlow[target]?.line;
      if (line && sc) sc.scrollTop = Math.max(0,sc.scrollTop+line.getBoundingClientRect().top-sc.getBoundingClientRect().top-18);
    }
    lastTick = -1;
    tickFollow();
    setStatus(t('渲染完成'));
  } catch (e) {
    if (!valid()) { engraveDirty = !!scoreEl.value; return; }
    clearView();
    el.style.cssText='';
    el.innerHTML='<div class="score-empty">'+esc(t('乐谱解析失败：'))+esc(String(e.message||e))+'</div>';
    setStatus(t('生成失败'));
    engraver?.stop();
  }
}

/* ---------------- 渲染调度 ---------------- */
let renderRaf = 0;
let pendingWhileDeactivated = false; // 停用期间被搁置的渲染请求（激活时补渲染）
function scheduleRender() {
  if (renderRaf) return;
  // KeepAlive 停用中组件脱离 DOM，clientWidth 恒为 0——此刻刻版必按 300px 最小宽度雕刻，
  // 且回页后 ResizeObserver 因尺寸与上次记录一致不再触发，谱面会永久挤在左侧。留待激活时渲染。
  const sc = scrollEl.value;
  if (sc && !sc.isConnected) { pendingWhileDeactivated = true; return; }
  if(resizeDelay)return;
  // 五线谱刻版（Verovio loadData/renderToSVG）是重主线程操作。条件未变（同曲/同轨/
  // 同缩放/同网格/同宽）且谱面已在 DOM 时直接复用 KeepAlive 缓存，切页零重刻零卡顿。
  {
    const key = renderKeyOf();
    const el = scoreEl.value;
    const hasSvg = !!(el && el.isConnected && el.querySelector('svg'));
    // 自验证复用：指纹（曲/轨/缩放/网格/宽）与上次刻版一致且谱面实存 → 跳过重刻。
    // 不依赖失效标记（任何真实变化都会改变指纹，虚假失效无法击穿）
    const willSkip = lastStaffKey !== '' && key === lastStaffKey && hasSvg && tune;
    if (willSkip) return;
    if (engraving) {
      if (lastStaffKey !== key) { engraveDirty = true; engraver?.stop(); }
      return;
    } // 刻版进行中：完成后按脏标记重调度
    lastStaffKey = key;
  }
  // 播放中先扩预排窗口防断流
  try { const p = getPlayer(); if (p && p.playing) p.bumpAhead(2.5, 8000); } catch (e) {}
  renderRaf = requestAnimationFrame(() => { renderRaf = 0; doRender(); });
}
// 五线谱刻版条件指纹：任一变化才需要重刻。宽度按 48px 桶取整——滚动条出现/消失
// 等造成的 ≤10px 抖动不触发重刻；真实布局变化（拖侧栏/缩放窗口）仍跨桶重刻
function renderKeyOf() {
  const sc = scrollEl.value;
  const s = song.value;
  const tr = selTrack.value;
  const wBucket = sc ? Math.round(sc.clientWidth / 48) * 48 : 0;
  return [mode.value,opts.multi,fontSz.value, currentSong.value?.id || '', s ? (s.totalTicks + ':' + s.tracks.length) : '', tr ? tr.notes.length : -1,
    selTrackIdx.value, s?.studioRev || 0, handMode.value, splitPitch.value, zoom.value.toFixed(2), engravingPrefs.value, wBucket].join('|');
}
function doRender() {
  if(staffChoices.includes(mode.value)){
    // 在途标记覆盖整个异步刻版（含 timemap）：期间的新调度请求只置脏标记，
    // 完成后若条件已变再补一次，避免清空 DOM 造成的 hasSvg 误判引发重复刻版
    if (viewport && !follow.value) rememberReadingPosition();
    lastStaffKey = renderKeyOf();
    engraving = true;
    renderStaff().catch(() => {}).finally(() => {
      engraving = false;
      if (engraveDirty) { engraveDirty = false; nextTick(scheduleRender); }
    });
  }
  else setStatus('');
  // 非五线谱模式由响应式数据自动渲染
}

function changeMode() {
  lastStaffKey = '';
  // 进入总谱：默认缩小到看得见整行（用户随后仍可自由缩放）
  resetScoreZoom();
  scheduleRender();
}
function changeTrack() { lastStaffKey = ''; scheduleRender(); }
function setZoom(v) {
  zoom.value = clamp(parseFloat(v) || 1, 0.3, 1.8);

}
/** 切到总谱时按声部数给一个合适的初始缩放：声部多就自动缩小，先把整行谱表看全。 */
function fitZoomForScore() {
  const n = fullScoreParts.value;
  if (n > 12) return 0.45;
  if (n > 6) return 0.6;
  if (n > 3) return 0.65;
  return 0.7;
}

// 曲目/模式/缩放等变化是否需要重刻由 renderKeyOf 指纹判定，这里只负责触发调度
watch(song, () => {
  lastStaffKey = '';
  lastNotation=null;
  engraver?.stop();
  if(scoreEl.value)scoreEl.value.textContent='';
  studioRevision.value = song.value?.studioRev || 0;
  readingAnchor = 0;
  measureAnchor = null;
  nextTick(scheduleRender);
});
watch([song, trackSel], () => { handMode.value = 'auto'; splitPitch.value = null; });
watch([song, mode, trackSel, handMode, splitPitch, engravingPrefs, zoom, fontSz, () => opts.multi], (now,previous) => {
  gestures.cancel();
  edgeHandles.value=[];
  if (viewport && now?.[0] === previous?.[0]) rememberReadingPosition();
  layoutEpoch++;
  if(engraving){engraveDirty=true;engraver?.stop();}
  splitOpen.value=false;
  clearView();
  if(now?.[0]!==previous?.[0]||now?.[1]!==previous?.[1]||now?.[2]!==previous?.[2]||
     now?.[3]!==previous?.[3]||now?.[4]!==previous?.[4])readyHand.value=null;
  clearPreview();
  previewOpen.value = previewBusy.value = false;
  page.value = 0;
  lastTick = -1;
});
watch([mode,trackSel,handMode,splitPitch,engravingPrefs,zoom,fontSz,()=>opts.multi],(now,prev)=>{
  clearTimeout(resizeDelay);resizeDelay=0;
  const el=scoreEl.value;
  if(laidOutZoom&&now?.[5]!==prev?.[5]&&el?.querySelector?.('svg')){
    const pos=zoomAnchor;
    el.style.transformOrigin=pos?(scrollEl.value.scrollLeft+pos.x)+'px '+(scrollEl.value.scrollTop+pos.y)+'px':'top center';
    el.style.transform='scale('+zoom.value/laidOutZoom+')';
    resizeDelay=setTimeout(()=>{resizeDelay=0;scheduleRender();},140);
  }else scheduleRender();
});

watch([song, mode, trackSel, () => opts.multi], () => {
  lastTick = -1;
  highlightNotes(new Set());
});

function rememberReadingPosition() {
  if (!viewport || !scrollEl.value) return;
  const top = scrollEl.value.getBoundingClientRect().top;
  const current = viewport.pages[page.value];
  if (!current) return;
  readingAnchor = current.first;
  for (let i = current.first; i < current.first + current.count; i++) {
    if (measureFlow[i]?.node?.getBoundingClientRect().bottom > top + 16) {
      readingAnchor = i;
      break;
    }
  }
}
function highlightNotes(playing) {
  for (const n of playingSet) if (!playing.has(n)) n.classList.remove('fu-play');
  for (const n of playing) if (!playingSet.has(n)) n.classList.add('fu-play');
  playingSet = playing;
}

// 跟随播放
function tickFollow(force = false) {
  const s = song.value, sc = scrollEl.value;
  if (!s || !sc || !sc.isConnected) return;
  const p = state.playing ? getPlayer() : null;
  const tick = linked.clock.value?linked.position()?.tick:p?.song?p.currentTick():s.secToTick(state.curSec);
  if(tick==null){highlightNotes(new Set());lastTick=-1;return;}
  if (!force && tick === lastTick) return;
  lastTick = tick;
  if (!tune) return;
  const at = Math.max(0,Math.min(measureFlow.length-1, meters.value.indexAt(tick + 1e-7)));
  const nextPage = measureFlow[at]?.page;
  if ((force || follow.value) && nextPage != null && nextPage !== page.value &&
      (paged.value || force || !measureFlow[at].line || measureFlow[at].line !== lastLine)) displayPage(nextPage);
  const it=measureFlow[at];
  // Put a newly requested distant page in the viewport immediately. If we
  // leave scrollTop at the old position the scroll handler will evict it
  // while the worker is engraving the destination.
  if((force||follow.value)&&it&&viewport?.pages&&!it.line){
    const sheet=viewport.pages[nextPage]?.sheet;
    pendingFollow=nextPage;
    if(sheet&&!paged.value) {
      const dy=sheet.getBoundingClientRect().top-sc.getBoundingClientRect().top;
      if(Math.abs(dy)>sc.clientHeight*.6)sc.scrollTop+=dy-8;
    }
  }else if(it?.line)pendingFollow=-1;
  viewport?.mark(at,tick);
  const playing = new Set();
  tune(tick, tick, item => playing.add(item.node));
  highlightNotes(playing);
  if (!force && !follow.value) return;
  if (!it?.line || (!force && it.line === lastLine)) return;
  lastLine = it.line;
  const box = it.line.getBoundingClientRect(), view = sc.getBoundingClientRect();
  if (box.top < view.top || box.bottom > view.bottom || force) {
    const target = sc.scrollTop + box.top - view.top - Math.max(10, (view.height-box.height)/2);
    const far=!!viewport&&Math.abs(sc.scrollTop-target)>view.height*.85;
    sc.scrollTo({top:Math.max(0,target),behavior:force||far||paged.value?'instant':'smooth'});
  }
}

/* ---------------- 导出 PNG（五线谱，多页自动打包 ZIP） ---------------- */
const exportStatus = ref('');
let pageTask, previewSource = null;
function cancelPageTask(){ pageTask?.abort(); }
function scorePageSvgs() {
  if (!scoreEl.value || !tune || !viewport) return [];
  return viewport.pages;
}
function pageUrl(svg) {
  return URL.createObjectURL(new Blob([svg],{type:'image/svg+xml'}));
}
async function exportStaffPng() { return exportPages('png'); }
async function exportPages(format) {
  if (exporting.value) return;
  const b = window.fuBridge;
  const snapshot=previewOpen.value?previewSource:lastNotation;
  if(!snapshot){toast(t('没有可导出的乐谱'),'warn');return;}
  const {song:source,settings,options,signature}=snapshot;
  const base=(source.name||'score').replace(/\.[^.]+$/,'')+handSuffix.value;
  const session=createNotationSession();
  pageTask=new AbortController();
  const {signal}=pageTask;
  signal.addEventListener('abort',()=>session.stop(),{once:true});
  exporting.value=true;
  exportStatus.value=t('正在生成…');
  try{
    const svgs=await printDocument(session,source,settings,options,signal,(i,n)=>{
      exportStatus.value=t('正在生成…')+' '+i+' / '+n;
    });
    const mode=format==='png'&&svgs.length>1?'zip':format;
    exportStatus.value=mode.toUpperCase()+' · '+svgs.length+' '+t('页');
    if (!b?.scorePages) {
      if (mode!=='png') throw new Error(t('当前环境不支持 PDF 导出'));
      const cv=await drawPage(await svgs.get(0));
      const a=document.createElement('a');a.download=base+'.png';a.href=cv.toDataURL('image/png');a.click();
      cv.width=cv.height=1;
      return;
    }
    const path=await publishPages(b,svgs,base,mode,pageTask.signal,(stage,index,total)=>{
      exportStatus.value=stage+' '+index+'/'+total;
    },signature);
    if(mode==='print')return;
    const savedName=path.split(/[\\/]/).pop()||base;
    if (mode === 'zip') rememberExport('PNG ZIP', savedName, path);
    else if (mode === 'png') rememberExport('PNG', savedName, path);
    else rememberExport('PDF', savedName, path);
    toast(t(mode==='pdf'?'已导出乐谱 PDF：':'已导出乐谱 PNG：')+path,'ok');
  } catch(e) {
    if(e.name!=='AbortError') toast(exportStatus.value+' · '+String(e.message||e),'warn');
  }finally{session.stop();exporting.value=false;exportStatus.value='';pageTask=null;}
}

/* ---------------- MusicXML 导入 ---------------- */
async function importMusicXML() {
  const b = window.fuBridge;
  if (!b || !b.pickMusicXML || !b.readBinary) { toast(t('当前环境不支持 MusicXML 导入'), 'warn'); return; }
  midiBusy.value = true;
  try {
    const p = await b.pickMusicXML();
    if (!p) return;
    xmlProgress.value = 5;
    xmlImport = new AbortController();
    const result = await importScoreBytes(await readScoreFile(b,p),p,xmlImport.signal,n=>{xmlProgress.value=n;});
    const base = result.name.replace(/\.mid$/i,'');
    const ids = await importFiles([result]);
    if (!ids?.length) return;
    setView('score');
    toast(t('已导入 MusicXML：') + base, 'ok');
  } catch (e) {
    if (e.name === 'AbortError') return;
    toast(t('MusicXML 导入失败：') + String(e.message || e), 'warn');
  } finally { xmlImport = null; midiBusy.value = false; }
}

/* ---------------- MusicXML 导出 ---------------- */
function exportMusicXML(){return saveNotation(false);}
function exportPartMusicXML(){return saveNotation(true);}
async function saveNotation(part){
  if(exporting.value)return;
  const s=song.value,bridge=window.fuBridge;
  if(!s){toast(t('请先载入 MIDI 文件'),'warn');return;}
  if(part&&(!selTrack.value||soloEmpty.value))return;
  if(!bridge?.scorePages){toast(t('当前环境不支持导出'),'warn');return;}
  const settings={...notationSettings(!part,!part),manual:''};
  const title=(s.name||'score').replace(/\.[^.]+$/,'');
  const partName=String(selTrack.value?.name||'Part '+(selTrackIdx.value+1)).replace(/[\\/:*?"<>|]+/g,'_').slice(0,60);
  const base=part?title+'-'+partName+handSuffix.value:title;
  const session=createNotationSession();
  pageTask=new AbortController();
  const {signal}=pageTask;
  signal.addEventListener('abort',()=>session.stop(),{once:true});
  let id,index=0,size=0;
  async function send(op,fields={}){
    signal.throwIfAborted();
    const res=await bridge.scorePages({op,id,...fields});
    if(res.canceled)throw new DOMException('Cancelled','AbortError');
    if(!res.ok)throw Error(res.error||op);
    return res;
  }
  exporting.value=true;
  exportStatus.value=t('正在生成…');
  try{
    const signature=renderKeyOf();
    await session.configure(s,settings,null);
    id=(await send('begin',{name:base,mode:'musicxml',signature})).id;
    for(;;){
      signal.throwIfAborted();
      const {bytes,done}=await session.rpc({op:'xml'});
      if(bytes.length){
        await send('append',{index:++index,bytes});
        size+=bytes.length;
        exportStatus.value=t('正在写入')+' · '+(size/1048576).toFixed(1)+' MiB';
      }
      if(done)break;
    }
    exportStatus.value=t('正在校验');
    if((await send('seal')).size!==size)throw Error('MusicXML · '+size);
    const {path}=await send('finish',{verified:1});
    id=null;
    rememberExport(part?'MusicXML Part':'MusicXML',base+'.musicxml',path);
    toast(t(part?'已导出分谱：':'已导出 MusicXML：')+path,'ok');
  }catch(e){
    if(e.name!=='AbortError')toast(t('MusicXML 导出失败：')+String(e.message||e),'warn');
  }finally{
    session.stop();
    if(id)await bridge.scorePages({op:'cancel',id}).catch(()=>{});
    exporting.value=false;exportStatus.value='';pageTask=null;
  }
}

function exportPdf(print=false) { return exportPages(print?'print':'pdf'); }


/* ---------------- 乐谱分屏（点击音符定位） ---------------- */
function openScoreSplit(index = page.value) {
  if (!song.value || !scoreEl.value || !tune) { toast(t('请先载入并渲染五线谱'), 'warn'); return; }
  if (mode.value !== 'staff') { toast(t('请先切换至五线谱模式'), 'warn'); return; }
  const source = tune;
  splitPage.value = clamp(index,0,Math.max(0,pageCount.value - 2));
  splitOpen.value = true;
  const start=splitPage.value;
  nextTick(async()=>{
    const dst = splitContent.value;
    if (!dst || !scoreEl.value || source !== tune) { splitOpen.value = false; return; }
    if(viewport){
      const valid=()=>source===tune&&splitOpen.value&&splitPage.value===start;
      try{
        const sheets=[];
        for(let i=start;i<Math.min(start+2,pageCount.value);i++){
          const data=await viewport.read(i,valid);
          if(!valid())return;
          const sheet=document.createElement('div');
          sheet.className='split-sheet';
          sheet.innerHTML=data.svg;
          for(const note of sheet.querySelectorAll('.note')){
            const info=data.map.get(note.id);
            if(info)note.dataset.tick=String(info.sourceTick??info.tick);
          }
          sheets.push(sheet);
        }
        dst.replaceChildren(...sheets);
      }catch(e){
        if(valid()){toast(t('预览失败：')+String(e.message||e),'warn');splitOpen.value=false;}
        return;
      }
    }else dst.innerHTML=scoreEl.value.innerHTML;
    dst.querySelectorAll('.note').forEach(n => {
      n.style.cursor = 'pointer';
      n.addEventListener('click', () => {
        const tick = parseInt(n.getAttribute('data-tick'), 10);
        if (!Number.isFinite(tick) || !splitOpen.value || source !== tune) return;
        seekScore(midiToSec(song.value, tick));
        tickFollow(true);
        toast(t('已定位到音符 @ ') + tick, 'ok');
        splitOpen.value = false;
      });
    });
  });
}

/* ---------------- 分页预览（SVG 栅格化为 PNG 图集弹窗） ---------------- */
async function previewScore() {
  const svgs = scoreEl.value ? scorePageSvgs() : [];
  if (!svgs.length) { toast(t('请先渲染五线谱'), 'warn'); return; }
  // Native SVG preview keeps glyphs crisp and avoids rasterizing an entire
  // book before showing its first page. Rasterize only on print / PDF / PNG.
  clearPreview();
  previewFitPage.value=false;
  previewSource=lastNotation;
  previewPages.value=new Array(svgs.length);
  previewIdx.value=Math.min(page.value,svgs.length-1);
  previewOpen.value=true;
}
watch([previewOpen,previewIdx],async()=>{
  if(!previewOpen.value||!viewport)return;
  const id=++previewEpoch;
  const valid=()=>id===previewEpoch&&previewOpen.value;
  const pages=previewPages.value,center=previewIdx.value;
  const desired=previewWindow.value;
  for(const key of Object.keys(pages))if(!desired.includes(+key)){
    URL.revokeObjectURL(pages[key]);
    delete pages[key];
  }
  previewBusy.value=!pages[center];
  try{
    for(const i of [center,...desired.filter(i=>i!==center)]){
      if(!pages[i]){
        const data=await viewport.read(i,valid);
        if(!valid())return;
        pages[i]=pageUrl(data.svg);
      }
      if(i===center)previewBusy.value=false;
    }
  }catch(e){
    if(valid()&&e.name!=='AbortError'){
      toast(t('预览失败：')+String(e.message||e),'warn');
      if(!pages[center])previewOpen.value=false;
    }
  }finally{if(valid())previewBusy.value=false;}
});

function previewStep(d) {
  if (!previewPages.value.length) return;
  previewIdx.value = Math.max(0, Math.min(previewPages.value.length - 1, previewIdx.value + d));
}
function pageKey(e) {
  if (e.isComposing || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
  const split = splitOpen.value;
  const total = split ? pageCount.value : previewPages.value.length;
  const current = split ? splitPage.value : previewIdx.value;
  const step = split ? 2 : 1;
  if (total <= step) return;
  let next;
  if (e.key === 'ArrowRight' || e.key === 'PageDown') next = current + step;
  else if (e.key === 'ArrowLeft' || e.key === 'PageUp') next = current - step;
  else if (e.key === 'Home') next = 0;
  else if (e.key === 'End') next = total - step;
  else return;
  e.preventDefault();
  e.stopPropagation();
  next = clamp(next,0,total-step);
  if (current === next) return;
  if (split) openScoreSplit(next);
  else previewIdx.value = next;
}
watch([previewIdx,splitPage],()=>{
  const root = previewDialog.value || splitDialog.value;
  const active = root?.ownerDocument.activeElement;
  if (!root?.contains(active)) return;
  nextTick(() => {
    if (!root.isConnected) return;
    const thumb = root.querySelector('.pv-thumb.on');
    if (active.closest('.pv-thumb')) thumb?.focus({preventScroll:true});
    else if (active.closest('button:disabled')) root.querySelector('[autofocus]')?.focus({preventScroll:true});
    thumb?.scrollIntoView({block:'nearest',inline:'nearest'});
  });
});

/* ---------------- 点击定位播放头 ---------------- */
function onScoreClick(e) {
  if (!song.value || !tune) return;
  const n = e.target.closest('[data-tick]');
  const index = Number(e.target.closest('[data-measure]')?.dataset.measure);
  const validBar = Number.isInteger(index) && index >= 0 && index < meters.value.count;
  if (validBar && e.shiftKey) {
    const start = measureAnchor ?? currentBar.value.index;
    const from = meters.value.at(Math.min(start,index)).start;
    const to = meters.value.at(Math.max(start,index)).end;
    setWorkbenchRange(song.value,{from,to});
    return;
  }
  const tick = n ? Number(n.dataset.tick) : validBar ? meters.value.at(index).start : NaN;
  if (!Number.isFinite(tick)) return;
  measureAnchor = validBar ? index : null;
  seekScore(midiToSec(song.value,tick));
  tickFollow();
}
function scoreWheel(e) {
  if (!e.ctrlKey || !e.deltaY) return;
  e.preventDefault();
  if(gestures.active)return;
  const anchor=anchorAt(e.clientX,e.clientY);
  wheelZoom=clampZoom((wheelZoom??zoom.value)+(e.deltaY<0 ? .05 : -.05));
  clearTimeout(zoomTimer);
  zoomTimer=setTimeout(()=>{
    anchoredZoom(wheelZoom,anchor);
    wheelZoom=null;
  },95);
}
function toggleReading() {
  closePanels();
  focusReading.value = !focusReading.value;
  nextTick(() => (focusReading.value ? scrollEl.value : optionsButton.value)?.focus({preventScroll:true}));
}
async function openEditorAtTick(e) {
  if(e.shiftKey||!song.value)return;
  const index=Number(e.target.closest('[data-measure]')?.dataset.measure);
  const node=e.target.closest('[data-tick]');
  const bar=Number.isInteger(index)&&index>=0&&index<meters.value.count?meters.value.at(index):null;
  if(!node&&!bar)return;
  const start=node?Number(node.dataset.tick):bar.start;
  if(!Number.isFinite(start))return;
  const info=node&&viewport?.noteMap.get(node.id);
  const trackIndex=info?.track??Number(node?.closest('[data-ti]')?.dataset.ti??selTrackIdx.value);
  const toTick=info?.sourceEnd??(info?info.tick+info.dur:bar?.end??start+1);
  let target=song.value;
  if(app.isAudio){
    const clock=linked.clock.value,id=linked.choice.value.midi?.id;
    if(!clock||!id||!await app.confirmDialog({title:t('编辑关联 MIDI'),msg:t('暂停音频并打开对应小节？')}))return;
    if(clock!==linked.clock.value||!await app.selectSong(id)||app.currentId!==id||app.isAudio)return;
    target=app.currentSong?.song;
    if(!target)return;
    app.seekSec(midiToSec(target,start));
  }
  window.__fufumidiArrangeFocus={song:target,trackIndex,fromTick:start,toTick,keepPlayhead:true};
  setView('edit');
}

/* ---------------- 生命周期 ---------------- */
let followRaf = 0;
// 高刷屏 rAF 可达 300fps：谱面跟随播放限流到 ~60fps，避免 5 倍滚动同步与重排
const MIN_FRAME_MS = 15;
let lastFollow = 0;
function loop(ts) {
  followRaf = requestAnimationFrame(loop);
  const now = ts || performance.now();
  if (now - lastFollow < MIN_FRAME_MS) return;
  lastFollow = now;
  followAudioLoop();
  tickFollow();
}
/** 「变谱」页交接过来的一次性请求：以总谱模式打开（见 ViewScoreConvert.openAsFullScore）。 */
function takeScoreModeHandoff() {
  const want = window.__fufumidiScoreMode;
  if (!want) return;
  try { delete window.__fufumidiScoreMode; } catch (e) { window.__fufumidiScoreMode = ''; }
  if (want !== mode.value) { mode.value = want; changeMode(); }
}
onActivated(() => {
  queueHandles();
  studioRevision.value = song.value?.studioRev || 0;
  takeScoreModeHandoff();
  // KeepAlive 重新激活：补渲染停用期间搁置的请求。是否需要重刻由 renderKeyOf
  // （含容器宽度）判定——宽度在停用期间变化时 key 失配自动重刻，未变化则复用缓存。
  pendingWhileDeactivated = false;
  // 恢复「谱面跟随播放」循环（停用期间已在 onDeactivated 中停掉，避免后台空转）
  if (!followRaf) followRaf = requestAnimationFrame(loop);
  nextTick(() => {
    // 需要重刻时推迟到 enter 过渡（0.28s）结束后，重刻的主线程阻塞不参与切页动画
    clearTimeout(activationTimer);
    activationTimer = setTimeout(scheduleRender, 320);
  });
});
// KeepAlive 保活期间停掉跟随循环，否则离开乐谱页后仍每帧 tickFollow
onDeactivated(() => {
  stopGestures();audioLoop.value=null;closePanels();
  if(viewport)rememberReadingPosition();
  clearTimeout(resizeDelay);resizeDelay=0;
  layoutEpoch++;lastStaffKey='';
  engraver?.stop();clearView();
  previewOpen.value=splitOpen.value=false;
  if (followRaf) { cancelAnimationFrame(followRaf); followRaf = 0; }
});
onMounted(() => {
  window.addEventListener('fufu:appearance', refreshColors);
  window.addEventListener('pointerdown', outsideScoreMenu, true);
  window.addEventListener('focusin', outsideScoreMenu, true);
  takeScoreModeHandoff();
  clearTimeout(activationTimer);
  activationTimer = setTimeout(scheduleRender, 320);
  followRaf = requestAnimationFrame(loop);
  // 容器宽度变化（折叠侧边栏 / 隐藏播放栏 / 拖宽 / 窗口缩放 / 全屏）时重新按新宽度雕刻，
  // 避免谱面按旧宽度刻版后拥挤在左侧。rAF 合并 + >1px 阈值 + 防抖，防滚动条出现/消失造成振荡。
  let roW = 0, roTimer = 0, roPending = false;
  const dropRO = () => {
    cancelAnimationFrame(roPending);
    clearTimeout(roTimer);
  };
  const slot = () => {
    roPending = 0;
    const el = scrollEl.value;
    const w = el ? el.clientWidth : 0;
    // 是否重刻交给 renderKeyOf（含宽度）判定，这里不再强制失效——避免 RO 在
    // 切页重连时以瞬时宽度误判触发整页重刻（卡顿复发根因）
    if (w > 0 && Math.abs(w - roW) > 1) {
      gestures.cancel();queueHandles();
      roW = w;
      clearTimeout(roTimer);
      roTimer = setTimeout(scheduleRender, 120);
    }
  };
  resizeObserver = new ResizeObserver((entries) => {
    const el = scrollEl.value;
    if (!el) return;
    cancelAnimationFrame(roPending);
    roPending = requestAnimationFrame(slot);
  });
  if (scrollEl.value) resizeObserver.observe(scrollEl.value);
  _scoreRO = { dropRO, observe: () => { try { resizeObserver.observe(scrollEl.value); } catch (e) {} } };
});
onBeforeUnmount(() => {
  stopGestures();
  window.removeEventListener('fufu:appearance', refreshColors);
  window.removeEventListener('pointerdown', outsideScoreMenu, true);
  window.removeEventListener('focusin', outsideScoreMenu, true);
  clearTimeout(activationTimer);
  cancelXml(); cancelPageTask();
  clearPreview();
  layoutEpoch++;
  clearTimeout(resizeDelay);
  engraver?.stop();
  viewport = null;
  if (scrollFrame) cancelAnimationFrame(scrollFrame);
  cancelAnimationFrame(followRaf);
  if (renderRaf) cancelAnimationFrame(renderRaf);
  if (resizeObserver) { try { resizeObserver.disconnect(); } catch (e) {} resizeObserver = null; }
  if (_scoreRO) { try { _scoreRO.dropRO(); } catch (e) {} _scoreRO = null; }
});
</script>

<template>
  <div class="score-view" :class="{reading:focusReading}" @keydown.esc="dismissScore">

    <div v-show="!focusReading" class="score-toolbar" role="group" :aria-label="t('乐谱工具')">
      <div class="score-field score-track">
        <span class="score-label">{{ t('乐谱轨道') }}</span>
        <span class="trk-sel">
          <span class="trk-dot" :style="{ background: (selTrack ? scoreColors[selTrackIdx] : 'var(--stone)') }"></span>
          <select class="select-input" :aria-label="t('乐谱轨道')" :value="trackSel" @change="trackSel = $event.target.value" :disabled="!tracks.length || mode === 'score'" :title="mode === 'score' ? t('总谱模式显示全部声部') : ''">
            <option v-for="(tr, i) in tracks" :key="i" :value="i">{{ tr.name || (t('音轨 ') + (i + 1)) }}</option>
          </select>
        </span>
      </div>

      <div class="score-modes" role="group" :aria-label="t('乐谱')" @keydown="focusMenuButton">
        <button v-for="m in staffChoices" :key="m" class="score-mode" :class="{ on: mode === m }" :aria-pressed="mode === m" @click="mode = m; changeMode()">
          {{ staffLabel(m) }}
        </button>
      </div>
      <select class="select-input score-mode-select" :aria-label="t('乐谱')" v-model="mode" @change="changeMode">
        <option v-for="m in staffChoices" :key="m" :value="m">{{ staffLabel(m) }}</option>
      </select>
      <select v-if="mode === 'jianpu'" class="select-input score-fontsize" v-model.number="fontSz" :aria-label="t('简谱字号')">
        <option :value="18">{{ t('简谱小') }}</option>
        <option :value="22">{{ t('简谱中') }}</option>
        <option :value="28">{{ t('简谱大') }}</option>
      </select>
      <select v-if="handLayout" class="select-input score-hands" :aria-label="t('左右手分谱')" :value="handMode"
              :title="t('左右手按音区推断，可在显示选项里调整分界键。')" @change="selectHandMode($event.target.value)">
        <option value="auto">{{ t('自动分谱') }}</option>
        <option value="both">{{ t('双手大谱表') }}</option>
        <option value="right">{{ t('只看右手') }}</option>
        <option value="left">{{ t('只看左手') }}</option>
        <option value="single">{{ t('单谱表') }}</option>
      </select>

      <div class="score-actions">
        <button v-if="exporting" ref="exportCancel" class="btn sm" @click="cancelPageTask">{{ exportStatus }} · {{ t('取消') }}</button>
        <button v-if="midiBusy" class="btn sm" @click="cancelXml">{{ t('取消') }} · {{ xmlProgress }}%</button>
        <button v-else class="btn sm score-short" @click="importMusicXML"  :disabled="midiBusy" :aria-label="t('导入 MusicXML 文件')" :title="t('导入 MusicXML 文件')">
          <Icon name="import" :size="14" /><span>{{ t('导入') }}</span>
        </button>
        <button class="btn sm score-short" :class="{ active: follow }" :aria-pressed="follow" @click="follow = !follow" :aria-label="t('跟随播放')" :title="t('跟随播放')">
          <Icon name="play2" :size="14" /><span>{{ t('跟随播放') }}</span>
        </button>
        <div class="score-pop-wrap">
          <button ref="optionsButton" class="btn sm score-short" :aria-expanded="showOpts" @click="openPanel($event,'display')" @keydown="openPanel($event,'display')" :title="t('显示选项')" :aria-label="t('显示选项')">
            <Icon name="sliders" :size="14" /><span>{{ t('显示') }}</span>
          </button>
          <div v-if="showOpts" class="score-pop score-options" role="group" :aria-label="t('显示选项')">
            <label>{{ t('谱面间距') }}
              <select class="select-input" v-model="opts.density">
                <option value="compact">{{ t('紧凑排版') }}</option>
                <option value="normal">{{ t('标准排版') }}</option>
                <option value="loose">{{ t('宽松排版') }}</option>
              </select>
            </label>
            <template v-if="handLayout && handMode !== 'single'">
              <label>{{ t('分界键') }}
                <select class="select-input" :value="splitPitch ?? ''" @change="setHandSplit($event.target.value)">
                  <option value="">{{ t('智能分配') }}</option>
                  <option v-for="n in 61" :key="n" :value="n+29">{{ splitPitchLabel(n+29) }}</option>
                </select>
              </label>
              <small>{{ t('分界键及以上归右手，较低音归左手。只影响记谱和分谱导出。') }}</small>
            </template>
            <div class="score-switches">
              <label><input type="checkbox" v-model="opts.beams" />{{ t('按拍连符') }}</label>
              <label v-if="!isStaffLike || mode === 'staff' || handLayout?.staff"><input type="checkbox" v-model="opts.chords" />{{ t('推算和弦') }}</label>
              <label><input type="checkbox" v-model="opts.grid" />{{ t('按拍网格') }}</label>
              <label><input type="checkbox" v-model="opts.cursor" />{{ t('小节光标') }}</label>
              <label><input type="checkbox" v-model="opts.paper" />{{ t('纸张底色') }}</label>
              <label v-if="mode==='score' && fullScoreParts>1"><input type="checkbox" v-model="opts.hideEmpty" />{{ t('隐藏空谱表') }}</label>
              <label v-if="isStaffLike"><input type="checkbox" v-model="opts.tidy" />{{ t('整理节奏') }}</label>
              <label v-if="!isStaffLike"><input type="checkbox" v-model="opts.lyrics" />{{ t('歌词对位') }}</label>
              <label v-if="!isStaffLike"><input type="checkbox" v-model="opts.multi" />{{ t('多轨显示') }}</label>
              <label v-if="mode==='jianpu'"><input type="checkbox" v-model="opts.fixed" />{{ t('固定唱名') }}</label>
              <label v-if="mode==='guitar'||mode==='bass'"><input type="checkbox" v-model="opts.fold" />{{ t('允许移八度') }}</label>
            </div>
            <small v-if="isStaffLike && opts.tidy">{{ t('将轻微偏拍对齐到十六分音符。只影响记谱和导出。') }}</small>
            <small>{{ t('按住 Shift 点小节可扩选。Ctrl 加滚轮缩放。') }}</small>
            <button class="btn sm" @click="toggleReading" :disabled="!song"><Icon name="expand" :size="14" />{{ t('专注读谱') }}</button>
            <template v-if="mode==='guitar'||mode==='bass'">
              <label>{{ t('定弦') }}
                <select v-model="opts.tuning" class="select-input">
                  <option value="standard">{{ mode==='guitar'?'E A D G B E':'E A D G' }}</option>
                  <option value="drop">Drop D · {{ mode==='guitar'?'D A D G B E':'D A D G' }}</option>
                  <option value="down">{{ mode==='guitar'?'D G C F A D':'D G C F' }}</option>
                </select>
              </label>
              <label v-if="mode==='guitar'">{{ t('变调夹') }}
                <select v-model.number="opts.capo" class="select-input">
                  <option v-for="n in 13" :key="n" :value="n-1">{{ n===1 ? t('无') : n-1 }}</option>
                </select>
              </label>
              <label>{{ t('左手把位') }}
                <select v-model="opts.position" class="select-input">
                  <option value="auto">{{ t('就近换把') }}</option>
                  <option value="low">{{ t('低把位优先') }}</option>
                  <option value="high">{{ t('高把位优先') }}</option>
                </select>
              </label>
            </template>
              <small v-if="mode==='guitar'||mode==='bass'">{{ t('箭头表示升降八度，M 加数字表示未分配弦位的原始 MIDI 音高。') }}</small>
            <button v-if="mode === 'staff'" class="btn sm" @click="closePanels(true); openScoreSplit()" :disabled="!song || soloEmpty || !pageCount" :title="t('分屏查看乐谱并点击定位')"><Icon name="viz" :size="14" />{{ t('分屏') }}</button>
          </div>
        </div>
        <button class="btn sm score-short" @click="previewScore" :disabled="previewBusy || !pageCount" :aria-label="t('分页预览')" :title="t('分页预览')">
          <Icon name="eye" :size="14" /><span>{{ previewBusy ? t('生成中…') : t('预览') }}</span>
        </button>
        <div class="score-pop-wrap">
          <button ref="exportButton" class="btn sm primary score-menu-button" data-score-export :aria-expanded="showExport" :disabled="exporting" @click="openPanel($event,'export')" @keydown="openPanel($event,'export')">
            <Icon name="save" :size="14" />{{ t('导出') }}<Icon name="chevron" :size="12" />
          </button>
          <div v-if="showExport" class="score-pop score-export" role="group" :aria-label="t('导出')">
            <div class="score-output" @keydown="focusMenuButton">
              <button class="btn sm" @click="closePanels(true); exportPdf()" :disabled="exporting || !pageCount" :title="t('将全部谱页导出为 PDF')">PDF</button>
              <button class="btn sm" @click="closePanels(true); exportStaffPng()" :disabled="exporting || !pageCount">PNG</button>
              <button class="btn sm" @click="closePanels(true); exportMusicXML()" :disabled="!song" :title="t('导出 MusicXML（整份总谱，每个声部一条 part）')">{{ t('完整乐谱') }} · XML</button>
              <button class="btn sm" @click="closePanels(true); exportPartMusicXML()" :disabled="!selTrack || soloEmpty" :title="t('导出当前声部的 MusicXML 分谱')">{{ t('当前分谱') }} · XML</button>
              <button class="btn sm" @click="closePanels(true); openXmlBatch([currentSong?.id])" :disabled="!state.songs.length" :title="t('批量导出 MIDI / MusicXML')">{{ t('批量导出') }}</button>
            </div>
            <ExportCompatibility v-if="song" :song="song" format="score" />
            <ExportHistory />
          </div>
        </div>
      </div>
    </div>

    <div v-if="song && !focusReading" class="score-practice">
      <div class="score-transport">
      <button class="btn sm" :disabled="!currentBar.index" @click="goToBar(currentBar.index)" :aria-label="t('上一小节')" :title="t('上一小节')">‹</button>
      <label>{{ t('小节') }}
        <ScorePositionInput :source="song" :position="currentBar.index+1" :max="meters.count"
          :aria-label="t('小节')" @jump="goToBar" />
      </label>
      <span>/ {{ meters.count }} · {{ currentBar.num }}/{{ currentBar.den }}</span>
      <button class="btn sm" :disabled="currentBar.index+1 >= meters.count" @click="goToBar(currentBar.index+2)" :aria-label="t('下一小节')" :title="t('下一小节')">›</button>
      <button class="btn sm" @click="selectBar">{{ t('选择') }} · {{ t('小节') }} {{ currentBar.index+1 }}</button>
      <template v-if="shared">
        <span>{{ midiToSec(song,shared.from).toFixed(2) }} – {{ midiToSec(song,shared.to).toFixed(2) }} s</span>
        <button class="btn sm" @click="loopSelection">{{ t('循环选区') }}</button>
        <button class="btn sm" @click="setWorkbenchRange(song,null)">{{ t('取消选区') }}</button>
      </template>
      <button class="btn sm" @click="loopBar">{{ t('循环本小节') }}</button>
      <button v-if="practicing" class="btn sm active" @click="clearLoop">{{ t('结束练习循环') }}</button>
      </div>
      <div v-if="pageCount" class="score-pages">
        <button class="btn sm" :aria-pressed="paged" :class="{active:paged}" @click="paged=!paged">{{ paged ? t('分页阅读') : t('连续滚动') }}</button>
        <button v-if="paged" class="btn sm" :disabled="!page" @click="browsePage(-1)">{{ t('上一页') }}</button>
        <label class="score-page-field">
          <ScorePositionInput :source="song" :position="page+1" :max="pageCount"
            :aria-label="t('跳转到页')" @jump="jumpPage" />
          / {{pageCount}}
        </label>
        <button v-if="paged" class="btn sm" :disabled="page+1>=pageCount" @click="browsePage(1)">{{ t('下一页') }}</button>
        <div class="zoom-fab" role="group" :aria-label="t('缩放')">
          <button class="icon-btn" :disabled="zoom <= 0.3" @click="setZoom(zoom - 0.1)" :aria-label="t('缩小')" :title="t('缩小')"><Icon name="minus" :size="14" /></button>
          <button class="zf-pct" @click="resetScoreZoom" :title="t('复位谱面缩放')">{{ Math.round(zoom * 100) }}%</button>
          <button class="icon-btn" :disabled="zoom >= 1.8" @click="setZoom(zoom + 0.1)" :aria-label="t('放大')" :title="t('放大')"><Icon name="plus" :size="14" /></button>
        </div>
      </div>
    </div>
    <div v-if="focusReading" class="score-exit">
      <template v-if="pageCount">
        <button class="btn sm" :disabled="page===0" @click="browsePage(-1)" :aria-label="t('上一页')">‹</button>
        <span>{{page+1}} / {{pageCount}}</span>
        <button class="btn sm" :disabled="page+1>=pageCount" @click="browsePage(1)" :aria-label="t('下一页')">›</button>
        <button class="btn sm" :aria-pressed="follow" :class="{active:follow}" @click="follow=!follow">{{t('跟随')}}</button>
      </template>
      <button class="btn sm" @click="toggleReading">
        <Icon name="expand" :size="14" />{{ t('退出读谱') }} · Esc
      </button>
    </div>
    <div class="score-scroll" :class="{paper:opts.paper,moving}" ref="scrollEl" tabindex="0"
         @scroll.passive="onScoreScroll" @wheel="scoreWheel"
         @pointerdown="gestures.down" @pointermove="gestures.move" @pointerup="gestures.end"
         @pointercancel="gestures.end" @lostpointercapture="gestures.end">
      <div ref="scoreEl" id="abcScore" :class="{ 'fu-grid':opts.grid, 'fu-paper':opts.paper, 'fu-no-cursor':!opts.cursor, 'fu-paged':paged }" :data-notation="mode" @click="onScoreClick" @dblclick="openEditorAtTick"></div>
      <div v-for="h in edgeHandles" :key="h.edge" class="score-edge" :class="h.edge" :style="h.style">
        <button type="button" role="slider" :data-score-edge="h.edge" :aria-label="h.edge==='from'?t('循环起点'):t('循环终点')"
          :title="t('拖动按小节调整，Shift 按拍，Alt 精调')" :aria-valuemin="h.edge==='from'?0:scoreRange?.from+1"
          :aria-valuemax="h.edge==='from'?scoreRange?.to-1:song?.totalTicks" :aria-valuenow="h.tick"
          :aria-valuetext="t('小节')+' '+h.bar+' · '+h.tick+' ticks'" @keydown="edgeKey($event,h.edge)">
          <i aria-hidden="true"></i>
        </button>
      </div>
    </div>

    <div v-show="!focusReading" class="score-legend">
      <span class="score-live" role="status" :title="defStatus"><span class="pulse" :class="{ on: state.playing }"></span><span>{{ status || defStatus }}</span></span>
      <template v-if="handLayout?.mode === 'both'">
        <span class="lg-item" :title="t('左右手按音区推断，可在显示选项里调整分界键。')"><span class="dot hand-right"></span>{{ t('上谱表 · 右手') }}</span>
        <span class="lg-item"><span class="dot hand-left"></span>{{ t('下谱表 · 左手') }}</span>
      </template>
      <span v-else-if="handMode === 'auto' && handLayout" class="lg-item">{{ t('单谱表') }}</span>
      <span class="score-spacer"></span>
      <span class="lg-item"><span class="dot" style="background:var(--data-3)"></span>{{ t('正在播放音符') }}</span>
      <span v-if="handLayout?.mode !== 'both'" class="lg-item lg-accidental"><span class="dot" style="background:var(--accent)"></span>{{ t('升降号自动按调号判定') }}</span>
    </div>

    <Transition name="ov">
      <div v-if="previewOpen" ref="previewDialog" class="pv-overlay" role="dialog" aria-modal="true" :aria-label="t('乐谱分页预览')"
           v-focus-trap @keydown="pageKey" @click.self="previewOpen = false">
      <div class="pv-card pv-viewer-card">
        <div class="pv-head">
          <div class="pv-title"><b>{{ t('乐谱分页预览') }}</b><small v-if="previewPages.length" aria-live="polite">{{ previewIdx + 1 }} / {{ previewPages.length }}</small></div>
          <div class="pv-head-actions">
            <button class="btn sm" @click="previewFitPage = !previewFitPage">{{ previewFitPage ? t('适应宽度') : t('查看整页') }}</button>
            <button v-if="exporting" ref="previewCancel" class="btn sm" @click="cancelPageTask">{{ exportStatus }} · {{ t('取消') }}</button>
            <button class="btn sm" data-score-export :disabled="exporting || !previewPages.length" @click="exportPdf(false)">PDF</button>
            <button class="btn sm primary" data-score-export :disabled="exporting || !previewPages.length" @click="exportPdf(true)">{{ t('打印乐谱') }}</button>
            <button v-if="previewPages.length > 1" class="btn sm ghost" @click="previewStep(-1)" :disabled="previewIdx === 0">{{ t('上一页') }}</button>
            <button v-if="previewPages.length > 1" class="btn sm ghost" @click="previewStep(1)" :disabled="previewIdx >= previewPages.length - 1">{{ t('下一页') }}</button>
            <button class="icon-btn" autofocus @click="previewOpen = false" :aria-label="t('关闭')" :title="t('关闭')"><Icon name="plus" :size="14" style="transform:rotate(45deg)" /></button>
          </div>
        </div>
        <div class="pv-body">
          <div v-if="previewBusy" class="score-empty">{{ t('正在生成预览…') }}</div>
          <div v-else-if="!previewPages.length" class="score-empty">{{ t('没有可预览的乐谱页') }}</div>
          <div v-else class="pv-viewer">
            <button class="pv-arrow" :disabled="previewIdx === 0" @click="previewStep(-1)" :aria-label="t('上一页')" :title="t('上一页')"><Icon name="back" :size="18" /></button>
            <div :key="previewIdx" class="pv-paper" :class="{ fit:previewFitPage }" tabindex="0" :aria-label="t('乐谱分页预览')"><img :src="previewPages[previewIdx]" :alt="t('乐谱')+' '+(previewIdx+1)" /></div>
            <button class="pv-arrow" :disabled="previewIdx >= previewPages.length - 1" @click="previewStep(1)" :aria-label="t('下一页')" :title="t('下一页')"><Icon name="forward" :size="18" /></button>
          </div>
        </div>
        <div v-if="previewPages.length > 1" class="pv-thumbs">
          <button v-for="i in previewWindow" :key="i" class="pv-thumb" :class="{ on: i === previewIdx }" :aria-current="i===previewIdx?'page':null" :tabindex="i===previewIdx?0:-1" @click="previewIdx = i">
            <img :src="previewPages[i]" v-if="previewPages[i]" loading="lazy" alt="" /><span>{{ i + 1 }}</span>
          </button>
        </div>
      </div>
      </div>
    </Transition>

    <Transition name="ov">
      <div v-if="splitOpen" ref="splitDialog" class="pv-overlay" role="dialog" aria-modal="true" :aria-label="t('乐谱分屏')"
           v-focus-trap @keydown="pageKey" @click.self="splitOpen = false">
      <div class="pv-card">
        <div class="pv-head">
          <b>{{ t('乐谱分屏') }}</b>
          <div v-if="pageCount > 2" class="score-pages">
            <button class="btn sm" :disabled="!splitPage" @click="openScoreSplit(splitPage-2)">{{ t('上一页') }}</button>
            <span aria-live="polite">{{ splitPage+1 }}–{{ Math.min(pageCount,splitPage+2) }} / {{ pageCount }}</span>
            <button class="btn sm" :disabled="splitPage+2 >= pageCount" @click="openScoreSplit(splitPage+2)">{{ t('下一页') }}</button>
          </div>
          <button class="icon-btn" autofocus @click="splitOpen = false" :aria-label="t('关闭')" :title="t('关闭')"><Icon name="plus" :size="14" style="transform:rotate(45deg)" /></button>
        </div>
        <div ref="splitContent" class="split-body"></div>
      </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
/* Keep reading controls in two narrow rows. Export reports and history live
   inside the export panel so they never reduce the score's reading height. */
.score-view {
  container: score / inline-size;
  display:flex; flex-direction:column; min-height:0; height:100%;
  padding:6px 10px; gap:var(--sp-1); color:var(--text); background:transparent;
}
.score-toolbar, .score-practice, .score-legend {
  display:flex; align-items:center; gap:calc(var(--sp-1) * 1.5); flex:none; min-width:0;
}
.score-toolbar {
  position:relative; z-index:2; flex-wrap:wrap; overflow:visible;
  padding:4px 6px; border:1px solid var(--hairline); border-radius:var(--r-md);
  background:color-mix(in srgb,var(--surface) 84%,transparent);
}
.score-toolbar .select-input { min-width:0; height:28px; padding-block:0; font-size:var(--fs-sm); }
.score-field, .trk-sel, .score-actions, .score-modes, .score-transport, .score-pages, .zoom-fab, .score-live, .lg-item {
  display:inline-flex; align-items:center; gap:var(--sp-1); min-width:0;
}
.score-track { flex:1 1 100px; max-width:240px; }
.trk-sel { flex:1; }
.score-track select { width:100%; text-overflow:ellipsis; }
.trk-dot, .score-live .pulse, .lg-item .dot { flex:none; width:7px; height:7px; border-radius:50%; }
.score-label { color:var(--text3); font-size:var(--fs-xs); white-space:nowrap; }
.score-modes {
  gap:calc(var(--sp-1) / 4); padding:2px; border:1px solid var(--hairline); border-radius:var(--r-pill);
  background:color-mix(in srgb,var(--canvas) 55%,transparent);
}
.score-mode { background:transparent; border:0; color:var(--text2); border-radius:var(--r-pill); padding:4px 8px; font-size:var(--fs-sm); cursor:pointer; white-space:nowrap; }
.score-mode:hover { background:color-mix(in srgb,var(--accent-sky) 10%,transparent); }
.score-mode.on { background:color-mix(in srgb,var(--accent-sapphire) 24%,var(--surface)); color:var(--text); font-weight:600; }
.score-mode-select { display:none; }
.score-hands, .score-mode-select, .score-fontsize { width:auto; max-width:13em; padding-right:24px; }
.score-actions { flex:none; margin-left:auto; max-width:100%; flex-wrap:wrap; }
.score-toolbar .btn.sm, .score-practice .btn.sm { min-height:26px; padding:4px 8px; white-space:nowrap; font-size:var(--fs-sm); }
.score-pop-wrap { display:inline-flex; }
.score-pop {
  position:absolute; right:0; top:calc(100% + 5px); z-index:var(--z-ctx);
  display:flex; flex-direction:column; gap:var(--sp-2); width:min(320px,100%);
  max-height:min(56vh,440px); overflow:auto; padding:12px; border:1px solid var(--hairline);
  border-radius:var(--r-md); background:var(--canvas); box-shadow:var(--shadow); color:var(--text); font-size:var(--fs-sm);
}
.score-switches { display:grid; grid-template-columns:1fr 1fr; gap:calc(var(--sp-1) * 1.5); }
.score-switches label { font-size:var(--fs-sm); min-height:24px; }
.score-scroll.paper { background:#fffefa; } /* ui-tokens-allow dedicated paper */
.score-view.reading { position:relative; padding-block:0; }
.score-exit { position:absolute; z-index:3; top:6px; right:18px; opacity:.8; display:flex; align-items:center; gap:var(--sp-1); background:var(--ui-popover); border:1px solid var(--ui-edge); border-radius:var(--r-md); padding:2px; }
.score-exit:hover, .score-exit:focus-within { opacity:1; }
.score-pop label { display:flex; gap:var(--sp-2); cursor:pointer; align-items:center; }
.score-pop label select { margin-left:auto; }
.score-pop input { accent-color:var(--accent-sky); }
.score-pop small { color:var(--text2); font-size:var(--fs-xs); line-height:1.6; }
.score-export { width:min(404px,100%); }
.score-output { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:calc(var(--sp-1) * 1.5); }
.score-output .btn.sm { white-space:normal; overflow-wrap:anywhere; min-width:0; }
.score-output .btn:last-child { grid-column:1 / -1; }
.score-practice { color:var(--text2); padding-inline:3px; font-size:var(--fs-sm); font-variant-numeric:tabular-nums; }
.score-transport, .score-pages { white-space:nowrap; }
.score-transport { flex:1; overflow-x:auto; scrollbar-width:thin; }
.score-transport > * { flex:none; }
.score-transport input,.score-page-field input { width:56px; height:25px; padding:0 5px; color:var(--text); background:var(--surface); border:1px solid var(--hairline); border-radius:var(--r-sm); }
.score-pages { margin-left:auto; flex:none; }
.zoom-fab { border:1px solid var(--hairline); border-radius:var(--r-pill); background:var(--surface); gap:0; }
.zoom-fab .icon-btn { min-width:0; min-height:0; width:26px; height:26px; }
.zf-pct { min-width:35px; padding:0; color:var(--text2); height:24px; background:transparent; border:0; cursor:pointer; font:var(--fs-xs) var(--font-num); }
.score-scroll {
  position:relative; flex:1; min-height:0; overflow:auto; padding:6px 10px 12px;
  border:1px solid var(--hairline); border-radius:var(--r-md);
  background:color-mix(in srgb,var(--canvas) 88%,transparent); scrollbar-gutter:stable;
}
.score-scroll #abcScore { max-width:100%; }
.reading .score-scroll { touch-action:none; user-select:none; cursor:grab; overscroll-behavior:contain; }
.reading .score-scroll.moving, .reading .score-scroll.moving :deep(*) { cursor:grabbing !important; }
.score-edge { position:absolute; width:2px; margin-left:-1px; z-index:1; background:var(--accent); pointer-events:none; }
.score-edge button { position:absolute; left:-11px; height:24px; width:24px; padding:0; color:var(--t-stage); background:transparent; border:none; display:grid; place-items:center; border-radius:var(--r-sm); pointer-events:auto; user-select:none; touch-action:none; cursor:ew-resize; }
.score-edge.from button { top:0; }
.score-edge.to button { bottom:0; }
.score-edge i { display:grid; place-items:center; width:16px; height:18px; background:var(--accent); border-radius:var(--r-sm); box-shadow:0 0 0 1px var(--surface); }
.score-edge i::after { content:''; width:5px; height:8px; border-inline:1.5px solid currentColor; }
.score-edge button:is(:focus-visible,:hover,:active) i { width:20px; height:22px; }
.score-edge button:focus-visible { outline:2px solid var(--accent); outline-offset:1px; }
.score-page-field { font-variant-numeric:tabular-nums; color:var(--text2); }
.score-legend {
  gap:var(--sp-3); padding:0 5px; color:var(--text2); font-size:var(--fs-xs); min-height:16px;
  font-variant-numeric:tabular-nums; white-space:nowrap;
}
.score-live { overflow:hidden; }
.score-live > span:last-child { overflow:hidden; text-overflow:ellipsis; }
.score-live .pulse { background:var(--text3); }
.score-live .pulse.on { background:var(--success-text); }
.lg-item { flex:none; }
.score-spacer { flex:1; }
.hand-right { background:var(--accent-sky); }
.hand-left { background:var(--data-4); }
:deep(#abcScore .note[data-hand=right]) { color:color-mix(in srgb,var(--ink) 65%,var(--accent-sky)); }
:deep(#abcScore .note[data-hand=left]) { color:color-mix(in srgb,var(--ink) 65%,var(--data-4)); }
.btn.sm.active { border-color:color-mix(in srgb,var(--accent-sky) 38%,var(--hairline)); color:var(--accent-sky); background:color-mix(in srgb,var(--accent-sky) 8%,transparent); }
@container score (max-width:1130px) {
  .score-label, .score-short > span { display:none; }
  .score-toolbar .score-short { width:28px; padding:4px; }
}
@container score (max-width:840px) {
  .score-modes { display:none; }
  .score-mode-select { display:block; max-width:10em; }
  .score-track { max-width:none; }
  .score-legend { gap:var(--sp-2); }
  .lg-accidental { display:none; }
}
@container score (max-width:620px) {
  .score-toolbar, .score-practice { gap:var(--sp-1); }
  .score-pages { max-width:100%; overflow-x:auto; scrollbar-width:thin; }
  .score-practice { flex-wrap:wrap; }
  .score-transport { flex-basis:100%; }
  .score-pages { justify-content:space-between; width:100%; }
  .score-actions { gap:var(--sp-1); }
  .score-legend .score-live { display:none; }
  .score-hands, .score-mode-select, .score-fontsize { max-width:9em; }
}
@container score (max-width:420px) {
  .score-legend .lg-item:last-child, .score-legend .score-spacer { display:none; }
  .score-legend { overflow-x:auto; }
  .score-pages { overflow-x:auto; justify-content:flex-start; }
}


:deep(.score-empty) { color: var(--stone); font-size: var(--fs-md); padding: 18px 12px; line-height: 1.8; text-align: center; }


:deep(#abcScore .score-sheet > svg) { display:block; max-width:100%; height:auto; margin:0 auto; }
:deep(#abcScore.fu-paged .score-sheet:not(.sheet-visible)) { display:none; }
:deep(#abcScore .score-sheet) { width:100%; overflow-anchor:none; }
:deep(#abcScore .score-sheet + .score-sheet) { margin-top:10px; }
:deep(#abcScore.fu-paged .score-sheet) { margin-top:0; }
:deep(#abcScore [data-tick]) { cursor:pointer; }
:deep(#abcScore) { color: var(--ink) !important; background: transparent; }
:deep(#abcScore svg) { color: var(--ink) !important; }
:deep(#abcScore svg svg) { color: var(--ink) !important; }
:deep(#abcScore svg *) {
  stroke: currentColor !important;
  fill: currentColor !important;
}
:deep(#abcScore .fu-play *) { fill: var(--t-warn) !important; stroke: var(--t-warn) !important; }
:deep(#abcScore .fu-play .abcjs-notehead) { stroke: var(--t-stage) !important;   /* 琥珀底上的反相墨色：浅色档 data-3 是深琥珀 */ stroke-width: 2 !important; }
:deep(#abcScore .fu-play .abcjs-stem) { stroke: var(--t-warn) !important; stroke-width: 2.2 !important; }
:deep(#abcScore .jp-note) { color:var(--ink); }
:deep(#abcScore .tab-fret) { color:var(--ink); }
:deep(#abcScore svg text) { stroke:none !important; }
:deep(#abcScore svg.fu-edition [fill="none"]) { fill:none !important; }
:deep(#abcScore svg.fu-edition :is(circle,ellipse:not([fill="none"]))) { stroke:none !important; }
:deep(#abcScore svg.fu-edition .fu-harmony) { color:var(--accent-sky); }
:deep(#abcScore svg.fu-edition .fu-unassigned) { color:var(--t-warn); }
:deep(#abcScore.fu-paper svg.fu-edition .fu-harmony) { color:inherit; }
:deep(#abcScore svg.fu-edition .fu-lyric) { opacity:.83; }
:deep(#abcScore svg.fu-edition .note:hover) { cursor:pointer; color:var(--accent-sky); }
:deep(#abcScore .note:hover) { color:var(--accent-sky); }
:deep(#abcScore .abcjs-note) { cursor: pointer; }
:deep(#abcScore svg .abcjs-ending) { display: none; }
:deep(#abcScore svg .fu-bar-area) { fill:transparent !important; stroke:none !important; cursor:pointer; pointer-events:all; }
:deep(#abcScore svg .fu-current .fu-bar-area) { fill:color-mix(in srgb,var(--accent-sky) 9%,transparent) !important; }
:deep(#abcScore svg .fu-chosen .fu-bar-area) { fill:color-mix(in srgb,var(--accent) 13%,transparent) !important; stroke:var(--accent) !important; stroke-width:10; }
:deep(#abcScore svg .fu-playhead), :deep(#abcScore svg .fu-guide) {
  fill:none !important; pointer-events:none; stroke-width:22; stroke:var(--accent-sky) !important;
}
:deep(#abcScore svg .fu-guide) { stroke:currentColor !important; stroke-width:13; stroke-dasharray:32 24; opacity:.22; }
:deep(#abcScore:not(.fu-grid) svg .fu-guide), :deep(#abcScore.fu-no-cursor svg .fu-playhead) { display:none; }
:deep(#abcScore.fu-no-cursor svg .fu-current:not(.fu-chosen) .fu-bar-area) { fill:transparent !important; }
:deep(#abcScore.fu-paper) { --ink:#16243b; background:#fffefa; border-radius:var(--r-sm); } /* ui-tokens-allow fixed paper */

/* 分页预览弹窗 */
.pv-overlay {
  position: fixed; inset: 0; z-index: var(--z-modal);
  background: rgba(10, 10, 10, 0.28);
  display: flex; align-items: center; justify-content: center;
  padding: 30px;
}
.pv-card {
  width: 780px; max-width: 96vw; max-height: 88vh;
  background: var(--canvas); border: 1px solid var(--hairline);
  border-radius: var(--r-lg); box-shadow: var(--shadow-lg);
  display: flex; flex-direction: column; overflow: hidden;
}
.pv-head {
  display: flex; align-items: center; justify-content: space-between;
  padding: 12px 16px; border-bottom: 1px solid var(--hairline);
  font-size: var(--fs-lg); font-weight: 700; color: var(--ink);
  flex: none;
}
.pv-body { flex: 1; overflow-y: auto; padding: 14px 16px; display: flex; flex-direction: column; gap: var(--sp-4); }
.pv-page { border: 1px solid var(--hairline); border-radius: var(--r-md); overflow: hidden; }
.pv-page-name { font-size: var(--fs-xs); color: var(--stone); padding: 5px 10px; border-bottom: 1px solid var(--hairline); }
.pv-page img { width: 100%; display: block; background: var(--canvas); }
.split-body { display:flex; align-items:flex-start; gap:var(--sp-2); flex:1; overflow:auto; padding:14px 16px; }
:deep(.split-body .split-sheet) { flex:1; min-width:0; }
:deep(.split-body svg) { max-width:100%; height:auto; display:block; margin:0 auto; background:var(--canvas); color:var(--ink); }
:deep(.split-body .note:hover) { color:var(--accent); }

/* 乐谱分页预览：单页查看 + 缩略图条 */
.pv-overlay .pv-viewer-card { width: min(1440px, 96vw); height: 92dvh; max-height: 100%; background: var(--canvas) !important; }
.pv-viewer-card .pv-body { min-height:0; overflow:hidden; }
.pv-viewer-card .pv-head { flex-wrap:wrap; gap:var(--sp-2); }
.pv-viewer-card .pv-title { white-space:nowrap; }
.pv-title { display: flex; align-items: baseline; gap: var(--sp-2); min-width: 0; }
.pv-title small { color: var(--text3); font-family: var(--font-num); font-size: var(--fs-xs); }
.pv-head-actions { display: flex; align-items: center; gap: var(--sp-2); flex-wrap:wrap; justify-content:flex-end; }
.score-pop :focus-visible,.pv-overlay button:focus-visible { outline:2px solid var(--accent); outline-offset:1px; }
@media(max-width:760px),(max-height:520px){
  .pv-overlay { padding:var(--sp-2); }
  .pv-head { padding:var(--sp-2); gap:var(--sp-2); flex-wrap:wrap; max-height:40dvh; overflow:auto; }
  .pv-head-actions { gap:var(--sp-1); }
  .score-pop { max-height:min(45dvh,360px); }
}
.pv-viewer { flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; gap: var(--sp-2); padding: 14px 8px; background: color-mix(in srgb, var(--canvas) 60%, transparent); border-radius: var(--r-md); }
.pv-paper { flex: 1; min-width: 0; height: 100%; min-height:0; box-sizing:border-box; overflow:auto; overscroll-behavior:contain; background: #fff; border-radius: var(--r-sm); box-shadow: 0 10px 30px rgba(0,0,0,.18); padding: 10px; } /* ui-tokens-allow 分页预览纸面（导出所见即所得，固定纸白） */
.pv-paper img { width: 100%; height: auto; max-height:none; display:block; }
.pv-paper.fit img { height:100%; object-fit:contain; }
.pv-paper:focus-visible { outline:2px solid var(--accent); outline-offset:1px; }
.pv-arrow { flex: none; width: 34px; height: 46px; border: 1px solid var(--hairline); border-radius: var(--r-md); background: color-mix(in srgb, var(--surface) 80%, transparent); color: var(--text2); display: grid; place-items: center; cursor: pointer; }
.pv-arrow:hover:not(:disabled) { color: var(--accent-sky); border-color: color-mix(in srgb, var(--accent-sky) 35%, var(--hairline)); }
.pv-arrow:disabled { opacity: .3; cursor: default; }
.pv-thumbs { flex: none; display: flex; gap: var(--sp-2); overflow-x: auto; padding: 8px 2px 2px; }
.pv-thumb { position: relative; width: 74px; height: clamp(42px, 10vh, 100px); flex: none; padding: 0; border: 1px solid var(--hairline); border-radius: var(--r-sm); overflow: hidden; background: #fff; cursor: pointer; opacity: .72; } /* ui-tokens-allow 缩略图纸面 */
.pv-thumb.on { border-color: var(--accent-sky); opacity: 1; box-shadow: 0 0 0 1px color-mix(in srgb, var(--accent-sky) 35%, transparent); }
.pv-thumb img { width: 100%; height: 100%; object-fit: contain; display: block; }
.pv-thumb span { position: absolute; right: 3px; bottom: 3px; min-width: 16px; height: 16px; line-height: 16px; border-radius: var(--r-sm); background: color-mix(in srgb, var(--canvas) 72%, transparent); color: var(--text2); font: var(--fs-xs) var(--font-num); text-align: center; }

</style>
