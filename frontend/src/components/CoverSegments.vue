<script setup>
import { computed, ref, watch } from 'vue';
import { t } from '../core/i18n.js';
import { REGION_LIMIT as limit, draftKey, readDraft, regionSnapshot, proposeRegions } from '../core/cover_regions.js';

const props = defineProps({
  audio: String, singers: Array, model: String, transpose: Number, disabled: Boolean, fileDraft: Boolean,
});
const emit = defineEmits(['preview', 'duration']);
const rows = defineModel({ type: Array, required: true });
const duration = ref(0);
const peaks = ref([]);
const loading = ref(false);
const selection = ref(null);
const current = ref(-1);
const round = n => Math.round(n * 100) / 100;
const pauses = ref([]);
const threshold = ref(.6);
const suggesting = ref(false);
const proposals = computed(() => suggesting.value
  ? proposeRegions(duration.value, pauses.value, rows.value, threshold.value, props.model, props.transpose) : []);
const draft = ref(null);
const saved = ref('');
const key = ref('');
const unavailable = ref(false);
const undo = ref([]);
const redo = ref([]);
let replay = false;

function saveDraft() {
  if (props.fileDraft || !key.value || draft.value) return;
  const clean = regionSnapshot(rows.value, duration.value);
  if (!clean) { saved.value = ''; return; }
  try {
    if (!clean.length) localStorage.removeItem(key.value);
    else localStorage.setItem(key.value, JSON.stringify({ version: 1, duration: duration.value, rows: clean }));
    saved.value = clean.length ? t('分段草稿已保存') : '';
    unavailable.value = false;
  } catch (e) { unavailable.value = true; }
}
function recover() {
  if (!draft.value || rows.value.length) return;
  const restored = draft.value;
  draft.value = null;
  rows.value = restored;
}
function discard() {
  if (!key.value) return;
  try {
    localStorage.removeItem(key.value);
    draft.value = null;
    saveDraft();
  } catch (e) { unavailable.value = true; }
}
function step(back) {
  const from = back ? undo : redo, to = back ? redo : undo;
  if (!from.value.length) return;
  to.value.push(JSON.stringify(rows.value));
  replay = true;
  rows.value = JSON.parse(from.value.pop());
  current.value = -1;
  suggesting.value = false;
}
watch(() => JSON.stringify(rows.value), (_, prior) => {
  if (replay) replay = false;
  else {
    undo.value.push(prior);
    if (undo.value.length > 64) undo.value.shift();
    redo.value = [];
  }
  saveDraft();
}, { flush: 'pre' });
function accept() {
  if (!proposals.value.length) return;
  rows.value = [...rows.value, ...proposals.value].sort((a,b) => a.start - b.start);
  suggesting.value = false;
  current.value = -1;
}
const ready = computed(() => (props.singers || []).filter(s => s.ready));
const wave = computed(() => peaks.value.map((v, i) => {
  const amp = Math.max(0.5, 44 * Math.sqrt(v));
  return 'M' + i + ' ' + (50 - amp) + 'v' + (amp * 2);
}).join(' '));
watch(() => props.audio, async (file, _, onCleanup) => {
  duration.value = 0; peaks.value = []; current.value = -1; selection.value = null;
  if (!file) return;
  let stale = false;
  onCleanup(() => { stale = true; });
  loading.value = true;
  try {
    const result = await window.fuBridge.audioDuration(file, true);
    if (stale || !result?.ok) return;
    duration.value = result.seconds || 0;
    emit('duration', duration.value);
    peaks.value = result.peaks || [];
    pauses.value = result.pauses || [];
    key.value = draftKey(result.fingerprint);
    // A file draft owns its rows. Do not offer, discard or overwrite an unrelated local draft.
    if (key.value && !props.fileDraft) {
      try {
        const cached = localStorage.getItem(key.value);
        const snapshot = readDraft(cached, duration.value);
        if (snapshot?.length) draft.value = snapshot;
        else if (cached) unavailable.value = true;
        else if (rows.value.length) saveDraft();
      } catch (e) { unavailable.value = true; }
    }
  } catch (e) {
    if (!stale) console.warn('[cover] waveform', e);
  } finally { if (!stale) loading.value = false; }
}, { immediate: true });

function time(e) {
  const box = e.currentTarget.getBoundingClientRect();
  return round(duration.value * Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)));
}
function begin(e) {
  if (!duration.value || props.disabled || e.button !== 0 || !e.isPrimary) return;
  e.currentTarget.setPointerCapture(e.pointerId);
  selection.value = { first: time(e), last: time(e) };
}
function move(e) {
  if (selection.value && e.isPrimary) selection.value.last = time(e);
}
function end(e) {
  if (!selection.value || !e.isPrimary) return;
  const a = selection.value.first, b = time(e);
  selection.value = null;
  if (props.disabled) return;
  if (Math.abs(b - a) < 0.25 - 1e-8) { emit('preview', a); return; }
  append(Math.min(a, b), Math.max(a, b));
}
function append(start, end) {
  if (rows.value.length >= limit || !props.model || end - start < 0.25 - 1e-8) return;
  const row = { start, end, model: props.model, harmony: '', transpose: Math.max(-24, Math.min(24, Math.round(props.transpose || 0))) };
  rows.value = [...rows.value, row];
  current.value = rows.value.length - 1;
}
function next() {
  const start = Math.max(0, ...rows.value.map(r => Number(r.end) || 0));
  append(start, Math.min(round(duration.value) || 86400, start + 15));
}
function remove(i) {
  rows.value = rows.value.filter((r, index) => index !== i);
  current.value = -1;
}
function bounds(row) {
  const d = duration.value || 1;
  return { left: row.start / d * 100 + '%', width: Math.max(0, row.end - row.start) / d * 100 + '%' };
}
</script>
<template>
  <fieldset class="segments" :disabled="disabled">
    <legend>{{ t('分段翻唱与合唱') }}</legend>
    <p class="muted small">{{ t('拖选波形添加区间，单击定位试听。区间外保留原音，留空则处理整曲。') }}</p>
    <div v-if="duration" class="wave" @pointerdown="begin" @pointermove="move" @pointerup="end"
      @pointercancel="selection = null" @lostpointercapture="selection = null">
      <svg viewBox="0 0 960 100" preserveAspectRatio="none" aria-hidden="true">
        <path :d="wave" fill="none" stroke="currentColor" />
      </svg>
      <span v-for="row in proposals" :key="'p' + row.start" class="proposed" :style="bounds(row)"></span>
      <span v-for="(row,i) in rows" :key="i" :style="bounds(row)" :class="{ chosen: i === current }">{{ i + 1 }}</span>
      <span v-if="selection" class="chosen" :style="bounds({ start: Math.min(selection.first, selection.last), end: Math.max(selection.first, selection.last) })"></span>
    </div>
    <div class="tools small">
      <span class="muted">{{ loading ? t('正在提取波形') : duration ? '0 — ' + duration.toFixed(2) + ' s' : t('可手动输入分段时间') }}</span>
      <button class="btn sm" :disabled="!model || !audio || rows.length >= limit || (duration > 0 && rows.some(r => r.end >= duration - 0.25))" @click="next">{{ t('添加区间') }}</button>
      <small>{{ rows.length }} / {{ limit }}</small>
    </div>
    <div class="tools small">
      <button class="btn sm" :disabled="!undo.length" @click="step(true)">{{ t('撤销') }}</button>
      <button class="btn sm" :disabled="!redo.length" @click="step(false)">{{ t('重做') }}</button>
      <button class="btn sm" :disabled="!duration || !model || rows.length >= limit" :aria-pressed="suggesting"
        @click="suggesting = !suggesting">{{ suggesting ? t('关闭建议') : t('按停顿建议分段') }}</button>
      <span v-if="draft && !fileDraft">{{ t('找到本曲分段草稿') }} · {{ draft.length }}</span>
      <template v-if="draft && !fileDraft">
        <button class="btn sm" :disabled="!!rows.length" @click="recover">{{ t('恢复草稿') }}</button>
        <button class="btn sm ghost" @click="discard">{{ rows.length ? t('用当前分段替换草稿') : t('丢弃草稿') }}</button>
      </template>
      <span v-else-if="fileDraft" class="muted" role="status">{{ t('翻唱草稿') }}</span>
      <span v-else-if="unavailable || (!loading && !key)" role="status">{{ t('分段草稿暂不可用') }}</span>
      <span v-else class="muted" role="status">{{ saved }}</span>
    </div>
    <div v-if="suggesting" class="tools small">
      <label>{{ t('最短停顿') }} <input type="range" min="0.36" max="3" step="0.02" v-model.number="threshold" />
        {{ threshold.toFixed(2) }} s</label>
      <span>{{ proposals.length ? t('虚线为建议区间，仅填补空白，保留手动分段。') : t('没有可添加的区间，可降低阈值或手动拖选。') }}</span>
      <button class="btn primary sm" :disabled="!proposals.length" @click="accept">{{ t('加入建议区间') }} · {{ proposals.length }}</button>
    </div>
    <div v-if="rows.length" class="regions">
      <div v-for="(r,i) in rows" :key="i" class="region" @focusin="current = i">
        <b>{{ i + 1 }}</b>
        <label>{{ t('开始（秒）') }}<input class="text-input" type="number" min="0" step="0.01" v-model.number="r.start" /></label>
        <label>{{ t('结束（秒）') }}<input class="text-input" type="number" min="0" step="0.01" v-model.number="r.end" /></label>
        <label>{{ t('主唱音色') }}<select class="select-input" v-model="r.model">
          <option v-if="!ready.some(s => s.id === r.model)" disabled :value="r.model">{{ t('不可用') }} · {{ r.model }}</option>
          <option v-for="s in ready" :key="s.id" :value="s.id">{{ s.name }}</option>
        </select></label>
        <label>{{ t('合唱音色') }}<select class="select-input" v-model="r.harmony">
          <option value="">{{ t('关闭') }}</option>
          <option v-if="r.harmony && !ready.some(s => s.id === r.harmony)" disabled :value="r.harmony">{{ t('不可用') }} · {{ r.harmony }}</option>
          <option v-for="s in ready" :key="s.id" :value="s.id" :disabled="s.id === r.model">{{ s.name }}</option>
        </select></label>
        <label v-if="r.harmony" class="harmony-gain">
          <span>{{ t('合唱电平') }}　{{ r.harmonyDb ?? 0 }} dB</span>
          <input type="range" min="-24" max="0" step="0.5" :value="r.harmonyDb ?? 0"
            :title="t('相对主唱的电平，0 dB 表示等量混合')" @input="r.harmonyDb = $event.target.valueAsNumber" />
        </label>
        <label>{{ t('变调（半音）') }}<input class="text-input" type="number" min="-24" max="24" v-model.number="r.transpose" /></label>
        <button class="btn sm" @click="emit('preview',r.start)">{{ t('定位试听') }}</button>
        <button class="btn sm" @click="remove(i)">{{ t('删除') }}</button>
      </div>
    </div>
  </fieldset>
</template>
<style scoped>
.segments { border: 1px solid var(--hairline); padding: var(--sp-3); margin: var(--sp-4) 0 0; border-radius: var(--r-md); min-width: 0; }
legend { font-weight: 600; }
.wave { touch-action: none; cursor: crosshair; color: var(--accent); position: relative; overflow: hidden; border-radius: var(--r-md); background: var(--canvas); height: 96px; user-select: none; }
.wave svg { position: absolute; width: 100%; height: 100%; opacity: .72; }
.wave span { position: absolute; top: 0; bottom: 0; color: var(--ink); background: color-mix(in srgb,var(--accent) 13%,transparent); border-inline: 1px solid var(--accent); font-size: var(--fs-sm); }
.wave .proposed { border: 2px dashed var(--accent); background: transparent; pointer-events: none; }
.wave .chosen { background: color-mix(in srgb,var(--accent) 35%,transparent); }
.tools, .region { display: flex; flex-wrap: wrap; gap: var(--sp-2); align-items: center; padding-top: var(--sp-2); }
.tools span { margin-right: auto; }
.regions { max-height: 300px; overflow: auto; }
.region { align-items: end; margin-top: var(--sp-2); border-top: 1px solid var(--hairline); font-size: var(--fs-sm); }
.region label { display: grid; flex: 1 1 80px; min-width: 0; gap: var(--sp-1); }
.region input, .region select { width: 100%; min-width: 0; }
.region .harmony-gain { flex-basis: 144px; }
.region .harmony-gain input { accent-color: var(--accent); }
.region label:has(select) { flex-basis: 125px; }
</style>
