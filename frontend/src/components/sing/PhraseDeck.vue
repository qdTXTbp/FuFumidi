<script setup>
import { computed, watch, onBeforeUnmount, onDeactivated, ref, shallowRef } from 'vue';
import { t } from '../../core/i18n.js';
import { useSingerStore } from '../../stores/singer';
import { useAppStore } from '../../stores/app';
import { phraseClock } from '../../core/tempo_clock.js';
import { vocalPhrases } from '../../core/vocal_edition.js';
import Icon from '../Icon.vue';

const props = defineProps({ playing: Boolean, visible: Boolean });
const emit = defineEmits(['jump', 'before-play']);
const store = useSingerStore();
const app = useAppStore();
const track = computed(() => store.activeTrack);
const clock = computed(() => phraseClock(Number(store.bpm) || 120, store.tempoMap || []));
const phrases = computed(() => track.value?.kind === 'voice'
  ? vocalPhrases(track.value.notes, track.value.partStarts, clock.value) : []);
const index = computed(() => Math.max(0, phrases.value.findIndex(p => p.notes.some(n => n.id === store.selectedId))));
const phrase = computed(() => phrases.value[index.value]);
const anchor = computed(() => phrase.value && track.value.id + '/' + phrase.value.notes[0].id);
const text = computed(() => phrase.value?.notes.map(n => n.lyric || '·').join(' ') || '');
const signature = computed(() => {
  const v = track.value;
  if (!v || !phrase.value) return '';
  return JSON.stringify([v.id, v.singer, v.engine, v.language, v.resampler, v.depth, v.steps, phrase.value.notes,
    v.pitchCurve, v.curves, store.renderEnv, store.tempoMap, store.bpm, store.device, store.sampleNote,
    store.automationClips.filter(c => c.trackId === v.id)]);
});
const pending = ref(false);
const error = ref('');
const loop = ref(false);
const current = shallowRef(null);
const previous = shallowRef(null);
const fresh = computed(() => current.value && current.value.key === signature.value);
const alternative = computed(() => fresh.value ? previous.value : current.value);
const status = computed(() => error.value ? t('失败') : pending.value ? t('合成中')
  : fresh.value ? t('可试听') : track.value?.singer ? t('待重算') : t('未选歌手'));
const audition = ref('');
let player, url, ticket = 0;
function stop() {
  ticket++;
  pending.value = false;
  if (player) { player.pause(); player.onended = player.onerror = null; player = null; }
  if (url) URL.revokeObjectURL(url);
  url = audition.value = '';
}
defineExpose({ stop, play });
function fail(err) {
  stop();
  error.value = err?.message || t('试听失败');
  app.toast(error.value, 'warn');
}
watch(loop, value => { if (player) player.loop = value; });
watch(signature, () => { stop(); error.value = ''; });
watch(anchor, () => { current.value = previous.value = null; });
watch(() => props.visible, visible => { if (!visible) stop(); });
watch(() => props.playing, value => { if (value) stop(); });
onDeactivated(stop);
onBeforeUnmount(stop);

async function play(prior = false) {
  const side = prior ? 'A' : 'B';
  const same = audition.value === side;
  stop();
  if (same || !phrase.value || !track.value?.singer || store.busy) return;
  emit('before-play');
  const request = ticket;
  error.value = '';
  try {
    if (!prior && !fresh.value) {
      pending.value = true;
      const key = signature.value;
      const { start, end, notes } = phrase.value;
      const bytes = await store.auditionPhrase({ ...track.value, notes }, start, clock.value(end) - clock.value(start) + .01);
      if (ticket !== request || key !== signature.value) return;
      previous.value = current.value;
      current.value = { key, blob: new Blob([bytes], { type: 'audio/wav' }) };
    }
    const clip = prior ? alternative.value : current.value;
    if (!clip) return;
    url = URL.createObjectURL(clip.blob);
    player = new Audio(url);
    player.loop = loop.value;
    player.onended = stop;
    player.onerror = fail;
    audition.value = side;
    await player.play();
  } catch (e) {
    if (request === ticket) fail(e);
  } finally {
    if (request === ticket) pending.value = false;
  }
}

function jump(i) {
  const item = phrases.value[i];
  if (!item) return;
  store.select(item.notes[0].id);
  emit('jump', item.start, item.notes[0].pitch, clock.value(item.start) * 1000);
}
</script>

<template>
  <div v-if="phrase" class="phrases" data-guide="vocal-phrase">
    <button type="button" class="ib" :aria-label="t('上一句')" :disabled="!index" @click="jump(index-1)">‹</button>
    <select :value="index" class="phrase-choice" :aria-label="t('乐句')" @change="jump(Number($event.target.value))">
      <option v-for="(p,i) in phrases" :key="p.notes[0].id" :value="i">{{ t('乐句') }} {{ i+1 }}/{{ phrases.length }} · {{ p.notes.slice(0,6).map(n => n.lyric || '·').join('') }}</option>
    </select>
    <button type="button" class="ib" :aria-label="t('下一句')" :disabled="index+1 >= phrases.length" @click="jump(index+1)">›</button>
    <span class="words" :title="text">{{ text }}</span>
    <span class="state" role="status" :class="{ bad: !!error, ready: fresh }" :title="error">{{ status }}</span>
    <button type="button" class="btn sm ghost" :aria-pressed="loop" :class="{ on: loop }" @click="loop = !loop">
      <Icon name="loop" :size="13"/> {{ t('循环本句') }}
    </button>
    <button v-if="alternative" type="button" class="btn sm" :disabled="store.busy" @click="play(true)">{{ audition === 'A' ? t('停止') : t('上一版') }}</button>
    <button type="button" class="btn sm primary" :disabled="!track.singer || store.busy" @click="play(false)">
      <Icon :name="audition === 'B' ? 'stop' : 'play'" :size="13" /> {{ audition === 'B' ? t('停止') : t('试听本句') }}
    </button>
  </div>
</template>

<style scoped>
.phrases { flex:none;display:flex;align-items:center;gap:var(--sp-1);padding:6px 10px;min-width:0;overflow:auto;background:var(--surface);border-bottom:1px solid var(--hairline);font-size:var(--fs-sm); }
.phrases > * { flex:none;white-space:nowrap; }
.phrase-choice { color:var(--ink);background:var(--surface);border:1px solid var(--hairline);border-radius:var(--r-md);max-width:150px;padding:4px;font-size:inherit; }
.phrases .words { min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;padding-inline:var(--sp-2);color:var(--ink); }
.ib { font-size:var(--fs-xl);line-height:1; }
.state { color:var(--text2);font-size:var(--fs-xs);padding-right:var(--sp-2); }
.state.ready { color:var(--accent); }
.state.bad { color:var(--brand-coral); }
.btn.on { color:var(--accent);border-color:var(--accent); }
</style>
