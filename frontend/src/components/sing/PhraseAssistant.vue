<script setup>
import { ref, computed, reactive, onBeforeUnmount, onDeactivated, watch } from 'vue';
import { useSingerStore } from '../../stores/singer';
import { t } from '../../core/i18n.js';
import { previewLevel } from '../../core/singer_quality.js';
import { phraseClock, proposePhrases, applyPhrases, patchedTrack, previewNotes } from '../../core/phrase_assist.js';

const store = useSingerStore();
const dialog = ref(null);
const opened = ref(false);
const scope = ref('track');
const page = ref(0);
const skipped = reactive(new Set());
const voice = ref(false);
const anchorIndex = ref(0);
const options = reactive({ slide: false, slideMs: 100, join: true, gapMs: 65, trim: true, overlapMs: 30, vibrato: true, minMs: 650, depth: 30, hz: 5.5 });
const changes = computed(() => {
  if (!opened.value) return [];
  const selected = new Set(store.selectedNotes);
  const tracks = scope.value === 'track' ? [store.activeTrack].filter(Boolean) : store.tracks;
  return proposePhrases(tracks, note => scope.value === 'track' || selected.has(note),
    phraseClock(store.bpm, store.tempoMap), { ...options, clips: store.automationClips });
});
const count = 8;
const visible = computed(() => changes.value.slice(page.value * count, (page.value + 1) * count));
const anchor = computed(() => visible.value[anchorIndex.value] || visible.value[0]);
const chosen = computed(() => changes.value.filter(c => !skipped.has(c.note)));
function togglePhrase() {
  const start = anchor.value;
  if (!start) return;
  const group = changes.value.filter(c => c.track === start.track && c.phrase === start.phrase);
  const remove = group.some(c => !skipped.has(c.note));
  for (const c of group) {
    if (remove) skipped.add(c.note);
    else skipped.delete(c.note);
  }
}
const previewing = ref('');
const problem = ref('');
let context;
function stop() {
  const old = context;
  context = null;
  previewing.value = '';
  if (old && old.state !== 'closed') void old.close();
}
function open() {
  scope.value = store.selectedNotes.length ? 'selection' : 'track';
  skipped.clear();
  opened.value = true;
  problem.value = '';
  voice.value = false;
  dialog.value.showModal();
}
function close() {
  stop();
  opened.value = false;
  dialog.value?.close();
}
watch(changes, () => { page.value = 0; stop(); }, { flush: 'pre' });
watch(page, () => { anchorIndex.value = 0; stop(); });
watch([chosen, voice, anchor], () => { stop(); problem.value = ''; });
watch(scope, () => skipped.clear());
onBeforeUnmount(stop);
onDeactivated(close);

// Keep audition isolated from the main transport and all project render caches.
async function listen(after) {
  stop();
  problem.value = '';
  const focus = anchor.value;
  if (!focus) return;
  let ctx;
  try {
    ctx = context = new AudioContext();
    previewing.value = after ? 'after' : 'before';
    await ctx.resume();
    if (ctx !== context) return;
    const clock = phraseClock(store.bpm, store.tempoMap);
    const notes = previewNotes(focus.track.notes, focus.note.startBeat, clock);
    if (voice.value) {
      const tr = patchedTrack(focus.track, after ? chosen.value : [], notes);
      const bytes = await store.auditionPhrase(tr, focus.note.startBeat, 8, true);
      if (ctx !== context) return;
      const level = store.levelAuditions ? previewLevel(bytes) : 1;
      const buffer = await ctx.decodeAudioData(bytes.buffer);
      if (ctx !== context) return;
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      const gain = ctx.createGain();
      gain.gain.value = level;
      source.connect(gain);
      gain.connect(ctx.destination);
      source.onended = () => { if (context === ctx) stop(); };
      source.start();
      return;
    }
    const lookup = new Map(chosen.value.map(c => [c.note, c]));
    const start = ctx.currentTime + 0.04;
    let last = null, end = 0;
    for (const n of notes) {
      const offset = clock(n.startBeat) - focus.fromSec;
      if (offset < 0 || offset >= 8) continue;
      const change = after ? lookup.get(n) : null;
      const note = change ? { ...n, ...change.patch } : n;
      const duration = Math.min(8 - offset, clock(note.startBeat + note.durBeat) - clock(note.startBeat));
      if (!(duration > 0)) continue;
      const at = start + offset, until = at + duration;
      const osc = ctx.createOscillator(), level = ctx.createGain();
      osc.frequency.value = 440 * Math.pow(2, (note.pitch - 69) / 12);
      const fade = Math.min(0.012, duration / 3);
      level.gain.setValueAtTime(0, at).linearRampToValueAtTime(0.085, at + fade)
        .setValueAtTime(0.085, until - fade).linearRampToValueAtTime(0, until);
      for (const point of change?.slide || []) {
        osc.detune.linearRampToValueAtTime(point.cents, start + clock(point.beat) - focus.fromSec);
      }
      if (note.vibrato) {
        const lfo = ctx.createOscillator(), depth = ctx.createGain();
        lfo.frequency.value = note.vibFreq ?? 5.5;
        depth.gain.value = note.vibDepth ?? 30;
        lfo.connect(depth).connect(osc.detune);
        lfo.start(at); lfo.stop(until);
      }
      osc.connect(level).connect(ctx.destination);
      osc.start(at); osc.stop(until);
      if (until > end) { end = until; last = osc; }
    }
    if (last) last.onended = () => { if (context === ctx) stop(); };
    else stop();
  } catch (e) {
    if (ctx && context !== ctx) return;
    stop();
    problem.value = e?.message || t('试听失败');
  }
}
function apply() {
  const batch = chosen.value;
  stop();
  if (applyPhrases(store, batch)) close();
}
</script>
<template>
  <button class="btn" :disabled="!store.activeTrack?.notes?.length" @click="open">{{ t('乐句助手') }}</button>
  <Teleport to="body">
    <dialog ref="dialog" class="phrase-dialog" @cancel.prevent="close" @keydown.stop :aria-label="t('乐句助手')">
      <header><strong>{{ t('乐句助手') }}</strong>
        <select class="select-input" v-model="scope" :aria-label="t('处理范围')">
          <option value="selection" :disabled="!store.selectedNotes.length">{{ t('选中音符') }}</option>
          <option value="track">{{ t('当前轨道') }}</option>
        </select>
        <button class="btn sm" @click="close">{{ t('取消') }}</button>
      </header>
      <div class="options">
        <label><span><input type="checkbox" v-model="options.join" /> {{ t('连接短间隙') }}</span>
          <input type="range" min="5" max="200" step="5" v-model.number="options.gapMs" :disabled="!options.join" />
          {{ options.gapMs }} ms</label>
        <label><span><input type="checkbox" v-model="options.trim" /> {{ t('修剪轻微重叠') }}</span>
          <input type="range" min="5" max="100" step="5" v-model.number="options.overlapMs" :disabled="!options.trim" />
          {{ options.overlapMs }} ms</label>
        <label><span><input type="checkbox" v-model="options.slide" /> {{ t('连音滑音') }}</span>
          <input type="range" min="50" max="250" step="10" v-model.number="options.slideMs" :disabled="!options.slide" />
          {{ options.slideMs }} ms</label>
        <small v-if="options.slide" class="muted">{{ t('只在平直音高处添加滑音，跳过手绘曲线和含音高自动化片段的轨道。') }}</small>
        <label><span><input type="checkbox" v-model="options.vibrato" /> {{ t('长音添加颤音') }}</span>
          <input type="range" min="250" max="2000" step="50" v-model.number="options.minMs" :disabled="!options.vibrato" />
          ≥ {{ options.minMs }} ms</label>
        <label v-if="options.vibrato">{{ t('颤音深度') }}<input type="range" min="1" max="100" v-model.number="options.depth" />{{ options.depth }}</label>
        <label v-if="options.vibrato">{{ t('颤音频率') }}<input type="range" min="3" max="9" step="0.1" v-model.number="options.hz" />{{ options.hz }} Hz</label>
      </div>
      <section class="diff" aria-live="polite">
        <p v-if="!changes.length">{{ t('此范围内没有符合条件的音符') }}</p>
        <div v-for="(item, i) in visible" :key="i" :class="{ active: anchor === item, skipped: skipped.has(item.note) }">
          <input type="checkbox" :checked="!skipped.has(item.note)" :aria-label="t('采用此修改') + ' ' + item.fromSec.toFixed(2)"
            @change="$event.target.checked ? skipped.delete(item.note) : skipped.add(item.note)" />
          <button class="btn sm ghost" :aria-pressed="anchor === item" @click="anchorIndex = i">
            {{ item.track.name }} · {{ t('乐句') }} {{ item.phrase }}
          </button>
          <span>{{ item.note.lyric || '♪' }} · {{ item.fromSec.toFixed(2) }} s</span>
          <span>{{ Math.round(item.originalMs) }} → {{ Math.round(item.finalMs) }} ms</span>
          <b>{{ item.patch.vibrato ? t('颤音') : '' }} {{ item.slide.length ? t('滑音') : '' }}</b>
        </div>
      </section>
      <footer v-if="changes.length">
        <button class="btn sm" :disabled="!page" @click="page--">{{ t('上一页') }}</button>
        {{ page + 1 }} / {{ Math.ceil(changes.length / count) }}
        <button class="btn sm" :disabled="(page + 1) * count >= changes.length" @click="page++">{{ t('下一页') }}</button>
        <button class="btn sm" @click="togglePhrase">{{ t('切换整句选择') }}</button>
        <button class="btn primary" :disabled="!chosen.length || store.busy" @click="apply">{{ t('应用所选修改') }} · {{ chosen.length }}</button>
      </footer>
      <p class="muted">{{ t('从选中位置听到本句结束，最长 8 秒。参考音演示时值、滑音与颤音。') }}</p>
      <label class="small"><input type="checkbox" v-model="voice" :disabled="!anchor?.track.singer && !voice" />
        {{ t('使用绑定声库合成试听') }} · {{ anchor?.track.singerName || anchor?.track.engine || '—' }}
      </label>
      <footer>
        <button v-for="id in ['before','after']" :key="id" class="btn sm" :disabled="!changes.length || (voice && (!anchor?.track.singer || store.busy))"
          :class="{ primary: previewing === id }" @click="previewing === id ? stop() : listen(id === 'after')">
          {{ previewing === id ? t('停止') : id === 'after' ? t('试听修改后') : t('试听修改前') }}
        </button>
        <span v-if="store.busy && voice" role="status">{{ t('正在合成试听片段') }}</span>
        <span v-if="problem" role="alert">{{ problem }}</span>
      </footer>
    </dialog>
  </Teleport>
</template>
<style scoped>
.phrase-dialog { background: var(--surface); color: var(--ink); border: 1px solid var(--hairline); border-radius: var(--r-lg); width: min(760px, 92vw); max-height: 88vh; padding: 20px; overflow: auto; font-variant-numeric: tabular-nums; }
.phrase-dialog::backdrop { background: rgb(0 0 0 / 40%); }
header, footer { display: flex; align-items: center; flex-wrap: wrap; gap: var(--sp-3); }
strong, footer .primary:not(.sm) { margin-inline-start: auto; }
header strong { margin: 0 auto 0 0; }
.options { display: grid; gap: var(--sp-2); padding: 16px 0; }
.options label { display: grid; grid-template-columns: minmax(120px, 1fr) minmax(70px, 2fr) 88px; align-items: center; gap: var(--sp-3); }
.options input[type=range] { width: 100%; }
.diff { margin-bottom: 14px; }
.diff .active { background: color-mix(in srgb, var(--accent) 10%, transparent); }
.diff .skipped { opacity: .6; }
.diff button { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.diff div { align-items: center; display: grid; grid-template-columns: auto minmax(0,1.3fr) 1fr 1.25fr .7fr; gap: var(--sp-3); border-top: 1px solid var(--hairline); padding: 6px 0; }
.diff span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.diff b { color: var(--accent); }
p, .diff, .options { font-size: var(--fs-sm); }
@media (max-width: 620px) {
  .diff div { grid-template-columns: auto minmax(0,1fr) minmax(0,1fr); gap: var(--sp-1); }
  .diff div span:nth-of-type(2) { grid-column: 2; }
  .options label { grid-template-columns: 1fr auto; }
  .options input[type=range] { grid-row: 2; grid-column: 1 / -1; }
}
</style>
