<script setup>
import { previousMidi } from '../core/studio_checkpoints.js';
import { rememberEdit, reflectEdit, forgetEdits } from '../core/studio_history.js';
import { syncMidiLanes } from '../core/arrange.js';
import { midiLanesLocked } from '../core/studio_tracks.js';
import { themeColor, trackColorOf, TRACK_FALLBACK } from '../core/palette.js';
// 可编辑钢琴卷帘：选择 / 画笔 / 橡皮 · 拖拽移动 · 缩放平移 · 撤销重做
import { buildChannelState } from '../core/midi.js';
import { ref, shallowRef, reactive, computed, watch, onMounted, onBeforeUnmount, onActivated, onDeactivated, nextTick, toRaw } from 'vue';
import { useAppStore } from '../stores/app';
import { ensureAudio } from '../audio.js';

const app = useAppStore();
const state = app;
const currentSong = computed(() => app.currentSong);
import { KEY_NAME, noteName, clamp } from '../core/util.js';
import { t } from '../core/i18n.js';
import { snapToPcs, scalePitchClasses } from '../core/scale.js';
// 乐谱视图要用「按音符分布猜调号」（与乐谱页同一套）
import { detectSf } from '../core/score.js';
// P1-6：帧吸附（时间域；23.976/29.97 与变速曲目都正确）
import { snapTickToFrame } from '../core/frame_snap.js';
// P1-13 B3：弯音（PB）泳道与通用曲线换算共用 curve_engine
import { bendToUnit, unitToBend } from '../core/curve_engine.js';
// P1-13 B4：跟随播放的视口滚动（策略在 core/editor_nav.js，纯逻辑可测）
import { followViewTick } from '../core/editor_nav.js';
// P0-6b：变拍号的网格/谱面分段布局（C4 TimelineModel）
import { timelineOfSong, iterBars } from '../core/timeline.js';
/* 手写笔 / 触控（M9 收尾）：掌侧误触、第二根手指、长按=右键、笔压当力度 */
import { penPressure, makeLongPress } from '../core/pointer.js';
import { pointerDrag } from '../core/direct-manipulation.js';
import { restoreLyrics } from '../core/lyrics_snapshot.js';
import { clipEdge, groupDelta, moveController, projectNotes, samePose, VELOCITY_LANE, firstOnset, velocityStroke } from '../core/editor_gesture.js';

const props = defineProps({
  tool: { type: String, default: 'select' },      // select | pencil | erase | mute | pan
  locked: Boolean,
  snapRatio: { type: Number, default: 0.0625 },   // 拍的比例（0=关）
  frameSnap: { type: Object, default: null },     // P1-6：{ fps } 非空时按帧（时间域）吸附，优先于拍比例
  followPlay: { type: Boolean, default: false },  // P1-13 B4：播放时自动滚动，让播放头留在可视区
  trackIndex: { type: Number, default: 0 },
  ccEnabled: { type: Boolean, default: false },   // 是否显示 CC 泳道
  ccNumber: { type: Number, default: 11 },        // CC 控制器编号
  // 步进输入（M4）：开启后画笔不在「点哪落哪」，而是落在**步进指针**上并自动前进
  stepOn: { type: Boolean, default: false },
  stepTicks: { type: Number, default: 120 },   // 每步长度（tick）
  editTracks: { type: Array, default: () => [] },  // 跨轨编辑：额外的轨道下标（当前轨始终参与）
  scaleSpec: { type: Object, default: null },     // { root, type, custom } 调内编辑用的音阶；空则按曲目自动判断
  scaleMode: { type: String, default: 'off' },    // off | highlight（高亮调内音） | constrain（约束到调内音）
  chordTrack: { type: Array, default: () => [] }, // P1-2 和弦轨 [{ tick, endTick, pcs }]；约束时并入当前小节的调内音
  ksMap: { type: Object, default: () => ({}) },   // Key Switch 映射 { midi: 技法名 }
  audio: { type: Object, default: null },         // 音频波形 { data: Float32Array, rate: number }
  cc2Enabled: { type: Boolean, default: false },  // 第二条 CC 泳道
  cc2Number: { type: Number, default: 1 },
  ccMode: { type: String, default: 'free' },      // free | line | curve
  defaultVelocity: { type: Number, default: 80 }, // 新音符默认力度
  colorMode: { type: String, default: 'track' },  // track | pitch | velocity | selection | scale
  /**
   * 渲染/编辑模式：piano=钢琴卷帘（默认） / score=五线谱。
   *
   * ★ 乐谱不是「另一个页面」而是**同一份数据的另一种视图**：选择、撤销栈、吸附、
   *   播放头、量化/移调/删除这些操作全部复用，所以两个视图里改的都是同一批音符对象。
   */
  view: { type: String, default: 'piano' },
  /**
   * 识谱校对底图（M0 收尾，§6.4）：把**原谱页图**半透明垫在网格下面，
   * 让"认出来的音符"和"谱面上印的音符"肉眼对齐，边看边改。
   * `{ el: HTMLImageElement, opacity: 0..1, dx, dy: px, beats: 图片宽度占多少拍 }`
   */
  underlay: { type: Object, default: null },
});
const emit = defineEmits(['select', 'modify', 'zoom', 'ctxmenu', 'hover', 'step']);

// 音符试听：点击/画音符即响一声，不再只能整段播放。
// 用 synth.preview 而不是播放器，避免抢走当前走带；连续点击有 45ms 节流。
let _lastAudition = 0;
function auditionNote(midi, vel, note = null) {
  const now = performance.now();
  if (now - _lastAudition < 45) return;
  _lastAudition = now;
  try {
    const tr = curTrack();
    const { player, synth } = ensureAudio();
    const ch = note?.ch ?? tr?.ch ?? 0;
    const tick = note?.start ?? (player.playing ? player.currentTick() : player.pausedTick) ?? 0;
    const state = song()?.chanStateAt?.(ch, tick);
    synth.preview(clamp(Math.round(midi), 0, 127), state?.program ?? tr?.program ?? 0,
      clamp(Math.round(vel || 90), 1, 127), 0.32, { ch, bank: state?.bank ?? 0 });
  } catch (e) {}
}

const wrap = ref(null);
const canvas = ref(null);
const ruler = ref(null);
const keys = ref(null);
const previewPitch = ref(null);
const meterText = ref('');
const ccCanvas = ref(null);
const ccCanvas2 = ref(null);
let ctx2d = null;
const CC_LANE_H = 96;
const CC_NAMES = { 1: 'Modulation', 2: 'Breath', 4: 'Foot', 5: 'Portamento', 7: 'Volume', 8: 'Balance', 10: 'Pan', 11: 'Expression', 64: 'Sustain', 65: 'Sostenuto', 66: 'Sostenuto2', 67: 'Soft', 68: 'Legato', 71: 'Resonance', 74: 'Brightness', 91: 'Reverb', 93: 'Chorus' };

/* ---------------- 视图状态 ---------------- */
const zoom = ref(1);            // 缩放倍率
const viewTick = ref(0);        // 左边缘 tick
const viewTop = ref(60);        // 顶部显示音高（最高，始终按半音对齐）
const selection = reactive(new Set());  // 选中的音符对象引用

const pxPerBeat = computed(() => 22 * zoom.value);
const pxPerTick = computed(() => pxPerBeat.value / (song()?.tpb || 480));
const rowH = computed(() => Math.max(8, Math.min(21, Math.round(12 * zoom.value))));
/* 卷帘高度：填满舞台可用高度（扣掉 CC 车道），让卷帘像 DAW 一样铺满窗口而非固定 420px */
const H = ref(420);
let centerEmptyRoll = true;
let pitchScroll = 0;
function availH() {
  const el = wrap.value;
  const lanes = (props.ccEnabled ? CC_LANE_H : 0) + (props.ccEnabled && props.cc2Enabled ? CC_LANE_H : 0);
  const avail = (el ? el.clientHeight : 0) - lanes;
  // A compact visible roll may be shorter than 180 px. Retain the last
  // measured height only while the editor is hidden.
  return avail > 0 ? Math.round(avail) : H.value;
}

function resizeRoll(height) {
  if (height === H.value) return;
  if (height < H.value && props.view !== 'score' && selection.size) {
    // Reveal only the rows about to be clipped. Preserve horizontal position,
    // zoom and unrelated selections the user already scrolled away from.
    const width = wrap.value.clientWidth;
    let low = 128, high = -1;
    for (const n of selection) {
      const y = midiToY(n.midi);
      if (y < 0 || y >= H.value || tickToX(n.end) <= 0 || tickToX(n.start) >= width) continue;
      low = Math.min(low, n.midi);
      high = Math.max(high, n.midi);
    }
    if (high >= 0) {
      const rows = Math.max(1, Math.floor(height / rowH.value));
      viewTop.value = Math.min(viewTop.value, Math.max(high, low + rows - 1));
    }
  }
  H.value = height;
  if (centerEmptyRoll && !song()?.tracks.some(tr => tr.notes.length)) centerMiddleC();
  else viewTop.value = topForViewport(viewTop.value);
  markDirty();
}

function song() { return (currentSong.value && currentSong.value.song) || null; }
function curTrack() {
  const s = song(); if (!s) return null;
  return s.tracks[props.trackIndex] || null;
}
/* ---------------- 跨轨编辑（M5b） ----------------
   勾选若干轨后，这些轨的音符一起显示、一起命中、一起选中、一起被批量工具处理。
   撤销必须走**全量快照**（ti = -1）：普通快照只存当前轨，跨轨改动会漏。
   乐谱视图仍是单轨（谱面排版本来就按一轨一行），这里只管卷帘/鼓组。 */
function editTrackList() {
  const s = song(); if (!s) return [];
  const idx = [props.trackIndex];
  for (const i of (props.editTracks || [])) if (i !== props.trackIndex) idx.push(i);
  return idx.filter((i) => s.tracks[i]).map((i) => s.tracks[i]);
}
function isMultiEdit() { return (props.editTracks || []).length > 0; }
function ensureWritable(index) {
  const s=song();
  if(!s)return false;
  const ids=index===undefined?[props.trackIndex,...(props.editTracks||[])]:
    index<0?s.tracks.map((tr,i)=>i):[index];
  if(!midiLanesLocked(s,ids))return true;
  app.toast(t('轨道已锁定'),'warn');
  return false;
}
function topForViewport(pitch) {
  const bottomLimit = Math.min(127, Math.max(0, Math.floor(H.value / rowH.value) - 1));
  return clamp(Math.round(pitch), bottomLimit, 127);
}
function centerMiddleC() {
  viewTop.value = topForViewport(60 + H.value * 0.55 / rowH.value - 0.5);
}
/* Center the available pitches, including middle C in an empty project. */
function computeRange() {
  const s = toRaw(song());
  if (!s) { viewTop.value = 60; return; }
  let lo = 127, hi = 0;
  for (const tr of s.tracks) for (const n of tr.notes) {
    if (n.midi < lo) lo = n.midi;
    if (n.midi > hi) hi = n.midi;
  }
  centerEmptyRoll = hi < lo;
  pitchScroll = 0;
  if (centerEmptyRoll) { centerMiddleC(); return; }
  const rows = Math.floor(H.value / rowH.value);
  const center = (lo + hi) / 2;
  const top = hi - lo >= rows ? hi + 2 : center + (rows - 1) / 2;
  viewTop.value = topForViewport(top);
}
/* 轨道着色：轮转 8 个轨道色令牌 */
function noteColor(i, pal) { return pal.tracks[((i % pal.tracks.length) + pal.tracks.length) % pal.tracks.length]; }
/* 音高着色：12 个音级各一色（同名音全曲同色，便于看调性/声部走向）；
   饱和度/亮度取自主题令牌，保证深色底也看得清 */
const PITCH_HUES = [8, 345, 300, 275, 240, 225, 205, 187, 160, 85, 38, 0];
function pitchColor(midi, pal) {
  const i = ((midi % 12) + 12) % 12;
  return 'hsl(' + PITCH_HUES[i] + ', ' + pal.noteS + ', ' + pal.noteL + ')';
}
/* 力度着色：低力度冷色（蓝）→ 高力度暖色（红） */
function velColor(v, pal) {
  const k = Math.max(0, Math.min(1, (Number(v) || 0) / 127));
  return 'hsl(' + Math.round(210 - k * 210) + ', ' + pal.noteS + ', ' + pal.noteL + ')';
}
// Canvas normalises opaque sRGB fills (including pitch/velocity HSL) to hex.
function lightFill(hex) {
  if (!hex.startsWith('#') || hex.length !== 7) return false;
  const rgb = Number.parseInt(hex.slice(1), 16);
  const luma = 0.26 * (rgb >> 16) + 0.64 * ((rgb >> 8) & 255) + 0.1 * (rgb & 255);
  return luma > 142;
}
function cssVar(name, fb) {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fb;
  } catch (e) { return fb; }
}
/* 一次性解析本轮绘制所需的全部颜色令牌（避免在逐音符循环里反复 getComputedStyle）。
   结果按主题缓存：主题切换由 applyTheme 写 documentElement 的内联样式触发，
   用 MutationObserver 失效即可 —— 否则每帧 ~30 次 getComputedStyle 会让整个应用发烫
   （实测后台保活时 getComputedStyle 调用量达 5000+/秒）。 */

let _pal = null;
function buildPalette() {
  const tracks = [];
  for (let i = 1; i <= 8; i++) tracks.push(cssVar('--track-' + i, TRACK_FALLBACK[i - 1]));
  const ink = cssVar('--ink', '#222b3a');
  const canvas = cssVar('--canvas', '#ffffff');
  const dark = lightFill(themeColor('--ink-strong', ink));
  return {
    canvas, ink,
    lightInk: dark ? ink : canvas,
    darkInk: dark ? canvas : ink,
    blackKey: themeColor('--glass-dark', ink),
    surface: cssVar('--surface', '#f7f8fa'),
    hair: cssVar('--hairline', 'rgba(10,10,10,.1)'),
    border2: cssVar('--border-strong', 'rgba(10,10,10,.18)'),
    stone: cssVar('--stone', 'rgba(10,10,10,.4)'),
    steel: cssVar('--steel', '#c9ccd2'),
    rowAlt: cssVar('--row-alt', 'rgba(10,10,10,0.028)'),
    tint: cssVar('--tint', 'rgba(20,86,240,0.06)'),
    tintStrong: cssVar('--tint-strong', 'rgba(20,86,240,0.20)'),
    sel: cssVar('--sel', '#ff5530'),
    playhead: cssVar('--playhead', '#ff5530'),
    playheadSoft: cssVar('--playhead-soft', 'rgba(255,85,48,0.16)'),
    curve: cssVar('--curve', '#4f8ef7'),
    ksBg: cssVar('--ks-bg', 'rgba(245,158,11,0.18)'),
    ksFg: cssVar('--ks-fg', '#b45309'),
    cc: cssVar('--cc', '#d4a017'),
    waveBg: cssVar('--wave-bg', 'rgba(20,86,240,0.05)'),
    waveBar: cssVar('--wave-bar', 'rgba(20,86,240,0.35)'),
    laneBg: cssVar('--lane-bg', 'rgba(10,10,10,0.03)'),
    noteS: cssVar('--note-s', '72%'),
    noteL: cssVar('--note-l', '52%'),
    tracks,
  };
}
function themeColors() {
  if (!_pal) _pal = buildPalette();
  return _pal;
}
function invalidatePalette() { _pal = null; }

// The ruler and keyboard sit outside the note canvas. They share its logical
// units and never consume a tick or obscure notes at the start of the song.
const blackPitches = new Set([1, 3, 6, 8, 10]);
const isBlack = midi => blackPitches.has(midi % 12);
function axisContext(el, width, height, dpr) {
  const w = Math.floor(width * dpr), h = Math.floor(height * dpr);
  if (el.width !== w) el.width = w;
  if (el.height !== h) el.height = h;
  const g = el.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, width, height);
  return g;
}
function drawKeys(pal) {
  const el = keys.value;
  if (!el?.clientWidth) return;
  const width = el.clientWidth, height = H.value, h = rowH.value;
  const g = axisContext(el, width, height, window.devicePixelRatio || 1);
  const hi = viewTop.value, lo = Math.max(0, hi - Math.ceil(height / h));
  const blackW = Math.round(width * 0.55);
  const leftShade = g.createLinearGradient(0, 0, width, 0);
  leftShade.addColorStop(0, pal.surface);
  leftShade.addColorStop(1, pal.canvas);
  g.fillStyle = leftShade; g.fillRect(0, 0, width, height);
  g.font = '600 10px "FuFumidi Mochi", monospace';
  g.textAlign = 'right'; g.textBaseline = 'middle';
  for (let m = hi; m >= lo; m--) {
    const y = midiToY(m), black = isBlack(m);
    if (m === previewPitch.value) {
      g.fillStyle = pal.tintStrong; g.fillRect(0, y, width, h);
      g.fillStyle = pal.sel; g.fillRect(width - 3, y, 3, h);
    }
    if (black) {
      g.fillStyle = pal.border2; g.fillRect(blackW, y + Math.floor(h / 2), width - blackW, 1);
      g.fillStyle = m === previewPitch.value ? pal.sel : pal.blackKey;
      g.beginPath(); g.roundRect(-3, y + 0.5, blackW + 3, h - 1, 2); g.fill();
      g.fillStyle = pal.lightInk; g.globalAlpha = 0.2;
      g.fillRect(0, y + 1, blackW - 2, 1); g.globalAlpha = 1;
    } else {
      if (!isBlack(m - 1)) {
        g.fillStyle = pal.border2; g.fillRect(0, y + h - 1, width, 1);
      }
      if (m % 12 === 0) {
        g.fillStyle = m === 60 ? pal.sel : pal.ink;
        g.fillText(noteName(m), width - 5, y + h / 2 + 0.5);
      }
    }
  }
  g.fillStyle = pal.border2; g.fillRect(width - 1, 0, 1, height);
}
function previewKey(e) {
  const rect = keys.value.getBoundingClientRect();
  if (e.clientX < rect.left || e.clientX >= rect.right || e.clientY < rect.top || e.clientY >= rect.bottom) return releaseKey();
  const y = e.clientY - rect.top;
  let midi = yToMidi(y);
  if (isBlack(midi) && e.clientX - rect.left >= rect.width * 0.55) {
    midi += y - midiToY(midi) < rowH.value / 2 ? 1 : -1;
  }
  if (midi < 0 || midi > 127) return releaseKey();
  if (previewPitch.value === midi) return;
  previewPitch.value = midi;
  auditionNote(midi, props.defaultVelocity);
  drawKeys(themeColors());
}
function releaseKey() {
  if (previewPitch.value == null) return;
  previewPitch.value = null;
  drawKeys(themeColors());
}
const keyGesture = pointerDrag({threshold:0,start:previewKey,move:previewKey,tap:releaseKey,commit:releaseKey,cancel:releaseKey});
let seekTick = null, followAfter = 0;
function manualNavigation() { followAfter = performance.now()+1600; }
function previewSeek(e) {
  const s = song();
  if (!s) return false;
  const rect = ruler.value.getBoundingClientRect();
  seekTick = clamp(Math.round(xToTick(clamp(e.clientX-rect.left,0,rect.width))),0,s.totalTicks);
  manualNavigation(); draw();
}
function endSeek() {
  const tick = seekTick;
  seekTick = null;
  if (tick != null && song()) app.seekSec(song().baseSec(tick));
  draw();
}
const rulerGesture = pointerDrag({start:previewSeek,move:previewSeek,tap:endSeek,commit:endSeek,
  cancel(){seekTick=null;draw();}});
function drawRuler(bars, pal, width, dpr) {
  const el = ruler.value;
  if (!el?.clientHeight) return;
  const h = el.clientHeight, g = axisContext(el, width, h, dpr);
  const current = bars.find(bar => bar.tick + bar.ticks > viewTick.value);
  meterText.value = current ? current.num + '/' + current.den : '';
  g.fillStyle = pal.surface; g.fillRect(0, 0, width, h);
  g.font = '600 10px "FuFumidi Mochi", monospace';
  g.textBaseline = 'middle';
  let prevLabel = -60;
  for (const bar of bars) {
    const x = Math.round(tickToX(bar.tick)), span = bar.ticks * pxPerTick.value;
    if (x > width || x + span < 0) continue;
    if (span / bar.num > 8) {
      g.fillStyle = pal.border2;
      for (let beat = 1; beat < bar.num; beat++) g.fillRect(Math.round(x + beat * span / bar.num), h - 5, 1, 5);
    }
    if (x < 0 || x - prevLabel < 33) continue;
    prevLabel = x;
    g.fillStyle = pal.stone; g.fillRect(x, h - 10, 1, 10);
    g.fillStyle = pal.ink; g.fillText(String(bar.bar + 1), x + 5, h / 2);
  }
  g.fillStyle = pal.border2; g.fillRect(0, h - 1, width, 1);
}

/* ---------------- 坐标换算 ---------------- */
function xToTick(x) { return viewTick.value + x / pxPerTick.value; }
function tickToX(t) { return (t - viewTick.value) * pxPerTick.value; }
function yToMidi(y) { return viewTop.value - Math.floor(y / rowH.value); }
function midiToY(m) { return (viewTop.value - m) * rowH.value; }
function snapTick(t) {
  const s = song(); if (!s) return Math.max(0, Math.round(t));
  // P1-6 帧吸附：按秒取整（23.976/29.97 等非整数帧率与变速曲目都正确），优先于拍比例
  if (props.frameSnap && props.frameSnap.fps) {
    try { return Math.max(0, Math.round(snapTickToFrame(timelineOfSong(s), t, props.frameSnap.fps))); } catch (e) { /* 回退拍吸附 */ }
  }
  if (!props.snapRatio) return Math.max(0, Math.round(t));
  const st = s.tpb * props.snapRatio;
  return Math.max(0, Math.round(t / st) * st);
}
/* 调内编辑（P0-1）：显式音阶优先，未配置时按音符直方图自动估计调式 */
let _autoScale = null;
function autoScale() {
  if (_autoScale) return _autoScale;
  const s = toRaw(song());
  if (!s) return { root: 0, type: 'major' };
  const hist = new Array(12).fill(0);
  for (const tr of s.tracks) for (const n of tr.notes) hist[((n.midi % 12) + 12) % 12]++;
  let root = 0, max = 0;
  for (let i = 0; i < 12; i++) if (hist[i] > max) { max = hist[i]; root = i; }
  const minor = hist[(root + 3) % 12] >= hist[(root + 4) % 12];
  _autoScale = { root: root % 12, type: minor ? 'minor' : 'major' };
  return _autoScale;
}
/** 当前生效的音阶：显式配置优先，否则用自动判断结果 */
function effScale() { return props.scaleSpec || autoScale(); }
/** 该 tick 所在小节的和弦音级（无和弦轨返回 null） */
function chordPcsAt(tick) {
  if (!props.chordTrack || !props.chordTrack.length) return null;
  for (const b of props.chordTrack) if (tick >= b.tick && tick < b.endTick) return b.pcs;
  return null;
}
/** 约束集合：音阶调内音 ∪ 该小节和弦音 */
function constrainPcsAt(tick) {
  const s = scalePitchClasses(effScale());
  const set = s ? new Set(s) : new Set();
  const c = chordPcsAt(tick);
  if (c && c.length) for (const p of c) set.add(p);
  return set;
}
function scaleSnapPitch(midi, tick) {
  if (props.scaleMode !== 'constrain') return midi;
  return snapToPcs(midi, constrainPcsAt(tick == null ? viewTick.value : tick));
}

/* ---------------- 撤销 / 重做 ---------------- */
const undoStack = [];
const redoStack = [];
/* 撤销栈的两道闸：条数上限 + 内存预算。
   整轨深拷贝（大曲目一份就可能是十几 MB）的旧上限是「80 份」，等于把内存交给曲目大小决定。
   · bytes 按快照载荷的 JSON 长度估算（cloneMeasured 顺手量出来，不额外遍历）；
   · 总预算 32MB，超了从最老的一份开始丢；
   · 单条超过 8MB 的「超大快照」最多留最近 2 条；
   · 最新一条即使自己就超预算也要留下（否则刚做完的编辑立刻不可撤销）。
   undo / redo 两个栈受同一套规则约束。 */
const HISTORY_LIMIT = 80;
const HISTORY_BUDGET_BYTES = 32 * 1024 * 1024;
const HISTORY_HUGE_BYTES = 8 * 1024 * 1024;
const HISTORY_HUGE_KEEP = 2;
const HISTORY_MIN_KEEP = 1;
/* 入栈序号用于拒绝手势中途已被外部编辑替换的旧快照。 */
let historySeq = 0;
/* 速度轨（M5）：tempoMap 不在 notes/ccs 快照里，所以快照要单独带一份 —— 否则改速度不可撤销。
   注意 secToTick/baseSec 是**闭包捕获了 tempoMap 那个数组对象**的，恢复时必须原地改数组
   （tm.length = 0 + push），换数组引用等于没改。 */
function tempoSnap() {
  const s = song();
  return (s && s.tempoMap) ? s.tempoMap.map((p) => ({ tick: p.tick, us: p.us, sec: p.sec })) : null;
}
function tempoRestore(s, arr) {
  if (!s || !arr || !s.tempoMap) return;
  const tm = s.tempoMap;
  tm.length = 0;
  for (const p of arr) tm.push({ ...p });
  if (tm[0]?.us) s.initialBpm = Math.round(60000000 / tm[0].us);
}
/* 深拷贝 + 体积估算一次做完：和原来的 clone 一样只走一遍 stringify/parse，
   字符串长度就是载荷的 JSON 体量（快照里没有多字节文本，UTF-16 长度≈字节数，够预算用）。 */
function cloneMeasured(v) {
  const json = JSON.stringify(v);
  return { value: JSON.parse(json), bytes: json.length };
}
function snapshotMeta(label, bytes, noteCount) {
  return { label: label || '编辑', at: Date.now(), bytes, noteCount };
}
/** 单轨快照（ti = 轨道下标） */
function makeTrackSnapshot(ti, label) {
  const tr = song()?.tracks?.[ti];
  if (!tr) return null;
  const track = cloneMeasured(tr);
  const tempo = tempoSnap();
  return {
    ti, tempo, track: track.value,
    ...snapshotMeta(label, track.bytes + (tempo?.length || 0) * 24, tr.notes.length),
  };
}
/** 一次快照包含完整轨道结构，覆盖新增、删除、歌词、弯音和音色事件。 */
function makeAllSnapshot(label) {
  const s = song();
  if (!s?.tracks) return null;
  const all = cloneMeasured(s.tracks);
  const layout = s.studioId ? cloneMeasured(s.arrange || null) : null;
  const tempo = tempoSnap();
  const noteCount = all.value.reduce((count, tr) => count + tr.notes.length, 0);
  return {
    ti: -1, tempo, all: all.value, layout,
    ...snapshotMeta(label, all.bytes + (layout?.bytes || 0) + (tempo?.length || 0) * 24, noteCount),
  };
}
/** 栈裁剪：条数上限 → 超大单条 → 总内存预算（都从最老开始丢） */
function trimHistoryStack(stack) {
  while (stack.length > HISTORY_LIMIT) stack.shift();
  let huge = 0;
  for (let i = stack.length - 1; i >= 0; i--) {
    if ((stack[i].bytes || 0) > HISTORY_HUGE_BYTES) {
      huge++;
      if (huge > HISTORY_HUGE_KEEP) stack.splice(i, 1);
    }
  }
  let total = 0;
  for (const s of stack) total += s.bytes || 0;
  while (total > HISTORY_BUDGET_BYTES && stack.length > HISTORY_MIN_KEEP) {
    total -= (stack.shift().bytes || 0);
  }
}
function pushSnapshot(stack, snap, record = true) {
  if (!snap) return false;
  stack.push(snap);
  historySeq++;
  trimHistoryStack(stack);
  if (record && stack === undoStack) {
    const owner = song();
    rememberEdit(owner,'midi',() => { if (owner === song()) undo(); },() => { if (owner === song()) redo(); },
      (doc,offset) => owner === song() && previousMidi(doc,undoStack.at(-1-offset)));
  }
  return true;
}
/** 记录「修改前」的轨道快照；label 只用于历史面板展示，不影响撤销语义 */
function pushState(label) {
  const tr = curTrack(); if (!tr || !ensureWritable()) return false;
  if (isMultiEdit()) { pushStateForTrack(-1, label); return true; }   // 跨轨：存全量，撤销才盖得住
  pushSnapshot(undoStack, makeTrackSnapshot(props.trackIndex, label));
  redoStack.length = 0;
  return true;
}
function afterEdit() {
  const s = song(), item = currentSong.value;
  if (!s || !item) return;
  // 维持「notes 按 start 升序」不变量：draw() 的视口裁剪用二分查找定位可见区间，
  // 新建/粘贴/拖动如果打乱顺序，新音符会落在窗口之外而整段画不出来（大文件尤其明显）。
  for (const tr of s.tracks) sortNotes(tr.notes);   // 跨轨编辑时别的轨也可能被改乱序
  // 重算曲长
  let totalTicks = 0;
  for (const tr of toRaw(s).tracks) for (const n of toRaw(tr.notes)) totalTicks = Math.max(totalTicks, n.end);
  s.chanStateAt = buildChannelState(s.tracks);
  s.playbackTailStart = totalTicks;
  s.totalTicks = Math.max(totalTicks + s.tpb, s.studioId ? 32 * s.tpb : 0, s.studioEndTick || 0);
  syncMidiLanes(s);
  s.midiLaneRevision = (s.midiLaneRevision || 0) + 1;
  s.totalSec = s.baseSec(s.totalTicks);
  // 小节数按 TimelineModel 分段算：变拍号时每段小节长度不同，不能拿第一条拍号一刀切
  {
    try { s.bars = Math.max(1, iterBars(timelineOfSong(s), 0, s.totalTicks).length); }
    catch (e) {
      const _s0 = (s.sigMap && s.sigMap[0]) || { num: 4, den: 4 };
      const _barLen = Math.max(1, Math.round(_s0.num * s.tpb * 4 / _s0.den));
      s.bars = Math.max(1, Math.ceil(s.totalTicks / _barLen));
    }
  }
  // 刷新播放器 + UI。
  // ★ 编辑一个音不应该把走带和循环区间重置：先在旧播放器上取回位置/循环/播放态，
  //   load 之后恢复。此前无条件 load + setLoop(整曲)，在循环里改音会被弹回曲首。
  const { player } = ensureAudio();
  const wasPlaying = !!player.playing;
  const keepTick = player.song ? (wasPlaying ? player.currentTick() : player.pausedTick) : 0;
  const keepLoop = !!player.loop;
  const keepLoopStart = player.loopStart || 0;
  const keepLoopEnd = player.loopEnd || 0;
  player.load(s);
  player.setScale(state.tempo);
  if (keepLoop && keepLoopEnd > keepLoopStart) player.setLoop(true, keepLoopStart, keepLoopEnd);
  else if (state.loop) player.setLoop(true, 0, s.totalTicks);
  if (keepTick > 0 && keepTick <= s.totalTicks) player.seekTick(keepTick);
  if (wasPlaying) { try { player.play(); } catch (e) {} }
  state.totalSec = s.totalSec;
  const byUid = new Map(state.tracks.filter(t => t.uid).map(t => [t.uid,t]));
  state.tracks = s.tracks.map((tr, i) => {
    const prev = (tr.uid ? byUid.get(tr.uid) : state.tracks[i]) || { ch:tr.ch, origProgram:tr.program, vol:1, pan:0, mute:false, solo:false,
      color:trackColorOf(tr, i, { total:s.tracks.length, seed:s.name || '' }) };
    return { ...prev, uid:tr.uid, index: i, name: tr.name, program: tr.program, isDrum: tr.isDrum, noteCount: tr.notes.length };
  });
  clearGhostSelection();
  // Undo replaces the track object. Never keep a keyboard cursor or displayed
  // velocity tied to an event from an obsolete snapshot.
  ccCursor.value=null;
  if(props.ccEnabled)ccDrawLane();
  emit('modify');
  draw();
}
function clearGhostSelection() {
  if (!selection.size) return;
  const stale = new Set(selection);
  for (const tr of song()?.tracks || []) {
    for (const n of tr.notes) {
      stale.delete(n);
      if (!stale.size) return;
    }
  }
  for (const n of stale) selection.delete(n);
}
function lyricsEntry(rows) {
  const bytes=rows.reduce((sum,row)=>sum+row.events.length*2+32,0);
  return { ti:-1, lyrics:rows, ...snapshotMeta(t('歌词'),bytes,0) };
}
function recordLyrics(owner, rows) {
  if (!rows?.length || owner!==song() || owner.studioId) return;
  pushSnapshot(undoStack,lyricsEntry(rows),false);
  redoStack.length=0;
  emit('modify');
}
function restoreHistory(from, to) {
  const s = song();
  const st = from[from.length - 1];
  if (!s || !st || (st.ti >= 0 && !s.tracks[st.ti])) return;
  if (previewBase) cancelPreview();
  if (st.lyrics) {
    const previous=restoreLyrics(s,st.lyrics);
    if (!previous) return;
    pushSnapshot(to,lyricsEntry(previous),false);
    from.pop();
    emit('modify');
    draw();
    return;
  }
  const current = st.ti < 0 ? makeAllSnapshot(st.label) : makeTrackSnapshot(st.ti, st.label);
  if (!pushSnapshot(to, current, false)) return;
  reflectEdit(s,'midi',from === undoStack ? 'undo' : 'redo');
  from.pop();
  if (st.ti < 0) {
    s.tracks.splice(0, s.tracks.length, ...st.all);
    if (st.layout) s.arrange = st.layout.value;
  } else {
    s.tracks[st.ti] = st.track;
  }
  tempoRestore(s, st.tempo);
  selection.clear();
  afterEdit();
  nextTick(ccDrawLane);
}
function undo() { restoreHistory(undoStack, redoStack); }
function redo() { restoreHistory(redoStack, undoStack); }

/* ---------------- 编辑操作 ---------------- */
function addNote(tick, midi, len) {
  const tr = curTrack(); if (!tr) return;
  if (!pushState('添加音符')) return 0;
  tr.notes.push({ start: Math.round(tick), end: Math.round(tick + len), midi: clamp(scaleSnapPitch(Math.round(midi), tick), 0, 127), vel: clamp(Math.round(props.defaultVelocity), 1, 127) });
  afterEdit();
}
function deleteNotes(arr) {
  if(!arr.length)return;
  const remove=new Set(arr.map(toRaw));
  const edits=[];
  for(const tr of editTrackList()){
    const keep=tr.notes.filter(n=>!remove.has(toRaw(n)));
    if(keep.length!==tr.notes.length)edits.push({tr,keep});
  }
  if(!edits.length)return;
  if (!pushState('删除音符')) return 0;
  for(const {tr,keep} of edits)tr.notes=keep;
  afterEdit();emit('select');
}
function moveNotes(arr, dTick, dMidi) {
  if(!arr.length||!curTrack())return;
  const constrain=props.scaleMode==='constrain'&&dMidi?
    (m,tick)=>clamp(snapToPcs(m,constrainPcsAt(tick)),0,127):null;
  const next=projectNotes(arr,'move',dTick,dMidi,0,constrain);
  if(next.every((n,i)=>samePose(n,arr[i]))||!pushState('移动'))return;
  arr.forEach((n,i)=>Object.assign(n,next[i]));
  const anchor=next[0],width=canvas.value.clientWidth;
  if(tickToX(anchor.start)<0||tickToX(anchor.start)>=width)
    viewTick.value=Math.max(0,anchor.start-width*.5/pxPerTick.value);
  if(midiToY(anchor.midi)<0||midiToY(anchor.midi)+rowH.value>H.value)
    viewTop.value=topForViewport(anchor.midi+H.value*.5/rowH.value);
  manualNavigation();
  afterEdit();emit('select');ccDrawLane();
}
function quantize(arr, ratio) {
  const tr = curTrack(); if (!tr || !arr.length) return;
  const s = song(); const st = (s.tpb * (ratio || props.snapRatio)) || 1;
  if (!pushState('量化')) return 0;
  for (const n of arr) {
    const q = tick => Math.max(0, Math.round(tick / st) * st);
    const ns = q(n.start), ne = q(n.end);
    n.start = ns; n.end = Math.max(ns + 1, ne);
  }
  afterEdit();
}
function transpose(arr, d) {
  const tr = curTrack(); if (!tr || !arr.length) return;
  if (!pushState('移调')) return 0;
  for (const n of arr) n.midi = clamp(n.midi + d, 0, 127);
  afterEdit();
}
function velRamp(arr, dir) {
  const tr = curTrack(); if (!tr || arr.length < 2) return;
  if (!pushState('力度')) return 0;
  const sorted = arr.slice().sort((a, b) => a.start - b.start);
  sorted.forEach((n, i) => { n.vel = clamp(Math.round(n.vel + dir * i), 1, 127); });
  afterEdit();
}
/* 音符数组按 start 升序（同起点按音高）：仅在已乱序时才真正排序，代价 O(n) 检查 */
function sortNotes(ns) {
  for (let i = 1; i < ns.length; i++) {
    if (ns[i].start < ns[i - 1].start) { ns.sort((a, b) => a.start - b.start || a.midi - b.midi); return; }
  }
}
/* 静音：仅影响发声与显示，不改动力度/时值（撤销可回退） */
function toggleMute(n) {
  const tr = curTrack(); if (!tr || !n) return;
  if (!pushState('静音')) return 0;
  n.muted = !n.muted;
  afterEdit();
}
function setSelMuted(on) {
  const tr = curTrack(); if (!tr || !selection.size) return;
  if (!pushState('静音')) return 0;
  for (const n of selection) n.muted = !!on;
  afterEdit();
}
/* 选区静音状态：全静音返回 true，全不静音返回 false，混合返回 null */
function selMuted() {
  if (!selection.size) return null;
  let on = 0;
  for (const n of selection) if (n.muted) on++;
  return on === 0 ? false : (on === selection.size ? true : null);
}
function selectSamePitch() {
  const tr = curTrack(); if (!tr || !selection.size) return;
  const refNote = [...selection][0];
  for (const n of tr.notes) if (n.midi === refNote.midi) selection.add(n);
  draw();
}

/* 复制粘贴克隆 */
let clipNotes = null;
function copySelected() {
  clipNotes = [...selection].map(n => ({ start: n.start, end: n.end, midi: n.midi, vel: n.vel }));
  return clipNotes.length;
}
function pasteAt(tick) {
  if (!clipNotes || !clipNotes.length) return 0;
  const tr = curTrack(); if (!tr) return 0;
  if (!pushState('粘贴')) return 0;
  const min = Math.min(...clipNotes.map(n => n.start));
  const newNotes = clipNotes.map(n => ({ start: Math.max(0, n.start - min + tick), end: Math.max(0, n.end - min + tick), midi: n.midi, vel: n.vel }));
  tr.notes.push(...newNotes);
  selection.clear();
  for (const n of tr.notes.slice(-newNotes.length)) selection.add(n);
  afterEdit();
  return newNotes.length;
}
function duplicateSelected() {
  if (!selection.size || !curTrack()) return 0;
  const d={type:'copy'};
  ownNotes(d,[...selection]);
  if(!d.notes.length)return 0;
  let first=Infinity,last=0;
  for(const note of d.notes){first=Math.min(first,note.start);last=Math.max(last,note.end);}
  // Keyboard duplication must preserve the same track and MIDI channel as
  // modifier-dragging the selection, including multichannel format-0 files.
  const newNotes=projectNotes(d.notes,'copy',last-first,0,0);
  if (!pushState('复制')) return 0;
  selection.clear();
  newNotes.forEach((note,i)=>{
    const tr=d.owners[i];
    tr.notes.push(note);
    selection.add(tr.notes.at(-1));
  });
  afterEdit();emit('select');
  return newNotes.length;
}

/* ---------------- 绘制 ---------------- */
/* ---------------------------------------------------------------- 五线谱绘制 */
function drawScore(g, W, HK) {
  const lay = scoreLayout(W, HK);
  if (!lay) return;
  const pal = themeColors();
  const { tr, gap, staffH, lineY0, leftPad, barW, barsPerSystem, bars, systes: _x } = lay;
  const sharp = lay.sharps;
  const keyAcc = (letter) => {
    // 调号里每个字母的升降：升号顺序 F C G D A E B，降号反过来
    const order = sharp ? [3, 0, 4, 1, 5, 2, 6] : [6, 2, 5, 1, 4, 0, 3];
    const n = Math.abs(lay.sf);
    for (let i = 0; i < n; i++) if (order[i] === letter) return sharp ? 1 : -1;
    return 0;
  };
  const ink = pal.steel || '#333';
  const line = pal.hair || 'rgba(0,0,0,.25)';
  const accent = pal.accent || themeColor('--t-info', '#3d8bfd');
  const draft = dragState.value;
  const projected = draft?.byTrack?.get(tr.index);
  // Narrow once, before drawing systems. Include notes sustained across the
  // first visible bar so rests remain correct when scrolling through a tie.
  const firstSys = Math.max(0, Math.ceil((scoreScrollY.value - 28) / lay.systemH) - 1);
  const lastSys = Math.min(lay.systems - 1, Math.floor((scoreScrollY.value + HK + 12) / lay.systemH));
  const left = scoreBarAt(lay, firstSys * barsPerSystem).tick;
  const lastBar = scoreBarAt(lay, (lastSys + 1) * barsPerSystem - 1);
  const right = lastBar.tick + lastBar.ticks;
  const scoreNotes = [];
  for (const n of toRaw(tr.notes)) {
    if (n.end >= left && n.start < right && !(projected && draft.mask.has(toRaw(n)))) scoreNotes.push(n);
  }
  if (projected) for (const n of projected) if (n.end >= left && n.start < right) scoreNotes.push(n);
  const selSet = projected ? new Set(projected) : selection;
  for (let sys = firstSys; sys <= lastSys; sys++) {
    const y0 = 8 + sys * lay.systemH - scoreScrollY.value;
    if (y0 + lay.systemH < -20 || y0 > HK + 20) continue;
    const top = y0 + lineY0, bottom = top + staffH, midY = top + staffH / 2;
    // 五线谱线
    g.strokeStyle = line; g.lineWidth = 1;
    for (let i = 0; i < 5; i++) {
      const y = Math.round(top + i * gap) + 0.5;
      g.beginPath(); g.moveTo(leftPad - 26, y); g.lineTo(W - 8, y); g.stroke();
    }
    // 谱号（用 Unicode 音乐符号：𝄞 / 𝄢；字体链里带上符号字体）
    g.fillStyle = ink;
    g.font = (gap * 4.6) + 'px "Segoe UI Symbol", "Cambria Math", "Noto Music", serif';
    g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    g.fillText(lay.clef === 'bass' ? '\uD834\uDD22' : '\uD834\uDD1E', leftPad - 24, midY + gap * 1.55);
    // 调号（♯/♭）
    g.font = (gap * 2.1) + 'px "Segoe UI Symbol", "Cambria Math", serif';
    const order = sharp ? [3, 0, 4, 1, 5, 2, 6] : [6, 2, 5, 1, 4, 0, 3];
    const octOf = sharp ? [5, 5, 5, 5, 4, 4, 4] : [4, 4, 4, 4, 3, 3, 3];
    for (let i = 0; i < Math.min(7, Math.abs(lay.sf)); i++) {
      const letter = order[i];
      const dia = octOf[i] * 7 + letter;
      const midDia = scoreSpell(lay.clef === 'bass' ? 50 : 71, true).diatonic;
      const y = midY - ((dia - midDia) * gap) / 2;
      g.fillText(sharp ? '\u266F' : '\u266D', leftPad - 8 + i * (gap * 0.72), y + gap * 0.72);
    }
    // 拍号
    g.font = 'bold ' + (gap * 2.0) + 'px system-ui, sans-serif';
    g.textAlign = 'center';
    g.fillText(String(lay.sig.num), leftPad + 12, top + gap * 1.9);
    g.fillText(String(lay.sig.den), leftPad + 12, top + gap * 3.9);
    // 小节线（行内 barsThis 条）
    const firstBar = sys * barsPerSystem;
    const barsThis = Math.min(barsPerSystem, bars - firstBar);
    for (let b = 0; b <= barsThis; b++) {
      const x = Math.round(leftPad + b * barW) + 0.5;
      if (b === barsThis && firstBar + b < bars) continue;      // 行尾不画（下一行的开头画）
      g.strokeStyle = (b === 0) ? ink : line;
      g.lineWidth = (b === 0) ? 1.6 : 1;
      g.beginPath(); g.moveTo(x, top); g.lineTo(x, bottom); g.stroke();
    }
    // 空小节：画一个全休止方块
    g.fillStyle = line;
    for (let b = 0; b < barsThis; b++) {
      const barInfo = scoreBarAt(lay, firstBar + b);
      const t0 = barInfo.tick, t1 = t0 + barInfo.ticks;
      let has = false;
      for (const n of scoreNotes) { if (n.end > t0 && n.start < t1) { has = true; break; } }
      if (has) continue;
      const x = leftPad + b * barW + barW / 2;
      g.fillRect(x - gap * 0.7, top + staffH * 0.22, gap * 1.4, gap * 0.5);
    }
    // 音符
    for (const n of scoreNotes) {
      const bar = scoreBarIdx(lay, n.start);
      if (bar < firstBar || bar >= firstBar + barsThis) continue;
      const xRaw = scoreXOf(lay, n.start);
      const x = Math.round(xRaw) + 0.5;
      const y = Math.round(y0 + scoreYOf(lay, n)) + 0.5;
      drawScoreNote(g, lay, n, x, y, midY, top, bottom, { ink, line, accent, selSet, keyAcc, sharp });
    }
    // 行号（小节号）
    g.fillStyle = pal.stone || '#888';
    g.font = '10px "FuFumidi Mochi", monospace'; g.textAlign = 'left';
    g.fillText(String(firstBar + 1), leftPad + 2, y0 + 10);
  }
  return lay;
}
function paintScorePlayhead(g, lay, HK, pt, accent) {
  if (!lay) return;
  const { barsPerSystem } = lay;
  if (pt != null && pt >= 0) {
    const bar = scoreBarIdx(lay, pt);
    const sys = Math.floor(bar / barsPerSystem);
    const y0 = 8 + sys * lay.systemH - scoreScrollY.value;
    if (y0 > -20 && y0 < HK + 20) {
      const x = Math.round(scoreXOf(lay, pt)) + 0.5;
      g.strokeStyle = accent; g.lineWidth = 1.4;
      g.beginPath(); g.moveTo(x, y0 + 4); g.lineTo(x, y0 + lay.systemH - 4); g.stroke();
    }
  }
}

/** 单个音符：符头 / 符干 / 符尾 / 符点 / 临时记号 / 加线 */
function drawScoreNote(g, lay, n, x, y, midY, top, bottom, ctxInfo) {
  const { ink, line, accent, selSet, keyAcc, sharp } = ctxInfo;
  const gap = lay.gap;
  const sp = scoreSpell(n.midi, sharp);
  const acc = sp.acc - keyAcc(sp.letter);
  const isSel = selSet.has(n);
  // 时值 → 符头形状与符尾数量
  const quarters = (n.end - n.start) / lay.tpb;
  let base = 1, dot = false;
  for (const q of [4, 2, 1, 0.5, 0.25, 0.125]) {
    if (Math.abs(quarters - q) < 0.02) { base = q; break; }
    if (Math.abs(quarters - q * 1.5) < 0.02) { base = q; dot = true; break; }
  }
  if (Math.abs(quarters - 1.5) < 0.02) { base = 1; dot = true; }
  const hollow = base >= 2;
  const noStem = base >= 4;
  const flags = base === 0.5 ? 1 : base === 0.25 ? 2 : base === 0.125 ? 3 : 0;
  // 加线
  g.strokeStyle = line; g.lineWidth = 1;
  const step = gap / 2;
  for (let yy = top - step; yy >= y - 1; yy -= gap) { g.beginPath(); g.moveTo(x - gap * 0.9, Math.round(yy) + 0.5); g.lineTo(x + gap * 0.9, Math.round(yy) + 0.5); g.stroke(); }
  for (let yy = bottom + step; yy <= y + 1; yy += gap) { g.beginPath(); g.moveTo(x - gap * 0.9, Math.round(yy) + 0.5); g.lineTo(x + gap * 0.9, Math.round(yy) + 0.5); g.stroke(); }
  // 临时记号
  if (acc !== 0) {
    g.fillStyle = ink;
    g.font = (gap * 2.0) + 'px "Segoe UI Symbol", "Cambria Math", serif';
    g.textAlign = 'center';
    g.fillText(acc > 0 ? '\u266F' : (acc < 0 ? '\u266D' : '\u266E'), x - gap * 1.5, y + gap * 0.7);
  }
  // 符头
  g.beginPath();
  g.ellipse(x, y, gap * 0.62, gap * 0.44, -0.35, 0, Math.PI * 2);
  if (isSel) { g.fillStyle = accent; g.fill(); }
  else if (hollow) { g.fillStyle = pal_canvas(g); g.fill(); g.strokeStyle = ink; g.lineWidth = 1.6; g.stroke(); }
  else { g.fillStyle = ink; g.fill(); }
  // 符干 + 符尾
  if (!noStem) {
    const up = y >= midY;
    const sx = up ? x + gap * 0.58 : x - gap * 0.58;
    const sy2 = up ? y - gap * 3.2 : y + gap * 3.2;
    g.strokeStyle = isSel ? accent : ink; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(sx, y); g.lineTo(sx, sy2); g.stroke();
    for (let f = 0; f < flags; f++) {
      const fy = sy2 + (up ? f * gap * 0.6 : -f * gap * 0.6);
      g.beginPath();
      if (up) { g.moveTo(sx, fy); g.quadraticCurveTo(sx + gap * 0.9, fy + gap * 0.5, sx + gap * 0.15, fy + gap * 1.1); }
      else { g.moveTo(sx, fy); g.quadraticCurveTo(sx - gap * 0.9, fy - gap * 0.5, sx - gap * 0.15, fy - gap * 1.1); }
      g.stroke();
    }
  }
  if (dot) { g.fillStyle = isSel ? accent : ink; g.beginPath(); g.arc(x + gap * 1.05, y, gap * 0.16, 0, Math.PI * 2); g.fill(); }
  // 歌词（MIDI 里有词时画在谱下）
  if (n.lyric) {
    g.fillStyle = pal_stone(g);
    g.font = '11px "Segoe UI", "Microsoft YaHei", sans-serif';
    g.textAlign = 'center';
    g.fillText(String(n.lyric), x, bottom + gap * 2.2);
  }
}
function pal_canvas(g) { const p = themeColors(); return p.canvas || '#fff'; }
function pal_stone(g) { const p = themeColors(); return p.stone || '#888'; }
// 播放时 rAF 只移动播放头：把不含播放头的静态层缓存成位图，复用而不是每帧
// 重画 6 万音符（300Hz 屏上尤其明显）。任何 dirty 重绘/滚动/尺寸变化都会重拍缓存。
let staticSnapshot = null;
let staticKey = '';
let lastPlayheadTick = null;
function staticKeyOf(W, HK, dpr) {
  return [W, HK, dpr, viewTick.value, viewTop.value, pxPerTick.value, rowH.value, props.trackIndex, props.view].join('|');
}
function paintPlayhead(pal, W, HK, curTick) {
  const px = tickToX(curTick);
  if (px < -6 || px > W + 6) return;
  ctx2d.fillStyle = pal.playheadSoft;
  ctx2d.fillRect(px - 3, 0, 6, HK);
  ctx2d.fillStyle = pal.playhead;
  ctx2d.fillRect(px - 0.8, 0, 1.6, HK);
  ctx2d.beginPath();
  ctx2d.moveTo(px - 5, 0); ctx2d.lineTo(px + 5, 0);
  ctx2d.lineTo(px + 5, 3); ctx2d.lineTo(px, 8); ctx2d.lineTo(px - 5, 3);
  ctx2d.closePath(); ctx2d.fill();
}

let scoreSnapshotLayout = null;
function snapshotBase(cv, keyNow) {
  // 先把不含播放头的静态层拍进快照（失败时退回每帧全画）。
  try {
    if (cv.width > 0 && cv.height > 0) {
      if (!staticSnapshot) staticSnapshot = document.createElement('canvas');
      if (staticSnapshot.width !== cv.width) staticSnapshot.width = cv.width;
      if (staticSnapshot.height !== cv.height) staticSnapshot.height = cv.height;
      const sg = staticSnapshot.getContext('2d');
      sg.setTransform(1, 0, 0, 1, 0, 0);
      sg.clearRect(0, 0, cv.width, cv.height);
      sg.drawImage(cv, 0, 0);
      staticKey = keyNow;
    }
  } catch (_) { staticSnapshot = null; staticKey = ''; }
}

function draw(reuseStatic = false) {
  const cv = canvas.value, wEl = wrap.value;
  if (!cv || !wEl || !ctx2d || !wEl.clientWidth) return;
  const s = song();
  const dpr = window.devicePixelRatio || 1;
  const W = wEl.clientWidth;
  const HK = H.value;
  const pal = themeColors();
  let curTick = 0;
  if (s) {
    curTick = seekTick ?? s.secToTick(state.curSec);
    if (props.view !== 'score' && props.followPlay && state.playing && seekTick == null && !dragState.value && !ccDraft &&
        !panning() && performance.now()>=followAfter) {
      const nt = followViewTick({ viewTick: viewTick.value, pxPerTick: pxPerTick.value, width: W, curTick });
      if (nt != null) viewTick.value = nt;
    }
  }
  const keyNow = props.view === 'score'
    ? [W, HK, dpr, pxPerTick.value, props.trackIndex, 'score', scoreScrollY.value, scoreClef.value].join('|')
    : staticKeyOf(W, HK, dpr);
  // 缓存命中：没有 dirty，且视口/尺寸/轨道未变，只贴回静态层再画播放头。
  if (reuseStatic && s && staticSnapshot && staticSnapshot.width === cv.width
      && staticSnapshot.height === cv.height && keyNow === staticKey &&
      (props.view !== 'score' || (scoreSnapshotLayout?.s === s && scoreSnapshotLayout.tr === curTrack()))) {
    if (props.view === 'score') {
      ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx2d.drawImage(staticSnapshot, 0, 0, cv.width / dpr, cv.height / dpr);
      paintScorePlayhead(ctx2d, scoreSnapshotLayout, HK, curTick, pal.accent || themeColor('--t-info', '#3d8bfd'));
      return;
    }
    const oldPx = lastPlayheadTick == null ? null : tickToX(lastPlayheadTick);
    const newPx = tickToX(curTick);
    ctx2d.save();
    ctx2d.setTransform(1, 0, 0, 1, 0, 0);
    if (oldPx != null && Math.abs(newPx - oldPx) < 80) {
      // 逐帧小步：只从静态快照恢复旧/新播放头附近的窄条，不再每帧整幅 blit。
      const x0 = Math.max(0, Math.floor((Math.min(oldPx, newPx) - 8) * dpr));
      const x1 = Math.min(cv.width, Math.ceil((Math.max(oldPx, newPx) + 12) * dpr));
      if (x1 > x0) ctx2d.drawImage(staticSnapshot, x0, 0, x1 - x0, cv.height, x0, 0, x1 - x0, cv.height);
    } else {
      ctx2d.clearRect(0, 0, cv.width, cv.height);
      ctx2d.drawImage(staticSnapshot, 0, 0);
    }
    ctx2d.restore();
    paintPlayhead(pal, W, HK, curTick);
    lastPlayheadTick = curTick;
    return;
  }
  if (cv.width !== Math.floor(W * dpr) || cv.height !== Math.floor(HK * dpr)) {
    cv.width = Math.floor(W * dpr); cv.height = Math.floor(HK * dpr);
  }
  ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx2d.clearRect(0, 0, W, HK);
  const bgTop = pal.canvas;
  const bgBottom = pal.surface;
  const hair = pal.hair;
  const border2 = pal.border2;
  const steel = pal.steel;
  const g = ctx2d.createLinearGradient(0, 0, 0, HK);
  g.addColorStop(0, bgTop); g.addColorStop(1, bgBottom);
  ctx2d.fillStyle = g; ctx2d.fillRect(0, 0, W, HK);
  /* 校对底图垫在**最底层**（网格、音符都压在上面）：宽度按拍算，于是缩放/滚动自动跟着走 */
  const ul = props.underlay;
  if (ul && ul.el && ul.el.naturalWidth) {
    const bw = Math.max(0.5, Number(ul.beats) || 16);
    const iw = bw * pxPerBeat.value;
    const ih = iw * (ul.el.naturalHeight / ul.el.naturalWidth);
    ctx2d.save();
    ctx2d.globalAlpha = Math.max(0.04, Math.min(1, ul.opacity == null ? 0.35 : Number(ul.opacity)));
    ctx2d.drawImage(ul.el, tickToX(0) + (Number(ul.dx) || 0), Number(ul.dy) || 0, iw, ih);
    ctx2d.restore();
  }
  if (!s) return;
  scoreSnapshotLayout = null;
  if (props.view === 'score') {
    scoreSnapshotLayout = drawScore(ctx2d, W, HK);
    snapshotBase(cv, keyNow);
    paintScorePlayhead(ctx2d, scoreSnapshotLayout, HK, curTick, pal.accent || themeColor('--t-info', '#3d8bfd'));
    return;
  }

  const lo = Math.max(0, viewTop.value - Math.ceil(HK / rowH.value));
  const hi = viewTop.value;
  drawKeys(pal);
  // 键盘行背景
  for (let m = lo; m <= hi; m++) {
    if (!isBlack(m)) continue;
    ctx2d.fillStyle = pal.rowAlt;
    ctx2d.fillRect(0, (hi - m) * rowH.value, W, rowH.value);
  }
  // 调内音高亮：非「关闭」模式下，把调内音所在行铺一层浅色带（Studio One 的 Scale Panel 效果）
  // 有和弦轨时按小节绘制「音阶 ∪ 和弦音」，否则整屏统一按音阶
  if (props.scaleMode !== 'off') {
    ctx2d.fillStyle = pal.tint;
    if (props.chordTrack && props.chordTrack.length) {
      for (const bar of props.chordTrack) {
        const x0 = Math.max(0, tickToX(bar.tick)), x1 = Math.min(W, tickToX(bar.endTick));
        if (x1 <= 0 || x0 >= W) continue;
        const set = constrainPcsAt(bar.tick);
        if (!set.size) continue;
        for (let m = lo; m <= hi; m++) {
          if (!set.has(((m % 12) + 12) % 12)) continue;
          ctx2d.fillRect(x0, (hi - m) * rowH.value, Math.max(1, x1 - x0), rowH.value);
        }
      }
    } else {
      const set = scalePitchClasses(effScale());
      if (set) {
        for (let m = lo; m <= hi; m++) {
          if (!set.has(((m % 12) + 12) % 12)) continue;
          ctx2d.fillRect(0, (hi - m) * rowH.value, W, rowH.value);
        }
      }
    }
  }
  /* 垂直网格（P0-6b）：按 TimelineModel 逐小节 / 逐拍绘制 —— 变拍号时 6/8 的小节线
     落在正确 tick 上，不再用「第 b 个四分音符 % sigMap[0].num」一刀切。 */
  const s2 = song();
  const tpb = s2 ? s2.tpb : 480;
  const viewT0 = xToTick(0), viewT1 = viewT0 + W / pxPerTick.value;
  ctx2d.lineWidth = 1;
  let lastStrongX = -9999;
  const drawVLine = (x, strong) => {
    if (x < -5 || x > W + 5) return;
    if (strong) {
      if (x - lastStrongX < 9) return;   // 小节线过密时跳过，避免糊成一片
      lastStrongX = x;
    }
    ctx2d.fillStyle = strong ? border2 : hair;
    ctx2d.fillRect(Math.round(x * dpr) / dpr, 0, strong ? 1 : 1 / dpr, HK);
  };
  if (s2) {
    let bars = [];
    try { bars = iterBars(timelineOfSong(s2), Math.max(0, Math.floor(viewT0 / tpb) * tpb), viewT1 + tpb); } catch (e) { bars = []; }
    drawRuler(bars, pal, W, dpr);
    if (bars.length) {
      for (const bar of bars) {
        const beatTicks = bar.ticks / Math.max(1, bar.num);
        const barWidth = bar.ticks * pxPerTick.value;
        if (bar.bar % 2 === 0 && barWidth > 12) {
          ctx2d.fillStyle = pal.ink;
          ctx2d.globalAlpha = 0.022;
          ctx2d.fillRect(tickToX(bar.tick), 0, barWidth, HK);
          ctx2d.globalAlpha = 1;
        }
        if (beatTicks * pxPerTick.value >= 7) {
          for (let k = 1; k < bar.num; k++) drawVLine(tickToX(bar.tick + k * beatTicks), false);
        }
        drawVLine(tickToX(bar.tick), true);
      }
    } else {
      const firstBeat = Math.floor(viewT0 / tpb), lastBeat = Math.ceil(viewT1 / tpb);
      for (let b = firstBeat; b <= lastBeat; b++) drawVLine(tickToX(b * tpb), b % 4 === 0);
    }
  }
  // Stronger horizontal dividers sit just below each octave's C key.
  for (let m = lo; m <= hi; m++) {
    const y = midiToY(m) + rowH.value;
    ctx2d.fillStyle = m % 12 === 0 ? border2 : hair;
    ctx2d.globalAlpha = m % 12 === 0 ? 0.84 : 0.5;
    ctx2d.fillRect(0, y - 1 / dpr, W, 1 / dpr);
  }
  ctx2d.globalAlpha = 1;
  // Key Switch 高亮：C-2 ~ C0（MIDI 0-24）技法名区域
  const ksKeys = Object.keys(props.ksMap || {}).map(Number).filter(m => m >= 0 && m <= 24);
  if (ksKeys.length) {
    ctx2d.font = '9px "FuFumidi Mochi", monospace'; ctx2d.textAlign = 'left';
    for (const m of ksKeys) {
      if (m < lo || m > hi) continue;
      const y = (hi - m) * rowH.value;
      ctx2d.fillStyle = pal.ksBg;
      ctx2d.fillRect(0, y, W, rowH.value);
      ctx2d.fillStyle = pal.ksFg;
      ctx2d.fillText((props.ksMap[m] || '').slice(0, 10), 5, y + rowH.value - 3);
    }
  }
  // 音符（大文件裁剪：notes 按 start 升序，仅遍历视口附近区间，避免每帧全量扫描）
  // viewT0/viewT1 已在网格段声明；winTic = 一个屏幕宽的 tick，作为向前回退窗口（覆盖跨屏长音）
  // 注意：此处二分变量不得命名为 lo/hi —— 外层 lo/hi 是音域（draw 开头声明），
  // 遮蔽会导致下方 y=(hi-midi)*rowH 用「音符数」当「最高音」，音符全部画到画布外不可见。
  const winTic = viewT1 - viewT0;
  // 「按音阶」着色（M4）：每帧只算一次调内音集合（逐音符算会在大文件上炸）
  const scaleSet = props.colorMode === 'scale' ? constrainPcsAt(null) : null;
  // 跨轨编辑：参与的轨道都按本色画并可选，其余仍旧压灰（保持「在编辑哪几条轨」的层级）
  const editIdx = new Set(editTrackList().map((x) => x.index));
  // Draw reference tracks first. At low zoom simplify the marks, but keep
  // quiet notes visible so a pencil stroke cannot hide under a ghost track.
  const tracks = [...s.tracks].sort((a, b) =>
    Number(editIdx.has(a.index)) - Number(editIdx.has(b.index)) ||
    Number(a.index === props.trackIndex) - Number(b.index === props.trackIndex));
  const h = rowH.value, compact = h < 10;
  ctx2d.font = '600 10px "FuFumidi Mochi", monospace';
  ctx2d.textAlign = 'left'; ctx2d.textBaseline = 'middle';
  for (const tr of tracks) {
    const col = trackColorOf(tr, tr.index, { total: s.tracks.length, seed: s.name || '' });
    const ns = tr.notes;
    if (!ns.length) continue;
    // 上界：start <= viewT1
    let uLo = 0, uHi = ns.length;
    while (uLo < uHi) { const m = (uLo + uHi) >> 1; if (ns[m].start <= viewT1) uLo = m + 1; else uHi = m; }
    // 下界：start >= viewT0 - 一个屏幕宽
    let a = 0, b = uLo, t0lo = viewT0 - winTic;
    while (a < b) { const m = (a + b) >> 1; if (ns[m].start < t0lo) a = m + 1; else b = m; }
    const isCur = tr.index === props.trackIndex;
    const inEdit = editIdx.has(tr.index);
    const draft = dragState.value;
    const projected = draft?.byTrack?.get(tr.index);
    for (let k = a; k < uLo+(projected?.length || 0); k++) {
      const n = k < uLo ? ns[k] : projected[k-uLo];
      if (k < uLo && projected && draft.mask.has(toRaw(n))) continue;
      const x = tickToX(n.start), w2 = Math.max(2, tickToX(n.end) - x);
      const y = (hi - n.midi) * rowH.value;
      if (x > W || x + w2 < 0 || y >= HK || y + h <= 0) continue;
      const sel = inEdit && (k >= uLo || selection.has(n));
      // 着色方案：非当前轨道一律灰（保持「正在编辑哪条轨」的视觉层级）
      let fill = steel;
      if (inEdit) {
        if (props.colorMode === 'pitch') fill = pitchColor(n.midi, pal);
        else if (props.colorMode === 'velocity') fill = velColor(n.vel, pal);
        else if (props.colorMode === 'selection') fill = sel ? pal.sel : steel;
        // 调外音用高亮色标出来 —— 校对「转谱结果里有没有跑调的音」时比看音高更快
        else if (props.colorMode === 'scale') fill = (!scaleSet || !scaleSet.size) ? col : (scaleSet.has(((n.midi % 12) + 12) % 12) ? col : pal.sel);
        else fill = col;
      }
      const width = Math.max(2, w2 - 0.8);
      const detail = inEdit && !compact && width >= 9;
      ctx2d.globalAlpha = n.muted ? 0.25 : !inEdit ? 0.32 : (isCur || sel ? 0.96 : 0.72);
      ctx2d.fillStyle = fill;
      if (detail) {
        ctx2d.beginPath(); ctx2d.roundRect(x, y + 1, width, h - 2, 2.5); ctx2d.fill();
        const textColor = width >= 35 && h >= 14 ? (lightFill(ctx2d.fillStyle) ? pal.darkInk : pal.lightInk) : '';
        ctx2d.fillStyle = pal.lightInk;
        ctx2d.globalAlpha *= 0.32;
        ctx2d.fillRect(x + 2, y + 2, width - 4, 1);
        if (textColor && !n.muted) {
          ctx2d.globalAlpha = 1;
          ctx2d.fillStyle = textColor;
          ctx2d.fillText(noteName(n.midi), x + 5, y + h / 2 + 0.5, width - 10);
        }
      } else {
        ctx2d.fillRect(x, y + 1, width, h - 2);
      }
      ctx2d.globalAlpha = 1;
      if (inEdit && n.muted) {
        ctx2d.fillStyle = pal.stone;
        ctx2d.fillRect(x, y + Math.floor(h / 2), width, 1);
      }
      if (sel) {
        ctx2d.strokeStyle = pal.sel; ctx2d.lineWidth = 1.5;
        ctx2d.beginPath(); ctx2d.roundRect(x - 0.5, y + 0.25, width + 1, h - 0.5, 2); ctx2d.stroke();
        if (detail) {
          ctx2d.fillStyle = pal.canvas;
          ctx2d.fillRect(x + 1, y + 3, 1.5, h - 6);
          ctx2d.fillRect(x + width - 2.5, y + 3, 1.5, h - 6);
        }
      }
    }
  }
  ctx2d.globalAlpha = 1;
  ctx2d.textBaseline = 'alphabetic';
  // 音频波形（卷帘底部）：按 tick 对齐显示原始音频包络
  const a = props.audio;
  if (a && a.data && a.rate) {
    const WAVE_H = 42;
    const yBase = HK - WAVE_H;
    ctx2d.fillStyle = pal.waveBg; ctx2d.fillRect(0, yBase, W, WAVE_H);
    ctx2d.strokeStyle = pal.curve; ctx2d.lineWidth = 1;
    const secPerTick = s.totalSec > 0 ? s.totalSec / s.totalTicks : 60 / 120 / s.tpb;
    const t0 = Math.max(0, xToTick(0)), t1 = Math.max(t0 + 1, xToTick(W));
    const s0 = t0 * secPerTick * a.rate, s1 = t1 * secPerTick * a.rate;
    const n = a.data.length;
    if (s1 > s0) {
      const pxW = Math.max(1, Math.round(W / 2)); // 按 2px 一柱采样，控制绘制量
      for (let i = 0; i <= pxW; i++) {
        const x = i / pxW * W;
        const t = t0 + (t1 - t0) * i / pxW;
        const ia = Math.max(0, Math.floor(t * secPerTick * a.rate));
        const ib = Math.max(ia + 1, Math.floor((t + (t1 - t0) / pxW) * secPerTick * a.rate));
        if (ia >= n) break;
        let mn = 0, mx = 0;
        for (let j = ia; j < Math.min(ib, n); j++) { const v = a.data[j]; if (v < mn) mn = v; if (v > mx) mx = v; }
        const y1 = yBase + (1 - mx) * WAVE_H / 2;
        const y2 = yBase + (1 - mn) * WAVE_H / 2;
        ctx2d.beginPath(); ctx2d.moveTo(x, y1); ctx2d.lineTo(x, y2); ctx2d.stroke();
      }
    }
    ctx2d.strokeStyle = pal.waveBar;
    ctx2d.beginPath(); ctx2d.moveTo(0, yBase); ctx2d.lineTo(W, yBase); ctx2d.stroke();
    ctx2d.fillStyle = pal.curve; ctx2d.font = '9px "FuFumidi Mochi", monospace'; ctx2d.textAlign = 'right';
    ctx2d.fillText(t('音频'), W - 4, yBase + 11);
  }
  // 画笔预览
  if (dragState.value && dragState.value.type === 'create') {
    const d = dragState.value;
    const x = tickToX(d.startTick), w2 = Math.max(2, tickToX(d.startTick + d.len) - x);
    const y = (hi - d.startMidi) * rowH.value;
    ctx2d.fillStyle = pal.tintStrong;
    ctx2d.fillRect(x, y + 1, w2, rowH.value - 2);
    ctx2d.strokeStyle = pal.curve; ctx2d.lineWidth = 1.2;
    ctx2d.strokeRect(x - 1, y, w2 + 2, rowH.value);
  }
  // 步进指针（M4）：当前这一格的整条竖带 + 顶边把手，看得见「下一个音落哪」
  if (props.stepOn) {
    const len = Math.max(30, Math.round(props.stepTicks || 120));
    const sx = tickToX(stepCursor.value);
    const sw = Math.max(2, tickToX(stepCursor.value + len) - sx);
    ctx2d.fillStyle = pal.tintStrong;
    ctx2d.fillRect(sx, 0, sw, HK);
    ctx2d.strokeStyle = pal.curve; ctx2d.lineWidth = 1.2;
    ctx2d.strokeRect(sx + 0.5, 0.5, sw - 1, HK - 1);
    ctx2d.fillStyle = pal.curve; ctx2d.fillRect(sx, 0, sw, 3);
  }
  snapshotBase(cv, keyNow);
  paintPlayhead(pal, W, HK, curTick);
  lastPlayheadTick = curTick;
  // 框选
  if (dragState.value && dragState.value.type === 'marquee' && dragState.value.box) {
    const b = dragState.value.box;
    // 先铺淡填充，再画高对比虚线边框：深色/浅色主题下都能看见
    ctx2d.fillStyle = pal.tintStrong;
    ctx2d.fillRect(b.x, b.y, b.w, b.h);
    ctx2d.save();
    ctx2d.strokeStyle = pal.sel;
    ctx2d.lineWidth = 1.5;
    ctx2d.setLineDash([5, 3]);
    ctx2d.strokeRect(b.x + 0.5, b.y + 0.5, Math.max(0, b.w - 1), Math.max(0, b.h - 1));
    ctx2d.restore();
  }
}
const dragState = shallowRef(null);
const gestureLabel = shallowRef(null);

/* ---------------- CC 泳道 ---------------- */
let ccDraft = null;
/* 弯音（PB）在编辑器里复用 CC 泳道：ccNumber=128 作为哨兵值 */
const PB_LANE = 128;
// midi.js reads/writes unsigned 14-bit data. bendToUnit expects the signed
// offset from centre, while its inverse already returns an unsigned value.
const bendUnit=raw=>bendToUnit(raw-8192);
const laneName=cc=>cc===VELOCITY_LANE?t('力度'):cc===PB_LANE?'Pitch Bend':'CC '+cc;
const ccCursor=shallowRef(null);
function resetVelocity(note){
  const value=clamp(Math.round(props.defaultVelocity),1,127);
  if(value===note.vel||!pushState('力度'))return;
  note.vel=value;
  afterEdit();emit('select');ccDrawLane();
}
function lanePoints(tr,cc){
  return cc===VELOCITY_LANE?tr.notes:(tr[cc===PB_LANE?'events':'ccs']||[]).filter(p=>matchesLane(p,cc));
}
function cursorAt(root,point){
  const cc=ccNumberOf(root),velocity=cc===VELOCITY_LANE;
  if(!point){ccCursor.value=null;ccDrawLane();return;}
  const tick=velocity?point.start:point.tick;
  const value=velocity?point.vel:cc===PB_LANE?point.val:point.cv;
  const label=laneName(cc)+' · '+(velocity?noteName(point.midi)+' · ':'')+tick+' · '+value;
  ccCursor.value={root,cc,point,tick,value,label};
  manualNavigation();
  const x=tickToX(tick);
  if(x<0||x>=root.clientWidth){
    viewTick.value=Math.max(0,tick-root.clientWidth*.5/pxPerTick.value);
    draw();
  }
  ccDrawLane();
}
function cursorRing(g,root){
  const p=ccCursor.value;
  if(!p||p.root!==root||ccDraft)return;
  const u=p.cc===PB_LANE?bendUnit(p.value):p.value;
  g.strokeStyle=themeColors().sel;g.lineWidth=2;
  g.beginPath();g.arc(tickToX(p.tick),CC_LANE_H-4-u*(CC_LANE_H-12)/127,5,0,Math.PI*2);g.stroke();
}
function ccKey(e){
  if(e.isComposing||e.defaultPrevented||e.ctrlKey||e.metaKey||e.altKey||
      !['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End','Insert','Backspace','Delete'].includes(e.key))return;
  e.preventDefault();e.stopPropagation();
  const root=e.currentTarget,cc=ccNumberOf(root),tr=curTrack();
  if(!tr||ccDraft||panning()||dragState.value)return;
  const bend=cc===PB_LANE,velocity=cc===VELOCITY_LANE;
  const field=bend?'events':'ccs',list=lanePoints(tr,cc);
  const index=ccCursor.value?.root===root?list.indexOf(ccCursor.value.point):-1;
  const horizontal=e.key==='ArrowLeft'||e.key==='ArrowRight';
  const sign=e.key==='ArrowLeft'||e.key==='ArrowDown'?-1:1;
  if(e.key==='Insert'&&!velocity){
    const tick=Math.max(0,Math.round(snapTick(song().secToTick(state.curSec||0))));
    const ch=tr.ch??0,existing=list.find(p=>p.tick===tick&&(p.ch??ch)===ch);
    if(existing)return cursorAt(root,existing);
    if(!pushState(bend?'Pitch Bend':'CC'))return;
    const point=bend?{tick,ch,type:'bend',val:8192}:{tick,ch,cc,cv:cc===64?127:64};
    tr[field]=[...(tr[field]||[]),point].sort((a,b)=>a.tick-b.tick);
    afterEdit();
    return cursorAt(root,lanePoints(tr,cc).find(p=>toRaw(p)===point));
  }
  if(!list.length)return;
  if(e.key==='Home'||e.key==='End')return cursorAt(root,e.key==='Home'?list[0]:list.at(-1));
  if(index<0){
    const first=list.findIndex(p=>(velocity?p.start:p.tick)>=viewTick.value);
    return cursorAt(root,list[first<0?list.length-1:first]);
  }
  const point=list[index];
  if(horizontal&&(!e.shiftKey||velocity))return cursorAt(root,list[clamp(index+sign,0,list.length-1)]);
  const remove=e.key==='Delete'||e.key==='Backspace';
  if(velocity){
    if(remove)resetVelocity(point);
    else if(!horizontal&&e.key!=='Insert'){
      const value=clamp(point.vel+sign*(e.shiftKey?10:1),1,127);
      if(value!==point.vel&&pushState('力度')){point.vel=value;afterEdit();emit('select');}
    }
    return cursorAt(root,point);
  }
  const old=bend?point.val:point.cv;
  const tick=horizontal?Math.max(0,point.tick+sign):point.tick;
  const value=horizontal?old:clamp(old+sign*(e.shiftKey?(bend?128:10):1),0,bend?16383:127);
  if((!remove&&tick===point.tick&&value===old)||!pushState(bend?'Pitch Bend':'CC'))return;
  const matches=p=>matchesLane(p,cc)&&(p.ch??tr.ch??0)===(point.ch??tr.ch??0);
  tr[field]=remove?tr[field].filter(p=>p!==point):moveController(tr[field],point,tick,value,matches,bend);
  afterEdit();
  const next=lanePoints(tr,cc);
  cursorAt(root,remove?next[Math.min(index,next.length-1)]:next.find(p=>p.tick===tick&&matches(p)));
}
function drawVelocity(g,w,h,tr,pal){
  const notes=tr.notes,edits=ccDraft?.cc===VELOCITY_LANE&&ccDraft.tr===tr?ccDraft.edits:null;
  const end=xToTick(w+5);
  for(let i=firstOnset(notes,xToTick(-5));i<notes.length&&notes[i].start<=end;i++){
    const n=notes[i],val=edits?.get(n)??n.vel;
    const x=tickToX(n.start),y=h-4-val*(h-12)/127;
    g.fillStyle=g.strokeStyle=edits?.has(n)||selection.has(n)?pal.sel:pal.cc;
    g.beginPath();g.moveTo(x,h-4);g.lineTo(x,y);g.stroke();
    g.beginPath();g.arc(x,y,3,0,Math.PI*2);g.fill();
  }
}
function drawCC(g, W, H2, ccNum) {
  const s = song();
  const pal = themeColors();
  const isPB = ccNum === PB_LANE;
  g.clearRect(0, 0, W, H2);
  g.fillStyle = pal.laneBg; g.fillRect(0, 0, W, H2);
  const name = isPB ? 'Pitch Bend' : (CC_NAMES[ccNum] || ('CC' + ccNum));
  const hair = pal.hair;
  const stone = pal.stone;
  const slate = pal.steel;
  g.fillStyle = slate; g.font = '9.5px "FuFumidi Mochi", monospace'; g.textAlign = 'left'; g.textBaseline = 'middle';
  g.fillText(ccNum===VELOCITY_LANE?laneName(ccNum):isPB ? '弯音 PB' : (name + ' ' + ccNum), 6, 10);
  if (isPB) {
    // 弯音：中间 = 0（精确 8192），上下 = ±2 半音；中心线画重一点
    const marks = [[0, '-2'], [64, '0'], [127, '+2']];
    for (const [v, label] of marks) {
      const y = H2 - 4 - (v / 127) * (H2 - 12);
      g.strokeStyle = v === 64 ? pal.cc : hair;
      g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke();
      g.fillStyle = stone; g.fillText(label, 6, y);
    }
  } else {
    for (const v of [0, 64, 127]) {
      const y = H2 - 4 - (v / 127) * (H2 - 12);
      g.strokeStyle = hair; g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke();
      g.fillStyle = stone; g.fillText(String(v), 6, y);
    }
  }
  const tr = curTrack();
  if(ccNum===VELOCITY_LANE){if(tr)drawVelocity(g,W,H2,tr,pal);return;}
  const source = ccDraft?.cc === ccNum && ccDraft.tr === tr ? ccDraft.next : tr?.[isPB ? 'events':'ccs'];
  const ccs = (source || []).filter(p=>matchesLane(p,ccNum))
    .map(p=>isPB ? {tick:p.tick,cv:bendUnit(p.val)} : p).sort((a,b)=>a.tick-b.tick);
  if (!s || !ccs.length) return;
  g.strokeStyle = pal.cc; g.lineWidth = 1.4; g.beginPath();
  for (let i = 0; i < ccs.length; i++) {
    const x = tickToX(ccs[i].tick);
    const y = H2 - 4 - (ccs[i].cv / 127) * (H2 - 12);
    if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
  }
  g.stroke();
  g.fillStyle = pal.cc;
  for (const c of ccs) {
    const x = tickToX(c.tick);
    const y = H2 - 4 - (c.cv / 127) * (H2 - 12);
    g.beginPath(); g.arc(x, y, 2.5, 0, Math.PI * 2); g.fill();
  }
}
function ccDrawLane() {
  const cv = ccCanvas.value;
  const s = song();
  if (!cv) return;
  const dpr = window.devicePixelRatio || 1;
  const W = cv.clientWidth || 600, H2 = CC_LANE_H;
  if (cv.width !== Math.floor(W * dpr) || cv.height !== Math.floor(H2 * dpr)) { cv.width = Math.floor(W * dpr); cv.height = Math.floor(H2 * dpr); }
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawCC(g, W, H2, props.ccNumber);
  cursorRing(g,cv);
  // 第二条泳道
  if (props.cc2Enabled) {
    const cv2 = ccCanvas2.value;
    if (cv2) {
      if (cv2.width !== Math.floor(W * dpr) || cv2.height !== Math.floor(H2 * dpr)) { cv2.width = Math.floor(W * dpr); cv2.height = Math.floor(H2 * dpr); }
      const g2 = cv2.getContext('2d');
      g2.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawCC(g2, W, H2, props.cc2Number);
      cursorRing(g2,cv2);
    }
  }
}
function ccYToVal(y) {
  const H2 = CC_LANE_H;
  return clamp(Math.round((H2 - 4 - y) / (H2 - 12) * 127), 0, 127);
}
function matchesLane(p,cc) { return p && (cc === PB_LANE ? p.type === 'bend' : p.cc === cc); }
function ccHit(e,root,tr,cc) {
  const rect = root.getBoundingClientRect();
  const x = e.clientX-rect.left, y = e.clientY-rect.top;
  const bend = cc === PB_LANE;
  let distance = e.pointerType==='touch' ? 10 : 6, best = null;
  if(cc===VELOCITY_LANE){
    const notes=tr?.notes||[],end=xToTick(x+distance);
    for(let i=firstOnset(notes,xToTick(x-distance));i<notes.length&&notes[i].start<=end;i++){
      const n=notes[i],d=Math.hypot(tickToX(n.start)-x,CC_LANE_H-4-n.vel*(CC_LANE_H-12)/127-y);
      if(d<=distance){distance=d;best=n;}
    }
    return best;
  }
  for (const point of tr?.[bend ? 'events':'ccs'] || []) {
    if (!matchesLane(point,cc)) continue;
    const dx = tickToX(point.tick)-x;
    if (Math.abs(dx)>distance) continue;
    const val = bend ? bendUnit(point.val):point.cv;
    const dy = CC_LANE_H-4-(val/127)*(CC_LANE_H-12)-y;
    const d = Math.hypot(dx,dy);
    if (d<=distance) { distance=d; best=point; }
  }
  return best;
}
function ccNumberOf(root){return root===ccCanvas2.value ? props.cc2Number : props.ccNumber;}
function ccHover(e) {
  if (ccDraft || dragState.value || panning()) return;
  const root=e.currentTarget;
  if(props.tool==='pan'||props.locked){root.style.cursor=props.tool==='pan'?'grab':'not-allowed';return;}
  const cc=ccNumberOf(root),hit=ccHit(e,root,curTrack(),cc);
  if(cc===VELOCITY_LANE){root.style.cursor=props.tool==='erase'?'pointer':hit&&!e.shiftKey?'ns-resize':'crosshair';return;}
  root.style.cursor=props.tool==='erase' ? (hit?'pointer':'not-allowed') : hit && !e.shiftKey?'grab':'crosshair';
}
function deleteController(e) {
  if (ccDraft || dragState.value || props.tool==='pan') return;
  const root=e.currentTarget, tr=curTrack(), cc=ccNumberOf(root);
  const point=ccHit(e,root,tr,cc);
  if (!point) return;
  if(cc===VELOCITY_LANE)return resetVelocity(point);
  const field=cc===PB_LANE?'events':'ccs';
  if (!pushState('CC')) return 0;
  tr[field]=tr[field].filter(p=>p!==point);
  afterEdit(); ccDrawLane();
}
function ccDown(e,s) {
  const tr = curTrack(); if (!tr) return false;
  ccCursor.value=null;
  if(!ensureWritable())return false;
  const cc=ccNumberOf(s.root), bend=cc===PB_LANE;
  const point=e.shiftKey && props.tool!=='erase' ? null : ccHit(e,s.root,tr,cc);
  const remove=props.tool==='erase';
  if(cc===VELOCITY_LANE){
    ccDraft={tr,cc,point,remove,source:tr.notes,revision:historySeq,edits:new Map()};
    s.root.style.cursor=point&&!remove?'ns-resize':'crosshair';
    if(!point||remove)ccPaint(e,s);
    return;
  }
  if(remove && !point)return false;
  const field=bend?'events':'ccs', source=tr[field]||[];
  const ch=point?.ch ?? tr.ch ?? 0;
  const matches=p=>matchesLane(p,cc) && (p.ch ?? tr.ch ?? 0)===ch;
  ccDraft={tr,cc,field,bend,ch,matches,source,point,remove,revision:historySeq,
    next:remove?source.filter(p=>p!==point):source};
  s.root.style.cursor=point?'grabbing':'crosshair';
  if (!point) ccPaint(e,s);
  else ccDrawLane();
}
function ccEnd(e,s) {
  const d=ccDraft;
  ccDraft=null;
  s.root.style.cursor='';
  if(!d||d.tr!==curTrack()||d.revision!==historySeq)return ccDrawLane();
  if(d?.cc===VELOCITY_LANE){
    if(d.tr.notes!==d.source)return ccDrawLane();
    if(d.edits.size&&pushState('力度')){
      for(const [note,value] of d.edits)note.vel=value;
      afterEdit();emit('select');
    }
    if(d.point&&!d.remove)return cursorAt(s.root,d.point);
    return ccDrawLane();
  }
  if (d.tr[d.field]&&d.source!==d.tr[d.field])return ccDrawLane();
  if (d.source!==d.next) {
    if (!pushState(d.bend?'Pitch Bend':'CC')) return ccDrawLane();
    d.tr[d.field]=d.next;
    afterEdit();
  }
  const at=d.targetTick??d.last?.tick??d.point?.tick;
  const node=!d.remove&&d.tr[d.field]?.find(p=>p.tick===at&&d.matches(p));
  cursorAt(s.root,node);
}
const ccGesture=pointerDrag({
  start:ccDown,move:ccPaint,tap:ccEnd,commit:ccEnd,
  cancel(reason,s){ccDraft=null;s.root.style.cursor='';ccDrawLane();},
});
function ccPaint(e,s) {
  const d=ccDraft;
  if(d?.cc===VELOCITY_LANE){
    if(d.point&&!d.remove){
      const v=clamp(Math.round(d.point.vel-s.dy*127/(CC_LANE_H-12)),1,127);
      if(v===d.point.vel)d.edits.clear();else d.edits.set(d.point,v);
    }else{
      const box=s.root.getBoundingClientRect();
      velocityStroke(d.source,d,{tick:xToTick(clamp(s.x-box.left,0,box.width)),value:ccYToVal(s.y-box.top)},
        props.ccMode,(e.pointerType==='touch'?8:4)/pxPerTick.value,d.remove?props.defaultVelocity:null);
    }
    return ccDrawLane();
  }
  if(!d || d.remove) return;
  const {point,ch,matches,bend:isPB,cc:ccNum}=d;
  if(point){
    const tick=Math.max(0,point.tick+Math.round(s.dx/pxPerTick.value));
    d.targetTick=tick;
    const before=isPB?bendUnit(point.val):point.cv;
    const val=clamp(Math.round(before-s.dy*127/(CC_LANE_H-12)),0,127);
    // An unchanged lane height must not quantize the original 14-bit value.
    const value=isPB?(val===before?point.val:unitToBend(val)):val;
    d.next=tick===point.tick && value===(isPB?point.val:point.cv) ? d.source :
      moveController(d.source,point,tick,value,matches,isPB);
    ccDrawLane();
    return;
  }
  const rect=s.root.getBoundingClientRect();
  const tick=Math.max(0,Math.round(xToTick(clamp(e.clientX-rect.left,0,rect.width))));
  const val=ccYToVal(e.clientY-rect.top);
  const arr=d.next, from=d.last;
  const points = new Map();
  const put = (tick, value) => points.set(tick, isPB
    ? { tick, type: 'bend', val: unitToBend(value), ch }
    : { tick, cc: ccNum, cv: value, ch });
  const line = from && props.ccMode === 'line';
  if (line) {
    // 输入只有 128 级。按数值变化采样，避免长距离拖动逐 tick 搜索整条轨道。
    const steps = Math.min(Math.abs(tick - from.tick), Math.max(1, Math.abs(val - from.val)));
    for (let i = 1; i < steps; i++) {
      put(Math.round(from.tick + (tick - from.tick) * i / steps),
        Math.round(from.val + (val - from.val) * i / steps));
    }
  } else if (from && props.ccMode === 'curve') {
    put(Math.round((from.tick + tick) / 2), Math.round((from.val + val) / 2));
  }
  put(tick, val);
  const lo = line ? Math.min(from.tick, tick) : tick;
  const hi = line ? Math.max(from.tick, tick) : tick;
  const next = arr.filter(p => !matches(p) || (!points.has(p.tick) && !(p.tick > lo && p.tick < hi)));
  next.push(...points.values());
  next.sort((a, b) => a.tick - b.tick);
  d.next = next;
  d.last = { tick, val };
  ccDrawLane();
}

/* ---------------- 交互 ---------------- */
/* ================================================================
 * 五线谱视图（view === 'score'）
 * ----------------------------------------------------------------
 * 自己刻谱而不是引第三方库（VexFlow/OSMD）：
 *   1. 引擎侧已经有 abcjs/Verovio 只读刻本（乐谱页），但它们是 SVG、不可编辑；
 *   2. 编辑需要「像素 ↔ 音高/时值」双向映射与命中测试，自己刻反而短；
 *   3. 离线包不引入新依赖。
 * 只做单声部旋律谱（这是「改 MIDI」的常见诉求）：五线谱 + 谱号 + 调号 + 拍号 + 小节线，
 * 音符含符干/符尾/符点/临时记号/加线；不画连桁与休止符（空小节给全休止方块）。
 * ================================================================ */
const scoreScrollY = ref(0);
const scoreClef = ref('auto');            // auto | treble | bass
const insertTicks = ref(0);               // 画笔插入时用的时值（0 = 用一拍）
const insertDot = ref(false);
const SCORE_LETTER_SEMI = [0, 2, 4, 5, 7, 9, 11];
const SCORE_PC_TO_LETTER = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6];   // 升号拼写
const SCORE_FLAT_MAP = [[0, 0], [1, -1], [1, 0], [2, -1], [2, 0], [3, 0], [3, 1], [4, 0], [5, -1], [5, 0], [6, -1], [6, 0]];
const SCORE_GLYPH = { 0: 'w', 1: 'h', 2: 'q', 3: 'e', 4: 's', 5: 't' };   // 由「四分音符数」反查时值

/** 音高拼写：升号优先（keySf < 0 时用降号） */
function scoreSpell(midi, sharps) {
  const pc = ((midi % 12) + 12) % 12;
  let letter, acc;
  if (sharps) { letter = SCORE_PC_TO_LETTER[pc]; acc = pc - SCORE_LETTER_SEMI[letter]; }
  else { const f = SCORE_FLAT_MAP[pc]; letter = f[0]; acc = f[1]; }
  const octave = Math.floor(midi / 12) - 1;
  return { letter, acc, octave, diatonic: octave * 7 + letter };
}

/** 由「全音阶序号 + 变音记号」还原 MIDI 音高 */
function scorePitchOf(diatonic, acc) {
  const letter = ((diatonic % 7) + 7) % 7;
  const octave = Math.floor(diatonic / 7);
  const midi = SCORE_LETTER_SEMI[letter] + acc + 12 * (octave + 1);
  return Math.max(0, Math.min(127, midi));
}

/** 调号：优先用曲目的 keySig，没有就按音符分布猜（core/score.js 的 detectSf） */
function scoreKeySf(tr) {
  const s = song();
  if (s && s.keySig && typeof s.keySig.sf === 'number') return s.keySig.sf;
  try { return detectSf((tr && tr.notes) || []); } catch (e) { return 0; }
}

/** 谱号：旋律整体偏低自动换低音谱号（也可由工具栏强制） */
function scoreClefNow(tr) {
  if (scoreClef.value !== 'auto') return scoreClef.value;
  const ns = (tr && tr.notes) || [];
  if (!ns.length) return 'treble';
  let sum = 0;
  for (const n of ns) sum += n.midi;
  return (sum / ns.length) < 59 ? 'bass' : 'treble';
}

/** 谱面几何：每行几小节、音符画在哪（绘制与命中测试共用同一份布局） */
function scoreLayout(W, HK) {
  const s = song(), tr = curTrack();
  if (!s || !tr) return null;
  const tpb = s.tpb || 480;
  const sig = (s.sigMap && s.sigMap.length) ? s.sigMap[0] : { num: 4, den: 4 };
  const beatsPerBar = Math.max(1, sig.num * (4 / (sig.den || 4)));
  const barTicks = beatsPerBar * tpb;
  const plain = toRaw(tr);
  const sf = scoreKeySf(plain);
  const sharps = sf >= 0;
  const clef = scoreClefNow(plain);
  const gap = Math.max(5, Math.round(5 * Math.min(1.8, Math.max(0.7, zoom.value))));   // 线间距
  const lineY0 = 30;                                     // 第一行五线谱的顶线（相对行内）
  const staffH = gap * 4;
  const systemH = staffH + gap * 5.5;                    // 一行占的高度（上下留白）
  const leftPad = 66;                                    // 谱号 + 调号 + 拍号
  const rightPad = 10;
  const beatPx = Math.max(9, pxPerBeat.value * 0.85);
  const barW = Math.max(96, beatsPerBar * beatPx);
  const barsPerSystem = Math.max(1, Math.floor((W - leftPad - rightPad) / barW));
  const tl = timelineOfSong(s);
  const lastTick = Math.max(barTicks, maxTickOf(plain), tl.totalTicks || 0);
  // P0-6b：小节表按 TimelineModel 分段生成（变拍号时每小节 tick 长度不同）
  let barList = [];
  try { barList = iterBars(tl, 0, lastTick); } catch (e) { barList = []; }
  if (!barList.length) barList = [{ bar: 0, tick: 0, ticks: barTicks, num: sig.num, den: sig.den }];
  const bars = Math.max(1, barList.length);
  const systems = Math.max(1, Math.ceil(bars / barsPerSystem));
  return { s, tr, tpb, sig, beatsPerBar, barTicks, sf, sharps, clef, gap, lineY0, staffH, systemH,
           leftPad, rightPad, barW, barsPerSystem, bars, systems, W, HK, tl, barList };
}
function maxTickOf(tr) { let m = 0; for (const n of tr.notes || []) m = Math.max(m, n.end); return m; }

/** 变拍号：tick 落在第几小节（barList 按 tick 升序，二分） */
function scoreBarIdx(lay, tick) {
  const list = (lay && lay.barList) || [];
  if (!list.length) return 0;
  let lo = 0, hi = list.length - 1, ans = 0;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (list[m].tick <= tick) { ans = m; lo = m + 1; } else hi = m - 1;
  }
  return ans;
}
/** 第 bar 小节的几何信息（越界夹到首/尾） */
function scoreBarAt(lay, bar) {
  const list = (lay && lay.barList) || [];
  if (!list.length) return { tick: 0, ticks: (lay && lay.barTicks) || 480 };
  return list[Math.max(0, Math.min(list.length - 1, Math.round(bar) || 0))];
}

/** 音符在谱面上的 y（全音阶序号 → 像素）。五线谱 E4=0 线序的换算在这里集中 */
function scoreYOf(lay, n) {
  const midB = lay.clef === 'bass' ? 50 : 71;          // 低音谱号中线 D3=50；高音谱号中线 B4=71
  const midDia = scoreSpell(midB, true).diatonic;
  const dia = scoreSpell(n.midi, lay.sharps).diatonic;
  const midY = lay.lineY0 + lay.staffH / 2;
  return midY - ((dia - midDia) * lay.gap) / 2;
}

/** 音符 x：按 tick 线性映射（与卷帘同一个 pxPerBeat 语义，缩放一致） */
function scoreXOf(lay, tick) {
  const barIdxAll = scoreBarIdx(lay, tick);
  const info = scoreBarAt(lay, barIdxAll);
  const inBar = Math.max(0, tick - info.tick);
  const barIdx = barIdxAll % lay.barsPerSystem;
  return lay.leftPad + barIdx * lay.barW + (inBar / Math.max(1, info.ticks)) * (lay.barW - 12);
}
function scoreSystemY(lay, tick) {
  const bar = scoreBarIdx(lay, tick);
  return 8 + Math.floor(bar / lay.barsPerSystem) * lay.systemH - scoreScrollY.value;
}
function scoreTickAt(lay, x, y) {
  const row = Math.floor((y - 8 + scoreScrollY.value) / lay.systemH);
  const localX = x - lay.leftPad;
  const barIdx = Math.max(0, Math.min(lay.barsPerSystem - 1, Math.floor(localX / lay.barW)));
  const frac = Math.max(0, Math.min(1, (localX - barIdx * lay.barW) / (lay.barW - 12)));
  const bar = row * lay.barsPerSystem + barIdx;
  const info = scoreBarAt(lay, bar);
  return Math.round((info.tick + frac * info.ticks) / 5) * 5;
}
/** 由 y 反推该处的音高（保留原音符的变音记号） */
function scorePitchAt(lay, y, acc) {
  const midB = lay.clef === 'bass' ? 50 : 71;
  const midDia = scoreSpell(midB, true).diatonic;
  const midY = lay.lineY0 + lay.staffH / 2;
  const dia = midDia + Math.round(((midY - y) * 2) / lay.gap);
  return scorePitchOf(dia, acc);
}

/** 乐谱命中：符头附近（半径 ≈ 一个线间距）算命中 */
function scoreHit(x, y) {
  const lay = scoreLayout(wrap.value ? wrap.value.clientWidth : 600, H.value);
  if (!lay) return null;
  const r = Math.max(8, lay.gap * 1.2);
  let best = null, bestD = 1e9;
  for (const n of lay.tr.notes) {
    const ny = scoreSystemY(lay, n.start) + scoreYOf(lay, n);
    const nx = scoreXOf(lay, n.start);
    const d = Math.hypot(nx - x, ny - y);
    if (d <= r && d < bestD) { bestD = d; best = n; }
  }
  return best;
}

// A drag updates only the projected notes. Window blur, a lost pointer or Esc
// drop the projection without touching playback, redo or project history.
function hitTest(x,y) {
  if (props.view === 'score') return scoreHit(x,y);
  let nearest=null, distance=Infinity;
  for(const tr of editTrackList()) {
    const ns=tr.notes;
    for(const n of ns) {
      const left=tickToX(n.start);
      if(left>x+6)break;
      const dy=Math.abs(midiToY(n.midi)+rowH.value/2-y);
      if(dy>rowH.value/2+3)continue;
      const right=tickToX(n.end);
      const dx=Math.max(left-x,0,x-right);
      if(dx>4)continue;
      const dist=dy+dx*2;
      if(dx===0 && dy<rowH.value/2)return n;
      if(dist<distance){nearest=n;distance=dist;}
    }
  }
  return nearest;
}
function rollType(e,n,x) {
  if (!n) return 'marquee';
  if (props.tool==='erase' || props.tool==='mute') return props.tool;
  if (props.view==='score') return 'score-move';
  if (e.altKey) return e.ctrlKey||e.metaKey?'copy':'vel';
  const edge=clipEdge(x,tickToX(n.start),tickToX(n.end));
  return edge==='end'?'resize':edge?'resize-left':'move';
}
function rollCursor(type,active=false) {
  if (type==='resize' || type==='resize-left')return 'ew-resize';
  if (type==='vel')return 'ns-resize';
  if (type==='copy')return 'copy';
  if (type==='erase' || type==='mute')return 'pointer';
  if (type==='move' || type==='score-move')return active?'grabbing':'grab';
  return 'crosshair';
}
function editLabel(note,x,y,kind) {
  const sec = tick=>song().baseSec(tick);
  const a=sec(note.start), b=sec(note.end);
  const text=(kind==='copy'?'+ ':'')+noteName(note.midi)+'  '+a.toFixed(3)+' – '+b.toFixed(3)+' s  ·  '+
    Math.round((b-a)*1000)+' ms'+(kind==='vel'?'  ·  V '+note.vel:'');
  gestureLabel.value={text,x:clamp(x+10,4,Math.max(4,canvas.value.clientWidth-264)),y:Math.max(2,y>38?y-35:y+18)};
}
function projectDraft(d,notes) {
  d.preview=notes;
  d.byTrack=new Map();
  for(let i=0;i<notes.length;i++) {
    const index=d.owners[i].index;
    let arr=d.byTrack.get(index);
    if (!arr) d.byTrack.set(index,arr=[]);
    arr.push(notes[i]);
  }
}
function ownNotes(d,notes,hit) {
  const owners=new Map();
  const selected=new Set(notes.map(toRaw));
  const tracks=editTrackList();
  // Common case: one editable track, with no need to scan an entire song.
  if (tracks.length===1) {
    for(const n of notes)owners.set(toRaw(n),tracks[0]);
  } else {
    for(const tr of tracks) for(const n of tr.notes) if(selected.has(toRaw(n)))owners.set(toRaw(n),tr);
  }
  d.notes=notes.filter(n=>owners.has(toRaw(n)));
  d.owners=d.notes.map(n=>owners.get(toRaw(n)));
  d.mask=d.type==='copy'?new Set():selected;
  d.hit=Math.max(0,d.notes.findIndex(n=>toRaw(n)===toRaw(hit)));
}
function onDown(e,s) {
  const sg=song(), tr=curTrack();
  if(!sg || !tr)return false;
  const rect=s.root.getBoundingClientRect();
  const x=e.clientX-rect.left, y=e.clientY-rect.top;
  const multi=e.ctrlKey||e.metaKey||e.shiftKey;
  const score=props.view==='score';
  const n=props.tool==='pencil'&&!score?null:hitTest(x,y);
  if(props.locked&&props.tool==='select'&&n){
    if(!multi)selection.clear();
    if(multi&&selection.has(n))selection.delete(n);else selection.add(n);
    emit('select');draw();return false;
  }
  if((n||props.tool!=='select')&&!ensureWritable())return false;
  const d={type:rollType(e,n,x),owner:sg,tr,x0:x,y0:y,revision:historySeq,before:[...selection]};
  if(props.tool==='pencil'&&!n) {
    if(score){
      const lay=scoreLayout(rect.width,H.value);
      if(!lay)return false;
      const start=Math.round(snapTick(scoreTickAt(lay,x,y)));
      const len=Math.max(30,insertTicks.value || (insertDot.value?Math.round(lay.tpb*1.5):lay.tpb));
      const note={start,end:start+len,midi:scorePitchAt(lay,y,0),vel:props.defaultVelocity,ch:tr.ch??0};
      d.type='score-move'; d.insert=true; d.owners=[tr];d.notes=[note];d.hit=0;d.mask=new Set();
      projectDraft(d,d.notes);
      auditionNote(note.midi,note.vel,note);
    } else {
      const midi=yToMidi(y);
      if(midi<0 || midi>127)return false;
      d.type='create'; d.step=props.stepOn;
      d.startTick=Math.round(d.step?stepCursor.value:snapTick(xToTick(x)));
      d.startMidi=clamp(scaleSnapPitch(midi,d.startTick),0,127);
      d.len=d.step?Math.max(30,Math.round(props.stepTicks||120)):Math.max(sg.tpb,120);
      d.vel=velFromPointer(e);
      auditionNote(d.startMidi,d.vel,{start:d.startTick});
    }
  } else if(n) {
    if(d.type==='erase' || d.type==='mute') d.target=n;
    else {
      if(!multi && !selection.has(n))selection.clear();
      d.toggle=multi && selection.has(n);
      selection.add(n);
      if(!score)auditionNote(n.midi,n.vel,n);
      const targets=d.type.startsWith('resize')?[n]:[...selection];
      ownNotes(d,targets,n);
    }
  } else {
    if(!multi)selection.clear();
    d.append=multi;
  }
  dragState.value=d;
  if(e.pointerType==='touch'||e.pointerType==='pen')longPress.down(e);
  s.root.style.cursor=rollCursor(d.type,true);
  onHoverLeave();
  emit('select');draw();
  return d;
}
function onMove(e,s) {
  const d=s.payload;
  longPress.cancel();
  const rect=s.root.getBoundingClientRect(),x=s.x-rect.left,y=s.y-rect.top;
  if(d.type==='marquee'){
    if(props.view==='score')return;
    d.box={x:Math.min(d.x0,x),y:Math.min(d.y0,y),w:Math.abs(x-d.x0),h:Math.abs(y-d.y0)};
    selection.clear();
    if(d.append)for(const n of d.before)selection.add(n);
    const t0=xToTick(d.box.x), t1=xToTick(d.box.x+d.box.w);
    const low=yToMidi(d.box.y+d.box.h), high=yToMidi(d.box.y);
    for(const tr of editTrackList())for(const n of tr.notes){
      if(n.start>t1)break;
      if(n.end>=t0 && n.midi>=low && n.midi<=high)selection.add(n);
    }
  } else if(d.type==='create'){
    if(!d.step){
      const raw=xToTick(x);
      const end=(e.ctrlKey||e.metaKey)?raw:snapTick(raw);
      d.len=Math.max(1,Math.round(end-d.startTick));
    }
    editLabel({midi:d.startMidi,start:d.startTick,end:d.startTick+d.len},x,y,d.type);
  } else if(d.type==='score-move'){
    const lay=scoreLayout(rect.width,H.value);
    if(!lay)return;
    const steps=Math.round(-s.dy/Math.max(2,lay.gap/2));
    const info=scoreBarAt(lay,scoreBarIdx(lay,d.notes[d.hit].start));
    const ticks=s.dx*info.ticks/Math.max(1,lay.barW-12);
    const dt=groupDelta(d.notes,Math.sign(ticks)*snapTick(Math.abs(ticks)),0).tick;
    projectDraft(d,d.notes.map(n=>{
      const sp=scoreSpell(n.midi,lay.sharps);
      return {...n,midi:scorePitchOf(sp.diatonic+steps,sp.acc),start:n.start+dt,end:n.end+dt};
    }));
  } else if(d.notes?.length) {
    const n=d.notes[d.hit];
    const size=d.type.startsWith('resize');
    const free=(e.ctrlKey||e.metaKey)&&d.type!=='copy';
    const origin=d.type==='resize'?n.end:n.start;
    let dt=s.dx/pxPerTick.value;
    if(!free && s.dx) {
      if(size || props.frameSnap?.fps) dt=snapTick(origin+dt)-origin;
      else dt=Math.sign(dt)*snapTick(Math.abs(dt));
    }
    const pitch=e.shiftKey?0:-s.dy/rowH.value;
    const constrain=props.scaleMode==='constrain'
      ? (m,tick)=>clamp(snapToPcs(m,constrainPcsAt(tick)),0,127) : null;
    projectDraft(d,projectNotes(d.notes,d.type,dt,pitch,-s.dy/2,constrain));
    editLabel(d.preview[d.hit],x,y,d.type);
  }
  draw();
}
function finishRoll(e,s,cancel=false) {
  const d=s.payload;
  longPress.cancel();
  dragState.value=null;
  gestureLabel.value=null;
  s.root.style.cursor='';
  if(!d || d.owner!==song() || d.tr!==curTrack() || d.revision!==historySeq){draw();return;}
  if(cancel){
    selection.clear();
    for(const n of d.before)selection.add(n);
  } else if(d.target) {
    const tr=editTrackList().find(t=>t.notes.includes(d.target));
    if(tr && d.type==='erase'){
      if (!pushState('删除音符')) return draw();
      tr.notes.splice(tr.notes.indexOf(d.target),1);
      selection.delete(d.target);afterEdit();
    } else if(tr)toggleMute(d.target);
  } else if(d.type==='create') {
    if (!pushState('添加音符')) return draw();
    const note={start:d.startTick,end:d.startTick+d.len,midi:d.startMidi,vel:d.vel};
    d.tr.notes.push(note);
    selection.clear();selection.add(note);
    if(d.step){stepCursor.value=note.end;emit('step',note.end);}
    afterEdit();
  } else if(d.preview && (d.insert || d.preview.some((n,i)=>!samePose(n,d.notes[i])))) {
    const copy=d.type==='copy'||d.insert;
    if (!pushState(d.insert?'添加音符':copy?'复制':d.type==='vel'?'力度':'移动')) return draw();
    if(copy)selection.clear();
    d.preview.forEach((n,i)=>{
      if(copy){d.owners[i].notes.push(n);selection.add(n);}
      else Object.assign(d.notes[i],n);
    });
    afterEdit();
  } else if(!s.moved && d.toggle && d.notes?.length) selection.delete(d.notes[d.hit]);
  emit('select');draw();
}
const rollGesture=pointerDrag({threshold:3,start:onDown,move:onMove,tap:finishRoll,commit:finishRoll,
  cancel(reason,s){finishRoll(null,s,true);}});
function makePan(button){return pointerDrag({button,threshold:2,
  start(e,s){
    if(props.view==='score')return false;
    e.preventDefault();s.root.style.cursor='grabbing';manualNavigation();
    return {tick:viewTick.value,top:viewTop.value};
  },
  move(e,s){
    centerEmptyRoll=false;
    viewTick.value=Math.max(0,s.payload.tick-s.dx/pxPerTick.value);
    viewTop.value=topForViewport(s.payload.top+s.dy/rowH.value);
    manualNavigation();draw();ccDrawLane();
  },
  commit(e,s){s.root.style.cursor=props.tool==='pan'?'grab':'';},
  tap(e,s){s.root.style.cursor=props.tool==='pan'?'grab':'';},
  cancel(reason,s){
    viewTick.value=s.payload.tick;viewTop.value=s.payload.top;
    s.root.style.cursor='';draw();ccDrawLane();
  }
});}
const panGesture=makePan(1),panTool=makePan(0);
const panning=()=>panGesture.active||panTool.active;
function beginRoll(e){
  if(e.button===1)return panGesture.down(e);
  if(props.tool==='pan')return panTool.down(e);
  return (e.currentTarget===canvas.value?rollGesture:ccGesture).down(e);
}
function cancelInput(){
  ccCursor.value=null;
  for(const gesture of [rollGesture,panGesture,panTool,rulerGesture,keyGesture,ccGesture])gesture.cancel('route');
}
/* ---------------- 步进输入（M4） ----------------
   Cubase/Logic 的 Step Input：画笔不在「点哪落哪」，而是落在**指针**上，落完自动前进一格。
   指针位置用 emit('step') 回报给上层（工具条要显示它在第几拍），也支持 ← → 手动走。 */
const stepCursor = ref(0);
function setStepCursor(v) { stepCursor.value = Math.max(0, Math.round(v || 0)); emit('step', stepCursor.value); draw(); }
function stepBy(n) { const d = Math.max(30, Math.round(props.stepTicks || 120)); setStepCursor(stepCursor.value + n * d); }
function stepAt() { return stepCursor.value; }

/* ---------------- 悬停工具条（M3） ----------------
   鼠标压到音符上时通知上层弹一条就地工具条（FL / Studio One 的做法）。
   只在**命中的音符发生变化**时才 emit：pointermove 一秒几十次，无脑 emit 会把 Vue 刷爆。 */
let hoverNote = null;
function onHoverMove(e) {
  if (dragState.value || panning()) { onHoverLeave(); return; }
  if(props.tool==='pan'||props.locked){
    e.currentTarget.style.cursor=props.tool==='pan'?'grab':props.tool==='select'?'default':'not-allowed';
    onHoverLeave();return;
  }
  const rect = canvas.value.getBoundingClientRect();
  const n = hitTest(e.clientX - rect.left, e.clientY - rect.top);
  e.currentTarget.style.cursor=props.tool==='pencil'?'crosshair':rollCursor(rollType(e,n,e.clientX-rect.left));
  if (n === hoverNote) return;
  hoverNote = n;
  if (!n) { emit('hover', null); return; }
  emit('hover', {
    x: e.clientX, y: e.clientY, midi: n.midi, name: noteName(n.midi), vel: n.vel, tick: n.start,
    muted: !!n.muted, sel: selection.has(n), count: selection.has(n) ? selection.size : 1,
    len: Math.round(n.end - n.start),
  });
}
function onHoverLeave() { if (hoverNote) { hoverNote = null; emit('hover', null); } }
/** 画布内坐标命中的音符（测试与外部工具用；坐标为画布左上角起算的 CSS px） */
function hitAt(x, y) {
  const n = hitTest(x, y);
  if (!n) return null;
  return { midi: n.midi, name: noteName(n.midi), vel: n.vel, start: n.start, len: Math.round(n.end - n.start), muted: !!n.muted };
}
/** 悬停工具条上的就地操作：命中音符在多选里就作用于整个选区，否则只动它 */
function hoverAction(kind) {
  const tr = curTrack(); const n = hoverNote;
  if (!tr || !n || !tr.notes.includes(n)) return 0;
  const targets = (selection.has(n) && selection.size > 1) ? [...selection] : [n];
  if (!pushState(kind === 'del' ? '删除音符' : kind === 'mute' ? '静音' : (kind === 'velUp' || kind === 'velDown') ? '力度' : '编辑')) return 0;
  for (const x of targets) {
    if (kind === 'velUp') x.vel = clamp(x.vel + 5, 1, 127);
    else if (kind === 'velDown') x.vel = clamp(x.vel - 5, 1, 127);
    else if (kind === 'half') x.end = x.start + Math.max(30, Math.round((x.end - x.start) / 2));
    else if (kind === 'double') x.end = x.start + Math.max(30, Math.round((x.end - x.start) * 2));
    else if (kind === 'mute') x.muted = !x.muted;
    else if (kind === 'del') { /* 删除在下面统一处理（要动数组） */ }
  }
  if (kind === 'del') {
    for (const x of targets) { const i = tr.notes.indexOf(x); if (i >= 0) tr.notes.splice(i, 1); }
    for (const x of targets) selection.delete(x);
    hoverNote = null;
    emit('hover', null);
  }
  afterEdit();
  return targets.length;
}
/** 把悬停的音符设为当前选中（供「更多工具」这类需要选区的入口用） */
function selectHover() {
  const n = hoverNote; const tr = curTrack();
  if (!n || !tr || !tr.notes.includes(n)) return 0;
  selection.clear(); selection.add(n);
  emit('select'); draw();
  return 1;
}

/* ---- 手写笔 / 触控（M9 收尾）----
   触控屏没有右键，而画布是 touch-action:none（否则手指一拖就滚页面），
   浏览器也就不再自己发 contextmenu —— 不自己记时的话，触控屏上永远打不开画布菜单。 */
const longPress=makeLongPress(e=>{
  if(rollGesture.cancel('longpress'))onCtxMenu(e);
});
/* 笔有真实压力（鼠标恒为 0.5 —— 那是「按下」不是压力）：用它当新音符的力度，是笔最自然的用法。
   拿不到笔压（鼠标/手指）时保持原来的默认力度，这些设备的体验一点不变。 */
function pressToVel(p) { return clamp(Math.round(20 + p * 107), 1, 127); }
function velFromPointer(e) {
  const p = penPressure(e);
  return p ? pressToVel(p) : clamp(Math.round(props.defaultVelocity), 1, 127);
}

/* 右键菜单：命中音符时先选中它，再把坐标交给上层（ViewEdit）弹菜单 */
function noteMenuKey(e){
  if(!e.isComposing&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&!props.stepOn&&props.view==='piano'&&
     selection.size&&['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)){
    e.preventDefault();e.stopPropagation();
    if(dragState.value||panning()||ccDraft||previewBase||!song()||props.locked)return;
    const notes=[...selection],sign=e.key==='ArrowUp'||e.key==='ArrowRight'?1:-1;
    if(e.key==='ArrowUp'||e.key==='ArrowDown')return moveNotes(notes,0,sign*(e.shiftKey?12:1));
    let delta=sign*(e.shiftKey?1:Math.max(1,Math.round(song().tpb*props.snapRatio)));
    if(!e.shiftKey&&props.frameSnap?.fps){
      const tick=notes[0].start;
      delta=snapTick(song().secToTick(Math.max(0,song().baseSec(tick)+sign/props.frameSnap.fps)))-tick;
    }
    return moveNotes(notes,delta,0);
  }
  if(e.isComposing||!(e.key==='ContextMenu'||(e.shiftKey&&e.key==='F10')))return;
  e.preventDefault();e.stopPropagation();
  if(!song()||!curTrack()||dragState.value||panning()||ccDraft)return;
  const box=canvas.value.getBoundingClientRect();
  const note=selection.values().next().value;
  const tick=note?.start??snapTick(xToTick(box.width/2));
  emit('ctxmenu',{
    x:box.left+clamp(tickToX(tick),8,box.width-8),
    y:box.top+(note&&props.view==='piano'?clamp(midiToY(note.midi),8,box.height-8):box.height/2),
    hit:!!note,tick,midi:note?.midi??yToMidi(box.height/2),anchor:canvas.value,
  });
}
function onCtxMenu(e) {
  const s = song(), tr = curTrack();
  if (!s || !tr) { emit('ctxmenu', { x: e.clientX, y: e.clientY, hit: false, tick: 0, midi: 60 }); return; }
  const rect = canvas.value.getBoundingClientRect();
  const x = e.clientX - rect.left, y = e.clientY - rect.top;
  const n = hitTest(x, y);
  if (n && !selection.has(n)) { selection.clear(); selection.add(n); emit('select'); draw(); }
  emit('ctxmenu', {
    x: e.clientX, y: e.clientY,
    hit: !!(n || selection.size),anchor:canvas.value,
    tick: snapTick(xToTick(x)),
    midi: yToMidi(y),
  });
}
function onWheel(e) {
  e.preventDefault();
  if (dragState.value || ccDraft || panning() || seekTick!=null) return;
  manualNavigation();
  const rect = canvas.value.getBoundingClientRect();
  const mx = clamp(e.clientX - rect.left, 0, rect.width);
  if (props.view === 'score') {
    // 谱面是「一行一行往下排」，所以滚轮滚的是可见行（Ctrl 才缩放）
    if (e.ctrlKey || e.metaKey) {
      const nz = clamp(zoom.value * (e.deltaY < 0 ? 1.15 : 0.87), 0.4, 2.5);
      zoom.value = nz; emit('zoom', zoom.value);
    } else {
      const lay = scoreLayout(rect.width, H.value);
      const maxY = lay ? Math.max(0, lay.systems * lay.systemH + 16 - H.value) : 0;
      scoreScrollY.value = Math.max(0, Math.min(maxY, scoreScrollY.value + e.deltaY));
    }
    draw();
    return;
  }
  if (e.ctrlKey || e.metaKey) {
    const before = xToTick(mx);
    const nz = clamp(zoom.value * (e.deltaY < 0 ? 1.15 : 0.87), 0.4, 2.5);
    zoomAtPitch(nz, clamp(e.clientY - rect.top, 0, H.value));
    viewTick.value = Math.max(0, before - mx / pxPerTick.value);
    emit('zoom', zoom.value);
  } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
    viewTick.value = Math.max(0, viewTick.value + (e.deltaX || e.deltaY) / pxPerTick.value);
  } else {
    // Retain trackpad fractions without ever creating fractional MIDI notes.
    pitchScroll += e.deltaY / rowH.value;
    const rows = Math.trunc(pitchScroll);
    if (!rows) return;
    pitchScroll -= rows;
    centerEmptyRoll = false;
    viewTop.value = topForViewport(viewTop.value - rows);
  }
  draw();
  if (props.ccEnabled) ccDrawLane();
}

/* ---------------- 对外方法 ---------------- */
function zoomAtPitch(value, y) {
  const pitch = yToMidi(y);
  zoom.value = clamp(value, 0.4, 2.5);
  viewTop.value = topForViewport(pitch + Math.floor(y / rowH.value));
}
function setZoom(v) {
  zoomAtPitch(v, H.value / 2);
  emit('zoom', zoom.value); draw();
  if (props.ccEnabled) ccDrawLane();
}
function setViewTick(t) {
  viewTick.value = Math.max(0, t); draw();
  if (props.ccEnabled) ccDrawLane();
}
function zoomBy(f) { setZoom(zoom.value * f); }
function fit() {
  const s = song(); if (!s) return;
  const W = wrap.value?.clientWidth || 600;
  const z = clamp(W / (s.totalTicks / s.tpb * 22), 0.4, 2.5);
  zoom.value = z; viewTick.value = 0;
  computeRange();
  emit('zoom', zoom.value); draw();
  if (props.ccEnabled) ccDrawLane();
}
function focusSelection() {
  if (!selection.size) return;
  let first;
  for (const n of selection) if (!first || n.start < first.start) first = n;
  if (props.view === 'score') {
    const lay = scoreLayout(wrap.value ? wrap.value.clientWidth : 600, H.value);
    if (lay) {
      const bar = scoreBarIdx(lay, first.start);
      const sys = Math.floor(bar / lay.barsPerSystem);
      const y = sys * lay.systemH;
      if (y < scoreScrollY.value || y + lay.systemH > scoreScrollY.value + H.value) {
        scoreScrollY.value = Math.max(0, y - lay.systemH * 0.5);
      }
    }
    draw();
    return;
  }
  viewTick.value = Math.max(0, first.start - (song()?.tpb || 480) * 2);
  if (midiToY(first.midi) < 0 || midiToY(first.midi) + rowH.value > H.value) {
    viewTop.value = topForViewport(first.midi + H.value / rowH.value / 2);
  }
  draw();
  if (props.ccEnabled) ccDrawLane();
}
/* 乐谱：画笔插入用的时值（拍数 → tick，附点再 ×1.5） */
function setInsert(ticks, dot) {
  if (ticks != null) insertTicks.value = Math.max(0, Math.round(ticks));
  if (dot != null) insertDot.value = !!dot;
}
function deleteSelected() { if (selection.size) deleteNotes([...selection]); }
function quantizeSelected(ratio) { if (selection.size) quantize([...selection], ratio); }
function transposeSelected(d) { if (selection.size) transpose([...selection], d); }
function velRampSelected(dir) { if (selection.size) velRamp([...selection], dir); }
function selectAll() {
  const list = editTrackList(); if (!list.length) return;
  selection.clear();
  for (const tr of list) for (const n of tr.notes) selection.add(n);   // 跨轨编辑时＝所有参与轨
  draw(); emit('select');
}
function selectNone() { selection.clear(); draw(); emit('select'); }
function selCount() { return selection.size; }
function selInfo() {
  const tr = curTrack(); if (!tr || !selection.size) return null;
  const arr = [...selection];
  const first = arr[0];
  return {
    count: arr.length,
    midi: arr.length === 1 ? first.midi : null,
    name: arr.length === 1 ? noteName(first.midi) : null,
    vel: arr.length === 1 ? first.vel : null,
    start: arr.length === 1 ? first.start : null,
    len: arr.length === 1 ? (first.end - first.start) : null,
    bend: arr.length === 1 ? (Number(first.bend) || 0) : null,
  };
}
function setSelBend(v) {
  const tr = curTrack(); if (!tr || !selection.size) return;
  if (!pushState('MPE 弯音')) return 0;
  for (const n of selection) n.bend = clamp(Number(v) || 0, -12, 12);
  afterEdit();
}
function setSelVel(v) {
  const tr = curTrack(); if (!tr || !selection.size) return;
  if (!pushState('力度')) return 0;
  for (const n of selection) n.vel = clamp(Math.round(v), 1, 127);
  afterEdit();
}
function setSelMidi(m) {
  const tr = curTrack(); if (!tr || !selection.size) return;
  if (!pushState('移调')) return 0;
  for (const n of selection) n.midi = clamp(Math.round(m), 0, 127);
  afterEdit();
}
function setSelStart(t) {
  const tr = curTrack(); if (!tr || !selection.size) return;
  if (!pushState('移动')) return 0;
  for (const n of selection) { const d = Math.round(t) - n.start; n.start = Math.max(0, Math.round(t)); n.end = Math.max(n.start + 1, n.end + d); }
  afterEdit();
}
function setSelLen(l) {
  const tr = curTrack(); if (!tr || !selection.size) return;
  if (!pushState('编辑')) return 0;
  for (const n of selection) n.end = Math.max(n.start + 1, n.start + Math.round(l));
  afterEdit();
}
/* 力度曲线：arr 为按 start 排序后每个选中音符的新力度（1-127） */
function applyVelCurve(arr) {
  const tr = curTrack(); if (!tr || !selection.size || !arr) return 0;
  if (!pushState('力度')) return 0;
  const sorted = [...selection].sort((a, b) => a.start - b.start);
  sorted.forEach((n, i) => { const v = arr[i]; if (v != null) n.vel = clamp(Math.round(v), 1, 127); });
  afterEdit();
  return sorted.length;
}
/* 列表编辑器：用新数组整体替换当前轨道音符（单个撤销点） */
function replaceNotes(arr) {
  const tr = curTrack(); if (!tr || !arr) return;
  if (!pushState('编辑')) return 0;
  tr.notes = arr;
  selection.clear();
  afterEdit();
}
/* 选中音符拷贝（按 start 排序），供列表编辑器编辑草稿 */
function selNotes() {
  return [...selection].sort((a, b) => a.start - b.start).map(n => ({ start: n.start, end: n.end, midi: n.midi, vel: n.vel }));
}
/* 选中音符的原始引用数组（供批量编辑直接修改） */
function selRef() {
  return [...selection].sort((a, b) => a.start - b.start);
}
/* 按数组替换当前选中集合 */
function selectNotes(arr) {
  selection.clear();
  if (Array.isArray(arr) && arr.length) {
    // A whole arrangement clip can contain thousands of notes. Scan each
    // participating track once, accepting both raw and reactive references.
    const wanted = new Set(arr.map(toRaw));
    for (const tr of editTrackList()) {
      for (const n of tr.notes) {
        if (wanted.delete(toRaw(n))) selection.add(n);
        if (!wanted.size) break;
      }
      if (!wanted.size) break;
    }
  }
  draw(); emit('select');
}
/* 列表编辑器保存：按选中顺序写回草稿值 */
function applyDraft(arr) {
  const tr = curTrack(); if (!tr || !selection.size || !arr) return;
  if (!pushState('编辑')) return 0;
  const sorted = [...selection].sort((a, b) => a.start - b.start);
  sorted.forEach((n, i) => {
    const d = arr[i]; if (!d) return;
    n.start = Math.max(0, Math.round(d.start));
    n.end = Math.max(n.start + 1, Math.round(d.end));
    n.midi = clamp(Math.round(d.midi), 0, 127);
    n.vel = clamp(Math.round(d.vel), 1, 127);
  });
  afterEdit();
}
/* ---------------- 参数化工具的实时预览（M2） ----------------
   预览期间**不碰撤销栈**：beginPreview 存一份「选中音符的字段基线」，
   每次 applyPreviewNow 先把字段恢复成基线、再从基线重算 —— 于是拖动滑杆 200 次
   撤销栈也只多一条（commit 时才把基线压进去），Esc 能把整段预览一次还原。
   只记字段、不换对象：选中集合是对象引用的 Set，换成新对象会让选择当场失效。
   ★ 结构变更（Flam/Slice）：工具可以返回 { changed, add }，新增的音符记在
   previewBase.extra 里；下一次预览先移除它们，提交时随快照一起落盘 ——
   这样「加音符」也仍然只占一个撤销点，取消能干净回退。 */
let previewBase = null;
/** order：可选，指定预览基线的顺序（列表编辑器要把「表格第 i 行」稳定映射到音符，
    所以传它自己那份按 start 排序的引用数组）。不传就用选择集合的插入顺序。 */
function beginPreview(order) {
  // 上一次预览没提交就开新的：先把它的结构变更撤干净，避免新增音符泄漏到轨道
  if (previewBase) restorePreviewBase();
  const tr = curTrack();
  if (!tr || !selection.size || !ensureWritable()) { previewBase = null; return 0; }
  const arr = (Array.isArray(order) && order.length) ? order.filter((n) => tr.notes.includes(n)) : [...selection];
  if (!arr.length) { previewBase = null; return 0; }
  previewBase = {
    track: tr,
    notes: arr,
    base: arr.map((n) => ({ start: n.start, end: n.end, midi: n.midi, vel: n.vel, muted: !!n.muted })),
    extra: [],          // 预览期间新增的音符（结构变更）
    changed: 0,
  };
  return arr.length;
}
function previewing() { return !!previewBase; }
function previewCount() { return previewBase ? previewBase.notes.length : 0; }
function restorePreviewBase() {
  const pb = previewBase; if (!pb) return;
  // 先撤掉预览新增的音符，再还原原音符字段
  for (const n of pb.extra) {
    const i = pb.track.notes.indexOf(n);
    if (i >= 0) pb.track.notes.splice(i, 1);
  }
  pb.extra.length = 0;
  pb.notes.forEach((n, i) => {
    const b = pb.base[i];
    n.start = b.start; n.end = b.end; n.midi = b.midi; n.vel = b.vel;
    if (b.muted) n.muted = true; else n.muted = false;
  });
  pb.changed = 0;
}
/** 从基线重算一次：fn(notes) 直接改 note 对象，返回改动条数；
    需要新增音符时返回 { changed, add:[note...] }。 */
function applyPreviewNow(fn) {
  const pb = previewBase;
  if (!pb) return 0;
  restorePreviewBase();
  let changed = 0;
  try {
    const res = fn(pb.notes);
    if (res && typeof res === 'object') {
      const add = Array.isArray(res.add) ? res.add : [];
      for (const n of add) { if (!n || typeof n !== 'object') continue; pb.track.notes.push(n); pb.extra.push(n); }
      changed = Number.isFinite(res.changed) ? res.changed : add.length;
    } else changed = Number(res) || 0;
  } catch (e) { changed = 0; }
  pb.changed = changed;
  sortNotes(pb.track.notes);
  emit('modify');
  draw();
  return changed;
}
function commitPreview() {
  const pb = previewBase;
  if (!pb) return 0;
  const final = pb.notes.map((n) => ({ start: n.start, end: n.end, midi: n.midi, vel: n.vel, muted: !!n.muted }));
  const extras = pb.extra.slice();
  const affected = pb.changed || pb.notes.length;
  restorePreviewBase();                 // 回到预览前，快照才是「修改前」
  if (!pushState('编辑')) { cancelPreview(); return 0; }
  pb.notes.forEach((n, i) => {
    const a = final[i];
    n.start = a.start; n.end = a.end; n.midi = a.midi; n.vel = a.vel; n.muted = a.muted;
  });
  for (const n of extras) pb.track.notes.push(n);
  previewBase = null;
  afterEdit();
  return affected;
}
function cancelPreview() {
  const pb = previewBase;
  if (!pb) return 0;
  const n = pb.notes.length;
  restorePreviewBase();
  previewBase = null;
  sortNotes(pb.track.notes);
  emit('modify');
  draw();
  return n;
}

/* ---------------- 外部轨道级编辑（M5） ----------------
   技法条 / 速度轨这类「不是选区操作、但也要进撤销栈」的编辑，走这三个入口：
   它们自己找轨道、自己做快照（跨轨时用全量快照），调用方不用碰 pushState。 */
/** 改某个音符的字段（按它实际所在的轨道做快照，跨轨也安全） */
function editNote(note, patch) {
  const s = song(); if (!s || !note || !patch) return 0;
  for (let i = 0; i < s.tracks.length; i++) {
    const tr = s.tracks[i];
    if (!tr.notes.includes(note)) continue;
    if(!ensureWritable(i))return 0;
    pushStateForTrack(i, '编辑');
    Object.assign(note, patch);
    afterEdit();
    return 1;
  }
  return 0;
}
/** 删除某个音符（同上） */
function deleteNoteExternal(note) {
  const s = song(); if (!s || !note) return 0;
  for (let i = 0; i < s.tracks.length; i++) {
    const tr = s.tracks[i];
    const k = tr.notes.indexOf(note);
    if (k < 0) continue;
    if(!ensureWritable(i))return 0;
    pushStateForTrack(i, '删除音符');
    tr.notes.splice(k, 1);
    selection.delete(note);
    afterEdit();
    return 1;
  }
  return 0;
}
/** 在指定 tick 插入一个 Key Switch 音符（技法切换）：midi 0..24 */
function insertKeySwitch(midi, tick, len) {
  const tr = curTrack(), s = song();
  if (!tr || !s) return 0;
  if (!pushState('添加音符')) return 0;
  const st = Math.max(0, Math.round(tick || 0));
  tr.notes.push({ start: st, end: st + Math.max(30, Math.round(len || (s.tpb / 2))), midi: clamp(Math.round(midi), 0, 24), vel: 100 });
  afterEdit();
  return 1;
}

/* 踏板：选区/整轨起止处添加 CC64 延音（down→127，up→0）；删除区间内 CC64 */
function selSpan() {
  const tr = curTrack(); if (!tr) return null;
  if (selection.size) {
    const arr = [...selection];
    const a = Math.min(...arr.map(n => n.start));
    const b = Math.max(...arr.map(n => n.end));
    return { a, b };
  }
  const s = song(); if (!s || !tr.notes.length) return null;
  return { a: 0, b: s.totalTicks };
}
function addPedal() {
  const tr = curTrack(); if (!tr) return 0;
  const span = selSpan(); if (!span) return 0;
  if (!pushState('延音踏板')) return 0;
  const arr = tr.ccs = tr.ccs || [];
  const { a, b } = span;
  arr.push({ tick: a, cc: 64, cv: 127 });
  arr.push({ tick: Math.max(a, b - Math.max(1, Math.round((song()?.tpb || 480) / 8))), cc: 64, cv: 0 });
  arr.sort((x, y) => x.tick - y.tick);
  afterEdit();
  return 2;
}
function delPedal() {
  const tr = curTrack(); if (!tr) return 0;
  const span = selSpan(); if (!span || !(tr.ccs || []).length) return 0;
  const next=tr.ccs.filter(c => !(c.cc === 64 && c.tick >= span.a && c.tick <= span.b));
  const removed=tr.ccs.length-next.length;
  if(!removed||!pushState('延音踏板'))return 0;
  tr.ccs=next;
  afterEdit();
  return removed;
}
function canUndo() { return undoStack.length > 0; }
function canRedo() { return redoStack.length > 0; }
function clearHistory() { undoStack.length = 0; redoStack.length = 0; }
/** 历史面板数据：label / 音符数 / 估算体积 / 入栈时间（都是入栈时算好的，这里只做投影） */
function historySnapshots() {
  return undoStack.map((s) => ({
    ti: s.ti,
    label: s.label || '编辑',
    notes: s.noteCount != null ? s.noteCount : (s.notes ? s.notes.length : 0),
    bytes: s.bytes || 0,
    at: s.at || 0,
  }));
}
/* 音频起音检测（短时 RMS 能量突增） */
let _onsetsCache = null;
function audioOnsets() {
  const a = props.audio;
  if (!a || !a.data || !a.rate) return [];
  if (_onsetsCache) return _onsetsCache;
  const frame = Math.max(1, Math.floor(a.rate * 0.01));
  const n = a.data.length, rms = [];
  for (let i = 0; i < n; i += frame) {
    let sum = 0; const end = Math.min(i + frame, n);
    for (let j = i; j < end; j++) sum += a.data[j] * a.data[j];
    rms.push(Math.sqrt(sum / (end - i)));
  }
  const avg = rms.length ? rms.reduce((a2, b) => a2 + b, 0) / rms.length : 0;
  const onsets = [];
  for (let i = 1; i < rms.length; i++) {
    if (rms[i] > avg * 0.6 && rms[i] > rms[i - 1] * 1.8) onsets.push(i * frame / a.rate);
  }
  _onsetsCache = onsets;
  return onsets;
}
/* 选区/整轨音符吸附到最近的波形起音（±80ms） */
function snapSelToAudio() {
  const s = song(), tr = curTrack();
  if (!s || !tr) return 0;
  const onsets = audioOnsets();
  if (!onsets.length) return 0;
  const secPerTick = s.totalSec > 0 ? s.totalSec / s.totalTicks : 60 / 120 / s.tpb;
  const winSec = 0.08;
  const arr = selection.size ? [...selection] : tr.notes.slice();
  if (!pushState('对齐')) return 0;
  let moved = 0;
  for (const n of arr) {
    const sec = n.start * secPerTick;
    let best = null;
    for (const o of onsets) {
      if (o < sec - winSec) continue;
      if (o > sec + winSec) break;
      if (!best || Math.abs(o - sec) < Math.abs(best - sec)) best = o;
    }
    if (best != null) {
      const nt = Math.max(0, Math.round(best / secPerTick));
      n.end = n.end - n.start + nt;
      n.start = nt;
      moved++;
    }
  }
  if (moved) afterEdit();
  return moved;
}
/* 外部编辑（鼓组编辑器等）：按指定轨道做快照并同步刷新；ti < 0 时做全量快照（智能伴奏等）。
   label 可选，只影响历史面板的展示文案。 */
function pushStateForTrack(ti, label) {
  const s = song(); if (!s) return;
  if (ti < 0 || isMultiEdit()) {
    pushSnapshot(undoStack, makeAllSnapshot(label));
    redoStack.length = 0;
    return;
  }
  if (!s.tracks[ti]) return;
  pushSnapshot(undoStack, makeTrackSnapshot(ti, label));
  redoStack.length = 0;
}
function notifyExternalEdit() { afterEdit(); }
/** 仅刷新显示层（改轨道颜色后调用，不写入撤销栈）。 */
function refreshVisual() { markDirty(); draw(); }
function resetView() { viewTick.value = 0; zoom.value = 1; fit(); }

defineExpose({
  setZoom, setViewTick, zoomBy, fit, focusSelection, resetView,
  viewInfo: () => ({ viewTick: viewTick.value, pxPerTick: pxPerTick.value, width: wrap.value?.clientWidth || 0 }),
  deleteSelected, quantizeSelected, transposeSelected, velRampSelected,
  copySelected, pasteAt, duplicateSelected, selectSamePitch,
  selectAll, selectNone, selCount, selInfo,
  setSelVel, setSelBend, setSelMidi, setSelStart, setSelLen, applyVelCurve, replaceNotes, selNotes, selRef, selectNotes, applyDraft,
  toggleMute, setSelMuted, selMuted,
  addPedal, delPedal, selSpan, addNote, deleteNotes, pushStateForTrack, ensureWritable, notifyExternalEdit, refreshVisual,
  // 参数化工具的实时预览（M2）
  beginPreview, previewing, previewCount, applyPreviewNow, commitPreview, cancelPreview,
  // 悬停工具条（M3）
  hoverAction, selectHover, hitAt,
  // 步进输入（M4）
  setStepCursor, stepBy, stepAt,
  // 轨道级外部编辑（M5）
  editNote, deleteNoteExternal, insertKeySwitch,
  undo, redo, canUndo, canRedo, clearHistory, historySnapshots, recordLyrics,
  snapSelToAudio,
  // 乐谱视图（五线谱）对外：滚动/谱号/插入时值/重绘
  scoreScrollY, scoreClef, insertTicks, insertDot, setInsert, draw,
});

/* ---------------- 生命周期 ---------------- */
// 绘制循环改为「按需重绘」：只有在内容变化（dirty）或正在播放（播放头每帧移动）时才真正画。
// 原实现无条件每帧 draw()+ccDrawLane()，大 MIDI（9 万+音符）下会把主线程占满，
// 且被 KeepAlive 保活的组件离开页面后仍在烧 CPU —— 表现为「整个界面卡」。
let raf = 0;
let dirty = true;
// 可见性：KeepAlive 把被缓存的子树移入 0×0 的隐藏容器，v-show 隐藏同理，尺寸都会归零。
// onDeactivated 只会对被缓存组件的「根」触发，嵌套组件收不到 —— 所以用尺寸变化来判定可见性，
// 隐藏时 loop 直接空转（不读画布、不绘制）。
let visible = false;
// 高刷屏上 rAF 可达 300fps，而播放头/曲线这类连续重绘 60fps 已足够：
// 用最小帧间隔限流，避免 5 倍的无谓绘制（实测本机 rAF=300fps）。
const MIN_FRAME_MS = 15;
let lastPaint = 0;
function markDirty() { dirty = true; }
function loop(ts) {
  const now = ts || performance.now();
  if (visible && (dirty || state.playing) && (dirty || now - lastPaint >= MIN_FRAME_MS)) {
    const wasDirty = dirty;
    dirty = false;
    lastPaint = now;
    draw(!wasDirty);
    if (props.ccEnabled) ccDrawLane();
  }
  raf = requestAnimationFrame(loop);
}
function startLoop() { if (!raf) raf = requestAnimationFrame(loop); }
function stopLoop() { if (raf) { cancelAnimationFrame(raf); raf = 0; } }

watch(() => song()?.checkpointRevision, () => {
  cancelInput();
  selection.clear(); emit('select'); markDirty(); draw(); nextTick(ccDrawLane);
});
watch(song, (_,previous) => {
  scoreSnapshotLayout = null;
  cancelInput();
  forgetEdits(previous,'midi');
  if (previewBase) { restorePreviewBase(); previewBase = null; }
  clearHistory();
  selection.clear();
  emit('select');
  _autoScale = null;
  resetView();
  markDirty();
  draw();
});
watch(() => props.trackIndex, () => {
  cancelInput();
  selection.clear(); emit('select'); onHoverLeave();
  markDirty(); draw();
  if (props.ccEnabled) ccDrawLane();
});
watch(() => props.editTracks, () => {
  cancelInput();
  if(previewBase)cancelPreview();
  // A deselected lane must not retain writable references in a single-track
  // selection, where the next edit only snapshots the current track.
  if(selection.size)selectNotes([...selection]);
  markDirty();
}, { deep: true });
watch([() => props.tool, () => props.locked], () => {
  cancelInput();onHoverLeave();
  if(props.locked&&previewBase)cancelPreview();
  for(const el of [canvas.value,ccCanvas.value,ccCanvas2.value])if(el)el.style.cursor=props.tool==='pan'?'grab':props.locked?'not-allowed':'';
  markDirty(); draw();
});
// 视图切换（卷帘 ↔ 五线谱）：绘制是按需重绘的，不标脏就不会自己画
watch(() => props.view, () => { cancelInput(); scoreScrollY.value = 0; markDirty(); nextTick(draw); });
watch([() => props.ccNumber, () => props.cc2Number], () => { cancelInput(); ccDrawLane(); });
watch([() => props.ccEnabled, () => props.cc2Enabled], () => {
  cancelInput();
  resizeRoll(availH());
  markDirty();
}, { flush: 'post' });
watch(() => props.ccMode, () => { cancelInput(); markDirty(); });
watch(() => props.scaleMode, () => { markDirty(); draw(); });
watch(() => props.scaleSpec, () => { markDirty(); draw(); }, { deep: true });
/* 着色方案、默认力度、步进参数都是「只影响绘制」的 prop：没有这个 watch，
   改了色卡要等下一次交互（鼠标移动/选择）才重绘 —— 用户看到的就是「点了没反应」。 */
watch(() => [props.colorMode, props.stepOn, props.stepTicks, props.defaultVelocity, props.ccMode],
  () => { markDirty(); draw(); });
watch(() => props.chordTrack, () => { markDirty(); draw(); }, { deep: true });
watch(() => props.audio, () => { _onsetsCache = null; markDirty(); draw(); });
watch(() => props.ksMap, () => { markDirty(); draw(); }, { deep: true });
/* 校对底图：换图 / 调不透明度 / 微调偏移 / 改宽度都要立刻重绘（否则又是"点了没反应"） */
watch(() => props.underlay, () => { markDirty(); draw(); }, { deep: true });
// 播放中由 state.playing 兜底每帧重绘；暂停时拖动进度条 / 定位也要跟着走
watch(() => state.curSec, () => { if (!state.playing) markDirty(); });

// 主题切换：applyTheme 直接改 documentElement 的内联样式，监测到就失效颜色缓存
let palObs = null;
let ro = null;
onMounted(async () => {
  await nextTick();
  ctx2d = canvas.value.getContext('2d');
  H.value = availH();
  resetView();
  // 跟随舞台尺寸：窗口/检查器变化时重算卷帘高度，保证铺满且不重叠车道
  if (typeof ResizeObserver !== 'undefined' && wrap.value) {
    const syncVisible = () => {
      const v = wrap.value ? (wrap.value.clientWidth > 0 && wrap.value.clientHeight > 0) : false;
      if (v !== visible) { visible = v; markDirty(); }
    };
    syncVisible();
    ro = new ResizeObserver(() => {
      cancelInput();
      resizeRoll(availH());
      syncVisible();
      // Width-only changes (sidebar, inspector) also invalidate hit geometry.
      markDirty();
    });
    ro.observe(wrap.value);
  }
  if (typeof MutationObserver !== 'undefined') {
    palObs = new MutationObserver(() => { invalidatePalette(); markDirty(); });
    palObs.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
  }
  startLoop();
});
onActivated(() => { markDirty(); startLoop(); });
onDeactivated(() => { cancelInput(); stopLoop(); scoreSnapshotLayout = null; staticSnapshot = null; });
onBeforeUnmount(() => {
  cancelInput();
  stopLoop();
  if (ro) { ro.disconnect(); ro = null; }
  if (palObs) { palObs.disconnect(); palObs = null; }
});
</script>

<template>
  <div class="ed-roll-frame" :class="{ piano: view === 'piano' }" @wheel.prevent="onWheel">
    <template v-if="view === 'piano'">
      <div class="roll-corner">{{ previewPitch == null ? meterText : noteName(previewPitch) }}</div>
      <canvas ref="ruler" class="roll-ruler" :aria-label="t('播放位置')" @pointerdown="rulerGesture.down"></canvas>
      <div class="roll-keybed">
        <canvas ref="keys" class="roll-keys" :title="t('试听')" :style="{ height: H + 'px' }"
                @pointerdown="keyGesture.down"></canvas>
        <div v-if="ccEnabled" class="cc-caption">{{ laneName(ccNumber) }}</div>
        <div v-if="ccEnabled && cc2Enabled" class="cc-caption">{{ laneName(cc2Number) }}</div>
      </div>
    </template>
    <div class="ed-canvas-wrap" ref="wrap" data-guide="edit-canvas" @contextmenu.prevent="onCtxMenu">
      <canvas ref="canvas" :style="{ height: H + 'px' }" tabindex="0" :aria-label="t(props.view==='score'?'乐谱':'钢琴卷帘')"
        aria-keyshortcuts="Shift+F10 ArrowUp ArrowDown ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight" aria-haspopup="menu" @keydown="noteMenuKey"
        @pointerdown="beginRoll" @pointermove="onHoverMove" @pointerleave="onHoverLeave"></canvas>
      <output v-if="gestureLabel" class="roll-edit-label" :style="{left:gestureLabel.x+'px',top:gestureLabel.y+'px'}">{{ gestureLabel.text }}</output>
      <div v-if="ccEnabled" class="cc-lane" :style="{ height: CC_LANE_H + 'px' }">
        <canvas ref="ccCanvas" class="cc-lane-canvas" tabindex="0" :aria-label="laneName(ccNumber)"
          :title="laneName(ccNumber)+' · ←→ ↑↓ · '+(ccNumber===VELOCITY_LANE?t('恢复默认')+' Del':'Insert / Del · Shift+←→')"
          @keydown="ccKey" @blur="cursorAt($event.currentTarget,null)" @pointerdown="beginRoll" @pointermove="ccHover" @contextmenu.stop.prevent="deleteController"></canvas>
        <output class="cc-label" v-if="ccCursor?.root===ccCanvas">{{ccCursor.label}}</output>
      </div>
      <div v-if="ccEnabled && cc2Enabled" class="cc-lane" :style="{ height: CC_LANE_H + 'px' }">
        <canvas ref="ccCanvas2" class="cc-lane-canvas" tabindex="0" :aria-label="laneName(cc2Number)"
          :title="laneName(cc2Number)+' · ←→ ↑↓ · '+(cc2Number===VELOCITY_LANE?t('恢复默认')+' Del':'Insert / Del · Shift+←→')"
          @keydown="ccKey" @blur="cursorAt($event.currentTarget,null)" @pointerdown="beginRoll" @pointermove="ccHover" @contextmenu.stop.prevent="deleteController"></canvas>
        <output class="cc-label" v-if="ccCursor?.root===ccCanvas2">{{ccCursor.label}}</output>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ed-roll-frame {
  width: 100%; height: 100%; box-sizing: border-box; overflow: hidden; background: var(--canvas);
  border: 1px solid var(--hairline); border-radius: var(--r-md);
}
.ed-roll-frame.piano { display: grid; grid-template-columns: 50px minmax(0,1fr); grid-template-rows: 22px minmax(0,1fr); }
.roll-ruler, .roll-keys { display: block; width: 100%; min-width: 0; }
.roll-ruler { height: 22px; cursor: pointer; touch-action: none; }
.roll-edit-label {
  pointer-events: none; position: absolute; z-index: 2; padding: 5px 8px; white-space: pre;
  font: 600 var(--fs-xs) var(--font-num); font-variant-numeric: tabular-nums;
  color: var(--ink); background: var(--surface); border: 1px solid var(--hairline); border-radius: var(--r-sm);
}
.roll-keys { cursor: pointer; touch-action: none; }
.roll-keybed { overflow: hidden; }
.roll-corner, .cc-caption {
  display: grid; place-items: center; color: var(--stone); font: 600 var(--fs-xs) var(--font-num);
  background: var(--surface); border-inline-end: 1px solid var(--hairline);
}
.roll-corner { border-bottom: 1px solid var(--hairline); }
.cc-caption { height: v-bind('CC_LANE_H + "px"'); border-top: 1px solid var(--hairline); box-sizing: border-box; }
.ed-canvas-wrap { position: relative; width: 100%; height: 100%; overflow: hidden; }
.ed-canvas-wrap canvas { display: block; width: 100%; cursor: crosshair; touch-action: none; }
.cc-lane {position:relative;border-top:1px solid var(--hairline);background:var(--surface)}
.cc-label {position:absolute;right:6px;top:4px;padding:1px 5px;font-size:var(--fs-xs);background:var(--surface);color:var(--text);pointer-events:none}
.cc-lane-canvas:focus-visible,.ed-canvas-wrap>canvas:focus-visible {outline:2px solid var(--brand);outline-offset:-2px}
.cc-lane-canvas { display: block; width: 100%; height: 100%; cursor: crosshair; touch-action: none; }
</style>
