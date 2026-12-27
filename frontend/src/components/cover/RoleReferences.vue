<script setup>
// Per-role listening references are local bookmarks only. RVC always takes
// the song's own vocals and an imported model, never a reference recording.
import { computed, onBeforeUnmount, onDeactivated, ref, watch } from 'vue';
import { localAudioURL } from '../../core/cover_timeline.js';
import { t } from '../../core/i18n.js';
import Icon from '../Icon.vue';

const props = defineProps({singerId:String,busy:Boolean});
const emit = defineEmits(['listen']);
const key = computed(() => 'fufumidi_cover_refs_v1:' + props.singerId);
const items = ref([]);
const warning = ref('');
const picking = ref(false);
const playing = ref('');
let player;
let token = 0;
function stop() {
  ++token;
  if (player) {
    player.pause();
    player.onended = player.onerror = null;
    player.removeAttribute('src');
    player.load();
    player = null;
  }
  playing.value = '';
}
watch(key, value => {
  stop();
  warning.value = '';
  items.value = [];
  try {
    const list = JSON.parse(localStorage.getItem(value) || '[]');
    if (Array.isArray(list)) items.value = list.slice(0,12).filter(item =>
      typeof item?.label === 'string' && item.label.length <= 96 && localAudioURL(item.path));
  } catch { warning.value = t('读取文件失败'); }
}, {immediate:true});
function save() {
  try { localStorage.setItem(key.value,JSON.stringify(items.value)); }
  catch { warning.value = t('保存失败'); }
}
async function choose() {
  if (props.busy || picking.value || items.value.length >= 12) return;
  picking.value = true;
  const original = key.value;
  try {
    const r = await window.fuBridge.coverPickAudio();
    if (!r?.ok || !localAudioURL(r.path) || key.value !== original || props.busy) return;
    if (items.value.some(row => row.path.toLowerCase() === r.path.toLowerCase())) return;
    const label = r.path.replaceAll('\\','/').split('/').pop().replace(/\.[^.]+$/,'').slice(0,96);
    warning.value = '';
    items.value.push({path:r.path,label});
    save();
  } catch { warning.value = t('读取文件失败'); }
  finally { picking.value = false; }
}
async function listen(item) {
  const wasPlaying = playing.value === item.path;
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
    playing.value = item.path;
    await player.play();
  } catch { onError(); }
}
function remove(row) {
  if (playing.value === row.path) stop();
  items.value = items.value.filter(x => x !== row);
  save();
}
onBeforeUnmount(stop);
onDeactivated(stop);
defineExpose({stop});
</script>
<template>
  <div class="role-refs">
    <div class="ref-row">
      <span class="muted">{{t('参考音频 · 仅试听')}}</span>
      <button class="btn sm ghost" :aria-label="t('添加参考音频')" :title="t('添加参考音频')"
        :disabled="busy || picking || items.length>=12" @click="choose"><Icon name="plus" :size="14"/></button>
    </div>
    <div v-for="row in items" :key="row.path" class="ref-row">
      <button class="btn sm" :aria-label="playing===row.path?t('暂停'):t('播放')" @click="listen(row)">
        <Icon :name="playing===row.path?'pause':'play'" :size="13"/></button>
      <input v-model="row.label" class="text-input" :aria-label="t('参考音频标注')" maxlength="96" :title="row.path" @change="save"/>
      <button class="btn sm ghost" :aria-label="t('移除')" :title="t('移除')" @click="remove(row)">
        <Icon name="close" :size="13"/></button>
    </div>
    <small v-if="warning" role="alert">{{warning}}</small>
  </div>
</template>
<style scoped>
.role-refs { display:grid; gap:var(--sp-1); }
.ref-row { display:flex; gap:var(--sp-1); align-items:center; justify-content:space-between; min-width:0; }
.ref-row .btn { padding:5px; }
.text-input { flex:1; width:0; min-width:0; font-size:var(--fs-sm); padding:4px 6px; }
</style>
