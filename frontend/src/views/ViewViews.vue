<script setup>
import { navigateWorkspace } from '../core/workspace_tabs.js';
import { ref, computed, watch, provide, inject, nextTick, onDeactivated } from 'vue';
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
  if (bodyKey.value !== 'edit') showPanel('roll');
}
const route = useRoute();
const router = useRouter();
const comps = { edit: ViewEdit, analyze: ViewAnalyze, arrange: ViewArrange, singer: ViewSing, cover: ViewCover, dialogue: ViewDialogue };
// 兼容旧深链：#/views?tab=viz|score → 音乐
if (['viz', 'score'].includes(String(route.query.tab || ''))) router.replace({ path: '/music', query: { ...route.query } });
const validTab = (id) => tabs.some(x => x.id === id);
const tab = ref(validTab(String(route.query.tab || '')) ? String(route.query.tab) : tabs[0].id);
// Keep both editors mounted while they share one playback clock and one undo stack.
const arranging = ref(tab.value === 'edit' && route.query.panel === 'arrange');
const projectOpen = ref(false);
const projectTrigger = ref(null);
onDeactivated(()=>{projectOpen.value=false;});
const bodyKey = computed(() => tab.value === 'edit' && arranging.value ? 'arrange' : tab.value);
const cur = computed(() => comps[bodyKey.value]);
const saveLabel = computed(() => studio.value?.active ? t('保存工程') : arranging.value ? t('另存为工程') : t('保存'));
function save() {
  if (!app.currentSong || studio.value?.lock) return;
  if (studio.value?.active || arranging.value) return studio.value?.saveProject();
  return page.value?.saveMidi?.();
}
async function showPanel(id) {
  await select('edit', id === 'arrange' ? 'arrange' : '');
  if (id === 'roll') {
    await nextTick();
    if (bodyKey.value === 'edit') page.value?.showPiano?.();
  }
}
function select(id, panel) {
  if (id === 'arrange') return showPanel('arrange');
  if (!validTab(id) || (tab.value === id && panel === undefined)) return;
  const query = { ...route.query, tab:id };
  if (id === 'edit' && (panel === 'arrange' || (panel === undefined && arranging.value))) query.panel='arrange';
  else if (query.panel === 'lyrics' || query.panel === 'arrange') delete query.panel;
  if (id !== 'singer') delete query.singTab;
  return router.replace({ query, hash:route.hash });
}
provide('switchWorkspace', select);
watch([() => route.path, () => route.query.tab, () => route.query.panel], ([path,v,mode]) => {
  if (path !== '/views') return;
  const id = String(v || tab.value);
  if (!validTab(id)) return;
  if (id !== tab.value) projectOpen.value=false;
  if (id === 'edit' && v) arranging.value=mode==='arrange';
  tab.value=id;
});
function closeProject(e) {
  if (!projectOpen.value || e.defaultPrevented || e.isComposing ||
      !e.target.closest?.('.studio-heading,.studio-bar') || e.target.closest('[role="dialog"],dialog')) return;
  e.preventDefault();
  e.stopPropagation();
  projectOpen.value=false;
  projectTrigger.value?.focus({preventScroll:true});
}
</script>
<template>
  <div class="group-page studio-host" @keydown.esc="closeProject" :class="{ 'work-edit': tab === 'edit', 'edit-project': tab === 'edit' && projectOpen, 'work-roll': tab === 'singer' && page?.focusRoll, 'roll-only': workModeActive, 'roll-project': tab === 'singer' && page?.projectTools }">
    <header class="studio-heading">
      <div class="group-tabs" v-slide-tabs role="group" :aria-label="t('工作台')" @keydown="navigateWorkspace($event,select)">
        <button v-for="x in tabs" :key="x.id" class="gp-tab" :class="{ on: tab === x.id }" :aria-pressed="tab === x.id" :data-view="x.id" @click="select(x.id)">
          <Icon :name="x.ic" :size="14" /> {{ t(x.label) }}
        </button>
      </div>
      <div v-if="tab==='edit'" class="editor-actions">
        <div class="editor-panels" role="group" :class="{ timeline:arranging }" :aria-label="t('编辑')">
          <button type="button" data-editor-panel="roll" :aria-pressed="!arranging" :title="t('钢琴卷帘')" @click="showPanel('roll')">
            <Icon name="roll" :size="15"/>{{ t('钢琴卷帘') }}
          </button>
          <button type="button" data-editor-panel="arrange" :aria-pressed="arranging" :title="t('编排')" @click="showPanel('arrange')">
            <Icon name="arrange" :size="15"/>{{ t('编排') }}
          </button>
        </div>
        <button ref="projectTrigger" type="button" class="editor-project" data-edit-project :aria-expanded="projectOpen" :title="t('工程')" @click="projectOpen=!projectOpen">
          <Icon name="folder" :size="15"/>{{ t('工程') }}<Icon class="fold" name="chevron" :size="12"/>
        </button>
        <button type="button" class="editor-save" data-edit-save :title="saveLabel" :aria-label="saveLabel" :disabled="!app.currentSong || studio?.lock" @click="save">
          <Icon name="save" :size="15"/>
        </button>
      </div>
      <WorkModeControls :editor="tab==='edit'" />
    </header>
    <StudioBar ref="studio" :midi-editor="tab === 'edit' && !arranging" :vocal-editor="tab === 'singer' ? page?.vocalEditor : null" :vocal-tab="tab === 'singer' || tab === 'cover' || tab === 'dialogue'" @add-midi="addMidiTrack" />
    <KeepAlive :max="tabs.length+1"><component ref="page" :is="cur" :key="bodyKey" /></KeepAlive>
  </div>
</template>
<style scoped>
/* .group-page / .group-tabs / .gp-tab 由 styles.css 统一提供 */
.studio-host { min-width:0; overflow-anchor:none; container:workbench / inline-size; }
.studio-host > :deep(.studio-bar) { flex:none; }
.studio-heading {
  position:sticky; top:0; z-index:30; display:flex; flex-wrap:wrap;
  align-items:center; flex:none; gap:var(--sp-1) var(--sp-2); min-width:0;
  container:studio-heading / inline-size;
}
.studio-heading .group-tabs { min-width:0; flex:1 1 max-content; overflow-x:auto; }
.studio-host .gp-tab { font-weight:600; }
.studio-host.work-edit:not(.edit-project) > :deep(.studio-bar),
.studio-host.work-roll.roll-only > .studio-heading,
.studio-host.work-roll:not(.roll-project) > :deep(.studio-bar) { display:none; }
.studio-host:is(.work-roll,.work-edit) > .studio-heading { padding:var(--sp-1) var(--sp-2); border-bottom:1px solid var(--hairline); }
.studio-host:is(.work-roll,.work-edit) .group-tabs { padding:2px; }
.studio-host:is(.work-roll,.work-edit) .gp-tab { min-height:28px; padding-block:var(--sp-1); }
.studio-host:is(.work-roll,.work-edit) { gap:0; padding:0; }
.studio-host.work-roll > :deep(.sing-page) { scrollbar-gutter:auto; }
.work-edit .studio-heading { background:var(--surface); flex-wrap:nowrap; gap:var(--sp-2); }
.work-edit .group-tabs {
  flex:0 1 auto; min-width:0; background:transparent; border:0; box-shadow:none; padding:0; border-radius:0;
}
.work-edit .studio-heading .gp-tab { flex:none; padding-inline:var(--sp-3); border-radius:var(--r-md); white-space:nowrap; }
.editor-actions,.editor-panels,.editor-actions button { display:flex; align-items:center; justify-content:center; gap:var(--sp-1); }
.editor-actions { flex:none; border-inline-start:1px solid var(--hairline); padding-inline-start:var(--sp-2); }
.editor-actions button {
  appearance:none; border:0; background:transparent; color:var(--text2); padding:0 var(--sp-2);
  min-height:29px; border-radius:var(--r-md); font:inherit; font-size:var(--fs-sm);
  cursor:pointer; white-space:nowrap; font-weight:550;
}
.editor-actions button:focus-visible { outline:2px solid var(--accent); outline-offset:0; }
.editor-actions button:disabled { opacity:.4; cursor:default; }
.editor-actions button:enabled:hover { background:var(--surface-soft); color:var(--ink); }
.editor-actions .editor-save { padding-inline:7px; }
.editor-panels { display:grid; grid-template-columns:1fr 1fr; padding:2px; gap:0; background:var(--surface-muted); border-radius:var(--r-md); isolation:isolate; }
.editor-panels::before {
  content:''; grid-row:1; grid-column:1; height:100%; border-radius:calc(var(--r-md) - 2px);
  background:var(--surface); box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--accent) 38%,transparent),0 1px 3px var(--hairline);
  pointer-events:none;
}
.editor-panels.timeline::before { transform:translateX(100%); }
.editor-panels button { position:relative; grid-row:1; min-height:27px; }
.editor-panels button:first-child { grid-column:1; }
.editor-panels button:last-child { grid-column:2; }
.editor-panels button[aria-pressed=true],.editor-panels button[aria-pressed=true]:hover { color:var(--brand-text); background:transparent; font-weight:650; }
.editor-actions [aria-expanded=true] { background:var(--highlight); color:var(--brand-text); }
.editor-actions .fold { transform:rotate(0); }
.editor-actions [aria-expanded=true] .fold { transform:rotate(180deg); }
@media(prefers-reduced-motion:no-preference){
  .editor-panels::before,.editor-actions .fold { transition:transform .21s cubic-bezier(.2,.85,.2,1); }
  .editor-actions button { transition:color .15s ease,background .15s ease; }
  .edit-project > :deep(.studio-bar) { animation:project-in .16s ease-out; }
}
@keyframes project-in {from{opacity:0;transform:translateY(-5px);}}
@container studio-heading (max-width: 1210px) {
  .work-edit .studio-heading .gp-tab { padding-inline:var(--sp-2); }
}
@container studio-heading (max-width: 1040px) {
  .work-edit .studio-heading .group-tabs { flex:1 1 auto; }
  .work-edit .studio-heading .gp-tab { gap:var(--sp-1); }
}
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
@container workbench (max-width: 990px) { .work-edit .studio-heading { flex-wrap:wrap; } }
@container studio-heading (max-width: 990px) {
  .work-edit .studio-heading .group-tabs { flex-basis:100%; }
  .editor-actions { border:0; padding-inline-start:0; }
}
@container studio-heading (max-width: 680px) {
  .editor-actions { flex:1 0 100%; justify-content:flex-start; }
  .editor-panels { flex:auto; }
}
</style>
