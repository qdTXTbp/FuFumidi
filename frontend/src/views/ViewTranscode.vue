<script setup>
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
const comps = { transcribe: ViewTranscribe, convert: ViewConvert, score: ViewScoreConvert, format: defineAsyncComponent(() => import('./ViewFormat.vue')) };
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
  <div class="group-page">
    <div class="group-tabs" v-slide-tabs>
      <button v-for="x in tabs" :key="x.id" class="gp-tab" :class="{ on: tab === x.id }" :aria-pressed="tab === x.id" :data-view="x.id" @click="select(x.id)">
        <Icon :name="x.ic" :size="14" /> {{ t(x.label) }}
      </button>
      <CreationHeader/>
    </div>
    <CreationDesk v-if="creation.opened" @route="select"/>
    <div v-show="!creation.opened" class="group-body" :class="{ 'transcribe-host': tab === 'transcribe' }">
      <KeepAlive :max="4"><component :is="cur" /></KeepAlive>
    </div>
  </div>
</template>
<style scoped>
/* .group-page / .group-tabs / .gp-tab 由 styles.css 统一提供 */
.group-body { flex:1; min-height:0; overflow:auto; }
.transcribe-host { container: transcribe / inline-size; width: 100%; min-width: 0; }
.gp-tab { font-weight:600; }
@media(max-width:1000px){.group-tabs{gap:var(--sp-1);padding-inline:10px}.gp-tab{padding-inline:9px}}
</style>
