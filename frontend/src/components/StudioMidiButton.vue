<script setup>
import { computed, nextTick, onBeforeUnmount, onDeactivated, ref, shallowRef, watch } from 'vue';
import { getActivePinia } from 'pinia';
import { useAppStore } from '../stores/app';
import { t } from '../core/i18n.js';
import { loadResultBytes, stageStudioMidi, stagedMidi, studioAssistantRows } from '../core/studio_midi_import.js';
import { makeStudioImports, planStudioChannels } from '../core/studio_midi_tracks.js';

const props = defineProps({ row:Object, taskId:String, path:String, disabled:Boolean });
const emit = defineEmits(['sent']);
const app = useAppStore();
const pinia = getActivePinia();
const singer = computed(() => pinia.state.value.singer);
const studio = computed(() => singer.value?.studio?.song);

function liveRow() { return !props.disabled && props.row?.phase === 'done' ? props.row : null; }
watch(() => props.row?.taskId, (id, old, cleanup) => {
  if (!id) return;
  studioAssistantRows.set(id, liveRow);
  cleanup(() => { if (studioAssistantRows.get(id) === liveRow) studioAssistantRows.delete(id); });
}, { immediate:true });
const row = computed(() => props.taskId ? studioAssistantRows.get(props.taskId)?.() : liveRow());
const enabled = computed(() => !props.disabled && !singer.value?.busy && !!studio.value &&
  !stagedMidi.value && !!(row.value || props.path));
const dialog = ref(null);
const session = shallowRef(null);
const items = shallowRef([]);
const checked = ref([]);
const submitting = ref(false);
const selected = computed(() => items.value.filter(tr => checked.value.includes(tr.index)));
const available = computed(() => 256 - (studio.value?.tracks.length || 0));
const shared = computed(() => selected.value.length && studio.value &&
  planStudioChannels(studio.value, selected.value).shared);
function current(request) {
  return session.value === request && enabled.value && studio.value === request.target &&
    request.rev === studio.value.studioRev && request.row === row.value && request.path === props.path;
}

let worker, timer;
function stopWorker() {
  clearTimeout(timer);
  worker?.terminate();
  worker = null;
}
function cancel() {
  stopWorker();
  session.value = null;
  items.value = [];
  checked.value = [];
  if (dialog.value?.open) dialog.value.close();
}
onDeactivated(cancel);
onBeforeUnmount(cancel);

async function choose() {
  if (!enabled.value || session.value) return;
  const request = { target:studio.value, rev:studio.value.studioRev, row:row.value, path:props.path,
    title: String(row.value?.name || (props.path || '').split(/[\\/]/).pop()).replace(/\.[^.]+$/,'') || 'MIDI' };
  session.value = request;
  function fail(message) {
    if (session.value !== request) return;
    cancel();
    app.toast(t(message), 'warn');
  }
  try {
    await nextTick();
    if (session.value !== request) return;
    dialog.value.showModal();
    const bytes = await loadResultBytes(app, window.fuBridge, request.row, request.path);
    if (!current(request)) return fail('工程已变化，未添加音轨。请重新选择。');
    worker = new Worker(new URL('../core/studio_midi_import.worker.js', import.meta.url), { type:'module' });
    worker.onerror = () => fail('MIDI 无效或没有可用音符');
    worker.onmessage = ({data}) => {
      if (session.value !== request) return;
      stopWorker();
      if (!current(request)) return fail('工程已变化，未添加音轨。请重新选择。');
      if (!Array.isArray(data) || !data.length) return fail('MIDI 无效或没有可用音符');
      items.value = data;
      checked.value = data.map(tr => tr.index);
    };
    timer = setTimeout(() => fail('MIDI 无效或没有可用音符'), 60000);
    worker.postMessage(bytes, [bytes.buffer]);
  } catch { fail('转录结果文件不存在或为空'); }
}

async function submit() {
  const request = session.value;
  if (!request || submitting.value || !current(request)) return;
  submitting.value = true;
  try {
    const tracks = makeStudioImports(request.target, selected.value, request.title);
    const accepted = await stageStudioMidi(app, request.target, tracks, () => current(request));
    if (accepted) emit('sent');
    else app.toast(t('工程已变化，未添加音轨。请重新选择。'), 'warn');
    cancel();
  } catch { app.toast(t('无法添加 MIDI 轨'), 'warn'); }
  finally { submitting.value = false; }
}
</script>

<template>
  <button v-if="!taskId || row" type="button" class="btn sm ghost" :disabled="!enabled || !!session"
    data-guide="studio-import-midi" @click="choose"
    :title="studio ? studio.name : t('请先在工作台新建或打开工程。')">{{ t('添加 MIDI 轨') }}</button>
  <Teleport v-if="session" to="body">
    <dialog ref="dialog" class="studio-import" :aria-label="t('添加 MIDI 轨')" @cancel.prevent="cancel">
      <header><b>{{ t('添加 MIDI 轨') }}</b><button class="btn sm ghost" @click="cancel">{{ t('取消') }}</button></header>
      <div>{{ session.title }} → {{ session.target.name }}</div>
      <small>{{ t('按源文件时间添加新轨，不更改工程速度、拍号或原文件。') }}</small>
      <p v-if="!current(session)" role="alert">{{ t('工程已变化，未添加音轨。请重新选择。') }}</p>
      <div v-else-if="!items.length" role="status">{{ t('检查 MIDI') }}…</div>
      <template v-else>
        <div class="track-actions">
          <button class="btn sm" @click="checked = items.map(tr => tr.index)">{{ t('全选') }}</button>
          <button class="btn sm" @click="checked = []">{{ t('清除选区') }}</button>
          <span>{{ selected.length }} / {{ items.length }}</span>
        </div>
        <div class="source-tracks">
          <label v-for="tr in items" :key="tr.index">
            <input v-model="checked" type="checkbox" :value="tr.index">
            <span>{{ tr.index + 1 }} · {{ tr.name || session.title }}</span>
            <small>{{ tr.notes.length }} {{ t('音符') }}</small>
          </label>
        </div>
        <small v-if="shared" role="status">{{ t('部分 MIDI 通道需要共用，音色或控制器可能互相影响。') }}</small>
        <small v-if="selected.length > available" role="alert">{{ t('工程剩余可用轨数') }} · {{ available }}</small>
        <button class="btn primary" @click="submit" :disabled="submitting || selected.length > available || !selected.some(tr => tr.notes.length)">
          {{ t('添加到当前工程') }} · {{ selected.length }}
        </button>
      </template>
    </dialog>
  </Teleport>
</template>

<style scoped>
.studio-import { width: min(500px, 92vw); max-height: 86vh; color: var(--ink); background: var(--surface);
  padding: var(--sp-4); border: 1px solid var(--hairline); border-radius: var(--r-md); overflow: auto; overflow-wrap: anywhere; }
.studio-import[open] { display: flex; flex-direction: column; gap: var(--sp-3); }
.studio-import::backdrop { background: rgba(0,0,0,.35); }
.studio-import header, .track-actions, .source-tracks label { display: flex; align-items: center; gap: var(--sp-2); }
.studio-import header { justify-content: space-between; }
.source-tracks { overflow: auto; max-height: 42vh; border: 1px solid var(--hairline); border-radius: var(--r-sm); }
.source-tracks label { padding: var(--sp-2); cursor: pointer; }
.source-tracks label:hover { background: var(--surface-soft); }
.source-tracks label span { flex: 1; }
.source-tracks input { accent-color: var(--brand); }
.studio-import small { color: var(--stone); }
</style>
