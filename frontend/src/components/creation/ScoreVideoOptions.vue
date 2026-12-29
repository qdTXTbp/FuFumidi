<script setup>
import { computed, ref, shallowRef, watch, onActivated, onDeactivated, onBeforeUnmount } from 'vue';
import { t } from '../../core/i18n.js';
import { readScoreFile } from '../../core/score-import.js';
import { readScore, SCORE_LIMIT } from '../../core/score-container.js';
import { videoSceneHeight } from '../../core/viz/video-frame.js';
import { prepareScoreVideo } from '../../core/viz/score-video/index.js';
import Icon from '../Icon.vue';

const props = defineProps({
  source:Object, dimensions:{ type:Object, required:true }, templateName:String,
  busy:Boolean, enabled:Boolean, linked:Boolean,
});
const emit = defineEmits(['changing','redraw','source-change']);
const mounted = ref(true);
const scene = shallowRef(null);
const file = shallowRef(null);
const picker = ref(null);
const mode = ref('horizontal');
const theme = ref('paper');
const track = ref(-1);
const loading = ref(false);
const reading = ref(false);
const issue = ref('');
const indexed = ref('');
const warnings = ref([]);
const external = computed(() => !!file.value);
const ready = computed(() => !!scene.value && !reading.value && !loading.value && !issue.value);
const selected = computed(() => file.value || props.source);
const parts = computed(() => (props.source?.tracks || []).map((part, index) => ({
  index, count:part?.notes?.length || 0, name:part?.name || String(index + 1),
})).filter(part => part.count));
const song = computed(() => external.value ? scene.value?.performance : props.source);
const status = computed(() => {
  if (issue.value) return issue.value;
  if (reading.value) return t('正在读取乐谱');
  if (loading.value) return t('乐谱排版中') + indexed.value;
  return !selected.value ? t('请选择 MIDI 或打开 MusicXML') : '';
});
let controller, prepared, pending, readId = 0;
function problem(err) {
  switch (err?.message) {
    case 'SCORE_EMPTY': return t('没有可导出的音符');
    case 'SCORE_LIMIT': return t('乐谱过大，请选取单轨或缩短选段');
    case 'SCORE_XML': return t('MusicXML 解析失败');
    case 'SCORE_ENGINE': return t('Verovio 组件加载失败');
    case 'SCORE_TIMING': return t('乐谱与演奏时间无法对齐');
    case 'SCORE_RASTER': return t('乐谱画布不可用，请重试');
    default: return t('乐谱排版失败') + ' · ' + String(err?.message || err).slice(0, 100);
  }
}
function release() {
  controller?.abort();
  scene.value?.dispose();
  controller = pending = prepared = null;
  scene.value = null;
  loading.value = false;
  indexed.value = '';
  warnings.value = [];
}
function stop() {
  ++readId;
  reading.value = false;
  release();
  issue.value = t('已取消');
}
function failed(err) {
  if (props.busy) return;
  emit('changing');
  release();
  issue.value = problem(err);
}
function requestFrame(seconds) {
  const target = scene.value;
  if (!target || props.busy) return;
  const job = target.preload(seconds);
  if (pending === job) return;
  pending = job;
  job.then(ready => {
    if (target !== scene.value || pending !== job) return;
    pending = null;
    if (props.busy || !ready) return;
    warnings.value = [...target.info.warnings];
    emit('redraw');
  }, err => {
    if (target !== scene.value || pending !== job) return;
    pending = null;
    if (err.name !== 'AbortError') failed(err);
  });
}
async function refresh(force = false) {
  if (props.busy) return; // Pin the exact preview session until the encoder releases it.
  if (!mounted.value || !props.enabled) { release(); return; }
  const { w, h } = props.dimensions;
  const size = videoSceneHeight(w, h, props.templateName);
  const key = [selected.value, w, size, mode.value, theme.value, track.value];
  if (!force && prepared && key.every((v,i) => v === prepared[i])) return;
  emit('changing');
  release();
  issue.value = '';
  if (!selected.value) { emit('redraw'); return; }
  prepared = key;
  const job = new AbortController();
  controller = job;
  loading.value = true;
  try {
    const next = await prepareScoreVideo({
      song:props.source, xml:file.value?.xml, track:track.value, mode:mode.value,
      theme:theme.value, width:w, height:size, signal:job.signal,
      onProgress({ phase, done, total }) {
        if (phase === 'index' && job === controller) indexed.value = ' · ' + done + ' / ' + total;
      },
    });
    if (job !== controller) { next.dispose(); return; }
    if (file.value) {
      next.performance.name = file.value.name;
      next.performance.totalSec = next.info.duration;
    }
    warnings.value = [...next.info.warnings];
    scene.value = next;
    loading.value = false;
    emit('redraw');
  } catch (err) {
    if (job === controller) failed(err);
  }
}
async function openScore(local) {
  if (props.busy || reading.value) return;
  const bridge = window.fuBridge;
  if (!local && !bridge?.pickMusicXML) { picker.value.click(); return; }
  const id = ++readId;
  reading.value = true;
  emit('changing');
  try {
    const path = local?.name || await bridge.pickMusicXML();
    if (!path || id !== readId) return;
    if (local?.size > SCORE_LIMIT) throw new Error('SCORE_LIMIT');
    const data = local ? new Uint8Array(await local.arrayBuffer()) : await readScoreFile(bridge, path);
    if (id !== readId) return;
    const { xml } = await readScore(data);
    if (id !== readId) return;
    file.value = { xml, name:path.split(/[\\/]/).pop().replace(/\.(?:mxl|musicxml|xml)$/i, '') };
  } catch (err) {
    if (id === readId) failed(err);
  } finally {
    if (id === readId) reading.value = false;
  }
}
function fromBrowser(event) {
  const item = event.target.files?.[0];
  event.target.value = '';
  if (item) void openScore(item);
}
watch(selected, () => { track.value = -1; emit('source-change'); });
watch([selected, mode, theme, track, () => props.dimensions, () => props.templateName,
  () => props.busy, () => props.enabled, mounted], () => refresh(), { immediate:true });
onDeactivated(() => { mounted.value = false; });
onActivated(() => { mounted.value = true; });
onBeforeUnmount(() => { ++readId; release(); });
defineExpose({ ready, scene, status, external, song, requestFrame, stop, failed });
</script>

<template>
  <div class="score-options">
    <div class="score-tools">
      <button v-if="!linked" type="button" class="btn sm" :aria-pressed="!external" :disabled="reading || !external" @click="file=null">
        <Icon name="music" :size="14" />{{ t('当前 MIDI') }}
      </button>
      <button v-if="!linked" type="button" class="btn sm" :aria-pressed="external" :disabled="reading" @click="openScore()">
        <Icon name="folder" :size="14" />{{ t('打开 MusicXML') }}
      </button>
      <input ref="picker" type="file" accept=".musicxml,.xml,.mxl" hidden @change="fromBrowser" />
      <span v-if="file" class="score-name" :title="file.name">{{ file.name }}</span>
      <span v-if="ready" class="muted small">{{ scene.info.measures }} {{ t('小节') }} · {{ scene.info.pages }} {{ t('页') }}</span>
      <button v-if="reading || loading" type="button" class="btn sm" @click="stop">{{ t('取消') }}</button>
      <button v-else-if="issue && selected" type="button" class="btn sm" @click="refresh(true)">{{ t('重试') }}</button>
    </div>
    <div class="score-choices">
      <label>{{ t('滚动方式') }}
        <select v-model="mode" class="select-input">
          <option value="horizontal">{{ t('横向连续') }}</option>
          <option value="vertical">{{ t('纵向滚动') }}</option>
          <option value="page">{{ t('跟谱翻页') }}</option>
        </select>
      </label>
      <label>{{ t('谱面配色') }}
        <select v-model="theme" class="select-input">
          <option value="paper">{{ t('暖白纸张') }}</option>
          <option value="night">{{ t('深色谱面') }}</option>
        </select>
      </label>
      <label v-if="!external && parts.length">{{ t('显示声部') }}
        <select v-model.number="track" class="select-input">
          <option :value="-1">{{ t('总谱') }}</option>
          <option v-for="part in parts" :key="part.index" :value="part.index">{{ part.name }}</option>
        </select>
      </label>
    </div>
    <small v-if="warnings.includes('SCORE_FONT_FALLBACK')" class="score-warning">{{ t('谱面文字已使用备用字体') }}</small>
    <small v-if="warnings.includes('SCORE_RESOLUTION_LIMIT')" class="score-warning">{{ t('受缓存限制，谱面清晰度已降低') }}</small>
  </div>
</template>

<style scoped>
.score-options {
  grid-column:1 / -1;
  display:grid;
  min-width:0;
  gap:var(--sp-3);
  padding:var(--sp-3);
  background:var(--surface-soft);
  border:1px solid var(--hairline);
  border-radius:var(--r-md);
}
.score-tools { display:flex; flex-wrap:wrap; align-items:center; gap:var(--sp-2); min-width:0; }
.score-tools .btn[aria-pressed=true] { opacity:1; color:var(--accent); border-color:currentColor; }
.score-name { min-width:0; flex:1 1 96px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.score-choices { display:grid; gap:var(--sp-2); grid-template-columns:repeat(auto-fit,minmax(120px,1fr)); }
.score-choices label { display:grid; gap:var(--sp-1); color:var(--steel); font-weight:600; font-size:var(--fs-sm); min-width:0; }
.score-choices select { min-width:0; width:100%; }
.score-warning { color:var(--warning-text,var(--ink)); }
</style>
