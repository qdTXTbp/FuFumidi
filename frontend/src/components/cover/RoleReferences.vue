<script setup>
// Listening references are local per-role bookmarks. RVC only receives the
// song vocals and an imported model. Reference audio never trains a model.
import { computed, onBeforeUnmount, onDeactivated, ref, watch } from 'vue';
import { localAudioURL } from '../../core/cover_timeline.js';
import { referencesFrom, referenceId, referenceLimit } from '../../core/cover_references.js';
import { takeClock } from '../../core/cover_takes.js';
import { t } from '../../core/i18n.js';
import Icon from '../Icon.vue';

const props = defineProps({singerId:String,busy:Boolean,clip:Object});
const emit = defineEmits(['listen']);
const key = computed(() => 'fufumidi_cover_refs_v1:' + props.singerId);
const items = ref([]);
const active = ref('');
const selected = computed(() => items.value.find(item => referenceId(item)===active.value));
const warning = ref('');
const picking = ref(false);
const full = computed(() => props.busy || picking.value || items.value.length >= referenceLimit);
const playing = ref('');
let player;
let token = 0;
let pickRequest = 0;
let frame = 0;
function stop() {
  ++token;
  cancelAnimationFrame(frame);
  if (player) {
    player.pause();
    player.onended = player.onerror = player.ontimeupdate = null;
    player.removeAttribute('src');
    player.load();
    player = null;
  }
  playing.value = '';
}
function leaveRole() {
  ++pickRequest;
  picking.value = false;
  stop();
}
watch(key, value => {
  leaveRole();
  warning.value = '';
  let saved;
  try { saved = JSON.parse(localStorage.getItem(value) || '[]'); }
  catch { warning.value = t('读取文件失败'); }
  const state = referencesFrom(saved);
  items.value = state.items;
  active.value = state.active;
}, {immediate:true,flush:'sync'});
function save() {
  try { localStorage.setItem(key.value,JSON.stringify({items:items.value,active:active.value})); }
  catch { warning.value = t('保存失败'); }
}
function select(row) {
  if (playing.value && playing.value !== referenceId(row)) stop();
  active.value = referenceId(row);
  warning.value = '';
  save();
}
function bind(record) {
  if (full.value || !record) return;
  const file = record.path.replaceAll('\\','/').split('/').pop().replace(/\.[^.]+$/,'');
  const [row] = referencesFrom([{label:file,...record}]).items;
  if (!row) return;
  if (!items.value.some(item => referenceId(item)===referenceId(row))) items.value.unshift(row);
  select(row);
}
async function choose() {
  if (full.value) return;
  picking.value = true;
  const request = ++pickRequest;
  let r;
  try { r = await window.fuBridge.coverPickAudio(); }
  catch { if (request === pickRequest) warning.value = t('读取文件失败'); }
  finally { if (request === pickRequest) picking.value = false; }
  if (request === pickRequest && r?.ok && localAudioURL(r.path)) bind({path:r.path});
}
async function listen(item = selected.value) {
  if (!item || props.busy) return;
  const wasPlaying = playing.value === referenceId(item);
  stop();
  if (wasPlaying) return;
  const id = token;
  warning.value = '';
  emit('listen');
  const onError = () => {
    if (id !== token) return;
    warning.value = t('无法播放，请检查文件');
    stop();
  };
  try {
    player = new Audio(localAudioURL(item.path));
    player.onended = () => { if (token === id) stop(); };
    player.onerror = onError;
    playing.value = referenceId(item);
    if (item.end != null) {
      player.currentTime = item.start;
      // Also check timeupdate when rAF is throttled in the background.
      player.ontimeupdate = () => { if (token === id && player.currentTime >= item.end) stop(); };
    }
    await player.play();
    if (id !== token || item.end == null) return;
    function tick() {
      if (id !== token) return;
      if (player.currentTime >= item.end) { stop(); return; }
      frame = requestAnimationFrame(tick);
    }
    tick();
  } catch { onError(); }
}
function remove(row) {
  if (playing.value === referenceId(row)) stop();
  items.value = items.value.filter(x => x !== row);
  if (!selected.value) active.value = referenceId(items.value[0]);
  save();
}
onBeforeUnmount(leaveRole);
onDeactivated(leaveRole);
defineExpose({stop,listen,selected,playingActive:computed(()=>!!active.value && active.value===playing.value)});
</script>
<template>
  <div class="role-refs">
    <div class="ref-row">
      <span class="muted">{{t('参考音频 · 仅试听')}}</span>
      <button class="btn sm ghost" :aria-label="t('添加参考音频')" :title="t('添加参考音频')"
        :disabled="full" @click="choose"><Icon name="plus" :size="14"/></button>
    </div>
    <button v-if="clip" class="btn sm bind" :disabled="full" :title="clip.path" @click="bind(clip)">
      <Icon name="bookmark" :size="13"/>{{t('绑定当前句')}} · {{(clip.end-clip.start).toFixed(1)}}s
    </button>
    <div v-if="items.length" class="ref-list">
      <div v-for="row in items" :key="referenceId(row)" class="ref-row" :class="{active:selected===row}">
        <input type="radio" :name="key" :checked="selected===row" :title="t('设为对照人声')"
          :aria-label="t('设为对照人声')+' '+row.label" @change="select(row)"/>
        <button class="btn sm ghost" data-sfx-preview :aria-label="playing===referenceId(row)?t('暂停'):t('播放')" @click="listen(row)">
          <Icon :name="playing===referenceId(row)?'pause':'play'" :size="13"/></button>
        <label>
          <input v-model="row.label" class="text-input" :aria-label="t('参考音频标注')" maxlength="96" :title="row.path" @change="save"/>
          <small v-if="row.end != null">{{takeClock(row.start)}} – {{takeClock(row.end)}}</small>
        </label>
        <button class="btn sm ghost" :aria-label="t('移除')" :title="t('移除')" @click="remove(row)">
          <Icon name="close" :size="13"/></button>
      </div>
    </div>
    <small v-if="warning" role="alert">{{warning}}</small>
  </div>
</template>
<style scoped>
.role-refs,.ref-list { display:grid; gap:var(--sp-1); grid-template-columns:minmax(0,1fr); }
.ref-list { overflow:auto; max-height:158px; scrollbar-width:thin; }
.ref-row { display:flex; gap:2px; align-items:center; justify-content:space-between; min-width:0; padding:2px; border-radius:var(--r-md); }
.ref-row .btn { padding:4px; }
.ref-row.active { background:var(--accent-dim); }
.ref-row label { flex:1; min-width:0; }
.ref-row small { display:block; font-variant-numeric:tabular-nums; color:var(--text2); font-size:var(--fs-xs); }
.ref-row [type=radio] { margin:2px; accent-color:var(--accent); cursor:pointer; }
.text-input { width:100%; min-width:0; font-size:var(--fs-sm); padding:4px; }
.bind { white-space:normal; padding:5px; }
</style>
