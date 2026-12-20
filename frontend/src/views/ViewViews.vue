<script setup>
import { ref, computed, watch, provide } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Icon from '../components/Icon.vue';
import ViewEdit from './ViewEdit.vue';
import ViewLyrics from './ViewLyrics.vue';
import ViewAnalyze from './ViewAnalyze.vue';
import ViewArrange from './ViewArrange.vue';
import ViewSing from './ViewSing.vue';
import ViewCover from './ViewCover.vue';
import { t } from '../core/i18n.js';
import { useAppStore } from '../stores/app';
import StudioBar from '../components/editor/StudioBar.vue';
const studio = ref(null);
provide('studioBar',studio);
const app = useAppStore();
function addMidiTrack(drum) {
  if (!app.currentId) return;
  app.pendingMidiTrack = { id:app.currentId, drum };
  if (tab.value !== 'edit') select('edit');
}
const route = useRoute();
const router = useRouter();
const tabs = [
  { id: 'edit', label: t('编辑'), ic: 'edit' },
  { id: 'lyrics', label: t('歌词'), ic: 'lyrics' },
  { id: 'analyze', label: t('分析'), ic: 'chart' },
  { id: 'arrange', label: t('编排'), ic: 'arrange' },
  { id: 'singer', label: t('调教'), ic: 'music' },
  { id: 'cover', label: t('翻唱'), ic: 'mic' },
];
const comps = { edit: ViewEdit, lyrics: ViewLyrics, analyze: ViewAnalyze, arrange: ViewArrange, singer: ViewSing, cover: ViewCover };
// 兼容旧深链：#/views?tab=viz|score → 音乐
if (['viz', 'score'].includes(String(route.query.tab || ''))) router.replace({ path: '/music', query: { ...route.query } });
const validTab = (id) => tabs.some(x => x.id === id);
const tab = ref(validTab(String(route.query.tab || '')) ? String(route.query.tab) : tabs[0].id);
const cur = computed(() => comps[tab.value]);
function select(id) {
  if (id === tab.value || !validTab(id)) return;
  tab.value = id;
  router.replace({ query: { ...route.query, tab: id } });
}
// Cached workbench tabs must not switch when another page uses ?tab=singer.
watch([() => route.path, () => route.query.tab], ([path,v]) => {
  if (path !== '/views') return;
  const id = String(v || '');
  if (validTab(id)) tab.value = id;
});
</script>
<template>
  <div class="group-page studio-host">
    <div class="group-tabs">
      <button v-for="x in tabs" :key="x.id" class="gp-tab" :class="{ on: tab === x.id }" :aria-pressed="tab === x.id" :data-view="x.id" @click="select(x.id)">
        <Icon :name="x.ic" :size="14" /> {{ t(x.label) }}
      </button>
    </div>
    <StudioBar ref="studio" :vocal-tab="tab === 'singer' || tab === 'cover'" @add-midi="addMidiTrack" />
    <KeepAlive :max="6"><component :is="cur" :key="tab" /></KeepAlive>
  </div>
</template>
<style scoped>
/* .group-page / .group-tabs / .gp-tab 由 styles.css 统一提供 */
.studio-host { min-width:0; overflow-anchor:none; }
.studio-host > .group-tabs, .studio-host > :deep(.studio-bar) { flex:none; }
.studio-host .gp-tab { font-weight:600; }
.studio-host > :deep(.sing-page), .studio-host > :deep(.cv-wrap) {
  flex:1 1 0; min-height:0; min-width:0; width:100%;
  overflow-y:auto; overflow-anchor:none; scrollbar-gutter:stable;
}
.group-page > :deep(.edit-view),
.group-page > :deep(.lyrics-view) { flex: 1; min-height: 0; }
</style>
