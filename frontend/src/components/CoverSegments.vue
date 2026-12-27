<script setup>
import { computed, ref, watch, nextTick } from 'vue';
import { t } from '../core/i18n.js';
import { REGION_LIMIT as limit, draftKey, readDraft, regionSnapshot, proposeRegions } from '../core/cover_regions.js';

import { probeWave } from '../core/cover_timeline.js';

const props = defineProps({
  audio: String, singers: Array, model: String, transpose: Number, disabled: Boolean, changed:Array, fileDraft: Boolean, canRender:Boolean,
});
const emit = defineEmits(['preview', 'duration', 'suggestions', 'render']);
const rows = defineModel({ type: Array, required: true });
const duration = ref(0);
const message = ref('');
const list = ref(null);
const loading = ref(false);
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
function canShift(row) {
  return !ready.value.some(s => s.f0 === false && (s.id === row.model || s.id === row.harmony));
}
function resetUnsupportedShift(row) {
  if (!canShift(row)) row.transpose = 0;
}
watch(proposals, value => emit('suggestions', value), { immediate:true });
watch(() => props.audio, async (file, _, onCleanup) => {
  duration.value = 0; pauses.value = []; current.value = -1; suggesting.value = false;
  if (!file) return;
  let stale = false;
  onCleanup(() => { stale = true; });
  loading.value = true;
  try {
    const result = await probeWave(file);
    if (stale || !result?.ok) return;
    duration.value = result.seconds || 0;
    emit('duration', duration.value);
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

function assign({start,end}) {
  message.value = '';
  if (props.disabled || !props.audio) return;
  if (!props.model) { message.value = t('请先选择音色'); return; }
  const overlap = rows.value.findIndex(r => r.end > start && r.start < end);
  if (overlap >= 0) {
    current.value = overlap;
    const row = rows.value[overlap];
    if (row.start !== start || row.end !== end) message.value = t('选区与已有乐句重叠');
  } else if (rows.value.length >= limit) message.value = t('分段数量已达上限');
  else append(start, end);
  focus();
}
function focus() {
  nextTick(() => list.value?.children[current.value]?.scrollIntoView({block:'nearest'}));
}
defineExpose({assign});
function append(start, end) {
  if (rows.value.length >= limit || !props.model || end - start < 0.25 - 1e-8) return;
  const row = { start, end, model: props.model, harmony: '', transpose: Math.max(-24, Math.min(24, Math.round(props.transpose || 0))) };
  rows.value = [...rows.value, row].sort((a,b) => a.start - b.start);
  current.value = rows.value.findIndex(r => r.start === start);
  message.value = '';
  focus();
}
function next() {
  const start = Math.max(0, ...rows.value.map(r => Number(r.end) || 0));
  append(start, Math.min(round(duration.value) || 86400, start + 15));
}
function remove(i) {
  rows.value = rows.value.filter((r, index) => index !== i);
  current.value = -1;
}
</script>
<template>
  <fieldset class="segments" :disabled="disabled">
    <legend>{{ t('分段翻唱与合唱') }}</legend>
    <div v-if="message" role="alert" class="small">{{message}}</div>
    <div class="tools small">
      <span class="muted">{{ loading ? t('正在提取波形') : duration ? '0 — ' + duration.toFixed(2) + ' s' : t('可手动输入分段时间') }}</span>
      <button class="btn sm" :disabled="!model || !audio || rows.length >= limit || (duration > 0 && rows.some(r => r.end >= duration - 0.25))" @click="next">{{ t('添加区间') }}</button>
      <small>{{ rows.length }} / {{ limit }}</small>
    </div>
    <div class="tools small">
      <button class="btn sm" :disabled="!undo.length" @click="step(true)">{{ t('撤销') }}</button>
      <button class="btn sm" :disabled="!redo.length" @click="step(false)">{{ t('重做') }}</button>
      <button class="btn sm" :disabled="!duration || !model || rows.length >= limit" :aria-pressed="suggesting"
        @click="suggesting = !suggesting">{{ suggesting ? t('关闭建议') : t('自动分句') }}</button>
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
      <span>{{ proposals.length ? t('仅填补空白') : t('无可用区间') }}</span>
      <button class="btn primary sm" :disabled="!proposals.length" @click="accept">{{ t('加入建议区间') }} · {{ proposals.length }}</button>
    </div>
    <div v-if="rows.length" class="regions" ref="list">
      <div v-for="(r,i) in rows" :key="i" class="region" :class="{current:i===current}" @focusin="current=i">
        <b># {{i + 1}} <span v-if="changed?.includes(i)" class="edited">{{t('已修改')}}</span></b>
        <label>{{ t('开始（秒）') }}<input class="text-input" type="number" min="0" step="0.01" v-model.number="r.start" /></label>
        <label>{{ t('结束（秒）') }}<input class="text-input" type="number" min="0" step="0.01" v-model.number="r.end" /></label>
        <label>{{ t('主唱音色') }}<select class="select-input" v-model="r.model" @change="resetUnsupportedShift(r)">
          <option v-if="!ready.some(s => s.id === r.model)" disabled :value="r.model">{{ t('不可用') }} · {{ r.model }}</option>
          <option v-for="s in ready" :key="s.id" :value="s.id">{{ s.name }}</option>
        </select></label>
        <label>{{ t('合唱音色') }}<select class="select-input" v-model="r.harmony" @change="resetUnsupportedShift(r)">
          <option value="">{{ t('关闭') }}</option>
          <option v-if="r.harmony && !ready.some(s => s.id === r.harmony)" disabled :value="r.harmony">{{ t('不可用') }} · {{ r.harmony }}</option>
          <option v-for="s in ready" :key="s.id" :value="s.id" :disabled="s.id === r.model">{{ s.name }}</option>
        </select></label>
        <label v-if="r.harmony" class="harmony-gain">
          <span>{{ t('合唱电平') }}　{{ r.harmonyDb ?? 0 }} dB</span>
          <input type="range" min="-24" max="0" step="0.5" :value="r.harmonyDb ?? 0"
            :title="t('相对主唱的电平，0 dB 表示等量混合')" @input="r.harmonyDb = $event.target.valueAsNumber" />
        </label>
        <label v-if="canShift(r)">{{ t('变调（半音）') }}<input class="text-input" type="number" min="-24" max="24" v-model.number="r.transpose" /></label>
        <button v-else-if="r.transpose" class="btn sm" @click="r.transpose=0">{{t('恢复原调')}}</button>
        <span v-else class="muted small">{{ t('无音高控制') }}</span>
        <button class="btn sm" @click="emit('preview',{start:r.start,end:r.end})">{{ t('定位试听') }}</button>
        <div class="phrase-actions">
          <button class="btn sm" :disabled="!canRender" @click="emit('render',{start:r.start,end:r.end})">{{t('试唱')}}</button>
          <button class="btn sm" :title="t('删除')" :aria-label="t('删除')" @click="remove(i)">×</button>
        </div>
      </div>
    </div>
  </fieldset>
</template>
<style scoped>
.segments { border:0; padding:0; margin:0; min-width:0; }
legend { font-weight:600; padding:0; }
.tools { display:flex; flex-wrap:wrap; gap:var(--sp-1); align-items:center; padding-top:var(--sp-2); }
.tools span { margin-right:auto; }
.tools label,.region .harmony-gain { display:flex; gap:var(--sp-2); align-items:center; }
.tools input { min-width:50px; flex:1; width:40%; }
.region { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); align-items:end; gap:var(--sp-2); margin-top:var(--sp-3); padding-top:var(--sp-2); border-top:1px solid var(--hairline); font-size:var(--fs-sm); }
.phrase-actions { display:flex; gap:var(--sp-1); }
.phrase-actions .btn { padding:5px; }
.phrase-actions .btn:first-child { flex:1; }
.region.current { border-color:var(--accent); }
.region b,.region .harmony-gain,.region label:has(input[min="-24"][type="number"]) { grid-column:1/-1; }
.region b,.region label:has(input[min="-24"][type="number"]) { display:flex; justify-content:space-between; align-items:center; }
.region label:has(input[min="-24"][type="number"]) input { width:50%; }
.region label { display:grid; min-width:0; gap:var(--sp-1); }
.region input,.region select { width:100%; min-width:0; padding:5px; accent-color:var(--accent); }
.region .harmony-gain input { flex:1; }
.edited,[role=alert] { color:var(--warning); }
.btn.sm { padding:4px 8px; font-size:var(--fs-sm); }
</style>
