<script setup>
import ViewFormat from './ViewFormat.vue';
import { navigateWorkspace } from '../core/workspace_tabs.js';
import { defineAsyncComponent, ref, computed, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { CREATE_TABS as tabs } from '../core/workspace_tabs.js';
import Icon from '../components/Icon.vue';
import { useCreationStore } from '../stores/creation.js';
import CreationHeader from '../components/creation/CreationHeader.vue';
const CreationDesk=defineAsyncComponent(()=>import('../components/creation/CreationDesk.vue'));
const creation=useCreationStore();
import ViewTranscribe from './ViewTranscribe.vue';
import ViewConvert from './ViewConvert.vue';
import ViewScoreConvert from './ViewScoreConvert.vue';
import { t } from '../core/i18n.js';
const route = useRoute();
const router = useRouter();
const comps = { transcribe: ViewTranscribe, convert: ViewConvert, score: ViewScoreConvert, format: ViewFormat, compose: defineAsyncComponent(() => import('./ViewCompose.vue')) };
const validTab = (id) => tabs.some(x => x.id === id);
const tab = ref(validTab(String(route.query.tab || '')) ? String(route.query.tab) : tabs[0].id);
const cur = computed(() => comps[tab.value]);
function select(id) {
  if(creation.opened){creation.opened=false;creation.saveLayout();}
  if (tab.value === id) return;
  tab.value = id;
  router.replace({ query: { ...route.query, tab: id } });
}
watch([() => route.path, () => route.query.tab], ([path,v]) => {
  if (path !== '/transcode') return;
  const id = String(v || '');
  if (validTab(id)) {tab.value = id; creation.opened=false;}
});
</script>
<template>
  <div class="group-page" :class="{'creation-open':creation.opened&&!!creation.doc}">
    <div class="group-tabs" v-slide-tabs role="group" :aria-label="t('创作')" @keydown="navigateWorkspace($event,select)">
      <button v-for="x in tabs" :key="x.id" class="gp-tab" :class="{ on: !creation.opened && tab === x.id }" :aria-pressed="!creation.opened && tab === x.id" :data-view="x.id" @click="select(x.id)">
        <Icon :name="x.ic" :size="14" /> {{ t(x.label) }}
      </button>
      <CreationHeader :return-label="t(tabs.find(x=>x.id===tab).label)"/>
    </div>
    <CreationDesk v-if="creation.opened" @route="select"/>
    <div v-show="!creation.opened" class="group-body" :class="{ 'transcribe-host': tab === 'transcribe' }">
      <KeepAlive :max="5"><component :is="cur" /></KeepAlive>
    </div>
  </div>
</template>
<style scoped>
/* .group-page / .group-tabs / .gp-tab 由 styles.css 统一提供 */
.group-body {
  flex:1; min-height:0; overflow:auto; scrollbar-gutter:stable;
  --creation-gap:var(--sp-3); --creation-x:var(--page-pad-x); --creation-y:var(--sp-4);
}
/* Keep all four canvases aligned, including the independently scrolling file queue. */
.group-body :deep(.page:is(.tr-desk,.sc-wrap,.convert-view)), .group-body :deep(.fc-root > .fc-area) {
  width:100%; max-width:1520px; margin-inline:auto;
  padding-inline:var(--creation-x); padding-top:var(--creation-y);
}
.group-body :deep(.fc-root > .fc-area) { gap:var(--creation-gap); }
@media (max-height:780px), (max-width:1180px) {
  .group-body { --creation-x:var(--sp-3); --creation-y:var(--sp-2); --creation-gap:var(--sp-2); }
}
.transcribe-host { container: transcribe / inline-size; width: 100%; min-width: 0; }
.gp-tab { font-weight:600; }
@media(max-width:1000px){.group-tabs{gap:var(--sp-1);padding-inline:10px}.gp-tab{padding-inline:9px}}
</style>
