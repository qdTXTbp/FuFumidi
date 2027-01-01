<script setup>
import { TRACK_FALLBACK } from '../core/palette.js';
import { ref, computed, watch, onMounted, onBeforeUnmount, onActivated, onDeactivated, nextTick } from 'vue';
import { useAppStore } from '../stores/app';
import { noteName } from '../core/util.js';
import { toRaw } from 'vue';
import { overviewWindow, overviewWidth, paintPitchOverview } from '../core/editor-overview.js';
import { observeDocumentRevision } from '../core/mcp-revision.js';

const app = useAppStore();
const state = app;
const currentSong = computed(() => app.currentSong);

const wrap = ref(null);
const canvas = ref(null);
let ctx2d = null;
let raf = null;

// 绘制范围（音高区间，随内容自适应）
let loNote = 21, hiNote = 108;
let noteCount = 0;
let atlas = null;
let boundsDirty = true;
function resetNotes() {
  atlas = null;
  boundsDirty = true;
  markDirty();
}

function computeRange(song) {
  let lo = 127, hi = 0;
  noteCount = 0;
  for (const tr of song.tracks) {
    noteCount += tr.notes.length;
    for (const n of toRaw(tr.notes)) {
      if (n.midi < lo) lo = n.midi;
      if (n.midi > hi) hi = n.midi;
    }
  }
  loNote = hi >= lo ? Math.max(0, lo - 3) : 21;
  hiNote = hi >= lo ? Math.min(127, hi + 3) : 108;
  boundsDirty = false;
}

// The play page shows 60% of the song. Even a correctly clipped view can
// contain hundreds of thousands of notes, so slide a bounded cached layer.
function drawOverview(song, w, h, dpr, rowH, pal, viewStart, viewEnd) {
  const width = overviewWidth(Math.ceil(w / 0.6), atlas?.width, noteCount);
  const scale = Math.min(dpr, 8192 / width, 8192 / h, Math.sqrt(8388608 / (width * h)));
  if (!atlas || atlas.width !== width || atlas.height !== h || atlas.scale !== scale || atlas.pal !== pal || atlas.song !== song) {
    const buffer = document.createElement('canvas');
    buffer.width = Math.max(1, Math.ceil(width * scale));
    buffer.height = Math.max(1, Math.ceil(h * scale));
    const g = buffer.getContext('2d');
    if (!g) return;
    g.setTransform(buffer.width / width, 0, 0, buffer.height / h, 0, 0);
    paintPitchOverview(g, song, width, loNote, hiNote, rowH,
      (tr, i) => pal.brandColors[(tr.index ?? i) % pal.brandColors.length]);
    atlas = { width, height: h, scale, pal, song, buffer };
  }
  const { buffer } = atlas;
  const columns = buffer.width / song.totalTicks;
  ctx2d.drawImage(buffer, viewStart * columns, 0, (viewEnd - viewStart) * columns, buffer.height, 0, 0, w, h);
}
function cssVar(name, fb) {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fb;
  } catch (e) { return fb; }
}

/* 主题颜色令牌缓存：按主题一次性解析，主题切换由 applyTheme 写 documentElement
   内联样式触发 MutationObserver 失效。原先每帧 ~16 次 getComputedStyle。 */
let _pal = null;
function palette() {
  if (_pal) return _pal;
  const brandColors = [];
  for (let i = 1; i <= 8; i++) brandColors.push(cssVar('--track-' + i, TRACK_FALLBACK[i - 1]));
  _pal = {
    canvas: cssVar('--canvas', '#ffffff'),
    surface: cssVar('--surface', '#f7f8fa'),
    hair: cssVar('--hairline', 'rgba(10,10,10,.1)'),
    border2: cssVar('--border-strong', 'rgba(10,10,10,.18)'),
    rowAlt: cssVar('--row-alt', 'rgba(10,10,10,0.028)'),
    playhead: cssVar('--playhead', '#ff5530'),
    playheadSoft: cssVar('--playhead-soft', 'rgba(255,85,48,0.08)'),
    stone: cssVar('--stone', 'rgba(10,10,10,0.45)'),
    brandColors,
  };
  return _pal;
}
function invalidatePalette() { _pal = null; }

function draw() {
  const cv = canvas.value, w = wrap.value;
  if (!active || !visible || !cv || !w || !ctx2d || !w.clientWidth) return;
  const dpr = window.devicePixelRatio || 1;
  const W = w.clientWidth;
  // 高度取容器实测值（styles.css 用 clamp 控制），回退 320px；不再写死
  const H = Math.max(120, Math.round(w.clientHeight || 320));
  if (cv.width !== Math.floor(W * dpr) || cv.height !== Math.floor(H * dpr)) {
    cv.width = Math.floor(W * dpr); cv.height = Math.floor(H * dpr);
  }
  ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx2d.clearRect(0, 0, W, H);

  // 背景（跟随主题）
  const pal = palette();
  const g = ctx2d.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, pal.canvas); g.addColorStop(1, pal.surface);
  ctx2d.fillStyle = g; ctx2d.fillRect(0, 0, W, H);

  const song = toRaw(currentSong.value?.song);
  if (!song || !(song.totalTicks > 0)) return;
  if (boundsDirty) computeRange(song);

  const rowH = H / (hiNote - loNote + 1);
  const { tick: curTick, from: viewStart, to: viewEnd, xOf } = overviewWindow(song, state.curSec, W);

  // 键盘背景（黑键）
  const isBlack = m => { const p = m % 12; return [1, 3, 6, 8, 10].includes(p); };
  const rowAlt = pal.rowAlt;
  for (let m = loNote; m <= hiNote; m++) {
    if (!isBlack(m)) continue;
    const y = (hiNote - m) * rowH;
    ctx2d.fillStyle = rowAlt;
    ctx2d.fillRect(0, y, W, rowH);
  }
  // 网格线（随主题）
  ctx2d.strokeStyle = pal.hair;
  ctx2d.lineWidth = 1;
  const tpb = Math.max(1, song.tpb || 480);
  const beatPx = W * tpb / (viewEnd - viewStart);
  const beatsPerBar = Math.max(1, song.sigMap?.[0]?.num || 4);
  const step = beatPx >= 5 ? 1 : beatsPerBar * Math.max(1, Math.ceil(10 / (beatPx * beatsPerBar)));
  const first = Math.ceil(viewStart / tpb / step) * step;
  for (let b = first; b * tpb < viewEnd; b += step) {
    const x = xOf(b * tpb);
    ctx2d.beginPath(); ctx2d.moveTo(x, 0); ctx2d.lineTo(x, H);
    ctx2d.strokeStyle = b % beatsPerBar === 0 ? pal.border2 : pal.hair;
    ctx2d.stroke();
  }

  if (noteCount >= 8192) {
    drawOverview(song, W, H, dpr, rowH, pal, viewStart, viewEnd);
  } else {
    for (const tr of song.tracks) {
      ctx2d.fillStyle = pal.brandColors[tr.index % pal.brandColors.length];
      for (const n of tr.notes) {
        if (n.end < viewStart || n.start > viewEnd) continue;
        const x = xOf(n.start), w2 = Math.max(2, xOf(n.end) - x);
        const inset = Math.min(1, rowH / 4);
        const y = (hiNote - n.midi) * rowH + inset;
        ctx2d.globalAlpha = 0.315;
        ctx2d.fillRect(x, y, w2, rowH - 2 * inset);
        ctx2d.globalAlpha = 0.9;
        ctx2d.fillRect(x, y, w2, Math.min(4, rowH * 0.5));
      }
    }
    ctx2d.globalAlpha = 1;
  }

  // 播放头（主题令牌：默认与卷帘一致的 coral）
  const px = xOf(curTick);
  const pg = ctx2d.createLinearGradient(0, 0, 0, H);
  pg.addColorStop(0, pal.playhead);
  pg.addColorStop(1, pal.playheadSoft);
  ctx2d.fillStyle = pg;
  ctx2d.fillRect(px - 1, 0, 2.5, H);
  ctx2d.fillStyle = pal.playhead;
  ctx2d.fillRect(px - 4, 0, 8, 3);

  // 音名标签（最左）
  ctx2d.font = '10px "FuFumidi Mochi", monospace';
  ctx2d.textAlign = 'left';
  const labelColor = pal.stone;
  for (let m = loNote; m <= hiNote; m += 12) {
    const y = (hiNote - m) * rowH;
    ctx2d.fillStyle = labelColor;
    ctx2d.fillText(noteName(m), 5, y + rowH - 3);
  }
}

// 绘制循环改为「按需重绘」：只有内容变化（dirty）或正在播放时才画。
// 原实现无条件每帧全量重画「全曲概览」（大 MIDI 下每帧约 1.1 万+ 音符 × 2 次 fillRect），
// 且本组件位于 <KeepAlive> 内，离开演奏页后仍在满帧烧 CPU —— 全应用卡顿的主因。
let dirty = true;
let active = true;
// 可见性：KeepAlive 把被缓存的子树移入 0×0 隐藏容器（v-show 隐藏同理），尺寸归零。
// onDeactivated 只对被缓存组件的「根」触发，嵌套组件收不到 —— 用尺寸变化判定可见性，
// 隐藏时 loop 空转，不再满帧重画全曲概览。
let visible = false;
// 高刷屏 rAF 可达 300fps：播放头连续重绘限流到 ~60fps，省掉 5 倍无谓绘制
const MIN_FRAME_MS = 15;
let lastPaint = 0;
function markDirty() { dirty = true; startLoop(); }
function loop(ts) {
  raf = null;
  if (!visible || !active) return;
  const now = ts || performance.now();
  if (dirty || (state.playing && now - lastPaint >= MIN_FRAME_MS)) {
    dirty = false; lastPaint = now; draw();
  }
  if (state.playing) startLoop();
}
function startLoop() { if (!raf && active && visible && ctx2d) raf = requestAnimationFrame(loop); }
function stopLoop() { if (raf) { cancelAnimationFrame(raf); raf = null; } }

function onResize() { markDirty(); }
watch(() => state.playing, markDirty);
watch(() => state.curSec, () => { if (!state.playing) markDirty(); });

let ro = null;
let palObs = null;
onMounted(async () => {
  await nextTick();
  ctx2d = canvas.value.getContext('2d');
  resetNotes();
  window.addEventListener('resize', onResize);
  // 容器尺寸变化（窗口缩放 / 播放栏收起）时重算高度重绘
  if (typeof ResizeObserver !== 'undefined' && wrap.value) {
    const syncVisible = () => {
      const v = wrap.value ? (wrap.value.clientWidth > 0 && wrap.value.clientHeight > 0) : false;
      if (v !== visible) { visible = v; markDirty(); }
    };
    syncVisible();
    ro = new ResizeObserver(() => { syncVisible(); markDirty(); });
    ro.observe(wrap.value);
  } else { visible = true; }
  if (typeof MutationObserver !== 'undefined') {
    palObs = new MutationObserver(() => { invalidatePalette(); markDirty(); });
    palObs.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
  }
  startLoop();
});
onActivated(() => { active = true; markDirty(); });
onDeactivated(() => { active = false; stopLoop(); atlas = null; });
onBeforeUnmount(() => {
  active = false;
  stopLoop();
  window.removeEventListener('resize', onResize);
  if (ro) { ro.disconnect(); ro = null; }
  if (palObs) { palObs.disconnect(); palObs = null; }
});

watch(() => {
  const song = currentSong.value?.song;
  if (!song) return null;
  return [song, observeDocumentRevision(song), song.totalTicks, ...song.tracks.flatMap(tr => [tr.notes, tr.notes.length])];
}, resetNotes);
</script>

<template>
  <div class="pianoroll-wrap" ref="wrap">
    <canvas ref="canvas"></canvas>
  </div>
</template>
