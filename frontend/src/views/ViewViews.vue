<script setup>
import { ref, computed, watch, provide, inject } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { WORKSPACE_TABS as tabs } from '../core/workspace_tabs.js';
import Icon from '../components/Icon.vue';
import ViewEdit from './ViewEdit.vue';
import ViewAnalyze from './ViewAnalyze.vue';
import ViewArrange from './ViewArrange.vue';
import ViewSing from './ViewSing.vue';
import ViewCover from './ViewCover.vue';
import ViewDialogue from './ViewDialogue.vue';
import { t } from '../core/i18n.js';
import { useAppStore } from '../stores/app';
import StudioBar from '../components/editor/StudioBar.vue';
import WorkModeControls from '../components/editor/WorkModeControls.vue';
import { workModeKey } from '../components/editor/work_mode.js';
const { active:workModeActive } = inject(workModeKey);
const studio = ref(null);
const page = ref(null);
provide('studioBar',studio);
const app = useAppStore();
function addMidiTrack(drum) {
  if (!app.currentId) return;
  app.pendingMidiTrack = { id:app.currentId, drum };
  if (tab.value !== 'edit') select('edit');
}
const route = useRoute();
const router = useRouter();
const comps = { edit: ViewEdit, analyze: ViewAnalyze, arrange: ViewArrange, singer: ViewSing, cover: ViewCover, dialogue: ViewDialogue };
// 兼容旧深链：#/views?tab=viz|score → 音乐
if (['viz', 'score'].includes(String(route.query.tab || ''))) router.replace({ path: '/music', query: { ...route.query } });
const validTab = (id) => tabs.some(x => x.id === id);
const tab = ref(validTab(String(route.query.tab || '')) ? String(route.query.tab) : tabs[0].id);
const cur = computed(() => comps[tab.value]);
function select(id) {
  if (id === tab.value || !validTab(id)) return;
  tab.value = id;
  const query = { ...route.query, tab: id };
  if (query.panel === 'lyrics') delete query.panel;
  router.replace({ query });
}
provide('switchWorkspace', select);
// Cached workbench tabs must not switch when another page uses ?tab=singer.
watch([() => route.path, () => route.query.tab], ([path,v]) => {
  if (path !== '/views') return;
  const id = String(v || '');
  if (validTab(id)) tab.value = id;
});
</script>
<template>
  <div class="group-page studio-host" :class="{ 'work-edit': workModeActive && tab === 'edit', 'work-roll': tab === 'singer' && page?.focusRoll, 'roll-only': workModeActive, 'roll-project': tab === 'singer' && page?.projectTools }">
    <header class="studio-heading">
      <div class="group-tabs" v-slide-tabs>
        <button v-for="x in tabs" :key="x.id" class="gp-tab" :class="{ on: tab === x.id }" :aria-pressed="tab === x.id" :data-view="x.id" @click="select(x.id)">
          <Icon :name="x.ic" :size="14" /> {{ t(x.label) }}
        </button>
      </div>
      <WorkModeControls />
    </header>
    <StudioBar ref="studio" :vocal-editor="tab === 'singer' ? page?.vocalEditor : null" :vocal-tab="tab === 'singer' || tab === 'cover' || tab === 'dialogue'" @add-midi="addMidiTrack" />
    <KeepAlive :max="tabs.length"><component ref="page" :is="cur" :key="tab" /></KeepAlive>
  </div>
</template>
<style scoped>
/* .group-page / .group-tabs / .gp-tab 由 styles.css 统一提供 */
.studio-host { min-width:0; overflow-anchor:none; }
.studio-host > :deep(.studio-bar) { flex:none; }
.studio-heading {
  position:sticky; top:0; z-index:30; display:flex; flex-wrap:wrap;
  align-items:center; flex:none; gap:var(--sp-1) var(--sp-2); min-width:0;
  container:studio-heading / inline-size;
}
.studio-heading .group-tabs { min-width:0; flex:1 1 max-content; overflow-x:auto; }
.studio-host .gp-tab { font-weight:600; }
.studio-host.work-roll.roll-only > .studio-heading,
.studio-host.work-roll:not(.roll-project) > :deep(.studio-bar) { display:none; }
.studio-host.work-roll > .studio-heading { padding:var(--sp-1) var(--sp-2); border-bottom:1px solid var(--hairline); }
.studio-host.work-roll .group-tabs { padding:2px; }
.studio-host.work-roll .gp-tab { min-height:28px; padding-block:var(--sp-1); }
.studio-host.work-roll { gap:0; padding:0; }
.studio-host.work-roll > :deep(.sing-page) { scrollbar-gutter:auto; }
@container studio-heading (max-width: 980px) {
  .studio-heading .gp-tab { padding-inline:var(--sp-2); }
}
@container studio-heading (max-width: 610px) {
  .studio-heading .group-tabs { flex-basis:100%; }
  .studio-heading .gp-tab { flex:1 0 auto; justify-content:center; }
}
.studio-host > :deep(.sing-page), .studio-host > :deep(.cv-wrap) {
  flex:1 1 0; min-height:0; min-width:0; width:100%;
  overflow-y:auto; overflow-anchor:none; scrollbar-gutter:stable;
}
.group-page > :deep(.edit-view) { flex: 1; min-height: 0; }
</style>
