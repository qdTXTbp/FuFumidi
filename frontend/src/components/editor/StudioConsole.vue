<script setup>
import { computed, onBeforeUnmount, ref, onMounted } from 'vue';
import { ensureAudio } from '../../audio.js';
import { useAppStore } from '../../stores/app';
import { groups, mixSettings } from '../../core/studio_bus.js';
import { useSingerStore } from '../../stores/singer';
import { t } from '../../core/i18n.js';
const props = defineProps({ transport:Object });
const store = useSingerStore();
const mix = computed(() => mixSettings(store.meta.mix));
const names = {midi:'MIDI',voice:'歌声',audio:'音频',backing:'伴奏',master:'主输出'};
const db = ref({});
const app = useAppStore();
const outputs = ref([]), sink = ref(''), latency = ref(null), sampleRate = ref(0);
async function refreshDevices() {
  const ctx = ensureAudio().ctx;
  if (!ctx) return;
  latency.value = ((ctx.baseLatency || 0) + (ctx.outputLatency || 0))*1000;
  sampleRate.value = ctx.sampleRate;
  if (typeof ctx.setSinkId !== 'function' || !navigator.mediaDevices) return;
  sink.value = ctx.sinkId || '';
  try { outputs.value = (await navigator.mediaDevices.enumerateDevices()).filter(d=>d.kind==='audiooutput' && d.deviceId); }
  catch { outputs.value = []; }
}
async function changeOutput() {
  try { await ensureAudio().ctx.setSinkId(sink.value); }
  catch { app.toast(t('设备切换失败，已保留原输出'),'warn'); }
  await refreshDevices();
}
onMounted(() => { refreshDevices(); navigator.mediaDevices?.addEventListener('devicechange',refreshDevices); });
onBeforeUnmount(() => navigator.mediaDevices?.removeEventListener('devicechange',refreshDevices));
const pump = setInterval(() => { db.value = props.transport.graph?.peaks() || {}; },90);
onBeforeUnmount(() => clearInterval(pump));
let changing = '';
function set(id,k,value,continuous=false) {
  const key = id + '/' + k;
  if (changing !== key) store.pushUndo();
  changing = continuous ? key : '';
  const next = mixSettings(mix.value);
  if (id) next[id][k] = value;
  else next[k] = value;
  store.meta.mix = next;
}
function reset() { store.pushUndo(); store.meta.mix = mixSettings(); }
</script>
<template>
  <div class="desk" data-guide="studio-console">
    <section v-for="id in [...groups,'master']" :key="id" class="strip">
      <div class="row">
        <b>{{ t(names[id]) }}</b>
        <button class="btn sm" :class="{on:mix[id].mute}" :aria-pressed="mix[id].mute" :title="t('静音')" @click="set(id,'mute',!mix[id].mute)">M</button>
        <button v-if="id!=='master'" class="btn sm" :class="{on:mix[id].solo}" :aria-pressed="mix[id].solo" :title="t('独奏')" @click="set(id,'solo',!mix[id].solo)">S</button>
      </div>
      <div class="row">
        <meter min="-60" max="0" high="-3" optimum="-14" :value="db[id] ?? -90" :aria-label="t('输出电平')" />
        <span>{{ db[id] > -90 ? db[id].toFixed(1) : '−∞' }} dBFS</span>
      </div>
      <label class="row" v-for="k in id==='master'?['gain','pan']:['gain','pan','send']" :key="k">
        {{ t(k==='gain'?'增益':k==='pan'?'声像':'混响发送') }}
        <input type="range" :min="k==='gain'?-60:k==='send'?0:-1" :max="k==='gain'?12:1" :step="k==='gain'?0.5:0.01"
          :value="mix[id][k]" @input="set(id,k,$event.target.valueAsNumber,true)" @change="changing=''" @blur="changing=''" />
        <span>{{ k==='gain' ? mix[id][k]+' dB' : Math.round(mix[id][k]*100)+'%' }}</span>
      </label>
      <div class="row" v-if="id==='master'">
        <button class="btn sm" :class="{on:mix.mono}" @click="set('','mono',!mix.mono)">{{ t('单声道') }}</button>
        <button class="btn sm" :class="{on:mix.limit}" @click="set('','limit',!mix.limit)">{{ t('峰值压缩') }}</button>
      </div>
    </section>
    <section class="strip">
      <b>{{ t('输出设备') }}</b>
      <select v-if="outputs.length" class="text-input" v-model="sink" :disabled="store.busy" @change="changeOutput">
        <option value="">{{ t('系统默认') }}</option>
        <option v-for="(d,i) in outputs" :value="d.deviceId" :key="d.deviceId">{{ d.label || t('输出设备') + ' '+ (i+1) }}</option>
      </select>
      <span>{{ sampleRate }} Hz</span>
      <span v-if="latency">{{ t('预计输出延迟') }} {{ latency.toFixed(1) }} ms</span>
      <button class="btn sm" @click="reset">{{ t('重置混音') }}</button>
    </section>
  </div>
</template>
<style scoped>
.desk {flex:1 0 100%;order:5;width:0;display:flex;gap:var(--sp-2);overflow-x:auto;align-items:center;padding:6px 0}
.strip {flex:1 0 168px;border:1px solid var(--hairline);border-radius:var(--r-md);padding:8px;display:grid;gap:var(--sp-1);font-size:var(--fs-xs)}
.row {display:flex;align-items:center;gap:var(--sp-1);min-height:22px;white-space:nowrap}
.row b {margin-inline-end:auto;font-size:var(--fs-md)}
.row span {font-variant-numeric:tabular-nums;text-align:right;min-width:42px;color:var(--muted)}
.row input,.row meter {flex:1;width:60px;min-width:40px;accent-color:var(--brand)}
.strip:last-of-type {border-color:var(--brand)}
.row .on {background:var(--brand);color:white}
</style>
