<script setup>
import { ref, onMounted, onActivated, onBeforeUnmount, onDeactivated, watch, computed } from 'vue';
import { useAppStore, bindProjectPlayback } from '../../stores/app';
import { useSingerStore } from '../../stores/singer';
import { getTransport, SingTransport } from '../../core/sing_transport.js';
import { studioLanes } from '../../core/studio_lanes.js';
import { studioMidiLane } from '../../core/studio_mix.js';
import { ensureAudio } from '../../audio.js';
import { t } from '../../core/i18n.js';
import { saveWavBlocks, wavSource } from '../../core/wav_export.js';
import { protectWrite, useUpdateGuard } from '../../core/updateGuard';
import Icon from '../Icon.vue';
import StudioConsole from './StudioConsole.vue';
import { mixSettings } from '../../core/studio_bus.js';
const consoleOpen = ref(false);

const singer = useSingerStore(), app = useAppStore();
const mixer = new SingTransport();
const preparing = ref(false), playing = ref(false), exporting = ref(false);
const time = ref(0), length = ref(0);
const song = computed(() => singer.studio?.song);
let epoch = 0, last = -1, unbind;
const owner = app.currentId;
const controls = {
  owns: id => id === owner && song.value?.studioId === owner &&
    (playing.value || preparing.value || singer.tracks.some(tr =>
      tr.kind === 'audio' ? !tr.emptyAudio : tr.notes?.length)),
  toggle, stop
};
function connect() {
  if (!unbind) unbind = bindProjectPlayback(controls);
}
function detach() {
  if (!unbind) return;
  unbind();
  unbind = null;
  app.studioPlaying = false;
  clear();
}
const busy = computed(() => preparing.value || exporting.value || singer.busy);
const warn = text => app.toast(text,'warn');
const fmt = ms => Math.floor(ms/60000)+':'+String(Math.floor(ms/1000)%60).padStart(2,'0');
useUpdateGuard(() => exporting.value || preparing.value ? 'WORK_ACTIVE' : null);
mixer.onTick = (ms,live) => {
  playing.value = live;
  time.value = ms;
  if (unbind && app.currentId === owner && song.value?.studioId === owner) app.studioPlaying = live;
  if (unbind && app.currentId === owner && song.value?.studioId === owner &&
      !app.playing && !preparing.value && !exporting.value) {
    last = ms / 1000;
    app.curSec = last;
    app.progress = Math.min(1,last / (song.value.totalSec || 1));
  }
};
function stop() {
  epoch++;
  mixer.stop();
  preparing.value = false;
}
function clear() {
  stop();
  mixer.clear();
  length.value = 0;
}
async function prepare(strict) {
  const key = ++epoch;
  const source = song.value;
  if (!source) return false;
  const current = () => key === epoch && source === song.value && app.currentId === owner;
  preparing.value = true;
  try {
    const unrendered = singer.tracks.some(tr => tr.kind === 'voice' && tr.notes.length && !tr.muted &&
      (!singer.transportBytes[tr.id] || (singer.staleRenderIds.includes(tr.id) && !(singer.abWhich === 'A' && singer.renderPrevByTrack[tr.id]?.length))));
    if (unrendered) {
      warn(t('存在未渲染的声部，请到调教页更新。'));
      if (strict) return false;
    }
    const {ctx} = ensureAudio();
    if (!strict) await ctx?.resume();
    if (!current()) return false;
    const lanes = studioLanes(singer);
    const midi = await studioMidiLane(source, singer.sampleRate || mixer.ctx?.sampleRate || 44100, current);
    if (!current()) return false;
    if (midi) lanes.push(midi);
    if (!lanes.some(lane => !lane.muted)) { warn(t('没有可播放的音轨')); return false; }
    const n = await mixer.load(lanes,{sampleRate:singer.sampleRate,mix:mixSettings(singer.meta.mix)});
    if (!current() || n < 0) return false;
    if (mixer.failedTracks.length) {
      warn(t('无法读取音频') + ' · ' + mixer.failedTracks.join('、'));
      if (strict) return false;
    }
    length.value = mixer.durationMs;
    return !!n;
  } catch(e) {
    if (current()) warn(e.message === 'MIDI_MIX_TOO_LONG' ? t('离线混音时长超出当前采样率的上限。') : String(e.message || e));
    return false;
  } finally {
    if (current()) preparing.value = false;
  }
}
async function toggle() {
  if (playing.value) { mixer.pause(); return; }
  if (busy.value) return;
  const at = app.curSec * 1000;
  if (app.playing) await app.togglePlay();
  getTransport().pause();
  if (!await prepare(false)) return;
  mixer.setRate(app.tempo || 1);
  syncLoop();
  mixer.play(at >= length.value - 10 ? 0 : at);
}
function syncLoop() {
  if (app.loop && song.value) {
    const range = app.practice;
    const s = song.value;
    mixer.setLoop(range?.end > range?.start ? s.baseSec(range.start)*1000 : 0,
      range?.end > range?.start ? s.baseSec(range.end)*1000 : length.value,true);
  } else mixer.clearLoop();
}
async function saveMix() {
  if (busy.value) return;
  const name = (singer.meta.title || 'mix') + '.wav';
  exporting.value = true;
  try {
    await protectWrite(async () => {
      if (!await prepare(true)) return;
      const result = await mixer.renderOffline({sampleRate:singer.sampleRate});
      if (!result) return warn(t('混音失败'));
      const saved = await saveWavBlocks(window.fuBridge.saveWavBlock,name,wavSource(result));
      if (saved?.ok) app.toast(t('混音已保存'),'ok');
      else if (!saved?.canceled) warn(saved?.error || t('保存失败'));
    });
  } catch (e) { warn(String(e.message || e)); }
  finally { exporting.value = false; }
}
watch(() => app.playing, v => { if (v && (playing.value || preparing.value)) stop(); });
watch(() => app.curSec, now => {
  if (playing.value && Math.abs(now-last) > .05) mixer.seek(now*1000);
});
watch(() => singer.meta.mix, v => mixer.updateBus(mixSettings(v)),{deep:true});
watch(song,clear);
watch(() => app.volume, v => {
  mixer.monitorVolume = v;
  mixer.graph?.setVolume(v);
}, {immediate:true});
watch(() => app.tempo, v => { if (playing.value) mixer.setRate(v || 1); });
watch(() => [app.loop, app.practice?.start, app.practice?.end], () => {
  if (playing.value) syncLoop();
});
onMounted(connect);
onActivated(connect);
onDeactivated(detach);
onBeforeUnmount(detach);
</script>
<template>
  <div class="mix-transport">
    <button class="btn sm" :disabled="busy" @click="toggle"><Icon :name="playing?'pause':'play'" :size="14" />{{ playing ? t('暂停') : t('工程试听') }}</button>
    <button class="btn sm" v-if="playing || time || preparing" :disabled="exporting" @click="stop">{{ t('停止') }}</button>
    <span v-if="length" class="mix-clock">{{ fmt(time) }} / {{ fmt(length) }}</span>
    <button class="btn sm" :disabled="busy" @click="saveMix">{{ exporting ? t('正在混音') : t('导出混音') }}</button>
    <button class="btn sm" :aria-expanded="consoleOpen" @click="consoleOpen=!consoleOpen">{{ t('混音台') }}</button>
  </div>
  <StudioConsole v-if="consoleOpen" :transport="mixer" />
</template>
<style scoped>
.mix-transport {display:flex;align-items:center;gap:var(--sp-1)}
.mix-clock {font-size:var(--fs-xs);color:var(--muted);font-variant-numeric:tabular-nums}
</style>
