<script setup>
import { computed, ref, watch } from 'vue';
import { useAppStore } from '../stores/app';
import { useSingerStore } from '../stores/singer';
import { t } from '../core/i18n.js';
import { protectWrite } from '../core/updateGuard';
import { encodeMidi, midiSongOptions } from '../core/midi.js';
import { copyVocalSelection, rangeNotes, setWorkbenchRange, workbenchRange } from '../core/workbench_range.js';

const props = defineProps({ lyrics: Boolean, melody: Number, lyricTrack: Number });
const emit = defineEmits(['update:melody', 'update:lyricTrack', 'loop']);
const app = useAppStore();
const singer = useSingerStore();
const song = computed(() => app.currentSong?.song);
const range = computed(() => workbenchRange(song.value, app.practice));
const tracks = computed(() => song.value?.tracks || []);
const target = computed(() => tracks.value[props.melody]);
const selected = computed(() => rangeNotes(target.value, range.value));
const linked = computed(() => !!song.value && singer.studio?.song === song.value);
const saving = ref(false);

watch([song, range, () => tracks.value.length], ([s, r]) => {
  if (!s) return;
  const index = tracks.value.indexOf(r?.track);
  const audible = tr => !tr.isDrum && tr.notes?.some(n => !n.muted && n.vel !== 0 &&
    (!r || n.start < r.to && n.end > r.from));
  const ti = index >= 0 ? index : target.value && audible(target.value)
    ? props.melody : tracks.value.findIndex(audible);
  const resolved = Math.max(0, ti);
  emit('update:melody', resolved);
  const hasLyrics = tr => tr?.events?.some(e => e.type === 'lyric');
  if (hasLyrics(tracks.value[resolved]) || !hasLyrics(tracks.value[props.lyricTrack])) {
    const first = tracks.value.findIndex(hasLyrics);
    emit('update:lyricTrack', hasLyrics(tracks.value[resolved]) || first < 0 ? resolved : first);
  }
}, { immediate: true });

function loop() {
  if (!props.lyrics) return emit('loop');
  const r = range.value;
  if (!r || !app.setPracticeLoop(r.from, r.to)) return app.toast(t('练习区间至少需要 0.1 秒'), 'warn');
  if (!app.playing) void app.togglePlay();
}
function clear() {
  if (app.practice) app.clearPracticeLoop();
  setWorkbenchRange(song.value, null);
}
function edit() {
  const r = range.value;
  if (r) {
    window.__fufumidiArrangeFocus = {
      song: song.value, trackIndex: props.melody, fromTick: r.from, toTick: r.to,
      notes: selected.value,
    };
  }
  app.setView('edit');
}
function transfer() {
  if (!copyVocalSelection(singer, song.value, target.value, tracks.value[props.lyricTrack], range.value))
    return app.toast(t('请选择含旋律的音轨或区间'), 'warn');
  app.setView('singer');
}
async function save() {
  if (!song.value || saving.value || singer.busy) return;
  saving.value = true;
  try {
    await protectWrite(async () => {
      const s = song.value;
      if (linked.value) {
        const error = await singer.saveProject(false);
        if (error !== null) app.toast(error || t('工程已保存：') + singer.projectPath.split(/[\\/]/).pop(), error ? 'warn' : 'ok');
        return;
      }
      const bridge = window.fuBridge;
      if (!bridge?.saveBinary) return app.toast(t('请使用桌面版 FuFumidi'), 'warn');
      const name = String(s.name || 'song').replace(/\.midi?$/i, '') + '.mid';
      const data = encodeMidi(s.tracks, midiSongOptions(s));
      const meta = app.currentSong?.meta;
      const reply = await bridge.saveBinary({ name, data, saveCopy: true, sourcePath: meta?.path || meta?.fp || '' });
      if (!reply?.canceled) app.toast(reply?.ok ? t('已导出 MIDI') : reply?.error || t('保存失败'), reply?.ok ? 'ok' : 'warn');
    });
  } catch (err) {
    app.toast(err.message || t('保存失败'), 'warn');
  } finally { saving.value = false; }
}
</script>

<template>
  <div v-if="song" class="wb-range" :class="{inline:lyrics}" data-guide="workbench-range">
    <label>{{ t('旋律轨') }}
      <select class="select-input" :value="melody" @change="emit('update:melody', Number($event.target.value))">
        <option v-for="(tr, i) in tracks" :key="tr.uid || i" :value="i">{{ i + 1 }} · {{ tr.name || t('音轨') }}</option>
      </select>
    </label>
    <label>{{ t('歌词轨') }}
      <select class="select-input" :value="lyricTrack" @change="emit('update:lyricTrack', Number($event.target.value))">
        <option v-for="(tr, i) in tracks" :key="tr.uid || i" :value="i">{{ i + 1 }} · {{ tr.name || t('音轨') }}</option>
      </select>
    </label>
    <template v-if="range">
      <span class="muted">{{ song.baseSec(range.from).toFixed(2) }}–{{ song.baseSec(range.to).toFixed(2) }} s · {{ selected.length }}{{ t(' 个音符') }}</span>
      <button class="btn sm" @click="loop">{{ t('循环选区') }}</button>
      <button v-if="app.practice" class="btn sm" @click="app.clearPracticeLoop()">{{ t('结束练习循环') }}</button>
      <button class="btn sm ghost" @click="clear">{{ t('清除选区') }}</button>
    </template>
    <button class="btn sm" @click="app.setView(lyrics ? 'analyze' : 'lyrics')">{{ lyrics ? t('分析') : t('歌词') }}</button>
    <button v-if="!lyrics" class="btn sm" @click="edit">{{ t('发送到编辑页') }}</button>
    <button v-if="!lyrics" class="btn sm" @click="transfer" :disabled="singer.busy || target?.isDrum || !selected.length || (!!singer.studio && !linked)"
      :title="singer.studio && !linked ? t('请先在编辑页将当前曲目关联到工程。') : t('按原时间复制到新声部，和弦取最高音，重叠处缩短前音。')">
      {{ range ? t('选区送调教') : t('整轨送调教') }}
    </button>
    <button class="btn sm primary" @click="save" :disabled="saving || singer.busy">
      {{ linked ? t('保存工程') : t('另存 MIDI 副本') }}
    </button>
  </div>
</template>

<style scoped>
.wb-range { display: flex; flex-wrap: wrap; gap: var(--sp-2); align-items: center; padding: var(--sp-2); margin-bottom: var(--sp-2); border: 1px solid var(--hairline); border-radius: var(--r-md); background: var(--surface-soft); font-size: var(--fs-sm); flex: none; }
.wb-range.inline { margin:0; background:none; border:0; padding:0; flex-wrap:nowrap; overflow-x:auto; scrollbar-width:thin; }
.wb-range.inline > * { flex:none; white-space:nowrap; }
.wb-range.inline label { font-size:var(--fs-xs); }
.wb-range.inline select { max-width:15ch; padding-block:3px; }
.wb-range.inline > :last-child { margin-left:auto; }
.wb-range label { display: inline-flex; gap: var(--sp-1); align-items: center; color: var(--steel); }
.wb-range select { width: auto; max-width: 18ch; }
</style>
