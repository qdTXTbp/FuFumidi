<script setup>
import { computed } from 'vue';
import Icon from './Icon.vue';
import { t } from '../core/i18n.js';
import { sfxConfig, applySfxScheme, previewSfx, resetSfx, setSfxCategory,
  setSfxEnabled, setSfxEvent, setSfxMaster, saveSfxConfig } from '../core/sfx.js';

const categories = computed(() => [
  {id:'ui', label:t('界面交互'), icon:'music', sounds:[
    ['click',t('点击')],['navigate',t('导航')],['toggle',t('开启')],['toggle_off',t('关闭')],['adjust',t('调节')],
  ], switches:[['adjust',t('调节反馈')]]},
  {id:'task',label:t('任务通知'),icon:'task', sounds:[
    ['notify',t('任务开始')],['success',t('成功')],['error',t('失败')],
  ]},
  {id:'chime',label:t('转录完成'),icon:'transcribe',sounds:[
    ['complete_bright',t('清亮')],['complete_soft',t('柔和')],['complete_short',t('短促')],
  ], switches:[]},
]);
const schemes = computed(() => [['light',t('轻量')],['standard',t('标准')],['immersive',t('沉浸')]]);
const masterPct = computed({
  get:()=>Math.round(sfxConfig.master*100),
  set:v=>setSfxMaster(v/100),
});
function pct(id) { return Math.round(sfxConfig.categories[id].volume * 100); }
function adjust(id,event) { setSfxCategory(id,{volume:event.target.valueAsNumber / 100}); }
function audible(id,key) {
  return sfxConfig.enabled && sfxConfig.master>0 && sfxConfig.categories[id].enabled &&
    sfxConfig.categories[id].volume>0 && sfxConfig.events[key]!==false;
}
function audition(id,key) {
  if (id === 'chime') saveSfxConfig({chimeStyle:key.slice(9),scheme:'custom'});
  previewSfx(key,id);
}
</script>

<template>
  <section class="sound-settings" data-no-sfx>
    <header>
      <b>{{t('音效')}}</b>
      <label><input type="checkbox" :checked="sfxConfig.enabled" @change="setSfxEnabled($event.target.checked)"/>{{t('启用音效')}}</label>
    </header>
    <div class="ss-block">
      <div class="ss-row">
        <b>{{t('总音量')}}</b>
        <input type="range" min="0" max="100" v-model.number="masterPct" :aria-label="t('总音量')" />
        <output>{{masterPct}}%</output>
      </div>
      <div class="ss-controls" role="group" :aria-label="t('方案')">
        <button v-for="[id,label] in schemes" :key="id" class="btn sm"
          :aria-pressed="sfxConfig.scheme===id" @click="applySfxScheme(id)">{{label}}</button>
        <small v-if="sfxConfig.scheme==='custom'" class="muted">{{t('自定义')}}</small>
        <button class="btn sm ghost restore" @click="resetSfx">{{t('恢复默认')}}</button>
      </div>
    </div>

    <div v-for="cat in categories" :key="cat.id" class="ss-block">
      <div class="ss-row">
        <label><input type="checkbox" :checked="sfxConfig.categories[cat.id].enabled"
          @change="setSfxCategory(cat.id,{enabled:$event.target.checked})"/><Icon :name="cat.icon" :size="14"/>
          <b>{{cat.label}}</b>
        </label>
        <input type="range" min="0" max="100" :value="pct(cat.id)" :aria-label="cat.label" @input="adjust(cat.id,$event)"/>
        <output>{{pct(cat.id)}}%</output>
      </div>
      <div class="ss-controls" role="group" :aria-label="cat.id==='chime'?t('转录完成提示音风格'):cat.label">
        <span class="muted">{{cat.id==='chime'?t('选择并试听'):t('试听')}}</span>
        <button v-for="[name,label] in cat.sounds" :key="name" class="btn sm" :data-sfx-preview="name"
          :aria-pressed="cat.id==='chime'?name==='complete_'+sfxConfig.chimeStyle:undefined"
          :disabled="cat.id!=='chime'&&!audible(cat.id,name)" @click="audition(cat.id,name)">
          <Icon v-if="audible(cat.id,name)" name="play" :size="11"/>{{label}}
        </button>
      </div>
      <div v-if="cat.id!=='chime'" class="ss-controls">
        <label v-for="[name,label] in cat.switches || cat.sounds" :key="name">
          <input type="checkbox" :checked="sfxConfig.events[name]" @change="setSfxEvent(name,$event.target.checked)"/>{{label}}
        </label>
      </div>
    </div>
  </section>
</template>

<style scoped>
.sound-settings,.ss-block { display:flex; flex-direction:column; gap:var(--sp-3); min-width:0; }
.sound-settings { font-size:var(--fs-sm); }
header,.ss-row,.ss-controls,label { display:flex; align-items:center; gap:var(--sp-2); }
header { justify-content:space-between; }
header b { font-size:var(--fs-lg); }
.ss-block { padding:var(--sp-3); background:var(--surface); border:1px solid var(--hairline); border-radius:var(--r-lg); }
input { accent-color:var(--accent); margin:0; }
input[type=range] { min-width:40px; flex:1; }
label { gap:var(--sp-1); cursor:pointer; }
label :deep(svg) { color:var(--accent); }
.ss-row>label,.ss-row>b { min-width:8em; }
.ss-row output { text-align:right; width:4em; font-family:var(--font-num); color:var(--accent); }
.ss-controls { flex-wrap:wrap; }
.ss-controls .btn.sm { font-size:var(--fs-sm); padding:4px 9px; }
.ss-controls .btn[aria-pressed=true] { color:var(--accent); border-color:transparent; background:var(--accent-dim); }
.ss-controls .restore { margin-left:auto; }
</style>
