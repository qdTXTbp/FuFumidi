<script setup>
import { useUpdateGuard, protectWrite } from '../core/updateGuard';
import { themeColor, trackColorOf, TRACK_COLOR_PRESETS } from '../core/palette.js';
import { GM_INSTRUMENTS, gmDisplayName } from '../core/gmInstruments.js';
import { DRUM_NAMES } from '../core/percussion.js';
import { drumGrid, firstDrumOnset, isDrumTrack, drumHit } from '../core/drum_grid.js';
// 编辑视图：钢琴卷帘工作台（单行工具栏、可选检查器、轨道和缩略图）
import { ref, reactive, computed, watch, onMounted, onBeforeUnmount, onActivated, onDeactivated, nextTick } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Icon from '../components/Icon.vue';
import EditorCanvas from '../components/EditorCanvas.vue';
import RecordPanel from '../components/editor/RecordPanel.vue';
import LyricsLane from '../components/editor/LyricsLane.vue';
import { useAppStore } from '../stores/app';
import { applyUiScale, saveUiScale, loadDisplayPrefs } from '../core/display.js';
import { useWorkspace, SCALES } from '../stores/workspace';
import EditorMenuBar from '../components/editor/EditorMenuBar.vue';
import EditPositionReadout from '../components/editor/EditPositionReadout.vue';
import { workModeKey } from '../components/editor/work_mode.js';
import MidiToolPanel from '../components/editor/MidiToolPanel.vue';
import CommandPalette from '../components/editor/CommandPalette.vue';
import { MIDI_TOOLS } from '../core/midi-tools.js';
import { recordExport } from '../core/export_history.js';
import { ensureAudio } from '../audio.js';

import { changeTrackOrder, midiLanesLocked } from '../core/studio_tracks.js';
import { runStudioEdit, studioHistory } from '../core/studio_history.js';
import { VELOCITY_LANE } from '../core/editor_gesture.js';
import { useStudioMidiImport } from '../core/studio_midi_import.js';
import { publishEditorSelection } from '../core/workbench_range.js';
import { useDotEditor } from '../core/dot-editor.js';
import { invalidateDocument } from '../core/mcp-revision.js';
import { midiDraft } from '../core/editor-draft.js';
import { overviewWidth, paintOverviewNotes } from '../core/editor-overview.js';
import { inject, toRaw } from 'vue';
import {editingMidi} from '../core/midi-resource.js';
import { makeMidiTrack } from '../core/studio_project.js';
import { syncVocalClock } from '../core/studio_link.js';
import { useSingerStore } from '../stores/singer';
const app = useAppStore();
const studioBar = inject('studioBar', ref(null));
const { active: workModeActive, toggle: toggleWorkMode } = inject(workModeKey);
const singer = useSingerStore();
const state = app;
/* ---------------- 工作台骨架（M1）：工作区布局 / 菜单条 / 检查器分页 / 状态栏 ----------------
   布局以前散在几份 localStorage 里各写各的，现在统一走 stores/workspace.ts（键名沿用，老设置不丢）。 */
const ws = useWorkspace();
const inspTab = ref('note');
const shortcutsOpen = ref(false);

/* 检查器分页（M1）：三块面板原先竖着堆在 260~320px 宽的栏里，窄屏要滚三屏才找得到
   「网格与显示」。分页后一屏一类信息，带 0.22s 进入动画。 */
const INSP_TABS = [['note', '音符', 'cursor'], ['track', '轨道', 'music'], ['view', '视图', 'quantize']];

/* 快捷键一览（M1）：以前只写在按钮 title 里，等于没有。只列**代码里真实存在**的手势。 */
const SHORTCUT_GROUPS = [
  {name:'钢琴卷帘',rows:[['← → ↑ ↓','移动（上下改音高、左右改位置）'],['Shift+← → · 1 tick','点按微调'],
    ['Ctrl+Alt + ↔','独立复制'],['Shift+F10','上下文菜单（含参数工具直达）']]},
  {name:'CC 泳道',rows:[['← →','选择'],['↑ ↓','点按微调'],['Shift+← → · 1 tick','移动'],
    ['Insert / Del','MIDI 事件'],['Del','重置为默认力度']]},
  { name: '工具与绘制', rows: [['V', '选择工具'], ['B', '画笔工具'], ['E', '橡皮工具'], ['拖拽音符', '移动（上下改音高、左右改位置）'], ['拖音符边缘', '拉伸时值'], ['空白处点击', '画笔工具下插入音符'], ['悬停音符', '就地工具条：力度 / 时值 / 静音 / 删除 / 参数工具'], ['步进输入', '点一下落一个音并自动前进（← → 走指针，Esc 退出）']] },
  { name: '修饰键（画布）', rows: [['← / →', '步进模式下走指针（一步 = 当前步长）'], ['Alt+拖拽', '改力度（2px ≈ 1 级）'], ['Shift+拖拽', '锁定音高，只改时间位置'], ['Ctrl / Shift + 点击', '加选 / 减选'], ['Ctrl+滚轮', '缩放'], ['Shift+滚轮', '横向平移']] },
  { name: '选择', rows: [['拖拽空白', '框选音符'], ['右键音符', '上下文菜单（含参数工具直达）']] },
  { name: '编辑', rows: [['Ctrl+Shift+P', '命令面板（搜索所有命令）'], ['Ctrl+Z', '撤销'], ['Ctrl+Y', '重做'], ['Ctrl+C', '复制选中'], ['Ctrl+V', '粘贴到播放头'], ['Ctrl+A', '全选'], ['Delete', '删除选中'], ['Ctrl+S', '保存'], ['Ctrl+Shift+S', '导出 MIDI']] },
  { name: '视图与走带', rows: [['滚轮', '上下滚动音高'], ['Ctrl+滚轮', '缩放'], ['Shift+滚轮', '横向平移'], ['视图', '工作区预设：编曲 / 调教 / 校对 / 混音']] },
];
const currentSong = computed(() => app.currentSong);
const toast = (m, t) => app.toast(m, t);
const midiFileInput = ref(null);
const importingMidi = ref(false);
const setView = (v) => app.setView(v);
import { encodeMidi, midiSongOptions } from '../core/midi.js';
import { importScoreBytes, isScoreName, readScoreFile } from '../core/score-import.js';
import { applyMidiTake, midiTakeSize } from '../core/midi_take750.js';
import { appSession } from '../core/session.js';
import { commands as commandRegistry } from '../core/commands.js';
import { timelineOfSong, formatBarBeat } from '../core/timeline.js';
// P1-6 影视配乐：帧吸附 / 时间码 / 视频偏移
import { FPS_PRESETS, timecodeOfTick, videoTimeForPlayhead } from '../core/frame_snap.js';
// P1-12 任务模板：钢琴改编 / 乐队编曲 / 短视频 BGM（只改编辑偏好，不动曲目）
import { listTemplates, applyTemplate } from '../core/workspace_templates.js';
import { previewNoteBatch, sameBatch } from '../core/note_batch.js';
import NoteBatchDiff from '../components/NoteBatchDiff.vue';
import { noteName, clamp, KEY_NAME, removeNotes } from '../core/util.js';
import { fitMenu, focusMenuButton } from '../core/menu.js';
import { MACRO_DOC, macroToCmd, applyMacroScript, parseMacroScript } from '../core/macro.js';
import { SCALE_TYPES, parseCustomDegrees, scalePitchClasses } from '../core/scale.js';
import { detectKeySpec, detectChordTrack, chordPcsByName, chordMarkersOf, mergeChordMarkers } from '../core/analysis.js';
import { listArticulations, applyArticulation, upsertUserArticulation, removeUserArticulation } from '../core/articulations.js';
import {
  loadExprMap, saveExprMap, setExprAction, sanitizeExprMap, applyExprPreset, EXPR_PRESETS,
  exportExprMapJson, importExprMapJson, augmentTracks, articulationPlan,
} from '../core/expression-map.js';
import { t } from '../core/i18n.js';
import NumSlider from '../components/NumSlider.vue';
import { pointerDrag } from '../core/direct-manipulation.js';

const bridge = window.fuBridge;

function cssVar(name, fb) {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fb;
  } catch (e) { return fb; }
}

const tool = ref('pencil');
const EDIT_TOOLS = [
  { id: 'select', icon: 'cursor', name: '选择', hint: '选择 V' },
  { id: 'pencil', icon: 'pencil', name: '画笔', hint: '画笔 B' },
  { id: 'erase', icon: 'erase', name: '橡皮', hint: '橡皮 E' },
  { id: 'mute', icon: 'minus', name: '静音', hint: '静音：点击音符切换发声/静音（不删除、不改力度）' },
  { id: 'pan', icon: 'drag', name: '平移', hint: '平移时间轴' },
];
const snapRatio = ref(0.0625);
// P1-6：帧吸附（时间域吸附，适合影视配乐）与视频偏移；持久化到 localStorage
const taskTemplates = listTemplates();
/** P1-12：应用任务模板（吸附/着色/CC 泳道），未提到的偏好保持原值 */
function applyTaskTemplate(id) {
  const cur = { snapRatio: snapRatio.value, viewMode: viewMode.value, colorMode: colorMode.value, ccEnabled: ccEnabled.value };
  const r = applyTemplate(cur, id);
  if (r.prefs.snapRatio != null) snapRatio.value = r.prefs.snapRatio;
  if (r.prefs.viewMode) viewMode.value = r.prefs.viewMode;
  if (r.prefs.colorMode) colorMode.value = r.prefs.colorMode;
  if (r.prefs.ccEnabled != null) ccEnabled.value = r.prefs.ccEnabled;
  const tpl = taskTemplates.find((x) => x.id === id);
  if (tpl) toast(t('已应用模板：') + t(tpl.label), 'ok');
}
const frameSnapOn = ref((() => { try { return localStorage.getItem('fufumidi_frame_snap') === '1'; } catch (e) { return false; } })());
const videoFps = ref((() => { try { const v = Number(localStorage.getItem('fufumidi_video_fps') || ''); return FPS_PRESETS.some((p) => p.fps === v) ? v : 25; } catch (e) { return 25; } })());
const videoOffsetSec = ref((() => { try { const v = Number(localStorage.getItem('fufumidi_video_offset') || ''); return Number.isFinite(v) ? v : 0; } catch (e) { return 0; } })());
watch([frameSnapOn, videoFps, videoOffsetSec], () => {
  try {
    localStorage.setItem('fufumidi_frame_snap', frameSnapOn.value ? '1' : '0');
    localStorage.setItem('fufumidi_video_fps', String(videoFps.value));
    localStorage.setItem('fufumidi_video_offset', String(videoOffsetSec.value || 0));
  } catch (e) {}
});
const trackIndex = ref(0);
const trackColorOpen = ref(false);
const currentTrackColor = computed(() => {
  const s = song.value, tr = s && s.tracks[trackIndex.value];
  return tr ? trackColorOf(tr, trackIndex.value, { total: s.tracks.length, seed: s.name || '' }) : 'var(--stone)';
});
function renameTrack(e) {
  const s = song.value, tr = s && s.tracks[trackIndex.value];
  if (!tr) return;
  const i = trackIndex.value;
  if(editor.value?.ensureWritable(i)===false){e.target.value=tr.name;return;}
  const v = String(e.target.value || '').trim().slice(0, 64) || (t('音轨 ') + (i + 1));
  e.target.value = v;
  if (tr.name === v) return;
  editor.value?.pushStateForTrack(i,t('轨道名称'));
  tr.name = v; tr.nameEnc = 'utf8';
  editor.value?.notifyExternalEdit();
  const st = state.tracks[i]; if (st) st.name = v;
  toast(t('轨道名已更新，保存后写入 MIDI'), 'ok');
}
async function applyTrackColor(c) {
  const s = song.value, tr = s && s.tracks[trackIndex.value];
  if (!tr) return;
  await app.setTrackColor(trackIndex.value, c);
  trackColorOpen.value = false;
  editor.value?.refreshVisual?.();
  miniRev++;
  scheduleDraw();
}

let focusLockUntil = 0;
let focusLockId = null;
const timbre = ref(0);
const zoomPct = ref(100);
const editor = ref(null);
const miniEl = ref(null);
const menuOpen = ref(false);
const selectionTools = ref(false);
const advOpen = ref(false);
const advPos = ref(null);
const advStyle = computed(() => advPos.value ? { left: advPos.value.x + 'px', top: advPos.value.y + 'px', right: 'auto' } : {});
function readToolPanel(root) {
  const panel = root.closest('.ed-adv');
  if (!panel) return false;
  const r = panel.getBoundingClientRect();
  return { r, left:panel.offsetLeft, top:panel.offsetTop, scale:r.width/panel.offsetWidth || 1, previous:advPos.value };
}
function moveTools({r,left,top,scale},dx,dy) {
  advPos.value = {
    x:left + clamp(dx,8-r.left,Math.max(8-r.left,window.innerWidth-r.right-8))/scale,
    y:top + clamp(dy,8-r.top,Math.max(8-r.top,window.innerHeight-r.bottom-8))/scale,
  };
}
const toolGrip=pointerDrag({
  start:e=>readToolPanel(e.currentTarget),
  move:(e,s)=>moveTools(s.payload,s.dx,s.dy),
  cancel(reason,s){advPos.value=s.payload.previous;},
});
function moveToolsKey(e) {
  if (toolGrip.active || !['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home'].includes(e.key)) return;
  e.stopPropagation();e.preventDefault();
  if (e.key==='Home') { advPos.value=null; return; }
  const step=e.shiftKey ? 1 : 12;
  const pane=readToolPanel(e.currentTarget);
  if (pane) moveTools(pane, e.key==='ArrowLeft'?-step:e.key==='ArrowRight'?step:0,
    e.key==='ArrowUp'?-step:e.key==='ArrowDown'?step:0);
}
watch(advOpen,open=>{if(!open)toolGrip.cancel('closed');});
const recordLocked = ref(false);
const recOpen = ref(false);   // P0-3b：录音面板
// 三视图切换：钢琴卷帘 / 鼓组网格（乐谱为独立页面，见 setEditorView）
// 鼓组网格依赖当前曲目的鼓轨，换曲时只恢复通用视图。
const savedView = () => ws.layout.viewMode === 'score' ? 'score' : 'piano';
const viewMode = ref(savedView());
watch(viewMode, value => {
  if(value!=='piano'&&tool.value==='pan')tool.value='select';
  if (value === 'piano' || value === 'score') ws.layout.viewMode = value;
}, { flush: 'sync' });

// 力度曲线弹窗
const vcOpen = ref(false);
const vcCanvas = ref(null);
const vcVals = ref([]);
const vcIndex=ref(0),curvePast=ref([]),curveFuture=ref([]);

// 列表编辑器弹窗
const listOpen = ref(false);
const listDraft = ref([]);

// CC 泳道
const ccEnabled = ref(false);
/* P1-13 B4：跟随播放（默认开）——播放时视口自动滚动，让播放头留在可视区 */
const followPlay = ref((() => { try { return localStorage.getItem('fufumidi_edit_follow') !== '0'; } catch (e) { return true; } })());
function toggleFollowPlay() {
  followPlay.value = !followPlay.value;
  try { localStorage.setItem('fufumidi_edit_follow', followPlay.value ? '1' : '0'); } catch (e) {}
}
const ccNumber = ref(11);
/* CC 泳道可选目标（M5b：从 5 个扩到常用的一套）。
   管弦乐/表情写法最常用的几个：CC1 调制、CC2 呼吸、CC11 表情、CC7 音量、CC10 声像，
   加上踏板与演奏法开关类（CC64/66/67/68）——以前只有 5 个，想画 CC2 都选不到。 */
const CC_OPTIONS = [
  [1, t('CC1 调制（颤音）')], [2, t('CC2 呼吸')], [4, t('CC4 脚控')], [5, t('CC5 滑音时间')],
  [7, t('CC7 音量')], [8, t('CC8 平衡')], [10, t('CC10 声像')], [11, t('CC11 表情')],
  [64, t('CC64 延音踏板')], [65, t('CC65 弱音器')], [66, t('CC66 持续音')], [67, t('CC67 弱音踏板')],
  [68, t('CC68 连奏')], [71, t('CC71 共鸣')], [74, t('CC74 亮度')], [91, t('CC91 混响')], [93, t('CC93 合唱')],
  // P1-13 B3：128 是弯音（PB）哨兵值 —— 与 CC 共用同一条泳道，但写的是 bend 事件
  [128, t('弯音 PB（±2 半音）')],
  [VELOCITY_LANE,t('力度')],
];

const sel = reactive({ count: 0, midi: null, name: '', vel: null, start: null, len: null, bend: null });
watch(() => sel.count, count => { if (!count) selectionTools.value = false; });

const SNAPS = [
  [0, t('关')], [1, t('1 拍')], [0.75, t('附点8分')], [0.6666666667, t('三连2分')], [0.5, '1/2'],
  [0.3333333333, t('三连音')], [0.25, '1/4'], [0.125, '1/8'], [0.0625, '1/16'], [0.03125, '1/32'],
];

const song = computed(() => (currentSong.value && currentSong.value.song) || null);

// The lane mounts on demand. Hiding it preserves local text and timing edits.
const route = useRoute();
const router = useRouter();
const mountedEditor = ref(true);
const editActive = computed(() => mountedEditor.value && (route.path === '/edit' ||
  (route.path === '/views' && (route.query.tab || 'edit') === 'edit' && route.query.panel !== 'arrange')));
watch([song,editActive],([s,enabled])=>{if(enabled)editingMidi(s);},{immediate:true});
const lyricsButton = ref(null);
const lyricsLane = ref(null);
const lyricsMode = ref('idle');
const lyricsExpanded = computed(() => lyricsMode.value === 'expanded');
const lyricsOpen = computed(() => lyricsMode.value === 'lane' || lyricsExpanded.value);
const lyricsActive = computed(() => editActive.value && lyricsOpen.value);
const editRoot = ref(null);
const LYRICS_MIN = 52, LYRICS_GRIP = 8;
const LYRICS_PREF = 'fufumidi_lyrics_lane_height';
function readLyricsHeight() {
  try {
    const value = Number(localStorage.getItem(LYRICS_PREF));
    if (Number.isSafeInteger(value) && value >= LYRICS_MIN) return value;
  } catch {}
  return LYRICS_MIN;
}
const preferredLyricsHeight = ref(readLyricsHeight());
const lyricsHeight = ref(preferredLyricsHeight.value);
const paneHeight = ref(0);
const maxLyricsHeight = computed(() => Math.max(LYRICS_MIN, Math.floor(paneHeight.value * .45) - LYRICS_GRIP));
const laneHeight = computed(() => Math.min(lyricsHeight.value, maxLyricsHeight.value));
const lyricsSlim = computed(() => !lyricsExpanded.value && laneHeight.value < 130);
const resizingLyrics = ref(false);
let lyricsResize;
onMounted(() => {
  if (typeof ResizeObserver === 'undefined') return;
  lyricsResize = new ResizeObserver(([entry]) => {
    if (entry.contentRect.height > 0) paneHeight.value = entry.contentRect.height;
  });
  lyricsResize.observe(editRoot.value);
});
onBeforeUnmount(() => lyricsResize?.disconnect());
function saveLyricsHeight(height) {
  const px = clamp(Math.round(height), LYRICS_MIN, maxLyricsHeight.value);
  preferredLyricsHeight.value = lyricsHeight.value = px;
  try {
    if (px === LYRICS_MIN) localStorage.removeItem(LYRICS_PREF);
    else localStorage.setItem(LYRICS_PREF, String(px));
  } catch {}
}
function enlargeLyrics() {
  if (maxLyricsHeight.value < 176) lyricsMode.value = 'expanded';
  else lyricsHeight.value = Math.min(maxLyricsHeight.value, Math.max(220, laneHeight.value));
}
function finishLyricsResize(commit,{payload}) {
  if (commit && laneHeight.value !== payload.height) saveLyricsHeight(laneHeight.value);
  else lyricsHeight.value = payload.previous;
  resizingLyrics.value = false;
}
const lyricsGrip=pointerDrag({
  start() {
    if (!lyricsActive.value || lyricsExpanded.value || !editRoot.value) return false;
    const el = editRoot.value;
    resizingLyrics.value = true;
    return {height:laneHeight.value, previous:lyricsHeight.value, scale:el.getBoundingClientRect().height / el.offsetHeight || 1};
  },
  move(e,{dy,payload}) {
    lyricsHeight.value=clamp(payload.height-Math.round(dy/payload.scale),LYRICS_MIN,maxLyricsHeight.value);
  },
  commit:(e,s)=>finishLyricsResize(true,s),tap:(e,s)=>finishLyricsResize(false,s),
  cancel:(reason,s)=>finishLyricsResize(false,s),
});
watch([lyricsActive,lyricsExpanded,song],()=>lyricsGrip.cancel('route'));
function lyricsResizeKey(e) {
  const step = e.shiftKey ? 32 : 8;
  const positions = { Home: LYRICS_MIN, End: maxLyricsHeight.value,
    ArrowUp: laneHeight.value + step, ArrowDown: laneHeight.value - step };
  if (!Object.hasOwn(positions, e.key)) return;
  e.preventDefault();
  e.stopPropagation();
  saveLyricsHeight(positions[e.key]);
}
const lyricsRequested = computed(() => route.query.panel === 'lyrics' && editActive.value);
watch([lyricsRequested, editActive], ([requested, active]) => {
  if (requested && active && !lyricsOpen.value) lyricsMode.value = 'lane';
}, { immediate: true });
onActivated(() => { mountedEditor.value = true; });
onDeactivated(() => { mountedEditor.value = false; });
function closeLyrics() {
  lyricsMode.value = 'closed';
  lyricsHeight.value = preferredLyricsHeight.value;
  if (lyricsRequested.value) {
    const query = { ...route.query };
    delete query.panel;
    void router.replace({ query, hash: route.hash });
  }
  nextTick(() => lyricsButton.value?.focus({ preventScroll: true }));
}
function toggleLyrics() {
  advOpen.value = false;
  if (lyricsOpen.value) closeLyrics();
  else lyricsMode.value = 'lane';
}

// 速度取自曲目本身（state.tempo 是播放倍速，不是 BPM）
const bpmText = computed(() => {
  const s = song.value;
  return Math.round((s && s.initialBpm) || 120);
});
const visibleTracks = computed(() => { const s = song.value; if (!s) return []; return (s.tracks || []).map((tr, i) => ({ tr, i })); });
const curTrackInfo = computed(() => {
  const s = song.value; if (!s) return null;
  return s.tracks[trackIndex.value] || null;
});
const selMutedNow = computed(() => {
  void patternVersion.value;
  return editor.value && sel.count ? editor.value.selMuted() : false;
});

/* ---------------- 速度轨（M5，借 Cubase 的 tempo track） ----------------
   tempoMap 的每一项是 { tick, us, sec }，其中 sec 是**到该点的累计秒数**（播放换算用它）。
   所以任何一次改动后都必须整表重算 sec，而且要**原地改那个数组** ——
   core/midi.js 的 secToTick/baseSec 是闭包捕获了它的，换引用等于没改。 */
const tempoLane = ref(false);
const tempoPoints = computed(() => (((song.value && song.value.tempoMap) || [])).map((p) => ({ tick: p.tick, bpm: Math.round(60000000 / p.us * 10) / 10 })));
function rebuildTempoMap(s) {
  const tm = s.tempoMap;
  if (!tm || !tm.length) return;
  tm.sort((a, b) => a.tick - b.tick);
  if (tm[0].tick !== 0) tm.unshift({ tick: 0, us: tm[0].us, sec: 0 });
  let sec = 0;
  for (let i = 0; i < tm.length; i++) {
    if (i > 0) sec = tm[i - 1].sec + (tm[i].tick - tm[i - 1].tick) * tm[i - 1].us / 1e6 / (s.tpb || 480);
    tm[i].sec = sec;
  }
  s.initialBpm = Math.round(60000000 / tm[0].us);
}
/** 速度改动统一入口：快照 → 原地改 tempoMap → 重算 sec → 刷新播放器 */
function commitTempo(mutate) {
  const s = song.value; if (!s || !s.tempoMap) return;
  editor.value?.pushStateForTrack(-1, '速度');
  mutate(s.tempoMap);
  rebuildTempoMap(s);
  editor.value?.notifyExternalEdit();
}
function setTempoPoint(i, e) {
  const bpm = Math.max(20, Math.min(400, Number(e && e.target ? e.target.value : e) || 120));
  commitTempo((tm) => { if (tm[i]) tm[i].us = Math.round(60000000 / bpm); });
  toast(t('速度已改为 ') + bpm + ' BPM', 'ok');
}
function addTempoPoint() {
  const s = song.value; if (!s) return;
  const tick = Math.max(0, Math.round(s.secToTick(state.curSec)));
  const cur = tempoPoints.value.find((p) => p.tick === tick);
  if (cur) { toast(t('该位置已经有速度点'), 'warn'); return; }
  commitTempo((tm) => {
    let us = tm[0] ? tm[0].us : 500000;
    for (const p of tm) if (p.tick <= tick) us = p.us;
    tm.push({ tick, us, sec: 0 });
  });
  toast(t('已在播放头加入速度点'), 'ok');
}
function delTempoPoint(i) {
  if (tempoPoints.value.length < 2) { toast(t('至少要保留一个速度点'), 'warn'); return; }
  commitTempo((tm) => { tm.splice(i, 1); });
}
function resetTempo() {
  const s = song.value; if (!s) return;
  const us = s.tempoMap && s.tempoMap[0] ? s.tempoMap[0].us : 500000;
  commitTempo((tm) => { tm.length = 0; tm.push({ tick: 0, us, sec: 0 }); });
  toast(t('已清空速度点，回到单一速度'), 'ok');
}

/* ---------------- 跨轨编辑（M5b，借 Cubase / Studio One 的 multi-track edit） ----------------
   勾选若干轨后：这些轨的音符一起显示、一起命中、一起被框选，批量工具（参数工具/移调/量化…）
   直接作用于跨轨选区；撤销走**全量快照**，一次 Ctrl+Z 把所有被改的轨一起还原。 */
const editTracks = ref([]);           // 额外参与编辑的轨道下标（当前轨始终参与）
const rollLocked=computed(()=>mountedEditor.value&&midiLanesLocked(song.value,[trackIndex.value,...editTracks.value]));
const activeTool=computed(()=>rollLocked.value&&tool.value!=='pan'?'select':tool.value);
const multiEditOn = computed(() => editTracks.value.length > 0);
function toggleEditTrack(i) {
  const cur = editTracks.value;
  editTracks.value = cur.includes(i) ? cur.filter((x) => x !== i) : [...cur, i];
  editor.value?.selectNone();
  refreshSel();
}
function clearEditTracks() { editTracks.value = []; refreshSel(); }
/** 参与编辑的轨道数（含当前轨） */
const editTrackCount = computed(() => 1 + editTracks.value.filter((i) => i !== trackIndex.value).length);

/* ---------------- 技法条（M5，借 Cubase 的 articulation lane） ----------------
   演奏法在 MIDI 里就是**低音区的一个 Key Switch 音符**（midi 0..24，具体键位由 ksMap 决定）。
   技法条把它读成「从这次切换开始、到下一次切换为止」的一段，于是：
     · 一眼看出这一段在用什么技法（以前只能去钢琴卷帘最底下那几个小格子里找）；
     · 直接在条上换技法（改那个 KS 音符的音高）；
     · 选区起点一键插技法。
   演奏法本身**不是**音符字段（换音源不需要重做数据），这是刻意的。 */
const artLane = ref(false);
const newArtMidi = ref(1);
const KS_KEYS = Array.from({ length: 25 }, (_, i) => i);
const ksName = (m) => ksMap.value[m] || ('KS ' + m);
/** 只有**映射表里有的键**才算技法切换。否则一首钢琴曲低音区的 C1（midi 24）会被误读成技法。 */
const ksMappedKeys = computed(() => KS_KEYS.filter((k) => ksMap.value[k]));
const ksEmpty = computed(() => ksMappedKeys.value.length === 0);
function useDefaultKsMap() {
  const next = applyArticulation(ksMap.value, 'spitfire');
  ksMap.value = next;
  saveKS(next);
  reloadArticulations();
  toast(t('已套用 Spitfire 技法映射（可在「映射表」里改）'), 'ok');
}
const ksSegments = computed(() => {
  const s = song.value, tr = curTrackInfo.value;
  if (!s || !tr) return [];
  const ks = tr.notes.filter((n) => n.midi <= 24 && ksMap.value[n.midi]).sort((a, b) => a.start - b.start);
  const total = s.totalTicks || 0;
  return ks.map((n, i) => ({
    note: n, start: n.start, midi: n.midi, name: ksName(n.midi),
    end: i + 1 < ks.length ? ks[i + 1].start : total,
  }));
});
/** 某个 tick 处生效的技法名（悬停条/状态栏用） */
function artAt(tick) {
  let hit = null;
  for (const seg of ksSegments.value) { if (seg.start <= tick) hit = seg; else break; }
  return hit ? hit.name : '';
}
function setSegArticulation(seg, e) {
  const m = Number(e && e.target ? e.target.value : e);
  if (!Number.isFinite(m) || m === seg.midi) return;
  editor.value?.editNote(seg.note, { midi: Math.max(0, Math.min(24, Math.round(m))) });
  refreshSel(); onModified();
}
function delKsSeg(seg) {
  editor.value?.deleteNoteExternal(seg.note);
  refreshSel(); onModified();
}
function addArticulationHere() {
  const s = song.value;
  if (!s) { toast(t('请先载入 MIDI'), 'warn'); return; }
  // 下拉在某些状态下会给出空值（v-model.number → NaN），这里兜一下，别插出音高是 NaN 的音符
  const raw = Number(newArtMidi.value);
  const m = Number.isFinite(raw) ? Math.max(0, Math.min(24, Math.round(raw))) : 0;
  const sel = editor.value?.selRef();
  const tick = (sel && sel.length) ? Math.min(...sel.map((n) => n.start))
    : Math.max(0, Math.round(s.secToTick(state.curSec)));
  editor.value?.insertKeySwitch(m, tick, Math.round(s.tpb / 2));
  artLane.value = true;
  refreshSel(); onModified();
  toast(t('已在选区起插入技法：') + ksName(newArtMidi.value), 'ok');
}
function tickBar(tick) {
  const s = song.value; if (!s) return '1';
  const per = (s.tpb || 480) * ((s.sigMap && s.sigMap[0]) ? s.sigMap[0].num : 4);
  return String(Math.floor((tick || 0) / per) + 1);
}

/* ---------------- 步进输入（M4） ----------------
   开启后画笔落在「步进指针」上并自动前进；← → 手动走，工具条显示指针所在的小节:拍。 */
const stepOn = ref(false);
const stepBeats = ref(0.25);
const stepCursorTick = ref(0);
const STEP_OPTS = [[0.125, '1/32'], [0.25, '1/16'], [1 / 3, '1/8T'], [0.5, '1/8'], [1, '1/4']];
const stepTicks = computed(() => Math.max(30, Math.round(stepBeats.value * ((song.value && song.value.tpb) || 480))));
const stepCursorText = computed(() => {
  const s = song.value; if (!s) return '1:1';
  const tpb = s.tpb || 480;
  const per = tpb * ((s.sigMap && s.sigMap[0]) ? s.sigMap[0].num : 4);
  const tk = stepCursorTick.value;
  return (Math.floor(tk / per) + 1) + ':' + (Math.floor((tk % per) / tpb) + 1);
});
function onStep(tick) { stepCursorTick.value = tick || 0; }
function toggleStep() {
  stepOn.value = !stepOn.value;
  if (stepOn.value) {
    if (tool.value !== 'pencil') tool.value = 'pencil';
    const s = song.value;
    // 打开时把指针放到播放头，用户一进来就知道「下一个音落在哪」
    if (s) editor.value?.setStepCursor(Math.max(0, Math.round(s.secToTick(state.curSec))));
    toast(t('步进输入：点击音符区按步长依次落音（← → 走指针，Esc 退出）'), 'ok');
  }
}
function stepToPlayhead() {
  const s = song.value; if (!s) return;
  editor.value?.setStepCursor(Math.max(0, Math.round(s.secToTick(state.curSec))));
}

/* ---------------- 参数化 MIDI 工具（M2） ----------------
   面板本身与具体工具解耦：工具表在 core/midi-tools.js，预览在 EditorCanvas 里，
   这里只负责「传上下文 + 开关 + 结果提示」。 */
const midiToolOpen = ref(false);
const midiToolPreset = ref('');   // 从命令面板/右键菜单直达某条工具
/* ---- 悬停工具条（M3）：鼠标压到音符上就地弹一条，移开或进拖拽就收 ---- */
const hoverInfo = ref(null);
let hoverTimer = 0;
function cancelHoverHide() { if (hoverTimer) { clearTimeout(hoverTimer); hoverTimer = 0; } }
function scheduleHoverHide() { cancelHoverHide(); hoverTimer = window.setTimeout(() => { hoverInfo.value = null; hoverTimer = 0; }, 200); }
function onHover(e) {
  cancelHoverHide();
  if (!e) { scheduleHoverHide(); return; }
  hoverInfo.value = { ...e };   // 技法名由模板里的 artAt(hoverInfo.tick) 现算：改完技法不用再晃一下鼠标才更新
}
const hoverBarStyle = computed(() => {
  const h = hoverInfo.value; if (!h) return {};
  const w = 330;
  const left = Math.min(Math.max(8, h.x + 14), Math.max(8, window.innerWidth - w - 8));
  const top = Math.max(8, h.y - 42);
  return { left: left + 'px', top: top + 'px' };
});
function hoverAct(kind) {
  const n = editor.value?.hoverAction(kind) || 0;
  if (n) { hoverInfo.value = null; refreshSel(); onModified(); toast(t('已处理 ') + n + t(' 个音符'), 'ok'); }
}
function hoverMore() {
  if (!editor.value?.selectHover()) return;
  hoverInfo.value = null;
  refreshSel();
  openMidiTools('');
}
/* ---- 命令面板（M3，Ctrl+Shift+P）：数据源 = C1 命令注册表（菜单条同一份动作） ----
   v6 起菜单动作全部同步注册到 core/commands.js，命令面板 / 快捷键 / 未来宏共用一份表；
   注册表在 menuGroups 重算时重建（禁用状态随选区实时更新），冲突检测在 sync 时告警。 */
const palOpen = ref(false);
const cmdRev = ref(0);

const commands = computed(() => {
  cmdRev.value;   // 依赖注册表版本号，注册表变化时面板重算
  return commandRegistry.all().map((c) => ({
    group: c.area,
    label: c.title,
    hint: c.hint || (c.keys ? c.keys.toUpperCase().replace(/CTRL/g, 'Ctrl') : ''),
    disabled: c.disabled,
    keys: c.keys,
    run: () => { void commandRegistry.run(c.id); },
  }));
});
// Hidden tools must not subscribe the editor to the playback clock. Recompute
// the key when the panel opens or an edit changes the notes.
const toolCtx = computed(() => {
  if (!midiToolOpen.value || !editActive.value) return {};
  void drumRevision.value;
  const s = toRaw(song.value);
  let spec = scaleSpec.value;
  if (!spec && s) {
    // 没显式设调时按曲目自动判断（与画布 autoScale 同一套：detectKeySpec）
    try {
      function* melodicNotes() {
        for (const tr of s.tracks) if (!tr.isDrum) yield* tr.notes;
      }
      const k = detectKeySpec(melodicNotes());
      if (k && k.root != null) spec = { root: k.root, type: k.mode || 'major', custom: [] };
    } catch (e) { /* 判断失败就不约束 */ }
  }
  let pcs = [];
  try { pcs = spec ? scalePitchClasses(spec) : []; } catch (e) { pcs = []; }
  const tpb = (s && s.tpb) || 480;
  return {
    tpb, scalePcs: pcs, track: curTrackInfo.value,
    // Slice reads the current position when invoked, including after a seek.
    get playhead() {
      try { return s ? Math.max(0, Math.round(s.secToTick(state.curSec))) : 0; }
      catch { return 0; }
    },
  };
});
function openMidiTools(toolId) {
  if (!song.value) { toast(t('请先载入 MIDI'), 'warn'); return; }
  if (!sel.count) { toast(t('请先选中要处理的音符'), 'warn'); return; }
  midiToolPreset.value = toolId || '';
  midiToolOpen.value = true;
}
function onToolPanelClose(e) {
  midiToolOpen.value = false;
  if (e && e.applied) {
    toast(t('已应用「') + (e.tool || '') + t('」：') + e.changed + t(' 个音符'), 'ok');
    onModified();
  }
  refreshSel();
}

/* 工作区预设：一键换布局（M1）。以前「卷帘太小 / 检查器太窄」只能手动拖，拖完还不记得。 */
const VIEW_NAMES = { piano: '钢琴卷帘', drum: '鼓组网格', score: '乐谱' };
const viewLabel = computed(() => t(VIEW_NAMES[viewMode.value] || '钢琴卷帘'));
const snapLabel = computed(() => {
  const hit = SNAPS.find((s) => Math.abs(Number(s[0]) - Number(snapRatio.value)) < 1e-6);
  return hit ? hit[1] : t('关');
});
/** 密度三档（M9）：紧凑 / 标准 / 宽松 —— 只改控件高度与留白，不动布局结构 */
const DENSITIES = [['compact', '紧凑'], ['normal', '标准'], ['roomy', '宽松']];
function setDensity(v) {
  ws.layout.density = v;
  ws.save();
  toast(t('界面密度：') + t((DENSITIES.find((d) => d[0] === v) || [])[1] || ''), 'ok');
}

/** 全局 UI 缩放（M9b）：写进工作区，由 App.vue 统一施加到根节点 */
function setScale(v) {
  ws.layout.scale = v;
  ws.save();
  saveUiScale(v);
  applyUiScale(v);
  toast(t('界面缩放：') + Math.round(v * 100) + '%', 'ok');
}

function applyPreset(id) {
  ws.applyPreset(id);
  inspOpen.value = ws.layout.inspOpen;
  const p = ws.presets.find((x) => x.id === id);
  const vm = ws.layout.viewMode === 'drum' ? 'piano' : ws.layout.viewMode;
  if (vm !== viewMode.value) { viewMode.value = vm; flashView(); }
  toast(t('工作区已切换：') + t(p ? p.label : ''), 'ok');
}

/* ---------------- 菜单条（M1）：DAW 式的稳定位置 ----------------
   低频动作原先全塞在工具条的「更多 ▾」浮层里（两屏高的面板），找一次成本极高。
   这里把它们按「文件 / 编辑 / 视图 / 工具 / 帮助」重新归类，工具条只留高频动作。
   只挂**已经存在**的函数，不新增未实现的动作。 */
const menuGroups = computed(() => {
  const hasSong = !!song.value;
  const hasSel = sel.count > 0;
  return [
    { label: t('文件'), items: [
      { label: t('新建曲目'), run: newMidi },
      { label: t('导入 MIDI / 转谱…'), disabled: importingMidi.value, run: () => pickMidi() },
      { sep: true },
      { label: t('载入参考音频…'), run: loadAudio },
      { label: t('载入视频轨道…'), run: loadVideo },
      { label: t('移除视频轨道'), disabled: !videoUrl.value, run: removeVideo },
      { sep: true },
      { label: t('保存'), hint: 'Ctrl+S', run: saveMidi },
      ...(song.value?.studioId ? [] : [{ label: autoSaveOn.value ? t('自动保存：开') : t('自动保存：关'), run: toggleAutoSave }]),
      { label: t('导出 MIDI'), hint: 'Ctrl+Shift+S', run: exportMidi },
    ] },
    { label: t('编辑'), items: [
      { label: t('撤销'), hint: 'Ctrl+Z', run: undo },
      { label: t('重做'), hint: 'Ctrl+Y', run: redo },
      { sep: true },
      { label: t('复制'), hint: 'Ctrl+C', disabled: !hasSel, run: copy },
      { label: t('粘贴到播放头'), hint: 'Ctrl+V', disabled: !hasSong, run: paste },
      { label: t('克隆选区到其后'), disabled: !hasSel, run: dup },
      { sep: true },
      { label: t('全选'), hint: 'Ctrl+A', disabled: !hasSong, run: selectAll },
      { label: t('取消选择'), disabled: !hasSel, run: () => { editor.value?.selectNone(); refreshSel(); } },
      { label: t('同音高批量选择'), disabled: !hasSel, run: samePitch },
      { sep: true },
      { label: t('删除选中'), hint: 'Del', disabled: !hasSel, run: del },
    ] },
    { label: t('视图'), items: [
      { label: t('钢琴卷帘'), disabled: !hasSong, run: () => setEditorView('piano') },
      { label: t('鼓组网格'), disabled: !hasSong, run: () => setEditorView('drum') },
      { label: t('乐谱编辑'), disabled: !hasSong, run: () => setEditorView('score') },
      { sep: true },
      { label: inspOpen.value ? t('收起检查器') : t('显示检查器'), run: () => { inspOpen.value = !inspOpen.value; } },
      { label: artLane.value ? t('隐藏技法条') : t('显示技法条'), hint: t('演奏法'), run: () => { artLane.value = !artLane.value; } },
      { label: tempoLane.value ? t('隐藏速度轨') : t('显示速度轨'), hint: t('速度自动化'), run: () => { tempoLane.value = !tempoLane.value; } },
      { sep: true },
      ...DENSITIES.map((d) => ({ label: t('密度：') + t(d[1]), hint: ws.layout.density === d[0] ? '✓' : '', run: () => setDensity(d[0]) })),
      ...SCALES.map((s) => ({ label: t('界面缩放：') + Math.round(s * 100) + '%', hint: Math.abs((ws.layout.scale || 1) - s) < 1e-6 ? '✓' : '', run: () => setScale(s) })),
      { label: multiEditOn.value ? t('退出跨轨编辑') : t('跨轨编辑…'), hint: multiEditOn.value ? t('已选 ') + editTrackCount.value + t(' 轨') : t('在检查器「轨道」里勾选'), run: () => { inspOpen.value = true; inspTab.value = 'track'; if (multiEditOn.value) clearEditTracks(); } },
      { label: workModeActive.value ? t('退出工作模式') : t('工作模式'), run: toggleWorkMode },
      { sep: true },
      ...ws.presets.map((p) => ({ label: t('工作区：') + t(p.label), hint: ws.preset === p.id ? '✓' : '', run: () => applyPreset(p.id) })),
    ] },
    { label: t('工具'), items: [
      { label: t('量化到吸附网格'), disabled: !hasSel, run: quantize },
      { label: t('参数化工具（拖动即预览）'), hint: t('需先选中'), disabled: !hasSel, run: openMidiTools },
      { label: stepOn.value ? t('退出步进输入') : t('步进输入'), hint: stepOn.value ? t('当前已开启') : t('← → 走指针'), run: toggleStep },
      { label: t('智能量化（网格 + Groove）'), disabled: !hasSong, run: openSmartQuantize },
      { label: t('力度曲线（绘制包络）'), disabled: !hasSel, run: openVelCurve },
      { label: t('列表编辑器（精确数值）'), disabled: !hasSel, run: openList },
      { sep: true },
      { label: t('逻辑编辑器（批量规则）'), disabled: !hasSong, run: openLogicEditor },
      { label: t('宏面板'), disabled: !hasSong, run: openMacroPanel },
      { label: t('Key Switch 映射'), disabled: !hasSong, run: openKSMap },
      { label: t('撤销历史'), disabled: !hasSong, run: openHistory },
      { sep: true },
      { label: t('分析逐小节和弦'), disabled: !hasSong, run: analyzeChordTrack },
      { label: t('分析和弦轨 → 写入 MIDI 标记'), disabled: !hasSong, run: writeChordTrackToMidi },
      { label: t('智能伴奏'), disabled: !hasSong, run: addAccompaniment },
      { label: t('MIDI 事件'), disabled: !hasSong, run: openCCList },
      { label: t('添加延音踏板（CC64）'), disabled: !hasSong, run: addPedal },
      { sep: true },
      { label: t('删除过短音符（<80ms）'), disabled: !hasSong, run: deleteShortNotes },
      { label: t('整轨响度 -10%'), disabled: !hasSong, run: () => loudScale(0.9) },
      { label: t('整轨响度 +10%'), disabled: !hasSong, run: () => loudScale(1.1) },
    ] },
    { label: t('帮助'), items: [
      { label: t('快捷键一览'), hint: '?', run: () => { shortcutsOpen.value = true; } },
      { label: t('编辑功能介绍'), run: () => { helpOpen.value = true; } },
      { label: t('Dot 智能助手'), run: () => { app.ui.dotOpen = true; } },
      { sep: true },
      { label: t('转到转谱页'), run: () => setView('score') },
      { label: t('转到调教页'), run: () => setView('singer') },
    ] },
  ];
});

let cmdOffs = [];
function syncCommandRegistry() {
  for (const off of cmdOffs) off();
  cmdOffs = [];
  let gi = 0;
  for (const g of menuGroups.value) {
    let ii = 0;
    for (const it of g.items) {
      ii += 1;
      if (it.sep) continue;
      cmdOffs.push(commandRegistry.register({
        id: 'edit.menu.' + gi + '.' + ii,
        title: it.label, area: g.label,
        keys: (it.hint && /\+/.test(it.hint)) ? it.hint : '',
        hint: (it.hint && !/\+/.test(it.hint)) ? it.hint : '',
        when: () => !it.disabled,
        run: it.run,
      }));
    }
    gi += 1;
  }
  for (const tool of MIDI_TOOLS) {
    cmdOffs.push(commandRegistry.register({
      id: 'edit.tool.' + String(tool.id).replace(/[^a-z0-9-]/gi, '-').toLowerCase(),
      title: t(tool.name), area: t('参数工具'), hint: t(tool.group),
      when: () => sel.count > 0,
      run: () => openMidiTools(tool.id),
    }));
  }
  for (const p of ws.presets) {
    cmdOffs.push(commandRegistry.register({
      id: 'edit.preset.' + String(p.id).replace(/[^a-z0-9-]/gi, '-').toLowerCase(),
      title: t('工作区：') + t(p.label), area: t('工作区'),
      run: () => applyPreset(p.id),
    }));
  }
  const conf = commandRegistry.conflicts();
  if (conf.length) console.warn('[commands] 快捷键冲突（同一按键、同时可用）：', conf);
  cmdRev.value += 1;
}
/* 同步时机（踩过 TDZ，别再改回去）：
   menuGroups 引用了 inspOpen/helpOpen 等在 setup 后段才声明的 ref，在 setup 期间任何求值
   都会 "Cannot access before initialization"。所以：
     · onMounted 里同步一次（setup 已结束）；
     · 每次打开命令面板前再同步一次（禁用状态随当前选区刷新）。
   watch(menuGroups) 会在这个 setup 阶段读 computed，实测直接踩 TDZ —— 不要用。 */

const patternVersion = ref(0);
useDotEditor({
  active: editActive, song, canvas: editor, trackIndex, editTracks, version: patternVersion,
  busy: () => recording.value || sqOpen.value || logicOpen.value || listOpen.value || app.studioPlaying,
});
function refreshSel() {
  patternVersion.value++;
  const info = editor.value ? editor.value.selInfo() : null;
  sel.count = info ? info.count : 0;
  sel.midi = info && info.midi != null ? info.midi : null;
  sel.name = info && info.name ? info.name : '';
  sel.vel = info && info.vel != null ? info.vel : null;
  sel.start = info && info.start != null ? info.start : null;
  sel.len = info && info.len != null ? info.len : null;
  sel.bend = info && info.bend != null ? info.bend : null;
}
function onZoom(z) { zoomPct.value = Math.round(z * 100); }

/* ---------------- 工具栏操作 ---------------- */
// Use the same document chronology as StudioBar's keyboard shortcuts. Restoring
// an older all-track MIDI snapshot out of order could also undo a newer lock.
const projectHistory=computed(()=>singer.studio?.song===song.value?studioHistory(song.value):null);
const historyLocked=computed(()=>!!projectHistory.value&&(singer.busy||studioBar.value?.lock));
function historyStep(action) {
  if(historyLocked.value)return;
  if(projectHistory.value)runStudioEdit(song.value,action);
  else editor.value?.[action]();
  refreshSel();
}
function undo() { historyStep('undo'); }
function redo() { historyStep('redo'); }
function del() { editor.value?.deleteSelected(); refreshSel(); }
function quantize() { recordCmd('quantize 8'); editor.value?.quantizeSelected(); refreshSel(); }
function trUp() { recordCmd('transpose 1'); editor.value?.transposeSelected(1); refreshSel(); }
function trDown() { recordCmd('transpose -1'); editor.value?.transposeSelected(-1); refreshSel(); }
function octUp() { recordCmd('transpose 12'); editor.value?.transposeSelected(12); refreshSel(); }
function octDown() { recordCmd('transpose -12'); editor.value?.transposeSelected(-12); refreshSel(); }
function copy() { const n = editor.value?.copySelected() || 0; toast(t('已复制 ') + n + t(' 个音符'), 'ok'); }
function paste() {
  const s = song.value; if (!s) return;
  const playTick = Math.round(s.secToTick(state.curSec));
  const n = editor.value?.pasteAt(playTick) || 0;
  if (n) toast(t('已粘贴 ') + n + t(' 个音符'), 'ok');
}
function dup() { const n = editor.value?.duplicateSelected() || 0; if (n) toast(t('已克隆 ') + n + t(' 个音符'), 'ok'); }
function velUp() { recordCmd('vel_inc 3'); editor.value?.velRampSelected(3); refreshSel(); }
function velDown() { recordCmd('vel_dec 3'); editor.value?.velRampSelected(-3); refreshSel(); }
function samePitch() { editor.value?.selectSamePitch(); refreshSel(); }
function selectAll() { editor.value?.selectAll(); refreshSel(); }

/* ---------------- 钢琴卷帘右键菜单 ---------------- */
const ctxMenu = ref(null);   // { x, y, hit, tick, midi }
const ctxSub = ref('');      // '' | 'quantize' | 'transpose' | 'velocity'
/* ★ 菜单落点不许超出窗口（用户 2026-10-14 报「右键菜单过长超出工具窗口、底部点不到」）。
   旧写法把高度猜成 402，而这个菜单真实高度约 780px（26 项）—— 在窗口下半部右键，底部
   几百像素落到窗口外，永远点不到。现在：渲染后量真实尺寸再夹；高过窗口时菜单自己滚
   （CSS 的 max-height + overflow-y），子菜单改成 fixed 定位所以不会被滚动区裁掉。 */
const ctxEl = ref(null);
const ctxPos = ref(null);     // null = 还没量到 → 先隐藏，避免闪一下再跳
const ctxH = ref(0);
const ctxCap = ref(0);        // 菜单可用高度（高过就滚）
async function placeCtxMenu() {
  await nextTick();
  const el = ctxEl.value;
  if (!el||!ctxMenu.value) return;
  const availH = Math.max(120, window.innerHeight - 16);
  ctxCap.value = availH;
  const p = fitMenu(el, ctxMenu.value.x, ctxMenu.value.y);
  ctxPos.value = p || { left: ctxMenu.value.x, top: ctxMenu.value.y };
  ctxH.value = el.offsetHeight || 0;
  await nextTick();
  if(ctxMenu.value&&ctxEl.value===el)el.querySelector('button:enabled')?.focus({preventScroll:true});
}
function openCtxMenu(p) {
  if (!p) return;
  closeCtxMenu();
  ctxMenu.value = p;
  ctxPos.value = null;
  ctxSub.value = '';
  placeCtxMenu();
  // 打开菜单本身不改选中，但要把检查器同步到最新选择（右键命中音符时画布已改选）
  nextTick(refreshSel);
}
function closeCtxMenu(restore=true) {
  const anchor=ctxMenu.value?.anchor;
  ctxMenu.value=null;ctxSub.value='';ctxPos.value=null;
  if(restore&&anchor?.isConnected)anchor.focus({preventScroll:true});
}
onDeactivated(()=>closeCtxMenu(false));
watch([song,trackIndex,rollLocked],()=>closeCtxMenu(false));
/* 子菜单：fixed 定位（跟着被悬停的那一行走；贴近右缘时向左翻） */
const ctxSubPos = ref({ left: 0, top: 0 });
async function openSub(kind,e,focus=false) {
  if(rollLocked.value||!ctxMenu.value?.hit)return;
  const button=e.currentTarget;
  ctxSub.value=kind;
  await nextTick();
  const menu=ctxEl.value?.parentElement?.querySelector('.ctx-sub-fixed');
  if(!menu||ctxSub.value!==kind||!button?.isConnected)return;
  const r=button.getBoundingClientRect();
  const x=r.right+menu.offsetWidth+8>window.innerWidth?r.left-menu.offsetWidth:r.right;
  ctxSubPos.value=fitMenu(menu,x,r.top-4)||{left:8,top:8};
  if(focus)menu.querySelector('button:enabled')?.focus({preventScroll:true});
}
function contextKeys(e,sub=false){
  if(e.isComposing)return;
  if(e.key==='Escape'||(e.key==='ArrowLeft'&&sub)){
    e.preventDefault();
    if(sub){
      const trigger=ctxEl.value?.querySelector('[data-sub="'+ctxSub.value+'"]');
      ctxSub.value='';trigger?.focus({preventScroll:true});
    }else closeCtxMenu();
    return;
  }
  if(e.key==='Tab'){e.preventDefault();closeCtxMenu();return;}
  if(!sub&&e.key==='ArrowRight'&&e.target.dataset.sub){
    e.preventDefault();
    void openSub(e.target.dataset.sub,e,true);
    return;
  }
  if(!sub&&['ArrowUp','ArrowDown','ArrowLeft','Home','End'].includes(e.key))ctxSub.value='';
  focusMenuButton(e,'button:enabled');
}
/* M3：右键菜单里直达某条参数工具 / 命令面板 */
function ctxRunTool(id) { closeCtxMenu(); openMidiTools(id); }
function openPalette() { closeCtxMenu(); palOpen.value = true; }
function ctxMenuStyle() {
  const p = ctxPos.value;
  if (!p) return { left: '0px', top: '0px', visibility: 'hidden' };
  return { left: p.left + 'px', top: p.top + 'px', maxHeight: ctxCap.value + 'px' };
}
const ctxSubStyle = computed(() => ({ left: ctxSubPos.value.left + 'px', top: ctxSubPos.value.top + 'px' }));
/** 菜单项依赖选区，无选区时给出提示而不是静默失败 */
function needSel() {
  if (!editor.value || !editor.value.selCount()) {
    toast(t('请先在钢琴卷帘中选择音符'), 'warn');
    closeCtxMenu();
    return false;
  }
  return true;
}
function ctxCut() {
  if (!needSel()) return;
  const n = editor.value.copySelected() || 0;
  if (n) { editor.value.deleteSelected(); toast(t('已剪切 ') + n + t(' 个音符'), 'ok'); }
  refreshSel(); closeCtxMenu();
}
function ctxCopy() { copy(); closeCtxMenu(); }
function ctxPaste() {
  const tick = ctxMenu.value ? ctxMenu.value.tick : 0;
  const n = editor.value?.pasteAt(tick) || 0;
  if (n) toast(t('已粘贴 ') + n + t(' 个音符'), 'ok');
  refreshSel(); closeCtxMenu();
}
function ctxDup() { dup(); closeCtxMenu(); }
function ctxDelete() { del(); closeCtxMenu(); }
/** ratio 为「拍的比例」（EditorCanvas.quantize 用），N 为宏命令里的分音符数（4/ratio） */
function ctxQuantize(ratio) {
  if (!needSel()) return;
  recordCmd('quantize ' + Math.round(4 / ratio));
  editor.value.quantizeSelected(ratio);
  refreshSel(); closeCtxMenu();
}
function ctxTranspose(d) {
  if (!needSel()) return;
  recordCmd('transpose ' + d);
  editor.value.transposeSelected(d);
  refreshSel(); closeCtxMenu();
}
function ctxVel(d) {
  if (!needSel()) return;
  recordCmd('vel_' + (d > 0 ? 'inc' : 'dec') + ' ' + Math.abs(d));
  editor.value.velRampSelected(d);
  refreshSel(); closeCtxMenu();
}
function ctxVelReset() {
  if (!needSel()) return;
  editor.value.setSelVel(80);
  toast(t('已重置力度为默认值 80'), 'ok');
  refreshSel(); closeCtxMenu();
}
function ctxSamePitch() { if (!needSel()) return; samePitch(); closeCtxMenu(); }
/** 静音/取消静音选中音符（只影响发声，删除与导出不受影响） */
function ctxMute(on) {
  if (!needSel()) return;
  editor.value.setSelMuted(on);
  toast(on ? t('已静音选中音符') : t('已取消静音'), 'ok');
  refreshSel(); closeCtxMenu();
}
function ctxSelectAll() { selectAll(); closeCtxMenu(); }
function ctxSelectNone() { editor.value?.selectNone(); refreshSel(); closeCtxMenu(); }
function ctxToggleScaleSnap() { scaleSnap.value = !scaleSnap.value; closeCtxMenu(); }
/** 量化选项：label + 拍比例 */
const CTX_QUANTIZE = [
  [t('1/4 音符'), 1],
  [t('1/8 音符'), 0.5],
  [t('1/16 音符'), 0.25],
  [t('1/32 音符'), 0.125],
  [t('1/8 三连音'), 1 / 3],
];

/* ---------------- 力度曲线 ---------------- */
let curveSelection=[];
function openVelCurve() {
  const notes=editor.value?.selRef()||[];
  if (!notes.length) { toast(t('请先在钢琴卷帘中选择音符'), 'warn'); return; }
  // selRef uses the same stable order as applyVelCurve, including chord ties.
  // Leave untouched notes at their recorded velocity rather than a preset ramp.
  curveSelection=notes;
  vcVals.value=notes.map(note=>note.vel);
  vcIndex.value=0;
  vcOpen.value = true;
  nextTick(drawVelCurve);
}
function drawVelCurve() {
  const cv = vcCanvas.value;
  if (!cv) return;
  const dpr = window.devicePixelRatio || 1;
  const W = cv.clientWidth || 480, H = cv.clientHeight || 160;
  if (cv.width !== Math.floor(W * dpr) || cv.height !== Math.floor(H * dpr)) { cv.width = Math.floor(W * dpr); cv.height = Math.floor(H * dpr); }
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  g.fillStyle = cssVar('--surface-soft', 'rgba(10,10,10,0.04)'); g.fillRect(0, 0, W, H);
  // 力度参考网格
  g.strokeStyle = cssVar('--hairline', 'rgba(10,10,10,0.08)'); g.lineWidth = 1;
  for (let v = 0; v <= 127; v += 32) {
    const y = H - v / 127 * (H - 10) - 5;
    g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke();
  }
  g.fillStyle = cssVar('--stone', 'rgba(10,10,10,0.45)'); g.font = '9px "FuFumidi Mochi", monospace';
  g.fillText('127', 3, 10); g.fillText('1', 3, H - 5);
  // 曲线
  const n = vcVals.value.length;
  if (!n) return;
  const x0 = 26, xw = W - x0 - 8;
  g.strokeStyle = themeColor('--curve', '#1456f0'); g.lineWidth = 1.6; g.beginPath();
  vcVals.value.forEach((v, i) => {
    const x = x0 + (n > 1 ? i / (n - 1) * xw : 0);
    const y = H - 5 - (v / 127) * (H - 10);
    if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
  });
  g.stroke();
  // 音符落点
  g.fillStyle = themeColor('--playhead', '#ff5530');
  vcVals.value.forEach((v, i) => {
    const x = x0 + (n > 1 ? i / (n - 1) * xw : 0);
    const y = H - 5 - (v / 127) * (H - 10);
    g.beginPath(); g.arc(x, y, i===vcIndex.value?4.5:2.5, 0, Math.PI * 2); g.fill();
  });
}
// Keep a local undo point for each draft stroke. Applying writes once through
// the editor's existing project history. Cancelling does not touch the song.
const curveSnapshot=()=>({values:vcVals.value.slice(),index:vcIndex.value});
function restoreCurve(snapshot) {
  vcVals.value=snapshot.values;
  vcIndex.value=snapshot.index;
  drawVelCurve();
}
function rememberCurve(before) {
  if(!before.values.some((v,i)=>v!==vcVals.value[i]))return;
  curvePast.value.push(before);
  if(curvePast.value.length>Math.max(1,Math.min(24,Math.floor(131072/before.values.length))))curvePast.value.shift();
  curveFuture.value=[];
}
function undoCurve(redo=false) {
  if(curveGrip.active)return;
  const from=redo?curveFuture:curvePast, to=redo?curvePast:curveFuture;
  if(!from.value.length)return;
  const active=document.activeElement;
  to.value.push(curveSnapshot());
  restoreCurve(from.value.pop());
  if(active?.matches('.vc-inputs button')&&!from.value.length) {
    nextTick(()=>active.parentElement?.querySelector('button:enabled')?.focus({preventScroll:true}));
  }
}
function curveKeys(e) {
  if(!(e.ctrlKey||e.metaKey)||e.isComposing)return;
  const k=e.key.toLowerCase();
  if(k!=='z'&&k!=='y')return;
  e.stopPropagation();e.preventDefault();
  undoCurve(k==='y'||e.shiftKey);
}
function editCurvePoint(e,index) {
  const field=e.currentTarget;
  const old=index?vcIndex.value+1:vcVals.value[vcIndex.value];
  const next=Number.isFinite(field.valueAsNumber)?clamp(Math.round(field.valueAsNumber),1,index?vcVals.value.length:127):old;
  field.value=String(next);
  if(next===old)return;
  if(index)vcIndex.value=next-1;
  else {
    const before=curveSnapshot();
    vcVals.value[vcIndex.value]=next;
    rememberCurve(before);
  }
  drawVelCurve();
}
let vcLast = null;
function finishStroke(e,s) { vcLast=null;rememberCurve(s.payload); }
const curveGrip=pointerDrag({
  threshold:1,
  start(e){
    if(!vcCanvas.value||!vcVals.value.length)return false;
    vcLast=null;
    const before=curveSnapshot();
    vcPaint(e);
    return before;
  },
  move:vcPaint,commit:finishStroke,tap:finishStroke,
  cancel(reason,s){vcLast=null;restoreCurve(s.payload);},
});
watch(vcOpen,open=>{
  if(!open){
    curveGrip.cancel('closed');
    curveSelection=[];
    curvePast.value=[];curveFuture.value=[];
  }
});
function vcPaint(e) {
  const cv = vcCanvas.value; if (!cv) return;
  const rect = cv.getBoundingClientRect();
  const x = e.clientX - rect.left, y = e.clientY - rect.top;
  const W = rect.width, H = rect.height;
  const n = vcVals.value.length;
  if (!n) return;
  const x0 = 26, xw = W - x0 - 8;
  const idx = clamp(Math.round((x - x0) / Math.max(1, xw) * (n - 1)), 0, n - 1);
  const v = clamp(Math.round((H - 5 - y) / (H - 10) * 127), 1, 127);
  if (vcLast != null && vcLast.idx !== idx) {
    // 从上次位置到当前位置线性插值填充，保证拖拽画线连续覆盖
    const from = vcLast.idx, toIdx = idx, vFrom = vcLast.v;
    const step = Math.sign(toIdx - from);
    const span = Math.max(1, Math.abs(toIdx - from));
    for (let i = from; i !== toIdx + step; i += step) {
      const t = Math.abs(i - from) / span;
      const iv = Math.round(vFrom + (v - vFrom) * t);
      if (i >= 0 && i < n) vcVals.value[i] = iv;
    }
  } else {
    vcVals.value[idx] = v;
  }
  vcIndex.value=idx;
  vcLast = { idx, v };
  drawVelCurve();
}
function applyVelCurve() {
  if(curveGrip.active)return;
  const notes=editor.value?.selRef()||[];
  if (!notes.length || notes.length!==curveSelection.length || notes.some((note,i)=>note!==curveSelection[i])) {
    vcOpen.value=false;
    toast(t('请先在钢琴卷帘中选择音符'),'warn');
    return;
  }
  if (!notes.some((note,i)=>note.vel!==vcVals.value[i])) {vcOpen.value=false;return;}
  if(!editor.value?.applyVelCurve([...vcVals.value])){toast(t('请先在钢琴卷帘中选择音符'),'warn');return;}
  vcOpen.value = false;
  refreshSel();
  toast(t('力度曲线已应用'), 'ok');
}

/* ---------------- 列表编辑器 ---------------- */
function openList() {
  const refs = editor.value?.selRef();          // 实时引用，按 start 排序
  if (!refs || !refs.length) { toast(t('请先在钢琴卷帘中选择音符'), 'warn'); return; }
  if (!editor.value.beginPreview(refs)) { toast(t('请先在钢琴卷帘中选择音符'), 'warn'); return; }
  listDraft.value = refs.map(n => ({ start: n.start, end: n.end, midi: n.midi, vel: n.vel }));
  listOpen.value = true;
}
/* 列表编辑器改成**即时生效**（M4）：打开时进预览态，改哪一格画布上立刻变，
   确定才落成一个撤销点，取消/Esc 一次还原。
   顺序很关键：草稿按 start 排序生成，预览基线也用同一份 selRef()（同样按 start 排序）——
   于是「下标 ↔ 音符」是稳定映射，用户把某个音拖到别的位置时表格不会跳行。 */
function applyListDraft() {
  const arr = listDraft.value;
  editor.value?.applyPreviewNow((notes) => {
    notes.forEach((n, i) => {
      const d = arr[i]; if (!d) return;
      n.start = Math.max(0, Math.round(d.start));
      n.end = Math.max(n.start + 1, Math.round(d.end));
      n.midi = clamp(Math.round(d.midi), 0, 127);
      n.vel = clamp(Math.round(d.vel), 1, 127);
    });
    return notes.length;
  });
}
function applyList() {
  const n = editor.value?.commitPreview() || 0;
  listOpen.value = false;
  toast(t('已应用 ') + n + t(' 个音符的修改'), 'ok');
  refreshSel(); onModified();
}
function cancelList() {
  editor.value?.cancelPreview();
  listOpen.value = false;
  refreshSel();
}
function saveList() {
  editor.value?.applyDraft(listDraft.value);
  listOpen.value = false;
  refreshSel();
  toast(t('列表修改已应用'), 'ok');
}
function addPedal() {
  const n = editor.value?.addPedal() || 0;
  if (n) toast(t('已添加踏板（CC64 起止）'), 'ok');
  else toast(t('请先选择音符或载入曲目'), 'warn');
}
function delPedal() {
  const n = editor.value?.delPedal() || 0;
  if (n) toast(t('已删除 ') + n + t(' 个踏板事件'), 'ok');
  else toast(t('区间内没有踏板事件'), 'warn');
}
function setLoopFromSel() {
  const sel = editor.value?.selRef();
  if (!sel || !sel.length) { toast(t('请先选择音符，再设置为选区循环'), 'warn'); return; }
  let a = Infinity, b = 0;
  for (const n of sel) { a = Math.min(a, n.start); b = Math.max(b, n.end); }
  if (!app.setPracticeLoop(a,b)) { toast(t('练习区间至少需要 0.1 秒'), 'warn'); return; }
  toast(t('已设置选区循环（') + a + ' - ' + b + t('）'), 'ok');
}
function clearLoopSel() {
  const s = song.value;
  if (!s) return;
  app.clearPracticeLoop();
  toast(t('已清除循环'), 'ok');
}

// 鼓组网格视图（原独立弹窗 → 收编为编辑器内的第二视图）
const drumTrack = ref(-1);
const drumCv = ref(null);
const drumPage = ref(0);
const drumDivision = ref(8);
const drumRevision = ref(0);
const DRUM_PITCHES = Object.keys(DRUM_NAMES).map(Number);
const drumTracks = computed(() => {
  // The MIDI editor owns raw track arrays, including during undo and redo.
  void drumRevision.value;
  return (song.value?.tracks || []).map((t, i) => ({ i, t })).filter(x => isDrumTrack(x.t));
});
const drumLayout = computed(() => {
  void drumRevision.value;
  return drumGrid(song.value, drumPage.value, drumDivision.value);
});
watch(song, () => { drumPage.value = 0; drumTrack.value = -1; });
watch(drumTracks, tracks => {
  if (!tracks.some(x => x.i === drumTrack.value)) drumTrack.value = tracks[0]?.i ?? -1;
}, { immediate:true });
/* 鼓组命名（M4，借 REAPER 的 note name map）：GM 名字只是默认值，
   用户自己的鼓机/音源映射经常不一样（36 是 Kick 还是别的），所以允许逐音改名并持久化。 */
const DRUM_NAME_KEY = 'fufumidi_drum_names';
const drumNames = ref((() => { try { return JSON.parse(localStorage.getItem(DRUM_NAME_KEY) || '{}') || {}; } catch (e) { return {}; } })());
const drumNameOpen = ref(false);
const drumNameDraft = ref({});
function drumName(midi) { return drumNames.value[midi] || DRUM_NAMES[midi] || String(midi); }
function openDrumNames() {
  drumNameDraft.value = {};
  for (const p of DRUM_PITCHES) drumNameDraft.value[p] = drumNames.value[p] || '';
  drumNameOpen.value = true;
}
function saveDrumNames() {
  const out = {};
  for (const p of DRUM_PITCHES) { const v = String(drumNameDraft.value[p] || '').trim(); if (v) out[p] = v; }
  drumNames.value = out;
  try { localStorage.setItem(DRUM_NAME_KEY, JSON.stringify(out)); } catch (e) {}
  drumNameOpen.value = false;
  nextTick(drawDrum);
  toast(t('鼓组命名已保存'), 'ok');
}
function resetDrumNames() { drumNameDraft.value = {}; }

/**
 * 三视图切换：钢琴卷帘 / 鼓组网格 / **五线谱（就地编辑）**。
 *
 * ★ 乐谱以前是「跳转到乐谱页」——那是只读的刻版视图（abcjs/Verovio），看完还得跳回来改。
 *   现在乐谱是**同一份数据的另一种编辑器视图**：选中/撤销/吸附/播放头与卷帘共用，
 *   在谱面上直接点选、拖动改音高、画笔插音符、改时值，改的就是 MIDI。
 *   只读的精排谱（带排版/导出 PDF/PNG）仍然在「乐谱」页。
 */
/* 视图切换的过渡：画布用 v-show 保活（不能重建，否则丢撤销历史与视图位置），
   所以这里只做一次「淡入 + 轻微上浮」的闪动，提示画面内容换了。 */
const viewFlash = ref(false);
let viewFlashTimer = 0;
function flashView() {
  viewFlash.value = false;
  clearTimeout(viewFlashTimer);
  nextTick(() => {
    viewFlash.value = true;
    viewFlashTimer = window.setTimeout(() => { viewFlash.value = false; }, 300);
  });
}

function setEditorView(v) {
  if (v === 'drum') { openDrumEditor(); flashView(); return; }
  if (!song.value) { toast(t('请先载入 MIDI'), 'warn'); return; }
  const next = (v === 'score') ? 'score' : 'piano';
  if (next !== viewMode.value) flashView();
  viewMode.value = next;
  if (v === 'score') nextTick(() => editor.value?.focusSelection());
}

/* ---------------- 乐谱视图工具（时值/附点/谱号） ---------------- */
const scoreDot = ref(false);
const scoreClefUi = ref('auto');
const SCORE_DURS = [
  { q: 4, label: '全' }, { q: 2, label: '二分' }, { q: 1, label: '四分' },
  { q: 0.5, label: '八分' }, { q: 0.25, label: '十六分' },
];
/** 点一下时值：既设为「画笔插入的时值」，也改当前选中的音符 */
function pickScoreDur(q) {
  const tpb = (song.value && song.value.tpb) || 480;
  const tks = Math.round(q * tpb * (scoreDot.value ? 1.5 : 1));
  editor.value?.setInsert(tks, scoreDot.value);
  if (editor.value && editor.value.selCount() > 0) { editor.value.setSelLen(tks); refreshSel(); }
}
function toggleScoreDot() {
  scoreDot.value = !scoreDot.value;
  editor.value?.setInsert(null, scoreDot.value);
}
function pickClef(c) {
  scoreClefUi.value = c;
  if (editor.value && editor.value.scoreClef) { editor.value.scoreClef.value = c; editor.value.draw(); }
}
function openDrumEditor() {
  if (!song.value) { toast(t('请先载入 MIDI'), 'warn'); return; }
  if (drumTracks.value.some(x => x.i === trackIndex.value)) drumTrack.value = trackIndex.value;
  viewMode.value = 'drum';
  nextTick(drawDrum);
}
function drawDrum() {
  const cv = drumCv.value, tr = song.value?.tracks[drumTrack.value];
  if (!cv || !isDrumTrack(tr) || !cv.clientWidth || !cv.clientHeight) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = cv.clientWidth, h = cv.clientHeight;
  if (cv.width !== Math.floor(w * dpr) || cv.height !== Math.floor(h * dpr)) {
    cv.width = Math.floor(w * dpr); cv.height = Math.floor(h * dpr);
  }
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0,0,w,h);
  const { cells } = drumLayout.value;
  const rowH = h / DRUM_PITCHES.length, colW = w / cells.length;
  const hair = cssVar('--hairline', 'rgba(10,10,10,0.07)');
  const border2 = cssVar('--border-strong', 'rgba(10,10,10,0.16)');
  g.fillStyle = cssVar('--row-alt', 'rgba(10,10,10,0.03)');
  for (let i = 0; i < DRUM_PITCHES.length; i++) {
    const y = i * rowH;
    if (i % 2) g.fillRect(0, y, w, rowH);
    g.strokeStyle = hair; g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke();
  }
  const fill = cssVar('--note-fill', '#8b83f0');
  let index = firstDrumOnset(tr.notes, cells[0].start);
  cells.forEach((cell, col) => {
    const x = col * colW;
    g.strokeStyle = cell.downbeat ? border2 : hair;
    g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke();
    g.fillStyle = fill;
    while (index < tr.notes.length && tr.notes[index].start < cell.end) {
      const n = tr.notes[index++];
      const row = DRUM_PITCHES.indexOf(n.midi);
      if (row < 0) continue;
      // Center the hit inside its actual cell; do not quantize imported notes.
      const ratio = (n.start - cell.start) / (cell.end - cell.start);
      const width = Math.max(2, Math.min(colW - 4, Math.max(8, (n.end - n.start) * colW / (cell.end - cell.start))));
      const px = Math.max(1, Math.min(colW - width - 1, 2 + ratio * colW));
      g.beginPath(); g.roundRect(x + px, row * rowH + 4, width, rowH - 8, 3); g.fill();
    }
  });
}
function drumClick(e) {
  const cv = drumCv.value, tr = song.value?.tracks[drumTrack.value];
  if (!cv || !isDrumTrack(tr)) return;
  const rect = cv.getBoundingClientRect();
  const { cells } = drumLayout.value;
  const cell = cells[Math.floor((e.clientX - rect.left) * cells.length / rect.width)];
  const midi = DRUM_PITCHES[Math.floor((e.clientY - rect.top) * DRUM_PITCHES.length / rect.height)];
  if (!cell || midi == null) return;
  const hit = drumHit(tr, midi, cell);
  if(editor.value?.ensureWritable(drumTrack.value)===false)return;
  editor.value?.pushStateForTrack(drumTrack.value, hit ? '删除音符' : '添加音符');
  if (hit) tr.notes.splice(tr.notes.indexOf(hit), 1);
  else tr.notes.splice(firstDrumOnset(tr.notes, cell.start), 0, {
    start:cell.start, end:cell.start + Math.max(1, Math.round((cell.end-cell.start)/2)), midi, vel:100,
  });
  editor.value?.notifyExternalEdit();
  drawDrum();
}
function drumClear() {
  const s = song.value; if (!s) return;
  const tr = s.tracks[drumTrack.value]; if (!isDrumTrack(tr)) return;
  const hits = tr.notes.filter(n => DRUM_PITCHES.includes(n.midi));
  if (hits.length) {
    if(editor.value?.ensureWritable(drumTrack.value)===false)return;
    editor.value?.pushStateForTrack(drumTrack.value, '删除音符');
    removeNotes([tr], new Set(hits));
    editor.value?.notifyExternalEdit();
    drawDrum();
    toast(t('已清除 ') + hits.length + t(' 个鼓点'), 'ok');
  }
}
watch([drumTrack, drumLayout], () => nextTick(drawDrum));
watch([viewMode, drumTrack], ([mode, index]) => {
  if (mode === 'drum' && isDrumTrack(song.value?.tracks[index])) trackIndex.value = index;
});

/* ============ 高级编辑功能（对齐原仓库） ============ */
/* P0-1 调内编辑：音阶配置（本地持久化）+ 关闭/高亮/约束三态 */
const SCALE_KEY = 'fufumidi_scale';
const scaleCfg = (() => { try { return JSON.parse(localStorage.getItem(SCALE_KEY) || '{}') || {}; } catch (e) { return {}; } })();
const scaleMode = ref(['off', 'highlight', 'constrain'].includes(scaleCfg.mode) ? scaleCfg.mode : 'off');
const scaleRoot = ref(Number.isFinite(Number(scaleCfg.root)) ? Number(scaleCfg.root) : -1);  // -1 = 自动
const scaleType = ref(scaleCfg.type || 'major');
const customDegText = ref(scaleCfg.customText || '0,2,4,7,9');
const ROOT_OPTIONS = KEY_NAME.map((n, i) => [i, n]);
// ★ 不要在模块作用域里调 t()：模块在「应用语言」之前就 import 完了，翻译会被
//   冻结在启动语言上 —— 实测切到 English 后整页仍是中文（语言切换只重渲染，
//   不会重新执行模块）。所以这类表一律写成函数，在渲染时求值。
const SCALE_MODE_OPTIONS = () => [['off', t('关闭')], ['highlight', t('高亮调内音')], ['constrain', t('约束到音阶')]];
/** 传给画布的显式音阶；主音选「自动」时返回 null，由画布按曲目判断 */
const scaleSpec = computed(() => (scaleRoot.value < 0
  ? null
  : { root: scaleRoot.value, type: scaleType.value, custom: scaleType.value === 'custom' ? parseCustomDegrees(customDegText.value) : [] }));
/** 「音阶吸附」开关：等效于在 约束 / 关闭 之间切换（保持旧入口可用） */
const scaleSnap = computed({
  get: () => scaleMode.value === 'constrain',
  set: (v) => { scaleMode.value = v ? 'constrain' : 'off'; },
});
watch([scaleMode, scaleRoot, scaleType, customDegText], () => {
  try {
    localStorage.setItem(SCALE_KEY, JSON.stringify({
      mode: scaleMode.value, root: scaleRoot.value, type: scaleType.value, customText: customDegText.value,
    }));
  } catch (e) {}
});
/* P1-2 和弦轨：逐小节和弦（自动识别 + 手动覆盖），约束模式下与音阶一起决定调内音 */
const chordOpen = ref(false);
const chordBars = ref([]);       // [{ bar, tick, endTick, name, pcs, manual }]
const chordManual = ref({});     // bar → 手改和弦名
/** 传给画布的约束数据（只在显示和弦轨时参与约束/高亮） */
const chordSpec = computed(() => (chordOpen.value
  ? chordBars.value.map(b => ({ tick: b.tick, endTick: b.endTick, pcs: b.pcs }))
  : []));
function rebuildChordBars(list) {
  const manual = chordManual.value;
  chordBars.value = list.map(b => {
    const nm = manual[b.bar];
    if (!nm) return { ...b, manual: false };
    const pcs = chordPcsByName(nm);
    return { ...b, name: nm, pcs: pcs || b.pcs, manual: true };
  });
}
function analyzeChordTrack() {
  const s = song.value; if (!s) return;
  const list = detectChordTrack(s);
  if (!list.length) { toast(t('没有识别到和弦（曲目可能没有音符）'), 'warn'); return; }
  rebuildChordBars(list);
  chordOpen.value = true;
  toast(t('已生成和弦轨：') + list.length + t(' 个小节'), 'ok');
}
/** P1-2b：把逐小节和弦写成 MIDI marker 元事件（P0-1 编码器会导出；重复执行只替换自己写过的） */
function writeChordTrackToMidi() {
  const s = song.value; if (!s) return;
  const list = detectChordTrack(s);
  if (!list.length) { toast(t('没有识别到和弦（曲目可能没有音符）'), 'warn'); return; }
  const tr = (s.tracks || []).find(t => t.notes && t.notes.length) || (s.tracks || [])[0];
  if (!tr) return;
  const markers = chordMarkersOf(list);
  const ti = s.tracks.indexOf(tr);
  if(editor.value?.ensureWritable(ti)===false)return;
  editor.value?.pushStateForTrack(ti, '和弦');
  tr.events = mergeChordMarkers(tr.events || [], markers);
  try { editor.value?.notifyExternalEdit?.(); } catch (e) {}
  onModified();
  toast(t('已写入和弦标记：') + markers.length + t(' 个'), 'ok');
}
function editChordBar(b) {
  app.promptDialog({
    title: t('编辑小节和弦'),
    msg: t('第 ') + b.bar + t(' 小节：输入和弦名（如 C / Am7 / G7/B），留空恢复自动识别'),
    value: b.name,
  }).then(v => {
    if (v == null) return;
    const nm = String(v).trim();
    if (!nm) delete chordManual.value[b.bar]; else chordManual.value[b.bar] = nm;
    const s = song.value; if (s) rebuildChordBars(detectChordTrack(s));
  });
}
function clearChordBars() { chordBars.value = []; chordManual.value = {}; chordOpen.value = false; }

/** 按曲目分析结果设调（复用 analysis 的调性判定） */
function scaleFromAnalysis() {
  const s = song.value; if (!s) return;
  const all = [];
  for (const tr of s.tracks) if (!tr.isDrum) for (const n of tr.notes) all.push(n);
  const k = detectKeySpec(all);
  if (!k) { toast(t('音级分布不足以判断调性，请手动选调。'), 'warn'); return; }
  scaleRoot.value = k.root;
  scaleType.value = k.mode === 'minor' ? 'minor' : 'major';
  if (scaleMode.value === 'off') scaleMode.value = 'highlight';
  toast(t('已按分析结果设为 ') + KEY_NAME[k.root] + t(k.mode === 'minor' ? ' 小调' : ' 大调'), 'ok');
}
const cc2Enabled = ref(false);
const cc2Number = ref(1);
const ccMode = ref('free');
/* P0-2 编辑器偏好：新音符默认力度 + 音符着色方案（本地持久化） */
const editPrefs = (() => { try { return JSON.parse(localStorage.getItem('fufumidi_edit_prefs') || '{}') || {}; } catch (e) { return {}; } })();
const defaultVelocity = ref(typeof editPrefs.defaultVelocity === 'number' ? editPrefs.defaultVelocity : 80);
const colorMode = ref(editPrefs.colorMode || 'track');
const COLOR_MODES = () => [['track', t('按轨道')], ['pitch', t('按音高')], ['velocity', t('按力度')], ['selection', t('按选中')], ['scale', t('按音阶')]];
// 任务模板要连同拍吸附和 CC 一起恢复，保留已有力度与着色偏好。
if (SNAPS.some(([ratio]) => ratio === editPrefs.snapRatio)) snapRatio.value = editPrefs.snapRatio;
ccEnabled.value = editPrefs.ccEnabled === true;
watch([defaultVelocity, colorMode, snapRatio, ccEnabled], () => {
  try {
    localStorage.setItem('fufumidi_edit_prefs', JSON.stringify({
      defaultVelocity: defaultVelocity.value, colorMode: colorMode.value,
      snapRatio: snapRatio.value, ccEnabled: ccEnabled.value,
    }));
  } catch (e) {}
});
const bpmInput = ref(song.value ? song.value.initialBpm : 120);

// Key Switch 映射（localStorage 持久化）
function loadKS() { try { return JSON.parse(localStorage.getItem('fufumidi_ksmap') || '{}') || {}; } catch (e) { return {}; } }
function saveKS(m) { localStorage.setItem('fufumidi_ksmap', JSON.stringify(m)); }
const ksMap = ref(loadKS());
/* P1-3 演奏法库：内置 + 用户自定义（core/articulations.js），可另存/删除并绑定到轨道 */
const articulations = ref(listArticulations());
function reloadArticulations() { articulations.value = listArticulations(); }
const ksPreset = ref('');
const ksLibName = ref('');
const ksOpen = ref(false);
const ksDraft = ref({});

// 音频对齐（载入原音频 → 波形/吸附起音/试听）
const audioData = ref(null);
const audioSyncOn = ref(false);
let audioEl = null;

// 智能量化弹窗
const sqOpen = ref(false);
const sqGrid = ref(8);
const sqTarget = ref('sel');
const sqGroove = ref('none');
const sqStrength = ref(60);

// 逻辑编辑器弹窗
const logicOpen = ref(false);
const logicTarget = ref('sel');
const logicCond = ref('vel_lt');
const logicCondVal = ref(40);
const logicAction = ref('vel_inc');
const logicActVal = ref(20);

// 宏面板弹窗
const macroOpen = ref(false);
const customMacros = ref([]);
const macroName = ref('');
const macroCmd = ref('');
const recording = ref(false);
const recordLines = ref([]);

// CC 事件列表 / 撤销历史 / 帮助
const ccListOpen = ref(false);
const historyOpen = ref(false);
const helpOpen = ref(false);

// 撤销历史快照
function openHistory() { historyOpen.value = true; }
watch([song,editActive],()=>{historyOpen.value=false;});
/* 依赖 historyOpen：撤销栈是普通数组（不是响应式的），computed 若只依赖 editor，
   第一次打开后就会一直缓存旧列表 —— 再点「历史」看到的还是上一次的快照。 */
const historyList = computed(() => {
  if (!historyOpen.value) return [];
  const midi=(editor.value?.historySnapshots()||[]).reverse();
  if(!projectHistory.value)return midi;
  let index=0;
  const names={midi:'MIDI',vocal:'调教',arrange:'编排',lyrics:'歌词',cover:'翻唱'};
  return [...projectHistory.value.undo].reverse().map(entry=>{
    const snapshot=entry.kind==='midi'?midi[index++]:null;
    return {entry,...(snapshot||{label:names[entry.kind.replace(/^saved-/,'')]||'工程'})};
  });
});
function restoreHistoryRow(i) {
  const row=historyList.value[i],project=projectHistory.value;
  if(!row||historyLocked.value)return;
  historyOpen.value=false;
  // An entry stores the state immediately before its edit. Rewind through it,
  // stopping at its identity even if a trimmed native snapshot was skipped.
  if(project){
    for(let n=0;n<=i&&project.undo.includes(row.entry);n++){
      if(!runStudioEdit(song.value,'undo'))break;
    }
  }else{
    for(let n=0;n<=i&&editor.value?.canUndo();n++)editor.value.undo();
  }
  refreshSel();
}
/** 快照体积的人类可读写法（历史面板用） */
function fmtBytes(n) {
  const v = Math.max(0, Number(n) || 0);
  if (v < 1024) return v + ' B';
  if (v < 1024 * 1024) return (v / 1024).toFixed(v < 10 * 1024 ? 1 : 0) + ' KB';
  return (v / (1024 * 1024)).toFixed(v < 10 * 1024 * 1024 ? 1 : 0) + ' MB';
}

/* ---- 批量操作 ---- */
function selectChordBatch() {
  const tr = song.value?.tracks[trackIndex.value];
  if (!tr || !editor.value?.selCount()) { toast(t('请先选中一个音符'), 'warn'); return; }
  const arr = editor.value.selRef();
  const ref0 = arr[0];
  const eps = Math.max(0.005, (ref0.end - ref0.start) * 0.5);
  const hits = tr.notes.filter(n => Math.abs(n.start - ref0.start) <= eps || Math.abs(n.end - ref0.end) <= eps);
  editor.value.selectNotes(hits);
  refreshSel();
  toast(t('已选择 ') + hits.length + t(' 个和弦音符'), 'ok');
}
function deleteShortNotes() {
  const s = song.value, tr = s?.tracks[trackIndex.value];
  if (!tr || !tr.notes.length) return;
  const sec = 0.08, bpm = s.initialBpm || 120;
  const short = tr.notes.filter(n => (n.end - n.start) / s.tpb * (60 / bpm) < sec);
  if (!short.length) { toast(t('当前轨道没有短于 80ms 的音符'), 'ok'); return; }
  if(!editor.value?.ensureWritable(trackIndex.value))return;
  editor.value.pushStateForTrack(trackIndex.value, '删除音符');
  removeNotes([tr], new Set(short));
  editor.value.notifyExternalEdit();
  toast(t('已删除 ') + short.length + t(' 个短音'), 'ok');
}
function loudScale(f) {
  const tr = song.value?.tracks[trackIndex.value];
  if (!tr) return;
  const arr = editor.value?.selCount() ? editor.value.selRef() : tr.notes;
  if (!arr.length) { toast(t('没有可处理的音符'), 'warn'); return; }
  if(!editor.value?.ensureWritable())return;
  editor.value.pushStateForTrack(trackIndex.value, '力度');
  for (const n of arr) n.vel = clamp(Math.round(n.vel * f), 1, 127);
  editor.value.notifyExternalEdit();
  toast(t('已调整响度 ') + (f > 1 ? '+' : '') + Math.round((f - 1) * 100) + '%', 'ok');
}
function applyBpm() {
  const s = song.value;
  if (!s) { toast(t('请先载入 MIDI'), 'warn'); return; }
  const bpm = clamp(bpmInput.value || 120, 20, 400);
  const us = Math.round(60e6 / bpm);
  commitTempo(map => { for (const point of map) point.us = us; });
  toast(t('BPM 已应用到歌曲：') + bpm, 'ok');
}

/* ---- 智能伴奏 ---- */
function analyzeBarsForChords(s) {
  const tpb = s.tpb, bars = Math.max(1, s.bars);
  const chordBars = [];
  for (let b = 0; b < bars; b++) {
    const t0 = b * tpb * 4, t1 = t0 + tpb * 4;
    const hist = new Array(12).fill(0);
    for (const tr of s.tracks) {
      if (tr.isDrum) continue;
      for (const n of tr.notes) if (n.end > t0 && n.start < t1) hist[((n.midi % 12) + 12) % 12]++;
    }
    let root = 0, max = 0;
    for (let i = 0; i < 12; i++) if (hist[i] > max) { max = hist[i]; root = i; }
    const minor = hist[(root + 3) % 12] >= hist[(root + 4) % 12];
    chordBars.push({ root, minor, strong: max > 0 });
  }
  return chordBars;
}
function addAccompaniment() {
  const s = song.value;
  if (!s) { toast(t('请先载入 MIDI'), 'warn'); return; }
  const tpb = s.tpb, bars = Math.max(1, s.bars);
  const chords = analyzeBarsForChords(s);
  const bass = [], arp = [], pad = [];
  for (let b = 0; b < bars; b++) {
    const c = chords[b];
    const barT = b * tpb * 4;
    const third = c.minor ? 3 : 4;
    const tones = [c.root, c.root + third, c.root + 7];
    const rootMidi = clamp(36 + c.root, 28, 55);
    for (let q = 0; q < 4; q++) {
      const t = barT + q * tpb;
      bass.push({ start: t, end: t + tpb * 0.9, midi: rootMidi, vel: c.strong ? 92 : 70 });
    }
    for (let e = 0; e < 8; e++) {
      const t = barT + e * tpb / 2;
      const deg = [0, 1, 2, 1][e % 4];
      const m = clamp(48 + c.root + (tones[deg % 3] - c.root) + (deg >= 2 ? 12 : 0), 48, 88);
      arp.push({ start: t, end: t + tpb * 0.45, midi: m, vel: c.strong ? 72 : 58 });
    }
    for (let i = 0; i < 3; i++) {
      const m = clamp(52 + tones[i], 40, 84);
      pad.push({ start: barT, end: barT + tpb * 4, midi: m, vel: 55 });
    }
  }
  const nextIdx = s.tracks.length;
  editor.value.pushStateForTrack(-1, '智能伴奏'); // 全量快照，撤销可还原新增轨道
  s.tracks.push({ index: nextIdx, name: t('智能贝斯'), ch: 2, program: 33, isDrum: false, notes: bass, events: [], ccs: [] });
  s.tracks.push({ index: nextIdx + 1, name: t('智能分解和弦'), ch: 1, program: 26, isDrum: false, notes: arp, events: [], ccs: [] });
  s.tracks.push({ index: nextIdx + 2, name: t('智能铺底'), ch: 3, program: 49, isDrum: false, notes: pad, events: [], ccs: [] });
  editor.value.notifyExternalEdit();
  toast(t('已生成智能伴奏：贝斯 / 分解和弦 / 铺底 3 轨（Ctrl+Z 可撤销）'), 'ok');
}

/* ---- 智能量化 + Groove ---- */
function openSmartQuantize() {
  if (!song.value) return toast(t('请先载入 MIDI'), 'warn');
  sqTarget.value = 'sel';
  sqOpen.value = true;
}
function extractGroove() {
  const notes = editor.value?.selNotes();
  if (!notes || !notes.length) { toast(t('请先选中要提取 Groove 的音符'), 'err'); return; }
  const gridTicks = (song.value.tpb || 480) * 4 / (sqGrid.value || 8);
  const offsets = notes.map(n => { const ideal = Math.round(n.start / gridTicks) * gridTicks; return (n.start - ideal) / gridTicks; });
  localStorage.setItem('fufumidi_custom_groove', JSON.stringify(offsets));
  patternVersion.value++;
  toast(t('已提取自定义 Groove：') + offsets.length + t(' 个偏移'), 'ok');
}
function openLogicEditor() {
  if (!song.value) return toast(t('请先载入 MIDI'), 'warn');
  logicTarget.value = 'sel';
  logicOpen.value = true;
}
function buildBatch() {
  const s = song.value;
  if (!s || !(sqOpen.value || logicOpen.value)) return [];
  const scope = sqOpen.value ? sqTarget.value : logicTarget.value;
  const notes = scope === 'sel' ? (editor.value?.selRef() || [])
    : scope === 'track' ? (s.tracks[trackIndex.value]?.notes || []) : s.tracks.flatMap(tr => tr.notes);
  if (sqOpen.value) {
    let pattern = [];
    if (sqGroove.value === 'custom') {
      try { pattern = JSON.parse(localStorage.getItem('fufumidi_custom_groove') || '[]'); }
      catch { return []; }
      if (!Array.isArray(pattern) || !pattern.length) return [];
    }
    return previewNoteBatch(notes,{action:'quantize',grid:s.tpb*4/sqGrid.value,
      strength:sqStrength.value/100,groove:sqGroove.value,pattern});
  }
  return previewNoteBatch(notes,{action:logicAction.value,condition:logicCond.value,
    threshold:logicCondVal.value,amount:logicActVal.value,grid:s.tpb});
}
const batch = computed(() => {
  // Canvas selection lives outside Vue. Invalidate on selection or groove changes.
  void patternVersion.value;
  return buildBatch();
});
watch([song,trackIndex], () => { sqOpen.value = logicOpen.value = false; });
function commitBatch() {
  const s = song.value, canvas = editor.value;
  const changes = batch.value;
  if (!s || !canvas || !changes.length) return;
  if (!sameBatch(changes,buildBatch())) {
    patternVersion.value++;
    return toast(t('音符已变化，请重新查看差异'), 'warn');
  }
  const scope = sqOpen.value ? sqTarget.value : logicTarget.value;
  if(canvas.ensureWritable?.(scope==='all'?-1:undefined)===false)return;
  canvas.pushStateForTrack(scope === 'all' ? -1 : trackIndex.value, sqOpen.value ? '量化' : '编辑');
  if (!changes[0].after) {
    removeNotes(s.tracks, new Set(changes.map(c => c.note)));
    canvas.selectNone();
  } else {
    for (const c of changes) Object.assign(c.note,c.after);
  }
  sqOpen.value = logicOpen.value = false;
  canvas.notifyExternalEdit();
  toast(t('已处理 ') + changes.length + t(' 个音符'), 'ok');
}

/* ---- 宏系统 ---- */
function recordCmd(cmd) {
  if (recording.value && cmd) recordLines.value.push(cmd);
}
function toggleRecording() {
  recording.value = !recording.value;
  if (!recording.value && recordLines.value.length) {
    macroCmd.value = recordLines.value.join('\n');
    toast(t('已停止录制，共捕获 ') + recordLines.value.length + t(' 条操作'), 'ok');
  } else if (recording.value) {
    recordLines.value = [];
    toast(t('开始录制宏操作'), 'ok');
  }
}
function clearRecorded() { recordLines.value = []; }
function loadCustomMacros() { try { return JSON.parse(localStorage.getItem('fufumidi_custom_macros') || '[]') || []; } catch (e) { return []; } }
function saveCustomMacros(arr) { localStorage.setItem('fufumidi_custom_macros', JSON.stringify(arr)); }
function openMacroPanel() { customMacros.value = loadCustomMacros(); macroOpen.value = true; }
function runMacro(name) {
  const s = song.value; if (!s) return;
  const selection = name === 'normalize_vel' && editor.value?.selCount() ? editor.value.selRef() : null;
  if(editor.value?.ensureWritable(selection?undefined:-1)===false)return;
  const script = macroToCmd(name);
  editor.value.pushStateForTrack(name === 'normalize_vel' && editor.value?.selCount() ? trackIndex.value : -1, '宏');
  const result = applyMacroScript(s, script, { selection });
  if (name === 'normalize_vel' && !result.changed) {
    toast(t('没有可处理的音符'), 'err');
    return;
  }
  recordCmd(script);
  editor.value.notifyExternalEdit();
  macroOpen.value = false;
  toast(t('宏已执行，处理 ') + result.changed + t(' 个音符'), 'ok');
}
function addCustomMacro() {
  const name = macroName.value.trim(), cmd = macroCmd.value.trim();
  if (!name || !cmd) { toast(t('请填写宏名称和命令'), 'err'); return; }
  const arr = loadCustomMacros(); arr.push({ name, cmd }); saveCustomMacros(arr);
  customMacros.value = arr; macroName.value = ''; macroCmd.value = '';
  toast(t('自定义宏已保存'), 'ok');
}
function runCustomMacro(cmd) {
  const s = song.value; if (!s) return;
  if(editor.value?.ensureWritable(-1)===false)return;
  const lines = parseMacroScript(cmd);
  if (recording.value) for (const line of lines) recordCmd(line);
  const selection = editor.value?.selCount() ? editor.value.selRef() : null;
  editor.value.pushStateForTrack(-1, '宏');
  const result = applyMacroScript(s, lines, { selection });
  editor.value.notifyExternalEdit();
  macroOpen.value = false;
  toast(t('自定义宏已执行，处理 ') + result.changed + t(' 个音符'), 'ok');
}
function delCustomMacro(i) {
  const arr = loadCustomMacros(); arr.splice(i, 1); saveCustomMacros(arr); customMacros.value = arr;
}

/* ---- Key Switch + 技法动作（§3.7 表达映射：键位 / PC / CC / 力度系数） ---- */
const exprMap = ref(loadExprMap());
const exprDraft = ref({});
const exprPreset = ref('');
/** 编辑中的草稿动作（弹窗里每个 KS 行读它；没有就是空对象，输入框为空） */
function exprRow(midi) {
  const k = String(midi);
  if (!exprDraft.value[k]) exprDraft.value[k] = {};
  return exprDraft.value[k];
}
function setExprField(midi, field, raw) {
  const row = { ...exprRow(midi) };
  const v = raw === '' || raw == null ? null : Number(raw);
  if (field === 'pc') row.pc = v;
  else if (field === 'ccn' || field === 'ccv') {
    const cur = { ...(row.cc || {}) };
    if (field === 'ccn') cur.n = v; else cur.v = v;
    row.cc = cur.n == null || cur.v == null ? null : cur;
  } else if (field === 'vel') row.vel = v;
  else if (field === 'ch') row.ch = v;
  exprDraft.value = { ...exprDraft.value, [String(midi)]: row };
}
function applyExprPresetToDraft() {
  if (!exprPreset.value) return;
  exprDraft.value = applyExprPreset(exprDraft.value, exprPreset.value);
  const p = EXPR_PRESETS.find(x => x.id === exprPreset.value);
  toast(t('已套用技法动作预设：') + (p ? p.name : ''), 'ok');
}
/** 动作表导出 / 导入（JSON，描述"音源怎么用"，不进工程文件） */
function exportExprMap() {
  try {
    const blob = new Blob([exportExprMapJson(exprDraft.value)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'expression-map.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast(t('已导出技法动作表'), 'ok');
  } catch (e) { toast(t('导出失败：') + ((e && e.message) || e), 'warn'); }
}
function importExprMap() {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = '.json,application/json';
  inp.onchange = () => {
    const f = inp.files && inp.files[0];
    if (!f) return;
    f.text().then((txt) => {
      const m = importExprMapJson(txt);
      if (!m) { toast(t('动作表解析失败（应为 JSON）'), 'warn'); return; }
      exprDraft.value = m;
      toast(t('已导入技法动作表'), 'ok');
    });
  };
  inp.click();
}
function openKSMap() {
  reloadArticulations();
  ksDraft.value = { ...ksMap.value };
  exprDraft.value = JSON.parse(JSON.stringify(exprMap.value || {}));
  ksPreset.value = ''; exprPreset.value = ''; ksLibName.value = '';
  ksOpen.value = true;
}

/**
 * 把技法动作并进"当前歌曲"的轨道数据 —— 导出与**播放**共用这一份。
 * 播放侧：player.prepare() 会读 song.ksMap / song.exprMap 自己展开（见 core/player.js），
 * 所以这里只负责给导出用；两份口径由 articulationPlan() 保证一致。
 */
function tracksForExport() {
  const s = song.value;
  if (!s) return [];
  return augmentTracks(s.tracks, ksMap.value, exprMap.value);
}
/** 当前轨的技法切换与动作展开（检查器/验收用） */
const artPlan = computed(() => {
  const tr = song.value?.tracks[trackIndex.value];
  return tr ? articulationPlan(tr, ksMap.value, exprMap.value) : null;
});
/** 应用某个库（内置或用户）到草稿 */
function applyKSPreset() {
  if (!ksPreset.value) return;
  ksDraft.value = applyArticulation(ksDraft.value, ksPreset.value);
}
/** 把当前草稿另存为用户库 */
function saveArticulationLib() {
  const item = upsertUserArticulation(ksLibName.value, ksDraft.value);
  if (!item) { toast(t('请先填写库名称'), 'warn'); return; }
  reloadArticulations();
  ksPreset.value = item.id;
  ksLibName.value = '';
  toast(t('已保存演奏法库「') + item.name + '」', 'ok');
}
function delArticulationLib(id) {
  const lib = articulations.value.find(a => a.id === id);
  if (!lib || lib.builtin) return;
  removeUserArticulation(id);
  reloadArticulations();
  if (ksPreset.value === id) ksPreset.value = '';
  toast(t('已删除演奏法库'), 'ok');
}
/** 把当前映射绑定到编辑中的轨道；切换轨道时自动套用 */
function bindArticulationToTrack() {
  const s = song.value, tr = s && s.tracks[trackIndex.value];
  if (!tr) return;
  if (!ksPreset.value) { toast(t('请先选择一个演奏法库'), 'warn'); return; }
  tr.artSet = ksPreset.value;
  toast(t('已绑定到轨道「') + (tr.name || '') + t('」'), 'ok');
}
function saveKSMap() {
  const map = {};
  for (const m of Object.keys(ksDraft.value)) if (ksDraft.value[m] && +m <= 24) map[+m] = ksDraft.value[m];
  ksMap.value = map; saveKS(map);
  // 动作表：只留有名字或至少有一项动作的键位（名字删了、动作还在 = 用户就是想只发 CC/PC）
  const acts = {};
  for (const m of Object.keys(exprDraft.value || {})) {
    if (+m > 24) continue;
    const clean = setExprAction({}, +m, exprDraft.value[m])[+m];
    if (clean) acts[+m] = clean;
  }
  exprMap.value = sanitizeExprMap(acts);
  saveExprMap(exprMap.value);
  ksOpen.value = false;
  toast(t('Key Switch 映射与技法动作已保存'), 'ok');
}
/* 把动作表挂到歌曲对象上：player.load(song) 的每个调用点都自动带上（换音色/改 BPM/重载…） */
watch([ksMap, exprMap], () => {
  const s = song.value;
  if (!s) return;
  s.ksMap = ksMap.value;
  s.exprMap = exprMap.value;
}, { deep: true });
// 切换轨道：若该轨绑定了演奏法库，自动套用（不覆盖手动映射时用户可再手动保存）
watch(trackIndex, () => {
  const s = song.value, tr = s && s.tracks[trackIndex.value];
  if (!tr || !tr.artSet) return;
  const next = applyArticulation(ksMap.value, tr.artSet);
  if (JSON.stringify(next) !== JSON.stringify(ksMap.value)) { ksMap.value = next; saveKS(next); }
});

import MidiEvents750 from '../components/editor/MidiEvents750.vue';
function openCCList() { ccListOpen.value = true; }

// The More menu shares the same selection, input and undo path as the lane.
async function openLyricEditor() {
  advOpen.value = false;
  if (lyricsOpen.value) shareSelection();
  else lyricsMode.value = 'lane';
  await nextTick();
  lyricsLane.value?.focusSelection();
}

/* ---- 音频对齐 ---- */
async function loadAudio() {
  if (!bridge || !bridge.pickAudio) { toast(t('请使用桌面版选择音频'), 'warn'); return; }
  const p = await bridge.pickAudio();
  if (!p) return;
  try {
    const buf = await bridge.readBinary(p);
    if (!buf) { toast(t('无法读取音频文件'), 'err'); return; }
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const audioBuf = await ctx.decodeAudioData(ab);
    audioData.value = { data: audioBuf.getChannelData(0), rate: audioBuf.sampleRate };
    audioCtx = ctx;
    toast(t('音频已载入，可在卷帘底部查看波形'), 'ok');
  } catch (e) { toast(t('音频解码失败：') + (e.message || e), 'err'); }
}
function snapAudio() {
  if (!audioData.value) { toast(t('请先载入原音频'), 'warn'); return; }
  const n = editor.value?.snapSelToAudio() || 0;
  toast(n ? t('已吸附 ') + n + t(' 个音符到波形起音') : t('没有可吸附的音符（需载入音频）'), n ? 'ok' : 'warn');
}
async function toggleAudioSync() {
  const s = song.value; if (!s) return;
  if (audioSyncOn.value) { if (audioEl) { audioEl.pause(); audioEl = null; } audioSyncOn.value = false; toast(t('已停止试听'), 'ok'); return; }
  if (!audioData.value) { toast(t('请先载入原音频'), 'warn'); return; }
  try {
    const p = await bridge.pickAudio();
    if (!p) return;
    const buf = await bridge.readBinary(p);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const blob = new Blob([ab], { type: 'audio/wav' });
    if (!audioEl) audioEl = new Audio(URL.createObjectURL(blob));
    else audioEl.src = URL.createObjectURL(blob);
    audioEl.play();
    audioSyncOn.value = true;
    toast(t('试听中（播放 MIDI 同时播放原音频）'), 'ok');
  } catch (e) { toast(t('音频试听失败：') + (e.message || e), 'err'); }
}

/* ---- 音色 ---- */

function loadTimbreFavs() {
  try { return new Set(JSON.parse(localStorage.getItem('fufumidi_timbre_favs') || '[]')); } catch (e) { return new Set(); }
}
const timbreFavs = ref(loadTimbreFavs());
function toggleTimbreFav() {
  const p = Number(timbre.value);
  const s = new Set(timbreFavs.value);
  if (s.has(p)) s.delete(p); else s.add(p);
  timbreFavs.value = s;
  try { localStorage.setItem('fufumidi_timbre_favs', JSON.stringify([...s])); } catch (e) {}
  toast(s.has(p) ? t('已收藏音色：') + (gmDisplayName(p)) : t('已取消收藏音色'), 'ok');
}
/** 把音色写到轨道本身：更新 tr.program，并同步 tick0 的 program 事件。
 *  源 MIDI 几乎都带 track 首音色事件；只改 tr.program 时 encodeMidi 会因为
 *  已有 program 事件而跳过它，导出仍然是旧音色（本次 bug 的根因）。 */
function applyProgramToTrack(tr, program) {
  if (!tr) return;
  const p = Math.max(0, Math.min(127, Math.round(Number(program) || 0)));
  tr.program = p;
  tr.implicitProgram = false;
  if (!Array.isArray(tr.events)) tr.events = [];
  let hasTickZero = false;
  for (const e of tr.events) {
    if (!e || e.type !== 'program' || (e.ch ?? tr.ch) !== tr.ch) continue;
    if (Math.max(0, Math.round(Number(e.tick) || 0)) === 0) {
      e.program = p;
      hasTickZero = true;
    }
  }
  // 仅改本通道，保留同轨其它通道和中段换音色。
  if (!hasTickZero) {
    tr.events.push({ tick: 0, type: 'program', program: p, ch: tr.ch == null ? 0 : tr.ch });
  }
}
function timbreChange() {
  const tr = song.value?.tracks[trackIndex.value]; if (!tr) return;
  if(editor.value?.ensureWritable(trackIndex.value)===false){timbre.value=tr.program??0;return;}
  editor.value?.pushStateForTrack(trackIndex.value, '音色');
  applyProgramToTrack(tr, Number(timbre.value));
  editor.value?.notifyExternalEdit();
  toast(t('音色已切换：') + (gmDisplayName(timbre.value)), 'ok');
}
function timbreAll() {
  const s = song.value; if (!s) return;
  if(editor.value?.ensureWritable(-1)===false)return;
  editor.value?.pushStateForTrack(-1, '音色');
  for (const tr of s.tracks) if (!tr.isDrum) applyProgramToTrack(tr, Number(timbre.value));
  editor.value?.notifyExternalEdit();
  toast(t('已把当前音色应用到全部非鼓轨'), 'ok');
}
function smartTimbre() {
  const tr = song.value?.tracks[trackIndex.value]; if (!tr) return;
  if(editor.value?.ensureWritable(trackIndex.value)===false)return;
  // 按音域/密度/名称智能选择
  const notes = tr.notes;
  if (!notes.length) { toast(t('当前轨道没有音符'), 'warn'); return; }
  const lo = Math.min(...notes.map(n => n.midi)), hi = Math.max(...notes.map(n => n.midi));
  const name = (tr.name || '').toLowerCase();
  let p = 0;
  if (/bass|贝斯|低音/.test(name) || lo < 40) p = 33;
  else if (/drum|鼓|打击/.test(name) || tr.isDrum) p = 0;
  else if (/violin|小提琴/.test(name)) p = 40;
  else if (/cello|大提琴/.test(name)) p = 42;
  else if (/guitar|吉他/.test(name)) p = 24;
  else if (/flute|长笛|笛/.test(name)) p = 73;
  else if (/trumpet|小号/.test(name)) p = 56;
  else if (/string|弦乐/.test(name) || (hi - lo > 48)) p = 48;
  else if (/organ|风琴/.test(name)) p = 19;
  else if (/piano|钢琴/.test(name)) p = 0;
  else p = hi > 72 ? 80 : hi > 60 ? 0 : 40;
  timbre.value = p;
  editor.value?.pushStateForTrack(trackIndex.value, '音色');
  applyProgramToTrack(tr, p);
  editor.value?.notifyExternalEdit();
  toast(t('智能音色：') + (gmDisplayName(p)), 'ok');
}

/* ------------------------------------------------------------ 检查器宽度 / 折叠
 * ★ 右侧检查器固定 232px，占的是音符视图的宽度 —— 用户反馈「音符视图面积太小」。
 *   这里给两个自由度：可以拖分隔条改宽窄，也可以整块收起来（收起后舞台独享全宽）。 */
// KeepAlive preserves this page's choice. Opening the roll never changes
// the inspector preference of another workspace or a saved layout preset.
const inspOpen = ref(false);
function openInspectorTab(tab) {
  inspOpen.value = !inspOpen.value || inspTab.value !== tab;
  inspTab.value = tab;
}
const inspW = computed({
  get: () => ws.layout.inspW,
  set: (v) => { ws.layout.inspW = Math.max(0, Math.round(v || 0)); },
});
// Preview dimensions never reach the persisted workspace until release.
const inspectorPreview=ref(null),inspectorMax=ref(520),inspectorSize=ref(232);
const mainStyle = computed(() => {
  const w=inspectorPreview.value ?? inspW.value;
  return w>=140 ? { '--inspector-w': w+'px' } : {};
});
function inspectorMetrics(root) {
  const aside=root.parentElement?.querySelector('.ed-insp');
  if (!aside?.offsetWidth) return false;
  const limit=Math.max(1,Math.floor(aside.parentElement.clientWidth*.45));
  inspectorMax.value=limit;
  inspectorSize.value=aside.offsetWidth;
  return {w:aside.offsetWidth,limit,scale:aside.getBoundingClientRect().width / aside.offsetWidth || 1};
}
function resizeInspector(m,px) {
  return clamp(m.w+Math.round(px/m.scale),Math.min(150,m.limit),m.limit);
}
const inspGrip=pointerDrag({
  start:e=>inspectorMetrics(e.currentTarget),
  move(e,s){ inspectorPreview.value=resizeInspector(s.payload,-s.dx); },
  commit(e,s){
    if(inspectorPreview.value!==s.payload.w)inspW.value=inspectorPreview.value;
    inspectorPreview.value=null;
  },
  cancel(){inspectorPreview.value=null;},
});
function inspectorKey(e) {
  if(inspGrip.active || !['ArrowLeft','ArrowRight','Home','End','Enter'].includes(e.key))return;
  e.stopPropagation();e.preventDefault();
  const m=inspectorMetrics(e.currentTarget);
  if(!m)return;
  const step=e.shiftKey?1:8;
  inspW.value=e.key==='Enter'?0:e.key==='End'?m.limit:e.key==='Home'?Math.min(150,m.limit):
    resizeInspector(m,e.key==='ArrowLeft'?step:-step);
}
watch([inspW,inspOpen],()=>{
  const grip=editRoot.value?.querySelector('.ed-split');
  if(grip && inspOpen.value)inspectorMetrics(grip);
},{flush:'post'});
function cancelEditDrags(){
  toolGrip.cancel('route');inspGrip.cancel('route');curveGrip.cancel('route');lyricsGrip.cancel('route');
}
watch(inspOpen,open=>{if(!open)inspGrip.cancel('closed');});
watch(song,()=>{cancelEditDrags();vcOpen.value=false;});
onDeactivated(cancelEditDrags);
onBeforeUnmount(cancelEditDrags);

/* ---- 识谱校对底图（M0 收尾，§6.4）：原谱页图半透明垫在网格下面 ---- */
const ulPath = ref(localStorage.getItem('fufumidi_underlay_path') || '');
const ulEl = ref(null);
const ulOpacity = ref(Number(localStorage.getItem('fufumidi_underlay_op') || 0.35));
const ulDx = ref(Number(localStorage.getItem('fufumidi_underlay_dx') || 0));
const ulDy = ref(Number(localStorage.getItem('fufumidi_underlay_dy') || 0));
const ulBeats = ref(Number(localStorage.getItem('fufumidi_underlay_beats') || 16));
const ulOpen = ref(false);
const ulMsg = ref('');
const underlayProp = computed(() => (ulEl.value
  ? { el: ulEl.value, opacity: ulOpacity.value, dx: ulDx.value, dy: ulDy.value, beats: ulBeats.value }
  : null));
watch([ulOpacity, ulDx, ulDy, ulBeats], () => {
  try {
    localStorage.setItem('fufumidi_underlay_op', String(ulOpacity.value));
    localStorage.setItem('fufumidi_underlay_dx', String(ulDx.value));
    localStorage.setItem('fufumidi_underlay_dy', String(ulDy.value));
    localStorage.setItem('fufumidi_underlay_beats', String(ulBeats.value));
  } catch (e) { /* 隐私模式等，忽略 */ }
});
/** 载入一张图片当底图：path 可以是文件路径（桌面版）或 data:/blob: URL（变谱页交接过来的页图） */
function setUnderlayFromUrl(src, remember = true) {
  return new Promise((resolve) => {
    if (!src) { resolve(false); return; }
    const url = /^(data:|blob:|file:)/.test(src) ? src : 'file://' + String(src).replace(/\\/g, '/');
    const img = new Image();
    img.onload = () => {
      ulEl.value = img;
      ulMsg.value = '';
      if (remember) {
        ulPath.value = src;
        try { localStorage.setItem('fufumidi_underlay_path', src); } catch (e) { /* 忽略 */ }
      }
      editor.value?.notifyExternalEdit?.();
      resolve(true);
    };
    img.onerror = () => { ulMsg.value = t('这张图读不出来（换一张试试）'); resolve(false); };
    img.src = url;
  });
}
async function pickUnderlay() {
  if (!bridge || !bridge.pickFile) { toast(t('请使用桌面版选择图片'), 'warn'); return; }
  const p = await bridge.pickFile({ title: t('选择原谱图片'), filters: [{ name: t('图片'), extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'] }] });
  if (!p) return;
  await setUnderlayFromUrl(p);
}
async function clearUnderlay() {
  ulEl.value = null;
  ulPath.value = '';
  try { localStorage.removeItem('fufumidi_underlay_path'); } catch (e) { /* 忽略 */ }
  editor.value?.notifyExternalEdit?.();
}
/* 变谱页「在工作台校对」把页图塞在这里再跳过来（两个页面之间的一次性交接）。
   ★ 工作台是 KeepAlive 缓存的：第二次从变谱页过来时 onMounted 不会再跑，
     所以 onActivated 也必须收一次，否则「点一次有效、再点没反应」。 */
function takeUnderlayHandoff() {
  const handoff = window.__fufumidiUnderlay;
  if (!handoff) return false;
  window.__fufumidiUnderlay = '';
  void setUnderlayFromUrl(String(handoff));
  ulOpen.value = true;
  return true;
}
onMounted(() => {
  // 单一缩放源：把外观里的 ui_scale 同步到工作区菜单显示（不再由 App 二次缩放）
  try { const dp = loadDisplayPrefs(); if (dp.ui_scale != null) ws.layout.scale = dp.ui_scale; } catch (e) {}
  if (takeUnderlayHandoff()) return;
  if (ulPath.value) void setUnderlayFromUrl(ulPath.value, false);
});
onActivated(() => { takeUnderlayHandoff(); void applyArrangeFocusIntent(); });

/* ---- 视频轨道嵌入（影视配乐对齐） ---- */
const videoUrl = ref('');
async function loadVideo() {
  if (!bridge || !bridge.pickFile) { toast(t('请使用桌面版选择视频'), 'warn'); return; }
  const p = await bridge.pickFile({ title: t('选择视频文件'), filters: [{ name: t('视频'), extensions: ['mp4', 'webm', 'mkv', 'mov', 'avi'] }] });
  if (!p) return;
  videoUrl.value = 'file://' + p.replace(/\\/g, '/');
  toast(t('视频已嵌入编辑区，播放 MIDI 时自动同步'), 'ok');
}
function removeVideo() { videoUrl.value = ''; toast(t('已移除视频轨道'), 'ok'); }
/* P1-6：视频轨与播放同步（带偏移）。200ms 纠偏；偏差 >150ms 才 seek，避免抖。 */
const videoEl = ref(null);
let videoSyncTimer = 0;
function syncVideoToPlayhead() {
  const v = videoEl.value;
  if (!v || !videoUrl.value) return;
  const playing = !!state.playing;
  if (playing) {
    if (v.paused) { try { void v.play(); } catch (e) {} }
    const target = videoTimeForPlayhead(state.curSec || 0, videoOffsetSec.value);
    if (target >= 0 && Math.abs(v.currentTime - target) > 0.15) {
      try { v.currentTime = Math.min(target, (v.duration || target) - 0.02); } catch (e) {}
    }
  } else if (!v.paused) { try { v.pause(); } catch (e) {} }
}

function newMidi() { return studioBar.value?.newProject(); }
async function pickMidi(file) {
  if (importingMidi.value) return;
  if (!file && !bridge?.pickFile) { midiFileInput.value?.click(); return; }
  importingMidi.value = true;
  try {
    const path = file?.name || await bridge.pickFile({
      filters: [{ name: 'MIDI / MusicXML', extensions: ['mid', 'midi', 'kar', 'rmi', 'xml', 'musicxml', 'mxl'] }],
    });
    if (!path) return;
    const name = path.split(/[\\/]/).pop();
    const source = file ? await file.arrayBuffer() :
      isScoreName(name) ? await readScoreFile(bridge, path) : await bridge.readBinary(path);
    if (!source) throw new Error(t('读取文件失败'));
    const bytes = new Uint8Array(source);
    const item = isScoreName(name) ? await importScoreBytes(bytes, name) : { name, bytes };
    app.importWithPicker([item]);
  } catch (error) {
    if (error?.name !== 'AbortError') toast(error?.message || t('导入失败'), 'warn');
  } finally {
    importingMidi.value = false;
    if (midiFileInput.value) midiFileInput.value.value = '';
  }
}
useStudioMidiImport(() => song.value, () => editor.value, tracks => {
  const s = song.value, c = editor.value;
  if (!s?.studioId || !c || !tracks.length || s.tracks.length + tracks.length > 256) return false;
  const first = s.tracks.length;
  c.pushStateForTrack(-1,t('导入 MIDI 轨道'));
  s.tracks.push(...tracks);
  trackIndex.value = first;
  clearEditTracks();
  c.selectNone();
  c.notifyExternalEdit();
  nextTick(() => c.fit());
  return true;
});
async function editTrackOrder(action) {
  const s = song.value, index = trackIndex.value, c = editor.value;
  if (!s?.studioId || !c) return;
  const other=index+(action==='up'?-1:action==='down'?1:0);
  if((action==='copy'&&s.tracks.length>=256)||(action==='remove'&&s.tracks.length<2))return;
  if(other<0||other>=s.tracks.length||!c.ensureWritable(index)||!c.ensureWritable(other))return;
  const source = s.tracks[index], rev = s.studioRev;
  if (action === 'remove' && !await app.confirmDialog({msg:t('删除这条轨道及引用它的编排片段？') + ' ' + source.name})) return;
  if (s !== song.value || s.tracks[index] !== source || s.studioRev !== rev) return;
  c.pushStateForTrack(-1,t('编辑轨道'));
  const target = changeTrackOrder(s,index,action);
  if (target == null) return;
  trackIndex.value = target;
  clearEditTracks();
  c.selectNone();
  c.notifyExternalEdit();
}
function addMidiTrack(drum = false) {
  const s = song.value, c = editor.value;
  if (!s || !c) return;
  if (s.tracks.length >= 256) return toast(t('最多可创建 256 条 MIDI 轨'), 'warn');
  const tr = makeMidiTrack(s.tracks,(drum ? t('鼓组轨') : t('MIDI 轨')) + ' ' + (s.tracks.length + 1),drum);
  c.pushStateForTrack(-1,t('新增 MIDI 轨'));
  s.tracks.push(tr);
  trackIndex.value = tr.index;
  if (drum) drumTrack.value = tr.index;
  clearEditTracks();
  c.selectNone();
  c.notifyExternalEdit();
  inspTab.value = 'track';
  tool.value = 'pencil';
  nextTick(() => c.draw());
}
watch([() => app.pendingMidiTrack, editor], ([pending,canvas]) => {
  if (!pending || !canvas) return;
  app.pendingMidiTrack = null;
  if (pending.id === app.currentId) addMidiTrack(pending.drum);
}, { immediate:true, flush:'post' });
async function exportMidi() {
  return protectWrite(() => exportMidiImpl());
}
async function exportMidiImpl() {
  const s = song.value;
  if (!s) { toast(t('请先载入 MIDI'), 'warn'); return; }
  try {
    /* ★ 技法动作（§3.7）：导出前把每条轨的 PC / CC / 力度系数展开进去。
       不改 song.value 本身（纯函数），所以反复导出/试听不会叠加事件。 */
    // ★ P0-1：导出补上调号（keySig）。事件级保真（bend/歌词/marker/触后）在 core/midi.js 的
    //   encodeMidi 里统一写出，track 上的 events/ccs/pcs 原样带进即可。
    const bytes = encodeMidi(tracksForExport(), midiSongOptions(s));
    const name = String(s.name || 'song').replace(/\.midi?$/i, '') + '.mid';
    if (bridge && bridge.saveBinary) {
      const r = await bridge.saveBinary({ name, data: bytes, saveCopy: true, sourcePath: app.currentSong?.meta?.path || '' });
      if (r?.ok) { toast(t('已导出 MIDI'), 'ok'); recordExport({ kind: 'MIDI', name, path: r.path || '' }); }
      else if (!r?.canceled) toast(t('导出失败：') + (r?.error ? t(r.error) : ''), 'warn');
    } else {
      const blob = new Blob([bytes], { type: 'audio/midi' });
      const a = document.createElement('a');
      a.download = name; a.href = URL.createObjectURL(blob); a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      toast(t('已导出 MIDI'), 'ok');
      recordExport({ kind: 'MIDI', name });
    }
  } catch (e) { toast(t('导出失败：') + (e.message || e), 'warn'); }
}

/**
 * 按轨导出 MIDI（对应 NeuralNote 的「每个乐器一个 MIDI」）。
 *
 * 多乐器转录（MuScriptor / MIROS 输出多轨）之后，常要按乐器分别交给不同
 * 宿主/音源 —— 整曲一个文件做不到这件事。每轨单独 encodeMidi（tempo/拍号/
 * 调号照常写进每份），文件名「曲名 - 轨名.mid」，重名自动加序号。
 */
async function exportMidiPerTrack() {
  return protectWrite(() => exportMidiPerTrackImpl());
}
async function exportMidiPerTrackImpl() {
  const s = song.value;
  if (!s) { toast(t('请先载入 MIDI'), 'warn'); return; }
  const list = tracksForExport();
  if (!list.length) { toast(t('当前没有可导出的轨道'), 'warn'); return; }
  if (!(bridge && bridge.pickDirectory && bridge.writeBinary)) {
    toast(t('桌面版才能按轨导出 MIDI'), 'warn');
    return;
  }
  let dir = '';
  try { dir = await bridge.pickDirectory(); } catch (e) { dir = ''; }
  if (!dir) return;
  const dirClean = String(dir).replace(/[\\/]+$/, '');
  const base = String(s.name || 'song').replace(/[\\/:*?"<>|]/g, '_').trim() || 'song';
  const used = new Set();
  const fails = [];
  let okN = 0;
  for (const tr of list) {
    const raw = String(tr.name || t('音轨')).replace(/[\\/:*?"<>|]/g, '_').trim() || t('音轨');
    let fn = base + ' - ' + raw + '.mid';
    let n = 2;
    while (used.has(fn.toLowerCase())) { fn = base + ' - ' + raw + ' (' + n + ').mid'; n++; }
    used.add(fn.toLowerCase());
    try {
      const bytes = encodeMidi([tr], midiSongOptions(s));
      const r = await bridge.writeBinary(dirClean + '/' + fn, bytes, 'rename');
      if (r && r.ok) { okN += 1; recordExport({ kind: 'MIDI', name: fn, path: r.path || (dirClean + '/' + fn) }); }
      else fails.push(raw + t('：') + ((r && r.error) || t('写入失败')));
    } catch (e) { fails.push(raw + t('：') + ((e && e.message) || e)); }
  }
  if (okN && !fails.length) toast(t('已导出 ') + okN + t(' 个 MIDI 文件'), 'ok');
  else if (okN) toast(t('已导出 ') + okN + t(' 个，失败 ') + fails.length + t(' 个：') + fails.slice(0, 2).join('；'), 'warn');
  else toast(t('按轨导出失败：') + (fails[0] || t('未知错误')), 'warn');
}

/* ---------------- P0-2：自动保存 + 崩溃恢复（C3 DocumentSession） ----------------
   脏判定不靠给每个编辑入口埋点（会漏掉 tempo / CC / 轨名 / 演奏法这些改法），
   每 4s 检查实际写入的字段。大曲仅在确需落盘时完整编码音符，切页、更新保护和定时检查共用指纹。
   落盘 30s 一次；失焦 / 切歌 / 离开视图 / 关窗时立即冲刷。
   草稿只写数据根的 temp/autosave/，**绝不覆盖用户工程文件**；恢复时作为新曲目导入。 */
const AUTOSAVE_SEC = 30;
const AUTOSAVE_TICK_MS = 4000;
const AUTO_FILE_KEY = 'fufumidi_edit_autosave';
const AUTO_FILE_MS = 60000;
function loadAutoSavePref() {
  try { return localStorage.getItem(AUTO_FILE_KEY) === '1'; } catch (e) { return false; }
}
const autoSaveOn = ref(loadAutoSavePref());
const autoSaveBusy = ref(false);
const autoSaveLast = ref(0);
const autoSaveError = ref('');
let autoFileTimer = 0;
const autoSaveTitle = computed(() => {
  if (!autoSaveOn.value) return t('自动保存：关闭（开启后每 60 秒把有改动的曲目写回原 MIDI 文件）');
  if (autoSaveError.value) return t('自动保存失败：') + autoSaveError.value;
  const ts = autoSaveLast.value ? new Date(autoSaveLast.value).toLocaleTimeString() : t('等待改动');
  return t('自动保存：开 · 上次 ') + ts + t(' · 每 60 秒检查一次');
});
const docId = computed(() => (song.value ? 'edit:' + (app.currentId || song.value.name || 'untitled') : ''));
const recoverInfo = ref(null);
const recoverClock = computed(() => {
  const ts = recoverInfo.value && recoverInfo.value.ts;
  if (!ts) return '';
  try { return new Date(ts).toLocaleString(); } catch (e) { return ''; }
});
let autoTimer = 0;
let lastHash = '';
let lastDocId = '';
let flushingAutosave = 0;
let sessionGeneration = 0;
const savedFiles = new WeakMap();
let fileHash = '';
useUpdateGuard(() => {
  if (recording.value || recordLocked.value) return 'RECORDING';
  if (flushingAutosave || autoSaveBusy.value) return 'WORK_ACTIVE';
  if (!song.value || song.value.studioId) return null;
  const draft = captureDraft();
  if (!draft || lastDocId !== docId.value) return 'CHECK_FAILED';
  return draft.hash !== fileHash ? 'UNSAVED' : null;
});

function captureDraft(s = song.value) {
  if (!s || s.studioId) return null;
  try {
    const raw = toRaw(s);
    return midiDraft(augmentTracks(raw.tracks, toRaw(ksMap.value), toRaw(exprMap.value)), midiSongOptions(raw));
  } catch (e) { return null; }
}

/** 保存按钮：写回当前曲目原文件（不是另存/导出对话框），并同步 IndexedDB/SQLite。 */
async function saveMidi(opts = {}) {
  if (song.value?.studioId) return studioBar.value?.saveProject();
  return protectWrite(() => saveMidiImpl(opts));
}
async function saveMidiImpl(opts = {}) {
  const silent = !!opts.silent;
  const s = song.value;
  if (!s) { if (!silent) toast(t('请先载入 MIDI'), 'warn'); return false; }
  try {
    const snapshot = captureDraft(s);
    const bytes = snapshot ? snapshot.bytes() : encodeMidi(tracksForExport(), midiSongOptions(s));
    const savingDoc = docId.value;
    const saver = app.saveCurrentSongBytes;
    if (typeof saver !== 'function') { await exportMidi(); return false; }
    const r = await saver.call(app, bytes);
    if (!r || !r.ok) { if (!silent) toast(t('保存失败：') + ((r && r.error) || t('未知错误')), 'warn'); return false; }
    if (!snapshot) return true;
    const savedHash = snapshot.hash;
    savedFiles.set(s, savedHash);
    if (savingDoc !== docId.value || s !== song.value) return true;
    fileHash = lastHash = savedHash;
    autoSaveError.value = '';
    try { appSession.markSaved(docId.value); } catch (e) {}
    if (!silent) toast(t('已保存到当前 MIDI 文件'), 'ok');
    return true;
  } catch (e) {
    if (!silent) toast(t('保存失败：') + String((e && e.message) || e), 'warn');
    return false;
  }
}
async function autoSaveTick() {
  if (!autoSaveOn.value || autoSaveBusy.value) return;
  const s = song.value;
  if (!s) return;
  const draft = captureDraft(s);
  if (!draft || draft.hash === fileHash) return;
  autoSaveBusy.value = true;
  try {
    const ok = await saveMidi({ silent: true });
    if (ok) autoSaveLast.value = Date.now();
    else autoSaveError.value = t('写入失败');
  } finally {
    autoSaveBusy.value = false;
  }
}
function toggleAutoSave() {
  autoSaveOn.value = !autoSaveOn.value;
  autoSaveError.value = '';
  try { localStorage.setItem(AUTO_FILE_KEY, autoSaveOn.value ? '1' : '0'); } catch (e) {}
  if (autoSaveOn.value) {
    toast(t('已开启自动保存：有改动时每 60 秒写回当前 MIDI 文件'), 'ok');
    void autoSaveTick();
  } else {
    toast(t('已关闭自动保存'), 'ok');
  }
}
async function flushAutosave(reason, s = song.value, d = docId.value, prepared = null) {
  if (flushingAutosave && reason === 'timer') return false;
  if (!s || !d || !bridge?.project?.autosaveWrite) return false;
  const generation = sessionGeneration;
  const draft = prepared || captureDraft(s);
  if (!draft) return false;
  const { hash } = draft;
  if (hash === lastHash && !appSession.isDirty(d)) return false;
  if (!appSession.isDirty(d)) appSession.markDirty(d, 'edit');
  flushingAutosave++;
  try {
    const bytes = draft.bytes();
    const r = await bridge.project.autosaveWrite({
      docId: d,
      model: { midi: Array.from(bytes), tpb: s.tpb, name: s.name, savedAt: Date.now() },
      meta: { kind: 'edit', title: s.name || '', tracks: (s.tracks || []).length, totalSec: Math.round((s.totalSec || 0) * 10) / 10, reason: reason || 'timer' },
    });
    if (r && r.ok) {
      if (generation !== sessionGeneration || s !== song.value) return true;
      lastHash = hash;
      appSession.markSaved(d, r.ts);
      return true;
    }
    if (r && r.error && (reason === 'manual' || reason === 'switch')) toast(t('草稿保存失败：') + r.error, 'warn');
    return false;
  } catch (e) {
    if (reason === 'manual' || reason === 'switch') toast(t('草稿保存失败：') + ((e && e.message) || e), 'warn');
    return false;
  } finally { flushingAutosave--; }
}
function bindSessionDoc([d, current], previous) {
  const [oldId, oldSong] = previous || [];
  if (oldId && oldSong) {
    // Capture the outgoing song before changing the session's hash baseline.
    void flushAutosave('switch', oldSong, oldId);
    appSession.close(oldId);
  }
  sessionGeneration++;
  lastDocId = d;
  fileHash = lastHash = '';
  if (!d || !current) return;
  if (!appSession.get(d)) appSession.open({ docId: d, kind: 'edit', title: current.name || '' });
  lastHash = captureDraft(current)?.hash || '';
  if (!savedFiles.has(current)) savedFiles.set(current, lastHash);
  fileHash = savedFiles.get(current);
}
async function checkAutosave() {
  const s = song.value, d = docId.value;
  // Deactivation already flushes the draft. A dirty session (e.g. a failed
  // flush) must still retry, but hidden readers need no 4-second re-encode.
  if (!editActive.value && (!d || !appSession.isDirty(d))) return;
  if (!s || !d) return;
  const draft = captureDraft(s);
  if (!draft || (draft.hash === lastHash && !appSession.isDirty(d))) return;
  if (!appSession.isDirty(d)) appSession.markDirty(d, 'edit');
  if (appSession.shouldAutosave(d, Date.now(), AUTOSAVE_SEC)) await flushAutosave('timer', s, d, draft);
}
async function loadRecoveryHint() {
  if (!bridge || !bridge.project || !bridge.project.autosaveList) return;
  try {
    const list = await bridge.project.autosaveList();
    const cur = docId.value;
    const hit = (list || []).find((x) => x && x.meta && x.meta.kind === 'edit' && x.docId !== cur);
    if (hit) recoverInfo.value = { docId: hit.docId, title: (hit.meta && hit.meta.title) || '', ts: hit.ts, bytes: hit.bytes };
  } catch (e) { /* 恢复提示失败不影响编辑 */ }
}
async function restoreRecovered() {
  const info = recoverInfo.value;
  if (!info || !bridge || !bridge.project || !bridge.project.autosaveRead) return;
  try {
    const r = await bridge.project.autosaveRead(info.docId);
    if (!r || !r.ok || !r.data || !r.data.midi) throw new Error((r && r.error) || '草稿为空');
    const base = (r.meta && r.meta.title) || info.title || t('未命名');
    const imported = await app.importFiles([{ name: base + t('（恢复）'), bytes: new Uint8Array(r.data.midi) }]);
    if (!imported?.length) return;
    recoverInfo.value = null;
    toast(t('已恢复草稿（作为新曲目导入）'), 'ok');
  } catch (e) { toast(t('恢复失败：') + ((e && e.message) || e), 'warn'); }
}
async function discardRecovered() {
  const info = recoverInfo.value;
  if (!info) return;
  try { if (bridge && bridge.project && bridge.project.autosaveClear) await bridge.project.autosaveClear(info.docId); } catch (e) {}
  recoverInfo.value = null;
}
function onEditBeforeUnload(e) {
  const d = docId.value;
  if (d && appSession.isDirty(d)) {
    void flushAutosave('unload');
    e.preventDefault();
    e.returnValue = '';
  }
}
watch([docId, song], bindSessionDoc, { immediate: true });
onMounted(async () => {
  await loadRecoveryHint();
  autoTimer = setInterval(() => { void checkAutosave(); }, AUTOSAVE_TICK_MS);
  autoFileTimer = setInterval(() => { void autoSaveTick(); }, AUTO_FILE_MS);
  videoSyncTimer = setInterval(syncVideoToPlayhead, 200);
  window.addEventListener('beforeunload', onEditBeforeUnload);
});
function shareSelection() {
  if (!song.value || !editor.value) return;
  const notes = editor.value.selRef?.() || [];
  let index = trackIndex.value;
  if (notes.length && multiEditOn.value) {
    // A selection may contain only notes from an additional visible track.
    const selected = new Set(notes.map(toRaw));
    index = [index, ...editTracks.value].find(i =>
      song.value.tracks[i]?.notes.some(n => selected.has(toRaw(n))));
  }
  publishEditorSelection(song.value, index, index == null ? [] : notes);
}
// Wait for the canvas to clear the old selection on track or song changes.
watch([lyricsActive, patternVersion], ([active]) => {
  if (active) shareSelection();
}, { flush: 'post' });
onDeactivated(() => { shareSelection(); void flushAutosave('deactivate'); });
onBeforeUnmount(() => {
  shareSelection();
  endAdvDrag();
  if (autoTimer) { clearInterval(autoTimer); autoTimer = 0; }
  if (autoFileTimer) { clearInterval(autoFileTimer); autoFileTimer = 0; }
  if (videoSyncTimer) { clearInterval(videoSyncTimer); videoSyncTimer = 0; }
  window.removeEventListener('beforeunload', onEditBeforeUnload);
  void flushAutosave('unmount');
});

/* ---------------- 迷你图 ---------------- */
// 迷你图是「静态缩略图」：把小节块预渲染到离屏画布并缓存，之后每次只贴一次图。
// 原实现被无条件放进 rAF 循环，每帧遍历全曲所有音符（大 MIDI 9 万+ 次 fillRect/帧），
// 且组件被 KeepAlive 保活后离开编辑页仍在跑 —— 这是「整个界面卡」的主因。
let miniRev = 0;                       // 内容版本：只在真正改动曲目时 +1
let _miniCache = { key: '', cv: null };
function drawMini() {
  const cv = miniEl.value, s = toRaw(song.value);
  if (!cv || !s) return;
  const W = cv.clientWidth, H = cv.clientHeight;
  if (!W || !H) return;
  const dpr = window.devicePixelRatio || 1;
  if (cv.width !== Math.floor(W * dpr) || cv.height !== Math.floor(H * dpr)) { cv.width = Math.floor(W * dpr); cv.height = Math.floor(H * dpr); }
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  let count = 0;
  for (const tr of s.tracks) count += tr.notes.length;
  const bitmapW = overviewWidth(W, _miniCache.width, count);
  const key = bitmapW + '|' + H + '|' + dpr + '|' + s.totalTicks + '|' + count + '|' + miniRev;
  const scale = W / Math.max(1, s.totalTicks);
  if (!_miniCache.cv || _miniCache.key !== key) {
    const off = document.createElement('canvas');
    off.width = Math.floor(bitmapW * dpr); off.height = Math.floor(H * dpr);
    const og = off.getContext('2d');
    og.setTransform(dpr, 0, 0, dpr, 0, 0);
    const project = { total: s.tracks.length, seed: s.name || '' };
    paintOverviewNotes(og, s, bitmapW, H, count, tr => trackColorOf(tr, tr.index, project));
    _miniCache = { key, cv: off, width: bitmapW };
  }
  g.clearRect(0, 0, W, H);
  g.fillStyle = cssVar('--surface-soft', 'rgba(10,10,10,0.04)'); g.fillRect(0, 0, W, H);
  g.drawImage(_miniCache.cv, 0, 0, W, H);
  const view = editor.value?.viewInfo?.();
  if (!view?.pxPerTick || !view.width || !count || viewMode.value !== 'piano') return;
  const left = clamp(view.viewTick * scale, 0, W);
  const right = Math.min(W, left + Math.max(2, view.width * scale / view.pxPerTick));
  if (left < 1 && right > W - 1) return;
  g.fillStyle = cssVar('--canvas', '#fff');
  g.globalAlpha = 0.68;
  g.fillRect(0, 0, left, H);
  g.fillRect(right, 0, W - right, H);
  g.globalAlpha = 1;
  g.strokeStyle = cssVar('--accent', '#e56d55');
  g.strokeRect(Math.min(W - 1.5, left + 0.5), 0.5, Math.max(1, right - left - 1), H - 1);
}
function miniClick(e) {
  const cv = miniEl.value, s = song.value;
  if (!cv || !s) return;
  const rect = cv.getBoundingClientRect();
  const x = e.clientX - rect.left;
  const tick = x / rect.width * s.totalTicks;
  const view = editor.value?.viewInfo?.();
  const span = view?.pxPerTick && view.width ? view.width / view.pxPerTick : 0;
  editor.value?.setViewTick(clamp(tick - span / 2, 0, Math.max(0, s.totalTicks - span)));
}

/* ---------------- 快捷键 ---------------- */
function onKey(e) {
  if (!editActive.value || e.defaultPrevented || e.isComposing || historyOpen.value) return;
  // The last undo or redo disables the focused button, so Chromium can send
  // the next shortcut to the document instead of the dialog.
  if (vcOpen.value) { curveKeys(e);return; }
  if (e.target?.isContentEditable ||
      /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName)) return;
  const mod = e.ctrlKey || e.metaKey;
  const letter = e.key.toLowerCase();
  if (mod && !e.altKey && (letter==='z'||letter==='y')) {
    e.preventDefault();
    if (letter==='y'||e.shiftKey) redo(); else undo();
    return;
  }
  if (lyricsExpanded.value || e.target?.closest?.('.ed-lyrics')) return;
  if (mod && e.key === 'a') { e.preventDefault(); selectAll(); return; }
  if (mod && e.key === 'c') { e.preventDefault(); copy(); return; }
  if (mod && e.key === 'v') { e.preventDefault(); paste(); return; }
  if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); if (e.shiftKey) void exportMidi(); else void saveMidi(); return; }
  if (e.key === 'Delete' || e.key === 'Backspace') {
    if(e.target?.closest?.('.cc-lane,.ctx-mask,[role=slider],[role=separator]'))return;
    del();return;
  }
  if (stepOn.value && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) { e.preventDefault(); editor.value?.stepBy(e.key === 'ArrowRight' ? 1 : -1); return; }
  if (e.key === 'Escape' && (advOpen.value || menuOpen.value || stepOn.value || selectionTools.value)) {
    // Let the shell leave work mode only after this interaction has ended.
    e.preventDefault();
    if (advOpen.value) advOpen.value = false;
    else if (menuOpen.value) menuOpen.value = false;
    else if (stepOn.value) stepOn.value = false;
    else selectionTools.value = false;
    return;
  }
  if (e.key === '?' || e.key === 'F1') { e.preventDefault(); shortcutsOpen.value = !shortcutsOpen.value; return; }
  if (mod && e.shiftKey && (e.key === 'p' || e.key === 'P')) { e.preventDefault(); syncCommandRegistry(); palOpen.value = true; return; }
  const k = e.key.toLowerCase();
  if(!mod&&!e.altKey&&!e.shiftKey){
    if(k==='v')tool.value='select';
    else if(k==='b'||k==='e'){
      if(rollLocked.value)return void editor.value?.ensureWritable();
      tool.value=k==='b'?'pencil':'erase';
    }
  }
  // C1：上面没显式处理的组合键，交给命令注册表兜底（菜单里带快捷键的动作统一走这里）
  try {
    const regs = commandRegistry.byKeys(e);
    if (regs.length === 1) { e.preventDefault(); void commandRegistry.run(regs[0].id); }
  } catch (err) { /* 注册表异常不影响键盘 */ }
}

let raf = 0;
let stageActive = true;
let miniRo = null;
// Bind on insertion, including the first song opened from the empty state.
watch([miniEl, drumCv], ([cv, drums]) => {
  miniRo?.disconnect();
  if (cv && typeof ResizeObserver !== 'undefined') {
    miniRo ??= new ResizeObserver(scheduleDraw);
    miniRo.observe(cv);
    if (drums) miniRo.observe(drums);
  }
  scheduleDraw();
}, { flush: 'post' });
watch([() => editor.value?.viewInfo?.().viewTick, zoomPct, inspOpen, inspW], scheduleDraw, { flush: 'post' });
function drawStage() {
  if (viewMode.value === 'drum') drawDrum(); else drawMini();
}
// 迷你图 / 鼓组网格都是「静态图」，不需要每帧重绘：改为按需调度（内容或尺寸变化时）。
// 原实现是无条件 rAF 循环，被 KeepAlive 保活后离开编辑页仍在遍历全曲音符 → 整个应用卡顿。
function scheduleDraw() {
  if (raf || !stageActive) return;
  raf = requestAnimationFrame(() => { raf = 0; drawStage(); });
}
// 真正改动曲目：迷你图缓存失效 + 重绘（选区变化不重建缩略图）
function onModified() {
  const s = song.value;
  invalidateDocument(s);
  if (s?.studioId) { s.studioRev++; syncVocalClock(singer,s); }
  drumRevision.value++;
  miniRev++; refreshSel(); scheduleDraw();
}

/* P0-3b：采用一条录音 take —— 按模式合并进当前轨，并作为一次可撤销编辑 */
function onRecordTake(payload) {
  const s = song.value;
  const take = payload && payload.take;
  const idx = payload && Number.isFinite(payload.trackIndex) ? payload.trackIndex : trackIndex.value;
  if (!s || !s.tracks[idx]) return;
  if (!midiTakeSize(take) || !editor.value?.ensureWritable(idx)) return;
  const tr = s.tracks[idx];
  const patch = applyMidiTake(tr,take);
  editor.value.pushStateForTrack(idx,t('MIDI 键盘录音'));
  Object.assign(tr,patch);
  payload.accept?.();
  editor.value.selectNone();
  editor.value.notifyExternalEdit();
  toast(t('已采用录音：') + midiTakeSize(take) + ' · ' + t('MIDI 事件'),'ok');
}

watch(currentSong, () => {
  const pending = window.__fufumidiArrangeFocus;
  if ((pending && (!pending.song || pending.song === song.value)) ||
      (app.currentId === focusLockId && Date.now() < focusLockUntil)) return;
  const tracks = song.value?.tracks || [];
  const nonEmpty = tracks.findIndex(t => t.notes && t.notes.length);
  trackIndex.value = nonEmpty >= 0 ? nonEmpty : Math.min(trackIndex.value, Math.max(0, tracks.length - 1));
  viewMode.value = savedView();
  refreshSel();
  const tr = song.value?.tracks[trackIndex.value];
  if (tr) { timbre.value = tr.program != null ? tr.program : 0; }
  if (song.value) bpmInput.value = song.value.initialBpm || 120;
  miniRev++;
  _miniCache = { key: '', cv: null };
  nextTick(scheduleDraw);
}, { immediate: true });
watch(() => song.value?.tracks.length, count => {
  if (count && trackIndex.value >= count) trackIndex.value = count - 1;
  editTracks.value = editTracks.value.filter(i => i < (count || 0));
});
watch(() => song.value?.tracks[trackIndex.value]?.program, program => {
  if (program != null) timbre.value = program;
});
watch(trackIndex, () => {
  trackIndex.value = Math.min(trackIndex.value, Math.max(0, (song.value?.tracks.length || 1) - 1));
  refreshSel();
  const tr = song.value?.tracks[trackIndex.value];
  if (tr) { timbre.value = tr.program != null ? tr.program : 0; }
  scheduleDraw();
});

/** 编排 → 编辑联动：定位轨道、跳到片段起点，并选中片段范围内的音符，打开即所见即所得。 */
async function applyArrangeFocusIntent() {
  try {
    const focus = window.__fufumidiArrangeFocus;
    const s = song.value;
    if (!editActive.value || !focus || !s || !s.tracks) return;
    if (focus.song && focus.song !== s) { window.__fufumidiArrangeFocus = null; return; }
    if (lyricsExpanded.value) lyricsMode.value = 'lane';
    if (viewMode.value !== 'piano') viewMode.value = 'piano';
    focusLockId = app.currentId;
    focusLockUntil = Date.now() + 1800;
    const match = /^t(\d+)$/.exec(focus.trackId || '');
    let ti = match && s.tracks[Number(match[1])] ? Number(match[1])
      : focus.trackId != null ? s.tracks.findIndex((x) => String(x.id) === String(focus.trackId)) : -1;
    if (ti < 0 && focus.trackName) ti = s.tracks.findIndex((x) => String(x.name || '') === String(focus.trackName));
    if (ti < 0) ti = Math.max(0, Math.min(s.tracks.length - 1, Number(focus.trackIndex) || 0));
    editTracks.value = [];
    trackIndex.value = ti;
    const from = Math.max(0, Number(focus.fromTick) || 0);
    const to = Math.max(from + 1, Number(focus.toTick) || from + 1);
    // The arrangement may already have sought to the position of a moved
    // clip. Its source ticks still identify notes in the piano roll.
    if (!focus.keepPlayhead) app.seekSec(s.baseSec(from));
    window.__fufumidiArrangeFocus = null;
    await nextTick();
    if (!editActive.value || s !== song.value) return;
    editor.value?.setViewTick?.(from);
    const tr = s.tracks[ti];
    const notes = tr ? (focus.notes ?? tr.notes.filter(n =>
      n.start < to && (focus.keepPlayhead ? n.start >= from : n.end > from))) : [];
    editor.value?.selectNotes(notes);
    if (notes.length) editor.value?.focusSelection();
    focusLockUntil = Date.now() + 1800;
  } catch (e) {}
}
onMounted(async () => {
  window.addEventListener('keydown', onKey);
  syncCommandRegistry();   // C1：setup 结束后再求值 menuGroups（避开后段 ref 的 TDZ）
  // P1-1b：编排时间线双击片段 → 定位到该轨道 + 原曲起点 + 框选片段内音符
  await applyArrangeFocusIntent();
  /* 调试桥（M3 起）：本项目的验收方式是「装好的应用 + CDP 驱动」，而生产包里拿不到
     组件实例（__vueParentComponent 只在 dev 有）。所以留一个显式开关：
     localStorage.fufumidi_debug = '1'（或 hash 里带 debug=1）时把画布 API 挂到 window。
     正常用户永远不会命中这条分支。 */
  try {
    if (localStorage.getItem('fufumidi_debug') === '1' || /[?&]debug=1/.test(location.hash)) {
      window.__fufumidiDebug = {
        editor: () => editor.value, app, ws, hoverInfo, midiToolOpen, palOpen, drumNames,
        stepOn, stepCursorTick, listOpen, listDraft, viewMode, sel,
        // 表达映射（§3.7）验收用：动作表 / 展开结果 / 导出字节（不落盘）
        song: () => song.value, ksMap, exprMap, exprDraft, artPlan, tracksForExport, articulationPlan,
        newMidi, openKSMap, saveKSMap,
        exportBytes: () => {
          const s = song.value;
          if (!s) return null;
          return encodeMidi(tracksForExport(), midiSongOptions(s));
        },
        // 播放侧证据：player.events（每个音符的 prog/vel）与 player.ctlEvents（通道事件）
        playerState: () => {
          const { player } = ensureAudio();
          return {
            events: (player.events || []).map((e) => ({ midi: e.midi, start: e.start, prog: e.prog, vel: e.vel, ch: e.ch })),
            ctl: (player.ctlEvents || []).map((c) => ({ start: c.start, kind: c.kind, ch: c.ch, cc: c.cc, val: c.val })),
          };
        },
        loadPlayer: () => {
          const { player } = ensureAudio();
          const s = song.value;
          if (s) { s.ksMap = ksMap.value; s.exprMap = exprMap.value; player.load(s); }
          return !!s;
        },
      };
    }
  } catch (e) {}
  await nextTick();
  refreshSel();
  scheduleDraw();
});
onActivated(() => { stageActive = true; scheduleDraw(); });
onDeactivated(() => { stageActive = false; if (raf) { cancelAnimationFrame(raf); raf = 0; } });
onBeforeUnmount(() => {
  stageActive = false;
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
  if (miniRo) { miniRo.disconnect(); miniRo = null; }
  window.removeEventListener('keydown', onKey);
  for (const off of cmdOffs) { try { off(); } catch (e) {} }
  cmdOffs = [];
});
function showPiano() {
  if (!song.value) return;
  if (lyricsExpanded.value) lyricsMode.value = 'lane';
  if (viewMode.value !== 'piano') setEditorView('piano');
}
defineExpose({ saveMidi, showPiano });
</script>

<template>
  <!-- 密度三档（M9）：工作区里早就存着 density，但一直没有消费它 —— 现在真的改变控件高度与留白 -->
  <div ref="editRoot" class="page edit-view"
       :class="['ed-density-' + (ws.layout.density || 'normal'), { 'ed-with-lyrics': lyricsOpen }]">
    <input ref="midiFileInput" hidden type="file" accept=".mid,.midi,.kar,.rmi,.xml,.musicxml,.mxl"
           @change="$event.target.files?.length && pickMidi($event.target.files[0])" />
    <div v-show="!lyricsExpanded" class="ed-roll-pane">
    <div v-if="recoverInfo" class="card ed-recover-bar" data-guide="edit-recover">
      <Icon name="info" :size="14" />
      <span class="grow">
        {{ t('检测到未保存的编辑草稿') }}<template v-if="recoverInfo.title">：{{ recoverInfo.title }}</template>
        <span class="ed-recover-time">{{ recoverClock }}</span>
      </span>
      <button class="btn sm" @click="discardRecovered">{{ t('丢弃') }}</button>
      <button class="btn sm primary" @click="restoreRecovered">{{ t('恢复草稿') }}</button>
    </div>

    <div v-if="!song" class="empty card ed-welcome">
      <div class="ed-welcome-roll" aria-hidden="true">
        <span v-for="key in 8" :key="key"></span>
      </div>
      <b>{{ t('还没有载入曲目') }}</b>
      <p>{{ t('从空白工程开始，或打开已有工程。') }}</p>
      <div class="ed-welcome-actions">
        <button type="button" class="btn primary" @click="newMidi"><Icon name="plus" :size="15" />{{ t('新建工程') }}</button>
        <button type="button" class="btn" @click="studioBar?.openProject()"><Icon name="folder" :size="15" />{{ t('打开工程') }}</button>
        <button type="button" class="btn" :disabled="importingMidi" @click="pickMidi()"><Icon name="import" :size="15" />{{ t('导入 MIDI') }}</button>
        <button ref="lyricsButton" type="button" class="btn" :class="{ primary: lyricsOpen }"
                :aria-expanded="lyricsOpen" data-guide="edit-lyrics" @click="toggleLyrics">
          <Icon name="lyrics" :size="15" />{{ t('歌词') }}
        </button>
      </div>
    </div>

    <template v-else>
      <div class="ed-toolbar-wrap">
      <div class="card ed-toolbar" role="group" :aria-label="t('编辑器')">
        <button class="et-btn et-menu" :class="{ active: menuOpen }" :aria-expanded="menuOpen"
                :title="t('菜单')" :aria-label="t('菜单')" @click="menuOpen = !menuOpen; advOpen = false">
          <Icon name="list" :size="16" /><span class="et-caption">{{ t('菜单') }}</span>
        </button>
        <template v-if="viewMode !== 'drum'">
          <div class="et-track" :title="curTrackInfo?.name || t('轨道')">
            <button class="et-track-info" :title="t('当前轨道') + ' · ' + t('检查器')"
                    :aria-pressed="inspOpen && inspTab === 'track'" @click="openInspectorTab('track')">
              <span :style="{ background: currentTrackColor }"></span>
            </button>
            <select v-model.number="trackIndex" :aria-label="t('当前轨道')">
              <option v-for="{ tr, i } in visibleTracks" :key="i" :value="i">{{ i + 1 }} · {{ tr.name || t('轨道') }}</option>
            </select>
          </div>
          <div class="et-group et-draw" role="group" :aria-label="t('工具')" @keydown="focusMenuButton">
            <span v-if="rollLocked" class="et-caption" role="status"><Icon name="lock" :size="13"/>{{t('轨道已锁定')}}</span>
            <button v-for="item in EDIT_TOOLS" :key="item.id" class="et-btn" :class="{ active: activeTool === item.id }"
                    v-show="item.id!=='pan'||viewMode==='piano'" :disabled="rollLocked&&!['select','pan'].includes(item.id)"
                    :title="t(rollLocked&&!['select','pan'].includes(item.id)?'轨道已锁定':item.hint)" :aria-label="t(item.name)" :aria-pressed="activeTool === item.id" @click="tool = item.id">
              <Icon :name="item.icon" :size="15" /><span class="et-label-main">{{ t(item.name) }}</span>
            </button>
          </div>
          <label v-if="!frameSnapOn" class="et-snap" :title="t('吸附') + ' · ' + snapLabel">
            <span class="et-caption">{{ t('吸附') }}</span>
            <select v-model.number="snapRatio" :aria-label="t('吸附')">
              <option v-for="s in SNAPS" :key="s[0]" :value="s[0]">{{ s[1] }}</option>
            </select>
          </label>
          <button v-else class="et-btn active" :title="t('帧吸附')" @click="openInspectorTab('view')">{{ videoFps }} fps</button>
        </template>
        <div class="et-group">
          <button class="et-btn" :disabled="historyLocked || (projectHistory && !projectHistory.undo.length)" :title="t('撤销 Ctrl+Z')" :aria-label="t('撤销')" @click="undo"><Icon name="undo" :size="15" /></button>
          <button class="et-btn" :disabled="historyLocked || (projectHistory && !projectHistory.redo.length)" :title="t('重做 Ctrl+Y')" :aria-label="t('重做')" @click="redo"><Icon name="redo" :size="15" /></button>
        </div>
        <span class="et-sep"></span>
        <div class="et-group et-capture">
          <button class="et-btn" :class="{ active: recOpen }" data-guide="edit-record-btn" :disabled="recOpen && recordLocked"
                  :aria-label="t('录音')" :aria-expanded="recOpen"
                  :title="t('MIDI 键盘录音：设备输入 / 预备拍 / 量化 / 循环 take / 延迟校准')" @click="recOpen = !recOpen">
            <Icon name="record" :size="15" /><span class="et-label-main">{{ t('录音') }}</span>
          </button>
          <button class="et-btn" :class="{ active: stepOn }" data-guide="edit-step" :aria-pressed="stepOn" :aria-label="t('步进')"
                  :title="t('步进输入：点击音符区按步长依次落音（← → 走指针，Esc 退出）')" @click="toggleStep">
            <Icon name="kbd" :size="15" /><span class="et-caption">{{ t('步进') }}</span>
          </button>
          <button ref="lyricsButton" type="button" class="et-btn" :class="{ active: lyricsOpen }"
                  :aria-expanded="lyricsOpen" :title="t('歌词')" data-guide="edit-lyrics" @click="toggleLyrics">
            <Icon name="lyrics" :size="15" /><span>{{ t('歌词') }}</span>
          </button>
          <button class="et-btn" :title="t('量化到吸附网格')" :aria-label="t('量化')" @click="quantize">
            <Icon name="quantize" :size="15" /><span class="et-caption">{{ t('量化') }}</span>
          </button>
          <button class="et-btn" data-guide="edit-miditools" :aria-label="t('参数工具')"
                  :title="t('参数化工具：移调/力度/时值/节奏/生成，拖动即预览，回车应用')" @click="openMidiTools">
            <Icon name="sliders" :size="15" /><span class="et-caption">{{ t('参数工具') }}</span>
          </button>
        </div>
        <div class="et-group ed-view-switch" v-slide-tabs :aria-label="viewLabel">
          <button class="et-btn" :class="{ active: viewMode === 'piano' }" :title="t('钢琴卷帘视图')" :aria-label="t('钢琴')" :aria-pressed="viewMode === 'piano'" @click="setEditorView('piano')"><Icon name="music" :size="14" /><span class="et-caption">{{ t('钢琴') }}</span></button>
          <button class="et-btn" :class="{ active: viewMode === 'drum' }" :title="t('鼓组网格视图')" :aria-label="t('鼓组')" :aria-pressed="viewMode === 'drum'" @click="setEditorView('drum')"><Icon name="drum" :size="14" /><span class="et-caption">{{ t('鼓组') }}</span></button>
          <button class="et-btn" :class="{ active: viewMode === 'score' }" :title="t('乐谱编辑（可改 MIDI）：在五线谱上点选/拖动/插音符')" :aria-label="t('乐谱')" :aria-pressed="viewMode === 'score'" @click="setEditorView('score')"><Icon name="score" :size="14" /><span class="et-caption">{{ t('乐谱') }}</span></button>
        </div>
        <button class="et-btn et-insp" :class="{ active: inspOpen }" :aria-label="t('检查器')" :title="inspOpen ? t('收起检查器') : t('显示检查器')"
                :aria-expanded="inspOpen" @click="inspOpen = !inspOpen">
          <Icon name="panel" :size="15" /><span>{{ t('检查器') }}</span>
        </button>
        <button class="et-btn et-more" data-guide="edit-more" :aria-expanded="advOpen" :class="{ active: advOpen }"
                @click="advOpen = !advOpen; menuOpen = false">
          {{ t('更多') }}<Icon name="chevron" :size="13" :style="{ transform: advOpen ? 'rotate(180deg)' : '' }" />
        </button>
      </div>

      <div v-if="menuOpen" class="card ed-menubar-card">
        <EditorMenuBar :groups="menuGroups" />
        <span class="mb-grow"></span>
        <div class="ed-presets" :title="t('工作区预设：一键切换面板布局（也能在「视图」菜单里切）')">
          <button v-for="p in ws.presets" :key="p.id" class="ps-chip" :class="{ on: ws.preset === p.id }"
                  :title="t(p.hint)" @click="applyPreset(p.id)">{{ t(p.label) }}</button>
        </div>
        <button class="st-btn" :title="t('快捷键一览（?）')" @click="shortcutsOpen = true"><Icon name="info" :size="12" />{{ t('快捷键') }}</button>
        <button v-if="!song.studioId" class="btn sm auto-save-btn" :class="{ 'auto-save-on': autoSaveOn }" :title="autoSaveTitle" @click="toggleAutoSave"><span class="auto-dot" :class="{ on: autoSaveOn }"></span>{{ autoSaveOn ? t('自动保存开') : t('自动保存') }}</button>
        <button class="btn sm" :title="t('每轨一个 MIDI 文件（多乐器分轨交给不同宿主/音源时用）')" @click="exportMidiPerTrack"><Icon name="folder" :size="13" />{{ t('按轨导出') }}</button>
        <button class="btn sm" @click="exportMidi"><Icon name="save" :size="13" />{{ t('导出 MIDI') }}</button>
      </div>

      <!-- P0-3b 录音面板：挂在工具栏下方，不遮挡卷帘（打开时才占高度） -->
      <RecordPanel v-if="recOpen" @locked="recordLocked=$event" :song="song" :track-index="trackIndex" @apply="onRecordTake" @close="recOpen = false" />

      <div v-if="stepOn" class="card et-group ed-step-group">
        <span class="et-label">{{ t('步长') }}</span>
        <select v-model.number="stepBeats" class="select-input" style="width:auto" :title="t('步长')">
          <option v-for="s in STEP_OPTS" :key="s[1]" :value="s[0]">{{ s[1] }}</option>
        </select>
        <span class="et-label ed-step-pos" :title="t('步进指针所在位置')">{{ stepCursorText }}</span>
        <button class="et-btn" :title="t('指针回到播放头')" @click="stepToPlayhead"><Icon name="target" :size="13" /></button>
        <button class="et-btn" :title="t('后退一步（←）')" @click="editor?.stepBy(-1)">←</button>
        <button class="et-btn" :title="t('前进一步（→）')" @click="editor?.stepBy(1)">→</button>
        <button class="et-btn" :title="t('退出步进输入')" @click="toggleStep"><Icon name="close" :size="14" /></button>
      </div>

      <!-- 高级工具区（折叠，按用途分组） -->
      <Transition name="fade">
      <div v-if="advOpen" class="card ed-adv" :style="advStyle">
        <div class="adv-drag">
          <button class="adv-move" type="button" :title="t('拖动调整位置')" :aria-label="t('拖动调整位置')"
                  aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Home"
                  @pointerdown="toolGrip.down" @keydown="moveToolsKey"
                  @dblclick="advPos=null" @click="!$event.detail && (advPos=null)">
            <span class="adv-grip" aria-hidden="true">⠿</span><b>{{ t('高级工具') }}</b>
          </button>
          <button class="adv-close" :title="t('关闭')" @pointerdown.stop @click="advOpen = false"><Icon name="close" :size="13" /></button>
        </div>
        <div class="adv-row">
          <span class="et-label">{{ t('视图') }}</span>
          <button class="et-btn" data-guide="edit-underlay-btn" :class="{ active: ulOpen }"
                  :title="t('把原谱页图半透明垫在网格下，对着谱面改音符')" @click="ulOpen = !ulOpen; advOpen = false">
            <Icon name="wallpaper" :size="14" />{{ t('谱面底图') }}
          </button>
          <button class="et-btn" data-guide="edit-follow" :class="{ active: followPlay }"
                  :title="t('播放时自动滚动视图，让播放头保持可见')" @click="toggleFollowPlay">
            <Icon name="target" :size="14" />{{ t('跟随') }}
          </button>
          <span class="et-sep"></span>
          <span class="et-label">{{ t('剪贴板') }}</span>
          <button class="et-btn" :title="t('复制 Ctrl+C')" @click="copy"><Icon name="copy" :size="14" />{{ t('复制') }}</button>
          <button class="et-btn" :title="t('粘贴到播放头 Ctrl+V')" @click="paste"><Icon name="paste" :size="14" />{{ t('粘贴') }}</button>
          <button class="et-btn" :title="t('克隆选区到其后')" @click="dup"><Icon name="plus" :size="14" />{{ t('克隆') }}</button>
          <button class="et-btn" :title="t('全选 Ctrl+A')" @click="selectAll"><Icon name="target" :size="14" />{{ t('全选') }}</button>
          <button class="et-btn" :title="t('同音高批量选择')" @click="samePitch"><Icon name="target" :size="14" />{{ t('同音高') }}</button>
          <button class="et-btn" :title="t('列表编辑器：精确修改音符数值')" @click="openList"><Icon name="list" :size="14" />{{ t('列表') }}</button>
        </div>
        <div class="adv-row">
          <span class="et-label">{{ t('力度') }}</span>
          <button class="et-btn" :title="t('选区力度渐强')" @click="velUp"><Icon name="cresc" :size="14" />{{ t('渐强') }}</button>
          <button class="et-btn" :title="t('选区力度渐弱')" @click="velDown"><Icon name="dim" :size="14" />{{ t('渐弱') }}</button>
          <button class="et-btn" :title="t('力度曲线：绘制力度包络并应用到选区')" @click="openVelCurve"><Icon name="chart" :size="14" />{{ t('力度曲线') }}</button>
          <button class="et-btn" :title="t('删除当前轨道短于 80ms 的音符')" @click="deleteShortNotes"><Icon name="trash" :size="14" />{{ t('删短音') }}</button>
          <button class="et-btn" :title="t('选区/整轨响度降低 10%')" @click="loudScale(0.9)"><Icon name="minus" :size="14" />-10%</button>
          <button class="et-btn" :title="t('选区/整轨响度提高 10%')" @click="loudScale(1.1)"><Icon name="plus" :size="14" />+10%</button>
        </div>
        <div class="adv-row">
          <span class="et-label">{{ t('移调') }}</span>
          <button class="et-btn" :title="t('降半音')" @click="trDown"><Icon name="minus" :size="14" />{{ t('降半音') }}</button>
          <button class="et-btn" :title="t('升半音')" @click="trUp"><Icon name="plus" :size="14" />{{ t('升半音') }}</button>
          <button class="et-btn" :title="t('降八度')" @click="octDown"><Icon name="minus" :size="14" />{{ t('降 1 个八度') }}</button>
          <button class="et-btn" :title="t('升八度')" @click="octUp"><Icon name="plus" :size="14" />{{ t('升 1 个八度') }}</button>
        </div>
        <div class="adv-row">
          <span class="et-label">{{ t('音阶') }}</span>
          <select class="select-input" :value="scaleRoot" style="width:auto" :title="t('主音（自动 = 按曲目判断）')" @change="e => scaleRoot = Number(e.target.value)">
            <option :value="-1">{{ t('自动') }}</option>
            <option v-for="r in ROOT_OPTIONS" :key="r[0]" :value="r[0]">{{ r[1] }}</option>
          </select>
          <select class="select-input" v-model="scaleType" style="width:auto" :title="t('音阶类型')">
            <option v-for="sc in SCALE_TYPES" :key="sc[0]" :value="sc[0]">{{ t(sc[1]) }}</option>
          </select>
          <input v-if="scaleType === 'custom'" v-model="customDegText" class="text-input" style="width:110px"
                 :placeholder="t('音级 0,2,4,7,9')" :title="t('自定义音级（相对主音的半音，逗号分隔）')" :aria-label="t('自定义音级（相对主音的半音，逗号分隔）')" />
          <select class="select-input" v-model="scaleMode" style="width:auto" :title="t('调内编辑模式：高亮调内音 / 拖拽与新建只落在调内音')">
            <option v-for="m in SCALE_MODE_OPTIONS()" :key="m[0]" :value="m[0]">{{ m[1] }}</option>
          </select>
          <button class="et-btn" :title="t('按曲目分析结果自动设调')" @click="scaleFromAnalysis"><Icon name="zap" :size="14" />{{ t('按分析设调') }}</button>
        </div>
        <div class="adv-row">
          <span class="et-label">{{ t('和弦') }}</span>
          <button class="et-btn" data-guide="edit-chord-analyze" :title="t('分析逐小节和弦并显示和弦轨（约束模式下与音阶一起决定调内音）')" @click="analyzeChordTrack"><Icon name="music" :size="14" />{{ t('分析和弦') }}</button>
          <button class="et-btn" :title="t('选中与当前音符同时发声的音符')" @click="selectChordBatch"><Icon name="music" :size="14" />{{ t('和弦批量') }}</button>
          <span class="et-sep"></span>
          <span class="et-label">BPM</span>
          <input v-model.number="bpmInput" class="num-input" type="number" min="20" max="400" step="1" style="width:62px" />
          <button class="et-btn" :title="t('应用为歌曲速度（改写 tempo 事件）')" @click="applyBpm"><Icon name="zap" :size="14" />{{ t('应用') }}</button>
        </div>
        <div class="adv-row">
          <span class="et-label">{{ t('生成') }}</span>
          <button class="et-btn" :title="t('基于当前旋律/和弦自动生成 贝斯+分解和弦+铺底')" @click="addAccompaniment"><Icon name="spark" :size="14" />{{ t('智能伴奏') }}</button>
          <button class="et-btn" :title="t('智能量化：网格 + Groove 模板')" @click="openSmartQuantize"><Icon name="quantize" :size="14" />{{ t('智能量化') }}</button>
        </div>
        <div class="adv-row">
          <span class="et-label">{{ t('批处理') }}</span>
          <button class="et-btn" :title="t('逻辑编辑器：批量规则处理音符')" @click="openLogicEditor"><Icon name="edit" :size="14" />{{ t('逻辑') }}</button>
          <button class="et-btn" :title="t('宏面板：一键执行常用批量处理')" @click="openMacroPanel"><Icon name="zap" :size="14" />{{ t('宏') }}</button>
          <button class="et-btn" :title="t('Key Switch 映射配置')" @click="openKSMap"><Icon name="kbd" :size="14" />{{ t('键位') }}</button>
          <button class="et-btn" :title="t('撤销历史')" @click="openHistory"><Icon name="clock" :size="14" />{{ t('历史') }}</button>
        </div>
        <div class="adv-row">
          <span class="et-label">{{ t('CC 泳道') }}</span>
          <select class="select-input" v-model="ccNumber" :aria-label="t('CC 泳道')" style="width:auto;max-width:130px">
            <option v-for="c in CC_OPTIONS" :key="c[0]" :value="c[0]">{{ c[1] }}</option>
          </select>
          <button class="et-btn" data-guide="edit-cc-toggle" :class="{ active: ccEnabled }" :title="t('切换 CC 自动化泳道')" @click="ccEnabled = !ccEnabled"><Icon name="cclane" :size="14" />{{ ccEnabled ? t('关闭泳道') : t('显示泳道') }}</button>
          <select v-model="ccMode" class="select-input" style="width:auto" :title="t('CC 绘制方式')">
            <option value="free">{{ t('手绘') }}</option><option value="line">{{ t('直线') }}</option><option value="curve">{{ t('曲线') }}</option>
          </select>
          <button class="et-btn" :title="t('MIDI 事件')" @click="openCCList"><Icon name="list" :size="14" />{{ t('MIDI 事件') }}</button>
          <button class="et-btn" :class="{ active: cc2Enabled }" :title="t('切换第二条 CC 泳道')" @click="cc2Enabled = !cc2Enabled"><Icon name="cclane" :size="14" />CC2</button>
          <select v-model="cc2Number" class="select-input" :aria-label="t('切换第二条 CC 泳道')" style="width:auto">
            <option v-for="c in CC_OPTIONS" :key="c[0]" :value="c[0]">{{ c[1] }}</option>
          </select>
        </div>
        <div class="adv-row">
          <span class="et-label">{{ t('踏板与循环') }}</span>
          <button class="et-btn" :title="t('在选区/整轨起止处添加延音踏板（CC64）')" @click="addPedal"><Icon name="cclane" :size="14" />+ {{ t('踏板') }}</button>
          <button class="et-btn" :title="t('删除选区/整轨内的踏板事件')" @click="delPedal"><Icon name="cclane" :size="14" />- {{ t('踏板') }}</button>
          <button class="et-btn" data-guide="edit-loop-set" :class="{ active: state.loop }" :title="t('将选区设为循环')" @click="setLoopFromSel"><Icon name="loop" :size="14" />{{ t('选区循环') }}</button>
          <button class="et-btn" data-guide="edit-loop-clear" :title="t('清除循环')" @click="clearLoopSel"><Icon name="minus" :size="14" />{{ t('清循环') }}</button>
        </div>
        <div class="adv-row">
          <span class="et-label">{{ t('歌词与音频') }}</span>
          <button class="et-btn" :title="t('为选中的音符添加歌词')" @click="openLyricEditor"><Icon name="lyrics" :size="14" />{{ t('添加歌词') }}</button>
          <button class="et-btn" :title="t('载入原音频，在卷帘底部显示波形与起音')" @click="loadAudio"><Icon name="import" :size="14" />{{ t('载入') }}</button>
          <button class="et-btn" :title="t('选区/整轨音符吸附到最近的波形起音（±80ms）')" @click="snapAudio"><Icon name="target" :size="14" />{{ t('吸附起音') }}</button>
          <button class="et-btn" :class="{ active: audioSyncOn }" :title="t('播放 MIDI 时同步试听原音频')" @click="toggleAudioSync"><Icon name="play" :size="14" />{{ t('试听') }}</button>
          <button class="et-btn" :title="t('嵌入视频轨道（影视配乐对齐）')" @click="loadVideo"><Icon name="video" :size="14" />{{ t('视频') }}</button>
          <button v-if="videoUrl" class="et-btn" :title="t('移除视频轨道')" @click="removeVideo"><Icon name="trash" :size="14" />{{ t('移除视频') }}</button>
          <span v-if="videoUrl" class="et-label" :title="t('视频偏移（秒）：正数=视频比音乐晚开始')">{{ t('视频偏移') }}</span>
          <input v-if="videoUrl" type="number" v-model.number="videoOffsetSec" step="0.04" class="num-input rec-num" style="width:76px"
                 data-guide="edit-video-offset" :title="t('视频偏移（秒）：正数=视频比音乐晚开始')" />
        </div>
        <div class="adv-row">
          <span class="et-label">{{ t('速度轨') }}</span>
          <button class="et-btn" :class="{ active: tempoLane }" :title="t('速度轨：逐点设置速度，播放与导出都按它走')" @click="tempoLane = !tempoLane"><Icon name="clock" :size="14" />{{ tempoLane ? t('隐藏速度轨') : t('显示速度轨') }}</button>
          <button class="et-btn" :title="t('在播放头处插入速度点')" @click="addTempoPoint"><Icon name="plus" :size="14" />{{ t('加点') }}</button>
        </div>
        <div class="adv-row">
          <span class="et-label">{{ t('演奏法') }}</span>
          <button class="et-btn" :class="{ active: artLane }" :title="t('技法条：按小节显示/切换演奏法（Key Switch）')" @click="artLane = !artLane"><Icon name="kbd" :size="14" />{{ artLane ? t('隐藏技法条') : t('技法条') }}</button>
          <button class="et-btn" :title="t('演奏法映射表（Key Switch 键位 ↔ 技法名）')" @click="openKSMap"><Icon name="list" :size="14" />{{ t('映射表') }}</button>
          <button class="et-btn" :title="t('在选区起点（没有选区则用播放头）插入技法切换')" @click="addArticulationHere"><Icon name="plus" :size="14" />{{ t('插入技法') }}</button>
        </div>
        <div class="adv-row">
          <span class="et-label">{{ t('帮助') }}</span>
          <button class="et-btn" :title="t('编辑功能介绍')" @click="helpOpen = true"><Icon name="info" :size="14" />{{ t('说明') }}</button>
        </div>
      </div>
      </Transition>
      </div>

      <!-- Selection alone must not move the canvas under the pointer. -->
      <div v-if="(sel.count && selectionTools) || recording" class="card ed-taskbar" role="group" :aria-label="t('操作')">
        <template v-if="sel.count">
          <span class="tb-badge" data-guide="sel-badge">{{ t('已选 ') }}{{ sel.count }}</span>
          <span class="et-label">{{ t('移调') }}</span>
          <button class="et-btn" data-guide="sel-transpose-down" :title="t('降半音')" @click="trDown">-1</button>
          <button class="et-btn" data-guide="sel-transpose-up" :title="t('升半音')" @click="trUp">+1</button>
          <button class="et-btn" data-guide="sel-oct-down" :title="t('降八度')" @click="octDown">-12</button>
          <button class="et-btn" data-guide="sel-oct-up" :title="t('升八度')" @click="octUp">+12</button>
          <span class="et-sep"></span>
          <span class="et-label">{{ t('力度') }}</span>
          <button class="et-btn" data-guide="sel-vel-down" :title="t('选区力度渐弱')" @click="velDown">-3</button>
          <button class="et-btn" data-guide="sel-vel-up" :title="t('选区力度渐强')" @click="velUp">+3</button>
          <button class="et-btn" :title="t('选区力度 -20')" @click="ctxVel(-20)">-20</button>
          <span class="et-sep"></span>
          <button class="et-btn" data-guide="sel-quantize" :title="t('量化到吸附网格')" @click="quantize"><Icon name="quantize" :size="13" />{{ t('量化') }}</button>
          <button class="et-btn" :title="t('参数化工具：拖动即预览，回车应用')" @click="openMidiTools"><Icon name="sliders" :size="13" />{{ t('参数工具') }}</button>
          <button class="et-btn" :title="t('列表编辑器：精确修改数值')" @click="openList"><Icon name="list" :size="13" />{{ t('列表') }}</button>
          <button class="et-btn" :title="t('复制')" @click="copy"><Icon name="copy" :size="13" />{{ t('复制') }}</button>
          <button class="et-btn" :title="t('克隆选区到其后')" @click="dup"><Icon name="plus" :size="13" />{{ t('克隆') }}</button>
          <button class="et-btn" :class="{ active: selMutedNow === true }" :title="t('静音 / 取消静音')" @click="editor?.setSelMuted(!selMutedNow)"><Icon name="minus" :size="13" />{{ selMutedNow ? t('取消静音') : t('静音') }}</button>
          <button class="et-btn danger" data-guide="sel-delete" :title="t('删除 Del')" @click="del"><Icon name="trash" :size="13" />{{ t('删除') }}</button>
          <span class="st-grow"></span>
          <button class="et-btn" data-guide="sel-cancel" :title="t('取消选择')" @click="editor?.selectNone(); refreshSel()">{{ t('取消选择') }}</button>
        </template>
        <span class="tb-hint" v-if="recording">{{ t('宏录制中 · 已捕获 ') }}{{ recordLines.length }}{{ t(' 条') }}</span>
      </div>

      <!-- The inspector opens on the right so the roll keeps its origin. -->
      <div class="ed-main" :style="mainStyle" :class="{ 'insp-off': !inspOpen }">
        <aside class="ed-insp" v-show="inspOpen" :class="{ 'ed-insp-in': inspOpen }">
          <!-- 分页（M1）：三块面板原先竖着堆，窄屏要滚三屏才找到「网格与显示」 -->
          <div class="insp-tabs" v-slide-tabs>
            <button v-for="tb in INSP_TABS" :key="tb[0]" class="insp-tab" :class="{ on: inspTab === tb[0] }"
                    :title="t(tb[1])" @click="inspTab = tb[0]"><Icon :name="tb[2]" :size="12" />{{ t(tb[1]) }}</button>
          </div>
          <div v-if="inspTab === 'note'" class="insp-pane">
          <div class="insp-sec">
            <div class="insp-h"><Icon name="cursor" :size="12" />{{ t('音符检查器') }}</div>
            <div class="insp-row"><span>{{ t('选中') }}</span><b>{{ sel.count }}</b></div>
            <div class="insp-row"><span>{{ t('音名') }}</span><b>{{ sel.name || '—' }}</b></div>
            <div class="insp-row"><span>{{ t('音高') }}</span><b>{{ sel.midi ?? '—' }}</b></div>
            <div class="insp-row"><span>{{ t('力度') }}</span><b>{{ sel.vel ?? '—' }}</b></div>
            <div class="insp-row"><span>{{ t('MPE 弯音') }}</span>
              <input type="number" class="num-input" :value="sel.bend ?? 0" step="0.1" min="-12" max="12" :disabled="!sel.count"
                     @change="e => editor?.setSelBend(+e.target.value)" /></div>
            <NumSlider defer :default-value="80" :aria-label="t('力度')" :model-value="sel.vel ?? 80" @update:model-value="v => { editor?.setSelVel(+v) }" :min="1" :max="127" :disabled="!sel.vel" range-class="insp-range" data-guide="velocity-slider" :input-width="56" no-input />
            <div class="insp-row"><span>{{ t('起点') }}</span>
              <input type="number" class="num-input" :value="sel.start ?? 0" step="1" min="0" :disabled="!sel.start"
                     @change="e => editor?.setSelStart(+e.target.value)" /></div>
            <div class="insp-row"><span>{{ t('长度') }}</span>
              <input type="number" class="num-input" :value="sel.len ?? 0" step="1" min="1" :disabled="!sel.len"
                     @change="e => editor?.setSelLen(+e.target.value)" /></div>
            <div class="insp-btns">
              <button class="btn sm" :class="{ primary: selMutedNow === true }" :disabled="!sel.count" @click="editor?.setSelMuted(true)">{{ t('静音') }}</button>
              <button class="btn sm" :class="{ primary: selMutedNow === false }" :disabled="!sel.count" @click="editor?.setSelMuted(false)">{{ t('取消静音') }}</button>
            </div>
          </div>
          </div>

          <div v-if="inspTab === 'track'" class="insp-pane">
          <div class="insp-sec">
            <div class="insp-h"><Icon name="music" :size="12" />{{ t('轨道') }}</div>
            <select class="select-input" v-model="trackIndex" style="width:100%">
              <option v-for="{ tr, i } in visibleTracks" :key="i" :value="i">{{ tr.name }}{{ t('（') }}{{ state.tracks[i]?.noteCount ?? tr.notes.length }}{{ t('）') }}</option>
            </select>
            <div v-if="song.studioId" class="insp-btns">
              <button class="btn sm" :disabled="trackIndex===0" @click="editTrackOrder('up')">{{ t('上移') }}</button>
              <button class="btn sm" :disabled="trackIndex>=song.tracks.length-1" @click="editTrackOrder('down')">{{ t('下移') }}</button>
              <button class="btn sm" :disabled="song.tracks.length>=256" @click="editTrackOrder('copy')">{{ t('复制轨道') }}</button>
              <button class="btn sm danger" :disabled="song.tracks.length<2" @click="editTrackOrder('remove')">{{ t('删除轨道') }}</button>
            </div>
            <div class="track-edit-row">
              <span class="track-swatch" :style="{ background: currentTrackColor }" :title="t('轨道颜色')"></span>
              <input class="track-name-input" :value="curTrackInfo?.name || ''" maxlength="64" :placeholder="t('轨道名称')" @change="renameTrack" data-guide="edit-track-name" />
              <button class="color-btn" :class="{ on: trackColorOpen }" :title="t('修改轨道显示颜色')" data-guide="edit-track-color" @click="trackColorOpen = !trackColorOpen">▾</button>
            </div>
            <div v-if="trackColorOpen" class="track-color-pop">
              <button v-for="c in TRACK_COLOR_PRESETS" :key="c" class="track-color-chip" :style="{ background: c }" :title="c" @click="applyTrackColor(c)"></button>
              <button class="track-color-reset" @click="applyTrackColor('')">{{ t('自动') }}</button>
            </div>
            <div class="insp-row"><span>{{ t('通道') }}</span><b>{{ (curTrackInfo?.ch ?? 0) + 1 }}</b></div>
            <div class="insp-row"><span>{{ t('音色') }}</span><b>{{ String(timbre).padStart(3, '0') }}</b></div>
            <select v-model.number="timbre" class="select-input" style="width:100%" @change="timbreChange">
              <option v-for="it in GM_INSTRUMENTS" :key="it.program" :value="it.program">{{ it.program }} {{ gmDisplayName(it.program) }}</option>
            </select>
            <div class="insp-h" style="margin-top:6px">
              <Icon name="layers" :size="12" />{{ t('跨轨编辑') }}
              <span class="muted small">{{ editTrackCount }}{{ t(' 轨') }}</span>
              <button v-if="multiEditOn" class="link-btn" style="margin-left:auto" @click="clearEditTracks">{{ t('清除') }}</button>
            </div>
            <div class="et-list">
              <label v-for="{ tr, i } in visibleTracks" :key="i" class="et-item" :class="{ cur: i === trackIndex }">
                <input type="checkbox" :checked="i === trackIndex || editTracks.includes(i)" :disabled="i === trackIndex"
                       @change="toggleEditTrack(i)" />
                <span class="et-swatch" :style="{ background: trackColorOf(tr, i, { total: song?.tracks.length || 1, seed: song?.name || '' }) }"></span>
                <span class="et-name">{{ tr.name }}</span>
                <span class="muted small">{{ tr.notes.length }}</span>
              </label>
            </div>
            <div class="insp-btns">
              <button class="btn sm" :class="{ primary: timbreFavs.has(Number(timbre)) }" :title="t('收藏/取消收藏当前音色')" @click="toggleTimbreFav">♡ {{ t('收藏') }}</button>
              <button class="btn sm" :title="t('把当前音色应用到全部非鼓轨')" @click="timbreAll">{{ t('全部') }}</button>
              <button class="btn sm" :title="t('按轨道音域/密度/名称智能选择音色')" @click="smartTimbre">{{ t('智能') }}</button>
            </div>
          </div>
          </div>

          <div v-if="inspTab === 'view'" class="insp-pane">
          <div class="insp-sec">
            <div class="insp-h"><Icon name="quantize" :size="12" />{{ t('网格与显示') }}</div>
            <div class="insp-row"><span>{{ t('吸附') }}</span>
              <select class="select-input" v-model="snapRatio" :disabled="frameSnapOn">
                <option v-for="s in SNAPS" :key="s[0]" :value="s[0]">{{ s[1] }}</option>
              </select></div>
            <!-- P1-6 影视：帧吸附优先于拍吸附（23.976/24/25/29.97/30） -->
            <div class="insp-row" data-guide="edit-framesnap"><span>{{ t('帧吸附') }}</span>
              <input type="checkbox" v-model="frameSnapOn" /></div>
            <div class="insp-row" v-if="frameSnapOn"><span>{{ t('帧率') }}</span>
              <select class="select-input" v-model.number="videoFps">
                <option v-for="p in FPS_PRESETS" :key="p.fps" :value="p.fps">{{ p.label }}</option>
              </select></div>
            <!-- P1-12 任务模板：一键把吸附/着色/CC 切到某类工作流 -->
            <div class="insp-row"><span>{{ t('任务模板') }}</span>
              <div class="tpl-chips">
                <button v-for="tp in taskTemplates" :key="tp.id" class="tpl-chip" :title="t(tp.desc)"
                        :data-guide="'tpl-' + tp.id" @click="applyTaskTemplate(tp.id)">{{ t(tp.label) }}</button>
              </div>
            </div>
            <div class="insp-row"><span>{{ t('着色') }}</span>
              <select class="select-input" v-model="colorMode" :title="t('音符着色方案')">
                <option v-for="c in COLOR_MODES()" :key="c[0]" :value="c[0]">{{ c[1] }}</option>
              </select></div>
            <div class="insp-row"><span>{{ t('默认力度') }}</span>
              <input class="num-input" type="number" min="1" max="127" step="1" v-model.number="defaultVelocity" :title="t('画笔新建音符时使用的力度')" /></div>
          </div>
          </div>
        </aside>

        <div v-show="inspOpen" class="ed-split" role="separator" tabindex="0" aria-orientation="vertical"
             :title="t('拖动调整检查器宽度')" :aria-label="t('拖动调整检查器宽度')" :aria-valuemin="Math.min(150,inspectorMax)"
             :aria-valuemax="inspectorMax" :aria-valuenow="inspectorPreview ?? inspectorSize"
             @focus="inspectorMetrics($event.currentTarget)" @pointerdown="inspGrip.down"
             @keydown="inspectorKey" @dblclick="inspW=0"></div>

        <section class="ed-stage">
        <!-- 乐谱工具条：独一条横排（放在主工具条里会把工具栏撑到 256px 高，音符区只剩 187px）。
             时值按钮既改选中音符、也决定画笔插入的长度。 -->
        <Transition name="ed-pop">
        <div v-if="viewMode === 'score'" class="card ed-scorebar">
          <span class="et-label">{{ t('时值') }}</span>
          <button v-for="d in SCORE_DURS" :key="d.q" class="et-btn" :title="t('设为这个时值（改选中音符，也决定画笔插入的长度）')"
                  @click="pickScoreDur(d.q)">{{ t(d.label) }}</button>
          <button class="et-btn" :class="{ active: scoreDot }" :title="t('附点（时值 ×1.5）')" @click="toggleScoreDot">·</button>
          <span class="et-sep"></span>
          <span class="et-label">{{ t('谱号') }}</span>
          <button v-for="c in [['auto','自动'],['treble','高音'],['bass','低音']]" :key="c[0]" class="et-btn"
                  :class="{ active: scoreClefUi === c[0] }" @click="pickClef(c[0])">{{ t(c[1]) }}</button>
          <span class="et-sep"></span>
          <span class="muted small">{{ t('拖动音符改音高/位置；画笔工具在空白处点一下插音符') }}</span>
        </div>
        </Transition>
      <!-- P1-2 和弦轨：逐小节和弦，点击可手改 -->
      <Transition name="fade">
      <div v-if="chordOpen && chordBars.length" class="chord-lane">
        <span class="chord-lane-label">{{ t('和弦') }}</span>
        <div class="chord-cells">
          <button v-for="b in chordBars.slice(0, 128)" :key="b.bar" class="chord-cell" :class="{ manual: b.manual }"
                  :title="t('第 ') + b.bar + t(' 小节 · 点击修改和弦')" @click="editChordBar(b)">
            <em>{{ b.bar }}</em><b>{{ b.name }}</b>
          </button>
        </div>
        <span v-if="chordBars.length > 128" class="muted small">{{ t('仅显示前 128 小节') }}</span>
        <button class="btn sm ghost" @click="clearChordBars">{{ t('隐藏') }}</button>
      </div>
      </Transition>

      <!-- 识谱校对底图（M0 收尾，§6.4）：原谱页图半透明垫在网格下，边看边改 -->
      <div v-if="ulOpen" class="card ul-panel" data-guide="edit-underlay">
        <span class="art-lane-label">{{ t('谱面底图') }}</span>
        <button class="btn sm" @click="pickUnderlay"><Icon name="import" :size="12" />{{ t('选择图片…') }}</button>
        <label class="ul-f">{{ t('不透明度') }}
          <NumSlider :default-value="0.35" :aria-label="t('不透明度')" v-model="ulOpacity" :min="0.05" :max="0.9" :step="0.05" no-input />
          <em>{{ Math.round(ulOpacity * 100) }}%</em></label>
        <label class="ul-f">{{ t('宽度(拍)') }}
          <input class="num-input" type="number" min="1" max="512" step="1" v-model.number="ulBeats" style="width:64px" /></label>
        <label class="ul-f">{{ t('左右') }}
          <input class="num-input" type="number" step="2" v-model.number="ulDx" style="width:64px" /></label>
        <label class="ul-f">{{ t('上下') }}
          <input class="num-input" type="number" step="2" v-model.number="ulDy" style="width:64px" /></label>
        <span class="muted small">{{ ulEl ? t('拖动网格/缩放到与谱面重合，再对着改音符') : t('还没选图：选一张原谱页图当底图') }}</span>
        <span v-if="ulMsg" class="muted small bad">{{ ulMsg }}</span>
        <span class="sp" />
        <button class="btn sm ghost" :disabled="!ulEl" @click="clearUnderlay">{{ t('移除') }}</button>
        <button class="btn sm ghost" @click="ulOpen = false">{{ t('隐藏') }}</button>
      </div>

      <!-- 技法条（M5）：把低音区的 Key Switch 读成「技法段」，一眼看出每段在用什么演奏法 -->
      <div v-if="artLane" class="card art-lane">
        <span class="art-lane-label">{{ t('技法') }}</span>
        <div class="art-cells">
          <div v-for="(seg, i) in ksSegments" :key="i" class="art-cell">
            <em>{{ t('第 ') }}{{ tickBar(seg.start) }}{{ t(' 小节') }}</em>
            <select class="select-input" :value="seg.midi" :title="t('这一段用的演奏法（改的是 Key Switch 音符的音高）')"
                    @change="setSegArticulation(seg, $event)">
              <option v-for="k in (ksEmpty ? KS_KEYS : ksMappedKeys)" :key="k" :value="k">{{ ksName(k) }}</option>
            </select>
            <button class="icon-btn" :title="t('删除这次技法切换')" @click="delKsSeg(seg)"><Icon name="minus" :size="12" /></button>
          </div>
          <template v-if="!ksSegments.length">
            <span class="muted small">
              {{ ksEmpty
                ? t('演奏法映射表还是空的：先套用一套键位（Spitfire / VSL / EastWest），或到「映射表」里自定义。')
                : t('这一轨还没有技法切换：在下面选一个演奏法，点「插入技法」会在选区起点（或播放头）放一个 Key Switch 音符。') }}
            </span>
            <button v-if="ksEmpty" class="btn sm" @click="useDefaultKsMap"><Icon name="spark" :size="12" />{{ t('套用 Spitfire 映射') }}</button>
          </template>
        </div>
        <select v-model.number="newArtMidi" class="select-input" style="width:auto;flex:none" :title="t('要插入的演奏法')">
          <option v-for="k in (ksEmpty ? KS_KEYS : ksMappedKeys)" :key="k" :value="k">{{ ksName(k) }}</option>
        </select>
        <button class="btn sm" :title="t('在选区起点（没有选区则用播放头）插入技法切换')" @click="addArticulationHere">
          <Icon name="plus" :size="12" />{{ t('插入技法') }}</button>
        <button class="btn sm ghost" :title="t('演奏法映射表（Key Switch 键位 ↔ 技法名）')" @click="openKSMap"><Icon name="kbd" :size="12" />{{ t('映射表') }}</button>
        <button class="btn sm ghost" @click="artLane = false">{{ t('隐藏') }}</button>
      </div>

      <!-- 速度轨（M5）：逐点速度，播放与导出都按 tempoMap 走 -->
      <div v-if="tempoLane" class="card art-lane">
        <span class="art-lane-label">{{ t('速度') }}</span>
        <div class="art-cells">
          <div v-for="(p, i) in tempoPoints" :key="i" class="art-cell">
            <em>{{ t('第 ') }}{{ tickBar(p.tick) }}{{ t(' 小节') }}</em>
            <input class="num-input" type="number" min="20" max="400" step="1" :value="p.bpm"
                   style="width:62px" :title="t('这一段的速度（BPM）')" @change="setTempoPoint(i, $event)" />
            <button class="icon-btn" :title="t('删除这个速度点')" @click="delTempoPoint(i)"><Icon name="minus" :size="12" /></button>
          </div>
        </div>
        <button class="btn sm" :title="t('在播放头处插入速度点（沿用当前速度）')" @click="addTempoPoint"><Icon name="plus" :size="12" />{{ t('在播放头加点') }}</button>
        <button class="btn sm ghost" :title="t('清空所有速度点，回到单一速度')" @click="resetTempo">{{ t('清空') }}</button>
        <button class="btn sm ghost" @click="tempoLane = false">{{ t('隐藏') }}</button>
      </div>

      <!-- 钢琴卷帘（用 v-show 保活：切到鼓组再切回不会丢撤销历史与视图位置） -->
      <div v-show="viewMode !== 'drum'" class="ed-wrap-rel" :class="{ 'ed-flash': viewFlash }">
        <EditorCanvas ref="editor" :tool="activeTool" :locked="rollLocked" :snap-ratio="snapRatio" :frame-snap="frameSnapOn ? { fps: videoFps } : null" :track-index="trackIndex"
                      :view="viewMode === 'score' ? 'score' : 'piano'"
                      :follow-play="followPlay"
                      :cc-enabled="ccEnabled && viewMode === 'piano'" :cc-number="ccNumber"
                      :scale-spec="scaleSpec" :scale-mode="scaleMode" :chord-track="chordSpec" :ks-map="ksMap" :audio="audioData"
                      :cc2-enabled="cc2Enabled" :cc2-number="cc2Number" :cc-mode="ccMode"
                      :default-velocity="defaultVelocity" :color-mode="colorMode"
                      @select="refreshSel" @modify="onModified" @zoom="onZoom" @ctxmenu="openCtxMenu" @hover="onHover" @step="onStep"
                      :step-on="stepOn" :step-ticks="stepTicks" :edit-tracks="editTracks"
                      :underlay="underlayProp" />
        <video ref="videoEl" v-if="videoUrl" :src="videoUrl" controls playsinline class="ed-video-overlay"></video>
        <!-- 悬停工具条（M3）：压到音符上就地出现，鼠标移到条上不消失 -->
        <div v-if="hoverInfo && !midiToolOpen" class="hv-bar" :style="hoverBarStyle"
             @pointerenter="cancelHoverHide" @pointerleave="scheduleHoverHide">
          <span class="hv-name">{{ hoverInfo.name }}</span>
          <span v-if="artLane && hoverInfo.tick != null && artAt(hoverInfo.tick)" class="hv-art" :title="t('这一段的演奏法')">{{ artAt(hoverInfo.tick) }}</span>
          <span class="hv-vel" :title="t('力度')">v{{ hoverInfo.vel }}</span>
          <button class="hv-btn" :title="t('力度 -5')" @click="hoverAct('velDown')">−</button>
          <button class="hv-btn" :title="t('力度 +5')" @click="hoverAct('velUp')">+</button>
          <span class="hv-sep"></span>
          <button class="hv-btn" :title="t('时值减半')" @click="hoverAct('half')">½</button>
          <button class="hv-btn" :title="t('时值加倍')" @click="hoverAct('double')">×2</button>
          <span class="hv-sep"></span>
          <button class="hv-btn" :class="{ on: hoverInfo.muted }" :title="t('静音 / 取消静音')" @click="hoverAct('mute')">{{ t('静音') }}</button>
          <button class="hv-btn" :title="t('更多参数工具')" @click="hoverMore"><Icon name="sliders" :size="12" /></button>
          <button class="hv-btn danger" :title="t('删除 Del')" @click="hoverAct('del')"><Icon name="trash" :size="12" /></button>
          <span v-if="hoverInfo.count > 1" class="hv-multi">{{ t('作用于 ') }}{{ hoverInfo.count }}{{ t(' 个选中音符') }}</span>
        </div>
      </div>

      <!-- 鼓组网格（打击乐专用视图） -->
      <div v-show="viewMode === 'drum'" class="ed-wrap-rel ed-drum" :class="{ 'ed-flash': viewFlash }">
        <div v-if="drumTracks.length" class="ed-drum-bar">
          <select class="select-input" v-model="drumTrack" :aria-label="t('鼓组轨')">
            <option v-for="d in drumTracks" :key="d.i" :value="d.i">{{ d.t.name || t('鼓组轨') }} · {{ d.t.notes.length }}</option>
          </select>
          <button class="ib" :disabled="!drumLayout.current" :aria-label="t('上一页')" @click="drumPage = drumLayout.current - 1"><Icon name="prev" :size="14"/></button>
          <span class="et-label">{{ drumLayout.current + 1 }} / {{ drumLayout.pages }}</span>
          <button class="ib" :disabled="drumLayout.current + 1 >= drumLayout.pages" :aria-label="t('下一页')" @click="drumPage = drumLayout.current + 1"><Icon name="next" :size="14"/></button>
          <select class="select-input drum-snap" v-model.number="drumDivision" :aria-label="t('量化网格')">
            <option v-for="d in [4,8,16,32]" :key="d" :value="d">1/{{ d }}</option>
          </select>
          <button class="btn sm" :title="t('逐音改名：GM 名字只是默认值，鼓机映射不一样时改这里（本地保存）')" @click="openDrumNames">
            <Icon name="edit" :size="12" />{{ t('鼓组命名') }}</button>
          <button class="btn sm danger" style="margin-left:auto" @click="drumClear">{{ t('清除当前轨道鼓点') }}</button>
        </div>
        <div v-if="drumTracks.length" class="drum-scroll">
          <div class="drum-grid" :style="{ minWidth:(148 + Math.min(3600, drumLayout.cells.length * 16)) + 'px' }">
            <div class="drum-corner">{{ t('鼓组') }}</div>
            <div class="drum-bars">
              <span v-for="bar in drumLayout.bars" :key="bar.index" :style="{flex:bar.columns}">
                {{ bar.index + 1 }} <small>{{ bar.meter }}</small>
              </span>
            </div>
            <div class="drum-keys">
              <div v-for="key in DRUM_PITCHES" :key="key" :title="drumName(key)"><small>{{ key }}</small>{{ drumName(key) }}</div>
            </div>
            <canvas ref="drumCv" class="drum-canvas" :title="t('点击格子添加 / 删除鼓点')" @click="drumClick"></canvas>
          </div>
        </div>
        <div v-else class="drum-empty">
          <button class="btn primary" @click="addMidiTrack(true)"><Icon name="plus" :size="14"/>{{ t('鼓组轨') }}</button>
        </div>
      </div>

        </section>
      </div>

      <div class="ed-status">
        <EditPositionReadout :song="song" :video-fps="videoFps" />
        <span class="st-i">BPM <b>{{ bpmText }}</b></span>
        <button class="st-btn st-selection" :disabled="!sel.count" :class="{ on: selectionTools }"
                :aria-expanded="selectionTools" :title="t('选中音符') + ' · ' + t('操作')" @click="selectionTools = !selectionTools">
          <Icon name="cursor" :size="12" />{{ t('选中') }} <b>{{ sel.count }}</b>
          <Icon v-if="sel.count" name="chevron" :size="12" :style="{ transform: selectionTools ? '' : 'rotate(180deg)' }" />
        </button>
        <button v-if="multiEditOn" class="st-btn on" :title="t('跨轨编辑：这些轨的音符一起选中、一起处理')"
                @click="openInspectorTab('track')">{{ t('跨轨') }} <b>{{ editTrackCount }}</b></button>
        <div v-show="viewMode !== 'drum'" class="ed-nav">
          <canvas ref="miniEl" class="ed-mini" data-guide="edit-minimap" @click="miniClick"></canvas>
          <div class="ed-zoom">
            <button class="icon-btn" :title="t('缩小')" @click="editor?.zoomBy(0.85)"><Icon name="minus" :size="13" /></button>
            <span class="ez-pct">{{ zoomPct }}%</span>
            <button class="icon-btn" :title="t('放大')" @click="editor?.zoomBy(1.18)"><Icon name="plus" :size="13" /></button>
            <button class="st-btn" @click="editor?.fit()"><Icon name="expand" :size="13" />{{ t('适应') }}</button>
          </div>
        </div>
        <button class="st-btn" :title="t('快捷键一览（?）')" @click="shortcutsOpen = true">?</button>
      </div>
    </template>

    </div>
    <section v-if="lyricsMode !== 'idle'" v-show="lyricsOpen" class="ed-lyrics" :class="{ expanded: lyricsExpanded }"
             :style="{ height: lyricsExpanded ? 'auto' : laneHeight + LYRICS_GRIP + 'px' }" :aria-label="t('歌词')">
      <div v-show="!lyricsExpanded" class="ed-lyrics-grip" :class="{ dragging: resizingLyrics }" role="separator"
           tabindex="0" aria-orientation="horizontal" :aria-label="t('歌词轨高度')" :title="t('拖动调整歌词轨高度，双击还原')"
           :aria-valuemin="LYRICS_MIN" :aria-valuemax="maxLyricsHeight" :aria-valuenow="laneHeight"
           :style="{ height: LYRICS_GRIP + 'px' }"
           @pointerdown="lyricsGrip.down"
           @dblclick="saveLyricsHeight(LYRICS_MIN)" @keydown="lyricsResizeKey"></div>
      <LyricsLane ref="lyricsLane" :slim="lyricsSlim" :expanded="lyricsExpanded" :active="lyricsActive"
                  @history="(owner, changed) => editor?.recordLyrics(owner,changed)"
                  @enlarge="enlargeLyrics" @expand="lyricsMode = lyricsExpanded ? 'lane' : 'expanded'" @close="closeLyrics" />
    </section>

    <!-- 参数化 MIDI 工具（M2）：拖动即预览 / Esc 还原 / 回车应用 -->
    <MidiToolPanel :open="midiToolOpen" :editor="editor" :ctx="toolCtx" :sel-count="sel.count"
                   :initial-tool="midiToolPreset" @close="onToolPanelClose" />

    <!-- 命令面板（M3，Ctrl+Shift+P） -->
    <CommandPalette :open="palOpen" :commands="commands" @close="palOpen = false" />

    <!-- 快捷键一览（M1）：以前只藏在按钮 title 里，等于没有 -->
    <Transition name="ov">
    <div v-if="shortcutsOpen" class="ed-modal-mask" v-focus-trap role="dialog" aria-modal="true"
         :aria-label="t('快捷键一览')" @click.self="shortcutsOpen = false" @keydown.esc="shortcutsOpen = false">
      <div class="ed-modal ed-keys">
        <div class="ed-modal-head">
          <b>{{ t('快捷键一览') }}</b><span class="muted small">{{ t('编辑工作台 · 按 ? 或 F1 开关 · Esc 关闭') }}</span>
          <button class="icon-btn" style="margin-left:auto" @click="shortcutsOpen = false"><Icon name="minus" :size="14" /></button>
        </div>
        <div class="keys-grid">
          <div v-for="g in SHORTCUT_GROUPS" :key="g.name" class="keys-sec">
            <div class="keys-h">{{ t(g.name) }}</div>
            <div v-for="k in g.rows" :key="k[0]" class="keys-row"><kbd>{{ k[0] }}</kbd><span>{{ t(k[1]) }}</span></div>
          </div>
        </div>
        <div class="ed-modal-foot">
          <span class="muted small" style="margin-right:auto">{{ t('菜单') }} → {{ t('视图') }} · {{ t('工作区预设：编曲 / 调教 / 校对 / 混音') }}</span>
          <button class="btn sm primary" @click="shortcutsOpen = false">{{ t('知道了') }}</button>
        </div>
      </div>
    </div>
    </Transition>

    <!-- 力度曲线弹窗 -->
    <Transition name="ov">
    <div v-if="vcOpen" class="ed-modal-mask" v-focus-trap role="dialog" aria-modal="true"
         :aria-label="t('力度曲线')" @click.self="vcOpen = false" @keydown="curveKeys" @keydown.esc.stop.prevent="vcOpen = false">
      <div class="ed-modal">
        <div class="ed-modal-head">
          <b>{{ t('力度曲线') }}</b><span class="muted small">{{ t('在画布上拖拽绘制力度包络，应用到选区 ') }}{{ vcVals.length }}{{ t(' 个音符') }}</span>
          <button class="icon-btn" style="margin-left:auto" :aria-label="t('关闭')" @click="vcOpen = false"><Icon name="minus" :size="14" /></button>
        </div>
        <canvas ref="vcCanvas" class="vc-canvas" role="img" :aria-label="t('力度曲线')" style="height:160px"
                @pointerdown="curveGrip.down"></canvas>
        <div class="vc-inputs">
          <label>{{ t('音符') }} <input type="number" class="num-input" min="1" :max="vcVals.length"
            :value="vcIndex+1" @change="editCurvePoint($event,true)" /></label>
          <label>{{ t('力度') }} <input type="number" class="num-input" min="1" max="127"
            :value="vcVals[vcIndex]" @change="editCurvePoint($event,false)" /></label>
          <button class="btn sm" :disabled="!curvePast.length" @click="undoCurve()">{{ t('撤销') }}</button>
          <button class="btn sm" :disabled="!curveFuture.length" @click="undoCurve(true)">{{ t('重做') }}</button>
        </div>
        <div class="ed-modal-foot">
          <button class="btn sm" @click="vcOpen = false">{{ t('取消') }}</button>
          <button class="btn sm primary" @click="applyVelCurve">{{ t('应用曲线') }}</button>
        </div>
      </div>
    </div>
    </Transition>

    <!-- 鼓组命名（M4）：GM 名字只是默认值 -->
    <Transition name="ov">
    <div v-if="drumNameOpen" class="ed-modal-mask" v-focus-trap role="dialog" aria-modal="true"
         :aria-label="t('鼓组命名')" @click.self="drumNameOpen = false" @keydown.esc="drumNameOpen = false">
      <div class="ed-modal">
        <div class="ed-modal-head">
          <b>{{ t('鼓组命名') }}</b><span class="muted small">{{ t('留空则用 GM 默认名；只保存在本机') }}</span>
          <button class="icon-btn" style="margin-left:auto" @click="drumNameOpen = false"><Icon name="minus" :size="14" /></button>
        </div>
        <div class="drum-name-grid">
          <label v-for="p in DRUM_PITCHES" :key="p" class="drum-name-row">
            <span class="drum-name-p">{{ p }}</span>
            <input class="text-input" v-model="drumNameDraft[p]" :placeholder="DRUM_NAMES[p] || String(p)" />
          </label>
        </div>
        <div class="ed-modal-foot">
          <button class="btn sm" @click="resetDrumNames">{{ t('恢复默认') }}</button>
          <button class="btn sm" @click="drumNameOpen = false">{{ t('取消') }}</button>
          <button class="btn sm primary" @click="saveDrumNames">{{ t('保存') }}</button>
        </div>
      </div>
    </div>
    </Transition>

    <!-- 列表编辑器弹窗 -->
    <Transition name="ov">
    <div v-if="listOpen" class="ed-modal-mask" v-focus-trap role="dialog" aria-modal="true"
         :aria-label="t('列表编辑器')" @click.self="cancelList" @keydown.esc="cancelList">
      <div class="ed-modal" @keydown.esc.stop="cancelList" @keydown.enter.stop="applyList">
        <div class="ed-modal-head">
          <b>{{ t('列表编辑器') }}</b><span class="muted small">{{ t('精确修改选中 ') }}{{ listDraft.length }}{{ t(' 个音符（单位：tick）· 改动即时生效，回车应用，Esc 还原') }}</span>
          <button class="icon-btn" style="margin-left:auto" :title="t('取消并还原')" @click="cancelList"><Icon name="minus" :size="14" /></button>
        </div>
        <div class="ed-list-scroll">
          <table class="ed-list-table">
            <thead><tr><th>#</th><th>{{ t('起点') }}</th><th>{{ t('终点') }}</th><th>{{ t('音高') }}</th><th>{{ t('力度') }}</th><th>{{ t('时长') }}</th></tr></thead>
            <tbody>
              <tr v-for="(r, i) in listDraft" :key="i">
                <td>{{ i + 1 }}</td>
                <td><input type="number" class="num-input" v-model.number="r.start" step="1" min="0" @input="applyListDraft" /></td>
                <td><input type="number" class="num-input" v-model.number="r.end" step="1" min="1" @input="applyListDraft" /></td>
                <td><input type="number" class="num-input" v-model.number="r.midi" step="1" min="0" max="127" @input="applyListDraft" /></td>
                <td><input type="number" class="num-input" v-model.number="r.vel" step="1" min="1" max="127" @input="applyListDraft" /></td>
                <td class="muted small">{{ r.end - r.start }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="ed-modal-foot">
          <button class="btn sm" @click="cancelList">{{ t('取消并还原') }}</button>
          <button class="btn sm primary" @click="applyList">{{ t('应用（回车）') }}</button>
        </div>
      </div>
    </div>
    </Transition>
    <!-- 智能量化弹窗 -->
    <Transition name="ov">
    <div v-if="sqOpen" class="ed-modal-mask" v-focus-trap role="dialog" aria-modal="true"
         :aria-label="t('智能量化')" @click.self="sqOpen = false" @keydown.esc="sqOpen = false">
      <div class="ed-modal">
        <div class="ed-modal-head"><b>{{ t('智能量化') }}</b><span class="muted small">{{ t('网格 + Groove 模板') }}</span><button class="icon-btn" style="margin-left:auto" @click="sqOpen = false"><Icon name="minus" :size="14" /></button></div>
        <div class="adv-form-grid">
          <label class="span2">{{ t('目标') }}
            <select v-model="sqTarget" class="select-input">
              <option value="sel">{{ t('选中音符') }}</option><option value="track">{{ t('当前轨道') }}</option><option value="all">{{ t('所有音符') }}</option>
            </select>
          </label>
          <label>{{ t('网格') }}
            <select v-model="sqGrid" class="select-input" style="width:100%">
              <option :value="4">1/4</option><option :value="8">1/8</option><option :value="16">1/16</option><option :value="32">1/32</option>
            </select>
          </label>
          <label>Groove
            <select v-model="sqGroove" class="select-input" style="width:100%">
              <option value="none">{{ t('无') }}</option><option value="funk">Funk</option><option value="jazz">Jazz</option><option value="rock">Rock</option><option value="latin">Latin</option><option value="custom">{{ t('自定义 Groove') }}</option>
            </select>
          </label>
          <label class="span2">{{ t('强度') }}<NumSlider :default-value="60" :aria-label="t('强度')" v-model="sqStrength" :min="0" :max="100" style="width:100%" no-input /> <span class="muted small">{{ sqStrength }}%</span></label>
        </div>
        <NoteBatchDiff :changes="batch" />
        <div class="ed-modal-foot">
          <button class="btn sm" @click="extractGroove">{{ t('提取选中为 Groove') }}</button>
          <button class="btn sm" @click="sqOpen = false">{{ t('取消') }}</button>
          <button class="btn sm primary" :disabled="!batch.length" @click="commitBatch">{{ t('应用量化') }}</button>
        </div>
      </div>
    </div>
    </Transition>

    <!-- 逻辑编辑器弹窗 -->
    <Transition name="ov">
    <div v-if="logicOpen" class="ed-modal-mask" v-focus-trap role="dialog" aria-modal="true"
         :aria-label="t('逻辑编辑器')" @click.self="logicOpen = false" @keydown.esc="logicOpen = false">
      <div class="ed-modal">
        <div class="ed-modal-head"><b>{{ t('逻辑编辑器') }}</b><span class="muted small">{{ t('批量规则处理音符') }}</span><button class="icon-btn" style="margin-left:auto" @click="logicOpen = false"><Icon name="minus" :size="14" /></button></div>
        <div class="adv-form-grid">
          <label>{{ t('目标') }}
            <select v-model="logicTarget" class="select-input" style="width:100%">
              <option value="all">{{ t('所有音符') }}</option><option value="sel">{{ t('选中音符') }}</option><option value="track">{{ t('当前轨道') }}</option>
            </select>
          </label>
          <label>{{ t('条件') }}
            <select v-model="logicCond" class="select-input" style="width:100%">
              <option value="vel_lt">{{ t('力度 <') }}</option><option value="vel_gt">{{ t('力度 >') }}</option><option value="dur_lt">{{ t('时值 <') }}</option><option value="pitch_eq">{{ t('音高 =') }}</option>
            </select>
          </label>
          <label>{{ t('条件值 ') }}<input v-model.number="logicCondVal" class="num-input" type="number" style="width:100%" /></label>
          <label>{{ t('操作') }}
            <select v-model="logicAction" class="select-input" style="width:100%">
              <option value="vel_inc">{{ t('力度 +') }}</option><option value="vel_dec">{{ t('力度 -') }}</option><option value="vel_fix">{{ t('固定力度') }}</option><option value="quantize">{{ t('量化') }}</option><option value="transpose">{{ t('移调') }}</option><option value="delete">{{ t('删除') }}</option>
            </select>
          </label>
          <label>{{ t('操作值 ') }}<input v-model.number="logicActVal" class="num-input" type="number" style="width:100%" /></label>
        </div>
        <NoteBatchDiff :changes="batch" />
        <div class="ed-modal-foot">
          <button class="btn sm" @click="logicOpen = false">{{ t('取消') }}</button>
          <button class="btn sm primary" :disabled="!batch.length" @click="commitBatch">{{ t('应用规则') }}</button>
        </div>
      </div>
    </div>
    </Transition>

    <!-- 宏面板弹窗 -->
    <Transition name="ov">
    <div v-if="macroOpen" class="ed-modal-mask" v-focus-trap role="dialog" aria-modal="true"
         :aria-label="t('宏面板')" @click.self="macroOpen = false" @keydown.esc="macroOpen = false">
      <div class="ed-modal">
        <div class="ed-modal-head"><b>{{ t('宏面板') }}</b><span class="muted small">{{ t('一键执行常用批量处理，操作进入撤销历史') }}</span><button class="icon-btn" style="margin-left:auto" @click="macroOpen = false"><Icon name="minus" :size="14" /></button></div>
        <div class="macro-list">
          <button class="btn sm" style="justify-content:flex-start" @click="runMacro('clean')">{{ t('清理工程') }}<span class="muted small">{{ t('删除力度为 0 的音符 + 量化所有音符') }}</span></button>
          <button class="btn sm" style="justify-content:flex-start" @click="runMacro('transpose_up')">{{ t('批量移调') }}<span class="muted small">{{ t('所有音符升高一个八度') }}</span></button>
          <button class="btn sm" style="justify-content:flex-start" @click="runMacro('normalize_vel')">{{ t('力度标准化') }}<span class="muted small">{{ t('选中/全部音符力度归一化到 80-127') }}</span></button>
        </div>
        <div class="macro-record-row">
          <button :class="['btn sm', recording ? 'danger' : '']" @click="toggleRecording">
            {{ recording ? t('停止并生成命令') : t('开始录制操作') }}
          </button>
          <span v-if="recording" class="muted small">{{ t('正在录制 ') }}{{ recordLines.length }}{{ t(' 条') }}</span>
          <button v-if="recordLines.length" class="btn sm ghost" @click="clearRecorded">{{ t('清空录制') }}</button>
        </div>
        <div v-if="recordLines.length" class="macro-record-list">
          <div v-for="(r, i) in recordLines" :key="i" class="macro-record-line"><code>{{ r }}</code></div>
        </div>
        <div class="adv-form-sec">
          <div class="adv-form-sec-title">{{ t('自定义宏') }}</div>
          <div v-for="(m, i) in customMacros" :key="i" class="macro-item">
            <span class="macro-name">{{ m.name }}</span>
            <code class="macro-cmd">{{ m.cmd }}</code>
            <button class="btn sm" @click="runCustomMacro(m.cmd)">{{ t('运行') }}</button>
            <button class="btn sm danger" @click="delCustomMacro(i)">{{ t('删除') }}</button>
          </div>
          <div v-if="!customMacros.length" class="muted small">{{ t('暂无自定义宏') }}</div>
          <div class="macro-add">
            <input v-model="macroName" class="num-input" :placeholder="t('宏名称')" :aria-label="t('宏名称')" style="flex:1" />
            <input v-model="macroCmd" class="num-input" :placeholder="t('命令：transpose 12 / quantize 8 / normalize')" :aria-label="t('命令：transpose 12 / quantize 8 / normalize')" style="flex:2" />
            <button class="btn sm primary" @click="addCustomMacro">{{ t('添加') }}</button>
          </div>
          <div class="adv-form-sec-title">{{ t('宏指令说明') }}</div>
          <div class="macro-doc">
            <div v-for="d in MACRO_DOC" :key="d.cmd" class="macro-doc-row">
              <code>{{ d.cmd }}</code>
              <span>{{ t(d.desc) }}</span>
            </div>
          </div>
          <div class="muted small" style="margin-top:4px">{{ t('操作录制：打开录制后点击内置宏或工具栏移调/量化/力度按钮，会自动生成命令；停止后填入名称即可保存为自定义宏。') }}</div>
        </div>
      </div>
    </div>
    </Transition>

    <!-- Key Switch 映射弹窗 -->
    <Transition name="ov">
    <div v-if="ksOpen" class="ed-modal-mask" v-focus-trap role="dialog" aria-modal="true"
         :aria-label="t('演奏法库 / Key Switch 映射')" @click.self="ksOpen = false" @keydown.esc="ksOpen = false">
      <div class="ed-modal" style="width:min(560px,92vw)">
        <div class="ed-modal-head"><b>{{ t('演奏法库 / Key Switch 映射') }}</b><span class="muted small">{{ t('为 C-2 ~ C0（MIDI 0-24）命名技法') }}</span><button class="icon-btn" style="margin-left:auto" @click="ksOpen = false"><Icon name="minus" :size="14" /></button></div>
        <div class="row" style="gap:var(--sp-2)">
          <select v-model="ksPreset" class="select-input" style="min-width:170px">
            <option value="">{{ t('选择演奏法库') }}</option>
            <option v-for="a in articulations" :key="a.id" :value="a.id">{{ a.name }}{{ a.builtin ? '' : t('（自定义）') }}</option>
          </select>
          <button class="btn sm" @click="applyKSPreset">{{ t('载入库') }}</button>
          <button class="btn sm ghost" @click="bindArticulationToTrack">{{ t('绑定到当前轨道') }}</button>
          <button v-if="ksPreset && !(articulations.find(a => a.id === ksPreset) || {}).builtin" class="btn sm danger" @click="delArticulationLib(ksPreset)">{{ t('删除库') }}</button>
        </div>
        <div class="row" style="gap:var(--sp-2)">
          <input v-model="ksLibName" class="num-input" :placeholder="t('库名称（另存当前映射）')" :aria-label="t('库名称（另存当前映射）')" style="flex:1" />
          <button class="btn sm primary" @click="saveArticulationLib">{{ t('另存为库') }}</button>
        </div>
        <!-- 技法动作（§3.7）：键位名 + PC + CC + 力度系数。真实音源除了键位还要收 PC/CC，
             否则"选了技法却不出正确奏法"。 -->
        <div class="row ks-act-preset" style="gap:var(--sp-2);align-items:center">
          <select v-model="exprPreset" class="select-input" style="min-width:170px">
            <option value="">{{ t('选择技法动作预设') }}</option>
            <option v-for="p in EXPR_PRESETS" :key="p.id" :value="p.id">{{ p.name }}</option>
          </select>
          <button class="btn sm" @click="applyExprPresetToDraft">{{ t('套用动作') }}</button>
          <button class="btn sm ghost" @click="exportExprMap">{{ t('导出动作表') }}</button>
          <button class="btn sm ghost" @click="importExprMap">{{ t('导入动作表') }}</button>
        </div>
        <div class="ks-head muted small">
          <span class="ks-label">MIDI</span>
          <span class="ks-h-name">{{ t('技法名') }}</span>
          <span class="ks-h-num" :title="t('技法切换时发 Program Change（音色号 0-127）')">PC</span>
          <span class="ks-h-num" :title="t('技法切换时发一条 CC：控制器号')">CC</span>
          <span class="ks-h-num" :title="t('CC 的值（0-127）')">{{ t('值') }}</span>
          <span class="ks-h-num" :title="t('力度系数：这次切换到下次切换之间的音符速度乘它（0.1~2）')">{{ t('力度×') }}</span>
          <span class="ks-h-num" :title="t('动作走哪条通道（0-15，留空 = 跟音符）')">{{ t('通道') }}</span>
        </div>
        <div class="ks-list">
          <div v-for="m in 25" :key="m - 1" class="ks-row">
            <span class="ks-label">MIDI {{ m - 1 }}</span>
            <input v-model="ksDraft[m - 1]" class="num-input" :placeholder="t('技法名（如 Legato）')" :aria-label="t('技法名') + ' MIDI ' + (m - 1)" style="flex:1" />
            <input class="num-input ks-num" type="number" min="0" max="127" :placeholder="t('无')" :aria-label="t('技法切换时发 Program Change（音色号 0-127）') + ' MIDI ' + (m - 1)"
                   :value="exprDraft[m - 1]?.pc ?? ''" @change="setExprField(m - 1, 'pc', $event.target.value)" />
            <input class="num-input ks-num" type="number" min="0" max="127" :placeholder="t('无')" :aria-label="t('技法切换时发一条 CC：控制器号') + ' MIDI ' + (m - 1)"
                   :value="exprDraft[m - 1]?.cc?.n ?? ''" @change="setExprField(m - 1, 'ccn', $event.target.value)" />
            <input class="num-input ks-num" type="number" min="0" max="127" :placeholder="t('无')" :aria-label="t('CC 的值（0-127）') + ' MIDI ' + (m - 1)"
                   :value="exprDraft[m - 1]?.cc?.v ?? ''" @change="setExprField(m - 1, 'ccv', $event.target.value)" />
            <input class="num-input ks-num" type="number" min="0.1" max="2" step="0.05" :placeholder="t('1.0')" :aria-label="t('力度系数：这次切换到下次切换之间的音符速度乘它（0.1~2）') + ' MIDI ' + (m - 1)"
                   :value="exprDraft[m - 1]?.vel ?? ''" @change="setExprField(m - 1, 'vel', $event.target.value)" />
            <input class="num-input ks-num" type="number" min="0" max="15" :placeholder="t('跟音符')" :aria-label="t('动作走哪条通道（0-15，留空 = 跟音符）') + ' MIDI ' + (m - 1)"
                   :value="exprDraft[m - 1]?.ch ?? ''" @change="setExprField(m - 1, 'ch', $event.target.value)" />
          </div>
        </div>
        <div class="ed-modal-foot"><button class="btn sm primary" @click="saveKSMap">{{ t('保存') }}</button></div>
      </div>
    </div>
    </Transition>

    <Transition name="ov">
    <MidiEvents750 v-if="ccListOpen && song && editor" :song="song" :track-index="trackIndex" :editor="editor" @close="ccListOpen=false" />
    </Transition>

    <!-- 撤销历史弹窗 -->
    <Transition name="ov">
    <div v-if="historyOpen" class="ed-modal-mask" v-focus-trap role="dialog" aria-modal="true"
         :aria-label="t('撤销历史')" @click.self="historyOpen = false" @keydown.esc="historyOpen = false">
      <div class="ed-modal">
        <div class="ed-modal-head"><b>{{ t('撤销历史') }}</b><span class="muted small">{{ t('点击条目回退到该状态') }}</span><button class="icon-btn" style="margin-left:auto" @click="historyOpen = false"><Icon name="minus" :size="14" /></button></div>
        <div class="ks-list">
          <div v-for="(h, i) in historyList" :key="i" class="ks-row">
            <span class="ks-label">#{{ historyList.length - i }}</span>
            <span class="muted small"><b>{{ t(h.label) }}</b><template v-if="h.bytes!=null"> · {{ h.ti >= 0 ? t('轨道 ') + (h.ti + 1) : t('全部') }} · {{ h.notes }}{{ t(' 个音符 · ') }}{{ fmtBytes(h.bytes) }} · {{ h.at ? new Date(h.at).toLocaleTimeString() : '—' }}</template></span>
            <button class="btn sm" :disabled="historyLocked" @click="restoreHistoryRow(i)">{{ t('撤销') }} × {{i+1}}</button>
          </div>
          <div v-if="!historyList.length" class="muted small">{{ t('暂无撤销记录') }}</div>
        </div>
      </div>
    </div>
    </Transition>

    <!-- 编辑说明弹窗 -->
    <Transition name="ov">
    <div v-if="helpOpen" class="ed-modal-mask" v-focus-trap role="dialog" aria-modal="true"
         :aria-label="t('编辑功能说明')" @click.self="helpOpen = false" @keydown.esc="helpOpen = false">
      <div class="ed-modal" style="width:min(680px,92vw)">
        <div class="ed-modal-head"><b>{{ t('编辑功能说明') }}</b><button class="icon-btn" style="margin-left:auto" @click="helpOpen = false"><Icon name="minus" :size="14" /></button></div>
        <div class="help-scroll">
          <div class="help-sec"><b>{{ t('钢琴卷帘') }}</b><span>{{ t('选择/画笔/橡皮/静音四种工具；拖拽移动音符、边缘拉伸改时值、Alt 拖拽调力度；支持吸附、音阶吸附、撤销/重做；可设置新音符默认力度与着色方案（轨道/音高/力度/选中）。') }}</span></div>
          <div class="help-sec"><b>{{ t('CC 自动化') }}</b><span>{{ t('展开 CC 泳道后选择 CC1/7/10/11/64；支持手绘、直线、曲线三种绘制；点击/拖动直接写 CC 数据。') }}</span></div>
          <div class="help-sec"><b>Key Switch</b><span>{{ t('C-2~C0 区域橙色高亮；技法名来自演奏法库（内置 Spitfire/VSL/EastWest，可另存为自定义库并绑定到轨道）。') }}</span></div>
          <div class="help-sec"><b>{{ t('逻辑编辑器') }}</b><span>{{ t('按“目标→条件→操作”批量修改音符：力度、时值、音高、删除、量化、移调。') }}</span></div>
          <div class="help-sec"><b>{{ t('列表编辑器') }}</b><span>{{ t('以表格精确编辑每个音符的起点/终点/音高/力度；支持添加、删除、排序。') }}</span></div>
          <div class="help-sec"><b>{{ t('宏系统') }}</b><span>{{ t('内置清理/移调/力度标准化宏；支持自定义命令宏。') }}</span></div>
          <div class="help-sec"><b>{{ t('智能量化') }}</b><span>{{ t('按 1/4、1/8、1/16、1/32 量化；支持 Funk/Jazz/Rock/Latin/自定义 Groove；可提取选中音符的 Groove。') }}</span></div>
          <div class="help-sec"><b>{{ t('鼓组编辑器') }}</b><span>{{ t('打击乐专用网格视图，点击添加/删除鼓点，支持鼓轨切换与清除。') }}</span></div>
          <div class="help-sec"><b>{{ t('智能伴奏') }}</b><span>{{ t('基于当前旋律/和弦自动生成 贝斯 + 分解和弦 + 铺底 3 轨（可撤销）。') }}</span></div>
          <div class="help-sec"><b>{{ t('音频对齐') }}</b><span>{{ t('载入原音频后在卷帘底部显示波形；「吸附起音」把音符吸附到最近的波形起音（±80ms）；「试听」同步播放原音频检查对齐效果。') }}</span></div>
          <div class="help-sec"><b>{{ t('影视配乐') }}</b><span>{{ t('载入视频轨道嵌入编辑区右上角，播放 MIDI 时自动同步，用于影视配乐对齐。') }}</span></div>
        </div>
      </div>
    </div>
    </Transition>

    <!-- 钢琴卷帘右键菜单 -->
    <Transition name="ov">
      <div v-if="ctxMenu" class="ctx-mask" @click.self="closeCtxMenu" @contextmenu.prevent="closeCtxMenu" @keydown.stop>
        <div ref="ctxEl" class="ctx-menu" role="menu" :aria-label="t('操作')" :style="ctxMenuStyle()" @keydown="contextKeys">
          <span v-if="rollLocked" class="ctx-k" role="status">{{t('轨道已锁定')}}</span>
          <button role="menuitem" :disabled="rollLocked||!ctxMenu.hit" class="ctx-item" @click="ctxCut"><span>{{ t('剪切') }}</span></button>
          <button role="menuitem" :disabled="!ctxMenu.hit" class="ctx-item" @click="ctxCopy"><span>{{ t('复制') }}</span><span class="ctx-k">Ctrl+C</span></button>
          <button role="menuitem" :disabled="rollLocked" class="ctx-item" @click="ctxPaste"><span>{{ t('粘贴到指针处') }}</span><span class="ctx-k">Ctrl+V</span></button>
          <button role="menuitem" :disabled="rollLocked||!ctxMenu.hit" class="ctx-item" @click="ctxDup"><span>{{ t('重复') }}</span></button>
          <div class="ctx-sep"></div>

          <!-- M3：右键直达参数工具（不用先开面板再找工具） -->
          <button role="menuitem" :disabled="rollLocked" class="ctx-item" @click="ctxRunTool('transpose')"><span>{{ t('参数工具：移调') }}</span><span class="ctx-k">{{ t('拖动即预览') }}</span></button>
          <button role="menuitem" :disabled="rollLocked" class="ctx-item" @click="ctxRunTool('quantize')"><span>{{ t('参数工具：量化') }}</span></button>
          <button role="menuitem" :disabled="rollLocked" class="ctx-item" @click="ctxRunTool('velHumanize')"><span>{{ t('参数工具：力度人性化') }}</span></button>
          <button role="menuitem" :disabled="rollLocked" class="ctx-item" @click="ctxRunTool('swing')"><span>{{ t('参数工具：摇摆') }}</span></button>
          <button role="menuitem" :disabled="rollLocked" class="ctx-item" @click="ctxRunTool('thin')"><span>{{ t('参数工具：稀疏化') }}</span></button>
          <button role="menuitem" class="ctx-item" @click="openPalette"><span>{{ t('全部命令…') }}</span><span class="ctx-k">Ctrl+Shift+P</span></button>
          <div class="ctx-sep"></div>

          <!-- 触发行留在菜单里；子菜单本体搬到了 .ctx-menu 外面（fixed 定位），
               否则菜单一旦因为太高而出现滚动条，子菜单会被滚动区裁掉（用户 2026-10-14 那个 bug）。 -->
          <button v-for="[kind,label] in [['quantize','量化'],['transpose','移调'],['velocity','力度']]" :key="kind"
            class="ctx-item" :class="{on:ctxSub===kind}" role="menuitem" aria-haspopup="menu" :aria-expanded="ctxSub===kind"
            :data-sub="kind" :disabled="rollLocked||!ctxMenu.hit" @mouseenter="openSub(kind,$event)"
            @click="openSub(kind,$event,true)"><span>{{t(label)}}</span><span class="ctx-arrow">▸</span></button>
          <div class="ctx-sep"></div>

          <button role="menuitem" :disabled="!ctxMenu.hit" class="ctx-item" @click="ctxSamePitch"><span>{{ t('选中同音高') }}</span></button>
          <button role="menuitem" :disabled="rollLocked||!ctxMenu.hit" class="ctx-item" @click="ctxMute(true)"><span>{{ t('静音选中') }}</span></button>
          <button role="menuitem" :disabled="rollLocked||!ctxMenu.hit" class="ctx-item" @click="ctxMute(false)"><span>{{ t('取消静音') }}</span></button>
          <button role="menuitem" class="ctx-item" @click="ctxSelectAll"><span>{{ t('全选') }}</span><span class="ctx-k">Ctrl+A</span></button>
          <button role="menuitem" :disabled="!ctxMenu.hit" class="ctx-item" @click="ctxSelectNone"><span>{{ t('取消选择') }}</span></button>
          <div class="ctx-sep"></div>

          <button role="menuitem" class="ctx-item" :title="t('拖拽与新建音符只落在当前音阶的调内音')" @click="ctxToggleScaleSnap">
            <span>{{ t('音阶吸附') }}</span><span v-if="scaleSnap" class="ctx-check">✓</span>
          </button>
          <button role="menuitem" :disabled="rollLocked||!ctxMenu.hit" class="ctx-item danger" @click="ctxDelete"><span>{{ t('删除') }}</span><span class="ctx-k">Del</span></button>
        </div>
        <!-- ★ 子菜单：fixed 定位的兄弟节点（不放在 .ctx-menu 里，避免被它的滚动区裁掉） -->
        <div v-if="ctxSub === 'quantize'" class="ctx-menu ctx-sub-fixed" role="menu" :aria-label="t('量化')" :style="ctxSubStyle" @keydown="contextKeys($event,true)">
          <button role="menuitem" class="ctx-item" v-for="q in CTX_QUANTIZE" :key="q[1]" @click="ctxQuantize(q[1])"><span>{{ q[0] }}</span></button>
          <div class="ctx-sep"></div>
          <button role="menuitem" class="ctx-item" @click="ctxQuantize(snapRatio)"><span>{{ t('按当前吸附网格') }}</span><span class="ctx-k">{{ snapRatio ? snapRatio : '—' }}</span></button>
        </div>
        <div v-if="ctxSub === 'transpose'" class="ctx-menu ctx-sub-fixed" role="menu" :aria-label="t('移调')" :style="ctxSubStyle" @keydown="contextKeys($event,true)">
          <button role="menuitem" class="ctx-item" @click="ctxTranspose(1)"><span>{{ t('升 1 个半音') }}</span></button>
          <button role="menuitem" class="ctx-item" @click="ctxTranspose(-1)"><span>{{ t('降 1 个半音') }}</span></button>
          <button role="menuitem" class="ctx-item" @click="ctxTranspose(12)"><span>{{ t('升 1 个八度') }}</span></button>
          <button role="menuitem" class="ctx-item" @click="ctxTranspose(-12)"><span>{{ t('降 1 个八度') }}</span></button>
        </div>
        <div v-if="ctxSub === 'velocity'" class="ctx-menu ctx-sub-fixed" role="menu" :aria-label="t('力度')" :style="ctxSubStyle" @keydown="contextKeys($event,true)">
          <button role="menuitem" class="ctx-item" @click="ctxVel(5)"><span>{{ t('力度 +5') }}</span></button>
          <button role="menuitem" class="ctx-item" @click="ctxVel(-5)"><span>{{ t('力度 −5') }}</span></button>
          <div class="ctx-sep"></div>
          <button role="menuitem" class="ctx-item" @click="ctxVelReset"><span>{{ t('重置为默认力度') }}</span><span class="ctx-k">80</span></button>
        </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
/* P0-2 草稿恢复条：用既有 token，别写死颜色/间距（ui-tokens 审计会拦） */
.ed-recover-bar { display: flex; align-items: center; gap: var(--sp-2); padding: var(--sp-2) var(--sp-3); margin-bottom: 8px; border: 1px solid var(--hairline); background: var(--surface); border-radius: var(--r-md); }
.ed-recover-time { color: var(--muted); margin-left: var(--sp-2); }
/* min-width:0 是必须的：本页是一个 flex 项，自动最小尺寸 = 内容的 min-content，
   而钢琴卷帘 canvas 的固有宽度会把 min-content 顶到 1200+，整页于是溢出到视口外被
   .app-main 的 overflow-x:hidden 裁掉（工具条右侧的「更多」、状态栏右侧、右上角小地图
   全都在视口外——「看不到」的根因就在这里）。 */
/* 另外三行是同一个坑的另一半：全局 .page 用 margin:0 auto + max-width 居中，
   而**交叉轴上的 auto 外边距会让 stretch 失效**，于是本页按 max-content 撑到 1233px、
   被外层裁掉；width:100% + margin:0 才是工作台页该有的行为（要铺满，不居中）。 */
.edit-view { display: flex; flex-direction: column; height: 100%; overflow: auto; min-width: 0; width: 100%; max-width: none; margin: 0; padding: 12px var(--page-pad-x) 0; }
.ed-roll-pane { display: contents; }
.edit-view.ed-with-lyrics { overflow: hidden; }
.ed-with-lyrics > .ed-roll-pane {
  display: flex; flex-direction: column; flex: 1 1 0; min-height: 0; min-width: 0;
  overflow: auto; overscroll-behavior: contain; scrollbar-width: thin;
  container: lyric-roll / size;
}
.ed-with-lyrics .empty { flex: 1; padding-block: var(--sp-3); gap: var(--sp-2); }
.ed-lyrics { display: flex; flex-direction: column; flex: none; max-height: 45%; min-width: 0; overflow: hidden; }
.ed-lyrics.expanded { flex: 1 1 0; max-height: none; }
.ed-lyrics > :deep(.lyrics-view) { flex: 1 1 0; min-height: 0; min-width: 0; }
.ed-lyrics-grip {
  flex: none; display: grid; place-items: center; cursor: ns-resize; touch-action: none; user-select: none;
  background: linear-gradient(var(--hairline), var(--hairline)) center / 100% 1px no-repeat;
}
.ed-lyrics-grip::after { content: ''; width: 48px; height: 3px; border-radius: var(--r-sm); background: var(--border-strong); }
.ed-lyrics-grip:is(:hover, :focus-visible, .dragging)::after { background: var(--accent); }
/* Keep a useful roll above an open lyrics lane. Menus and tools still
   scroll into reach even if both lyric and automation lanes are visible. */
@container lyric-roll (max-height: 440px) {
  .ed-with-lyrics .ed-menubar-card :deep(.mb-pop) { max-height: min(48vh, max(118px, 100cqh - 76px)); }
  .ed-with-lyrics .ed-main { min-height: 136px; }
}
@container lyric-roll (max-height: 270px) {
  .ed-with-lyrics .ed-main { min-height: 110px; }
}
.ed-toolbar-wrap { position: relative; flex: none; min-width: 0; }
.ed-toolbar {
  display: flex; align-items: center; flex-wrap: nowrap; gap: var(--sp-1);
  container: edit-tools / inline-size; min-width: 0; padding: 3px 6px;
  overflow: auto hidden; scroll-padding-inline-end: 72px; margin-bottom: var(--sp-1);
  border-radius: var(--r-md);
}
.ed-toolbar > * { flex-shrink: 0; }
.ed-toolbar .et-group { gap: 1px; }
.ed-toolbar :is(.et-draw,.ed-view-switch) {
  padding: 2px; border-radius: var(--r-md); background: var(--surface-soft);
}
.ed-toolbar .ed-view-switch { margin-inline-start: auto; }
.ed-toolbar .et-sep { margin: 0 1px; }
.ed-toolbar .et-btn { padding-inline: 7px; min-width: 28px; font-weight: 500; }
.ed-toolbar .et-btn:not(.active):hover { background: color-mix(in srgb, var(--accent) 9%, var(--canvas)); }
.ed-toolbar .et-draw .et-btn.active { box-shadow: 0 1px 3px color-mix(in srgb, var(--accent) 22%, transparent); }
.ed-toolbar .ed-view-switch .et-btn.active {
  background: var(--canvas); border-color: var(--hairline); color: var(--ink); font-weight: 600;
}
.ed-toolbar [data-guide="edit-record-btn"]:not(.active) :deep(svg) { color: var(--error); }
.ed-toolbar .et-btn.et-more { z-index: 1; border-color: var(--hairline); }
.ed-toolbar .et-btn.et-more.active { border-color: var(--accent); color: var(--accent); background: var(--canvas); }
.ed-toolbar :is(button,select):focus-visible { outline-offset: -2px; outline: 2px solid var(--accent); }
.et-track, .et-snap {
  display: inline-flex; align-items: center; height: 28px; min-width: 0;
  border: 1px solid var(--hairline); border-radius: var(--r-md); background: var(--canvas);
}
.et-track { width: clamp(130px, 13cqw, 220px); }
.et-track-info {
  display: grid; place-items: center; height: 100%; flex: 0 0 25px; padding: 0;
  border-radius: var(--r-sm); border: 0; background: transparent; cursor: pointer;
}
.et-track-info span { width: 10px; height: 10px; border-radius: var(--r-sm); box-shadow: 0 0 0 1px var(--hairline); }
.et-track-info:is(:hover,[aria-pressed="true"]) { background: var(--surface-soft); }
.et-track select, .et-snap select {
  min-width: 0; height: 100%; flex: 1; padding: 0 3px 0 0; text-overflow: ellipsis;
  border: 0; border-radius: var(--r-sm); font-size: var(--fs-sm); font-family: inherit;
  font-weight: 500; color: var(--ink); background: var(--canvas); cursor: pointer;
}
.et-track select { width: 0; }
.et-snap { padding-inline-start: 8px; gap: var(--sp-1); font-size: var(--fs-xs); color: var(--stone); }
.et-snap select { width: 66px; font-variant-numeric: tabular-nums; }
.et-snap:focus-within, .et-track:focus-within { border-color: var(--accent); }
.ed-step-group { padding: 3px 8px; margin-bottom: var(--sp-1); overflow: auto hidden; }
.ed-step-group > * { flex: none; white-space: nowrap; }
.ed-step-group > :last-child { margin-inline-start: auto; }
@container edit-tools (max-width: 1390px) {
  .ed-toolbar .et-capture .et-caption, .ed-toolbar .ed-view-switch .et-caption { display: none; }
}
@container edit-tools (max-width: 1160px) {
  .ed-toolbar .et-label-main { display: none; }
  .ed-toolbar .et-btn { padding-inline: 6px; }
}
@container edit-tools (max-width: 940px) {
  .ed-toolbar .et-caption { display: none; }
  .ed-toolbar .et-track { width: 118px; }
  .ed-toolbar .et-btn { padding-inline: 4px; }
  .ed-toolbar .et-snap { padding-inline-start: 4px; }
}
@container edit-tools (max-width: 790px) {
  .ed-toolbar .et-insp span, .ed-toolbar .et-sep { display: none; }
  .ed-toolbar .et-track { width: 104px; }
}
.ed-main { display: flex; gap: var(--sp-2); flex: 1 1 0; min-height: 180px; min-width: 0; }
.edit-view :deep(.ed-main:has(.cc-lane)) { min-height: 276px; }
.edit-view :deep(.ed-main:has(.cc-lane + .cc-lane)) { min-height: 372px; }
.ed-insp {
  order: 2; flex: none; display: flex; flex-direction: column; gap: var(--sp-2);
  width: var(--inspector-w, 232px); max-width: 45%; overflow: auto; scrollbar-width: thin;
}
/* 检查器与舞台之间的拖拽分隔条 */
.ed-split { order: 1; flex: none; width: 7px; margin: 0 -4px; cursor: ew-resize; position: relative; touch-action: none; }
.ed-split::after { content: ''; position: absolute; inset: 0 3px; border-radius: var(--r-sm); background: transparent; transition: background var(--motion-fast) var(--ease-out); }
.ed-split:hover::after,.ed-split:focus-visible::after { background:var(--brand); }
.ed-split:focus-visible,.adv-move:focus-visible { outline:2px solid var(--accent);outline-offset:1px; }
.vc-inputs { display:flex;gap:var(--sp-2);flex-wrap:wrap;align-items:center;font-size:var(--fs-sm); }
.vc-inputs label:first-child .num-input { width:84px; }
/* 窄窗口：逐级收窄检查器，把宽度让给卷帘（默认窗口下保持 232px 不动） */
@media (max-width: 1120px) { .edit-view { --inspector-w: 200px; } }
@media (max-width: 1000px) { .edit-view { --inspector-w: 176px; } }
.insp-sec { background: var(--surface); border: 1px solid var(--hairline); border-radius: var(--r-md); padding: 9px 10px; display: flex; flex-direction: column; gap: var(--sp-2); }
.insp-h { display: flex; align-items: center; gap: var(--sp-1); font-size: var(--fs-xs); font-weight: 700; color: var(--stone); }
.insp-row { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-2); font-size: var(--fs-sm); color: var(--slate); }
.insp-row > span { flex: none; }
.insp-row b { color: var(--ink); font-weight: 600; font-size: var(--fs-sm); font-family: var(--mono); font-variant-numeric: tabular-nums; }
.insp-row .select-input, .insp-row .num-input { width: 100px; }
.insp-range { width: 100%; }
.insp-btns { display: flex; gap: var(--sp-1); flex-wrap: wrap; }
/* P1-12 任务模板 chips */
.tpl-chips { display: flex; gap: var(--sp-1); flex-wrap: wrap; justify-content: flex-end; }
.tpl-chip { border: 1px solid var(--hairline); background: var(--canvas); color: var(--steel); border-radius: var(--r-sm); padding: var(--sp-1) var(--sp-2); cursor: pointer; font-size: var(--fs-sm); }
.tpl-chip:hover { background: var(--surface-soft); color: var(--ink); }
.insp-btns .btn { flex: 1; min-width: 0; padding: 3px 6px; font-size: var(--fs-xs); justify-content: center; }
.ed-stage { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.ed-status {
  display: flex; align-items: center; gap: var(--sp-3); order: 2; flex: none; white-space: nowrap;
  padding-inline: var(--sp-1); margin-top: 3px; min-height: 32px; min-width: 0;
  font-size: var(--fs-xs); color: var(--stone); overflow: auto hidden; container: edit-status / inline-size;
}
.ed-status > * { flex-shrink: 0; }
.ed-status .st-btn { height: 24px; }
.ed-status .st-selection { font-variant-numeric: tabular-nums; }
.ed-status .st-selection:not(:disabled) { color: var(--ink); border-color: color-mix(in srgb, var(--accent) 55%, var(--hairline)); }
.ed-status .st-selection.on { background: color-mix(in srgb, var(--accent) 15%, var(--canvas)); }
.ed-status .st-selection:disabled { border-color: transparent; background: transparent; cursor: default; }
.ed-status .st-selection b { min-width: 2ch; font-weight: 600; }
.ed-status .ed-nav { flex: 1 1 0; min-width: 215px; display: flex; align-items: center; gap: var(--sp-2); }
.ed-mini { width: 0; min-width: 36px; height: 22px; flex: 1 1 0; display: block; cursor: pointer;
  border: 1px solid var(--hairline); border-radius: var(--r-sm); background: var(--canvas); }
.ed-mini:hover { border-color: var(--accent); }
.ed-zoom .icon-btn { width: 25px; height: 25px; }
@container edit-status (max-width: 800px) {
  .ed-status > .st-i:nth-child(2) { display: none; }
}
@container edit-status (max-width: 575px) {
  .ed-status > .st-i:nth-child(3) { display: none; }
}
.st-i { display: inline-flex; align-items: center; gap: var(--sp-1); white-space: nowrap; flex: none; }
.st-i b { color: var(--ink); font-family: var(--mono); font-weight: 600; font-variant-numeric: tabular-nums; }
.st-grow { flex: 1; }
.st-tip { color: var(--muted); min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.ed-drum { display: flex; flex-direction: column; gap: var(--sp-2); }
.ed-drum-bar { display: flex; align-items: center; gap: var(--sp-2); flex: none; flex-wrap:wrap; }
.ed-drum-bar .select-input { min-width: 125px; max-width: 220px; }
.ed-drum-bar .drum-snap { min-width: 74px; }
.drum-scroll { flex:1; min-height:0; overflow:auto; border:1px solid var(--hairline); border-radius:var(--r-md); }
.drum-grid { display:grid; grid-template-columns:148px minmax(0,1fr); grid-template-rows:26px auto; background:var(--canvas); }
.drum-corner, .drum-bars, .drum-keys { background:var(--canvas); position:sticky; z-index:1; }
.drum-bars, .drum-corner { top:0; display:flex; align-items:center; font-size:var(--fs-sm); border-bottom:1px solid var(--border); }
.drum-corner { left:0; z-index:3; padding-left:var(--sp-3); }
.drum-bars { z-index:2; }
.drum-bars span { min-width:0; overflow:hidden; white-space:nowrap; text-indent:var(--sp-2); box-shadow:inset 1px 0 var(--hairline); }
.drum-grid small { color:var(--steel); font-size:var(--fs-xs); font-variant-numeric:tabular-nums; }
.drum-keys { left:0; min-width:0; border-right:1px solid var(--border); }
.drum-keys div { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; height:24px; line-height:24px; box-shadow:inset 0 -1px var(--hairline); font-size:var(--fs-sm); }
.drum-keys small { display:inline-block; width:30px; text-align:center; }
.drum-grid .drum-canvas { width:100%; min-width:0; min-height:0; height:100%; display:block; cursor:crosshair; touch-action:pan-x pan-y; }
.drum-empty { flex:1; display:grid; place-items:center; }
.et-group { display: flex; align-items: center; gap: var(--sp-1); }
/* 统一 26px 基准高度：原先分段控件（padding 2px + 26px 按钮 = 30px）比同排按钮高 2px，
   是「功能栏错位」的直接原因 */
.et-btn { display: inline-flex; align-items: center; justify-content: center; gap: var(--sp-1); height: 28px; min-height: 28px; padding: 0 9px; border: 1px solid transparent; border-radius: var(--r-md); background: transparent; font-size: var(--fs-sm); line-height: 1; white-space: nowrap; color: var(--slate); cursor: pointer; transition: background var(--motion-fast) var(--ease-out), color var(--motion-fast) var(--ease-out), border-color var(--motion-fast) var(--ease-out); }
.et-btn:hover { background: var(--surface-soft); color: var(--ink); }
.et-btn.active { background: var(--accent); border-color: var(--accent); color: var(--on-accent); }
.et-btn.danger { color: var(--error); }
/* 不再用 margin-left:auto 把「更多」顶到最右（会留下大段空隙）。
   工具栏在极窄窗口下靠横向滚动兜底，sticky 让「更多」始终钉在右边缘可见。 */
.et-btn.et-more {
  margin-left: 0;
  position: sticky;
  right: 0;
  background: var(--canvas);
}
.et-btn.et-more.active { background: var(--surface-soft); color: var(--ink); }
.et-sep { width: 1px; height: 18px; background: var(--hairline); margin: 0 4px; flex: none; }
.et-label { font-size: var(--fs-xs); color: var(--stone); }
.ed-zoom { display: flex; align-items: center; gap: var(--sp-1); flex: none; }
.ez-pct { font-size: var(--fs-xs); color: var(--steel); min-width: 42px; text-align: center; font-variant-numeric: tabular-nums; }
.insp-range { accent-color: var(--accent); }
.num-input { width: 60px; padding: 3px 5px; font-size: var(--fs-xs); background: var(--canvas); border: 1px solid var(--hairline); border-radius: var(--r-sm); color: var(--ink); font-family: var(--mono); outline: none; }
.num-input:focus { border-color: var(--ink); }
.et-tip { margin-left: auto; color: var(--stone); font-size: var(--fs-xs); }
.ed-modal-mask { position: fixed; inset: 0; background: rgba(10,10,10,0.35); display: flex; align-items: center; justify-content: center; z-index: var(--z-modal); }
.ed-modal { width: min(560px, 92vw); background: var(--canvas); border-radius: var(--r-lg); box-shadow: 0 24px 64px rgba(16,24,40,0.2); padding: 16px; display: flex; flex-direction: column; gap: var(--sp-3); }
.ed-modal-head { display: flex; align-items: center; gap: var(--sp-3); font-size: var(--fs-lg); color: var(--ink); }
.ed-modal-head b { font-size: var(--fs-lg); }
.vc-canvas { width: 100%; display: block; background: var(--canvas); border: 1px solid var(--hairline); border-radius: var(--r-md); cursor: crosshair; touch-action: none; }
.ed-modal-foot { display: flex; justify-content: flex-end; gap: var(--sp-2); }
.ed-list-scroll { max-height: 40vh; overflow: auto; border: 1px solid var(--hairline); border-radius: var(--r-md); }
.ed-list-table { width: 100%; border-collapse: collapse; font-size: var(--fs-sm); }
.ed-list-table th { position: sticky; top: 0; background: var(--surface); text-align: left; padding: 6px 8px; font-weight: 600; color: var(--slate); border-bottom: 1px solid var(--hairline); font-size: var(--fs-xs); }
.ed-list-table td { padding: 3px 6px; border-bottom: 1px solid var(--hairline-soft); color: var(--ink); }
.ed-list-table td .num-input { width: 70px; }

/* 「更多」高级工具面板：悬浮分栏卡片（贴在工具栏正下方）。
   历史问题有两个：
     ① 原先是「在文档流里」的块，展开就把钢琴卷帘压矮（卷帘过小）；
     ② 改成 auto-fit 网格后每个分组仍是裸 flex 行，各格内容行数差异大、控件高度
        22/26/20 混杂 → 视觉上「排列不整齐且错位」。
   现在：绝对定位浮层（不占舞台高度）+ 分组卡片（标题独占一行、控件统一 22px 高、
   组内左对齐成列），宽度自适应分栏，整体限高内滚。 */
.ed-adv {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  right: 0;
  z-index: var(--z-overlay);
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(232px, 1fr));
  align-items: start;
  gap: var(--sp-2) var(--sp-3);
  padding: 10px;
  max-height: min(54vh, 400px);
  overflow-y: auto;
  background: var(--surface);
  box-shadow: 0 18px 48px rgba(16, 24, 40, .18);
}
/* 分组卡片：标题一行、控件区一行起，组内按钮与输入框按同一基准线排列 */
.ed-adv .adv-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  align-content: flex-start;
  gap: var(--sp-1) var(--sp-2);
  min-width: 0;
  min-height: 62px;
  padding: 6px 8px;
  background: var(--surface-soft);
  border: 1px solid var(--hairline);
  border-radius: var(--r-md);
}
/* 首个标签作为分组标题：独占整行，其余（BPM 等行内小标题）保持内联 */
.ed-adv .adv-row > .et-label:first-child {
  flex: 0 0 100%;
  margin-bottom: 1px;
  color: var(--stone);
  font-size: var(--fs-xs);
  font-weight: 700;
  letter-spacing: .02em;
}
.ed-adv .adv-row .et-label { flex: none; color: var(--stone); font-size: var(--fs-xs); font-weight: 600; }
.ed-adv .adv-row .et-sep { display: none; }
/* 面板内控件统一到 22px 高：按钮与下拉/数字/文本输入同高，消除错位 */
.ed-adv .et-btn { height: 22px; min-height: 22px; padding: 0 8px; font-size: var(--fs-sm); }
.ed-adv .select-input { height: 22px; padding: 0 24px 0 8px; font-size: var(--fs-sm); background-position: right 7px center; }
.ed-adv .num-input, .ed-adv .text-input { height: 22px; padding: 0 7px; font-size: var(--fs-sm); }
.adv-form-grid { display: grid; grid-template-columns: 1fr 1fr; gap: var(--sp-3); }
.adv-form-grid label { font-size: var(--fs-sm); color: var(--slate); display: flex; flex-direction: column; gap: var(--sp-1); }
.adv-form-grid .span2 { grid-column: 1 / -1; }
.adv-form-sec { border-top: 1px dashed var(--hairline); padding-top: 10px; margin-top: 6px; display: flex; flex-direction: column; gap: var(--sp-2); }
.adv-form-sec-title { font-size: var(--fs-sm); font-weight: 700; color: var(--ink); }
.macro-list { display: flex; flex-direction: column; gap: var(--sp-2); }
.macro-list .btn { width: 100%; flex-direction: column; align-items: flex-start; gap: 2px; }
.macro-item { display: flex; align-items: center; gap: var(--sp-2); background: var(--surface); border: 1px solid var(--hairline); border-radius: var(--r-md); padding: 4px 8px; }
.macro-name { flex: 0 0 auto; font-size: var(--fs-sm); font-weight: 600; }
.macro-cmd { font-family: var(--mono); font-size: var(--fs-xs); color: var(--stone); flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.macro-add { display: flex; gap: var(--sp-2); }
.macro-record-row { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; margin-top: 4px; }
.macro-record-list { display: flex; flex-wrap: wrap; gap: var(--sp-1); border: 1px dashed var(--hairline); border-radius: var(--r-md); padding: 6px; background: var(--surface-soft); }
.macro-record-line code { font-family: var(--mono); font-size: var(--fs-xs); color: var(--accent); }
.macro-doc { display: flex; flex-direction: column; gap: var(--sp-1); }
.macro-doc-row { display: flex; align-items: baseline; gap: var(--sp-3); font-size: var(--fs-sm); color: var(--slate); }
.macro-doc-row code { font-family: var(--mono); color: var(--accent); flex: 0 0 96px; }
.ks-list { max-height: 50vh; overflow: auto; display: flex; flex-direction: column; gap: var(--sp-1); border: 1px solid var(--hairline); border-radius: var(--r-md); padding: 6px; }
.ks-row { display: flex; align-items: center; gap: var(--sp-2); padding: 2px 6px; border-radius: var(--r-sm); }
.ks-row:nth-child(odd) { background: var(--surface-soft); }
.ks-label { width: 64px; font-size: var(--fs-xs); color: var(--stone); flex: none; }
/* 技法动作列（§3.7）：PC / CC / 值 / 力度× / 通道 —— 都比技法名窄 */
.ks-num { width: 52px; flex: none; padding: 2px 4px; font-size: var(--fs-xs); }
.ks-head { display: flex; align-items: center; gap: var(--sp-2); padding: 2px 12px 4px; }
.ks-head .ks-h-name { flex: 1; }
.ks-head .ks-h-num { width: 52px; flex: none; text-align: center; }
.ks-act-preset { margin: 6px 0 2px; flex-wrap: wrap; }
.help-scroll { max-height: 60vh; overflow: auto; display: flex; flex-direction: column; gap: var(--sp-2); font-size: var(--fs-sm); color: var(--slate); line-height: 1.7; }
.help-sec b { display: block; color: var(--ink); }
.ed-wrap-rel { position: relative; flex: 1; min-height: 0; }
/* 视图切换闪动：只动透明度与极小位移，不碰画布尺寸（画布是活的，重排会抖） */
.ed-wrap-rel.ed-flash { animation: edFlash var(--motion-slow) var(--ease-out); }
@keyframes edFlash { from { opacity: 0.35; transform: translateY(3px); } to { opacity: 1; transform: none; } }
.ed-insp.ed-insp-in { animation: edInspIn var(--motion-base) var(--ease-out); }
@keyframes edInspIn { from { opacity: 0; transform: translateX(10px); } to { opacity: 1; transform: none; } }
.ed-pop-enter-active { transition: opacity var(--motion-base) var(--ease-out), transform var(--motion-base) var(--ease-out); }
.ed-pop-leave-active { transition: opacity var(--motion-fast) var(--ease-out), transform var(--motion-fast) var(--ease-out); }
.ed-pop-enter-from { opacity: 0; transform: translateY(-6px); }
.ed-pop-leave-to { opacity: 0; transform: translateY(-4px); }
/* 乐谱工具条：一条横排、可横向滚动，不换行（换行会吃掉音符区高度） */
.ed-scorebar { display: flex; align-items: center; gap: var(--sp-1); flex-wrap: nowrap; overflow-x: auto;
  flex: none; padding: 4px 8px; margin-bottom: 6px; border-radius: var(--r-md); }
.ed-scorebar .et-label { flex: none; font-size: var(--fs-sm); color: var(--stone); margin: 0 2px; }
.ed-scorebar .muted { flex: none; white-space: nowrap; }
.ed-video-overlay { position: absolute; top: 4px; right: 4px; width: 300px; max-width: 34%; border-radius: var(--r-md); z-index: 20; background: var(--canvas); box-shadow: 0 6px 20px rgba(0,0,0,.25); }

/* ---------------- M1 骨架：菜单条 / 工作区预设 / 任务条 / 检查器分页 / 快捷键表 ---------------- */
/* position+z-index 是必须的：.card 带 backdrop-filter（自成层叠上下文），
   兄弟卡片按 DOM 顺序绘制 → 菜单弹层会被下面的工具条盖住。抬高菜单条这一层即可。 */
.ed-menubar-card { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-1) var(--sp-2); padding: 3px 8px; margin-bottom: 6px; flex: none; min-width: 0; position: relative; z-index: 40; }
.mb-grow { flex: 1; min-width: 0; }
.ed-presets { display: flex; gap: 2px; padding: 2px; background: var(--surface-soft); border: 1px solid var(--hairline); border-radius: var(--r-md); }
.ps-chip { font-size: var(--fs-sm); line-height: 1; padding: 5px 10px; border: 0; border-radius: var(--r-sm); background: transparent; color: var(--slate); cursor: pointer; transition: background var(--motion-fast) var(--ease-out), color var(--motion-fast) var(--ease-out); }
.ps-chip:hover { color: var(--ink); background: var(--canvas); }
.ps-chip.on { background: var(--accent); color: var(--on-accent); }
/* 上下文任务条：选中后原地出现高频操作。高度固定 32px，不随选择状态抖动 */
.ed-taskbar { display: flex; align-items: center; gap: var(--sp-1); flex-wrap: nowrap; overflow-x: auto; flex: none; padding: 4px 8px; margin-bottom: 6px; min-height: 34px; }
.ed-taskbar .et-btn { height: 28px; min-height: 28px; padding: 0 8px; font-size: var(--fs-sm); }
.ed-step-group .select-input { height: 24px; padding: 0 22px 0 7px; font-size: var(--fs-sm); }
.ed-step-pos { font-family: var(--mono); font-size: var(--fs-xs); color: var(--ink); min-width: 34px; text-align: center; }
/* 鼓组命名表：两列、行高压到 24px，一屏看全 30 个音 */
.drum-name-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--sp-1) var(--sp-3); max-height: 52vh; overflow-y: auto; }
.drum-name-row { display: flex; align-items: center; gap: var(--sp-2); }
.drum-name-p { flex: none; width: 26px; text-align: right; font-family: var(--mono); font-size: var(--fs-xs); color: var(--stone); }
.drum-name-row .text-input { flex: 1; min-width: 0; height: 24px; padding: 0 7px; font-size: var(--fs-sm); }
/* 标签在窄条里被压成两行（「移调」竖着断成两截），必须 nowrap + 不参与收缩 */
.ed-taskbar .et-label { flex: none; white-space: nowrap; }
.tb-badge { font-size: var(--fs-sm); font-weight: 700; color: var(--on-accent); background: var(--accent); border-radius: var(--r-sm); padding: 3px 8px; flex: none; font-variant-numeric: tabular-nums; }
.tb-hint { font-size: var(--fs-sm); color: var(--stone); white-space: nowrap; }
/* 检查器分页 */
.insp-tabs { display: flex; flex-wrap:wrap; gap: 2px; padding: 2px; background: var(--surface-soft); border: 1px solid var(--hairline); border-radius: var(--r-md); flex: none; }
.insp-tab { flex: 1; white-space: nowrap; display: inline-flex; align-items: center; justify-content: center; gap: var(--sp-1); height: 24px; border: 0; border-radius: var(--r-sm); background: transparent; color: var(--slate); font-size: var(--fs-sm); cursor: pointer; transition: background var(--motion-fast) var(--ease-out), color var(--motion-fast) var(--ease-out), box-shadow var(--motion-fast) var(--ease-out); }
.insp-tab:hover { color: var(--ink); }
.insp-tab.on { background: var(--canvas); color: var(--ink); box-shadow: 0 1px 3px rgba(16,24,40,.10); }
.insp-pane { display: flex; flex-direction: column; gap: var(--sp-2); animation: inspPaneIn var(--motion-base) var(--ease-out); }
@keyframes inspPaneIn { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
/* 跨轨编辑的轨道勾选列表（M5b） */
.et-list { display: flex; flex-direction: column; gap: 2px; max-height: 168px; overflow-y: auto; border: 1px solid var(--hairline); border-radius: var(--r-md); padding: 4px; }
.et-item { display: flex; align-items: center; gap: var(--sp-2); padding: 3px 5px; border-radius: var(--r-sm); font-size: var(--fs-sm); color: var(--slate); cursor: pointer; }
.et-item:hover { background: var(--surface-soft); }
.et-item.cur { background: var(--surface-soft); color: var(--ink); font-weight: 600; }
.et-item .et-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.link-btn { border: 0; background: transparent; color: var(--accent); font-size: var(--fs-xs); cursor: pointer; padding: 0 2px; }

/* 技法条（M5）：横向可滚的一排「技法段」 */
.art-lane { display: flex; align-items: center; gap: var(--sp-2); flex: none; padding: 4px 8px; margin-bottom: 6px; border-radius: var(--r-md); }
.art-lane-label { font-size: var(--fs-xs); color: var(--stone); flex: none; }
.art-cells { display: flex; align-items: center; gap: var(--sp-1); overflow-x: auto; flex: 1; min-width: 0; padding-bottom: 2px; }
.art-cell { display: inline-flex; align-items: center; gap: 3px; flex: none; padding: 2px 4px; border: 1px solid var(--hairline); border-radius: var(--r-md); background: var(--canvas); }
.art-cell em { font-style: normal; font-size: var(--fs-xs); color: var(--stone); white-space: nowrap; }
.art-cell .select-input { height: 22px; padding: 0 20px 0 6px; font-size: var(--fs-xs); width: auto; max-width: 132px; }
.hv-art { font-size: var(--fs-xs); color: var(--accent); border: 1px solid var(--hairline); border-radius: var(--r-sm); padding: 0 4px; }

/* 密度三档（M9）：紧凑 / 标准 / 宽松。只调控件高度与内边距 —— 布局结构不动，
   所以三档之间切换不会引起重排抖动（画布尺寸不变）。 */
.ed-density-compact .et-btn { height: 23px; min-height: 23px; padding: 0 7px; font-size: var(--fs-sm); }
.ed-density-compact .card.ed-toolbar { padding: 2px 6px; }
.ed-density-compact .ed-taskbar { min-height: 30px; padding: 2px 6px; }
.ed-density-compact .ed-status { gap: var(--sp-3); }
.ed-density-compact .ed-menubar-card { padding: 1px 6px; }
.ed-density-roomy .et-btn { height: 30px; min-height: 30px; padding: 0 11px; font-size: var(--fs-md); }
.ed-density-roomy .card.ed-toolbar { padding: 7px 10px; }
.ed-density-roomy .ed-taskbar { min-height: 40px; padding: 6px 10px; }
.ed-density-roomy .ed-status { gap: var(--sp-4); }

/* 悬停工具条（M3）：fixed 定位，不参与舞台布局（卷帘高度不会因为它抖动） */
.hv-bar { position: fixed; z-index: var(--z-overlay); display: flex; align-items: center; gap: 3px; padding: 3px 5px;
  background: var(--canvas); border: 1px solid var(--hairline); border-radius: var(--r-md); box-shadow: var(--shadow-lg);
  animation: hvIn var(--motion-fast) var(--ease-out); }
@keyframes hvIn { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
.hv-name { font-size: var(--fs-xs); font-weight: 700; color: var(--ink); font-family: var(--mono); padding: 0 2px; }
.hv-vel { font-size: var(--fs-xs); color: var(--stone); font-family: var(--mono); }
.hv-btn { display: inline-flex; align-items: center; justify-content: center; min-width: 22px; height: 22px; padding: 0 5px;
  border: 1px solid transparent; border-radius: var(--r-sm); background: transparent; color: var(--slate); font-size: var(--fs-xs); cursor: pointer;
  transition: background var(--motion-fast) var(--ease-out), color var(--motion-fast) var(--ease-out); }
.hv-btn:hover { background: var(--surface-soft); color: var(--ink); }
.hv-btn.on { background: var(--accent); border-color: var(--accent); color: var(--on-accent); }
.hv-btn.danger { color: var(--error); }
.hv-sep { width: 1px; height: 15px; background: var(--hairline); margin: 0 2px; }
.hv-multi { font-size: var(--fs-xs); color: var(--stone); padding-left: 4px; }

/* 状态栏右侧的小按钮 */
.st-btn { display: inline-flex; align-items: center; gap: var(--sp-1); height: 20px; padding: 0 7px; border: 1px solid var(--hairline); border-radius: var(--r-sm); background: var(--canvas); color: var(--slate); font-size: var(--fs-xs); cursor: pointer; transition: background var(--motion-fast) var(--ease-out), color var(--motion-fast) var(--ease-out); }
.st-btn:hover { color: var(--ink); background: var(--surface-soft); }
.st-btn.on { color: var(--ink); border-color: var(--accent); }
/* 快捷键一览 */
/* 两列（不 auto-fit）：四组正好 2×2，不会出现「第三列空着、第四组掉到第二行」 */
.ed-keys { width: min(700px, 94vw); }
.keys-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--sp-3) var(--sp-5); max-height: 62vh; overflow-y: auto; }
.keys-h { font-size: var(--fs-xs); font-weight: 700; color: var(--stone); letter-spacing: .02em; margin-bottom: 4px; }
.keys-row { display: flex; align-items: baseline; gap: var(--sp-2); font-size: var(--fs-sm); color: var(--slate); padding: 2px 0; }
.keys-row kbd { flex: none; min-width: 96px; text-align: center; font-family: var(--mono); font-size: var(--fs-xs); color: var(--ink); background: var(--surface-soft); border: 1px solid var(--hairline); border-bottom-width: 2px; border-radius: var(--r-sm); padding: 1px 6px; }

/* P1-2 和弦轨 */
.chord-lane { display: flex; align-items: center; gap: var(--sp-2); margin-bottom: 6px; }
.chord-lane-label { font-size: var(--fs-xs); color: var(--stone); flex: none; }
.chord-cells { display: flex; gap: 2px; overflow-x: auto; flex: 1; min-width: 0; padding-bottom: 2px; }
.chord-cell { display: inline-flex; flex-direction: column; align-items: center; gap: 1px; min-width: 46px; padding: 2px 6px; border: 1px solid var(--hairline); border-radius: var(--r-sm); background: var(--canvas); cursor: pointer; flex: none; }
.chord-cell:hover { background: var(--surface-soft); }
.chord-cell em { font-style: normal; font-size: var(--fs-xs); color: var(--stone); line-height: 1.1; }
.chord-cell b { font-size: var(--fs-xs); color: var(--ink); line-height: 1.2; }
.chord-cell.manual { border-color: var(--accent); }

/* M0 收尾（§6.4）：谱面底图控制条 */
.ul-panel { display: flex; align-items: center; gap: var(--sp-3); flex-wrap: wrap; padding: 4px 8px; margin-bottom: 6px; border-radius: var(--r-md); }
.ul-f { display: inline-flex; align-items: center; gap: var(--sp-1); color: var(--stone); flex: none; font-size: var(--fs-xs); }
.ul-f input[type="range"] { width: 96px; }
.ul-f em { font-style: normal; color: var(--ink); font-family: var(--mono); min-width: 34px; text-align: right; }
.ul-panel .sp { flex: 1; }

/* 钢琴卷帘右键菜单 */
.ctx-mask { position: fixed; inset: 0; z-index: var(--z-ctx); }
.ctx-menu { position: fixed; min-width: 196px; background: var(--surface); border: 1px solid color-mix(in srgb, var(--ornament) 32%, var(--hairline)); border-radius: var(--r-md); box-shadow: var(--shadow-lg); padding: var(--sp-1); backdrop-filter: var(--glass-blur); display: flex; flex-direction: column; gap: 2px; overflow-y: auto; overscroll-behavior: contain; }
.ctx-item { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3); width: 100%; text-align: left; border: none; background: transparent; color: var(--text); padding: var(--sp-2) var(--sp-3); border-radius: var(--r-sm); font-size: var(--fs-md); cursor: pointer; transition: background var(--dur-1); }
.ctx-item:hover, .ctx-item.on { background: color-mix(in srgb, var(--accent-sapphire) 13%, var(--surface)); color: var(--text); }
.ctx-item.danger { color: var(--error); }
.ctx-k { color: var(--text3); font-size: var(--fs-xs); font-family: var(--font-num); flex: none; }
.ctx-arrow { color: var(--stone); font-size: var(--fs-xs); line-height: 1; }
.ctx-check { color: var(--accent); font-size: var(--fs-sm); }
.ctx-menu {max-width:calc(100vw - 16px);box-sizing:border-box}
.ctx-menu .ctx-item {flex:none}
.ctx-menu .ctx-item:disabled {opacity:.45;cursor:not-allowed}
.ctx-menu .ctx-item:focus-visible {outline:2px solid var(--brand);outline-offset:-2px}
/* ★ 菜单本体允许滚动（max-height 由 ctxMenuStyle 按窗口算）：旧版把高度猜成 402，
   真实约 780，于是窗口下半部右键时底部几百像素落在窗口外、永远点不到。 */
.ctx-menu.ctx-sub-fixed { position: fixed; z-index: calc(var(--z-ctx) + 1); min-width: 158px; max-height: 60vh; overflow-y: auto; }
.ctx-sep { height: 1px; background: var(--hairline); margin: 3px 6px; }
.ed-menubar-card { margin-bottom: var(--sp-1); border-radius: var(--r-md); }
/* 参考 Ableton / Bitwig 的 popover：高级工具面板靠右悬浮，不再横跨整个画布 */
.ed-adv { left: auto; right: 0; width: min(920px, calc(100vw - 360px)); max-height: 64vh; overflow-y: auto; grid-template-columns: repeat(4, minmax(0, 1fr)); }
@media (max-width: 1100px) { .ed-adv { width: calc(100vw - 40px); grid-template-columns: repeat(2, minmax(0, 1fr)); } }
/* 高级工具浮层：紧凑双列、可拖动，减少遮挡 */
.ed-adv { position: fixed !important; left: auto; right: var(--sp-4); top: calc(var(--topbar-h) + 58px); width: min(540px, calc(100vw - 120px)) !important; max-height: 70vh; overflow-y: auto; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--sp-2); padding: var(--sp-2); }
.adv-drag { grid-column: 1 / -1; display: flex; align-items: center; gap: var(--sp-2); padding: var(--sp-1) var(--sp-2); border: 1px solid var(--hairline); border-radius: var(--r-sm); background: var(--surface-soft); color: var(--text2); cursor: grab; user-select: none; position: sticky; top: calc(var(--sp-2) * -1); z-index: 2; }
.adv-drag:active { cursor: grabbing; }
.adv-drag b { font-size: var(--fs-xs); font-weight: 600; color: var(--text); }
.adv-grip { color: var(--accent-sky); letter-spacing: 2px; font-size: var(--fs-sm); }
.adv-move { flex:1;min-width:0;display:flex;align-items:center;gap:var(--sp-2);border:0;color:inherit;background:transparent;cursor:grab;touch-action:none; }
.adv-move:active { cursor:grabbing; }
.adv-close { border: 0; background: transparent; color: var(--text3); cursor: pointer; padding: 0; display: grid; place-items: center; }
.adv-close:hover { color: var(--text); }
.ed-adv .adv-row { min-width: 0; padding: var(--sp-1) var(--sp-2); border: 1px solid var(--hairline); border-radius: var(--r-sm); background: color-mix(in srgb, var(--surface) 46%, transparent); gap: var(--sp-1) var(--sp-1); align-content: flex-start; }
.ed-adv .adv-row > .et-label:first-child { flex: 0 0 100%; font-size: var(--fs-xs); margin-bottom: 0; }
.ed-adv .adv-row .et-btn { height: 21px; min-height: 21px; padding: 0 6px; font-size: var(--fs-xs); }
.ed-adv .adv-row .select-input, .ed-adv .adv-row .num-input { height: 21px; font-size: var(--fs-xs); }

.auto-save-btn { gap: var(--sp-2); }
.ed-menubar-card button { white-space:nowrap; }
.ed-presets { max-width:100%; overflow-x:auto; }
.ed-menubar-card :deep(.mb-pop) { max-height:min(48vh,360px); overflow-y:auto; }
.ed-menubar-card :deep(.mb-item) { white-space:normal; }
@media (max-width: 1180px), (max-height: 740px) {
  .edit-view { padding:var(--sp-1) var(--sp-2) 0; }
  .ed-menubar-card { padding:var(--sp-1); }
  .insp-tab { flex-basis:auto; }
  .ed-taskbar { scrollbar-width:thin; }
}
.auto-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--stone); box-shadow: 0 0 0 3px color-mix(in srgb, var(--stone) 10%, transparent); flex: none; }
.auto-dot.on { background: var(--t-ok); box-shadow: 0 0 0 3px color-mix(in srgb, var(--t-ok) 16%, transparent); }
.auto-save-on { border-color: color-mix(in srgb, var(--t-ok) 45%, var(--hairline)); background: color-mix(in srgb, var(--t-ok) 9%, transparent); }


.track-edit-row { display:flex; align-items:center; gap:var(--sp-1); margin-top:6px; }
.track-swatch { width:14px; height:14px; border-radius:var(--r-sm); border:1px solid var(--hairline); flex:none; }
.track-name-input { flex:1; min-width:0; height:24px; padding:2px 6px; border:1px solid var(--hairline); border-radius:var(--r-sm); background:var(--canvas); color:var(--ink); font-size:var(--fs-sm); }
.track-name-input:focus { border-color:var(--accent); outline:none; }
.color-btn { width:24px; height:24px; border:1px solid var(--hairline); border-radius:var(--r-sm); background:var(--canvas); color:var(--slate); cursor:pointer; }
.color-btn.on { border-color:var(--accent); color:var(--accent); }
.track-color-pop { display:grid; grid-template-columns:repeat(8,1fr); gap:var(--sp-1); padding:6px; margin-top:5px; border:1px solid var(--hairline); border-radius:var(--r-sm); background:var(--surface); }
.track-color-chip { width:100%; aspect-ratio:1; border:1px solid color-mix(in srgb, var(--hairline) 80%, transparent); border-radius:var(--r-sm); cursor:pointer; }
.track-color-chip:hover { transform:scale(1.12); }
.track-color-reset { grid-column:span 8; height:22px; border:1px solid var(--hairline); border-radius:var(--r-sm); background:var(--canvas); color:var(--slate); font-size:var(--fs-xs); cursor:pointer; }
.et-swatch { width:9px; height:9px; border-radius:var(--r-sm); flex:none; }

/* The roll is the main workspace in both normal and work mode. */
.work-edit .edit-view { padding: var(--sp-1) var(--sp-2) 0; }
.edit-view .ed-taskbar { order: 1; margin: var(--sp-1) 0 0; padding-block: 2px; }
.edit-view :is(.ed-toolbar,.ed-status,.ed-taskbar,.ed-step-group) {
  scrollbar-width: thin; scrollbar-color: var(--border-strong) transparent;
}
.ed-welcome {
  flex: 1 1 0; display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: var(--sp-3); padding: var(--sp-4); min-height: min-content;
  background: radial-gradient(ellipse at center, color-mix(in srgb,var(--accent) 6%,transparent),transparent 66%), var(--surface);
}
.ed-welcome b { color: var(--ink); font-size: var(--fs-lg); }
.ed-welcome p { margin: 0; color: var(--stone); }
.ed-welcome-actions { display: flex; align-items: center; justify-content: center; gap: var(--sp-2); flex-wrap: wrap; margin-top: var(--sp-1); }
.ed-welcome-roll {
  display: flex; gap: 2px; padding: 3px; border-radius: var(--r-md); background: var(--hairline);
  border: 1px solid var(--hairline); box-shadow: 0 5px 18px color-mix(in srgb, var(--accent) 9%, transparent);
}
.ed-welcome-roll span { position: relative; width: 11px; height: 36px; border-radius: var(--r-sm); background: var(--canvas); }
.ed-welcome-roll span:nth-child(4) { background: var(--accent); }
.ed-welcome-roll span:is(:nth-child(1),:nth-child(2),:nth-child(4),:nth-child(5),:nth-child(6))::after {
  content: ''; width: 7px; height: 20px; position: absolute; z-index: 1; right: -4px;
  background: var(--slate); border-radius: 0 0 var(--r-sm) var(--r-sm);
}
@media (max-width:1180px), (max-height:740px) {
  .ed-menubar-card :deep(.ed-menubar) { padding-block: 0; }
  .ed-menubar-card :deep(.mb-btn) { padding-block: 2px; min-height: 24px; }
  .ed-menubar-card .ed-presets { display: none; }
  .edit-view .ed-status { gap: var(--sp-2); margin-top: 2px; min-height: 28px; }
}
</style>
