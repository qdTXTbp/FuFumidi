<script setup>
import { ref, computed, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { CREATE_TABS as tabs } from '../core/workspace_tabs.js';
import Icon from '../components/Icon.vue';
import ViewTranscribe from './ViewTranscribe.vue';
import ViewConvert from './ViewConvert.vue';
import ViewScoreConvert from './ViewScoreConvert.vue';
import { t } from '../core/i18n.js';
const route = useRoute();
const router = useRouter();
const comps = { transcribe: ViewTranscribe, convert: ViewConvert, score: ViewScoreConvert };
const validTab = (id) => tabs.some(x => x.id === id);
const tab = ref(validTab(String(route.query.tab || '')) ? String(route.query.tab) : tabs[0].id);
const cur = computed(() => comps[tab.value]);
function select(id) {
  if (tab.value === id) return;
  tab.value = id;
  router.replace({ query: { ...route.query, tab: id } });
}
watch([() => route.path, () => route.query.tab], ([path,v]) => {
  if (path !== '/transcode') return;
  const id = String(v || '');
  if (validTab(id)) tab.value = id;
});
</script>
<template>
  <div class="group-page">
    <div class="group-tabs" v-slide-tabs>
      <button v-for="x in tabs" :key="x.id" class="gp-tab" :class="{ on: tab === x.id }" :aria-pressed="tab === x.id" :data-view="x.id" @click="select(x.id)">
        <Icon :name="x.ic" :size="14" /> {{ t(x.label) }}
      </button>
    </div>
    <div class="group-body" :class="{ 'transcribe-host': tab === 'transcribe' }">
      <KeepAlive :max="3"><component :is="cur" /></KeepAlive>
    </div>
  </div>
</template>
<style scoped>
/* .group-page / .group-tabs / .gp-tab 由 styles.css 统一提供 */
.transcribe-host { container: transcribe / inline-size; width: 100%; min-width: 0; }
.gp-tab { font-weight:600; }
</style>
