<script setup>
import { ref, computed, onBeforeUnmount, onDeactivated } from 'vue';
import { t } from '../core/i18n.js';
import Icon from './Icon.vue';
import { takeClock as clock, compareRegion } from '../core/cover_takes.js';

const emit = defineEmits(['compare-previous']);
const props = defineProps({ result: { type: Object, required: true }, previous: Object });
const sources = computed(() => {
  const r = props.result;
  return [
    { id: 'out', label: t('翻唱结果'), path: r.out },
    { id: 'source', label: t('原曲'), path: r.source, offset: r.info?.preview_start || 0 },
    { id: 'vocals', label: t('原始人声'), path: r.vocals },
    { id: 'dry', label: t('干声'), path: r.dry !== r.out && r.dry },
    { id: 'instrumental', label: t('伴奏'), path: r.instrumental },
    { id: 'previous', label: t('上次结果'), path: props.previous?.out },
  ].filter(s => s.path);
});
const selected = ref('out');
const position = ref(0);
const duration = ref(Number(props.result.info?.seconds) || 0);
const playing = ref(false);
const repeat = ref(false);
const problem = ref(false);
const markA = ref(0);
const markB = ref(null);
const region = computed(() => compareRegion(duration.value, markA.value, markB.value));
function clearRange() { markA.value = 0; markB.value = null; }
function setStart() {
  markA.value = position.value;
  if (markB.value != null && markB.value - markA.value < .1 - 1e-8) markB.value = null;
}
function setEnd() {
  markB.value = position.value;
  repeat.value = true;
  if (playing.value) finish();
  else position.value = region.value.start;
}
const players = new Map();
let frame = 0;
let revision = 0;
function stop() {
  ++revision;
  playing.value = false;
  cancelAnimationFrame(frame);
  for (const player of players.values()) player.pause();
}
function finish() {
  stop();
  position.value = region.value.start;
  if (repeat.value) play();
}
function tick(player, offset, token) {
  if (revision !== token) return;
  position.value = Math.max(0, player.currentTime - offset);
  if (region.value.end && position.value >= region.value.end) { finish(); return; }
  frame = requestAnimationFrame(() => tick(player, offset, token));
}
async function play() {
  stop();
  const token = revision;
  const source = sources.value.find(s => s.id === selected.value);
  if (!source) { problem.value = true; return; }
  const { id, path, offset = 0 } = source;
  problem.value = false;
  try {
    let player = players.get(id);
    if (!player) {
      // Electron 加载本地文件，分段编码以保留文件名中的 #、% 和问号。
      const parts = path.replaceAll('\\', '/').split('/');
      const url = new URL('file:///');
      url.pathname = parts.map((p, i) => i === 0 && /^[A-Za-z]:$/.test(p) ? p : encodeURIComponent(p)).join('/');
      player = new Audio(url.href);
      players.set(id, player);
    }
    player.onended = () => {
      if (token !== revision) return;
      // A shorter alternate file must not spin indefinitely past its end.
      if (player.currentTime <= offset + region.value.start) { stop(); problem.value = true; return; }
      finish();
    };
    player.onerror = () => { if (token === revision) { stop(); problem.value = true; } };
    player.onloadedmetadata = () => {
      if (id === 'out' && Number.isFinite(player.duration)) duration.value = player.duration;
    };
    const { start, end } = region.value;
    if (position.value < start || (end && position.value >= end)) position.value = start;
    player.currentTime = position.value + offset;
    playing.value = true;
    await player.play();
    if (token === revision) tick(player, offset, token);
  } catch (error) {
    if (revision === token) { stop(); problem.value = true; }
  }
}
function change(id) {
  problem.value = false;
  selected.value = id;
  // With a marked phrase, audition every source from the same downbeat.
  if (markA.value || markB.value != null) position.value = region.value.start;
  emit('compare-previous', id === 'previous');
  if (playing.value) play();
}
function seek(event) {
  const src = sources.value.find(s => s.id === selected.value);
  position.value = Number(event.target.value);
  if (position.value < region.value.start || position.value > region.value.end) clearRange();
  if (playing.value && src) players.get(src.id).currentTime = position.value + (src.offset || 0);
}
function release() {
  stop();
  for (const player of players.values()) {
    player.onended = player.onloadedmetadata = player.onerror = null;
    player.removeAttribute('src');
    player.load();
  }
  players.clear();
}
onBeforeUnmount(release);
onDeactivated(release);
</script>

<template>
  <section class="comparison" :aria-label="t('同步对比试听')">
    <div class="switches choice-row" role="group" :aria-label="t('试听音源')">
      <span class="small muted">{{ t('试听音源') }}</span>
      <button v-for="s in sources" :key="s.id" class="btn sm"
        :aria-pressed="selected === s.id" @click="change(s.id)">{{ s.label }}</button>
      <span v-if="result.info?.preview_start != null" class="muted small">{{ t('起点') }} {{ clock(result.info.preview_start) }}</span>
    </div>
    <div class="transport">
      <button class="btn sm" @click="playing ? stop() : play()"><Icon :name="playing ? 'pause' : 'play'" :size="12" />{{ playing ? t('暂停') : t('试听') }}</button>
      <span>{{ clock(position) }}</span>
      <input type="range" :aria-label="t('试听位置')" :value="position" min="0" :max="duration" step="0.01" @input="seek" />
      <span>{{ clock(duration) }}</span>
      <label><input type="checkbox" v-model="repeat" /> {{ t('循环') }}</label>
    </div>
    <div class="transport" v-if="duration >= .1">
      <button class="btn sm" :disabled="duration - position < .1 - 1e-8" :title="t('把当前播放位置设为循环起点 A')" @click="setStart">A · {{ clock(region.start) }}</button>
      <button class="btn sm" :disabled="position - region.start < .1 - 1e-8" :title="t('把当前播放位置设为循环终点 B')" @click="setEnd">B · {{ clock(region.end) }}</button>
      <button class="btn sm" :disabled="!markA && markB == null" @click="clearRange">{{ t('清除循环区间') }}</button>
    </div>
    <span v-if="problem" role="alert">{{ t('无法读取音频文件') }}</span>
  </section>
</template>

<style scoped>
.comparison { padding: 8px 0; font-variant-numeric: tabular-nums; }
.transport { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; }
.transport label { display: inline-flex; align-items: center; gap: var(--sp-1); }
.transport { margin-top: var(--sp-3); font-size: var(--fs-sm); }
.transport input[type=range] { min-width: 80px; flex: 1; }
</style>
