<script setup>
// ACE 作曲台波形时间轴：整首歌的柱状波形、已生成头、播放头与拖拽定位。
// 引擎（AcePcmPlayer）维护每 1024 帧的峰值表，这里只负责画布渲染与指针交互。
import { ref, onMounted, onBeforeUnmount, watch } from 'vue';

const props = defineProps({
  player: { type: Object, required: true },
  totalSeconds: { type: Number, default: 1 },
  generatedSeconds: { type: Number, default: 0 },
  label: { type: String, default: '' },
});
const emit = defineEmits(['seek']);

const canvas = ref(null);
const hoverX = ref(null);
const scrubbing = ref(false);
let scrubSeconds = null;
let raf = 0;
let width = 0;
let height = 0;
let dpr = 1;
let observer = null;
let accent = '';
let accentTicks = 0;

function readAccent(el) {
  try {
    const style = getComputedStyle(el);
    const v = style.getPropertyValue('--accent').trim() || style.getPropertyValue('--accent-sapphire').trim();
    if (v) accent = v;
  } catch (e) { /* 取不到主题色时本轮跳过绘制 */ }
}

function resize() {
  const el = canvas.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  dpr = Math.min((typeof window !== 'undefined' && window.devicePixelRatio) || 1, 2);
  width = rect.width;
  height = Math.max(48, rect.height);
  el.width = Math.max(1, Math.floor(width * dpr));
  el.height = Math.max(1, Math.floor(height * dpr));
}

function draw() {
  raf = requestAnimationFrame(draw);
  const el = canvas.value;
  if (!el) return;
  const ctx = el.getContext('2d');
  if (!ctx || !width || !height) return;
  if ((accentTicks++ % 45) === 0 || !accent) readAccent(el);
  if (!accent) return;

  const total = Math.max(Number(props.totalSeconds) || 1, 1);
  const produced = Math.max(0, Math.min(Number(props.generatedSeconds) || 0, total));
  const barWidth = 2;
  const gap = 1.6;
  const step = barWidth + gap;
  const columns = Math.floor(width / step);
  if (columns < 2) return;

  const mid = height / 2;
  const player = props.player;
  const playhead = Math.max(0, Math.min(total, Number(player && player.currentSeconds) || 0));

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  // 基线
  ctx.globalAlpha = 0.1;
  ctx.fillStyle = accent;
  ctx.fillRect(0, mid - 0.5, width, 1);
  ctx.globalAlpha = 1;

  for (let i = 0; i < columns; i++) {
    const x = i * step;
    const t = (i / columns) * total;
    const span = total / columns;
    if (t > produced) continue;
    const peak = player && typeof player.peakRange === 'function' ? player.peakRange(t, t + span) : 0;
    const amplitude = Math.max(peak, 0.035) * (mid - 4);
    const isPast = t <= playhead;
    ctx.globalAlpha = isPast ? 0.96 : 0.4;
    const h = Math.max(1.2, amplitude);
    ctx.fillRect(x, mid - h, barWidth, h * 2);
  }
  ctx.globalAlpha = 1;

  // 已生成头：还有音频没到时，在边界处画一缕柔光
  if (produced > 0 && total - produced > 1) {
    const headX = (produced / total) * width;
    ctx.save();
    ctx.globalAlpha = 0.24;
    ctx.fillStyle = accent;
    ctx.fillRect(headX - 26, 0, 26, height);
    ctx.restore();
  }

  // 播放头（拖拽时显示落点预览）
  const headSeconds = scrubbing.value && scrubSeconds != null ? Math.min(total, Math.max(0, scrubSeconds)) : playhead;
  const px = Math.min(width - 1, (headSeconds / total) * width);
  ctx.save();
  ctx.globalAlpha = scrubbing.value ? 0.85 : 0.95;
  ctx.fillStyle = accent;
  ctx.shadowColor = accent;
  ctx.shadowBlur = scrubbing.value ? 14 : 9;
  ctx.fillRect(px, 0, scrubbing.value ? 2.2 : 1.6, height);
  ctx.restore();

  // 悬停参考线
  const hover = hoverX.value;
  if (hover != null && !scrubbing.value) {
    ctx.globalAlpha = 0.32;
    ctx.fillStyle = accent;
    ctx.fillRect(hover * width - 0.5, 0, 1, height);
    ctx.globalAlpha = 1;
  }
}

function fractionAt(clientX, el) {
  const rect = el.getBoundingClientRect();
  if (!rect.width) return 0;
  return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
}
function secondsAt(clientX, el) {
  return fractionAt(clientX, el) * Math.max(Number(props.totalSeconds) || 1, 1);
}

function onPointerDown(e) {
  const el = canvas.value;
  if (!el) return;
  try { el.setPointerCapture(e.pointerId); } catch (err) { /* 某些合成事件无捕获 */ }
  scrubbing.value = true;
  scrubSeconds = secondsAt(e.clientX, el);
  hoverX.value = fractionAt(e.clientX, el);
}
function onPointerMove(e) {
  const el = canvas.value;
  if (!el) return;
  const f = fractionAt(e.clientX, el);
  hoverX.value = f;
  if (scrubbing.value) scrubSeconds = f * Math.max(Number(props.totalSeconds) || 1, 1);
}
function onPointerUp(e) {
  if (!scrubbing.value) return;
  const el = canvas.value;
  if (!el) return;
  const target = secondsAt(e.clientX, el);
  scrubbing.value = false;
  scrubSeconds = null;
  emit('seek', target);
}
function onPointerCancel() {
  scrubbing.value = false;
  scrubSeconds = null;
}
function onPointerLeave() {
  hoverX.value = null;
}

onMounted(() => {
  resize();
  if (typeof ResizeObserver !== 'undefined' && canvas.value) {
    observer = new ResizeObserver(resize);
    observer.observe(canvas.value);
  }
  raf = requestAnimationFrame(draw);
});
onBeforeUnmount(() => {
  cancelAnimationFrame(raf);
  if (observer) { try { observer.disconnect(); } catch (e) { /* 已断开 */ } }
});
watch(() => [props.totalSeconds, props.generatedSeconds], () => { /* 画布循环自行读取最新值 */ });
</script>

<template>
  <canvas
    ref="canvas"
    class="ace-wave"
    role="slider"
    :aria-label="label || '波形时间轴'"
    :aria-valuemin="0"
    :aria-valuemax="Math.round(totalSeconds)"
    :aria-valuenow="Math.round(Math.max(0, Math.min(totalSeconds, Number(player && player.currentSeconds) || 0)))"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerCancel"
    @pointerleave="onPointerLeave"
  ></canvas>
</template>

<style scoped>
.ace-wave {
  display: block;
  width: 100%;
  height: 100%;
  cursor: pointer;
  touch-action: none;
  user-select: none;
}
</style>
