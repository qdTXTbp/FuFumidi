<script setup>
import { ref, onMounted, onActivated, onBeforeUnmount } from 'vue';
import { loadExportHistory, clearExportHistory, EXPORT_HISTORY_EVENT } from '../core/export_history.js';
import { t } from '../core/i18n.js';

const history = ref(loadExportHistory());
function sync() { history.value = loadExportHistory(); }
function clear() { clearExportHistory(); history.value = []; }
function at(value) {
  const d = new Date(Number(value));
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString();
}
onMounted(sync);
onActivated(sync);
onMounted(() => window.addEventListener(EXPORT_HISTORY_EVENT, sync));
onBeforeUnmount(() => window.removeEventListener(EXPORT_HISTORY_EVENT, sync));
</script>

<template>
  <details class="export-history small">
    <summary>{{ t('导出历史') }}<template v-if="history.length"> · {{ history.length }}</template></summary>
    <div class="export-history-head">
      <span>{{ t('导出历史只保存在本机。') }}</span>
      <button v-if="history.length" class="btn sm" type="button" @click="clear">{{ t('清空') }}</button>
    </div>
    <div v-if="!history.length" class="export-history-empty">{{ t('还没有导出记录') }}</div>
    <ul v-else>
      <li v-for="(h, i) in history" :key="i">
        <span class="export-kind">{{ h.kind }}</span>
        <span class="export-name">{{ h.name }}</span>
        <span v-if="h.path" class="export-path" :title="h.path">{{ h.path }}</span>
        <time class="export-at">{{ at(h.at) }}</time>
      </li>
    </ul>
  </details>
</template>

<style scoped>
.export-history { flex: none; margin-block: var(--sp-1); font-size: var(--fs-xs); color: var(--text2); }
.export-history summary { cursor: pointer; }
.export-history-head { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-2); margin-block: var(--sp-1); }
.export-history-empty { color: var(--text3); padding-block: var(--sp-1); }
.export-history ul { list-style: none; padding: 0; margin: 0; max-height: 22vh; overflow: auto; }
.export-history li { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--sp-2); padding: var(--sp-1) var(--sp-2); border-top: 1px solid var(--hairline); }
.export-kind { flex: none; color: var(--accent-sky); font-family: var(--font-num); }
.export-name { min-width: 0; overflow-wrap: anywhere; color: var(--text); }
.export-path { min-width: 0; flex: 1 1 12rem; overflow-wrap: anywhere; color: var(--text3); }
.export-at { flex: none; margin-left: auto; color: var(--text3); font-family: var(--font-num); }
</style>
