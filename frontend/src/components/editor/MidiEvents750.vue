<script setup>
import { computed, reactive, ref, shallowRef, watch } from 'vue';
import { MIDI_KINDS, MAX_EVENT_TICK, eventRows, eventRamp, selectedPressure, editMidiPoints } from '../../core/midi_events750.js';
import { eventText as tr } from './midi_event_words.js';

const props = defineProps({ song:Object, trackIndex:Number, editor:Object });
const emit = defineEmits(['close']);
const titles = {
  cc:'控制器', pedal:'延音踏板', bend:'弯音', chaintouch:'通道触后', polytouch:'逐音触后',
};
const track = computed(() => props.song.tracks[props.trackIndex]);
const revision = ref(0);
const current = shallowRef(null);
const notice = ref('');
const filter = ref('');
const channel = ref(-1);
const page = ref(0);
const perPage = 50;
const selected = computed(() => {
  void revision.value;
  const chosen = new Set(props.editor.selRef());
  return chosen.size ? (track.value?.notes || []).filter(n => chosen.has(n)) : [];
});
const rows = computed(() => {
  void revision.value;
  return track.value ? eventRows(track.value) : [];
});
const list = computed(() => rows.value.filter(r =>
  (!filter.value || r.kind === filter.value) && (channel.value < 0 || r.ch === channel.value)));
const pages = computed(() => Math.max(1, Math.ceil(list.value.length / perPage)));
const visible = computed(() => list.value.slice(page.value * perPage, (page.value + 1) * perPage));
const point = reactive({ kind:'cc', tick:0, ch:0, cc:11, note:60, value:100 });
const maxValue = computed(() => point.kind === 'bend' ? 16383 : 127);
const mode = ref('single');
const endTick = ref(480);
const endValue = ref(0);
const resolution = ref(8);

function start(row = null) {
  current.value = row;
  notice.value = '';
  mode.value = 'single';
  const first = selected.value[0];
  Object.assign(point,{
    kind:row?.kind ?? (filter.value || 'cc'),
    tick:row?.tick ?? Math.round(first?.start || 0),
    ch:row?.ch ?? (channel.value >= 0 ? channel.value : first?.ch ?? track.value?.ch ?? 0),
    cc:row?.cc ?? 11, note:row?.note ?? first?.midi ?? 60,
  });
  defaults();
  if (row) point.value = row.value;
  endTick.value = Math.max(point.tick + 1, Math.round(selected.value.at(-1)?.end || point.tick + props.song.tpb));
}
function defaults() {
  point.value = point.kind === 'bend' ? 8192 : point.kind === 'pedal' ? 127 : 100;
  endValue.value = point.kind === 'bend' ? 8192 : 0;
}
function changeMode() {
  if (mode.value === 'notes') {
    point.kind = 'polytouch';
    defaults();
  }
}
function history(redo) {
  if (redo) props.editor.redo();
  else props.editor.undo();
  revision.value++;
  start();
}
function keyboard(e) {
  if (e.isComposing || e.altKey || e.target.matches('input,select')) return;
  if (!(e.ctrlKey || e.metaKey) || !['z','y'].includes(e.key.toLowerCase())) return;
  e.preventDefault();
  history(e.shiftKey || e.key.toLowerCase() === 'y');
}
function apply(remove = null) {
  if (!track.value) return;
  let patch, points;
  try {
    if (remove) points = [];
    else if (mode.value === 'notes') {
      points = selectedPressure(track.value, selected.value, point.value, endValue.value, resolution.value);
      if (!points.length) { notice.value = '请在本轨选中音符'; return; }
    } else if (mode.value === 'ramp') points = eventRamp(point, endTick.value, endValue.value, resolution.value);
    else points = [point];
    patch = editMidiPoints(track.value, points, remove || current.value);
  } catch (e) {
    notice.value = e.message === 'stale-midi-row' ? '事件已变化，请重新选择'
      : e.message === 'too-many-midi-points' ? '事件过多，请减少音符或采样点'
      : '请检查取值范围与起止时间';
    return;
  }
  props.editor.pushStateForTrack(props.trackIndex, tr('MIDI 事件'));
  Object.assign(track.value, patch);
  props.editor.notifyExternalEdit();
  revision.value++;
  current.value = null;
  if (!remove) {
    const last = points[0];
    const kind = last.kind === 'cc' && last.cc === 64 ? 'pedal' : last.kind;
    if (filter.value && filter.value !== kind) filter.value = '';
    if (channel.value >= 0 && (last.ch !== channel.value || mode.value === 'notes')) channel.value = -1;
    const i = list.value.findIndex(r => r.kind === kind && r.tick === last.tick && r.ch === last.ch);
    if (i >= 0) page.value = Math.floor(i / perPage);
  }
  notice.value = remove ? '事件已删除' : '已写入当前轨道';
}
watch([filter,channel], () => { page.value = 0; }, { flush:'sync' });
watch(pages, n => { page.value = Math.min(page.value,n-1); });
watch([() => props.song, () => props.trackIndex], () => { page.value = 0; start(); }, { immediate:true });
</script>

<template>
  <div class="ed-modal-mask event-mask" v-focus-trap role="dialog" aria-modal="true"
       :aria-label="tr('MIDI 事件')" @click.self="emit('close')" @keydown.stop="keyboard" @keydown.esc="emit('close')">
    <section class="event-box">
      <header class="line">
        <strong>{{ tr('MIDI 事件') }}</strong>
        <span class="track">{{ trackIndex+1 }} · {{ track?.name }}</span>
        <button class="btn sm" :disabled="!editor.canUndo()" @click="history(false)">{{ tr('撤销') }}</button>
        <button class="btn sm" :disabled="!editor.canRedo()" @click="history(true)">{{ tr('重做') }}</button>
        <button class="btn sm" @click="emit('close')">{{ tr('关闭') }}</button>
      </header>
      <form class="event-form" @submit.prevent="apply()">
        <div class="line">
          <strong v-if="current">{{ tr('修改事件') }}</strong>
          <select v-else v-model="mode" :aria-label="tr('写入方式')" @change="changeMode">
            <option value="single">{{ tr('单个事件') }}</option>
            <option value="ramp">{{ tr('起止区间') }}</option>
            <option value="notes" :disabled="!selected.length">{{ tr('选中音符的触后曲线') }} · {{ selected.length }}</option>
          </select>
          <select v-if="mode!=='notes'" v-model="point.kind" :aria-label="tr('事件类型')" @change="defaults">
            <option v-for="k in MIDI_KINDS" :key="k" :value="k">{{ tr(titles[k]) }}</option>
          </select>
          <template v-if="mode!=='notes'">
            <label>{{ tr('通道') }}<select v-model="point.ch">
              <option v-for="i in 16" :key="i" :value="i-1">{{ i }}</option>
            </select></label>
            <label>Tick<input v-model.number="point.tick" type="number" min="0" :max="MAX_EVENT_TICK" required /></label>
            <label v-if="point.kind==='cc'">CC<input v-model.number="point.cc" type="number" min="0" max="127" required /></label>
            <label v-if="point.kind==='polytouch'">{{ tr('音高') }}<input v-model.number="point.note" type="number" min="0" max="127" required /></label>
          </template>
          <button v-if="current" type="button" class="btn sm" @click="start()">{{ tr('取消修改') }}</button>
        </div>
        <div class="line">
          <label>{{ tr('数值') }}<input v-model.number="point.value" type="number" min="0" :max="maxValue" required /></label>
          <input v-model.number="point.value" type="range" min="0" :max="maxValue" :aria-label="tr('数值')" />
          <button v-if="point.kind==='bend'" type="button" class="btn sm" @click="point.value=8192">{{ tr('居中') }}</button>
          <template v-if="point.kind==='pedal'">
            <button type="button" class="btn sm" @click="point.value=127">{{ tr('踩下') }}</button>
            <button type="button" class="btn sm" @click="point.value=0">{{ tr('松开') }}</button>
          </template>
          <label v-if="mode==='ramp'">{{ tr('结束') }} Tick<input v-model.number="endTick" type="number" :min="point.tick+1" :max="MAX_EVENT_TICK" required /></label>
          <label v-if="mode!=='single'">{{ tr('终值') }}<input v-model.number="endValue" type="number" min="0" :max="maxValue" required /></label>
          <label v-if="mode!=='single' && point.kind!=='pedal'">{{ tr('采样点') }}<input v-model.number="resolution" type="number" min="2" max="128" required /></label>
          <button class="btn sm primary" type="submit">{{ current?tr('保存修改'):tr('添加事件') }}</button>
        </div>
        <small>{{ tr('弯音中点为 8192。逐音触后按通道和音高写入，回放效果取决于音源。') }}</small>
      </form>
      <div class="line">
        <select v-model="filter" :aria-label="tr('事件筛选')">
          <option value="">{{ tr('全部类型') }}</option>
          <option v-for="k in MIDI_KINDS" :key="k" :value="k">{{ tr(titles[k]) }}</option>
        </select>
        <select v-model="channel" :aria-label="tr('通道筛选')">
          <option :value="-1">{{ tr('全部通道') }}</option>
          <option v-for="i in 16" :key="i" :value="i-1">{{ tr('通道') }} {{ i }}</option>
        </select>
        <small>{{ list.length }} / {{ rows.length }}</small>
        <span class="grow" role="status">{{ tr(notice) }}</span>
        <button class="btn sm" :disabled="page===0" @click="page--">{{ tr('上一页') }}</button>
        {{ page+1 }} / {{ pages }}
        <button class="btn sm" :disabled="page+1>=pages" @click="page++">{{ tr('下一页') }}</button>
      </div>
      <div class="scroll">
        <table>
          <thead><tr>
            <th>Tick</th><th>{{ tr('通道') }}</th><th>{{ tr('事件类型') }}</th>
            <th>{{ tr('数值') }}</th><th>{{ tr('操作') }}</th>
          </tr></thead>
          <tbody>
            <tr v-for="r in visible" :key="r.lane+r.index" :class="{ chosen:r.original===current?.original }">
              <td>{{ r.tick }}</td><td>{{ r.ch+1 }}</td>
              <td>{{ tr(titles[r.kind]) }} {{ r.lane==='ccs'?'CC'+r.cc:r.kind==='polytouch'?'#'+r.note:'' }}</td>
              <td>{{ r.value }} {{ r.kind==='pedal'?tr(r.value>=64?'踩下':'松开'):'' }}</td>
              <td>
                <button class="btn sm" @click="start(r)">{{ tr('修改') }}</button>
                <button class="btn sm" @click="apply(r)">{{ tr('删除') }}</button>
              </td>
            </tr>
            <tr v-if="!visible.length"><td colspan="5">{{ tr('没有符合条件的事件') }}</td></tr>
          </tbody>
        </table>
      </div>
    </section>
  </div>
</template>

<style scoped>
.event-mask { position:fixed; inset:0; background:rgba(10,10,10,.35); display:flex; align-items:center; justify-content:center; z-index:var(--z-modal); }
.event-box { width:min(900px,94vw); max-height:90vh; overflow:auto; display:flex; flex-direction:column; gap:var(--sp-3);
  background:var(--canvas); color:var(--ink); border-radius:var(--r-lg); padding:var(--sp-4); box-shadow:0 24px 64px rgba(16,24,40,.2); font-size:var(--fs-sm); }
.event-form { display:grid; gap:var(--sp-2); background:var(--surface); padding:var(--sp-3); border-radius:var(--r-md); }
.line,label { display:flex; flex-wrap:wrap; align-items:center; gap:var(--sp-2); }
label { gap:var(--sp-1); }
header strong { font-size:var(--fs-lg); }
.track { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; flex:1; }
.grow { flex:1; }
small,.track { color:var(--muted); }
select,input[type=number] { font:inherit; color:var(--ink); background:var(--surface); border:1px solid var(--hairline);
  border-radius:var(--r-sm); padding:3px 6px; min-height:26px; }
input[type=number] { width:8em; }
.scroll { min-height:120px; overflow:auto; border:1px solid var(--hairline); border-radius:var(--r-md); }
table { width:100%; border-collapse:collapse; text-align:left; font-variant-numeric:tabular-nums; white-space:nowrap; }
td,th { padding:var(--sp-1) var(--sp-2); border-bottom:1px solid var(--hairline); }
th { position:sticky; top:0; background:var(--surface); }
.chosen { background:color-mix(in srgb,var(--accent-sapphire) 12%,var(--surface)); }
</style>
