<script setup>
import { ref, computed, onBeforeUnmount, onDeactivated, watch, onMounted, onActivated } from 'vue';
import { t } from '../core/i18n.js';
import Icon from './Icon.vue';
import CoverWaves from './cover/CoverWaves.vue';
import { timelineSources, playableRegion, localAudioURL, phraseSource } from '../core/cover_timeline.js';
import { takeClock as clock, compareRegion } from '../core/cover_takes.js';
import { monitorGains } from '../core/cover_monitor.js';

const emit = defineEmits(['compare-previous','range','assign','pick','duration','playing']);
const props = defineProps({
  result: { type: Object, required: true }, previous: Object, recording:String, lead:String, backing:String,
  duration:Number, segments:Array, proposals:Array, changed:Array, busy:Boolean, obsolete:Boolean, followPosition:Boolean,
  initial:Number, phrase:Object,
});
const waveformSources = computed(() => timelineSources(props).map(s => ({
  ...s, label: ({out:t('混音'), source:t('原曲'), vocals:t('原始人声'), dry:t('翻唱人声'),
    instrumental:t('伴奏'), previous:t('上次结果')})[s.id],
})));

const sources = computed(() => {
  if (props.followPosition) return waveformSources.value;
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
const selected = ref(sources.value.find(s => s.id === 'out')?.id || sources.value[0]?.id || 'source');
const position = ref(props.initial || 0);
const duration = ref(props.duration || Number(props.result.info?.seconds) || 0);
const playing = ref(false);
const repeat = ref(false);
const problem = ref(false);
const markA = ref(0);
const markB = ref(null);
const marked = computed(() => compareRegion(duration.value, markA.value, markB.value));
const region = computed(() => props.followPosition ? playableRegion(
  sources.value.find(s => s.id === selected.value), marked.value) : marked.value);
function clearRange() { markA.value = 0; markB.value = null; }
function reportRange() { emit('range', {start:markA.value, end:markB.value ?? markA.value}); }
function setStart() {
  markA.value = position.value;
  if (markB.value != null && markB.value - markA.value < .1 - 1e-8) markB.value = null;
  reportRange();
}
function setEnd() {
  markB.value = position.value;
  reportRange();
  repeat.value = true;
  if (playing.value) finish();
  else position.value = region.value.start;
}
const players = new Map();
const monitor = ref(null);
function level(id) {
  const matched = monitor.value;
  return matched && markA.value === matched.start && markB.value === matched.end
    ? (matched.gains[id] ?? 1) : 1;
}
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
      const href = props.followPosition ? localAudioURL(path) : url.href;
      if (!href) { problem.value = true; return; }
      player = new Audio(href);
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
      if (Number.isFinite(player.duration) && (props.followPosition ? !duration.value && id === 'source' : id === 'out')) {
        duration.value = player.duration;
        emit('duration',player.duration);
      }
    };
    const { start, end } = region.value;
    if (position.value < start || (end && position.value >= end)) position.value = start;
    player.volume = level(id);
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
  const old = sources.value.find(s => s.id === selected.value);
  const player = players.get(selected.value);
  if (playing.value && player && props.followPosition) position.value = Math.max(0,player.currentTime - (old?.offset || 0));
  selected.value = id;
  const { start, end } = region.value;
  if (!props.followPosition && (markA.value || markB.value != null)) position.value = start;
  if (position.value < start || end && position.value >= end) position.value = start;
  emit('compare-previous', id === 'previous');
  if (playing.value) play();
}
function seek(event) {
  const src = sources.value.find(s => s.id === selected.value);
  const seconds = Number(event.target.value);
  if (!Number.isFinite(seconds)) return;
  position.value = Math.max(0, Math.min(duration.value || Infinity,seconds));
  if (position.value < region.value.start || position.value > region.value.end) {
    clearRange();
    emit('range',{start:position.value,end:position.value});
  }
  if (src && (position.value < src.start || position.value > src.end)) {
    const original = sources.value.find(row => row.id === 'source');
    if (original) {
      selected.value = original.id;
      emit('compare-previous', false);
      if (playing.value) play();
      return;
    }
    position.value = region.value.start;
  }
  if (playing.value && src && players.has(src.id)) players.get(src.id).currentTime = position.value + (src.offset || 0);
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

const original = computed(() => phraseSource(sources.value,props.phrase,false));
const converted = computed(() => phraseSource(sources.value,props.phrase,true));
const extras = computed(() => !props.phrase ? [] : ['instrumental','out']
  .map(id => sources.value.find(s => s.id === id && s.id !== converted.value?.id &&
    s.start <= props.phrase.start + .01 && s.end >= props.phrase.end - .01)).filter(Boolean));
// On a generated excerpt or a marked phrase, keep a single set of controls
// for its stems. Clearing the marks restores full-song source selection.
const phraseMode = computed(() => !!original.value && !!converted.value && !props.busy &&
  (props.result.info?.preview_start != null ||
   markA.value === props.phrase?.start && markB.value === props.phrase?.end));
const switches = computed(() => {
  if (!phraseMode.value) return sources.value;
  const visible = new Set([original.value.id, converted.value.id, ...extras.value.map(s => s.id)]);
  return sources.value.filter(s => !visible.has(s.id));
});
const canMatch = typeof window.fuBridge?.previewAudioClip === 'function';
const measuring = ref(false);
const matchError = ref(false);
let probe = 0;
function clearMatch() {
  probe++;
  monitor.value = null;
  measuring.value = matchError.value = false;
}
function updateVolumes() {
  for (const [id, player] of players) player.volume = level(id);
}
watch([monitor,markA,markB], () => {
  if (monitor.value && (markA.value !== monitor.value.start || markB.value !== monitor.value.end)) clearMatch();
  updateVolumes();
});
watch(() => JSON.stringify([props.phrase, sources.value.map(s => [s.id,s.path,s.offset])]), clearMatch);
onDeactivated(clearMatch);
onBeforeUnmount(clearMatch);
async function match() {
  if (monitor.value || measuring.value) return clearMatch();
  const range = props.phrase;
  const a = original.value, b = converted.value;
  if (!range || !a || !b || !canMatch) return;
  const token = ++probe;
  measuring.value = true;
  matchError.value = false;
  const gains = await monitorGains([a,b,...extras.value], range, (path, at) =>
    window.fuBridge.previewAudioClip(path, at), () => token === probe);
  if (token !== probe) return;
  measuring.value = false;
  if (!gains?.[a.id] || !gains?.[b.id]) { matchError.value = true; return; }
  // Only monitor the measured interval. Keep the transport at its current
  // song time when the user switches on matching in the middle of a phrase.
  monitor.value = { ...range, gains };
  markA.value = range.start;
  markB.value = range.end;
  if (position.value < range.start || position.value >= range.end) {
    position.value = range.start;
    if (playing.value) play();
  }
}
function audition(track) {
  const range = props.phrase;
  if (!track || !range || props.busy) return;
  if (playing.value && selected.value === track.id && markA.value === range.start && markB.value === range.end) {
    stop();
    return;
  }
  const continuing = playing.value && position.value >= range.start && position.value < range.end;
  if (!continuing) {
    stop();
    position.value = range.start;
  }
  markA.value = range.start;
  markB.value = range.end;
  change(track.id);
  if (!continuing) play();
}
function mark(range) {
  const { start, end } = range;
  clearRange();
  if (end - start >= .1 - 1e-8) {
    markA.value = start;
    markB.value = end;
    repeat.value = true;
  }
  const source = sources.value.find(row => row.id === selected.value);
  if (source && (start < source.start || (source.end && (start >= source.end || end > source.end+.01)))) {
    const full = sources.value.find(row => row.id === 'source' || row.id === 'vocals');
    if (full) {
      selected.value = full.id;
      emit('compare-previous',false);
      if (playing.value) { position.value = start; play(); }
    }
  }
  seek({target:{value:start}});
  emit('range', range);
}
function reset() {
  clearRange();
  repeat.value = false;
  emit('range', {start:position.value, end:position.value});
}
function toggle() { if (playing.value) stop(); else if (sources.value.length) play(); }
function key(e) {
  if (e.code !== 'Space' || e.repeat || e.ctrlKey || e.altKey || e.metaKey || e.defaultPrevented ||
      e.target?.closest?.('input,select,textarea,button,summary,[contenteditable],dialog,[role="dialog"]') ||
      document.querySelector('dialog[open],[aria-modal="true"]') || !sources.value.length) return;
  e.preventDefault();
  toggle();
}
const bind = () => window.addEventListener('keydown', key);
const unbind = () => window.removeEventListener('keydown', key);
onMounted(bind);
onActivated(bind);
onDeactivated(unbind);
onBeforeUnmount(unbind);
watch(() => props.duration, value => { duration.value = value || 0; });
watch(playing, value => emit('playing', value));
watch(() => [props.recording, props.lead, props.backing, props.result?.out, props.previous?.out, props.obsolete], (next, old) => {
  if (next.every((v,i) => v === old[i])) return;
  release();
  problem.value = false;
  if (old[0] !== next[0] || old[1] !== next[1]) {
    clearRange();
    repeat.value = false;
    position.value = props.initial || 0;
  }
  if (next[3] !== old[3] && !props.obsolete) {
    selected.value = sources.value.find(s => s.id === 'out')?.id || 'dry';
    if (props.result?.info?.preview_start != null) position.value = props.result.info.preview_start;
  }
  if (!sources.value.some(s => s.id === selected.value)) selected.value = sources.value[0]?.id || 'source';
  if (position.value < region.value.start || position.value >= region.value.end) position.value = region.value.start;
  emit('compare-previous', selected.value === 'previous');
});
defineExpose({ mark, pause: stop, change });
</script>

<template>
  <section class="comparison">
    <CoverWaves :sources="sources" :duration="duration" :position="position" :selected="selected"
      :segments="segments" :proposals="proposals" :changed="changed" :busy="busy"
      :selected-region="markB != null ? marked : null" @range="mark" @choose="change"
      @seek="seek({target:{value:$event}})"
      @assign="emit('assign',$event)" @pick="emit('pick')" @duration="emit('duration',$event)" />
    <div class="compare-bar">
    <div v-if="switches.length || problem" class="switches" role="group" :aria-label="t('对比试听')">
      <button v-for="row in switches" :key="row.id" class="btn sm" :class="{active:row.id===selected}"
        :aria-pressed="row.id===selected" :title="row.path" @click="change(row.id)">{{row.label}}</button>
      <span v-if="problem" role="alert" class="small">{{ t('无法播放，请检查文件') }}</span>
    </div>
    <div class="ab-row" role="group" v-if="phrase" :aria-label="t('单句对比')" data-no-sfx>
      <button class="btn sm" :disabled="busy || !original" :aria-pressed="playing && selected===original?.id"
        @click="audition(original)"><b>A</b> {{t('原句')}}</button>
      <button class="btn sm" :disabled="busy || !converted" :aria-pressed="playing && selected===converted?.id"
        @click="audition(converted)"><b>B</b> {{t('转换后')}}</button>
      <button v-for="track in phraseMode ? extras : []" :key="track.id" class="btn sm" :disabled="busy"
        :aria-pressed="playing && selected===track.id" @click="audition(track)">{{track.label}}</button>
      <button v-if="canMatch && original && converted" data-cover-match class="btn sm"
        :disabled="busy" :aria-pressed="!!monitor" :aria-busy="measuring" :title="t('仅调整本句试听音量，不影响导出')"
        @click="match">{{measuring?t('测量中'):t('匹配电平')}}</button>
      <small v-if="matchError" role="status">{{t('无法匹配，请换一段有声选区')}}</small>
      <slot name="reference" />
      <span class="muted">{{clock(phrase.start)}} – {{clock(phrase.end)}}</span>
    </div>
    </div>
    <div class="transport">
      <button class="btn primary play" :aria-label="playing?t('暂停'):t('播放')" :disabled="!sources.length" @click="toggle">
        <Icon :name="playing?'pause':'play'" :size="16"/>
      </button>
      <span>{{clock(position)}}</span>
      <input type="range" min="0" :max="duration || 1" step=".01" :value="position" :disabled="!duration"
        :aria-label="t('播放位置')" @input="seek"/>
      <span>{{clock(duration)}}</span>
      <div class="loop">
        <button class="btn sm" :title="t('设置起点')" :disabled="!duration" @click="setStart">A</button>
        <button class="btn sm" :title="t('设置终点')" :disabled="position - markA < .1 - 1e-8" @click="setEnd">B</button>
        <button class="btn sm" :aria-pressed="repeat" :class="{active:repeat}" :disabled="!sources.length"
          @click="repeat = !repeat">{{t('循环')}}</button>
        <button class="btn sm ghost" :aria-label="t('清除选区')" :title="t('清除选区')" :disabled="!markA && markB==null" @click="reset">
          <Icon name="close" :size="13"/>
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.comparison { display:flex; flex-direction:column; gap:var(--sp-2); flex:1; min-width:0; min-height:315px; }
.compare-bar,.switches,.transport,.loop,.ab-row { display:flex; flex-wrap:wrap; align-items:center; gap:var(--sp-1); }
.transport { font-size:var(--fs-sm); font-variant-numeric:tabular-nums; gap:var(--sp-2); border-top:1px solid var(--hairline); padding-top:var(--sp-2); }
.transport input { flex:1; min-width:48px; accent-color:var(--accent); }
.transport .play { width:34px; height:34px; padding:0; border-radius:50%; }
.ab-row { flex:1 1 auto; font-size:var(--fs-sm); font-variant-numeric:tabular-nums; }
.ab-row span { margin-left:auto; }
.ab-row .btn[aria-pressed=true] { background:var(--accent-dim); color:var(--accent); }
.switches .btn,.loop .btn,.ab-row .btn { padding:4px 8px; font-size:var(--fs-sm); }
.btn.active { background:var(--accent-dim); color:var(--accent); border-color:transparent; }
.switches [role=alert] { color:var(--danger); }
.loop { margin-left:auto; }
@container cover (max-width:795px) {
  .ab-row span { display:none; }
  .transport { gap:var(--sp-1); }
  .loop .btn,.ab-row .btn,.switches .btn { padding-inline:var(--sp-1); }
}
@media (max-height:760px) {
  .comparison { gap:var(--sp-1); min-height:238px; }
  .transport { padding-top:var(--sp-1); }
  .transport .play { width:30px; height:30px; }
}
</style>
