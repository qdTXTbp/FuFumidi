<script setup>
import ChordStrip from '../arrange/ChordStrip.vue';
import { rollSource } from '../../core/roll-source.js';
// 卷帘回放的缩放和走带交互参考 Vencent-Bill / xbGayxZ。
import { ref, computed, watch, nextTick, onMounted, onBeforeUnmount, onActivated, onDeactivated } from 'vue';
import { scoreMeasureMap, practiceRange, meterPulse } from '../../core/measure_map.js';
import { useAppStore } from '../../stores/app';
import { t } from '../../core/i18n.js';
import {
  ROLL_LIMITS, collectTracks, rollHeight, TAIL_PAD, zoomScroll,
  barSelection, tempoAtSec,
  isNoteActive, followScroll, centerScrollTop, tempoFactorOf,
} from '../../core/roll_preview.js';
import { trackColorOf } from '../../core/palette.js';
import { workbenchRange, setWorkbenchRange } from '../../core/workbench_range.js';
import { ensureAudio } from '../../audio.js';

const props = defineProps({ page: { type: Boolean, default: false } });
const app = useAppStore();

/* ---------------- 参数（默认值与参考稿一致） ---------------- */
const pxPerSec = ref(ROLL_LIMITS.pxPerSec.def);
const rowPx = ref(ROLL_LIMITS.rowPx.def);
const minHighlight = ref(ROLL_LIMITS.minHighlight.def);
const bpmInput = ref('');
let ownedTempo = null, previousTempo = 1;

const wrapEl = ref(null);
const canvas = ref(null);
const follow = ref(true);
const compact = ref(false);
const snap = ref(false);
const overview = ref(null), scrub = ref(null);
const barInput = ref(null);
let zoomAnchor = null, edgeRaf = 0;
const draft = ref(null);
const shared = computed(() => workbenchRange(songDoc.value));
const selection = computed(() => {
  if (draft.value !== null) return draft.value || null;
  const r = shared.value;
  return r ? { start: r.from, end: r.to } : null;
});
function commitSelection() {
  const d = draft.value;
  if (!d) return;
  setWorkbenchRange(songDoc.value, { from:d.start, to:d.end, rollDrag:rawSelection });
  discardDraft();
}
function discardDraft() { rawSelection = null; draft.value = null; }
let rawSelection = null;
function clearSelection() {
  discardDraft();
  setWorkbenchRange(songDoc.value, null);
}
function refreshSelection() {
  if (!rawSelection) return;
  const { a, b } = rawSelection;
  const s = songDoc.value;
  // false represents an invalid in-progress drag, null means show the shared range.
  draft.value = (snap.value ? barSelection(s,meters.value,a,b) : practiceRange(s,a,b)) || false;
}
function toggleSnap() {
  if (!rawSelection) rawSelection = shared.value?.rollDrag || null;
  const previous = selection.value;
  snap.value = !snap.value;
  refreshSelection();
  if (rawSelection && !selection.value) {
    // An unrounded drag may be too short, or be wholly inside the release tail.
    // Preserve the visible valid selection rather than hiding its endpoints.
    snap.value = !snap.value;
    draft.value = previous;
    app.toast(t('练习区间至少需要 0.1 秒'),'warn');
  }
  if (!drag) commitSelection();
}
const GUTTER = 38, RULER = 24;
let drag = null;

/* ---------------- 数据 ---------------- */
// ★ currentSong 是**曲库条目**，音符在 item.song.tracks[].notes（tick 域）。
//   2026-11-21 修复：之前直接读 currentSong.tracks，真实曲目一律空白。
const songDoc = computed(() => (app.currentSong && app.currentSong.song) || null);
const awake = ref(true);
const source = computed(() => rollSource(awake.value ? songDoc.value : null));
// Keep transport and first paint responsive while inferring large scores.
const resolvedHarmony = ref([]);
const harmony = computed(() => !props.page ? [] : source.value.loadChords ? resolvedHarmony.value : source.value.chords);
watch([source, () => props.page], async ([current, page], _, cleanup) => {
  resolvedHarmony.value = [];
  if (!page || !current.loadChords) return;
  const controller = new AbortController();
  cleanup(() => controller.abort());
  const result = await current.loadChords(controller.signal);
  if (result && !controller.signal.aborted && current === source.value) resolvedHarmony.value = result;
}, {immediate:true});
const chordTick=computed(()=>songDoc.value?.secToTick(scrub.value??app.curSec)||0);
const allTracks = computed(() => collectTracks(songDoc.value));
const playableTracks = computed(() => allTracks.value.filter(tr => tr.count > 0).length);
/** 选中的轨号集合：空轨不默认选，避免整页空着还要用户自己猜 */
const picked = ref(new Set());
watch(songDoc, () => {
  restoreTempo();
  pickAll();
  cancel();
  scrub.value = null;
  discardDraft();
  barInput.value = null;
  follow.value = true;
}, { immediate: true });

const model = computed(() => source.value.roll);
const summary = computed(() => model.value.select(picked.value));

function toggleTrack(i) {
  const next = new Set(picked.value);
  if (next.has(i)) next.delete(i); else next.add(i);
  picked.value = next;
}
function pickAll() {
  const next = new Set();
  for (const tr of allTracks.value) if (tr.count > 0) next.add(tr.index);
  picked.value = next;
}

const originalBpm = computed(() => {
  return Number(songDoc.value?.initialBpm) || 120;
});
const meters = computed(() => scoreMeasureMap(songDoc.value));
const currentBar = computed(() => {
  const tick = songDoc.value?.secToTick(scrub.value ?? app.curSec) || 0;
  const map = meters.value;
  return map.at(Math.min(map.count-1,map.indexAt(tick+1e-7)));
});
const soundingBpm = computed(() => +(tempoAtSec(songDoc.value,scrub.value ?? app.curSec)*app.tempo).toFixed(2));
function jumpBar(value) {
  const s = songDoc.value;
  barInput.value = null;
  if (!s || !Number.isFinite(value)) return;
  const m = meters.value;
  const bar=m.at(Math.max(0,Math.min(m.count-1,Math.round(value)-1)));
  jump(s.baseSec(bar.start));
}
function loopBar() {
  const {start,end}=currentBar.value;
  if (app.setPracticeLoop(start,end)) {
    clearSelection();
    reveal();
  } else app.toast(t('练习区间至少需要 0.1 秒'),'warn');
}
const paletteRevision = ref(0);
function refreshColors() { paletteRevision.value++; }
const colors = computed(() => {
  void paletteRevision.value;
  return allTracks.value.map(({index}) => trackColorOf(songDoc.value.tracks[index],
  index, { total: allTracks.value.length, seed: songDoc.value.name || app.currentSong?.name || '' }));
});
const totalWidth = computed(() => GUTTER + model.value.duration*pxPerSec.value + TAIL_PAD);
const contentH = computed(() => rollHeight(rowPx.value) + RULER);
const isPlaying = computed(() => !!app.playing);

/** 当前播放头（秒）。
    播放中直接问播放器：store 的 curSec 是 30fps 节流写的（见 app.ts startTickLoop 的注释，
    "逐帧平滑动画的视图各自有独立绘制循环直接读 player"），拿它画会产生台阶感。
    暂停/seek 时 player 不变，用 store 里的值（seekSec 会写它）。 */
function currentSec() {
  if (app.playing) {
    try {
      const { player } = ensureAudio();
      if (player) return Number(player.currentSec()) || 0;
    } catch (e) { /* 引擎没起来时退回 store */ }
  }
  return Number(app.curSec) || 0;
}

let raf = 0, active = false, observer, themeObserver;
function paint() {
  const wrap = wrapEl.value, c = canvas.value, s = songDoc.value;
  if (!c || !wrap || !s || !wrap.clientWidth || !wrap.clientHeight) return;
  const w = wrap.clientWidth, h = wrap.clientHeight;
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  if (c.width !== Math.round(w*ratio) || c.height !== Math.round(h*ratio)) {
    c.style.width = w + 'px';
    c.style.height = h + 'px';
    c.width = Math.round(w*ratio);
    c.height = Math.round(h*ratio);
  }
  const ctx = c.getContext('2d');
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  const css = getComputedStyle(wrap);
  const ink = css.getPropertyValue('--text').trim() || css.color;
  const accent = css.getPropertyValue('--brand-coral').trim() || ink;
  const surface = css.getPropertyValue('--surface').trim() || css.backgroundColor;
  const px = pxPerSec.value, row = rowPx.value, min = minHighlight.value;
  const sec = scrub.value ?? currentSec(), left = wrap.scrollLeft, top = wrap.scrollTop;
  const x = t => GUTTER + t*px - left;
  const start = left / px, end = (left + w - GUTTER) / px;
  paintOverview(w,ratio,sec,start,end,s,ink,accent);
  const firstRow = Math.floor(top / row), lastRow = Math.min(127, Math.floor((top+h-RULER)/row));
  ctx.clearRect(0,0,w,h);
  ctx.font = '11px system-ui';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = surface;
  ctx.fillRect(0,0,GUTTER,h);
  ctx.fillRect(0,0,w,RULER);
  ctx.fillStyle = ink;
  const visibleBar=meters.value.at(Math.min(meters.value.count-1,meters.value.indexAt(s.secToTick(start)+1e-7)));
  ctx.fillText(visibleBar.num+'/'+visibleBar.den,5,RULER/2,GUTTER-8);
  ctx.save();
  ctx.beginPath();
  ctx.rect(GUTTER,0,w-GUTTER,h);
  ctx.clip();
  const map = meters.value;
  let nextLabel = GUTTER;
  for (let i = map.indexAt(s.secToTick(start)); i < map.count;) {
    const bar = map.at(i), pos = s.baseSec(bar.start);
    if (pos > end) break;
    const bx = Math.round(x(pos));
    ctx.fillStyle = ink;
    ctx.globalAlpha = bar.change ? .38 : .14;
    ctx.fillRect(bx,0,1,h);
    if (bx >= nextLabel) {
      const label = (i+1) + (bar.change ? '  ' + bar.num + '/' + bar.den : '');
      ctx.globalAlpha = .85;
      ctx.fillText(label,bx+5,RULER/2);
      nextLabel = bx + ctx.measureText(label).width + 16;
    }
    if ((s.baseSec(bar.end) - pos)*px / bar.num >= 12) {
      let beat = meterPulse(map,s.tpb,Math.max(bar.start + 1,s.secToTick(start)));
      ctx.globalAlpha = .075;
      while (beat.tick < bar.end) {
        const dx = x(s.baseSec(beat.tick));
        if (dx>w) break;
        ctx.fillRect(Math.round(dx), RULER-4, 1, h-RULER+4);
        beat = meterPulse(map,s.tpb,beat.tick+1);
      }
    }
    // Bound work at extreme tempi and low zoom.
    i = Math.max(i+1, map.indexAt(s.secToTick(pos+3/px)));
  }
  const range = selection.value || app.practice;
  if (range) {
    const l = x(s.baseSec(range.start)), r = x(s.baseSec(range.end));
    ctx.fillStyle = accent;
    ctx.globalAlpha = .14;
    ctx.fillRect(l,0,r-l,h);
    ctx.globalAlpha = .9;
    ctx.fillRect(l,0,2,h);
    ctx.fillRect(r-2,0,2,h);
  }
  ctx.restore();
  ctx.save();
  ctx.beginPath();
  ctx.rect(0,RULER,w,h-RULER);
  ctx.clip();
  const index = model.value.windows, palette = colors.value, visible = picked.value;
  for (let i = firstRow; i <= lastRow; i++) {
    const midi = 127-i, y = RULER + i*row-top;
    ctx.fillStyle = ink;
    ctx.globalAlpha = .06;
    if ([1,3,6,8,10].includes(midi % 12)) ctx.fillRect(0,y,w,row);
    if (!(midi%12)) {
      ctx.fillRect(0,y+row-1,w,1);
      ctx.globalAlpha = .85;
      ctx.fillText('C'+(midi/12-1),6,y+row/2);
    }
    index[midi]?.(start-2/px,end,n => {
      if (!visible.has(n.track)) return;
      const l = Math.max(GUTTER,x(n.start)), r = Math.min(w,Math.max(x(n.end),x(n.start)+2));
      if (r <= l) return;
      const on = isNoteActive(sec,n,min);
      ctx.fillStyle = palette[n.track];
      ctx.globalAlpha = on ? 1 : .35 + .55*Math.min(1,n.vel/127);
      ctx.fillRect(l,y,Math.max(1,r-l-1),row-1);
      if (on) {
        ctx.fillStyle = ink;
        ctx.fillRect(l,y,r-l,1);
      }
    });
  }
  ctx.restore();
  if (x(sec) >= GUTTER) {
    ctx.fillStyle = accent;
    ctx.fillRect(Math.round(x(sec)),0,2,h);
  }
}

function draw() {
  raf = 0;
  if (!active) return;
  paint();
  if (isPlaying.value) requestPaint();
}
function requestPaint() {
  if (active && !raf) raf = requestAnimationFrame(draw);
}
function locate() {
  if (!active) return;
  const wrap = wrapEl.value;
  if (wrap && follow.value && !drag && !selection.value && scrub.value === null) {
    wrap.scrollLeft = followScroll(currentSec()*pxPerSec.value, wrap.clientWidth-GUTTER, totalWidth.value-GUTTER);
  }
  requestPaint();
}
function centerVertical() {
  const el = wrapEl.value;
  if (el) el.scrollTop = centerScrollTop(summary.value.bounds, rowPx.value, el.clientHeight-RULER);
  requestPaint();
}
function paintOverview(width,ratio,sec,start,end,s,ink,accent) {
  const el=overview.value;
  if (!el || !s.totalSec) return;
  const w=el.clientWidth || width, h=el.clientHeight || 28;
  if (el.width!==Math.round(w*ratio) || el.height!==Math.round(h*ratio)) {
    el.width=Math.round(w*ratio); el.height=Math.round(h*ratio);
  }
  const ctx=el.getContext('2d'), bins=summary.value.density, step=w/bins.length;
  ctx.setTransform(ratio,0,0,ratio,0,0);
  ctx.clearRect(0,0,w,h);
  ctx.fillStyle=ink; ctx.globalAlpha=.44;
  for (let i=0;i<bins.length;i++) {
    const level=bins[i]*(h-7);
    if (level) ctx.fillRect(i*step,h-3-level,Math.max(1,step-.5),level);
  }
  const x=seconds=>Math.min(w,Math.max(0,seconds*w/s.totalSec));
  ctx.fillStyle=accent; ctx.globalAlpha=.15;
  ctx.fillRect(x(start),0,x(end)-x(start),h);
  ctx.strokeStyle=accent; ctx.globalAlpha=.8;
  ctx.strokeRect(x(start)+.5,.5,Math.max(1,x(end)-x(start)-1),h-1);
  const range=selection.value || app.practice;
  if (range) {
    const a=x(s.baseSec(range.start)), b=x(s.baseSec(range.end));
    ctx.fillRect(a,h-4,Math.max(2,b-a),4);
  }
  ctx.globalAlpha=1;
  ctx.fillRect(Math.min(w-2,x(sec)),0,2,h);
}
function reveal() {
  const el=wrapEl.value;
  if (el) el.scrollLeft=followScroll(currentSec()*pxPerSec.value,el.clientWidth-GUTTER,totalWidth.value-GUTTER);
  requestPaint();
}
function jump(sec) {
  cancel();
  scrub.value = null;
  discardDraft();
  app.seekSec(sec);
  reveal();
}
function previewAt(sec) {
  scrub.value=sec;
  const el=wrapEl.value;
  el.scrollLeft=followScroll(sec*pxPerSec.value,el.clientWidth-GUTTER,totalWidth.value-GUTTER);
  requestPaint();
}
function wheel(e) {
  const el=wrapEl.value;
  if (!e.ctrlKey && !e.metaKey) {
    if (e.shiftKey || Math.abs(e.deltaX)>Math.abs(e.deltaY)) follow.value=false;
    return;
  }
  e.preventDefault();
  if (!e.deltaY || drag || !summary.value.count) return;
  const { min, max, step }=ROLL_LIMITS.pxPerSec;
  const before=pxPerSec.value;
  const change=Math.max(step,Math.round(before*.125/step)*step);
  const after=Math.max(min,Math.min(max,before-Math.sign(e.deltaY)*change));
  if (after===before) return;
  zoomAnchor=Math.min(el.clientWidth-GUTTER,Math.max(0,e.clientX-canvas.value.getBoundingClientRect().left-GUTTER));
  follow.value=false;
  pxPerSec.value=after;
}
let newLeft=null,newTop=null;
watch(pxPerSec,(px,old)=>{
  const el=wrapEl.value;
  if (el && !follow.value) newLeft=zoomScroll(el.scrollLeft,zoomAnchor ?? (el.clientWidth-GUTTER)/2,old,px);
  zoomAnchor=null;
});
watch(pxPerSec,()=>{
  if (newLeft!==null && wrapEl.value) wrapEl.value.scrollLeft=newLeft;
  newLeft=null;
  locate();
},{flush:'post'});
watch(rowPx,(row,old)=>{
  const el=wrapEl.value;
  if (el && el.scrollHeight>el.clientHeight) newTop=zoomScroll(el.scrollTop,(el.clientHeight-RULER)/2,old,row);
});
watch(rowPx,()=>{
  if (newTop!==null && wrapEl.value) wrapEl.value.scrollTop=newTop;
  else centerVertical();
  newTop=null;
  requestPaint();
},{flush:'post'});
function point(clientX) {
  const x=clientX-canvas.value.getBoundingClientRect().left+wrapEl.value.scrollLeft-GUTTER;
  return Math.min(songDoc.value.totalSec, Math.max(0,x/pxPerSec.value));
}
function begin(e) {
  if (!songDoc.value || e.button !== 0 || !e.isPrimary || drag) return;
  if (e.clientX-canvas.value.getBoundingClientRect().left<GUTTER) return;
  canvas.value.setPointerCapture(e.pointerId);
  drag = { id:e.pointerId, sec:point(e.clientX), x:e.clientX, last:e.clientX, moved:false };
}
function updateSelection() {
  const s=songDoc.value;
  const a=s.secToTick(drag.sec), b=s.secToTick(point(drag.last));
  rawSelection = { a, b };
  refreshSelection();
}
function autoScroll(ts) {
  edgeRaf=0;
  if (!drag?.moved || !wrapEl.value) return;
  const el=wrapEl.value;
  const rect=canvas.value.getBoundingClientRect();
  const edge=Math.min(1,Math.max(-1,(drag.last-Math.max(rect.left+GUTTER+22,Math.min(rect.right-22,drag.last)))/22));
  if (!edge) return;
  const before=el.scrollLeft;
  el.scrollLeft+=edge*Math.min(36,ts-(drag.time || ts-16))*.84;
  drag.time=ts;
  if (before===el.scrollLeft) return;
  follow.value=false;
  updateSelection();
  edgeRaf=requestAnimationFrame(autoScroll);
}
function move(e) {
  if (drag?.id !== e.pointerId) return;
  drag.last=e.clientX;
  if (!drag.moved && Math.abs(drag.last-drag.x)<=4) return;
  drag.moved=true;
  updateSelection();
  if (!edgeRaf) edgeRaf=requestAnimationFrame(autoScroll);
}
function finish(e) {
  if (drag?.id !== e.pointerId) return;
  move(e);
  const moved=drag.moved;
  cancelAnimationFrame(edgeRaf);
  edgeRaf=0;
  drag=null;
  if (!moved) {
    discardDraft();
    app.seekSec(point(e.clientX));
    locate();
  } else if (!selection.value) {
    discardDraft();
    app.toast(t('练习区间至少需要 0.1 秒'),'warn');
  } else commitSelection();
}
function cancel() {
  if (!drag) return;
  cancelAnimationFrame(edgeRaf);
  edgeRaf=0;
  drag = null;
  discardDraft();
}
function applySelection() {
  if (selection.value && app.setPracticeLoop(selection.value.start, selection.value.end)) {
    clearSelection();
    reveal();
  }
}
function restoreTempo() {
  if (ownedTempo !== null && app.tempo === ownedTempo) app.setTempo(previousTempo);
  ownedTempo = null;
  bpmInput.value = '';
}
function applyBpm() {
  if (!bpmInput.value) return restoreTempo();
  const v = Number(bpmInput.value);
  if (!(v >= 20 && v <= 400)) return;
  if (ownedTempo !== app.tempo) previousTempo = app.tempo;
  app.setTempo(tempoFactorOf(originalBpm.value, v));
  ownedTempo = app.tempo;
  bpmInput.value = +(ownedTempo * originalBpm.value).toFixed(2);
}
function reset() {
  app.stopPlay();
  if (app.practice) app.clearPracticeLoop();
  cancel();
  clearSelection();
  restoreTempo();
  scrub.value=null;
  snap.value=false;
  app.seekSec(0);
  follow.value = true;
  pxPerSec.value = ROLL_LIMITS.pxPerSec.def;
  rowPx.value = ROLL_LIMITS.rowPx.def;
  minHighlight.value = ROLL_LIMITS.minHighlight.def;
  centerVertical();
  locate();
}
function replay() {
  if (!summary.value.count) return;
  app.seekSec(app.practice ? songDoc.value.baseSec(app.practice.start) : 0);
  reveal();
  if (!isPlaying.value) app.togglePlay();
}

async function toggleControls() {
  const el = wrapEl.value;
  const center = el ? el.scrollTop + el.clientHeight / 2 : 0;
  compact.value = !compact.value;
  await nextTick();
  if (el) el.scrollTop = center - el.clientHeight / 2;
  locate();
}
// v-show restores the scrollable inner element in its own post-render hook.
watch(summary, async ({count}) => {
  if (!count || !active) return;
  await nextTick();
  if (!active) return;
  centerVertical();
  locate();
}, {flush:'post'});
watch([() => awake.value ? app.curSec : null, follow, isPlaying], locate, {flush:'post'});
watch([minHighlight, selection, colors, () => app.practice], requestPaint);
function activate() {
  if (active) return;
  awake.value = active = true;
  observer.observe(wrapEl.value);
  themeObserver.observe(document.documentElement,{attributes:true});
  centerVertical();
  locate();
}
function suspend() {
  awake.value = active = false;
  cancelAnimationFrame(raf);
  raf = 0;
  cancel();
  scrub.value = null;
  observer?.disconnect();
  themeObserver?.disconnect();
  restoreTempo();
}
onMounted(() => {
  window.addEventListener('fufu:appearance',refreshColors);
  observer = new ResizeObserver(locate);
  themeObserver = new MutationObserver(requestPaint);
  activate();
});
onActivated(activate);
onDeactivated(suspend);
onBeforeUnmount(() => { suspend(); window.removeEventListener('fufu:appearance',refreshColors); });
</script>

<template>
  <div class="viz-card card roll-card" :class="{ 'roll-card-page': props.page }">
    <div class="vc-head roll-head">
      <span class="dot" style="background: var(--brand-coral)"></span>
      <b>{{ t('卷帘回放') }}</b>
      <span class="muted small roll-title" :title="app.currentSong?.name">{{ app.currentSong ? app.currentSong.name : t('还没有可画成卷帘的音符') }}</span>
      <span style="flex:1"></span>
      <span v-if="songDoc" class="muted small roll-tempo">{{ t('当前速度') }} {{ soundingBpm }} BPM · {{ currentBar.num }}/{{ currentBar.den }}</span>
      <button class="chip-btn" :aria-expanded="!compact" @click="toggleControls">
        {{ compact ? t('展开参数与音轨') : t('收起参数与音轨') }}
      </button>
    </div>

    <div v-show="!compact" class="roll-bar">
      <div v-if="!app.isAudio" class="roll-control">
        <label class="roll-lbl" for="rollBpm">{{ t('BPM（可选）') }}</label>
        <input id="rollBpm" v-model="bpmInput" class="roll-num" type="number" min="20" max="400"
               :placeholder="String(originalBpm)" :title="t('按起始 BPM 等比例变速，保留曲内速度变化')" @keydown.enter="applyBpm" />
        <button class="chip-btn" :title="t('按这个 BPM 改变播放速度（不只是预览）')" @click="applyBpm">{{ t('应用BPM') }}</button>
      </div>
      <div class="roll-control">
        <label class="roll-lbl" for="rollPx">{{ t('横向缩放') }}（px/s）</label>
        <input id="rollPx" v-model.number="pxPerSec" type="range"
               :min="ROLL_LIMITS.pxPerSec.min" :max="ROLL_LIMITS.pxPerSec.max" :step="ROLL_LIMITS.pxPerSec.step" />
        <span class="roll-val">{{ pxPerSec }}</span>
      </div>
      <div class="roll-control">
        <label class="roll-lbl" for="rollRow">{{ t('纵向间距') }}（px）</label>
        <input id="rollRow" v-model.number="rowPx" type="range"
               :min="ROLL_LIMITS.rowPx.min" :max="ROLL_LIMITS.rowPx.max" :step="ROLL_LIMITS.rowPx.step" />
        <span class="roll-val">{{ rowPx }}</span>
      </div>
      <div class="roll-control">
        <label class="roll-lbl" for="rollHl">{{ t('最短高亮时间') }}</label>
        <input id="rollHl" v-model.number="minHighlight" class="roll-num" type="number"
               :min="ROLL_LIMITS.minHighlight.min" :max="ROLL_LIMITS.minHighlight.max" :step="ROLL_LIMITS.minHighlight.step" />
      </div>
      <div class="roll-control">
        <button class="chip-btn" :disabled="!summary.count || isPlaying" @click="replay">{{ t('开始') }}</button>
        <button class="chip-btn" :disabled="!app.currentSong" @click="app.togglePlay()">{{ isPlaying ? t('暂停') : t('继续') }}</button>
        <button class="chip-btn" @click="reset">{{ t('重置') }}</button>
        <button class="chip-btn" :disabled="!summary.count" @click="replay">{{ t('重新播放') }}</button>
      </div>
    </div>

    <!-- 多轨曲目：让用户挑哪几条轨参与（默认全选有音符的轨） -->
    <div v-if="allTracks.length > 1" v-show="!compact" class="roll-tracks">
      <span class="muted small">{{ t('音轨') }}（{{ picked.size }}/{{ playableTracks }}）</span>
      <button v-for="tr in allTracks" :key="tr.index" class="chip-btn"
              :class="{ active: picked.has(tr.index) }" :aria-pressed="picked.has(tr.index)" :disabled="!tr.count"
              :title="tr.count ? '' : t('这条轨没有音符')"
              @click="toggleTrack(tr.index)">
        <span class="trk-dot" :style="{ background: colors[tr.index] }"></span>
        {{ tr.name || (t('轨') + ' ' + (tr.index + 1)) }}
        <span class="trk-n">{{ tr.count }}</span>
      </button>
      <button v-if="picked.size < playableTracks" class="chip-btn" @click="pickAll">{{ t('全选') }}</button>
    </div>

    <div class="roll-bar">
      <button v-if="compact" class="chip-btn" :disabled="!app.currentSong" @click="app.togglePlay()">{{ isPlaying ? t('暂停') : t('继续') }}</button>
      <button class="chip-btn" :class="{active:follow}" :aria-pressed="follow" @click="follow = !follow">{{ t('跟随播放') }}</button>
      <template v-if="songDoc && summary.count">
        <div class="roll-control">
          <button class="chip-btn" :disabled="!currentBar.index" @click="jumpBar(currentBar.index)" :title="t('上一小节')" :aria-label="t('上一小节')">‹</button>
          <label class="roll-lbl">{{ t('小节') }}
            <input class="roll-num roll-measure" type="number" min="1" step="1" :max="meters.count"
              :value="barInput ?? currentBar.index+1" @input="barInput=$event.target.value"
              @change="jumpBar($event.target.valueAsNumber); $event.target.value=currentBar.index+1"
              @keydown.enter.prevent="$event.target.blur()" @blur="barInput=null" />
          </label>
          <span class="roll-val">/ {{ meters.count }}</span>
          <button class="chip-btn" :disabled="currentBar.index+1>=meters.count" @click="jumpBar(currentBar.index+2)" :title="t('下一小节')" :aria-label="t('下一小节')">›</button>
        </div>
        <button class="chip-btn" @click="loopBar">{{ t('循环本小节') }}</button>
        <button class="chip-btn" :class="{active:snap}" :aria-pressed="snap" @click="toggleSnap">{{ t('按小节吸附') }}</button>
        <span v-if="!compact && !selection && !app.practice" class="muted small">{{ t('单击定位，拖动选择练习区间') }}</span>
      </template>
      <template v-if="songDoc && (selection || app.practice)">
        <span class="small">{{ songDoc.baseSec((selection || app.practice).start).toFixed(2) }} – {{ songDoc.baseSec((selection || app.practice).end).toFixed(2) }} s</span>
        <button v-if="selection" class="chip-btn" @click="applySelection">{{ t('循环选区') }}</button>
        <button v-if="selection" class="chip-btn" @click="clearSelection">{{ t('取消选区') }}</button>
        <button v-if="app.practice" class="chip-btn active" @click="app.clearPracticeLoop()">{{ t('结束练习循环') }}</button>
      </template>
    </div>
    <div v-if="songDoc && summary.count" class="roll-overview" :title="t('全曲概览，拖动定位')">
      <canvas ref="overview" aria-hidden="true"></canvas>
      <input type="range" min="0" :max="songDoc.totalSec" step="any" :value="scrub ?? app.curSec"
        :aria-label="t('全曲概览，拖动定位')" :aria-valuetext="t('小节')+' '+(currentBar.index+1)"
        @input="previewAt($event.target.valueAsNumber)" @change="jump($event.target.valueAsNumber)"
        @pointercancel="scrub=null; locate()" @blur="scrub=null; locate()" />
    </div>
    <ChordStrip v-if="page&&harmony.length" :track="harmony" :tick="chordTick" @seek="tick=>app.seekSec(songDoc.baseSec(tick))"/>
    <div ref="wrapEl" class="roll-wrap" @scroll.passive="requestPaint" @wheel="wheel"
      @pointerdown.self="follow=false" :title="t('单击定位，拖动选择练习区间')+' · '+t('Ctrl + 滚轮围绕指针缩放')">
      <div v-show="summary.count" class="roll-inner" :style="{ width: totalWidth + 'px', height: contentH + 'px' }">
        <canvas ref="canvas" tabindex="0" :aria-label="t('卷帘回放')"
          @pointerdown="begin" @pointermove="move" @pointerup="finish" @lostpointercapture="cancel"
          @keydown.left.stop.prevent="app.seekByStep(-1)" @keydown.right.stop.prevent="app.seekByStep(1)"
          @keydown.esc="cancel(); clearSelection()"></canvas>
      </div>
      <div v-if="!summary.count" class="roll-empty" role="status">
        <b>{{ songDoc ? t('没有可显示的音符') : t('还没有可画成卷帘的音符') }}</b>
        <span>{{ songDoc ? t('这条曲目没有音符，或者你把所有音轨都取消了勾选。') : t('载入一首 MIDI 曲目后，这里会按时间轴铺开每条轨的音符。') }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.roll-card { min-width: 0; }
.roll-head { display: flex; align-items: center; flex: none; gap: var(--sp-2); flex-wrap: wrap; padding-bottom: var(--sp-2); }
.roll-title { min-width: 0; max-width: 50%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.roll-card .chip-btn.active { background: color-mix(in srgb, var(--accent-sapphire) 15%, var(--surface)); border-color: var(--accent-sapphire); color: var(--text); }

/* 参数条：一行排不下就换行（参考稿是整段居中，这里按工具条对齐） */
.roll-bar {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--sp-2);
  padding: var(--sp-2) 0;
  border-top: 1px solid var(--hairline);
}
.roll-lbl { font-size: var(--fs-sm); color: var(--text2); }
.roll-tempo { white-space: nowrap; font-variant-numeric: tabular-nums; }
.roll-overview { position: relative; flex: none; height: 30px; margin-bottom: var(--sp-2);
  background: var(--canvas); border: 1px solid var(--hairline); border-radius: var(--r-sm); }
.roll-overview:focus-within { outline: 2px solid var(--brand-coral); }
.roll-overview canvas, .roll-overview input { position: absolute; inset: 0; width: 100%; height: 100%; }
.roll-overview input { opacity: 0; cursor: pointer; margin: 0; }
.roll-val { font-size: var(--fs-xs); color: var(--text3); min-width: 24px; }
.roll-num {
  width: 78px;
  font-size: var(--fs-sm);
  padding: 2px 6px;
  border: 1px solid var(--hairline);
  border-radius: var(--r-sm);
  background: var(--surface);
  color: var(--text);
}
.roll-bar input[type='range'] { width: 96px; }
.roll-control { display: inline-flex; align-items: center; gap: var(--sp-2); max-width: 100%; }
.roll-control .roll-lbl { display: inline-flex; align-items: center; gap: var(--sp-1); }
.roll-control input[type='range'] { min-width: 0; }

/* 多轨选择条：一行排不下就换行，和参数条用同一条分隔线 */
.roll-tracks {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--sp-2);
  padding: var(--sp-2) 0;
  border-top: 1px solid var(--hairline);
}
.trk-dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: var(--r-pill);
  margin-right: 4px;
}
.trk-n { font-size: var(--fs-xs); color: var(--text3); margin-left: 4px; }

/* 卷帘本体：参考稿是 overflow:auto + cursor:grab 的滚动容器 */
.roll-wrap {
  position: relative;
  height: clamp(240px, 46vh, 560px);
  overflow: auto;
  cursor: crosshair;
  background: var(--canvas);
  border: 1px solid var(--hairline);
  border-radius: var(--r-sm);
}
/* 独占页签：卡片撑满页面可用高度，卷帘吃掉剩余空间。
   用 height:100%（父级 .roll-page 有确定高度）而不是 flex:1 ——
   后者会被内容的 min-content 顶破，整页跟着变高。 */
.roll-card-page { height: 100%; min-height: 0; display: flex; flex-direction: column; overflow: auto; }
.roll-card-page .roll-wrap { flex: 1 1 0; height: auto; min-height: 160px; }
.roll-tracks { max-height: 90px; overflow-y: auto; flex-shrink: 0; }
.roll-inner { position: relative; min-width: 100%; min-height: 100%; }
.roll-inner canvas { position: sticky; top: 0; left: 0; display: block; touch-action: pan-y; }
.roll-empty {
  position: sticky;
  left: 0;
  top: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--sp-2);
  width: 100%;
  height: 100%;
  padding: var(--sp-4);
  text-align: center;
  color: var(--text3);
  font-size: var(--fs-sm);
}
.roll-empty b { color: var(--text); font-size: var(--fs-md); }
</style>
