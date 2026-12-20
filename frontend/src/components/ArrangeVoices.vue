<script setup>
import { computed, ref, watch, onBeforeUnmount, onDeactivated } from 'vue';
import { ORCHESTRA, splitParts, orchestratedTracks } from '../core/orchestration.js';
import { gmDisplayName } from '../core/gmInstruments.js';
import { encodeMidi } from '../core/midi.js';
import { noteName } from '../core/util.js';
import { t } from '../core/i18n.js';
import { useAppStore } from '../stores/app';
import { ensureAudio } from '../audio.js';
const app = useAppStore();
const song = computed(() => app.currentSong?.song);
const tracks = computed(() => (song.value?.tracks || []).map((tr,index)=>({tr,index})).filter(({tr})=>tr.notes?.length && !tr.isDrum));
const source = ref(0), divide = ref(60), programs = ref([42,40]);
const plan = computed(() => splitParts(song.value,source.value,divide.value,programs.value));
const audition = ref(-1);
let timers = [];
function stop() {
  for (const timer of timers) clearTimeout(timer);
  timers = [];
  audition.value = -1;
}
watch(song, () => { stop(); source.value = tracks.value[0]?.index ?? 0; }, {immediate:true});
watch([plan,()=>app.playing],stop);
onBeforeUnmount(stop);
onDeactivated(stop);
function listen(part,i) {
  const same = audition.value===i;
  stop();
  if (same || app.playing || !part.notes.length) return;
  const {ctx,synth} = ensureAudio();
  if (ctx?.state === 'suspended') ctx.resume().catch(stop);
  const s = song.value, tick = s.secToTick(app.curSec);
  const idx = Math.max(0,part.notes.findIndex(n=>n.start>=tick));
  const origin = s.baseSec(part.notes[idx].start);
  audition.value = i;
  let end = 0;
  for (const n of part.notes.slice(idx,idx+48)) {
    const pos = s.baseSec(n.start)-origin;
    if (pos>=6) break;
    const dur = Math.min(.9,6-pos,Math.max(.05,s.baseSec(n.end)-origin-pos));
    end = Math.max(end,pos+dur);
    timers.push(setTimeout(()=>synth.preview(n.midi,part.program,n.vel,dur),pos*1000));
  }
  timers.push(setTimeout(stop,end*1000));
}
const saving = ref(false);
async function save() {
  if (saving.value) return;
  const s = song.value, tracks = orchestratedTracks(s,source.value,plan.value);
  if (!tracks) return;
  saving.value = true;
  try {
    const data = encodeMidi(tracks,{division:s.tpb,tempoMap:s.tempoMap,sigMap:s.sigMap,keySig:s.keySig});
    const name = (app.currentSong.name || 'MIDI')+'-parts.mid';
    if (window.fuBridge?.saveBinary) {
      const result = await window.fuBridge.saveBinary({name,data:new Uint8Array(data)});
      if (result?.error) throw Error(result.error);
    } else {
      const el = document.createElement('a');
      el.download = name;
      el.href = URL.createObjectURL(new Blob([data],{type:'audio/midi'}));
      el.click();
      setTimeout(()=>URL.revokeObjectURL(el.href),3000);
    }
  } catch(e) { app.toast(String(e.message || e),'warn'); }
  finally { saving.value = false; }
}
</script>
<template>
  <section class="parts card">
    <div>
      <b>{{ t('声部拆分') }}</b>
      <select class="select-input" v-model="source" :aria-label="t('音轨')">
        <option v-for="item in tracks" :key="item.index" :value="item.index">{{ item.index+1 }} · {{ item.tr.name }}</option>
      </select>
      <label>{{ t('分界音') }} <input class="num-input" type="number" min="1" max="127" v-model.number="divide" /> {{ plan ? noteName(divide) : '' }}</label>
      <button class="btn sm primary" :disabled="saving || !plan?.canSave" @click="save">{{ t('另存配器 MIDI') }}</button>
    </div>
    <div v-for="(part,i) in plan?.parts" :key="i">
      <b>{{ i?t('高声部'):t('低声部') }} · {{ part.notes.length }}</b>
      <select class="select-input" v-model="programs[i]" :aria-label="t('音色')">
        <option v-for="[gm] in ORCHESTRA" :key="gm" :value="gm">{{ gm+1 }} · {{ gmDisplayName(gm) }}</option>
      </select>
      <span>{{ noteName(part.range[1]) }}–{{ noteName(part.range[2]) }}</span>
      <button class="btn sm" :disabled="!part.conflicts.length" @click="app.seekSec(song.baseSec(part.conflicts[0].start))">{{ t('超出参考音域') }} · {{ part.conflicts.length }}</button>
      <button class="btn sm" :disabled="app.playing || !part.notes.length" @click="listen(part,i)">{{ audition===i?t('停止试听'):t('试听') }}</button>
    </div>
    <small>{{ plan?.canSave ? t('按原曲音轨拆分，保留其他轨道，替换所选轨的音色变化。时间线片段不参与。') : t('请选择有音符的高低声部，并保留两个可用的旋律通道。') }}</small>
  </section>
</template>
<style scoped>
.parts { flex:none; max-height:36vh; overflow:auto; padding:var(--sp-2); font-size:var(--fs-sm); }
.parts div { display:flex; flex-wrap:wrap; gap:var(--sp-2); align-items:center; margin-bottom:var(--sp-1); }
.parts select { max-width:200px; }
.parts .num-input { width:64px; color:var(--ink); background:var(--canvas); border-color:var(--hairline); }
.parts .num-input:focus { border-color:var(--accent); }
</style>
