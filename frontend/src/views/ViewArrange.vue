<script setup>
// P1-1b 编排时间线（ViewArrangement）：clip 视图 + 标尺/小节网格 + markers/regions + 播放头。
// 模型在 core/arrange.js（纯函数，13 测例）；时间轴换算走 C4 TimelineModel。
// 本轮交互：选中/拖拽移动（含跨轨）/拖边缩放/按播放头切分/删除/静音/加标记/加区间/双击聚焦编辑页。
import { ref, computed, onActivated, onDeactivated, onMounted, onBeforeUnmount, nextTick, watch } from 'vue';
import ChordStrip from '../components/arrange/ChordStrip.vue';
import RegionStrip from '../components/arrange/RegionStrip.vue';
import ReferenceCompare from '../components/arrange/ReferenceCompare.vue';
import { selectionWindow, recalculateHarmony, exportArrangementTracks, laneDestinations, previewIndex } from '../core/arrange_review.js';
import ClipRoll from '../components/arrange/ClipRoll.vue';
import { clipLocked, joinClips } from '../core/arrange_detail.js';
import { detectHarmony, protectChords, readChords, writeChords, markerChord } from '../core/chord_track.js';
import Icon from '../components/Icon.vue';
import ArrangeVoices from '../components/ArrangeVoices.vue';
const showVoices = ref(false);
import { useAppStore } from '../stores/app';
import { useSingerStore } from '../stores/singer';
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
import { createGestureState, INTENTS } from '../core/gesture.js';
import { pointerDrag } from '../core/direct-manipulation.js';
import { trackOrder } from '../components/arrange/track_order.js';
import { midiLanesLocked } from '../core/studio_tracks.js';
import { focusMenuButton } from '../core/menu.js';
import { clipEdge } from '../core/editor_gesture.js';
// P1-13 B2：撤销/重做走统一历史栈 + C1 命令注册表（菜单/命令面板/快捷键同一份）
import { createTabbedHistoryRegistry } from '../core/history_stack.js';
import { commands } from '../core/commands.js';
import {
  createArrangeState, addClip, resizeClip, clipSelection, copyClips, dragClips, moveClips, removeClips, splitClips, patchClips,
  setTrackFlags, addMarker, addRegion, clipLen, findClip, focusRangeOfClip,
  readArrangeFromSong, writeArrangeToSong, defaultArrangeState,
} from '../core/arrange.js';

import { previousArrange } from '../core/studio_checkpoints.js';
import { rememberEdit, reflectEdit, studioHistory, runStudioEdit } from '../core/studio_history.js';
import StudioParts from '../components/arrange/StudioParts.vue';
import { audioLength } from '../core/studio_clip_gesture.js';
import SampleWorkbench from '../components/arrange/SampleWorkbench.vue';
const showSampler = ref(false);
const app = useAppStore(), singer = useSingerStore();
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
function nudge(ticks, rows = 0) {
  const next=moveClips(state.value,selection.value,ticks,rows);
  if(rows&&next===state.value&&selection.value.size)return app.toast(t('无法放置到此轨道'),'warn');
  commit(next);
}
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
  if (key === 'startTick') {
    nudge(value-previous);
    // A group can hit tick zero before the primary clip reaches the input.
    input.value=primary.value?.startTick??previous;
  }
  else if (selection.value.size === 1) {
    const patch = key === 'length' ? {endTick:clip.startTick+value} : {offsetTick:value};
    commit(patchClips(state.value,selection.value,patch));
  }
}
const zoom = ref(0.12);      // 每 tick 像素
const snap = ref(true);
const arrCtx = ref(null);
const contextMenu = ref(null);
const refRevision=ref(0);
const refAudio = computed(() => {void refRevision.value;return song.value?.arrange?.audio||null;});
const referencePosition = ref(null);
let previews = new WeakMap();
const layoutKey='fufumidi_arrange_layout';
function readLayout() {
  try {
    const p=JSON.parse(localStorage.getItem(layoutKey));
    if(Number.isInteger(p?.width)&&Number.isInteger(p?.height))return p;
  } catch {}
  return {width:160,height:56};
}
const savedLayout=readLayout();
const showWaves=ref(savedLayout.waves===true);
const showGain=ref(savedLayout.gain===true);
const panelHeight=ref(Number.isInteger(savedLayout.panel)?Math.max(0,savedLayout.panel):0);
const headerSize=ref(Math.min(340,Math.max(132,savedLayout.width)));
const viewWidth = ref(0), viewHeight = ref(0);
const headerLimit=computed(()=>Math.max(132,Math.min(340,Math.floor((viewWidth.value||800)*.46))));
const HEADER_W = computed({get:()=>Math.min(headerLimit.value,headerSize.value),set:v=>{headerSize.value=v;}});
const scrollX = ref(0);      // tick
const rowH = ref(Math.min(96,Math.max(48,savedLayout.height)));
function rememberLayout(){
  try {localStorage.setItem(layoutKey,JSON.stringify({width:headerSize.value,height:rowH.value,
    panel:panelHeight.value,waves:showWaves.value,gain:showGain.value}));} catch {}
}
function resizeParts(height){panelHeight.value=height;rememberLayout();}
function resetLayout(axis) {
  if(!axis){panelHeight.value=0;showWaves.value=false;showGain.value=false;}
  if(axis!=='row')headerSize.value=160;
  if(axis!=='head'){
    anchorRows(scrollY.value*56/rowH.value);
    rowH.value=56;
  }
  rememberLayout();
}
const RULER_H = 28;
const inspect = ref(false);
const showTools = ref(false);
const toolButton = ref(null);
const toolsPanel=ref(null);
let autoFit = true;
const scrollY = ref(0);
const selectedLanes = computed(() => new Set(selectedClips.value.map(c => c.trackId)));
const contentHeight = computed(() => RULER_H + rowH.value * state.value.tracks.length + (refAudio.value ? 24 : 0));
const visibleTicks = computed(() => Math.max(1,viewWidth.value-HEADER_W.value)/zoom.value);
const maxScroll = computed(() => Math.max(0,totalTicks.value-visibleTicks.value));
const rowTop = i => RULER_H + i * rowH.value - scrollY.value;
const rowIndex = y => Math.floor((y - RULER_H + scrollY.value) / rowH.value);
const visibleLanes = computed(() => {
  const first = Math.max(0,rowIndex(RULER_H)-1);
  const end = Math.max(first,rowIndex(viewHeight.value)+2);
  const rows=state.value.tracks.slice(first,end).map((tr,i) => ({tr,ti:first+i}));
  const pin=reorder.value?.from;
  if((pin<first || pin>=end)&&state.value.tracks[pin])rows.push({tr:state.value.tracks[pin],ti:pin});
  return rows;
});
let hovered = '';
function laneColor(tr) {
  return tr.color || app.tracks[Number(tr.id.slice(1))]?.color || themeColor('--accent-sky');
}
function selectLane(tr) {
  setSelection(state.value.clips.filter(c => c.trackId === tr.id).map(c => c.id));
}
const renameId=ref('');
function beginRename(track) {
  if(track.locked)return app.toast(t('轨道已锁定'),'warn');
  renameId.value=track.id;
  nextTick(()=>{
    const field=wrap.value?.querySelector('.arr-rename');
    field?.focus();field?.select();
  });
}
function renameTrack(track,event) {
  if(renameId.value!==track.id||event.isComposing||event.keyCode===229)return;
  renameId.value='';
  if(event.type==='keydown'){
    event.preventDefault();event.stopPropagation();
    const index=state.value.tracks.indexOf(track);
    nextTick(()=>wrap.value?.querySelector('[data-track-order][data-index="'+index+'"]')?.focus({preventScroll:true}));
    if(event.key==='Escape')return;
  }
  const name=event.target.value.trim().slice(0,64);
  if(!name || track.name===name || track.locked || !state.value.tracks.includes(track))return;
  const index=/^t\d+$/.test(track.id)?Number(track.id.slice(1)):-1;
  const edits=song.value?.tracks[index]?[{index,name}]:[];
  pushHistory(edits);
  restoreMidi(song.value,edits);
  state.value=setTrackFlags(state.value,track.id,{name});
}
const {order:reorder,gesture:headGesture,key:headKey}=trackOrder({
  viewport:wrap,tracks:()=>state.value.tracks,height:()=>rowH.value,ruler:RULER_H,scroll:scrollLanes,
  invalid:()=>app.toast(t('无法放置到此轨道'),'warn'),
  commit(from,to){
    const tracks=state.value.tracks.slice();
    tracks.splice(to,0,...tracks.splice(from,1));
    pushHistory();
    state.value={...state.value,tracks};
  }
});
function resizeAxis(target,size){
  target.value=target===rowH ? Math.min(96,Math.max(48,Math.round(size))) :
    Math.min(headerLimit.value,Math.max(132,Math.round(size)));
}
function anchorRows(top){
  scrollY.value=top;
  nextTick(()=>{
    if(wrap.value && scrollY.value===top)wrap.value.scrollTop=top;
  });
}
function separatorDrag(target) {
  return pointerDrag({threshold:2,
    start(e,s){
      // Resizing a shared row height moves every boundary above this handle.
      const rows=target===rowH ? Math.max(1,Number(s.root.dataset.row)+1-scrollY.value/rowH.value) : 1;
      return {initial:target.value,preferred:headerSize.value,left:scrollX.value,top:scrollY.value,rows};
    },
    move(e,s){
      const {initial,top,rows}=s.payload;
      resizeAxis(target,initial+(target===rowH?s.dy/rows:s.dx));
      if (target===rowH) anchorRows(top*rowH.value/initial);
    },
    commit:rememberLayout,
    cancel(reason,s){
      target.value=target===HEADER_W?s.payload.preferred:s.payload.initial;
      if (target===HEADER_W) scrollX.value=s.payload.left;
      else anchorRows(s.payload.top);
    }
  });
}
function separatorKey(e,vertical) {
  const target=vertical ? HEADER_W : rowH;
  const key=vertical?['ArrowLeft','ArrowRight']:['ArrowUp','ArrowDown'];
  if(!key.includes(e.key) && e.key!=='Home')return;
  e.preventDefault();e.stopPropagation();
  if(widthGesture.active||heightGesture.active)return;
  if(e.key==='Home')return resetLayout(vertical?'head':'row');
  const before=rowH.value;
  resizeAxis(target,target.value+(e.key===key[0]?-4:4));
  if(!vertical)anchorRows(scrollY.value*rowH.value/before);
  rememberLayout();
}
const widthGesture=separatorDrag(HEADER_W);
const heightGesture=separatorDrag(rowH);
function toggleTools(open=!showTools.value) {
  showTools.value=open;
  if(open) nextTick(()=>toolsPanel.value?.querySelector('button:enabled')?.focus());
  else toolButton.value?.focus();
}
function leaveTools(e){
  if(e.relatedTarget&&!e.currentTarget.contains(e.relatedTarget)&&e.relatedTarget!==toolButton.value)showTools.value=false;
}
function closeTools(event) {
  if (showTools.value && !event.target.closest?.('.arr-popover,.arr-tool-toggle')) showTools.value = false;
}
function scrollLanes() {
  if (!arranging || !wrap.value || step.value!=='arrange') return;
  scrollY.value = wrap.value.scrollTop;
  draw();
}
let gs = createGestureState();       // 当前指针手势（P1-13）
let dragCtx = null;                  // 拖动上下文：clip 原值 + 命中边缘
// P1-13：**分标签页独立撤销栈** —— 每个曲目一个快照栈，切走再切回仍能撤销/重做
const tabHist = createTabbedHistoryRegistry({ limit: 60, maxTabs: 16, clone:value => value });
function tabKey() { return String(app.currentId || 'default'); }
let lastTabKey = tabKey();
let hist = tabHist.forTab(tabKey());
const scrollByTab = new Map();   // 每个标签的横向滚动位置（tick）
const histDepth = ref({ undo: 0, redo: 0 });
const projectHistory=computed(()=>singer.studio?.song===song.value?studioHistory(song.value):null);
function canHistory(action) {
  if(projectHistory.value)return !singer.busy&&!!projectHistory.value[action].length;
  return !!histDepth.value[action];
}
function runHistory(action) {
  if(timelineInteracting()||!canHistory(action))return;
  if(projectHistory.value)return runStudioEdit(song.value,action);
  return action==='undo'?undoArrange():redoArrange();
}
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
// Moving one unlocked reference is safe. Editing its MIDI source also edits
// every linked reference, including clips already placed on locked tracks.
const sourceFrozen=computed(()=>frozen.value||midiLanesLocked({arrange:state.value},[sourceIndex.value]));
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
    if (xOfTick(current.endTick)<HEADER_W.value||xOfTick(current.startTick)>(root.value?.clientWidth||800))
      scrollX.value=Math.max(0,current.startTick-12/zoom.value);
  }
  showTools.value = false;
  step.value=mode;
  nextTick(restoreViewport);
}
function seek(tick){
  if (!song.value) return;
  const position=Math.max(0,Math.min(tick,song.value.totalTicks));
  app.seekSec(song.value.baseSec(position));
  if (xOfTick(position)<HEADER_W.value||xOfTick(position)>(root.value?.clientWidth||800)-16)
    scrollX.value=Math.max(0,position-48/zoom.value);
}
function pan(ticks) {
  scrollX.value=Math.min(maxScroll.value,Math.max(0,scrollX.value+ticks));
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
  setSelection([id]);
}
// Only the MIDI arrays touched by a gesture participate in its history entry.
// Source edits remain linked for linked copies and isolated for detached ones.
function restoreMidi(owner,edits) {
  if (!edits?.length) return;
  for (const {index,uid,...fields} of edits) {
    Object.assign(owner.tracks[index],fields);
    if ('name' in fields && app.tracks[index]) app.tracks[index].name=fields.name;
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
  if (sourceFrozen.value||!sourceTrack.value)return;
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
      if ('name' in patch) fields.name=tr.name||'';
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
function restoreViewport() {
  if (!arranging || step.value!=='arrange' || !wrap.value) return;
  wrap.value.scrollTop = scrollY.value;
  if (autoFit && wrap.value.clientWidth) fitAll();
  scrollLanes();
}
onActivated(() => {
  if (arranging) return;
  arranging = true;
  // The full roll can change a source in place while the timeline is cached.
  previews = new WeakMap();
  revision.value++;
  nextTick(restoreViewport);
});
onDeactivated(() => {
  arranging = false;
  showTools.value = false;
  cancelDrag();
  closeCtx();
  clearHover();
});
function onArrangeKey(e) {
  if (!arranging || e.defaultPrevented || e.isComposing) return;
  if (e.key==='Escape' && (showTools.value || arrCtx.value)) {
    e.preventDefault(); e.stopPropagation();
    if (showTools.value) toolButton.value?.focus();
    showTools.value=false;
    closeCtx();
    return;
  }
  if (e.target?.closest?.('input,select,textarea,[contenteditable=true]')) return;
  // A focused vocal/audio clip must not delete or move a previous MIDI selection.
  if (e.target?.closest?.('.parts,.arr-regions,.arr-flags,[role=separator]') &&
      !((e.ctrlKey||e.metaKey)&&['z','y'].includes(e.key.toLowerCase()))) return;
  if (e.repeat && e.key==='Delete')return;
  if (e.target?.closest?.('dialog, .arr-ctx, [role=dialog]') || document.querySelector('dialog[open]')) return;
  if (timelineInteracting()) {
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
const partInteracting=ref(false);
const regionInteracting=ref(false),regionFocus=ref(''),addRegionButton=ref(null);
function timelineInteracting(){
  return gs.active || partInteracting.value || regionInteracting.value || headGesture.active || widthGesture.active || heightGesture.active;
}
const totalTicks = computed(() => {
  const s = song.value;
  if (!s) return 0;
  let end = state.value.clips.reduce((last,c)=>Math.max(last,c.endTick),Math.max(s.totalTicks||0,1920*4));
  for(const r of state.value.regions)end=Math.max(end,r.endTick);
  if(s.studioId && singer.studio?.song===s) for(const tr of singer.tracks) {
    if (tr.audio) {
      const sec=s.baseSec((tr.audio.startBeat || 0)*s.tpb)+audioLength(tr.audio)/1000;
      if(Number.isFinite(sec)) end=Math.max(end,Math.ceil(s.secToTick(sec)));
    }
    for(const note of tr.notes || []) end=Math.max(end,Math.ceil((note.startBeat+note.durBeat)*s.tpb));
  }
  return end + 1920 * 2;
});
const playTick = computed(() => {
  const s = song.value, tl = timeline.value;
  if (!s || !tl) return 0;
  try { return Math.round(s.secToTick(referencePosition.value ?? app.curSec ?? 0)); } catch (e) { return 0; }
});
const clipCount = computed(() => state.value.clips.length);
const audioCount = computed(() => singer.studio?.song === song.value
  ? singer.tracks.filter(tr => tr.kind === 'audio' && tr.audio?.path).length : 0);
const markerCount = computed(() => state.value.markers.length);
const regionCount = computed(() => state.value.regions.length);

let resetting = false;
function resetState(preserve = false) {
  cancelDrag();
  previews = new WeakMap();
  referencePosition.value = null;
  const key = tabKey();
  const last = { left:scrollX.value, top:scrollY.value, zoom:zoom.value, autoFit, ids:[...selection.value], inspect:inspect.value, step:step.value,region:regionFocus.value };
  if (key!==lastTabKey) {
    scrollByTab.set(lastTabKey, last);
    if (scrollByTab.size>16) scrollByTab.delete(scrollByTab.keys().next().value);
  }
  const saved = key===lastTabKey ? (preserve ? last : null) : scrollByTab.get(key);
  lastTabKey = key;
  hist = tabHist.forTab(key);
  syncHist();
  resetting = true;
  try { state.value = readArrangeFromSong(song.value) || defaultArrangeState(song.value); }
  finally { resetting = false; }
  scrollX.value = saved?.left || 0;
  scrollY.value = saved?.top || 0;
  autoFit = saved?.autoFit ?? true;
  if (saved) zoom.value = saved.zoom;
  noteSelection.value=[];
  dragCtx = null;
  gs = createGestureState();
  arrCtx.value = null;
  showTools.value=false;
  inspect.value=!!saved?.inspect;
  regionFocus.value=saved?.region||'';
  select(saved?.ids);
  step.value = primary.value && saved?.step==='review' ? 'review' : 'arrange';
  nextTick(restoreViewport);
}
watch([song, () => song.value?.midiLaneRevision], ([current],[previous]) => resetState(current===previous));
// 同步保留编排快照，只延迟播放器的重排，避免快速切换曲目时把旧编排写到新曲。
let persistTimer = 0;
watch(state, (next,previous) => {
  draw();
  clearTimeout(persistTimer);
  const owner = song.value;
  if (!owner || resetting) return;
  writeArrangeToSong(owner, state.value);
  if(app.practice){
    const before=previous.regions.find(r=>r.startTick===app.practice.start&&r.endTick===app.practice.end);
    if(before){
      const after=next.regions.find(r=>r.id===before.id);
      if(!after)app.clearPracticeLoop();
      else if((before.startTick!==after.startTick||before.endTick!==after.endTick)&&
              !app.setPracticeLoop(after.startTick,after.endTick))app.clearPracticeLoop();
    }
  }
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
  // Keep only the visible area in the bitmap. A tall song at 2× DPI must
  // never allocate a canvas the height of the entire project.
  const W = w.clientWidth, H = w.clientHeight;
  if (!W || !H) return null;
  viewWidth.value = W;
  viewHeight.value = H;
  const dpr = window.devicePixelRatio || 1;
  if (el.width !== Math.floor(W * dpr) || el.height !== Math.floor(H * dpr)) {
    el.width = Math.floor(W * dpr); el.height = Math.floor(H * dpr);
    el.style.height = H + 'px';
  }
  return { el, g: el.getContext('2d'), W, H, dpr };
}
function xOfTick(tick) { return HEADER_W.value + (tick - scrollX.value) * zoom.value; }
function tickOfX(x) { return scrollX.value + (x - HEADER_W.value) / zoom.value; }
function snapTick(tick) {
  if (!snap.value) return Math.round(tick);
  const step = gridTicks.value;
  return Math.max(0, Math.round(tick / step) * step);
}

function indexLanes(clips) {
  const byLane = new Map();
  for (const clip of clips) {
    if (!byLane.has(clip.trackId)) byLane.set(clip.trackId, []);
    byLane.get(clip.trackId).push(clip);
  }
  return byLane;
}
const laneClips = computed(() => indexLanes(state.value.clips));

function notesPreview(notes) {
  if (!previews.has(notes)) {
    let lo=127, hi=0;
    for (const note of notes) {
      lo=Math.min(lo,note.midi);
      hi=Math.max(hi,note.midi);
    }
    const span=Math.max(16,hi-lo+4);
    previews.set(notes, {visible:previewIndex(notes), low:(lo+hi-span)/2, span});
  }
  return previews.get(notes);
}

function paintClip(g, clip, tr, y, W, ink, brand) {
  const x0=xOfTick(clip.startTick), x1=xOfTick(clip.endTick);
  const left=Math.max(HEADER_W.value,x0), right=Math.min(W,x1), width=right-left;
  if (width<=0) return;
  const sel=(dragCtx?.batch && dragCtx.preview ? dragCtx.batch.ids.includes(clip.id) : selection.value.has(clip.id)), hot=hovered===clip.id;
  const shade=clip.muted || tr.mute ? .45 : 1;
  const hue=/^#[0-9a-f]{6}$/i.test(clip.color) ? clip.color : laneColor(tr);
  const height=rowH.value-8, top=y+4;
  const start=x0>=HEADER_W.value, end=x1<=W;
  const rounded=start && end ? 5 : [start?5:0,end?5:0,end?5:0,start?5:0];
  g.save();
  squirclePath(g,left,top,width,height,rounded);
  g.strokeStyle=sel ? brand : hue;
  g.globalAlpha=sel || hot ? 1 : .76*shade;
  g.lineWidth=sel ? 2 : 1;
  g.stroke();
  g.clip();
  g.fillStyle=hue;
  g.globalAlpha=(sel ? .27:hot ? .20:.135)*shade;
  g.fillRect(left,top,width,height);
  g.globalAlpha=(sel ? .23:.13)*shade;
  g.fillRect(left,top,width,16);
  if (start) {
    g.globalAlpha=shade;
    g.fillRect(left,top,3,height);
  }
  if (width>=17) {
    g.font=(sel?'600 ':'500 ')+'11px system-ui';
    g.fillStyle=ink;
    g.globalAlpha=shade;
    g.fillText((clip.groupId ? '⛓ ' : '') + (clip.name || clip.id),left+7,top+8);
  }
  const track=song.value.tracks[Number(String(clip.sourceTrackId || clip.trackId).replace(/^t/,''))];
  if (track?.notes?.length && width>4) {
    const {visible,low,span}=notesPreview(track.notes);
    const h=height-22, noteH=Math.max(1.4,Math.min(3,h/12));
    g.fillStyle=ink;
    g.globalAlpha=(sel ? .85:hot ? .75:.62)*shade;
    for (const n of visible(clip,tickOfX(left),tickOfX(right))) {
      const x=xOfTick(clip.startTick+n.start-clip.offsetTick);
      const yy=top+19+(1-(n.midi-low)/span)*(h-noteH);
      const len=Math.max(1.5,(n.end-n.start)*zoom.value-.65);
      g.fillRect(x,yy,len,noteH);
    }
  }
  if ((sel || hot) && width>=14 && !(sel&&selection.value.size>1) && !clipLocked(state.value,clip)) {
    g.fillStyle=sel ? brand : hue;
    g.globalAlpha=1;
    if (start) g.fillRect(left+2,top+height/2-6,2,12);
    if (end) g.fillRect(right-4,top+height/2-6,2,12);
  }
  g.restore();
}

function paintGrid(g,tl,W,H,ink,muted) {
  if (!tl) return;
  // All subdivisions follow the same tick transform as clips, including the
  // partially visible first bar and meter changes. Thin out dense labels.
  const from=scrollX.value, to=tickOfX(W);
  const step=gridTicks.value;
  g.fillStyle=ink;
  if (snap.value && step*zoom.value>=10) {
    g.globalAlpha=.048;
    for (let n=Math.ceil(from/step)*step; n<=to; n+=step)
      g.fillRect(Math.round(xOfTick(n)),RULER_H,1,H-RULER_H);
  }
  let bars;
  try { bars=iterBars(tl,from,to); } catch { return; }
  let lastX=-Infinity;
  g.font='500 11px system-ui';
  for (const bar of bars) {
    const x=Math.round(xOfTick(bar.tick));
    const barWidth=bar.ticks*zoom.value;
    const stride=2**Math.max(0,Math.ceil(Math.log2(36/Math.max(.001,barWidth))));
    if (barWidth>=6 || !(bar.bar%stride)) {
      g.fillStyle=ink;
      g.globalAlpha=bar.bar%4===0 ? .22:.14;
      g.fillRect(x,0,1,H);
    }
    if (!(bar.bar%stride) && x-lastX>=32 && x>=HEADER_W.value-2) {
      g.globalAlpha=1;
      g.fillStyle=bar.bar%4===0 ? ink : muted;
      g.fillText(String(bar.bar+1),x+5,10);
      lastX=x;
    }
    const beat=bar.ticks/Math.max(1,bar.num);
    if (beat*zoom.value<9) continue;
    g.globalAlpha=.08;
    g.fillStyle=ink;
    for(let k=1;k<bar.num;k++) {
      const bx=Math.round(xOfTick(bar.tick+k*beat));
      if (bx>=HEADER_W.value && bx<=W) g.fillRect(bx,RULER_H-5,1,H-RULER_H+5);
    }
  }
  g.globalAlpha=1;
}

function draw() {
  if(!arranging||step.value!=='arrange')return;
  const c=ensureCv();
  if (!c) return;
  const {g,W,H,dpr}=c;
  const bg=themeColor('--surface'), soft=themeColor('--surface-soft');
  const line=themeColor('--hairline'), ink=themeColor('--text');
  const muted=themeColor('--text2'), brand=themeColor('--accent');
  const accent=themeColor('--playhead');
  g.setTransform(dpr,0,0,dpr,0,0);
  g.clearRect(0,0,W,H);
  g.fillStyle=bg;
  g.fillRect(0,0,W,H);
  if (!song.value || W<=HEADER_W.value) return;
  const rows=dragCtx?.preview || state.value;
  const lanes=dragCtx?.preview ? indexLanes(rows.clips) : laneClips.value;
  const first=Math.max(0,rowIndex(RULER_H)), last=rowIndex(H);
  const tl=timeline.value;
  g.save();
  g.beginPath(); g.rect(HEADER_W.value,0,W-HEADER_W.value,H); g.clip();
  g.textAlign='left'; g.textBaseline='middle';
  g.fillStyle=soft;
  g.fillRect(0,0,W,RULER_H);
  g.save();
  g.beginPath(); g.rect(HEADER_W.value,RULER_H,W-HEADER_W.value,H-RULER_H); g.clip();
  for(let i=first;i<=last;i++) {
    const y=Math.round(rowTop(i)), track=rows.tracks[i];
    if (i%2) {
      g.fillStyle=ink; g.globalAlpha=.023;
      g.fillRect(0,y,W,rowH.value);
    }
    if (track && selectedLanes.value.has(track.id)) {
      g.fillStyle=laneColor(track); g.globalAlpha=.055;
      g.fillRect(0,y,W,rowH.value);
    }
    g.fillStyle=line; g.globalAlpha=1;
    g.fillRect(0,y+rowH.value-1,W,1);
  }
  g.restore();
  paintGrid(g,tl,W,H,ink,muted);
  g.fillStyle=line; g.fillRect(0,RULER_H-1,W,1);
  for (const rg of state.value.regions) {
    const a=Math.max(HEADER_W.value,xOfTick(rg.startTick)), b=Math.min(W,xOfTick(rg.endTick));
    if (b<=a) continue;
    g.fillStyle=brand;
    g.globalAlpha=.055; g.fillRect(a,RULER_H,b-a,H-RULER_H);
    g.globalAlpha=.6; g.fillRect(a,RULER_H-3,b-a,3);
    g.globalAlpha=1;
  }
  g.save();
  g.beginPath(); g.rect(HEADER_W.value,RULER_H,W-HEADER_W.value,H-RULER_H); g.clip();
  for(let i=first;i<=last && i<rows.tracks.length;i++) {
    const tr=rows.tracks[i];
    for (const clip of lanes.get(tr.id)||[]) paintClip(g,clip,tr,Math.round(rowTop(i)),W,ink,brand);
  }
  if (refAudio.value) {
    const y=rowTop(rows.tracks.length);
    const delay=(refAudio.value.offsetMs||0)/1000;
    const begin=tl ? xOfTick(tickOfSec(tl,Math.max(0,delay))) : HEADER_W.value;
    const end=tl ? xOfTick(tickOfSec(tl,Math.max(0,(refAudio.value.duration||0)+delay))) : W;
    g.fillStyle=soft; g.fillRect(0,y,W,22);
    g.fillStyle=brand; g.font='11px system-ui';
    g.fillText(t('参考音频')+' · '+refAudio.value.name,HEADER_W.value+6,y+12);
    if (end>begin) g.fillRect(begin,y,end-begin,2);
  }
  if (gs.active && gs.moved && gs.start && gs.point) {
    const x=gs.start.x, y=gs.ruler ? RULER_H : gs.start.y;
    const h=gs.ruler ? H-RULER_H : gs.dy;
    if (gs.ruler || gs.intent===INTENTS.MARQUEE) {
      g.globalAlpha=.15;
      g.fillStyle=brand; g.fillRect(x,y,gs.dx,h);
      g.globalAlpha=1;
      g.strokeStyle=brand; g.strokeRect(x,y,gs.dx,h);
    }
  }
  g.restore();
  for (const m of state.value.markers) {
    const x=xOfTick(m.tick);
    if (x<HEADER_W.value-5 || x>W+5) continue;
    g.fillStyle=accent;
    g.beginPath(); g.moveTo(x,RULER_H); g.lineTo(x-4,RULER_H-8); g.lineTo(x+4,RULER_H-8); g.closePath(); g.fill();
    g.fillStyle=ink; g.font='10px system-ui';
    g.fillText(m.title || '',x+5,RULER_H-7);
  }
  g.restore();
}
function setZoom(mult, pointerX) {
  autoFit=false;
  const old = zoom.value;
  const w=(wrap.value?.clientWidth||root.value?.clientWidth||800)-HEADER_W.value;
  const head=(playTick.value-scrollX.value)*old;
  const anchor=pointerX ?? (head>=0&&head<=w?head:w/2);
  zoom.value = Math.max(0.001, Math.min(2.4, old * mult));
  pan(anchor/old-anchor/zoom.value);
  draw();
}
function tickAt(x, y) {
  const row = y < RULER_H ? -1 : rowIndex(y);
  return { tick: Math.max(0, Math.round(tickOfX(x))), trackIndex: row };
}
function hitClip(x, y) {
  if (x < HEADER_W.value || y < RULER_H) return null;
  const inset = y - rowTop(rowIndex(y));
  if (inset < 4 || inset >= rowH.value-4) return null;
  const { trackIndex } = tickAt(x, y);
  const tr = state.value.tracks[trackIndex];
  if (!tr) return null;
  const tick = tickOfX(x);
  const list = laneClips.value.get(tr.id) || [];
  for (let i = list.length - 1; i >= 0; i--) {
    const c = list[i];
    if (tick >= c.startTick && tick <= c.endTick) {
      const edge = clipEdge(x,xOfTick(c.startTick),xOfTick(c.endTick));
      return { clip: c, edge };
    }
  }
  return null;
}
const dragLabel=ref(null);
let edgeFrame=0, edgeTime=0, followAfter=0;
function clearGesture(){
  if(edgeFrame)cancelAnimationFrame(edgeFrame);
  edgeFrame=0;edgeTime=0;
  gs=createGestureState();
  dragCtx=null;
  dragLabel.value=null;
  if(cv.value)cv.value.style.cursor='';
}
function rollbackGesture(){
  if(gs.base===state.value){
    select(gs.prior);
    scrollX.value=gs.originTick;
    if(wrap.value)wrap.value.scrollTop=gs.originTop;
  }
  clearGesture();
  draw();
}
function cancelDrag() {
  moveGesture.cancel('route');
  panGesture.cancel('route');
  headGesture.cancel('route');
  widthGesture.cancel('route');
  heightGesture.cancel('route');
  renameId.value='';
}
function beginCanvas(e){if(e.button===1)panGesture.down(e);else moveGesture.down(e);}
function onDown(e,gesture) {
  if (!song.value || gs.active || step.value!=='arrange') return false;
  const rect = gesture.root.getBoundingClientRect();
  const x = e.clientX - rect.left, y = e.clientY - rect.top;
  if (x<HEADER_W.value) return false;
  const pan=e.button===1, inRuler=y<RULER_H && !pan;
  const hit=inRuler || pan ? null : hitClip(x,y);
  const copy=(e.ctrlKey || e.metaKey) && e.altKey;
  const additive=!copy && (e.ctrlKey || e.metaKey || e.shiftKey);
  const prior=[...selection.value];
  let toggle;
  if (hit) {
    if (additive && selection.value.has(hit.clip.id))toggle=hit.clip.id;
    if (!selection.value.has(hit.clip.id)) select(additive?[...prior,hit.clip.id]:[hit.clip.id]);
    if (frozen.value) {draw();app.toast(t('轨道已锁定'),'warn');return false;}
    dragCtx={clip:hit.clip,edge:copy || selection.value.size>1?'':hit.edge,
      row:rowIndex(y),copy,detach:copy && (independent.value || e.shiftKey),ids:[...selection.value]};
  } else if (!inRuler && !additive && !pan)select();
  gs={active:true,base:state.value,prior,toggle,ruler:inRuler,
    intent:pan?INTENTS.PAN:hit?INTENTS.DRAG:INTENTS.MARQUEE,
    anchor:Math.max(0,tickOfX(x)),anchorY:y+scrollY.value,
    initialSelection:[...selection.value],originTick:scrollX.value,originTop:scrollY.value};
  if (pan) e.preventDefault();
  if (pan || (hit && !dragCtx.edge)) gesture.root.style.cursor=copy?'copy':'grabbing';
  draw();
}
function onHover(e) {
  if(gs.active)return;
  const r=e.currentTarget.getBoundingClientRect();
  const x=e.clientX-r.left,y=e.clientY-r.top;
  const hit=hitClip(x,y);
  const next=hit?.clip.id || '';
  if(next!==hovered){hovered=next;queueResize();}
  e.currentTarget.style.cursor=y<RULER_H?'pointer':!hit?'crosshair':
    clipLocked(state.value,hit.clip)?'not-allowed':(e.ctrlKey||e.metaKey)&&e.altKey?'copy':
    hit.edge&&!(selection.value.has(hit.clip.id)&&selection.value.size>1)?'ew-resize':'grab';
}
function onMove(e,gesture) {
  if (gs.base!==state.value) return cancelDrag();
  if (gs.intent===INTENTS.PAN) {
    followAfter=performance.now()+1600;
    scrollX.value=Math.max(0,Math.min(maxScroll.value,gs.originTick-gesture.dx/zoom.value));
    wrap.value.scrollTop=gs.originTop-gesture.dy;
    scrollLanes();
    return;
  }
  const rect=gesture.root.getBoundingClientRect();
  gs.point={x:e.clientX-rect.left,y:e.clientY-rect.top};
  gs.moved=true;
  gs.free=e.altKey && !dragCtx?.copy;
  previewCanvas();
  if(!edgeFrame) edgeFrame=requestAnimationFrame(scrollEdge);
}
function scrollEdge(now) {
  edgeFrame=0;
  if(!gs.active || !gs.point || !wrap.value || !arranging)return;
  const {x,y}=gs.point, W=viewWidth.value, H=viewHeight.value;
  if(x<HEADER_W.value || x>=W || y<0 || y>=H)return;
  const rate=(v,start,end)=>Math.min(1,Math.max(0,1-(end-v)/32))-Math.min(1,Math.max(0,1-(v-start)/32));
  const dt=edgeTime ? Math.min(38,now-edgeTime) : 16;
  edgeTime=now;
  const oldX=scrollX.value,oldY=scrollY.value;
  pan(rate(x,HEADER_W.value,W)*.55*dt/zoom.value);
  if(!gs.ruler && !dragCtx?.edge){
    wrap.value.scrollTop+=rate(y,RULER_H,H)*.45*dt;
    scrollY.value=wrap.value.scrollTop;
  }
  if(oldX!==scrollX.value || oldY!==scrollY.value) {
    previewCanvas();
    edgeFrame=requestAnimationFrame(scrollEdge);
  }
}
function previewCanvas() {
  const {x,y}=gs.point;
  gs.start={x:xOfTick(gs.anchor),y:gs.anchorY-scrollY.value};
  gs.dx=x-gs.start.x;gs.dy=y-gs.start.y;
  if (gs.ruler) {draw();return;}
  if (!dragCtx) {
    const from=tickOfX(Math.min(gs.start.x,x)),to=tickOfX(Math.max(gs.start.x,x));
    const top=Math.min(gs.start.y,y),bottom=Math.max(gs.start.y,y);
    const ids=new Set(state.value.tracks.filter((tr,i)=>{
      const y0=rowTop(i);
      return y0+4<bottom && y0+rowH.value-4>top;
    }).map(tr=>tr.id));
    const matches=state.value.clips.filter(c=>ids.has(c.trackId)&&c.startTick<to&&c.endTick>from);
    setSelection([...gs.initialSelection,...matches.map(c=>c.id)]);
    return;
  }
  const d=dragCtx;
  const origin=d.edge==='end'?d.clip.endTick:d.clip.startTick;
  const at=origin+gs.dx/zoom.value;
  const tick=gs.free || Math.abs(gs.dx)<1?Math.round(at):snapTick(at);
  const rows=rowIndex(y)-d.row;
  const within=x>=HEADER_W.value && x<viewWidth.value && y>=RULER_H && y<viewHeight.value;
  let result=null;
  if (within && d.edge && rows===0) result=resizeClip(gs.base,d.clip.id,d.edge,tick);
  if (within && !d.edge) {
    if(d.copy && !d.batch && !d.unavailable){
      const clips=clipSelection(gs.base,d.ids);
      d.sources=d.detach?independentClipTracks(song.value,clips,t(' 副本')):null;
      d.batch=d.detach&&!d.sources ? null : copyClips(gs.base,d.ids,d.sources);
      d.unavailable=!d.batch;
    }
    if(!d.unavailable)result=dragClips(gs.base,d.ids,tick-origin,rows,d.batch);
  }
  d.preview=result && result!==gs.base?result:null;
  cv.value.style.cursor=!result?'not-allowed':d.edge?'ew-resize':d.copy?'copy':'grabbing';
  const projected=result && (!d.batch || !d.preview ? findClip(result,d.clip.id) :
    findClip(result,d.batch.ids[clipSelection(gs.base,d.ids).findIndex(c=>c.id===d.clip.id)]));
  const action=d.edge?t('裁剪'):d.copy?(d.detach?t('独立复制'):t('联动复制')):t('移动');
  const seconds=tick=>secOfTick(timeline.value,tick).toFixed(3);
  const text=!projected ? d.unavailable?t('无法独立复制，请检查来源和剩余轨数。'):t('无法放置到此轨道') :
    action+' · '+seconds(projected.startTick)+' – '+seconds(projected.endTick)+' s';
  dragLabel.value={text,valid:!!result,x:Math.max(HEADER_W.value,Math.min(x+12,viewWidth.value-248)),
    y:Math.max(4,Math.min(y-33,viewHeight.value-30))};
  draw();
}
function onUp() {
  const d=dragCtx,previous=gs;
  if(previous.moved && (d && !dragLabel.value?.valid || previous.ruler &&
    (previous.point.x<HEADER_W.value || previous.point.x>=viewWidth.value || previous.point.y<0 || previous.point.y>=viewHeight.value)))return rollbackGesture();
  clearGesture();
  if(previous.base!==state.value)return draw();
  if(d?.preview && previous.moved) {
    if(d.batch) publishCopy({state:d.preview,ids:d.batch.ids},d.sources,false);
    else commit(d.preview);
  } else if (previous.toggle && !previous.moved) {
    const group=new Set(clipSelection(state.value,[previous.toggle]).map(c=>c.id));
    select(previous.prior.filter(id=>!group.has(id)));
  } else if (previous.ruler) {
    const start=Math.round(previous.anchor);
    if(previous.moved && previous.point){
      const end=Math.max(0,Math.round(tickOfX(previous.point.x)));
      const a=Math.min(start,end), b=Math.max(start,end);
      if(b-a>=Math.max(10,Math.round(20/zoom.value))){
        insertRegion(a,b);
      }
    } else seek(start);
  }
  draw();
}
const moveGesture=pointerDrag({threshold:3,start:onDown,move:onMove,tap:onUp,commit:onUp,cancel:rollbackGesture});
const panGesture=pointerDrag({button:1,threshold:3,start:onDown,move:onMove,tap:onUp,commit:onUp,cancel:rollbackGesture});
function clearHover() {
  if (hovered) { hovered=''; if(arranging) queueResize(); }
}
function onWheel(e) {
  if (timelineInteracting()) { e.preventDefault(); return; }
  followAfter=performance.now()+1600;
  if (e.ctrlKey || e.metaKey) {
    e.preventDefault();
    if (e.deltaY) setZoom(e.deltaY < 0 ? 1.15 : 1/1.15, Math.max(0,e.clientX - cv.value.getBoundingClientRect().left - HEADER_W.value));
    return;
  }
  const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY);
  if (!horizontal && !e.shiftKey && wrap.value.scrollHeight > wrap.value.clientHeight) return;
  if (!maxScroll.value && !e.shiftKey && !horizontal) return;
  e.preventDefault();
  const pixels = e.deltaMode===1 ? 16 : e.deltaMode===2 ? viewWidth.value : 1;
  pan((horizontal ? e.deltaX : e.deltaY) * pixels / zoom.value);
}
function onDblClick(e) {
  const rect = e.currentTarget.getBoundingClientRect();
  const hit = hitClip(e.clientX - rect.left, e.clientY - rect.top);
  if (hit) {
    setSelection([hit.clip.id]);
    return focusClip(hit.clip);
  }
  const x = e.clientX - rect.left;
  if (!song.value || x < HEADER_W.value) return;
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
  if (clipLocked(state.value,clip)) return chooseStep('review',clip);
  const fr = focusRangeOfClip(clip);
  const match = /^t(\d+)$/.exec(fr.trackId);
  const trackIndex = match ? Number(match[1]) : song.value?.tracks.findIndex(t => t.name === fr.trackId);
  if (!song.value?.tracks[trackIndex]||midiLanesLocked({arrange:state.value},[trackIndex])) return chooseStep('review',clip);
  window.__fufumidiArrangeFocus = { ...fr, keepPlayhead:true, song:song.value, trackIndex, trackName: song.value.tracks[trackIndex].name || '' };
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
  publishCopy(batch,sources,true);
}
function publishCopy(batch,sources,focus) {
  const owner=song.value;
  if(!owner)return;
  pushHistory();
  if (sources) {
    if (!created.has(owner)) created.set(owner,new Map());
    for (const tr of sources) created.get(owner).set(tr.uid,JSON.stringify([tr.name,tr.notes,tr.ccs,tr.events]));
    owner.tracks.push(...sources);
    syncSources(owner);
  }
  state.value = batch.state;
  setSelection(batch.ids);
  if (focus && sources && wrap.value) {
    const firstCopy = state.value.tracks.length - sources.length;
    nextTick(() => { if (wrap.value) wrap.value.scrollTop = firstCopy*rowH.value; });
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
  openClipMenu(hit.clip,e.clientX,e.clientY);
}
function clipMenuKey(e){
  if(e.isComposing||!(e.key==='ContextMenu'||(e.shiftKey&&e.key==='F10')))return;
  e.preventDefault();e.stopPropagation();
  if(timelineInteracting()||!primary.value)return;
  const box=cv.value.getBoundingClientRect(),p=primary.value;
  const row=state.value.tracks.findIndex(tr=>tr.id===p.trackId);
  const x=Math.max(HEADER_W.value,Math.min(box.width-10,xOfTick(p.startTick)));
  const y=Math.max(RULER_H,Math.min(box.height-10,rowTop(row)+rowH.value/2));
  openClipMenu(p,box.left+x,box.top+y);
}
function openClipMenu(clip,x,y){
  arrCtx.value={x,y,clipId:clip.id};
  nextTick(() => {
    const menu = contextMenu.value;
    if (!menu || !arrCtx.value) return;
    arrCtx.value.x = Math.max(4, Math.min(x, window.innerWidth-menu.offsetWidth-4));
    arrCtx.value.y = Math.max(4, Math.min(y, window.innerHeight-menu.offsetHeight-4));
    menu.querySelector('button:enabled')?.focus({preventScroll:true});
  });
  draw();
}
function closeCtx() {
  if(!arrCtx.value)return;
  arrCtx.value=null;
  if(arranging&&cv.value?.isConnected)cv.value.focus({preventScroll:true});
}
function clipMenuNavigation(e){
  if(e.isComposing)return;
  if(e.key==='Escape'||e.key==='Tab'){e.preventDefault();return closeCtx();}
  focusMenuButton(e);
}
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
function insertRegion(startTick,endTick){
  const id=crypto.randomUUID();
  pushHistory();
  state.value=addRegion(state.value,{id,name:'R'+(regionCount.value+1),startTick,endTick});
  regionFocus.value=id;
}
function editRegion(source,next){
  const index=state.value.regions.indexOf(source);
  if(index<0||!song.value||timelineInteracting())return;
  if(next&&(source.id!==next.id||source.name===next.name&&source.startTick===next.startTick&&source.endTick===next.endTick))return;
  const regions=state.value.regions.slice();
  if(next)regions[index]=next;
  else regions.splice(index,1);
  regions.sort((a,b)=>a.startTick-b.startTick);
  pushHistory();
  state.value={...state.value,regions};
  regionFocus.value=next?.id||regions[Math.min(index,regions.length-1)]?.id||'';
  if(!regions.length)nextTick(()=>addRegionButton.value?.focus({preventScroll:true}));
}
function addRegionHere() {
  const tl = timeline.value;
  let span = 1920;
  try { if (tl) { const b = iterBars(tl, playTick.value, playTick.value + 1920 * 8); if (b.length > 1) span = b[1].ticks * 4; } } catch (e) {}
  insertRegion(playTick.value,playTick.value+span);
  draw();
}
function fitAll() {
  autoFit=true;
  const w = wrap.value?.clientWidth || root.value?.clientWidth || 800;
  zoom.value = Math.max(0.001, (w - HEADER_W.value-12) / Math.max(1, totalTicks.value));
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
watch([scrollX, snap, division, rowH, HEADER_W],queueResize);
// Opening a clip inspector changes the available canvas height. The previous
// bitmap may keep a scrollbar alive until the next paint. Never replace a
// captured strip's beat scale halfway through a move or a trim.
let fitPending = false;
function fitAfterResize() {
  fitPending = false;
  if (!arranging || !viewWidth.value) return;
  if (partInteracting.value || regionInteracting.value) {
    fitPending = true;
    return;
  }
  if (autoFit && step.value==='arrange' && !gs.active) fitAll();
  else pan(0);
}
watch([viewWidth,totalTicks,HEADER_W],fitAfterResize);
watch([partInteracting,regionInteracting],([part,region])=>{
  if (fitPending && !part && !region) fitAfterResize();
});
watch(playTick,tick=>{
  if (!arranging||(!app.playing&&referencePosition.value===null)||timelineInteracting()||performance.now()<followAfter||!root.value?.clientWidth)return;
  if (xOfTick(tick)>root.value.clientWidth-16||xOfTick(tick)<HEADER_W.value)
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
  observer = new ResizeObserver(queueResize);
  themeObserver = new MutationObserver(draw);
  themeObserver.observe(document.documentElement,{attributes:true,attributeFilter:['class','style','data-theme']});
  if (wrap.value)observer.observe(wrap.value);
  // C1：编排页自己的撤销/重做命令（命令面板/快捷键/Menu 都查同一张表）
  cmdOffs.push(commands.register({
    id: 'arrange.undo', title: '撤销', area: 'arrange', keys: 'Mod+Z', undoable: true,
    when: () => arranging && canHistory('undo'), run: () => runHistory('undo'),
  }));
  cmdOffs.push(commands.register({
    id: 'arrange.redo', title: '重做', area: 'arrange', keys: 'Mod+Shift+Z', undoable: true,
    when: () => arranging && canHistory('redo'), run: () => runHistory('redo'),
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
      when:() => arranging && step.value==='arrange' && !!song.value &&
        (['selectAll','deselect'].includes(id)||!frozen.value) && (available ? available() : !!selected.value), run,
    }));
  }
  document.addEventListener('pointerdown',closeTools,true);
  window.addEventListener('keydown', onArrangeKey);
});
onBeforeUnmount(() => {
  cancelDrag();
  clearTimeout(persistTimer);
  refProbeId++;
  if (window.__fufumidiArrange) { try { delete window.__fufumidiArrange; } catch (e) {} }
  observer?.disconnect();themeObserver?.disconnect();
  if(resizeFrame)cancelAnimationFrame(resizeFrame);
  while (cmdOffs.length) { try { cmdOffs.pop()(); } catch (e) {} }
  document.removeEventListener('pointerdown',closeTools,true);
  window.removeEventListener('keydown', onArrangeKey);
});

</script>

<template>
  <div ref="root" class="arrange-page" :style="{'--arr-head':HEADER_W+'px','--arr-ruler':RULER_H+'px','--arr-row':rowH+'px'}">
    <div class="arr-toolbar">
      <nav class="arr-steps" :aria-label="t('编排时间线')">
        <button data-guide="arrange-step" :aria-pressed="step==='arrange'" @click="chooseStep('arrange')">{{t('时间线')}}</button>
        <button data-guide="review-step" :aria-pressed="step==='review'" :disabled="!clipCount" @click="chooseStep('review')">{{t('校对')}}</button>
      </nav>
      <div class="arr-tools">
        <div class="arr-group">
          <button data-guide="arrange-undo" :disabled="!canHistory('undo')" @click="runHistory('undo')" :title="t('撤销')+' · Ctrl+Z'" :aria-label="t('撤销')"><Icon name="undo" :size="15"/></button>
          <button data-guide="arrange-redo" :disabled="!canHistory('redo')" @click="runHistory('redo')" :title="t('重做')+' · Ctrl+Shift+Z'" :aria-label="t('重做')"><Icon name="redo" :size="15"/></button>
        </div>
        <div class="arr-group">
          <button :disabled="!song" :aria-pressed="!!app.loop" :title="t('循环')" :aria-label="t('循环')" @click="app.toggleLoop()"><Icon name="loop" :size="15"/></button>
          <label class="arr-position" v-if="bar" :title="t('小节')">
            <input type="number" min="1" :aria-label="t('小节')" :value="bar.bar+1" @change="jumpBar">· {{bar.beat+1}}
            <span>{{bar.num}}/{{bar.den}}</span>
          </label>
          <label class="arr-position" :title="t('播放速度')"><input type="number" :aria-label="t('播放速度')" min="25" max="400" step="5" :value="Math.round(app.tempo*100)" @change="app.setTempo(($event.target.valueAsNumber||100)/100)">%</label>
        </div>
        <div class="arr-group">
          <button :aria-pressed="snap" :title="t('吸附')" :aria-label="t('吸附')" @click="snap=!snap"><Icon name="quantize" :size="15"/><span class="arr-label">{{t('吸附')}}</span></button>
          <select v-model.number="division" class="arr-grid" :disabled="!snap" :aria-label="t('吸附网格')">
            <option v-for="d in [4,8,12,16,24,32,48,64]" :key="d" :value="d">1/{{d}}</option>
          </select>
        </div>
        <div class="arr-group">
          <button @click="setZoom(1/1.2)" :title="t('缩小')" :aria-label="t('缩小')"><Icon name="minus" :size="15"/></button>
          <button @click="setZoom(1.2)" :title="t('放大')" :aria-label="t('放大')"><Icon name="plus" :size="15"/></button>
          <button @click="fitAll" :title="t('全览')"><Icon name="expand" :size="15"/><span class="arr-label">{{t('全览')}}</span></button>
        </div>
        <template v-if="step==='arrange'">
          <div class="arr-group">
            <button :disabled="!song" @click="addMarkerHere" :title="t('加标记')"><Icon name="bookmark" :size="15"/><span class="arr-label">{{t('加标记')}}</span></button>
            <button ref="addRegionButton" :disabled="!song" @click="addRegionHere" :title="t('加区间')"><Icon name="cclane" :size="15"/><span class="arr-label">{{t('加区间')}}</span></button>
          </div>
          <div class="arr-group">
            <button :disabled="!selected||frozen" @click="splitAtPlayhead" :title="t('在播放头切分')+' · S'" :aria-label="t('在播放头切分')"><Icon name="cut" :size="15"/></button>
            <button :disabled="!selected||frozen" @click="duplicateSelected()" :aria-label="t('复制片段')" :title="independent ? t('独立复制')+' · Ctrl+Shift+D' : t('联动复制')+' · Ctrl+D'"><Icon name="copy" :size="15"/></button>
            <button :disabled="!selected||frozen" @click="deleteSelected" :title="t('删除片段')+' · Delete'" :aria-label="t('删除片段')"><Icon name="trash" :size="15"/></button>
          </div>
        </template>
        <div v-else-if="primary" class="arr-group">
          <select class="arr-grid arr-choice" :aria-label="t('片段')" :value="primary.id" @change="chooseStep('review',findClip(state,$event.target.value))">
            <option v-for="c in state.clips" :key="c.id" :value="c.id">{{c.name||c.trackId}} · {{c.startTick}}</option>
          </select>
          <button @click="auditionRange([primary.startTick,primary.endTick])">{{t('循环片段')}}</button>
        </div>
      </div>
      <button v-if="step==='arrange'" :disabled="!selected" :aria-pressed="inspect && !!selected" :title="t('片段属性')" @click="inspect=!inspect"><Icon name="sliders" :size="15"/><span class="arr-label">{{t('片段属性')}}</span></button>
      <button ref="toolButton" class="arr-tool-toggle" :aria-expanded="showTools" aria-controls="arrange-tools"
        @click="toggleTools()" @keydown.down.stop.prevent="toggleTools(true)"><Icon name="menu" :size="15"/>{{t('工具')}}</button>
      <div v-if="showTools" id="arrange-tools" ref="toolsPanel" class="arr-popover" role="group" :aria-label="t('工具')"
        @keydown="focusMenuButton($event,'button:enabled')" @keydown.esc.stop.prevent="toggleTools(false)"
        @focusout="leaveTools" @click="$event.target.closest('button:enabled') && toggleTools(false)">
        <div>
          <button data-guide="arrange-sampler" :aria-pressed="showSampler" @click="showSampler=!showSampler"><Icon name="fx" :size="15"/>{{t('音 MAD 采样')}}</button>
          <button :disabled="!song" :aria-pressed="showVoices" @click="showVoices=!showVoices"><Icon name="split" :size="15"/>{{t('声部拆分')}}</button>
          <button :disabled="!song" @click="pickReferenceAudio"><Icon name="audioFile" :size="15"/>{{t('参考音频')}}</button>
          <button data-guide="arrange-export-midi" :disabled="!song || exportingMidi" @click="exportArrangement"><Icon name="export" :size="15"/>{{t('导出编排 MIDI')}}</button>
        </div>
        <div v-if="step==='arrange'">
          <button :disabled="!clipCount" @click="selectAll">{{t('全选片段')}}<kbd>Ctrl+A</kbd></button>
          <button :disabled="selection.size<2 || !joinClips(state,selection)" @click="joinSelected">{{t('合并片段')}}</button>
          <button :disabled="!selected" @click="toggleMute">{{t('静音轨道')}}</button>
          <button :disabled="!selected||frozen" @click="toggleClipMute">{{t('静音片段')}}<kbd>M</kbd></button>
          <template v-if="song?.studioId">
            <button :disabled="!audioCount" :aria-pressed="showWaves" @click="showWaves=!showWaves;rememberLayout()">
              {{t('音频轨')}} · {{t('波形')}} <span v-if="showWaves" aria-hidden="true">✓</span>
            </button>
            <button :disabled="!audioCount" :aria-pressed="showGain" @click="showGain=!showGain;rememberLayout()">
              {{t('音频轨')}} · {{t('增益')}} <span v-if="showGain" aria-hidden="true">✓</span>
            </button>
          </template>
          <label>{{t('复制方式')}}
            <select class="arr-grid" v-model="independent" :aria-label="t('复制方式')" :title="independent ? t('新建独立 MIDI 源轨，双击可单独编辑。') : t('共用原 MIDI 源轨，编辑音符会同步到所有引用。')">
              <option :value="false">{{t('联动复制')}} · Ctrl+D</option>
              <option :value="true">{{t('独立复制')}} · Ctrl+Shift+D</option>
            </select>
          </label>
          <label>{{t('行高')}} <input type="range" min="48" max="96" step="4" v-model.number="rowH"
            @change="rememberLayout" @dblclick="resetLayout('row')">{{rowH}}</label>
          <label>{{t('轨道头宽度')}} <input type="range" min="132" :max="headerLimit" v-model.number="HEADER_W"
            @change="rememberLayout" @dblclick="resetLayout('head')">{{HEADER_W}}</label>
          <button @click="resetLayout()">{{t('重置布局')}}</button>
        </div>
      </div>
    </div>
    <SampleWorkbench v-if="showSampler" />
    <ReferenceCompare v-if="song&&refAudio" :audio="refAudio" :song="song"
      @position="referencePosition=$event" @offset="changeReference" @remove="changeReference(null)" />
    <ChordStrip v-if="song" :track="harmony" :tick="playTick" editable :range="recalculation"
      @seek="seek" @analyse="analyseHarmony" @local="analyseSelection" @change="writeHarmony" />
    <ArrangeVoices v-if="showVoices && song" />
    <RegionStrip v-if="song&&regionCount&&step==='arrange'" :regions="state.regions" :selected="regionFocus" :song="song"
      :head="HEADER_W" :zoom="zoom" :scroll-x="scrollX" :grid="gridTicks" :loop="app.practice"
      @select="regionFocus=$event" @edit="editRegion" @pan="pan" @seek="seek" @loop="auditionRange"
      @interacting="regionInteracting=$event" @wheel-timeline="onWheel"/>
    <div class="arr-desk">
    <ClipRoll v-if="primary&&sourceTrack&&step==='review'" :track="sourceTrack" :tracks="song.tracks" :clips="state.clips"
      :clip="primary" :revision="revision" :picked="noteSelection" :timeline="timeline" :grid="gridTicks" :tpb="song.tpb"
      :head="HEADER_W" :play-tick="playTick" :zoom="zoom" :left="scrollX" :locked="sourceFrozen"
      @patch="patchSource" @select="noteSelection=$event" @seek="seek" @pan="pan" @zoom="setZoom" @loop="auditionRange"
      @interacting="partInteracting=$event" />
    <div class="arr-canvas-wrap" v-show="step==='arrange'" ref="wrap" data-guide="arrange-canvas" @scroll.passive="scrollLanes" @wheel="onWheel">
      <div class="arr-surface" :style="{height:contentHeight+'px'}">
        <div class="arr-viewport">
          <canvas ref="cv" class="arr-canvas" tabindex="0" :aria-label="t('编排时间线')"
              aria-keyshortcuts="Shift+F10" aria-haspopup="menu" @keydown="clipMenuKey"
              @pointerdown="beginCanvas" @pointermove="onHover"
              @pointerleave="clearHover" @dblclick="onDblClick" @contextmenu.prevent="onCtx" />
          <output v-if="dragLabel" class="arr-drag-label" :class="{invalid:!dragLabel.valid}"
            :style="{left:dragLabel.x+'px',top:dragLabel.y+'px'}">{{dragLabel.text}}</output>
          <output v-if="reorder" class="arr-drag-label" :class="{invalid:reorder.to<0}" :style="{left:HEADER_W+'px',top:RULER_H+'px'}">
            {{reorder.to<0?t('无法放置到此轨道'):t('拖动排序')+' · '+(reorder.from+1)+' → '+(reorder.to+1)}}
          </output>
          <i v-if="song && playTick>=scrollX && xOfTick(playTick)<viewWidth" class="arr-headline" :style="{transform:'translateX('+xOfTick(playTick)+'px)'}"></i>
          <div v-if="song" class="arr-corner"><Icon name="layers" :size="13"/>{{t('轨道')}}<b>{{state.tracks.length}}</b></div>
          <div v-if="song" class="arr-heads">
            <div v-for="{tr,ti} in visibleLanes" :key="tr.id" class="arr-head"
              :class="{chosen:selectedLanes.has(tr.id),quiet:tr.mute,locked:tr.locked,reordering:reorder?.from===ti,landing:reorder?.to===ti}"
              :style="{top: (ti*rowH-scrollY)+'px','--lane': laneColor(tr)}">
              <input v-if="renameId===tr.id" class="arr-rename" :aria-label="t('轨道名称')" maxlength="64"
                :value="tr.name" @keydown.enter="renameTrack(tr,$event)" @keydown.esc="renameTrack(tr,$event)" @blur="renameTrack(tr,$event)" />
              <button v-else class="arr-track-title" data-track-order :data-index="ti"
                :title="(tr.name || t('轨道')+' '+(ti+1))+' · '+(tr.locked?t('轨道已锁定'):t('拖动排序 · Alt + ↑↓')+' · F2')"
                :aria-keyshortcuts="tr.locked?undefined:'F2 Alt+ArrowUp Alt+ArrowDown'" @keydown="headKey"
                @click="selectLane(tr)" @dblclick="beginRename(tr)" @keydown.f2.stop.prevent="beginRename(tr)" @pointerdown="headGesture.down">
                <span>{{String(ti+1).padStart(2,'0')}}</span><b>{{tr.name || t('轨道')+' '+(ti+1)}}</b>
              </button>
              <div class="arr-flags">
                <button class="arr-ms mute" :aria-pressed="!!tr.mute" :title="t('静音')" :aria-label="t('静音')" @click.stop="toggleTrackFlag(tr, 'mute')">M</button>
                <button class="arr-ms solo" :aria-pressed="!!tr.solo" :title="t('独奏')" :aria-label="t('独奏')" @click.stop="toggleTrackFlag(tr, 'solo')">S</button>
                <button class="arr-ms" :aria-pressed="!!tr.locked" :title="t('锁定轨道')" :aria-label="t('锁定轨道')" @click.stop="toggleTrackFlag(tr,'locked')"><Icon :name="tr.locked?'lock':'unlock'" :size="12"/></button>
              </div>
              <span class="arr-split-row" role="separator" aria-orientation="horizontal" :data-row="ti" :tabindex="ti===0?0:-1"
                :aria-label="t('行高')" :aria-valuenow="rowH" aria-valuemin="48" aria-valuemax="96"
                @pointerdown="heightGesture.down" @dblclick="resetLayout('row')" @keydown="separatorKey($event,false)"></span>
            </div>
          </div>
          <span v-if="song" role="separator" class="arr-split-col" tabindex="0" aria-orientation="vertical"
            :aria-valuenow="HEADER_W" :aria-label="t('轨道头宽度')" aria-valuemin="132" :aria-valuemax="headerLimit"
            @pointerdown="widthGesture.down" @dblclick="resetLayout('head')" @keydown="separatorKey($event,true)"></span>
          <div v-if="!song" class="arr-empty">{{t('还没有载入曲目')}}</div>
        </div>
      </div>
    </div>
    <StudioParts v-if="step==='arrange'&&song?.studioId" :song="song" :head="HEADER_W" :zoom="zoom" :scroll-x="scrollX" :play-tick="playTick" :snap="snap"
      :can-undo="canHistory('undo')" :can-redo="canHistory('redo')" @history="runHistory"
      :show-waves="showWaves" :show-gain="showGain" :panel-height="panelHeight" @resize-panel="resizeParts"
      :grid-ticks="gridTicks" :row-height="rowH" @pan="pan" @interacting="partInteracting=$event" @wheel-timeline="onWheel"/>
    <footer class="arr-foot" v-if="song&&step==='arrange'">
      <span class="arr-stat"><template v-if="audioCount">{{audioCount}} {{t('音频轨')}} · MIDI </template>{{clipCount}} {{t('片段')}} · {{markerCount}} {{t('标记')}} · {{regionCount}} {{t('区间')}}</span>
      <input type="range" class="arr-pan" min="0" :max="maxScroll" step="any" :disabled="!maxScroll" :value="scrollX"
             :style="{'--thumb':Math.min(100,100*visibleTicks/Math.max(1,totalTicks))+'%'}"
             :aria-label="t('编排时间线')" @input="scrollX=$event.target.valueAsNumber">
    </footer>
    <section v-if="inspect && primary && step==='arrange'" class="arr-properties" data-guide="arrange-properties">
      <header><b>{{t('片段属性')}} · {{selection.size}}</b><button class="btn sm ghost" :aria-label="t('关闭')" @click="inspect=false"><Icon name="close" :size="14"/></button></header>
      <button class="btn sm" :disabled="sourceFrozen" :title="sourceFrozen?t('轨道已锁定'):undefined" @click="focusClip(primary)"><Icon name="roll" :size="14"/>{{t('聚焦编辑')}}</button>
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
        <input type="color" :value="primary.color || themeColor('--accent-sky')" @change="changeProperty('color',$event)">
      </label>
      <button class="btn sm" :disabled="selection.size < 2" title="Ctrl+G" @click="setGroup(true)">{{ t('组合片段') }}</button>
      <button v-if="selectedGroup" class="btn sm" title="Ctrl+Shift+G" @click="setGroup(false)">{{ t('取消组合') }}</button>
      </template>
      <span v-else>{{t('轨道已锁定')}}</span>
      <button class="btn sm ghost" @click="clearSelection">{{ t('清除选区') }}</button>
    </section>
    </div>
    <Teleport to="body">
    <div v-if="arrCtx" class="arr-ctx-mask" @click.self="closeCtx" @contextmenu.prevent="closeCtx">
      <Transition name="mnu">
      <div class="arr-ctx" ref="contextMenu" role="menu" :aria-label="t('片段')" @keydown.stop="clipMenuNavigation" :style="{ left: arrCtx.x + 'px', top: arrCtx.y + 'px' }">
        <button role="menuitem" @click="ctxFocus"><Icon name="edit" :size="13" />{{ t(sourceFrozen?'校对':'聚焦编辑') }}</button>
        <button role="menuitem" :disabled="frozen" @click="ctxSplit"><Icon name="cut" :size="13" />{{ t('在播放头切分') }}</button>
        <button role="menuitem" :disabled="frozen" @click="ctxDup(false)"><Icon name="copy" :size="13" />{{ t('联动复制') }}</button>
        <button role="menuitem" :disabled="frozen" @click="ctxDup(true)"><Icon name="copy" :size="13" />{{ t('独立复制') }}</button>
        <button role="menuitem" class="danger" :disabled="frozen" @click="ctxDelete"><Icon name="trash" :size="13" />{{ t('删除片段') }}</button>
      </div>
      </Transition>
    </div>
    </Teleport>
  </div>
</template>

<style scoped>
.arrange-page {
  container:arrange / inline-size; position:relative; isolation:isolate; display:flex; flex-direction:column;
  flex:1; min-height:0; min-width:0; overflow:auto; background:var(--surface); color:var(--text);
  --line:1px solid var(--hairline); --hover:color-mix(in srgb,var(--accent) 8%,transparent);
  --pressed:color-mix(in srgb,var(--accent) 14%,var(--surface));
}
.arr-toolbar, .arr-steps, .arr-tools, .arr-group, .arr-position,
.arr-properties label, .arr-properties header, .arr-popover label, .arr-foot, .arr-flags, .arr-corner {
  display:flex; align-items:center; gap:var(--sp-1);
}
.arr-toolbar {
  position:relative; flex:none; z-index:6; border-bottom:var(--line); padding:var(--sp-1) var(--sp-2);
  font-size:var(--fs-sm); white-space:nowrap; background:var(--surface);
}
.arr-tools { flex:1; overflow:auto hidden; min-width:0; scrollbar-width:thin; }
.arr-group { flex:none; gap:0; }
.arr-group + .arr-group { border-left:var(--line); padding-left:var(--sp-1); }
.arr-steps { flex:none; padding:2px; gap:0; border-radius:var(--r-md); background:var(--surface-soft); }
.arr-toolbar button, .arr-head button {
  display:inline-flex; flex:none; align-items:center; justify-content:center; gap:var(--sp-1);
  font:inherit; line-height:1.15; color:var(--text2); background:transparent; cursor:pointer; border:0;
  border-radius:var(--r-sm); padding:0 var(--sp-2); height:28px; min-width:28px; white-space:nowrap;
}
.arr-steps button { font-weight:600; height:26px; padding:0 var(--sp-3); }
.arr-toolbar button:hover:enabled, .arr-head button:hover { color:var(--accent); background:var(--hover); }
.arr-toolbar button:is([aria-pressed=true],[aria-expanded=true]) { color:var(--accent); background:var(--pressed); }
.arr-steps button[aria-pressed=true] { color:var(--accent); background:var(--surface); box-shadow:var(--shadow-sm); }
.arr-toolbar button:disabled, .arr-ctx button:disabled { opacity:.38; cursor:default; }
.arrange-page :is(button,input,select):focus-visible { outline:2px solid var(--accent); outline-offset:-2px; }
.arr-position { color:var(--text2); padding:0 var(--sp-1); font-variant-numeric:tabular-nums; }
.arr-position span { color:var(--muted); padding-inline:3px; font-size:var(--fs-xs); }
.arr-grid, .arr-position input, .arr-properties input:not([type=range]) {
  min-width:0; border:var(--line); border-radius:var(--r-sm); background:var(--surface-soft);
  color:var(--text); font:inherit; font-variant-numeric:tabular-nums; padding:2px 5px; height:26px;
}
.arr-position input { width:7ch; text-align:center; }
.arr-grid { max-width:24ch; cursor:pointer; }
.arr-grid:disabled { opacity:.5; }
.arr-grid:hover,.arr-position input:hover { border-color:var(--border-strong); }
.arr-popover, .arr-properties {
  position:absolute; top:var(--sp-1); right:var(--sp-2); z-index:5;
  width:min(270px,calc(100% - var(--sp-4))); max-height:calc(100% - var(--sp-2)); overflow:auto;
  padding:var(--sp-2); background:var(--surface); border:var(--line); border-radius:var(--r-md);
  box-shadow:var(--shadow-lg); font-size:var(--fs-sm); scrollbar-width:thin;
}
.arr-toolbar .arr-popover { top:100%; max-height:min(60vh,480px); }
.arr-popover > div { display:grid; gap:var(--sp-1); }
.arr-popover > div + div { margin-top:var(--sp-1); padding-top:var(--sp-1); border-top:var(--line); }
.arr-popover button, .arr-popover label { padding:0 var(--sp-2); gap:var(--sp-2); justify-content:flex-start; min-height:29px; }
.arr-popover label { justify-content:space-between; }
.arr-popover kbd { margin-left:auto; color:var(--muted); font-size:var(--fs-xs); }
.arr-popover select { flex:1; }
.arr-popover input { min-width:45px; flex:1; }
.arr-properties { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:var(--sp-2); padding:var(--sp-3); }
.arr-properties :is(label, header, span, small) { grid-column:1/-1; color:var(--text2); }
.arr-properties header { justify-content:space-between; color:var(--text); padding-bottom:var(--sp-1); border-bottom:var(--line); }
.arr-properties label { display:grid; grid-template-columns:35% minmax(0,1fr); }
.arr-properties input, .arr-properties select { width:100%; min-width:0; }
.arr-properties input[type=color] { cursor:pointer; }
.arr-properties small { margin-top:calc(-1 * var(--sp-1)); text-align:end; color:var(--muted); }
.arr-properties .btn { white-space:normal; min-width:0; height:auto; padding:var(--sp-1); }
.arrange-page :deep(.ch-strip), .arrange-page :deep(.parts) {
  border:0; border-radius:0; border-bottom:var(--line); box-shadow:none;
}
.arrange-page :deep(.ch-strip) { padding:2px var(--sp-2); }
.arrange-page :deep(.ch-line:not(.ch-edit)) { overflow-x:auto; scrollbar-width:thin; }
.arrange-page :deep(.ch-now) { flex:0 0 62px; overflow:hidden; text-overflow:ellipsis; padding-left:var(--sp-1); }
.arrange-page :deep(.ch-next) { flex:0 0 calc(var(--arr-head) - 62px - 2 * var(--sp-2) - 2 * var(--sp-1)); overflow:hidden; text-overflow:ellipsis; }
.arrange-page :deep(.ch-line button) { font-size:var(--fs-xs); min-height:24px; }
.arrange-page :deep(.parts) { border-top:var(--line); }
.arr-desk :deep(.detail) { border:0; box-shadow:none; border-radius:0; }
.arr-desk :deep(.detail > .tools) {
  flex-wrap:nowrap; white-space:nowrap; overflow:auto hidden; scrollbar-width:thin;
  padding:var(--sp-1) var(--sp-2); gap:var(--sp-1);
}
.arr-desk :deep(.detail > .tools > *) { flex:none; }
.arr-desk :deep(.detail .piano i) { background:var(--playhead); width:1.5px; }
.arrange-page :deep(.parts .inspect) { flex-wrap:nowrap; overflow:auto hidden; scrollbar-width:thin; }
.arrange-page :deep(.parts .inspect > *) { flex:none; white-space:nowrap; }
.arr-desk { flex:1; min-height:154px; min-width:0; display:flex; flex-direction:column; position:relative; }
.arr-canvas-wrap { flex:1; min-height:130px; position:relative; overflow:hidden auto; padding:0; scrollbar-width:thin; scrollbar-gutter:stable; }
.arr-surface { position:relative; min-height:100%; }
.arr-viewport { position:sticky; top:0; overflow:hidden; }
.arr-canvas { display:block; width:100%; cursor:crosshair; touch-action:none; }
.arr-empty { position:absolute; inset:0; display:grid; place-items:center; color:var(--muted); pointer-events:none; }
.arr-headline {
  position:absolute; inset:0 auto 0 0; width:1.5px; pointer-events:none; background:var(--playhead);
  box-shadow:0 0 0 1px var(--playhead-soft);
}
.arr-headline::before { content:''; position:absolute; left:-4px; border:5px solid transparent; border-top:8px solid var(--playhead); }
.arr-corner,.arr-heads { position:absolute; left:0; width:var(--arr-head); overflow:hidden; border-right:1px solid var(--border-strong); }
.arr-corner {
  top:0; height:var(--arr-ruler); padding-inline:var(--sp-3); gap:var(--sp-2); border-bottom:var(--line);
  font-size:var(--fs-xs); font-weight:600; color:var(--text2); background:var(--surface-soft);
}
.arr-corner b { font-variant-numeric:tabular-nums; color:var(--muted); margin-left:auto; }
.arr-heads { top:var(--arr-ruler); bottom:0; background:var(--surface-soft); }
.arr-head {
  position:absolute; left:0; width:100%; height:var(--arr-row); display:grid; align-content:center;
  border-left:4px solid var(--lane); border-bottom:var(--line); gap:var(--sp-1); padding-inline:var(--sp-1);
  color:var(--text); background:var(--surface); font-size:var(--fs-xs);
}
.arr-head:hover { background:color-mix(in srgb,var(--lane) 6%,var(--surface)); }
.arr-head.chosen { background:color-mix(in srgb,var(--lane) 13%,var(--surface)); }
.arr-head .arr-track-title { justify-content:flex-start; min-width:0; height:18px; gap:var(--sp-2); padding:0 var(--sp-1); }
.arr-track-title span { color:var(--muted); font-size:var(--fs-xs); font-variant-numeric:tabular-nums; }
.arr-track-title b { color:var(--text); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:var(--fs-sm); font-weight:600; }
.arr-head.quiet .arr-track-title b { color:var(--muted); }
.arr-track-title { cursor:grab; touch-action:none; }
.arr-head.locked .arr-track-title { cursor:pointer; }
.arr-head.reordering { opacity:.75; }
.arr-head.landing { box-shadow:inset 0 0 0 2px var(--accent); }
.arr-rename { width:100%; height:20px; min-width:0; font:inherit; background:var(--surface); color:var(--text); border:var(--line); }
.arr-split-row, .arr-split-col { position:absolute; touch-action:none; }
.arr-split-row { inset:auto 0 -1px; height:5px; cursor:row-resize; }
.arr-split-col { top:0; left:calc(var(--arr-head) - 4px); width:4px; height:100%; cursor:col-resize; }
.arr-split-row:hover, .arr-split-col:hover { background:color-mix(in srgb,var(--accent) 35%,transparent); }
.arr-drag-label { pointer-events:none; position:absolute; z-index:3; color:var(--text); background:var(--surface);
  padding:5px 8px; border:var(--line); border-radius:var(--r-sm); font:600 var(--fs-xs) var(--font-num); }
.arr-drag-label.invalid { color:var(--t-err); }
.arr-flags { margin-left:calc(2ch + var(--sp-3)); }
.arr-head button.arr-ms {
  min-width:24px; height:19px; padding:0; border:var(--line); border-radius:var(--r-xs);
  background:var(--surface-soft); font-weight:600; font-family:var(--font-num);
}
.arr-head button.arr-ms[aria-pressed=true] {
  --flag:var(--accent); color:var(--flag); border-color:color-mix(in srgb,var(--flag) 44%,var(--hairline));
  background:color-mix(in srgb,var(--flag) 14%,var(--surface));
}
.arr-head button.arr-ms.mute[aria-pressed=true] { --flag:var(--t-err); }
.arr-head button.arr-ms.solo[aria-pressed=true] { --flag:var(--t-warn); }
.arr-foot {
  flex:none; min-height:22px; padding:0 var(--sp-2); gap:var(--sp-3); background:var(--surface-soft);
  border-top:var(--line); color:var(--text2); font-size:var(--fs-xs); white-space:nowrap; font-variant-numeric:tabular-nums;
}
.arr-stat { min-width:calc(var(--arr-head) - var(--sp-2) - var(--sp-3)); }
.arr-foot input.arr-pan {
  appearance:none; min-width:0; flex:1; height:8px; border-radius:var(--r-pill); border:0;
  padding:0; margin:0; cursor:pointer; background:var(--hairline);
}
.arr-pan::-webkit-slider-thumb { appearance:none; width:max(24px,var(--thumb)); height:8px; border-radius:var(--r-pill); background:var(--muted); }
.arr-pan:hover:enabled::-webkit-slider-thumb { background:var(--accent); }
.arr-foot input.arr-pan:disabled { opacity:.28; cursor:default; }
@container arrange (max-width:1200px) {
  .arr-toolbar { padding-inline:var(--sp-1); }
  .arr-toolbar button { padding-inline:var(--sp-1); }
  .arr-steps button, .arr-popover button { padding-inline:var(--sp-2); }
  .arr-toolbar .arr-label { position:absolute; width:1px; height:1px; padding:0; overflow:hidden; clip-path:inset(50%); }
}
@container arrange (max-width:900px) {
  .arr-position span { display:none; }
  .arr-position input { width:5ch; padding:2px; appearance:textfield; }
  .arr-position input::-webkit-inner-spin-button { appearance:none; }
  .arr-steps button { padding-inline:var(--sp-1); }
  .arr-toolbar .arr-group { padding-left:0; }
}
@media(prefers-reduced-motion:no-preference) {
  .arr-toolbar button, .arr-head, .arr-head button { transition:background-color .13s ease,color .13s ease,opacity .13s ease; }
  .arr-toolbar button:enabled:active, .arr-head button:active { transform:scale(.965); }
  .arr-popover, .arr-properties { animation:arr-appear .15s ease-out; }
}
@keyframes arr-appear { from { opacity:0; transform:translateY(-4px); } }
.arr-ctx-mask { position: fixed; inset: 0; z-index: var(--z-ctx); }
.arr-ctx {max-height:calc(100vh - 8px);max-width:calc(100vw - 8px);box-sizing:border-box;overflow:auto;overscroll-behavior:contain}
.arr-ctx button:focus-visible,.arr-canvas:focus-visible {outline:2px solid var(--brand);outline-offset:-2px}
.arr-ctx { position: fixed; min-width: 168px; padding: var(--sp-1); border: 1px solid color-mix(in srgb, var(--ornament) 32%, var(--hairline)); border-radius: var(--r-md); background-color: color-mix(in srgb, var(--surface) 88%, transparent); backdrop-filter: var(--glass-blur); box-shadow: var(--shadow-lg); display: flex; flex-direction: column; gap: 2px; }
.arr-ctx button { display: flex; align-items: center; gap: var(--sp-2); border: 0; border-radius: var(--r-sm); background: transparent; color: var(--text); padding: var(--sp-2) var(--sp-3); font-size: var(--fs-sm); text-align: left; cursor: pointer; }
.arr-ctx button:hover { background: color-mix(in srgb, var(--accent-sapphire) 14%, var(--surface)); }
.arr-ctx button.danger { color: var(--t-err); }
</style>
