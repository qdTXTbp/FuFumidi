<script setup>
import { ref, watch, nextTick, defineAsyncComponent, onDeactivated } from 'vue';
import { t } from '../core/i18n.js';
import { label } from '../core/rhythm/labels.js';
import { useRhythm } from '../components/rhythm/useRhythm.js';
import Icon from '../components/Icon.vue';
import RhythmLibrary from '../components/rhythm/RhythmLibrary.vue';
import RhythmSequence from '../components/rhythm/RhythmSequence.vue';
import RhythmStage from '../components/rhythm/RhythmStage.vue';
import RhythmResult from '../components/rhythm/RhythmResult.vue';
const pages={
  library:RhythmLibrary,
  world:defineAsyncComponent(()=>import('../components/rhythm/RhythmWorld.vue')),
  studio:defineAsyncComponent(()=>import('../components/rhythm/RhythmStudio.vue')),
  community:defineAsyncComponent(()=>import('../components/rhythm/RhythmCommunity.vue')),
  history:defineAsyncComponent(()=>import('../components/rhythm/RhythmHistory.vue'))
};
const icons={library:'music',world:'spark',studio:'edit',community:'cloud',history:'chart'};
const keys=Object.keys(pages);
const r=useRhythm();
const visible=ref(false),view=ref(null);
let timer;
watch(()=>r.loading||r.preparing,busy=>{
  clearTimeout(timer);visible.value=false;
  if(busy)timer=setTimeout(()=>{visible.value=true;},270);
});
watch(()=>r.tab,async()=>{
  await nextTick();const main=view.value?.closest('.app-main');
  if(main)main.scrollTop=0;
});
onDeactivated(()=>clearTimeout(timer));
function navigate(e,i){
  const n={ArrowLeft:(i+keys.length-1)%keys.length,ArrowRight:(i+1)%keys.length,Home:0,End:keys.length-1}[e.key];
  if(n==null)return;
  e.preventDefault();r.setTab(keys[n]);e.currentTarget.parentElement.children[n]?.focus();
}
</script>
<template>
  <div ref="view" class="group-page rh-scope rh-page">
    <div class="group-tabs rh-tabs" role="tablist" :aria-label="t('音游')" v-slide-tabs>
      <button v-for="(key,i) in keys" :key="key" :class="['gp-tab',{on:key===r.tab}]" role="tab"
        :tabindex="r.tab===key?0:-1" :aria-selected="key===r.tab" :id="'rh-tab-'+key" aria-controls="rh-panel"
        @keydown="navigate($event,i)" @click="r.setTab(key)"><Icon :name="icons[key]" :size="15"/>{{label(key)}}</button>
    </div>
    <div class="rh-body" id="rh-panel" role="tabpanel" :aria-labelledby="'rh-tab-'+r.tab">
      <div v-if="r.error" class="rh-feedback" role="alert">
        <Icon name="warn" :size="17"/><span>{{r.error}} <template v-if="r.conflict">· {{t('小节')}} {{r.conflict}}</template></span>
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
    <RhythmSequence v-if="r.pending&&r.active" />
    <Teleport to="body">
      <Transition name="rh-fade" mode="out-in">
        <RhythmStage v-if="r.run" :key="r.run.key" :run="r.run" @leave="r.leave" @restart="r.retry" @finish="r.finish"/>
        <RhythmResult v-else-if="r.result"/>
      </Transition>
    </Teleport>
  </div>
</template>
<style src="../styles/rhythm.css"></style>
