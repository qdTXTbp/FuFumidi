<script setup lang="ts">
// ============================================================
// 参数曲线编辑器（M6，借 Synthesizer V / VOCALOID 的参数曲线）
// ============================================================
// ★ 为什么要有它：音高曲线以前只有「加点 / 清空 + 两个数字输入框」——
//   要画一条渐滑得先想清楚第几拍多少音分，再一个个敲进去。这里把它变成**能画的曲线**：
//   画笔 / 直线 / 橡皮 / 平滑，拖到哪改到哪。
//
// 数据契约：points = [{ beat, value }]（音高偏差用 cent）。
// 本组件只管「画」和「改本地副本」，落库交给父组件：
//   拖动过程中 emit('preview')，抬手才 emit('commit') —— 于是一次拖拽 = 一个撤销点。
//   （store.setPitchCurve 每次调用都会 pushUndo，逐帧提交会把撤销栈冲爆。）
import { ref, shallowRef, watch, onMounted, onDeactivated, onBeforeUnmount, nextTick } from 'vue';
import { t } from '../../core/i18n.js';
/* 手写笔 / 触控（M9 收尾）：掌侧误触与第二根手指（曲线是"一路画过去"，被抢指针就会断线） */
import { pointerDrag } from '../../core/direct-manipulation.js';
import { nearestNode, moveNode, brushStroke, sameNodes } from '../../core/curve_brush.js';

const props = defineProps({
  owner: {type:String,default:''},
  points: { type: Array, default: () => [] },
  min: { type: Number, default: -1200 },
  max: { type: Number, default: 1200 },
  beats: { type: Number, default: 16 },
  beatsPerBar: { type: Number, default: 4 },
  tool: { type: String, default: 'draw' },     // draw | line | erase
  unit: { type: String, default: 'cent' },
  height: { type: Number, default: 150 },
  snap: { type: Number, default: 0 },           // >0 时落点吸附到这个拍长（0 = 不吸）
  locked: { type: Boolean, default: false },    // 锁定后只读（防「只是想看看」时误改）
  /* 叠加参考轨（M6c 收尾）：把**另一条轨的同名曲线**画成灰线做对照。
     只读、不参与命中判定 —— 于是"看着别人的曲线调自己的"不会误改参考轨。 */
  ghostPoints: { type: Array, default: () => [] },
  ghostLabel: { type: String, default: '' },
});
const emit = defineEmits(['preview', 'commit']);

const wrap = ref<HTMLCanvasElement | null>(null);
type Point = {beat:number;value:number};
const local = shallowRef<Point[]>([]);
const hover = ref<{ beat: number; value: number } | null>(null);
let ro: ResizeObserver | null = null;
let dragging = false;
let snapshot: { beat: number; value: number }[] = [];   // 拖拽起点（Esc 可回退）

function clone(pts: any[]) {
  return (pts || []).map((p: any) => ({ beat: Number(p.beat) || 0, value: Number(p.value ?? p.cents) || 0 }))
    .sort((a, b) => a.beat - b.beat);
}
watch(() => props.points, (v) => {
  const next=clone(v);
  if(dragging && sameNodes(next,snapshot))return;
  if(dragging)gesture.cancel('data');
  if(sameNodes(next,local.value))return;
  local.value=next;draw();
}, { deep: true });
watch(()=>[props.owner,props.tool,props.locked,props.min,props.max,props.beats,props.height,props.snap],()=>{
  gesture.cancel('tools');
  if(wrap.value)wrap.value.style.cursor='';
  local.value=clone(props.points);hover.value=null;nextTick(draw);
});
watch(() => props.ghostPoints, () => { draw(); }, { deep: true });
onMounted(() => { local.value = clone(props.points); if (typeof ResizeObserver !== 'undefined' && wrap.value) { ro = new ResizeObserver(() => draw()); ro.observe(wrap.value); } nextTick(draw); });
onDeactivated(()=>gesture.cancel('route'));
onBeforeUnmount(() => { gesture.cancel('unmount');ro?.disconnect();ro=null; });

/* ---------------- 坐标换算 ---------------- */
const W = () => (wrap.value ? wrap.value.clientWidth : 600);
const H = () => props.height;
const span = () => Math.max(1, props.beats);
const xOf = (beat: number) => (beat / span()) * W();
const yOf = (v: number) => H() - ((v - props.min) / (props.max - props.min)) * H();
const beatAt = (x: number) => Math.max(0, Math.min(span(), (x / Math.max(1, W())) * span()));
const valAt = (y: number) => Math.max(props.min, Math.min(props.max, props.min + (1 - y / H()) * (props.max - props.min)));

function snapBeat(b: number) {
  return Math.min(span(),props.snap > 0 ? Math.round(b / props.snap) * props.snap : Math.round(b * 1000) / 1000);
}

/* ---------------- 绘制 ---------------- */
function draw() {
  const cv = wrap.value; if (!cv) return;
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, W()), h = H();
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  }
  const g = cv.getContext('2d'); if (!g) return;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const css = (n: string, fb: string) => (getComputedStyle(document.documentElement).getPropertyValue(n).trim() || fb);
  const hair = css('--hairline', '#e6e6e6'), stone = css('--stone', '#9aa0a6'), accent = css('--accent', '#ff5530');
  const ink = css('--ink', '#111');
  g.fillStyle = css('--surface-soft', '#fafafa'); g.fillRect(0, 0, w, h);
  // 小节线 + 拍线
  const per = Math.max(0.25, props.beatsPerBar || 4);
  g.strokeStyle = hair; g.lineWidth = 1;
  const stride=span()<=w/3?1:Math.max(1,per*Math.ceil(span()*4/Math.max(1,w*per)));
  for (let b = 0; b <= span() + 1e-6; b += stride) {
    const x = Math.round(xOf(b)) + 0.5;
    const bar = Math.abs(b % per) < 1e-6;
    g.globalAlpha = bar ? 0.9 : 0.45;
    g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke();
  }
  g.globalAlpha = 1;
  // 0 线与量程刻度
  g.strokeStyle = stone; g.globalAlpha = 0.6; g.setLineDash([4, 4]);
  g.beginPath(); g.moveTo(0, Math.round(yOf(0)) + 0.5); g.lineTo(w, Math.round(yOf(0)) + 0.5); g.stroke();
  g.setLineDash([]); g.globalAlpha = 1;
  g.fillStyle = stone; g.font = '10px "FuFumidi Mochi", monospace'; g.textAlign = 'left'; g.textBaseline = 'top';
  g.fillText(String(props.max) + ' ' + props.unit, 4, 3);
  g.fillText(String(props.min), 4, h - 12);
  /* 参考轨（灰线）画在主曲线**之前**：它是背景对照，不该压住正在编辑的那条。
     同样走"二次贝塞尔取中点"的平滑，保持这套视觉语言的连续性要求。 */
  const ghost = clone(props.ghostPoints || []);
  if (ghost.length) {
    const gx = (b: number) => xOf(b), gy = (v: number) => yOf(v);
    g.globalAlpha = 0.55; g.strokeStyle = stone; g.lineWidth = 1.6;
    g.lineJoin = 'round'; g.lineCap = 'round';
    g.beginPath();
    if (ghost.length === 1) { g.arc(gx(ghost[0].beat), gy(ghost[0].value), 2, 0, Math.PI * 2); g.fillStyle = stone; g.fill(); }
    else {
      g.moveTo(gx(ghost[0].beat), gy(ghost[0].value));
      for (let i = 1; i < ghost.length - 1; i++) {
        const x1 = gx(ghost[i].beat), y1 = gy(ghost[i].value);
        const x2 = gx(ghost[i + 1].beat), y2 = gy(ghost[i + 1].value);
        g.quadraticCurveTo(x1, y1, (x1 + x2) / 2, (y1 + y2) / 2);
      }
      const gl = ghost[ghost.length - 1];
      g.lineTo(gx(gl.beat), gy(gl.value));
      g.stroke();
    }
    g.globalAlpha = 1;
    if (props.ghostLabel) {
      g.fillStyle = stone; g.font = '10px "FuFumidi Mochi", monospace'; g.textAlign = 'right'; g.textBaseline = 'top';
      g.fillText(t('参考：') + props.ghostLabel, w - 4, 3);
      g.textAlign = 'left';
    }
  }
  // 曲线：二次贝塞尔取中点（**不许用 lineTo 连折线**，连续性是这套视觉语言的硬要求）
  const pts = local.value;
  if (pts.length) {
    g.strokeStyle = accent; g.lineWidth = 2; g.lineJoin = 'round'; g.lineCap = 'round';
    g.beginPath();
    if (pts.length === 1) { g.arc(xOf(pts[0].beat), yOf(pts[0].value), 2.5, 0, Math.PI * 2); g.fillStyle = accent; g.fill(); }
    else {
      g.moveTo(xOf(pts[0].beat), yOf(pts[0].value));
      for (let i = 1; i < pts.length - 1; i++) {
        const x1 = xOf(pts[i].beat), y1 = yOf(pts[i].value);
        const x2 = xOf(pts[i + 1].beat), y2 = yOf(pts[i + 1].value);
        g.quadraticCurveTo(x1, y1, (x1 + x2) / 2, (y1 + y2) / 2);
      }
      const last = pts[pts.length - 1];
      g.lineTo(xOf(last.beat), yOf(last.value));
      g.stroke();
      g.fillStyle = ink;
      for (const p of pts) {
        if (xOf(p.beat) < -6 || xOf(p.beat) > w + 6) continue;
        g.beginPath(); g.arc(xOf(p.beat), yOf(p.value), 2.2, 0, Math.PI * 2); g.fill();
      }
    }
  }
  // 悬停读数
  if (hover.value) {
    const hx = xOf(hover.value.beat), hy = yOf(hover.value.value);
    g.strokeStyle = accent; g.globalAlpha = 0.35;
    g.beginPath(); g.moveTo(hx, 0); g.lineTo(hx, h); g.stroke();
    g.globalAlpha = 1;
    g.fillStyle = accent; g.beginPath(); g.arc(hx, hy, 3.2, 0, Math.PI * 2); g.fill();
    const label = hover.value.beat.toFixed(2) + ' ' + t('拍') + ' · ' + Math.round(hover.value.value) + ' ' + props.unit;
    g.font = '10px "FuFumidi Mochi", monospace'; g.textAlign = 'right'; g.textBaseline = 'bottom';
    const tw = g.measureText(label).width + 8;
    g.fillStyle = css('--canvas', '#fff'); g.globalAlpha = 0.9;
    g.fillRect(w - tw - 4, h - 16, tw, 14); g.globalAlpha = 1;
    g.fillStyle = ink; g.fillText(label, w - 8, h - 3);
  }
  if (!pts.length) {
    g.fillStyle = stone; g.font = '11px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(t('在网格上拖动即可画曲线（画笔 = 随手画，直线 = 两点之间插值，橡皮 = 擦掉经过的点）'), w / 2, h / 2);
  }
}

/* ---------------- 编辑 ---------------- */
function pos(e: MouseEvent) {
  const cv=wrap.value!,r=cv.getBoundingClientRect();
  // The canvas has a border, CSS zoom and the backing store has its own DPR.
  const x=(e.clientX-r.left)*cv.offsetWidth/Math.max(1,r.width)-cv.clientLeft;
  const y=((e.clientY-r.top)*cv.offsetHeight/Math.max(1,r.height)-cv.clientTop)*H()/Math.max(1,cv.clientHeight);
  return {x,y,beat:snapBeat(beatAt(x)),value:valAt(y)};
}
type Brush={index:number;anchor:Point;last:Point};
function applyStroke(d:Brush,p:Point) {
  if(d.index>=0) {
    local.value=moveNode(snapshot,d.index,p);
    hover.value=local.value[d.index];
  } else {
    const line=props.tool==='line',erase=props.tool==='erase';
    const step=props.snap>0?props.snap:span()/Math.max(1,W())*4;
    local.value=brushStroke(line?snapshot:local.value,line?d.anchor:d.last,p,{
      step,radius:erase?span()/Math.max(1,W())*8:Math.min(.02,step*.45),erase
    });
    hover.value=p;
  }
  d.last=p;
  emit('preview',clone(local.value));
  draw();
}
function begin(e:PointerEvent) {
  if(props.locked || !wrap.value || !W())return false;
  const {x,y,beat,value}=pos(e);
  const index=props.tool==='draw' && !e.altKey ?
    nearestNode(local.value,x,y,xOf,yOf,e.pointerType==='touch'?13:7):-1;
  const point={beat,value};
  const d={index,anchor:point,last:point};
  snapshot=clone(local.value);dragging=true;
  if(index<0)applyStroke(d,point);
  else {
    hover.value=snapshot[index];
    wrap.value.style.cursor='grabbing';
    draw();
  }
  return d;
}
function finish(commit:boolean) {
  dragging=false;
  if(wrap.value)wrap.value.style.cursor='';
  if(commit && !props.locked) {
    if(!sameNodes(local.value,snapshot)) emit('commit',clone(local.value));
  } else {
    local.value=clone(props.points);
    emit('preview',clone(local.value));
  }
  hover.value=null;
  draw();
}
const gesture=pointerDrag({
  start:begin,threshold:0,
  move(e:PointerEvent,s:{payload:Brush}) {
    const {beat,value}=pos(e);
    applyStroke(s.payload,{beat,value});
  },
  tap(){finish(true);},commit(){finish(true);},cancel(){finish(false);},
});
function onMove(e:PointerEvent) {
  if(gesture.active || e.isPrimary===false || !wrap.value)return;
  const {beat,value,x,y}=pos(e);
  const index=!props.locked&&props.tool==='draw'?nearestNode(local.value,x,y,xOf,yOf):-1;
  hover.value=index<0 ? {beat,value} : local.value[index];
  wrap.value.style.cursor=index>=0?'grab':'';
  draw();
}
function removePoint(e:MouseEvent) {
  if(props.locked || gesture.active || !wrap.value || !W())return;
  const {x,y}=pos(e);
  const index=nearestNode(local.value,x,y,xOf,yOf);
  if(index<0)return;
  snapshot=clone(local.value);
  local.value=local.value.filter((_,i)=>i!==index);
  finish(true);
}
function onLeave() {
  if (!dragging) {hover.value=null;draw();}
}
/* ---------------- 对外动作（父组件的工具条调用） ---------------- */
function smooth() {
  if(props.locked || gesture.active)return;
  const pts = clone(local.value); if (pts.length < 3) return;
  const out = pts.map((p, i) => {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
    return { beat: p.beat, value: Math.round((a.value + 2 * p.value + b.value) / 4) };
  });
  local.value = out; emit('commit', clone(out)); draw();
}
function quantize(grid: number) {
  if(props.locked || gesture.active)return;
  if (!(grid > 0)) return;
  const out = clone(local.value).map((p) => ({ beat: Math.round(p.beat / grid) * grid, value: p.value }))
    .sort((a, b) => a.beat - b.beat)
    .filter((p, i, arr) => i === 0 || Math.abs(p.beat - arr[i - 1].beat) > 1e-6);
  local.value = out; emit('commit', clone(out)); draw();
}
function revert() {
  if(props.locked || gesture.cancel('revert') || sameNodes(snapshot,local.value))return;
  local.value=clone(snapshot);draw();emit('commit',clone(local.value));
}
defineExpose({ smooth, quantize, revert, pointCount: () => local.value.length });
</script>

<template>
  <div class="cc-wrap">
    <canvas ref="wrap" class="cc-canvas" :class="{ locked: locked }" :style="{ height: height + 'px' }"
            @pointerdown="gesture.down" @pointermove="onMove" @pointerleave="onLeave" @contextmenu.prevent="removePoint"></canvas>
  </div>
</template>

<style scoped>
.cc-wrap { width: 100%; }
.cc-canvas { width: 100%; display: block; border: 1px solid var(--hairline); border-radius: var(--r-md); cursor: crosshair; touch-action: none; background: var(--surface-soft); }
.cc-canvas.locked { cursor: not-allowed; opacity: .92; }
</style>
