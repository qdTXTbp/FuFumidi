<script setup>
import { onActivated, onDeactivated, onMounted, onBeforeUnmount, computed, nextTick, ref } from 'vue';
import { useAppStore } from '../../stores/app';
import { useSingerStore } from '../../stores/singer';
import { createStudio, readStudio, studioDocument } from '../../core/studio_project.js';
import { runStudioEdit, studioHistory } from '../../core/studio_history.js';
import { hasPointerDrag } from '../../core/direct-manipulation.js';
import { focusMenuButton } from '../../core/menu.js';
import { syncVocalClock } from '../../core/studio_link.js';
import { protectWrite } from '../../core/updateGuard';
import { t } from '../../core/i18n.js';
import Icon from '../Icon.vue';
import StudioRecorder from './StudioRecorder.vue';
import StudioTransport from './StudioTransport.vue';
const recordingTarget = ref(null);
const toolsExpanded = ref(false);

const props = defineProps({ launcher:Boolean, vocalTab:Boolean, vocalEditor:Object, midiEditor:Boolean });
const app = useAppStore(), singer = useSingerStore();
const emit = defineEmits(['addMidi']);
const busy = ref(false);
const history = computed(() => studioHistory(song.value));
const song = computed(() => app.currentSong?.song);
const active = computed(() => !!song.value && singer.studio?.song === song.value);
const audio = computed(() => active.value ? singer.tracks.filter(tr => tr.kind === 'audio') : []);
const melody = ref(0);
const melodicTracks = computed(() => (song.value?.tracks || []).filter(tr => !tr.isDrum && tr.notes.some(n => !n.muted)));
function copyMelody() {
  const track = melodicTracks.value[melody.value] || melodicTracks.value[0];
  if (!track) return;
  const source = song.value;
  void task(async () => {
    if (!await linkCurrent()) return;
    const id = singer.addTrack('diffsinger');
    const voice = singer.tracks.find(tr => tr.id === id);
    voice.name = track.name;
    const notes = track.notes.filter(n => !n.muted);
    singer.applyMidiTrack(id,{notes, sourceSeconds:source.baseSec},source.tpb,undefined,true,false);
    singer.selectTrack(id);
    app.setView('singer');
  });
}
const lock = computed(() => busy.value || singer.busy || props.vocalEditor?.busy || !!recordingTarget.value);
const warn = msg => app.toast(msg, 'warn');
const trackName = drum => drum ? t('鼓组轨') : t('音轨 1');

async function task(operation) {
  if (lock.value) return;
  busy.value = true;
  try { await protectWrite(operation); }
  catch (e) { warn(e.message === 'INVALID_STUDIO' ? t('工程中的 MIDI 轨道或编排数据无效，已保留当前工程。') : String(e.message || e)); }
  finally { busy.value = false; }
}

function mayReplace() {
  if (!singer.studio && !singer.histRev && !singer.projectPath && !singer.meta.title &&
    !singer.tracks.some(tr => tr.kind === 'audio' || tr.notes?.length || tr.singer)) return true;
  return app.confirmDialog({ msg:t('将切换工程。请先保存需要保留的修改。') });
}

async function start(drum = false) {
  if (!await mayReplace()) return false;
  const name = await app.promptDialog({ title:t('新建工程'), value:t('未命名工程') });
  if (name == null) return false;
  const title = name.trim().slice(0,100) || t('未命名工程');
  const project = createStudio(title, trackName(drum), drum);
  singer.newProject();
  singer.meta.title = title;
  singer.studio = project;
  syncVocalClock(singer, singer.studio.song);
  await nextTick();
  return true;
}
function newProject() {
  if (props.vocalEditor) return props.vocalEditor.newProject();
  return task(async () => {
    if (await start()) app.setView('edit');
  });
}
function openProject() {
  if (props.vocalEditor) return props.vocalEditor.openProject();
  return task(async () => {
    if (!await mayReplace()) return;
    const error = await singer.openProject();
    if (error === null) return;
    if (error) return warn(error);
    app.setView(singer.studio ? 'edit' : 'singer');
  });
}

async function linkCurrent() {
  if (active.value) return true;
  if (!song.value) return start();
  const source = song.value;
  if (!await mayReplace() || source !== song.value) return false;
  const studio = readStudio(JSON.parse(JSON.stringify(studioDocument(source))));
  studio.savedRev = -1;
  if (singer.studio || !singer.tracks.length) singer.newProject();
  singer.meta.title ||= source.name;
  singer.studio = studio;
  syncVocalClock(singer, singer.studio.song);
  await nextTick();
  return true;
}

function saveProject(asCopy = false) {
  if (props.vocalEditor) return props.vocalEditor.saveProject(asCopy);
  return task(async () => {
    if (!await linkCurrent()) return;
    const error = await singer.saveProject(asCopy);
    if (error === null) return;
    if (error) return warn(error);
    app.toast(t('工程已保存：') + singer.projectPath.split(/[\\/]/).pop(), 'ok');
  });
}
function addMidi(drum) {
  if (song.value) emit('addMidi',drum);
  else void task(() => start(drum));
}
function addAudio(role) {
  // In the voice editor the target is already known, even before the first MIDI import.
  if (props.vocalEditor) return singer.addEmptyAudioTrack(role);
  return task(async () => {
    if (!await linkCurrent()) return;
    singer.addEmptyAudioTrack(role);
  });
}
function focusTrack(tr) {
  singer.selectTrack(tr.id);
  app.setView('singer');
}
function bind(tr) {
  return task(async () => {
    const path = await window.fuBridge?.pickAudio?.();
    if (!path) return;
    const name = path.split(/[\\/]/).pop();
    const duration = await new Promise(resolve => {
      const element = new Audio();
      const timer = setTimeout(() => finish(0), 10000);
      function finish(ms) {
        clearTimeout(timer);
        element.onloadedmetadata = element.onerror = null;
        element.removeAttribute('src');
        resolve(ms);
      }
      element.onloadedmetadata = () => finish(Number.isFinite(element.duration) ? element.duration*1000 : 0);
      element.onerror = () => finish(0);
      element.preload = 'metadata';
      element.src = 'file:///' + path.replace(/\\/g,'/').split('/').map((s,i) => i ? encodeURIComponent(s) : s).join('/');
    });
    if (!active.value || !audio.value.includes(tr) || !tr.emptyAudio || !singer.bindAudioToTrack(tr.id,path,name,duration)) {
      warn(t('目标轨道已更改，请重新选择'));
    }
  });
}
function historyKey(e) {
  if (!active.value || props.launcher || props.vocalTab || app.view !== 'views' || e.isComposing || e.defaultPrevented || hasPointerDrag(window) ||
    !(e.ctrlKey || e.metaKey) || e.altKey || e.target?.closest?.('input,textarea,select,[contenteditable=true],[role=dialog]')) return;
  const key = e.key.toLowerCase();
  if (key === 's' && !e.shiftKey) {
    e.preventDefault(); e.stopImmediatePropagation();
    if (!lock.value) void saveProject();
  }
  if (key === 'z' || key === 'y') {
    const action = key === 'y' || e.shiftKey ? 'redo' : 'undo';
    if (lock.value || !history.value?.[action].length) return;
    e.preventDefault(); e.stopImmediatePropagation();
    runStudioEdit(song.value,action);
  }
}
const attach = () => { if (!props.launcher) window.addEventListener('keydown',historyKey,true); };
const detach = () => window.removeEventListener('keydown',historyKey,true);
onMounted(attach); onActivated(attach); onDeactivated(detach); onBeforeUnmount(detach);
defineExpose({newProject, saveProject, openProject, active, lock});
</script>

<template>
  <template v-if="props.launcher">
    <button class="btn primary" :disabled="lock" @click="newProject"><Icon name="plus" :size="14" />{{ t('新建工程') }}</button>
    <button class="btn ghost" :disabled="lock" @click="openProject"><Icon name="folder" :size="14" />{{ t('打开工程') }}</button>
  </template>
  <div v-else class="studio-bar card" data-guide="studio-bar">
    <div class="studio-tools" :class="{ expanded:toolsExpanded }">
    <div class="studio-controls" role="group" :aria-label="t('工程')" @keydown="focusMenuButton">
      <button class="btn sm" :class="{ primary: !song && !props.vocalEditor }" :disabled="lock" @click="newProject"><Icon name="plus" :size="14" />{{ t('新建工程') }}</button>
      <button class="btn sm" :disabled="lock" @click="openProject"><Icon name="folder" :size="14" />{{ t('打开工程') }}</button>
      <button v-if="props.vocalEditor" class="btn sm" :class="{ primary: props.vocalEditor.dirty }" data-guide="sing-save" :disabled="lock" :title="t('保存到当前工程文件（Ctrl+S）')" @click="saveProject()"><Icon name="save" :size="14" />{{ t('保存工程') }}</button>
      <button v-else-if="song" class="btn sm" :disabled="lock" @click="saveProject()"><Icon name="save" :size="14" />{{ active ? t('保存工程') : t('另存为工程') }}</button>
      <button v-if="props.vocalEditor || (active && singer.projectPath)" class="btn sm" :disabled="lock" @click="saveProject(true)">{{ t('另存为') }}</button>
      <button v-if="singer.studio && !active" class="btn sm" :disabled="lock" @click="app.selectSong(singer.studio.song.studioId)">{{ t('返回工程') }}</button>
      <button v-if="active && !props.vocalEditor && !props.midiEditor" class="btn sm" :disabled="lock || !history?.undo.length" :title="t('撤销') + ' · Ctrl+Z'" @click="runStudioEdit(song,'undo')">{{ t('撤销') }}</button>
      <button v-if="active && !props.vocalEditor && !props.midiEditor" class="btn sm" :disabled="lock || !history?.redo.length" :title="t('重做') + ' · Ctrl+Y'" @click="runStudioEdit(song,'redo')">{{ t('重做') }}</button>
      <StudioTransport v-if="active && !props.vocalEditor" :key="song.studioId" />
      <span class="studio-rule"></span>
      <button class="btn sm" data-guide="studio-add-midi" :disabled="lock" @click="addMidi(false)"><Icon name="plus" :size="13" />{{ t('MIDI 轨') }}</button>
      <button class="btn sm" :disabled="lock" @click="addMidi(true)">{{ t('鼓组轨') }}</button>
      <button class="btn sm" :disabled="lock" @click="addAudio('backing')" :data-guide="props.vocalEditor ? 'sing-add-backing' : null">{{ t('空白伴奏轨') }}</button>
      <button class="btn sm" :disabled="lock" @click="addAudio('audio')" :data-guide="props.vocalEditor ? 'sing-add-audio' : null">{{ t('空白音频轨') }}</button>
    </div>
    <div v-if="audio.length || melodicTracks.length" class="studio-audio">
      <div v-if="melodicTracks.length" class="studio-lane">
        <select class="text-input" v-model.number="melody" :aria-label="t('旋律轨')">
          <option v-for="(tr,i) in melodicTracks" :key="tr.uid || i" :value="i">{{ tr.name }}</option>
        </select>
        <button class="btn sm" :disabled="lock" @click="copyMelody">{{ t('复制到新歌声轨') }}</button>
      </div>
      <div v-for="tr in audio" :key="tr.id" class="studio-lane">
        <button class="btn sm" @click="focusTrack(tr)"><Icon name="music" :size="13" />{{ tr.name }}</button>
        <button v-if="tr.emptyAudio" class="btn sm" :disabled="lock" @click="bind(tr)">{{ t('添加音频') }}</button>
        <span v-else :title="tr.audio?.fileName">{{ tr.audio?.fileName }}</span>
        <button v-if="tr.emptyAudio" class="btn sm" :disabled="lock" @click="recordingTarget=tr"><Icon name="mic" :size="13" />{{ t('录音') }}</button>
      </div>
    </div>
    </div>
    <button v-if="song || props.vocalEditor" class="btn sm studio-expand" :aria-expanded="toolsExpanded"
      :aria-label="toolsExpanded ? t('收起') : t('展开')" :title="toolsExpanded ? t('收起') : t('展开')"
      @click="toolsExpanded=!toolsExpanded"><Icon name="chevron" :size="14" /></button>
    <StudioRecorder v-if="recordingTarget" :target="recordingTarget" @close="recordingTarget=null" />
  </div>
</template>

<style scoped>
.studio-bar {
  display:flex; flex-flow:row wrap; align-items:flex-start; flex:none; min-width:0;
  gap:var(--sp-1); padding:var(--sp-1) var(--sp-2);
}
.studio-tools, .studio-controls, .studio-audio, .studio-lane {
  display:flex; align-items:center; gap:var(--sp-1); min-width:0;
}
.studio-tools {
  flex:1 1 0; overflow:auto hidden; scrollbar-width:thin;
  scrollbar-color:var(--border-strong) transparent;
}
.studio-controls, .studio-audio { flex:none; white-space:nowrap; }
.studio-tools :deep(.btn.sm) { padding-inline:var(--sp-2); flex:none; }
.studio-tools :deep(.mix-transport) { flex:none; }
.studio-rule { height:18px; border-left:1px solid var(--line); margin-inline:3px; }
.studio-expand { padding-inline:var(--sp-2); flex:none; }
.studio-tools:has([data-guide=studio-console]) + .studio-expand { display:none; }
.studio-expand[aria-expanded=true] :deep(svg) { transform:rotate(180deg); }
.studio-tools:is(.expanded,:has([data-guide=studio-console])) {
  flex-direction:column; align-items:stretch; overflow:auto; max-height:36vh;
}
.studio-tools:is(.expanded,:has([data-guide=studio-console])) .studio-controls { flex-wrap:wrap; }
.studio-tools:is(.expanded,:has([data-guide=studio-console])) .studio-audio { overflow:auto; scrollbar-width:thin; }
.studio-bar > :deep(.capture) { flex-basis:100%; }
.studio-lane { border-left:3px solid var(--accent); padding-inline:5px; flex:none; }
.studio-lane select,.studio-lane span,.studio-lane button { max-width:190px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; font-size:var(--fs-sm); }
.studio-lane span { color:var(--muted); }
</style>
