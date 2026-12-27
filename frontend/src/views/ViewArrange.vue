<script setup>
// P1-1b 编排时间线（ViewArrangement）：clip 视图 + 标尺/小节网格 + markers/regions + 播放头。
// 模型在 core/arrange.js（纯函数，13 测例）；时间轴换算走 C4 TimelineModel。
// 本轮交互：选中/拖拽移动（含跨轨）/拖边缩放/按播放头切分/删除/静音/加标记/加区间/双击聚焦编辑页。
import { ref, computed, onActivated, onDeactivated, onMounted, onBeforeUnmount, nextTick, watch } from 'vue';
import ChordStrip from '../components/arrange/ChordStrip.vue';
import ReferenceCompare from '../components/arrange/ReferenceCompare.vue';
import { selectionWindow, recalculateHarmony, exportArrangementTracks, laneDestinations, previewIndex } from '../core/arrange_review.js';
import ClipRoll from '../components/arrange/ClipRoll.vue';
import { clipLocked, joinClips } from '../core/arrange_detail.js';
import { detectHarmony, protectChords, readChords, writeChords, markerChord } from '../core/chord_track.js';
import Icon from '../components/Icon.vue';
import ArrangeVoices from '../components/ArrangeVoices.vue';
const showVoices = ref(false);
import { useAppStore } from '../stores/app';
import { t } from '../core/i18n.js';
import { arrangedMidiTracks, independentClipTracks } from '../core/arrange_midi.js';
import { buildChannelState, encodeMidi, midiSongOptions } from '../core/midi.js';
import { protectWrite } from '../core/updateGuard';
import { recordExport } from '../core/export_history.js';
import { themeColor, trackColorOf } from '../core/palette.js';
import { ensureAudio } from '../audio.js';
import { timelineOfSong, iterBars, barBeatOf, tickOfBarBeat, secOfTick, tickOfSec } from '../core/timeline.js';
import { squirclePath } from '../core/canvas_shape.js';
// P1-13 B1：手势状态机（拖动/拖边/框选/平移/点击的判定与阈值统一走 core/gesture.js）
import { createGestureState, beginGesture, updateGesture, endGesture, INTENTS } from '../core/gesture.js';
// P1-13 B2：撤销/重做走统一历史栈 + C1 命令注册表（菜单/命令面板/快捷键同一份）
import { createTabbedHistoryRegistry } from '../core/history_stack.js';
import { commands } from '../core/commands.js';
import {
  createArrangeState, addClip, resizeClip, clipSelection, copyClips, moveClips, removeClips, splitClips, patchClips,
  setTrackFlags, addMarker, addRegion, clipLen, findClip, focusRangeOfClip,
  readArrangeFromSong, writeArrangeToSong, defaultArrangeState,
} from '../core/arrange.js';

import { previousArrange } from '../core/studio_checkpoints.js';
import { rememberEdit, reflectEdit } from '../core/studio_history.js';
import StudioParts from '../components/arrange/StudioParts.vue';
import SampleWorkbench from '../components/arrange/SampleWorkbench.vue';
const showSampler = ref(false);
const app = useAppStore();
const song = computed(() => (app.currentSong && app.currentSong.song) || null);
const wrap = ref(null);
const cv = ref(null);
const state = ref(createArrangeState({}));
const selection = ref(new Set());
const selected = computed(() => selection.value.values().next().value || '');
const primary = computed(() => findClip(state.value, selected.value));
const selectedClips = computed(() => clipSelection(state.value, selection.value));
const independent = ref(false);
const selectedGroup = computed(() => selectedClips.value.some(c => !!c.groupId));
const gridTicks = computed(() => snap.value ? Math.max(1,Math.round((song.value?.tpb || 480)*4/division.value)) : 1);
function select(ids = []) {
  const valid=new Set(clipSelection(state.value, ids).map(c => c.id));
  selection.value = new Set([...ids].filter(id=>valid.has(id)).concat([...valid]));
}
function setSelection(ids = []) {
  select(ids);
  draw();
}
function selectAll() { setSelection(state.value.clips.map(c => c.id)); }
function clearSelection() { closeCtx(); setSelection(); }
function commit(next) {
  if (!next || state.value === next || !song.value || frozen.value) return;
  if (next.clips.some(c=>selection.value.has(c.id)&&clipLocked(next,c))) return;
  pushHistory();
  state.value = next;
}
function setGroup(group) {
  if (!selection.value.size) return;
  commit(patchClips(state.value, selection.value, { groupId:group ? crypto.randomUUID() : '' }));
}
function nudge(ticks, rows = 0) { commit(moveClips(state.value, selection.value, ticks, rows)); }
function changeProperty(key, event) {
  const clip = primary.value;
  if (!clip) return;
  const input = event.target;
  if (key === 'name' || key === 'color') {
    const value = key === 'name' ? input.value.trim().slice(0,120) : input.value;
    if (key === 'name' && value === clip.name) return;
    commit(patchClips(state.value,selection.value,{[key]:value}));
    return;
  }
  const value = input.valueAsNumber;
  const previous = key === 'length' ? clipLen(clip) : clip[key];
  if (!Number.isSafeInteger(value) || value < (key === 'length' ? 1 : 0) || value > 0x0fffffff) {
    input.value = previous;
    return;
  }
  if (value === previous) return;
  if (key === 'startTick') nudge(value-previous);
  else if (selection.value.size === 1) {
    const patch = key === 'length' ? {endTick:clip.startTick+value} : {offsetTick:value};
    commit(patchClips(state.value,selection.value,patch));
  }
}
const zoom = ref(0.12);      // 每 tick 像素
const snap = ref(true);
const arrCtx = ref(null);
const refRevision=ref(0);
const refAudio = computed(() => {void refRevision.value;return song.value?.arrange?.audio||null;});
const referencePosition = ref(null);
let previews = new WeakMap();
const HEADER_W = 160;
const scrollX = ref(0);      // tick
const rowH = 56;
const RULER_H = 26;
let raf = 0;
let gs = createGestureState();       // 当前指针手势（P1-13）
let dragCtx = null;                  // 拖动上下文：clip 原值 + 命中边缘
// P1-13：**分标签页独立撤销栈** —— 每个曲目一个快照栈，切走再切回仍能撤销/重做
const tabHist = createTabbedHistoryRegistry({ limit: 60, maxTabs: 16, clone:value => value });
function tabKey() { return String(app.currentId || 'default'); }
let lastTabKey = tabKey();
let hist = tabHist.forTab(tabKey());
const scrollByTab = new Map();   // 每个标签的横向滚动位置（tick）
const histDepth = ref({ undo: 0, redo: 0 });
const cmdOffs = [];

// Only source tracks created by this view may follow an arrangement undo.
// Timeline state is immutable here. Keep references to the owned MIDI sources
// instead of copying every note into each of the sixty history entries.
const created = new WeakMap();

const step = ref('arrange');
const division = ref(8);
const root = ref(null);
const sourceIndex = computed(() => Number((primary.value?.sourceTrackId || primary.value?.trackId || 't-1').slice(1)));
const sourceTrack = computed(() => song.value?.tracks[sourceIndex.value]);
const activeMix = computed(() => app.tracks[sourceIndex.value]);
const frozen = computed(() => selectedClips.value.some(c=>clipLocked(state.value,c)));
const noteSelection = ref([]);
const revision = ref(0);
const destinations=computed(()=>laneDestinations(state.value,selectedClips.value,primary.value?.trackId));
function changeLane(event) {
  const row=destinations.value.find(tr=>tr.id===event.target.value);
  if (row && !row.disabled) nudge(0,row.delta);
  event.target.value=primary.value?.trackId;
}
const recalculation=computed(()=>{
  void revision.value;
  return selectionWindow(primary.value,sourceTrack.value,step.value==='review'?noteSelection.value:[]);
});
function analyseSelection(){
  const next=recalculateHarmony(song.value,state.value,harmony.value,recalculation.value);
  if(next!==harmony.value)writeHarmony(next);
}
watch(selected,()=>{noteSelection.value=[];},{flush:'sync'});
function chooseStep(mode,clip) {
  cancelDrag();
  closeCtx();
  if (mode==='review') {
    const current=clip||primary.value||state.value.clips.find(c=>c.startTick<=playTick.value&&c.endTick>playTick.value)||state.value.clips[0];
    if (!current) return;
    if (selected.value!==current.id) select([current.id]);
    if (xOfTick(current.endTick)<HEADER_W||xOfTick(current.startTick)>(root.value?.clientWidth||800))
      scrollX.value=Math.max(0,current.startTick-12/zoom.value);
  }
  step.value=mode;
  nextTick(draw);
}
function seek(tick){
  if (!song.value) return;
  const position=Math.max(0,Math.min(tick,song.value.totalTicks));
  app.seekSec(song.value.baseSec(position));
  if (xOfTick(position)<HEADER_W||xOfTick(position)>(root.value?.clientWidth||800)-16)
    scrollX.value=Math.max(0,position-48/zoom.value);
}
function pan(ticks) {
  scrollX.value=Math.min(totalTicks.value,Math.max(0,scrollX.value+ticks));
}
function jumpBar(event) {
  if (timeline.value) seek(tickOfBarBeat(timeline.value,Math.max(0,event.target.valueAsNumber-1)));
}
const bar = computed(()=>timeline.value?barBeatOf(timeline.value,playTick.value):null);
function auditionRange([a,b]) {
  if (app.practice?.start===a&&app.practice?.end===b) app.clearPracticeLoop();
  else if (app.setPracticeLoop(a,b)&&!app.playing) app.togglePlay();
}
function joinSelected(){
  const next=joinClips(state.value,selection.value);
  if(!next)return;
  const id=selectedClips.value.slice().sort((a,b)=>a.startTick-b.startTick)[0].id;
  commit(next);
  select([id]);
}
// Only the MIDI arrays touched by a gesture participate in its history entry.
// Source edits remain linked for linked copies and isolated for detached ones.
function restoreMidi(owner,edits) {
  if (!edits?.length) return;
  for (const {index,uid,...fields} of edits) {
    Object.assign(owner.tracks[index],fields);
    if (fields.notes) {
      owner.tracks[index].waitingForNotes=!fields.notes.length;
      if (app.tracks[index]) app.tracks[index].noteCount=fields.notes.length;
    }
  }
  owner.chanStateAt=buildChannelState(owner.tracks);
  let tail=0;
  for (const tr of owner.tracks) for(const n of tr.notes||[]) tail=Math.max(tail,n.end);
  owner.playbackTailStart=tail;
  revision.value++;
}
function midiEdit(edits,picked) {
  if (!edits.length||!song.value) return;
  pushHistory(edits);
  restoreMidi(song.value,edits);
  if(picked)noteSelection.value=picked;
  state.value={...state.value};
}
function patchSource(fields,picked) {
  if (frozen.value||!sourceTrack.value)return;
  midiEdit([{index:sourceIndex.value,...fields}],picked);
}
function analysedChords() {
  const owner=song.value;
  if(!owner?.tracks?.length)return [];
  const tracks=arrangedMidiTracks(owner,state.value,{notesOnly:true});
  return detectHarmony({tracks,tpb:owner.tpb,totalTicks:owner.totalTicks,sigMap:owner.sigMap});
}
const harmony = computed(()=>{
  if (!song.value) return [];
  void revision.value;
  const saved=readChords(song.value.tracks);
  return saved.length?saved:analysedChords();
});
function writeHarmony(markers){
  const edits=[];
  for (const [index,tr] of song.value.tracks.entries()) {
    if (!index||tr.events?.some(markerChord)) edits.push({index,events:writeChords(tr.events,index===0?markers:[])});
  }
  midiEdit(edits);
}
function analyseHarmony(){writeHarmony(protectChords(analysedChords(),harmony.value));}

function snapshotArrange(edits=[]) {
  const owner = song.value;
  return {
    layout: JSON.parse(JSON.stringify(state.value)),
    edits: edits.map(({index,...patch})=>{
      const tr=owner.tracks[index];
      const fields={index,uid:tr.uid};
      for(const field of ['notes','events','ccs']) if(field in patch)fields[field]=tr[field]||[];
      return fields;
    }),
    picked:[...noteSelection.value],
    selection: [...selection.value],
    sources: (owner?.tracks || []).filter(tr => created.get(owner)?.has(tr.uid)),
  };
}
function syncSources(owner) {
  owner.chanStateAt = buildChannelState(owner.tracks);
  const item = app.currentSong;
  if (item?.song !== owner) return;
  if (item.meta) item.meta.tracks = owner.tracks.length;
  if (app.tracks.length > owner.tracks.length) app.tracks.splice(owner.tracks.length);
  for (let i = app.tracks.length; i < owner.tracks.length; i++) {
    const tr = owner.tracks[i];
    app.tracks.push({ index:i,name:tr.name,ch:tr.ch,program:tr.program,origProgram:tr.program,
      isDrum:tr.isDrum,vol:1,mute:false,solo:false,pan:0,noteCount:tr.notes.length,
      color:trackColorOf(tr,i,{total:owner.tracks.length,seed:owner.name || ''}) });
  }
}
function restoreSources(owner, snap, layout) {
  const owned = created.get(owner);
  if (!owned) return;
  const wanted = new Set(snap.sources.map(tr => tr.uid));
  // Do not renumber tracks appended later by the editor, or remove a source
  // the user has since changed. Its empty lane can safely stay in the project.
  let tail;
  while ((tail = owner.tracks.at(-1)) && owned.has(tail.uid) && !wanted.has(tail.uid) &&
    owned.get(tail.uid) === JSON.stringify([tail.name,tail.notes,tail.ccs,tail.events])) owner.tracks.pop();
  for (const tr of snap.sources) if (tr.index === owner.tracks.length) owner.tracks.push(tr);
  const present = new Set(layout.tracks.map(lane => lane.id));
  for (const [i,tr] of owner.tracks.entries()) {
    if (!present.has('t'+i) && (tr.uid || owner.studioId)) {
      layout.tracks.push({id:'t'+i,name:tr.name,color:tr.color || '',mute:false,solo:false,height:56});
    }
  }
  syncSources(owner);
}
function syncHist() { histDepth.value = hist.depth(); }
/** 在修改**之前**调用：记下当前状态，供撤销恢复 */
function pushHistory(edits=[]) {
  hist.push(snapshotArrange(edits)); syncHist();
  const owner = song.value;
  rememberEdit(owner,'arrange',() => owner === song.value && undoArrange(),() => owner === song.value && redoArrange(),
    (doc,offset) => owner === song.value && previousArrange(doc,hist.peekUndo(offset),created.get(owner)));
}
function applyArrange(snap) {
  if (!snap) return false;
  const layout = createArrangeState(snap.layout);
  restoreSources(song.value,snap,layout);
  restoreMidi(song.value,snap.edits);
  state.value = layout;
  select(snap.selection);
  noteSelection.value=snap.picked||[];
  if (!primary.value) step.value='arrange';
  draw();
  return true;
}
function undoArrange() {
  if (!hist.canUndo()) return false;
  applyArrange(hist.undo(snapshotArrange(hist.peekUndo(0)?.edits)));
  reflectEdit(song.value,'arrange','undo');
  syncHist();
  return true;
}
function redoArrange() {
  if (!hist.canRedo()) return false;
  applyArrange(hist.redo(snapshotArrange(hist.peekRedo(0)?.edits)));
  reflectEdit(song.value,'arrange','redo');
  syncHist();
  return true;
}
/** 键盘：交给 C1 命令表解析（Mod+Z / Mod+Shift+Z），保证与全局快捷键同一套 */
let arranging = true;
onActivated(() => { arranging = true; nextTick(draw); });
onDeactivated(() => { arranging = false; cancelDrag(); closeCtx(); });
function onArrangeKey(e) {
  if (!arranging || e.defaultPrevented || e.isComposing || e.target?.closest?.('input,select,textarea,[contenteditable=true]')) return;
  if (e.target?.closest?.('dialog, .arr-ctx, [role=dialog]') || document.querySelector('dialog[open]')) return;
  if (gs.active) {
    if (e.key === 'Escape') { e.preventDefault(); cancelDrag(); }
    return;
  }
  const hits = commands.byKeys(e);
  const cmd = hits.find((c) => c.area === 'arrange');
  if (!cmd) return;
  e.preventDefault();
  e.stopPropagation();
  commands.run(cmd);
}

const timeline = computed(() => {
  const s = song.value;
  if (!s) return null;
  try { return timelineOfSong(s); } catch (e) { return null; }
});
const totalTicks = computed(() => {
  const s = song.value;
  if (!s) return 0;
  const end = state.value.clips.reduce((last,c)=>Math.max(last,c.endTick),Math.max(s.totalTicks||0,1920*4));
  return end + 1920 * 2;
});
const playTick = computed(() => {
  const s = song.value, tl = timeline.value;
  if (!s || !tl) return 0;
  try { return Math.round(s.secToTick(referencePosition.value ?? app.curSec ?? 0)); } catch (e) { return 0; }
});
const clipCount = computed(() => state.value.clips.length);
const markerCount = computed(() => state.value.markers.length);
const regionCount = computed(() => state.value.regions.length);

let resetting = false;
function resetState() {
  previews=new WeakMap();
  referencePosition.value=null;
  // 切标签：先把**上一个**标签的滚动位置存起来，再换到该曲目的历史栈（**不清空**，切回可撤销）
  scrollByTab.set(lastTabKey, scrollX.value);
  const key = tabKey();
  lastTabKey = key;
  hist = tabHist.forTab(key);
  syncHist();
  const s = song.value;
  // P1-1c：优先恢复 song.arrange（会话内持久化），没有则按曲目生成默认编排
  resetting = true;
  try { state.value = readArrangeFromSong(s) || defaultArrangeState(s); }
  finally { resetting = false; }
  scrollX.value = Number(scrollByTab.get(key) || 0);
  step.value='arrange';
  noteSelection.value=[];
  dragCtx = null;
  gs = createGestureState();
  arrCtx.value = null;
  select();
  draw();
}
watch([song, () => song.value?.midiLaneRevision], () => { resetState(); });
// 同步保留编排快照，只延迟播放器的重排，避免快速切换曲目时把旧编排写到新曲。
let persistTimer = 0;
watch(state, () => {
  draw();
  clearTimeout(persistTimer);
  const owner = song.value;
  if (!owner || resetting) return;
  writeArrangeToSong(owner, state.value);
  app.totalSec = owner.totalSec;
  for (const tr of owner.tracks) if (!tr.notes?.length) tr.waitingForNotes = true;
  if (owner.studioId) owner.studioRev++;
  persistTimer = setTimeout(() => {
    if (song.value !== owner) return;
    try {
      // clip 是播放真源：编排改动后重排播放事件，移动/裁剪/静音立即能听到。
      const { player } = ensureAudio();
      const s = song.value;
      if (s) {
        const wasPlaying = !!player.playing;
        const tick = player.song ? (wasPlaying ? player.currentTick() : player.pausedTick) : 0;
        const {loop,loopStart,loopEnd}=player;
        player.load(s);
        player.setScale(app.tempo);
        if(loop&&loopEnd>loopStart)player.setLoop(true,loopStart,loopEnd);
        else if(app.loop)player.setLoop(true,0,s.totalTicks);
        if (tick > 0) player.seekTick(Math.min(tick, s.totalTicks || tick));
        if (wasPlaying) player.play();
      }
    } catch (e) {}
  }, 250);
}, { deep: true, flush: 'sync' });

function ensureCv() {
  const el = cv.value, w = wrap.value;
  if (!el || !w) return null;
  const W = w.clientWidth || 800;
  const rows = state.value.tracks.length;
  const H = Math.max(wrap.value ? wrap.value.clientHeight : 0, RULER_H + Math.max(160, rows * rowH + 48));
  const dpr = window.devicePixelRatio || 1;
  if (el.width !== Math.floor(W * dpr) || el.height !== Math.floor(H * dpr)) {
    el.width = Math.floor(W * dpr); el.height = Math.floor(H * dpr);
    el.style.height = H + 'px';
  }
  return { el, g: el.getContext('2d'), W, H, dpr };
}
function xOfTick(tick) { return HEADER_W + (tick - scrollX.value) * zoom.value; }
function tickOfX(x) { return scrollX.value + (x - HEADER_W) / zoom.value; }
function snapTick(tick) {
  if (!snap.value) return Math.round(tick);
  const step = gridTicks.value;
  return Math.max(0, Math.round(tick / step) * step);
}

function draw() {
  if(!arranging||step.value!=='arrange')return;
  const c = ensureCv();
  const s = song.value;
  if (!c) return;
  const { g, W, H, dpr } = c;
  const rows = dragCtx?.preview || state.value;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const bg = themeColor('--surface', '#14161c');
  const line = themeColor('--hairline', 'rgba(255,255,255,.08)');
  const strong = themeColor('--border-strong', 'rgba(255,255,255,.18)');
  const ink = themeColor('--text', '#e8e8ea');
  const muted = themeColor('--muted', '#9aa0aa');
  const brand = themeColor('--brand', '#5b8def');
  const accent = themeColor('--brand-coral', '#e06c75');
  g.clearRect(0, 0, W, H);
  g.fillStyle = bg; g.fillRect(0, 0, W, H);
  if (!s) {
    g.fillStyle = muted; g.font = '13px system-ui'; g.fillText(t('还没有载入曲目'), 16, 24);
    return;
  }
  const tl = timeline.value;
  // 标尺 + 小节线
  g.fillStyle = themeColor('--surface-soft', '#1b1e26');
  g.fillRect(0, 0, W, RULER_H);
  g.font = '10px system-ui'; g.textAlign = 'left'; g.textBaseline = 'middle';
  if (tl) {
    let bars = [];
    try { bars = iterBars(tl, Math.max(0, scrollX.value), scrollX.value + W / zoom.value); } catch (e) { bars = []; }
    for (const bar of bars) {
      const x = Math.round(xOfTick(bar.tick)) + 0.5;
      if (x < -40 || x > W + 40) continue;
      g.strokeStyle = strong;
      g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke();
      g.fillStyle = muted;
      g.fillText(String(bar.bar + 1), x + 3, 12);
      // 拍线
      g.strokeStyle = line;
      const beat = bar.ticks / Math.max(1, bar.num);
      for (let k = 1; k < bar.num; k++) {
        const bx = Math.round(xOfTick(bar.tick + k * beat)) + 0.5;
        if (bx < -5 || bx > W + 5) continue;
        g.beginPath(); g.moveTo(bx, RULER_H); g.lineTo(bx, H); g.stroke();
      }
    }
  }
  // 参考音频条（只画时间范围与名字；不进入 MIDI 混音）
  if (refAudio.value) {
    const y = H - 22;
    g.fillStyle = themeColor('--surface-soft', '#1b1e26'); g.fillRect(0, y, W, 22);
    g.fillStyle = themeColor('--accent-sky', '#69c8f0');
    g.font = '10px system-ui'; g.textAlign = 'left';
    g.fillText(t('参考音频') + ' · ' + refAudio.value.name, HEADER_W + 6, y + 14);
    const delay=(refAudio.value.offsetMs||0)/1000;
    const begin=tl?xOfTick(tickOfSec(tl,Math.max(0,delay))):HEADER_W;
    const end = tl ? tickOfSec(tl,Math.max(0,(refAudio.value.duration||0)+delay)) : 0;
    const x2 = Math.min(W, xOfTick(end));
    if (x2>Math.max(HEADER_W,begin))g.fillRect(Math.max(HEADER_W,begin),y,x2-Math.max(HEADER_W,begin),2);
  }
  // 轨道行 + clip
  const byLane=new Map();
  for(const clip of rows.clips){
    if(xOfTick(clip.startTick)>W||xOfTick(clip.endTick)<HEADER_W)continue;
    if(!byLane.has(clip.trackId))byLane.set(clip.trackId,[]);
    byLane.get(clip.trackId).push(clip);
  }
  rows.tracks.forEach((tr, i) => {
    const y = RULER_H + i * rowH;
    g.fillStyle = i % 2 ? themeColor('--surface-soft', '#1b1e26') : bg;
    g.fillRect(0, y, W, rowH);
    g.strokeStyle = line;
    g.beginPath(); g.moveTo(0, y + 0.5); g.lineTo(W, y + 0.5); g.stroke();
    // 轨道名（左侧固定 96px 区域用半透明底遮住内容）
    g.fillStyle = themeColor('--surface', '#14161c');
    g.fillRect(0, y, HEADER_W, rowH);
    g.fillStyle = tr.mute ? muted : ink;
    g.font = '11px system-ui';
    g.fillText('', 8, y + 16);
    for (const clip of byLane.get(tr.id)||[]) {
      const x0 = xOfTick(clip.startTick), x1 = xOfTick(clip.endTick);
      if (x1 < 0 || x0 > W) continue;
      const left = Math.max(HEADER_W, x0), right = Math.min(W, x1);
      if (right <= left) continue;
      const sel = selection.value.has(clip.id);
      if (clip.muted) g.globalAlpha = 0.35;
      const r = 7;
      const trackColor = /^#[0-9a-f]{6}$/i.test(clip.color) ? clip.color : tr.color || app.tracks[Number(tr.id.slice(1))]?.color || themeColor('--accent-sky', '#69c8f0');
      squirclePath(g, left, y + 7, right - left, rowH - 14, r);
      g.save();
      g.globalAlpha *= sel ? .34 : .18;
      g.fillStyle=trackColor;
      g.fill();
      g.restore();
      g.strokeStyle = trackColor;
      g.lineWidth = sel ? 2 : 1; g.stroke(); g.lineWidth = 1;
      // 迷你 MIDI 音符预览：trackId tN 对应原曲第 N 条轨，按 clip 源区间裁剪
      const srcTrack = s && s.tracks ? s.tracks[Number(String(clip.sourceTrackId || clip.trackId).replace(/^t/, ''))] : null;
      if (srcTrack && Array.isArray(srcTrack.notes) && srcTrack.notes.length) {
        const srcStart = clip.offsetTick;
        if(!previews.has(srcTrack.notes))previews.set(srcTrack.notes,previewIndex(srcTrack.notes));
        const innerTop = y + 24, innerBot = y + rowH - 9;
        g.save();
        g.beginPath(); g.rect(left + 1, innerTop, Math.max(1, right - left - 2), innerBot - innerTop); g.clip();
        g.globalAlpha *= sel ? .84 : .63;
        g.fillStyle = ink;
        for (const n of previews.get(srcTrack.notes)(clip,tickOfX(left),tickOfX(right))) {
          const nx = xOfTick(clip.startTick + (n.start - srcStart));
          const nw = Math.max(1.5, (n.end - n.start) * zoom.value);
          if (nx + nw < left || nx > right) continue;
          const pitch = Math.max(0, Math.min(127, n.midi));
          const ny = innerBot - 2 - (pitch / 127) * Math.max(6, innerBot - innerTop - 2);
          g.fillRect(nx, ny, nw, Math.max(1.5, Math.min(4, (innerBot - innerTop) / 22)));
        }
        g.restore();
      }
      // 标题与边缘握把
      g.fillStyle = ink; g.font = '11px system-ui'; g.textAlign = 'left';
      g.fillStyle = trackColor;
      g.fillRect(left+2, y+11, 3, rowH-22);
      g.fillStyle = ink;
      g.fillText((clip.groupId ? '⛓ ' : '') + (clip.name || clip.id), left + 9, y + 15, Math.max(1,right-left-14));
      g.fillStyle = 'rgba(255,255,255,.45)';
      g.fillRect(left + 2, y + 22, 2, rowH - 30);
    }
  });
  // 空白轨道区：专业编辑器不会把时间线截在最后一条轨，下面保留可滚动的空轨网格
  const tracksBottom = RULER_H + state.value.tracks.length * rowH;
  if (tracksBottom < H) {
    g.fillStyle = 'rgba(0,0,0,.06)';
    g.fillRect(0, tracksBottom, W, H - tracksBottom);
    g.strokeStyle = line;
    for (let yy = tracksBottom + rowH; yy < H; yy += rowH) {
      g.beginPath(); g.moveTo(0, yy + 0.5); g.lineTo(W, yy + 0.5); g.stroke();
    }
  }
  // regions + markers
  for (const rg of state.value.regions) {
    const x0 = xOfTick(rg.startTick), x1 = xOfTick(rg.endTick);
    if (x1 < 0 || x0 > W) continue;
    g.fillStyle = 'rgba(224,108,117,.10)';
    g.fillRect(Math.max(0, x0), RULER_H, Math.min(W, x1) - Math.max(0, x0), H - RULER_H);
  }
  // 标尺拖拽中的区间预览（P1-13：拖宽即框区间，松手才落地）
  if (gs && gs.active && gs.ruler && gs.moved && gs.start && gs.point) {
    const a = Math.min(gs.start.x, gs.point.x), b = Math.max(gs.start.x, gs.point.x);
    g.fillStyle = 'rgba(224,108,117,.16)';
    g.fillRect(Math.max(0, a), RULER_H, Math.min(W, b) - Math.max(0, a), H - RULER_H);
    g.strokeStyle = accent; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(a, RULER_H); g.lineTo(a, H); g.moveTo(b, RULER_H); g.lineTo(b, H); g.stroke(); g.lineWidth = 1;
  }
  for (const m of state.value.markers) {
    const x = xOfTick(m.tick);
    if (x < -10 || x > W + 10) continue;
    g.fillStyle = accent;
    g.beginPath(); g.moveTo(x, RULER_H); g.lineTo(x - 4, RULER_H - 7); g.lineTo(x + 4, RULER_H - 7); g.closePath(); g.fill();
    g.fillStyle = ink; g.font = '10px system-ui';
    g.fillText(m.title || '', x + 5, RULER_H - 13);
  }
  if (gs.active && gs.intent === INTENTS.MARQUEE && !gs.ruler && gs.moved) {
    const x = gs.start.x, y = gs.start.y;
    g.fillStyle = 'rgba(105,200,240,.16)';
    g.strokeStyle = brand;
    g.fillRect(x,y,gs.dx,gs.dy);
    g.strokeRect(x,y,gs.dx,gs.dy);
  }
}

function setZoom(mult) {
  const old = zoom.value;
  const w=(root.value?.clientWidth||800)-HEADER_W;
  const head=(playTick.value-scrollX.value)*old;
  const anchor=head>=0&&head<=w?head:w/2;
  zoom.value = Math.max(0.001, Math.min(2.4, old * mult));
  pan(anchor/old-anchor/zoom.value);
  draw();
}
function tickAt(x, y) {
  const row = Math.floor((y - RULER_H) / rowH);
  return { tick: Math.max(0, Math.round(tickOfX(x))), trackIndex: row };
}
function hitClip(x, y) {
  if (x < HEADER_W) return null;
  const { trackIndex } = tickAt(x, y);
  const tr = state.value.tracks[trackIndex];
  if (!tr) return null;
  const tick = tickOfX(x);
  const list = state.value.clips.filter((c) => c.trackId === tr.id);
  for (let i = list.length - 1; i >= 0; i--) {
    const c = list[i];
    if (tick >= c.startTick && tick <= c.endTick) {
      const edge = (xOfTick(c.startTick) > HEADER_W && Math.abs(xOfTick(c.startTick) - x) <= 6) ? 'start'
        : (Math.abs(xOfTick(c.endTick) - x) <= 6 ? 'end' : '');
      return { clip: c, edge };
    }
  }
  return null;
}
function cancelDrag() {
  gs = createGestureState();
  dragCtx = null;
  draw();
}
function onDown(e) {
  if (gs.active || e.button === 2) return;
  const rect = e.currentTarget.getBoundingClientRect();
  const x = e.clientX - rect.left, y = e.clientY - rect.top;
  if(x<HEADER_W)return;
  const inRuler = y < RULER_H && e.button !== 1;
  const hit = inRuler || e.button === 1 ? null : hitClip(x,y);
  const additive = e.ctrlKey || e.metaKey || e.shiftKey;
  dragCtx = null;
  if (hit) {
    if (additive) {
      const next = new Set(selection.value);
      const removing = next.has(hit.clip.id);
      for (const clip of clipSelection(state.value, [hit.clip.id])) {
        if (removing) next.delete(clip.id);
        else next.add(clip.id);
      }
      setSelection(next);
      if (removing) return;
    } else if (!selection.value.has(hit.clip.id)) select([hit.clip.id]);
    if (frozen.value) {draw();return;}
    const { trackIndex } = tickAt(x, y);
    dragCtx = { clipId:hit.clip.id, edge:selection.value.size > 1 ? '' : hit.edge,
      origStart:hit.clip.startTick, origEnd:hit.clip.endTick, trackIndex, base:state.value };
  } else if (!inRuler && !additive && e.button !== 1) select();
  // 命中交给手势状态机判 intent（边缘 6px 内 = resize，空白 = marquee，中键 = pan）
  const hitInfo = hit && {
    bounds: { left: Math.max(HEADER_W, xOfTick(hit.clip.startTick)), right: xOfTick(hit.clip.endTick) },
    edge: hit.edge,
  };
  beginGesture(gs, { point: { x, y }, hit: hitInfo, button: e.button, tool: 'select' });
  gs.ruler = inRuler;
  gs.pointerId = e.pointerId;
  gs.originRect = rect;
  gs.initialSelection = [...selection.value];
  gs.rulerStartTick = inRuler ? Math.max(0, Math.round(tickOfX(x))) : 0;
  gs.panLastX = x;
  try { e.currentTarget.setPointerCapture(e.pointerId); } catch (err) {}
  draw();
}
function onMove(e) {
  if (!gs.active || gs.pointerId !== e.pointerId) return;
  // The selection inspector may appear between pointerdown and the first move.
  const rect = gs.originRect;
  const x = e.clientX - rect.left, y = e.clientY - rect.top;
  updateGesture(gs, { x, y });
  if (!gs.moved) return;                       // 3px 阈值内还是"点击"
  if (gs.intent === INTENTS.PAN) {
    const d = x - (gs.panLastX == null ? gs.start.x : gs.panLastX);
    gs.panLastX = x;
    scrollX.value = Math.max(0, scrollX.value - d / zoom.value);
    draw();
    return;
  }
  if (gs.ruler) { draw(); return; }            // 标尺拖拽：onUp 落成区间（draw 里画预览带）
  if (!dragCtx) {
    const from = tickOfX(Math.min(gs.start.x,x)), to = tickOfX(Math.max(gs.start.x,x));
    const top = Math.min(gs.start.y,y), bottom = Math.max(gs.start.y,y);
    const ids = new Set(state.value.tracks.filter((tr,i) => {
      const rowTop = RULER_H + i * rowH;
      return rowTop + 7 < bottom && rowTop + rowH - 7 > top;
    }).map(tr => tr.id));
    const matches = state.value.clips.filter(c => ids.has(c.trackId) && c.startTick < to && c.endTick > from);
    setSelection([...gs.initialSelection,...matches.map(c => c.id)]);
    return;
  }
  const dTick = Math.round(gs.dx / zoom.value);
  // A preview is not project state. Commit once on release so cancel,
  // pointer loss and a long drag cannot produce dozens of player reloads.
  if (dragCtx.edge) {
    const origin = dragCtx.edge === 'start' ? dragCtx.origStart : dragCtx.origEnd;
    const tick = snapTick(origin+dTick);
    dragCtx.preview = tick === origin ? null : resizeClip(dragCtx.base,dragCtx.clipId,dragCtx.edge,tick);
  } else {
    const row = Math.floor((y-RULER_H)/rowH);
    dragCtx.preview = moveClips(dragCtx.base,selection.value,
      snapTick(dragCtx.origStart + dTick) - dragCtx.origStart, row-dragCtx.trackIndex);
  }
  draw();
}
function onUp(e) {
  if (!gs.active || gs.pointerId !== e.pointerId) return;
  const preview = dragCtx?.base === state.value ? dragCtx.preview : null;
  const wasActive = gs.active;
  const inRuler = gs.ruler;
  const rulerStart = gs.rulerStartTick || 0;
  const end = endGesture(gs);
  try { e.currentTarget.releasePointerCapture(e.pointerId); } catch (err) {}
  dragCtx = null;
  if (preview && end.moved) commit(preview);
  if (wasActive && inRuler) {
    if (end.moved && end.end) {
      // 标尺拖拽 = 框一个区间（比"加区间"按钮更直观；太短当点击）
      const tick2 = Math.max(0, Math.round(tickOfX(end.end.x)));
      const a = Math.min(rulerStart, tick2), b = Math.max(rulerStart, tick2);
      if (b - a >= Math.max(10, Math.round(zoom.value > 0 ? 20 / zoom.value : 10))) {
        pushHistory();
        state.value = addRegion(state.value, { name: 'R' + (regionCount.value + 1), startTick: a, endTick: b });
      }
    } else {
      // 点标尺 = seek
      try { const s = song.value; if (s && timeline.value) app.seekSec(secOfTick(timeline.value, rulerStart)); } catch (err) {}
    }
  }
  draw();
}
function onWheel(e) {
  e.preventDefault();
  if (e.ctrlKey) { setZoom(e.deltaY < 0 ? 1.15 : 0.87); return; }
  const dx = (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) / zoom.value;
  scrollX.value = Math.max(0, scrollX.value + dx);
  draw();
}
function onDblClick(e) {
  const rect = e.currentTarget.getBoundingClientRect();
  const hit = hitClip(e.clientX - rect.left, e.clientY - rect.top);
  if (hit) return chooseStep('review',hit.clip);
  const x = e.clientX - rect.left;
  if (!song.value || x < HEADER_W) return;
  const {tick,trackIndex} = tickAt(x,e.clientY-rect.top);
  const lane = state.value.tracks[trackIndex];
  if (!lane||lane.locked) return;
  const startTick = Math.max(0,snapTick(tick));
  const id = 'part-' + crypto.randomUUID();
  const clip = { id, trackId:lane.id, offsetTick:startTick, startTick,
    endTick:startTick + song.value.tpb * 4, name:lane.name };
  pushHistory();
  state.value = addClip(state.value,clip);
  setSelection([id]);
  chooseStep('review',clip);
}
function focusClip(clip) {
  const fr = focusRangeOfClip(clip);
  const match = /^t(\d+)$/.exec(fr.trackId);
  const trackIndex = match ? Number(match[1]) : song.value?.tracks.findIndex(t => t.name === fr.trackId);
  window.__fufumidiArrangeFocus = { ...fr, song:song.value, trackIndex, trackName: song.value?.tracks[trackIndex]?.name || '' };
  app.setView('edit');
}

/* ---- 专业编辑器交互：轨道 M/S、片段复制、右键菜单 ---- */
function toggleTrackFlag(tr, key) {
  pushHistory();
  state.value = setTrackFlags(state.value, tr.id, { [key]: !tr[key] });
  draw();
}
function duplicateSelected(detach = independent.value) {
  const clips = selectedClips.value;
  const owner = song.value;
  if (!owner || !clips.length || frozen.value) return;
  const sources = detach ? independentClipTracks(owner, clips, t(' 副本')) : null;
  if (detach && !sources) return app.toast(t('无法独立复制，请检查来源和剩余轨数。'),'warn');
  const batch = copyClips(state.value,selection.value,sources);
  if (!batch) return;
  pushHistory();
  if (sources) {
    if (!created.has(owner)) created.set(owner,new Map());
    for (const tr of sources) created.get(owner).set(tr.uid,JSON.stringify([tr.name,tr.notes,tr.ccs,tr.events]));
    owner.tracks.push(...sources);
    syncSources(owner);
  }
  state.value = batch.state;
  setSelection(batch.ids);
  if (sources && wrap.value) {
    const firstCopy = state.value.tracks.length - sources.length;
    nextTick(() => { if (wrap.value) wrap.value.scrollTop = RULER_H + firstCopy*rowH; });
  }
  const first = primary.value;
  if (first && xOfTick(first.startTick) >= (wrap.value?.clientWidth || 800)-40) {
    scrollX.value = Math.max(0,first.startTick - Math.round(30/zoom.value));
  }
  nextTick(draw);
}
function onCtx(e) {
  const rect = e.currentTarget.getBoundingClientRect();
  const hit = hitClip(e.clientX - rect.left, e.clientY - rect.top);
  if (!hit) { arrCtx.value = null; return; }
  if (!selection.value.has(hit.clip.id)) select([hit.clip.id]);
  arrCtx.value = { x: e.clientX, y: e.clientY, clipId: hit.clip.id };
  draw();
}
function closeCtx() { arrCtx.value = null; }
function ctxSplit() { splitAtPlayhead(); closeCtx(); }
function ctxDup(detach) { duplicateSelected(detach); closeCtx(); }
function ctxDelete() { deleteSelected(); closeCtx(); }
function ctxFocus() {
  const c = findClip(state.value, arrCtx.value && arrCtx.value.clipId);
  closeCtx();
  if (c) focusClip(c);
}
const exportingMidi = ref(false);
async function exportArrangement() {
  const s = song.value;
  if (!s || exportingMidi.value) return;
  const sourcePath = app.currentSong?.meta?.path || '';
  const name = String(s.name || 'song').replace(/\.midi?$/i, '') + '_arrange.mid';
  exportingMidi.value = true;
  try {
    const tracks = exportArrangementTracks(s,state.value,harmony.value);
    if (!tracks.some(tr => tr.notes.length)) return app.toast(t('没有可导出的编排片段'), 'warn');
    const data = encodeMidi(tracks,midiSongOptions(s));
    const save = window.fuBridge?.saveBinary;
    let path = '';
    if (save) {
      const r = await protectWrite(() => save({ name, data, sourcePath, saveCopy:true }));
      if (r?.canceled) return;
      if (!r?.ok) return app.toast(t('导出失败：') + (r?.error ? t(r.error) : ''), 'warn');
      path = r.path || '';
    } else {
      const a = document.createElement('a');
      a.download = name;
      a.href = URL.createObjectURL(new Blob([data],{type:'audio/midi'}));
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href),4000);
    }
    recordExport({kind:'MIDI',name,path});
    app.toast(t('已导出 MIDI'),'ok');
  } catch (e) {
    app.toast(t('导出失败：') + String(e?.message || e), 'warn');
  } finally { exportingMidi.value = false; }
}
/* ---- 工具条动作 ---- */
function splitAtPlayhead() {
  commit(splitClips(state.value,selection.value,playTick.value));
}
function deleteSelected() {
  if (!selection.value.size || frozen.value) return;
  commit(removeClips(state.value,selection.value));
  clearSelection();
}
function toggleClipMute() {
  if (!primary.value) return;
  commit(patchClips(state.value,selection.value,{muted:!primary.value.muted}));
}
function toggleMute() {
  const tr = state.value.tracks.find((x) => x.id === (findClip(state.value, selected.value) || {}).trackId);
  if (!tr) return;
  pushHistory();
  state.value = setTrackFlags(state.value, tr.id, { mute: !tr.mute });
  draw();
}
/** 6.3.1：参考音频轨（只作对齐参考；不改变 MIDI 片段） */
let refProbeId = 0;
async function pickReferenceAudio() {
  const target = song.value;
  if (!target) return;
  const id = ++refProbeId;
  const b = window.fuBridge;
  if (!b || !b.pickAudio) { app.toast(t('当前环境不支持选择音频'), 'warn'); return; }
  try {
    const path = await b.pickAudio();
    if (!path) return;
    let sec = 0;
    try {
      const probe = await b.audioDuration(path);
      if (probe?.ok && Number.isFinite(probe.seconds) && probe.seconds > 0) sec = probe.seconds;
    } catch (e) { console.warn('Reference duration unavailable', e); }
    if (target !== song.value || id !== refProbeId) return;
    if (!song.value.arrange) song.value.arrange = {};
    song.value.arrange.audio = { path, name: String(path).replace(/^.*[\\/]/, ''), duration: Number(sec) || 0 };
    if(target.studioId)target.studioRev++;
    refRevision.value++;
    referencePosition.value=null;
    app.toast(t('参考音频已加入编排'), 'ok');
    draw();
  } catch (e) { app.toast(t('参考音频载入失败：') + (e.message || e), 'warn'); }
}
function changeReference(offsetMs) {
  const owner=song.value;
  if(!owner?.arrange?.audio)return;
  if(offsetMs==null)delete owner.arrange.audio;
  else owner.arrange.audio={...owner.arrange.audio,offsetMs};
  if(owner.studioId)owner.studioRev++;
  refRevision.value++;
  draw();
}
function addMarkerHere() {
  const tl = timeline.value;
  let bar = 1;
  try { bar = tl ? Math.floor(tickOfSec(tl, secOfTick(tl, playTick.value) + 0.001) / 1) : 1; } catch (e) {}
  pushHistory();
  state.value = addMarker(state.value, { title: 'M' + (markerCount.value + 1), tick: playTick.value });
  void bar;
  draw();
}
function addRegionHere() {
  const tl = timeline.value;
  let span = 1920;
  try { if (tl) { const b = iterBars(tl, playTick.value, playTick.value + 1920 * 8); if (b.length > 1) span = b[1].ticks * 4; } } catch (e) {}
  pushHistory();
  state.value = addRegion(state.value, { name: 'R' + (regionCount.value + 1), startTick: playTick.value, endTick: playTick.value + span });
  draw();
}
function fitAll() {
  const w = wrap.value?.clientWidth || root.value?.clientWidth || 800;
  zoom.value = Math.max(0.001, (w - HEADER_W-12) / Math.max(1, totalTicks.value));
  scrollX.value = 0;
  draw();
}

let observer,themeObserver,resizeFrame=0;
// ensureCv writes canvas dimensions. Defer those writes until the next
// frame so adding a studio lane cannot retrigger the same resize delivery.
function queueResize(){
  if(resizeFrame)return;
  resizeFrame=requestAnimationFrame(()=>{resizeFrame=0;draw();});
}
watch(scrollX,draw);
watch(playTick,tick=>{
  if (!arranging||(!app.playing&&referencePosition.value===null)||gs.active||!root.value?.clientWidth)return;
  if (xOfTick(tick)>root.value.clientWidth-16||xOfTick(tick)<HEADER_W)
    scrollX.value=Math.max(0,tick-24/zoom.value);
});
onMounted(async () => {
  resetState();
  // E2E 钩子：分标签撤销栈隔离的断言入口（仅测试实例）
  if (window.fuBridge && window.fuBridge.e2e) {
    window.__fufumidiArrange = {
      depth: () => ({ ...histDepth.value }),
      key: () => tabKey(),
      markers: () => state.value.markers.length,
      clips: () => state.value.clips.length,
      undo: () => undoArrange(),
      redo: () => redoArrange(),
    };
  }
  await nextTick();
  fitAll();
  observer = new ResizeObserver(queueResize);
  themeObserver = new MutationObserver(draw);
  themeObserver.observe(document.documentElement,{attributes:true,attributeFilter:['class','style','data-theme']});
  if (wrap.value)observer.observe(wrap.value);
  // C1：编排页自己的撤销/重做命令（命令面板/快捷键/Menu 都查同一张表）
  cmdOffs.push(commands.register({
    id: 'arrange.undo', title: '撤销', area: 'arrange', keys: 'Mod+Z', undoable: true,
    when: () => hist.canUndo(), run: () => { undoArrange(); },
  }));
  cmdOffs.push(commands.register({
    id: 'arrange.redo', title: '重做', area: 'arrange', keys: 'Mod+Shift+Z', undoable: true,
    when: () => hist.canRedo(), run: () => { redoArrange(); },
  }));
  const actions = [
    ['selectAll','全选片段','Mod+A',selectAll,() => clipCount.value > 0],
    ['deselect','清除选区','Escape',clearSelection],
    ['duplicate','联动复制','Mod+D',() => duplicateSelected(false)],
    ['independent','独立复制','Mod+Shift+D',() => duplicateSelected(true)],
    ['remove','删除片段','Delete',deleteSelected],
    ['group','组合片段','Mod+G',() => setGroup(true),() => selection.value.size > 1],
    ['ungroup','取消组合','Mod+Shift+G',() => setGroup(false),() => selectedGroup.value],
    ['muteClip','静音片段','M',toggleClipMute],
    ['split','在播放头切分','S',splitAtPlayhead],
    ['left','片段左移','Left',() => nudge(-gridTicks.value)],
    ['right','片段右移','Right',() => nudge(gridTicks.value)],
    ['up','片段上移','Up',() => nudge(0,-1)],
    ['down','片段下移','Down',() => nudge(0,1)],
  ];
  for (const [id,title,keys,run,available] of actions) {
    cmdOffs.push(commands.register({
      id:'arrange.'+id, title, area:'arrange', keys, undoable:!['selectAll','deselect'].includes(id),
      when:() => arranging && step.value==='arrange' && !!song.value && (available ? available() : !!selected.value), run,
    }));
  }
  window.addEventListener('keydown', onArrangeKey);
});
onBeforeUnmount(() => {
  clearTimeout(persistTimer);
  refProbeId++;
  if (window.__fufumidiArrange) { try { delete window.__fufumidiArrange; } catch (e) {} }
  observer?.disconnect();themeObserver?.disconnect();
  if(resizeFrame)cancelAnimationFrame(resizeFrame);
  while (cmdOffs.length) { try { cmdOffs.pop()(); } catch (e) {} }
  window.removeEventListener('keydown', onArrangeKey);
});

</script>

<template>
  <div ref="root" class="arrange-page">
    <SampleWorkbench v-if="showSampler" />
    <div class="arr-toolbar card">
      <nav class="arr-steps" :aria-label="t('编排时间线')">
        <button data-guide="arrange-step" :aria-pressed="step==='arrange'" @click="chooseStep('arrange')">{{t('编排')}}</button>
        <button data-guide="review-step" :aria-pressed="step==='review'" :disabled="!clipCount" @click="chooseStep('review')">{{t('校对')}}</button>
      </nav>
      <button class="btn sm" :disabled="!song" @click="app.togglePlay()" :aria-label="app.playing?t('暂停'):t('播放')"><Icon :name="app.playing?'pause':'play'" :size="14"/></button>
      <button class="btn sm" :disabled="!song" :class="{on:app.loop}" @click="app.toggleLoop()">{{t('循环')}}</button>
      <label class="arr-position" v-if="bar">
        <input type="number" min="1" :aria-label="t('小节')" :value="bar.bar+1" @change="jumpBar"> · {{bar.beat+1}}
        <span>{{bar.num}}/{{bar.den}}</span>
      </label>
      <label class="arr-position"><input type="number" :aria-label="t('播放速度')" min="25" max="400" step="5" :value="Math.round(app.tempo*100)" @change="app.setTempo(($event.target.valueAsNumber||100)/100)">%</label>
      <span class="arr-stat">{{ clipCount }} {{ t('片段') }} · {{ markerCount }} {{ t('标记') }} · {{ regionCount }} {{ t('区间') }}</span>
      <span class="arr-grow"></span>
      <button class="btn sm" :class="{ on:showSampler }" :aria-pressed="showSampler" data-guide="arrange-sampler" @click="showSampler=!showSampler">{{ t('音 MAD 采样') }}</button>
      <button class="btn sm" :disabled="!song" :aria-pressed="showVoices" @click="showVoices=!showVoices">{{ t('声部拆分') }}</button>
      <button class="btn sm" data-guide="arrange-export-midi" :disabled="!song || exportingMidi" @click="exportArrangement">{{ t('导出编排 MIDI') }}</button>
      <button class="btn sm" @click="setZoom(1.2)">{{ t('放大') }}</button>
      <button class="btn sm" @click="setZoom(1 / 1.2)">{{ t('缩小') }}</button>
      <button class="btn sm" @click="fitAll">{{ t('全览') }}</button>
      <button class="btn sm" :class="{ on: snap }" @click="snap = !snap">{{ t('吸附') }}</button>
      <select v-model.number="division" class="arr-grid" :disabled="!snap" :aria-label="t('吸附网格')">
        <option v-for="d in [4,8,12,16,24,32,48,64]" :key="d" :value="d">1/{{d}}</option>
      </select>
      <button class="btn sm" data-guide="arrange-undo" :disabled="!histDepth.undo" @click="undoArrange">{{ t('撤销') }}</button>
      <button class="btn sm" data-guide="arrange-redo" :disabled="!histDepth.redo" @click="redoArrange">{{ t('重做') }}</button>
      <button class="btn sm" @click="pickReferenceAudio">{{ t('参考音频') }}</button>
      <template v-if="step==='arrange'">
      <button class="btn sm" :disabled="!clipCount" @click="selectAll">{{ t('全选片段') }}</button>
      <label class="arr-copy">
        <select class="select-input" v-model="independent" :aria-label="t('复制方式')">
          <option :value="false">{{ t('联动复制') }} · Ctrl+D</option>
          <option :value="true">{{ t('独立复制') }} · Ctrl+Shift+D</option>
        </select>
        <button class="btn sm" :disabled="!selected||frozen" @click="duplicateSelected()"
          :title="independent ? t('新建独立 MIDI 源轨，双击可单独编辑。') : t('共用原 MIDI 源轨，编辑音符会同步到所有引用。')">{{ t('复制片段') }}</button>
      </label>
      <button class="btn sm" :disabled="!selected||frozen" @click="splitAtPlayhead">{{ t('在播放头切分') }}</button>
      <button class="btn sm" :disabled="!selected" @click="toggleMute">{{ t('静音轨道') }}</button>
      <button class="btn sm" :disabled="!selected||frozen" @click="toggleClipMute">{{ t('静音片段') }}</button>
      <button class="btn sm" :disabled="!selected||frozen" @click="deleteSelected">{{ t('删除片段') }}</button>
      <button class="btn sm" @click="addMarkerHere">{{ t('加标记') }}</button>
      <button class="btn sm" @click="addRegionHere">{{ t('加区间') }}</button>
      <button class="btn sm" :disabled="selection.size<2 || !joinClips(state,selection)" @click="joinSelected">{{t('合并片段')}}</button>
      </template>
      <template v-else-if="primary">
        <select class="arr-grid arr-choice" :aria-label="t('片段')" :value="primary.id" @change="chooseStep('review',findClip(state,$event.target.value))">
          <option v-for="c in state.clips" :key="c.id" :value="c.id">{{c.name||c.trackId}} · {{c.startTick}}</option>
        </select>
        <button class="btn sm" @click="auditionRange([primary.startTick,primary.endTick])">{{t('循环片段')}}</button>
      </template>
    </div>
    <ReferenceCompare v-if="song&&refAudio" :audio="refAudio" :song="song"
      @position="referencePosition=$event" @offset="changeReference" @remove="changeReference(null)" />
    <ChordStrip v-if="song" :track="harmony" :tick="playTick" editable :range="recalculation"
      @seek="seek" @analyse="analyseHarmony" @local="analyseSelection" @change="writeHarmony" />
    <section v-if="primary && step==='arrange'" class="arr-properties card" data-guide="arrange-properties">
      <b>{{ t('片段属性') }} · {{ selection.size }}</b>
      <button class="btn sm" @click="chooseStep('review')">{{t('校对')}}</button>
      <template v-if="activeMix">
        <label>{{t('音量')}}<input type="range" min="0" max="1" step=".01" :value="activeMix.vol" @input="app.setTrackVol(sourceIndex,$event.target.valueAsNumber)"></label>
        <label>{{t('声像')}}<input type="range" min="-1" max="1" step=".01" :value="activeMix.pan" @input="app.setTrackPan(sourceIndex,$event.target.valueAsNumber)"></label>
      </template>
      <template v-if="!frozen">
      <label>{{t('移至轨道')}}
        <select class="arr-grid arr-choice" :value="primary.trackId" @change="changeLane" data-guide="arrange-destination">
          <option v-for="(tr,i) in destinations" :key="tr.id" :value="tr.id" :disabled="tr.disabled">{{i+1}} · {{tr.name||tr.id}}</option>
        </select>
      </label>
      <label v-if="selection.size === 1">{{ t('名称') }}
        <input class="text-input" :value="primary.name" maxlength="120" @change="changeProperty('name',$event)">
      </label>
      <label>{{ t('起点') }}
        <input type="number" min="0" :step="gridTicks" :value="primary.startTick" @change="changeProperty('startTick',$event)">
      </label>
      <template v-if="selection.size === 1">
        <label>{{ t('长度') }}
          <input type="number" min="1" :step="gridTicks" :value="clipLen(primary)" @change="changeProperty('length',$event)">
        </label>
        <label>{{ t('源偏移') }}
          <input type="number" min="0" :step="gridTicks" :value="primary.offsetTick" @change="changeProperty('offsetTick',$event)">
        </label>
      </template>
      <small class="muted">tick</small>
      <label>{{ t('颜色') }}
        <input type="color" :value="primary.color || '#69c8f0'" @change="changeProperty('color',$event)">
      </label>
      <button class="btn sm" :disabled="selection.size < 2" title="Ctrl+G" @click="setGroup(true)">{{ t('组合片段') }}</button>
      <button v-if="selectedGroup" class="btn sm" title="Ctrl+Shift+G" @click="setGroup(false)">{{ t('取消组合') }}</button>
      </template>
      <span v-else>{{t('轨道已锁定')}}</span>
      <button class="btn sm ghost" @click="clearSelection">{{ t('清除选区') }}</button>
    </section>
    <ArrangeVoices v-if="showVoices && song" />
    <ClipRoll v-if="primary&&sourceTrack&&step==='review'" :track="sourceTrack" :tracks="song.tracks" :clips="state.clips"
      :clip="primary" :revision="revision" :picked="noteSelection" :timeline="timeline" :grid="gridTicks" :tpb="song.tpb"
      :head="HEADER_W" :play-tick="playTick" :zoom="zoom" :left="scrollX" :locked="frozen"
      @patch="patchSource" @select="noteSelection=$event" @seek="seek" @pan="pan" @zoom="setZoom" @loop="auditionRange" />
    <div v-show="step==='arrange'" ref="wrap" class="arr-canvas-wrap card" data-guide="arrange-canvas">
      <canvas ref="cv" class="arr-canvas"
              @pointerdown="onDown" @pointermove="onMove" @pointerup="onUp" @pointercancel="cancelDrag" @lostpointercapture="gs.active && cancelDrag()"
              @dblclick="onDblClick" @wheel="onWheel" @contextmenu.prevent="onCtx" />
      <i v-if="song&&playTick>=scrollX&&xOfTick(playTick)<(root?.clientWidth||800)" class="arr-headline" :style="{left:xOfTick(playTick)+'px',height:Math.max((wrap?.clientHeight||0),RULER_H+state.tracks.length*rowH)+'px'}"></i>
      <div class="arr-heads">
        <div v-for="(tr, ti) in state.tracks" :key="tr.id" class="arr-head" :style="{ top: (RULER_H + ti * rowH) + 'px', height: rowH + 'px' }">
          <span class="arr-head-dot" :style="{ background: tr.color || app.tracks[Number(tr.id.slice(1))]?.color || 'var(--accent-sky)' }"></span>
          <b :title="tr.name">{{ tr.name || ('轨道 ' + (ti + 1)) }}</b>
          <button class="arr-ms" :class="{ on: tr.mute }" :title="t('静音')" @click.stop="toggleTrackFlag(tr, 'mute')">M</button>
          <button class="arr-ms" :class="{ on: tr.solo }" :title="t('独奏')" @click.stop="toggleTrackFlag(tr, 'solo')">S</button>
          <button class="arr-ms" :class="{on:tr.locked}" :aria-pressed="!!tr.locked" :title="t('锁定轨道')" :aria-label="t('锁定轨道')" @click.stop="toggleTrackFlag(tr,'locked')"><Icon :name="tr.locked?'lock':'unlock'" :size="11" /></button>
        </div>
      </div>
      <div v-if="!song" class="arr-empty">{{ t('还没有载入曲目') }}</div>
    </div>
    <StudioParts v-if="step==='arrange'&&song?.studioId" :song="song" :head="HEADER_W" :zoom="zoom" :scroll-x="scrollX" :play-tick="playTick" :snap="snap" />
    <div v-if="arrCtx" class="arr-ctx-mask" @click.self="closeCtx" @contextmenu.prevent="closeCtx">
      <Transition name="mnu">
      <div class="arr-ctx" :style="{ left: arrCtx.x + 'px', top: arrCtx.y + 'px' }">
        <button @click="ctxFocus"><Icon name="edit" :size="13" />{{ t('聚焦编辑') }}</button>
        <button @click="ctxSplit"><Icon name="cut" :size="13" />{{ t('在播放头切分') }}</button>
        <button @click="ctxDup(false)"><Icon name="copy" :size="13" />{{ t('联动复制') }}</button>
        <button @click="ctxDup(true)"><Icon name="copy" :size="13" />{{ t('独立复制') }}</button>
        <button class="danger" @click="ctxDelete"><Icon name="trash" :size="13" />{{ t('删除片段') }}</button>
      </div>
      </Transition>
    </div>
  </div>
</template>

<style scoped>
.arrange-page { container: arrange / inline-size; display: flex; flex-direction: column; gap: var(--sp-2); flex:1; min-height:0; min-width:0; overflow:auto; }
.arr-toolbar { display: flex; flex:none; max-height:clamp(110px,23vh,182px); overflow:auto; align-items: center; gap: var(--sp-2); padding: var(--sp-2) var(--sp-3); flex-wrap: wrap; }
.arr-stat { color:var(--muted); font-size:var(--fs-xs); white-space:nowrap; }
.arr-steps { display:flex; align-items:center; border-radius:var(--r-sm); padding:3px; background:var(--canvas); gap:2px; }
.arr-steps button { border:0; background:none; color:var(--text2); padding:5px 15px; font-weight:600; border-radius:var(--r-sm); cursor:pointer; }
.arr-steps [aria-pressed=true] { background:var(--accent-sapphire,var(--accent)); color:var(--on-accent,white); }
.arr-steps button:disabled { opacity:.38; cursor:default; }
.arr-position { display:flex; align-items:center; gap:var(--sp-1); color:var(--text2); font-size:var(--fs-sm); font-variant-numeric:tabular-nums; }
.arr-position span { color:var(--muted); padding-inline:4px; }
.arr-position input,.arr-grid { width:7ch; background:var(--canvas); color:var(--text); border:1px solid var(--hairline); border-radius:var(--r-sm); padding:4px; }
.arr-grid { width:auto; max-width:24ch; }
.arr-headline { position:absolute; width:1.5px; background:var(--accent-gold,#ffcb73); pointer-events:none; top:0; }
.arr-headline::before { content:''; position:absolute; left:-4px; border:5px solid transparent; border-top:8px solid var(--accent-gold,#ffcb73); }
.arr-properties input[type=range]{ width:88px; }
@media (max-width:1240px){.arr-stat{display:none}}
.arr-copy, .arr-properties, .arr-properties label { display:flex; align-items:center; gap:var(--sp-2); }
.arr-copy select { max-width: 24ch; width:auto; }
.arr-properties { flex:none; flex-wrap:wrap; font-size:var(--fs-sm); padding:var(--sp-2) var(--sp-3); }
.arr-properties label { color:var(--steel); }
.arr-properties input { width:16ch; padding:4px 7px; color:var(--ink); background:var(--canvas); border:1px solid var(--hairline); border-radius:var(--r-sm); }
.arr-properties input[type=number] { width:11ch; font-variant-numeric:tabular-nums; }
.arr-properties input[type=color] { width:32px; padding:2px; cursor:pointer; }
.arr-grow { flex: 1; }
.arr-canvas-wrap { position: relative; flex: 1; min-height: 136px; overflow: auto; padding: 0; }
.arr-canvas { display: block; width: 100%; cursor: pointer; touch-action:none; }
.arr-empty { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; color: var(--muted); }

.arr-heads { position: absolute; left: 0; top: 0; width: 160px; pointer-events: none; z-index: 3; }
.arr-head { position: absolute; left: 0; width: 160px; display: flex; align-items: center; gap: var(--sp-1); padding: 0 var(--sp-2); box-sizing: border-box; background: color-mix(in srgb, var(--surface) 72%, transparent); border-right: 1px solid var(--hairline); border-bottom: 1px solid var(--hairline); color: var(--text2); font-size: var(--fs-xs); pointer-events: none; }
.arr-head-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; }
.arr-head b { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; color: var(--text); }
.arr-ms { display:grid; place-items:center; padding:0; width: 19px; height: 18px; border: 1px solid var(--hairline); border-radius: var(--r-xs); background: transparent; color: var(--text3); font: 600 var(--fs-xs) var(--font-num); cursor: pointer; pointer-events: auto; }
.arr-ms:hover { color: var(--text); border-color: var(--accent-sky); }
.arr-ms.on { color: var(--canvas); background: var(--accent-sky); border-color: var(--accent-sky); }
.arr-hints { position: absolute; left: 168px; right: 8px; bottom: 5px; z-index: 4; pointer-events: none; color: var(--text3); font-size: var(--fs-xs); opacity: .8; }
.arr-ctx-mask { position: fixed; inset: 0; z-index: var(--z-ctx); }
.arr-ctx { position: fixed; min-width: 168px; padding: var(--sp-1); border: 1px solid color-mix(in srgb, var(--ornament) 32%, var(--hairline)); border-radius: var(--r-md); background-color: color-mix(in srgb, var(--surface) 88%, transparent); backdrop-filter: var(--glass-blur); box-shadow: var(--shadow-lg); display: flex; flex-direction: column; gap: 2px; }
.arr-ctx button { display: flex; align-items: center; gap: var(--sp-2); border: 0; border-radius: var(--r-sm); background: transparent; color: var(--text); padding: var(--sp-2) var(--sp-3); font-size: var(--fs-sm); text-align: left; cursor: pointer; }
.arr-ctx button:hover { background: color-mix(in srgb, var(--accent-sapphire) 14%, var(--surface)); }
.arr-ctx button.danger { color: var(--t-err); }
/* Fit transport and clip tools to the space left by the sidebar and player. */
@container arrange (max-width:1190px) {
  .arr-toolbar, .arr-properties { gap:var(--sp-1); padding:var(--sp-1) var(--sp-2); scrollbar-width:thin; }
  .arr-toolbar .btn, .arr-properties .btn, .arr-copy select, .arr-grid {
    padding:2px var(--sp-2); font-size:var(--fs-sm); min-height:26px; height:26px;
  }
  .arr-steps { padding:2px; }
  .arr-steps button { padding:3px var(--sp-2); font-size:var(--fs-sm); }
  .arr-stat { display:none; }
  .arr-copy, .arr-properties label { gap:var(--sp-1); }
  .arr-properties { flex-wrap:nowrap; overflow:auto hidden; }
  .arr-properties > * { flex:none; white-space:nowrap; }
}
@container arrange (max-width:850px) {
  .arr-toolbar .btn, .arr-properties .btn, .arr-copy select, .arr-grid { padding-inline:var(--sp-1); }
  .arr-toolbar { padding-inline:var(--sp-1); }
  .arr-copy select { max-width:18ch; }
}
</style>
