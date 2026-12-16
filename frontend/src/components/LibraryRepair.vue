<script setup>
import { computed, ref } from 'vue';
import { useAppStore } from '../stores/app';
import { t } from '../core/i18n.js';
import { protectWrite, updateBlocker } from '../core/updateGuard';

const props = defineProps({ bad: { type: Array, default: () => [] } });
const emit = defineEmits(['updated']);
const app = useAppStore();
const bridge = window.fuBridge;
const limit = ref(10);
const message = ref('');
const missing = computed(() => new Set(app.libraryMissing));
const pending = computed(() => {
  const damaged = new Set(props.bad.map(row => row.file));
  return app.songs.filter(song => (song.kind || 'midi') === 'midi' &&
    (missing.value.has(song.id) || (song.meta?.path && damaged.has(song.meta.path))));
});

async function run(action) {
  if (!bridge?.restoreMidi || app.libraryBusy) return;
  message.value = '';
  app.libraryBusy = true;
  try { await protectWrite(action); }
  catch { message.value = t('检查未完成，请稍后重试。'); }
  finally { app.libraryBusy = false; }
}
function scan() {
  return run(async () => {
    await app.scanLibraryFiles();
    limit.value = 10;
    if (!pending.value.length && !app.libraryInaccessible.length) message.value = t('未发现缺失文件');
  });
}
function repair(song, choose) {
  if (choose && app.currentId === song.id && updateBlocker()) {
    message.value = t('请先保存当前编辑，再重新关联。');
    return;
  }
  return run(async () => {
    const result = await app.restoreLibrarySong(song.id, choose, missing.value.has(song.id));
    if (result.ok) {
      message.value = (choose ? t('重新关联成功') : t('已恢复文件')) + ' · ' + song.name;
      if (result.message) message.value += ' · ' + result.message;
      emit('updated');
    } else message.value = result.message || '';
  });
}
</script>

<template>
  <section v-if="bridge?.restoreMidi" class="library-repair" :aria-label="t('检查与修复曲库')">
    <div class="repair-row">
      <div class="repair-info">
        <b>{{ t('检查与修复曲库') }}</b>
        <small>{{ t('重建缺失的 MIDI 文件，保留无法恢复的曲目和歌单关系。') }}</small>
      </div>
      <button class="btn sm" :disabled="app.libraryBusy" @click="scan">{{ t('检查缺失文件') }}</button>
    </div>
    <p v-if="message || pending.length" role="status">{{ message || t('待恢复曲目') + ' · ' + pending.length }}</p>
    <div v-if="app.libraryInaccessible.length" class="repair-info">
      <small>{{ t('文件暂时无法访问，请检查磁盘或权限。') }} · {{ app.libraryInaccessible.length }}</small>
    </div>
    <div v-for="song in pending.slice(0, limit)" :key="song.id" class="repair-row repair-item">
      <div class="repair-info">
        <b>{{ song.name }}</b>
        <small>{{ song.meta?.path || song.id }}</small>
      </div>
      <button class="btn sm" :disabled="app.libraryBusy" @click="repair(song, false)">{{ t('从备份重建') }}</button>
      <button class="btn sm primary" :disabled="app.libraryBusy" @click="repair(song, true)">{{ t('重新关联 MIDI') }}</button>
    </div>
    <button v-if="pending.length > limit" class="btn sm" @click="limit += 10">{{ t('显示更多结果') }}</button>
  </section>
</template>

<style scoped>
.library-repair { margin-block: var(--sp-3); font-size: var(--fs-sm); }
.repair-row { display: flex; flex-wrap: wrap; gap: var(--sp-2); align-items: center; padding-block: var(--sp-2); }
.repair-item { border-top: 1px solid var(--hairline); }
.repair-info { flex: 1 1 15rem; min-width: 0; overflow-wrap: anywhere; }
.repair-info small { display: block; margin-top: 3px; color: var(--stone); line-height: 1.5; }
.library-repair p { margin-block: var(--sp-2); overflow-wrap: anywhere; }
</style>
