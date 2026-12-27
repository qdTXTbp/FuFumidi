<script setup>
import { computed, ref, shallowRef, watch } from 'vue';
import { t } from '../../core/i18n.js';
import Icon from '../Icon.vue';
import { takeClock as clock } from '../../core/cover_takes.js';
import { phraseRange, peakPath, probeWave } from '../../core/cover_timeline.js';

const props = defineProps({
  sources: Array, duration: Number, position: Number, selected: String,
  segments: Array, changed: Array, selectedRegion: Object, proposals: Array, busy: Boolean,
});
const emit = defineEmits(['choose','range','assign','pick','duration']);
const waveforms = shallowRef(new Map());
const magnification = ref(1);
const drag = ref(null);
const main = ref(null);
const visibleRange = computed(() => drag.value || props.selectedRegion);
const tracks = computed(() => {
  const at = id => props.sources.find(row => row.id === id);
  return [
    [at('vocals') || at('source'), 'vocals', at('vocals') ? t('原始人声') : t('原曲'), 'mic'],
    [at('dry') || at('out'), 'dry', t('翻唱人声'), 'audioFile'],
    [at('instrumental'), 'instrumental', t('伴奏'), 'music'],
  ].map(([row,id,label,icon]) => ({row,id,label,icon,wave: waveforms.value.get(row?.path)}));
});
watch(() => tracks.value.map(r => r.row?.path || '').join('\n'), async (_, __, cleanup) => {
  let stale = false;
  cleanup(() => { stale = true; });
  const paths = new Set(tracks.value.map(r => r.row?.path).filter(Boolean));
  const last = waveforms.value;
  waveforms.value = new Map([...last].filter(([path]) => paths.has(path)));
  await Promise.all([...paths].map(async path => {
    if (waveforms.value.get(path)) return;
    const info = await probeWave(path);
    if (stale) return;
    if (info && !props.duration && path === tracks.value[0].row?.path) emit('duration', info.seconds);
    const wave = info ? {seconds:info.seconds, d:peakPath(info.peaks), width:info.peaks?.length || 1} : null;
    waveforms.value = new Map(waveforms.value).set(path,wave);
  }));
}, { immediate:true });
const ticks = computed(() => Array.from({length: 4 * magnification.value + 1}, (_, i) => {
  const sec = props.duration * i / (4 * magnification.value);
  return clock(sec).slice(0, magnification.value > 1 && props.duration < 60 ? undefined : -3);
}));
function pct(seconds) { return Math.max(0,Math.min(100,seconds / (props.duration || 1) * 100)) + '%'; }
function bounds(r) { return { left:pct(r.start), width:pct(r.end - r.start) }; }
function extent(track) {
  const start = track.row?.start || 0;
  const end = Math.min(props.duration, track.row?.end || props.duration);
  return { left:pct(start), width:pct(Math.min(end - start, track.wave.seconds)) };
}
let first = null;
function sample(e) {
  const box = e.currentTarget.getBoundingClientRect();
  return Math.max(0,Math.min(1,(e.clientX - box.left) / box.width)) * props.duration;
}
function begin(e) {
  if (!props.duration || !e.isPrimary || e.button !== 0) return;
  e.currentTarget.setPointerCapture(e.pointerId);
  first = sample(e);
  drag.value = phraseRange(first, first, props.duration);
}
function move(e) {
  if (first !== null && e.isPrimary) drag.value = phraseRange(first, sample(e), props.duration);
}
function cancel() { first = drag.value = null; }
function finish(e) {
  if (first == null || !e.isPrimary) return;
  const range = phraseRange(first, sample(e), props.duration);
  cancel();
  if (range) emit('range', range);
}
watch(() => props.position, value => {
  const el = main.value;
  if (!el || !props.duration || magnification.value <= 1 || drag.value) return;
  const x = value / props.duration * el.scrollWidth;
  if (x < el.scrollLeft || x > el.scrollLeft + el.clientWidth)
    el.scrollLeft = Math.max(0, x - el.clientWidth * .1);
});
function zoom(factor) {
  magnification.value = Math.max(1,Math.min(8, magnification.value * factor));
  const el = main.value;
  if (el) requestAnimationFrame(() => {
    el.scrollLeft = Math.max(0,props.position / (props.duration || 1) * el.scrollWidth - el.clientWidth / 2);
  });
}
</script>
<template>
  <section class="tracks">
    <div class="wave-tools">
      <b>{{ t('演唱时间轴') }}</b>
      <span v-if="visibleRange && visibleRange.end > visibleRange.start" class="small">
        {{clock(visibleRange.start)}} – {{clock(visibleRange.end)}}
      </span>
      <button v-if="visibleRange && visibleRange.end - visibleRange.start >= .25 - 1e-8" class="btn sm"
        :disabled="busy" @click="emit('assign', visibleRange)"><Icon name="cut" :size="13"/>{{t('设为乐句')}}</button>
      <div class="zoom">
        <button class="btn sm ghost" :aria-label="t('缩小')" :disabled="magnification===1" @click="zoom(.5)"><Icon name="minus" :size="14"/></button>
        <small>{{magnification}}×</small>
        <button class="btn sm ghost" :aria-label="t('放大')" :disabled="!duration || magnification===8" @click="zoom(2)"><Icon name="plus" :size="14"/></button>
      </div>
    </div>
    <div class="track-body">
      <div class="labels">
        <span></span>
        <button v-for="track in tracks" :key="track.id" class="lane-label" :class="track.id" :disabled="!track.row"
          :aria-pressed="selected === track.row?.id" @click="emit('choose',track.row.id)">
          <Icon :name="track.icon" :size="15"/><span>{{track.label}}</span>
        </button>
      </div>
      <div class="wave-scroll" ref="main">
        <div class="ruler" :style="{width: (magnification * 100) + '%'}" @pointerdown="begin"
          @pointermove="move" @pointerup="finish" @pointercancel="cancel" @lostpointercapture="cancel">
          <div class="ticks"><span v-for="(v,i) in ticks" :key="i">{{duration ? v : '–'}}</span></div>
          <div v-for="track in tracks" :key="track.id" class="wave-lane" :class="[track.id, {active:selected===track.row?.id}]">
            <svg v-if="track.wave" :viewBox="'0 0 ' + track.wave.width + ' 100'" :style="extent(track)"
              preserveAspectRatio="none" aria-hidden="true"><path :d="track.wave.d" fill="none" stroke="currentColor" stroke-width="1.2" /></svg>
            <small v-else-if="track.row" class="wave-state">{{track.wave===null?t('暂无波形'):t('正在提取波形')}}</small>
            <template v-if="track.id==='dry'">
              <i v-for="row in proposals" :key="row.start" class="proposal" :style="bounds(row)"></i>
              <i v-for="(row,i) in segments" :key="i" :style="bounds(row)" :class="{stale:changed?.includes(i)}">{{i+1}}</i>
            </template>
          </div>
          <div v-if="visibleRange" class="highlight" :style="bounds(visibleRange)"></div>
          <div class="playhead" :style="{left:pct(position)}"></div>
        </div>
      </div>
      <button v-if="!sources.length" class="btn primary choose" :disabled="busy" @click="emit('pick')">
        <Icon name="import" :size="15"/>{{ t('选择音频') }}
      </button>
    </div>
  </section>
</template>
<style scoped>
.tracks { display:flex; flex-direction:column; gap:var(--sp-2); min-height:220px; flex:1; min-width:0; }
.wave-tools,.zoom,.lane-label,.wave-state { display:flex; align-items:center; gap:var(--sp-2); }
.wave-tools { min-height:30px; flex-wrap:wrap; font-size:var(--fs-sm); }
.zoom { margin-left:auto; gap:var(--sp-1); }
.zoom .btn { padding:4px; }
.track-body { flex:1; display:grid; grid-template-columns:minmax(76px,16%) minmax(0,1fr); position:relative; border:1px solid var(--hairline); border-radius:var(--r-lg); overflow:hidden; background:var(--surface-soft); }
.labels,.ruler { display:grid; grid-template-rows:28px repeat(3,minmax(48px,1fr)); min-height:100%; }
.labels { border-right:1px solid var(--hairline); }
.labels>span,.ticks { background:var(--surface-soft); }
.wave-scroll { position:relative; overflow-x:auto; overflow-y:hidden; min-width:0; }
.ruler { position:relative; height:100%; cursor:crosshair; touch-action:none; user-select:none; overflow:hidden; }
.vocals { --lane:var(--accent); }
.dry { --lane:var(--ok); }
.instrumental { --lane:var(--accent2); }
.lane-label,.wave-lane { border:0; border-top:1px solid var(--hairline); color:var(--lane); }
.lane-label { justify-content:center; flex-direction:column; background:transparent; min-width:0; padding:0 var(--sp-1); font-size:var(--fs-sm); cursor:pointer; }
.lane-label>span { color:var(--ink); overflow:hidden; max-width:100%; text-overflow:ellipsis; white-space:nowrap; }
.lane-label[aria-pressed="true"],.lane-label:hover:not(:disabled),.wave-lane.active { background-color:color-mix(in srgb,var(--lane) 9%,transparent); }
.lane-label[aria-pressed="true"] { box-shadow:inset 3px 0 var(--lane); }
.lane-label:disabled { opacity:.55; cursor:default; }
.ticks { display:flex; align-items:center; justify-content:space-between; padding:0 var(--sp-1); font-size:var(--fs-xs); color:var(--text2); }
.wave-lane { position:relative; background-image:linear-gradient(transparent calc(50% - .5px),var(--hairline) calc(50% - .5px),var(--hairline) calc(50% + .5px),transparent calc(50% + .5px)), linear-gradient(to right,var(--hairline) 1px,transparent 1px); background-size:100% 100%,calc(100% / 16) 100%; }
.wave-lane svg { position:absolute; inset:4% auto auto; height:92%; pointer-events:none; }
.wave-lane i { position:absolute; inset-block:3px; min-width:1px; border:1px solid var(--lane); border-radius:var(--r-sm); overflow:hidden; font-size:var(--fs-xs); font-style:normal; }
.wave-lane i.stale { color:var(--warning); border-color:currentColor; }
.wave-lane i.proposal { border-style:dashed; }
.wave-state { justify-content:center; color:var(--text2); height:100%; }
.highlight,.playhead { position:absolute; inset-block:0; pointer-events:none; }
.highlight { background:color-mix(in srgb,var(--accent) 14%,transparent); border-inline:1px solid var(--accent); }
.playhead { width:1.5px; background:var(--ink); }
.playhead:before { content:""; position:absolute; inset:0 auto auto -4px; border:5px solid transparent; border-top-color:var(--ink); }
.choose { position:absolute; inset:50% auto auto 55%; transform:translate(-50%,-50%); }
@media(max-width:1030px){ .lane-label { gap:2px; font-size:var(--fs-xs); } .track-body{grid-template-columns:62px minmax(0,1fr)} }
@container cover (max-width:795px) {
  .wave-tools:has(> .small) > b { display:none; }
}
@media(max-height:760px) {
  .tracks { min-height:158px; gap:var(--sp-1); }
  .wave-tools { min-height:26px; gap:var(--sp-1); }
  .labels,.ruler { grid-template-rows:22px repeat(3,minmax(34px,1fr)); }
  .lane-label { gap:var(--sp-1); }
  .lane-label :deep(svg) { display:none; }
}
</style>
