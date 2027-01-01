<script setup>
import { reduceViewMotion, warmView } from '../core/view-switch.js';
import { h, ref, watch, nextTick, defineAsyncComponent, onDeactivated, onBeforeUnmount } from 'vue';
import { t } from '../core/i18n.js';
import { label } from '../core/rhythm/labels.js';
import { useRhythm } from '../components/rhythm/useRhythm.js';
import Icon from '../components/Icon.vue';
import RhythmBackdrop from '../components/rhythm/RhythmBackdrop.vue';
import { libraryInk } from '../core/rhythm/library-art.js';
import RhythmLibrary from '../components/rhythm/RhythmLibrary.vue';
import RhythmSequence from '../components/rhythm/RhythmSequence.vue';
import RhythmStage from '../components/rhythm/RhythmStage.vue';
import RhythmResult from '../components/rhythm/RhythmResult.vue';
const pageLoaders = {
  themes: () => import('../components/rhythm/RhythmThemes.vue'),
  studio: () => import('../components/rhythm/RhythmStudio.vue'),
  community: () => import('../components/rhythm/RhythmCommunity.vue'),
  history: () => import('../components/rhythm/RhythmHistory.vue'),
};
const pages = { library: RhythmLibrary };
// Keep a real panel in the accessibility tree during the first lazy import.
for (const [id, loader] of Object.entries(pageLoaders)) {
  pages[id] = defineAsyncComponent({
    loader, delay: 0,
    loadingComponent: () => h('div', { class: 'rh-empty', role: 'status', 'aria-busy': 'true' },
      [h(Icon, { name: icons[id], size: 18 }), ' ', label(id), ' · ', t('加载中…')]),
  });
}
const icons={library:'music',themes:'palette',studio:'edit',community:'cloud',history:'chart'};
const keys=Object.keys(pages);
const PublishDialog=defineAsyncComponent(()=>import('../components/rhythm/RhythmSubmit.vue'));
const Settings=defineAsyncComponent(()=>import('../components/rhythm/RhythmSettings.vue'));
const Guide=defineAsyncComponent(()=>import('../components/rhythm/RhythmGuide.vue'));
const r=useRhythm();
const guide=ref(false),wide=ref(false),panel=ref(null);
r.showGuide=showGuide;
function enlarge(){
  wide.value=!wide.value;
  nextTick(()=>{
    const selected=view.value?.querySelector('[aria-selected="true"]');
    selected?.scrollIntoView({block:'nearest',inline:'nearest'});
    if(wide.value&&!view.value?.contains(document.activeElement))selected?.focus({preventScroll:true});
  });
}
function escape(e){
  if(e.code!=='Escape'||!wide.value||e.defaultPrevented||r.run||r.result||r.settingsPage||guide.value||
    document.querySelector('dialog[open],[role="dialog"][aria-modal="true"]'))return;
  wide.value=false;
}
// A fading game is still in the document. Stop it from presenting itself as
// a live modal or receiving keys after control returns to the song selector.
function retireOverlay(el){
  const owned=el.contains(document.activeElement)||document.activeElement===document.body;
  el.inert=true;
  el.removeAttribute('aria-modal');
  for(const modal of el.querySelectorAll('[aria-modal=true]'))modal.removeAttribute('aria-modal');
  if(!owned)return;
  nextTick(()=>{
    if(!r.active||r.run||r.result||r.pending||r.settingsPage||guide.value||
       document.querySelector('dialog[open],[aria-modal=true]'))return;
    if(document.activeElement!==document.body&&!el.contains(document.activeElement))return;
    panel.value?.querySelector('.ld-page')?.focus({preventScroll:true});
  });
}
function showGuide(){
  r.stopListening();guide.value=true;
}
function options(page){
  guide.value=false;
  r.stopListening();
  if(page)r.settingsPage=page;
}
const visible=ref(false),view=ref(null);
let timer;
watch(()=>r.loading||r.preparing,busy=>{
  clearTimeout(timer);visible.value=false;
  if(busy)timer=setTimeout(()=>{visible.value=true;},270);
});
// Do not keep the previous section alive while a new song or chart is loading.
// Animate the container only, so the play clock and input targets stay independent.
let arrival,turn;
function clearMotion(){
  arrival?.cancel();turn?.cancel();
  arrival=turn=null;
}
function enterSection(key){
  if(key===r.tab)return;
  r.playCue?.('select');
  r.setTab(key);
}
watch(()=>r.tab,async(key,previous)=>{
  clearMotion();
  await nextTick();
  if(key!==r.tab||!r.active)return;
  const main=view.value?.closest('.app-main');
  if(main)main.scrollTop=0;
  if(panel.value){
    panel.value.scrollTop=0;
    if(!r.o.reduceMotion&&!r.run&&!r.result&&!reduceViewMotion(document)){
      const direction=keys.indexOf(key)>keys.indexOf(previous)?1:-1;
      const easing='cubic-bezier(.18,.8,.22,1)';
      arrival=panel.value.animate([
        {opacity:.86},
      {opacity:1}
      ],{duration:140,easing});
      turn=view.value?.querySelector('.rh-brand-disc')?.animate([
        {rotate:direction*-52+'deg',scale:'.9'},
        {rotate:'0deg',scale:'1'}
      ],{duration:380,easing});
    }
  }
  view.value?.querySelector('.rh-tabs [aria-selected="true"]')?.scrollIntoView({block:'nearest',inline:'nearest'});
});
watch(()=>r.o.reduceMotion,on=>{if(on)clearMotion();});
function reset(){clearMotion();clearTimeout(timer);guide.value=false;r.settingsPage='';}
onDeactivated(reset);
onBeforeUnmount(reset);
function navigate(e,i){
  const n={ArrowLeft:(i+keys.length-1)%keys.length,ArrowRight:(i+1)%keys.length,Home:0,End:keys.length-1}[e.key];
  if(n==null)return;
  e.preventDefault();enterSection(keys[n]);
  e.currentTarget.parentElement.querySelectorAll('[role="tab"]')[n]?.focus({preventScroll:true});
}
</script>
<template>
  <div ref="view" class="group-page rh-scope rh-page" :data-guide-options="!!r.settingsPage" :data-guide-run="!!r.run" :data-guide-keys="!!guide" :class="{'rh-expanded':wide,'rh-still':r.o.reduceMotion||r.run||r.result}"
    :data-section="r.tab" :style="libraryInk" @keydown="escape">
    <RhythmBackdrop/>
    <div class="rh-toolbar" :inert="r.run||r.result?true:undefined">
      <svg class="rh-brand-disc" aria-hidden="true" viewBox="0 0 44 44" width="32" height="32">
        <path fill="currentColor" fill-rule="evenodd" d="M21 1a20 20 0 1 0 0 40 20 20 0 0 0 0-40M21 11a10 10 0 1 0 0 20 10 10 0 1 0 0-20M21 15a6 6 0 1 0 0 12 6 6 0 1 0 0-12M21 19a2 2 0 1 0 0 4 2 2 0 1 0 0-4"/>
        <path stroke="var(--lib-ink)" fill="none" stroke-width="1.6" d="M5 15Q7 9 14 5m-6 11q2-5 7-8m-4 9q2-4 6-6"/>
        <path fill="var(--lib-lemon)" stroke="var(--lib-ink)" stroke-width="1.8" d="M33 19q2 11 11 13-9 1-11 12-2-11-12-12 10-2 12-13Z"/>
      </svg>
    <div class="group-tabs rh-tabs" role="tablist" :aria-label="t('音游')" v-slide-tabs>
      <button v-for="(key,i) in keys" :key="key" :class="['gp-tab',{on:key===r.tab}]" role="tab"
        :tabindex="r.tab===key?0:-1" :aria-selected="key===r.tab" :id="'rh-tab-'+key" aria-controls="rh-panel"
        @pointerenter="warmView(pageLoaders[key])" @focus="warmView(pageLoaders[key])"
              @keydown="navigate($event,i)" data-no-sfx @click="enterSection(key)"><Icon :name="icons[key]" :size="15"/>{{label(key)}}</button>
    </div>
    <div class="rh-tools">
      <button type="button" class="rh-tool" @click="showGuide" :aria-label="t('演奏指南')" :title="t('演奏指南')" :disabled="!r.ready" data-rhythm-guide><Icon name="help" :size="18"/></button>
      <button type="button" class="rh-tool" @click="options('basic')" :aria-label="t('演奏设置')" :title="t('演奏设置')" :disabled="!r.ready" data-rhythm-options><Icon name="gear" :size="18"/></button>
      <div class="rh-split" aria-hidden="true"></div>
      <button class="rh-tool rh-expand" :aria-label="wide?t('退出大屏'):t('大屏模式')" :title="wide?t('退出大屏'):t('大屏模式')" :aria-pressed="wide" @click="enlarge">
        <Icon :name="wide?'back':'expand'" :size="18"/>
      </button>
    </div>
    </div>
      <div class="rh-body" ref="panel" :class="{'rh-vinyl':r.tab==='library'}" :inert="r.run||r.result?true:undefined" id="rh-panel" role="tabpanel" :aria-labelledby="'rh-tab-'+r.tab">
      <div v-if="r.error" class="rh-feedback" role="alert">
        <Icon name="warn" :size="17"/><span>{{r.error}} <template v-if="r.conflict">· {{t('小节')}} {{r.conflict}}</template></span>
        <button v-if="r.relink||r.music?.recording" class="rh-btn" @click="r.relinkRecording">{{t('检查关联')}}</button>
        <button class="rh-btn text icon rh-push" :aria-label="t('关闭')" @click="r.error=''"><Icon name="close"/></button>
      </div>
      <div class="rh-feedback" role="status" v-if="visible">
        <span>{{r.loading?t('分析 MIDI'):t('生成谱面')}} · {{r.progress}}%</span><progress :value="r.progress" max="100"></progress>
        <button class="rh-btn text rh-push" @click="r.pauseAnalysis">{{r.paused?t('继续'):t('暂停')}}</button>
        <button class="rh-btn text" @click="r.cancel">{{t('取消')}}</button>
      </div>
      <component :is="pages[r.tab]" v-if="r.ready"/>
      <div v-else class="rh-empty">{{t('正在准备曲库')}}</div>
    </div>
    <Guide v-if="guide&&r.active&&!r.run&&!r.result" @close="options('')" @options="options"/>
    <Settings v-if="r.active&&r.settingsPage&&!r.run&&!r.result" :r="r" @close="r.settingsPage=''"/>
    <PublishDialog v-if="r.active&&r.publishForm" :source="r.publishForm" @close="r.publishForm=null"/>
    <RhythmSequence v-if="r.pending&&r.active" />
    <Teleport to="body">
      <Transition name="rh-fade" mode="out-in" @before-leave="retireOverlay">
        <RhythmStage v-if="r.run" :key="r.run.key" :run="r.run" @leave="r.leave" @restart="r.retry" @finish="r.finish"/>
        <RhythmResult v-else-if="r.result"/>
      </Transition>
    </Teleport>
  </div>
</template>
<style src="../styles/rhythm.css"></style>
<style src="../styles/rhythm-hall.css"></style>
