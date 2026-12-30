<script setup>
import { computed,ref,onBeforeUnmount,onDeactivated,watch } from 'vue';
import { t } from '../core/i18n.js';
import { stageStyles,updateStyle } from '../stores/stoneScene.js';
import { styles,scenePrefs } from '../core/viz/scenes/settings.js';
import NumSlider from './NumSlider.vue';

const props=defineProps({scene:{type:String,required:true},disabled:Boolean});
const emit=defineEmits(['panel-close']);
const item=computed(()=>stageStyles.value[props.scene]);
const names={
  original:'原版',ivory:'象牙石雕',opera:'暖色歌剧院',obsidian:'黑曜石金属',
  dynamic:'随乐句变换',dawn:'晨曦',day:'晴空',sunset:'晚霞',night:'星夜',
  aurora:'极光丝带',galaxy:'星河流光',crystal:'水晶光轨',
};
const colors={follow:'跟随瀑布流',original:'原版色板',track:'按音轨',pitch:'按音高',vel:'按力度'};
const grades={auto:'自动',high:'精美',medium:'均衡',low:'性能'};
const trigger=ref(null),panel=ref(null),opened=ref(false);
function change(patch){if(!props.disabled)updateStyle(props.scene,patch);}
function place(){
  if(!opened.value||!panel.value||!trigger.value)return;
  const b=trigger.value.getBoundingClientRect(), pop=panel.value;
  const x=Math.max(8,Math.min(innerWidth-8-pop.offsetWidth,b.right-pop.offsetWidth));
  const y=b.bottom+6+pop.offsetHeight<innerHeight?b.bottom+6:Math.max(8,b.top-pop.offsetHeight-6);
  pop.style.left=x+'px';pop.style.top=y+'px';
}
function onToggle(event){
  opened.value=event.newState==='open' && !!panel.value?.isConnected;
  if(opened.value){
    place();window.addEventListener('resize',place);window.addEventListener('scroll',place,true);
  }else {
    detach();
    if(panel.value?.isConnected)emit('panel-close');
  }
}
function detach(){
  window.removeEventListener('resize',place);window.removeEventListener('scroll',place,true);
}
function close(){
  if(panel.value?.isConnected)panel.value.hidePopover?.();
  opened.value=false;detach();
}
function toggle(){
  if(opened.value){close();return;}
  if(!panel.value?.isConnected||props.disabled)return;
  panel.value.showPopover();
  opened.value=true;place();
}
watch([()=>props.scene,()=>props.disabled,()=>item.value.style],close);
onBeforeUnmount(close);onDeactivated(close);
</script>
<template>
  <div class="scene-style" :data-scene="scene">
    <select data-stage-style class="select-input" :aria-label="t('舞台风格')" :disabled="disabled"
      :value="item.style" @change="change({style:$event.target.value})">
      <option v-for="style in styles[scene]" :key="style" :value="style">{{ t(names[style]) }}</option>
    </select>
    <template v-if="item.style!=='original'">
      <button ref="trigger" type="button" class="chip-btn" data-stage-options :aria-expanded="opened" :disabled="disabled"
        @click="toggle">{{ t('画质与配色') }}</button>
      <div ref="panel" popover="auto" role="group" class="scene-panel" :aria-label="t('画质与配色')" @toggle="onToggle"
        @keydown.esc.stop.prevent="close();trigger?.focus()">
        <div class="scene-head"><strong>{{t(names[item.style])}}</strong>
          <button type="button" class="chip-btn" @click="change({...scenePrefs(scene),style:item.style})">{{t('重置参数')}}</button>
        </div>
        <label>{{t('舞台配色')}}
          <select data-stage-color class="select-input" :value="item.stageColor" @change="change({stageColor:$event.target.value})">
            <option v-for="(name,key) in colors" :value="key" :key="key">{{t(name)}}</option>
          </select>
        </label>
        <label>{{t('画质')}}
          <select class="select-input" data-stage-quality :value="item.quality" @change="change({quality:$event.target.value})">
            <option v-for="(name,key) in grades" :value="key" :key="key">{{t(name)}}</option>
          </select>
        </label>
        <template v-if="scene!=='classic'">
          <div v-for="k in ['glow','particles']" :key="k" class="scene-range">
            <span>{{t(k==='glow'?'柔光':'粒子量')}}</span>
            <NumSlider :model-value="Math.round(item[k]*100)" :min="0" :max="200" :step="5"
              :aria-label="t(k==='glow'?'柔光':'粒子量')" :default-value="100" unit="%" defer
              :disabled="k==='particles' && item.reducedMotion" @update:model-value="change({[k]:$event/100})"/>
          </div>
        </template>
        <label v-if="scene==='trail'">{{t('只连接同一声部')}}
          <input type="checkbox" :checked="item.byVoice" @change="change({byVoice:$event.target.checked})">
        </label>
        <label>{{t('减少动效')}}
          <input type="checkbox" :checked="item.reducedMotion" @change="change({reducedMotion:$event.target.checked})">
        </label>
        <small class="muted">{{t('自动画质仅在播放时调节，导出使用精美档。')}}</small>
      </div>
    </template>
  </div>
</template>
<style scoped>
.scene-style { display:inline-flex; align-items:center; gap:var(--sp-2); flex-wrap:wrap; min-width:0; }
.scene-style>.select-input { width:auto; min-width:7.5em; }
.scene-panel {
  position:fixed; margin:0; inset:auto; box-sizing:border-box; color:var(--ink);
  background:var(--surface); border:1px solid var(--hairline); padding:var(--sp-4);
  border-radius:var(--r-md); box-shadow:var(--shadow-float,0 10px 42px var(--hairline));
  width:min(330px,calc(100vw - 16px)); max-height:calc(100vh - 16px); overflow:auto;
  overscroll-behavior:contain; font-size:var(--fs-sm);
}
.scene-panel:popover-open { display:grid; gap:var(--sp-3); }
.scene-panel label,.scene-head,.scene-range {
  display:flex; align-items:center; justify-content:space-between; gap:var(--sp-3); min-width:0;
}
.scene-head { padding-bottom:var(--sp-2); border-bottom:1px solid var(--hairline); }
.scene-panel select { width:62%; min-width:0; }
.scene-panel label { cursor:pointer; }
.scene-range span { flex-shrink:0; }
.scene-range :deep(.numslider) { flex:1; min-width:0; }
.scene-panel small { line-height:1.5; }
</style>
