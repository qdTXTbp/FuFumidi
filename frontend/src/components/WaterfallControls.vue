<script setup>
import { computed } from 'vue';
import { t } from '../core/i18n.js';
import { useVizBgStore } from '../stores/vizbg';
import { styles, applyStyle } from '../core/viz/state/waterfall-style.js';
defineProps({ compact:Boolean, tier:{type:Number,default:2}, fallback:Boolean });
const store = useVizBgStore();
const fx = computed(() => store.bg.fx);
const levels = [['low','流畅'], ['medium','均衡'], ['high','电影级']];
const sliders = [
  ['keyFill','白键亮度',0,150,1,'%','keys3d'],
  ['keySpec','键面反射',0,100,1,'%','keys3d'],
  ['ivoryRoughness','白键粗糙度',5,95,1,'%','keys3d'],
  ['ebonyRoughness','黑键粗糙度',5,95,1,'%','keys3d'],
  ['keyAO','环境遮蔽',0,100,1,'%','keys3d'],
  ['keyShadow','投影强度',0,100,1,'%','keys3d'],
  ['keySpill','邻键溢光',0,100,1,'%','keys3d'],
  ['afterglow','余光',0,600,10,' ms'],
  ['bloom','泛光',0,1.2,.01,'%',null,100],
  ['columnWidth','音柱宽度',40,100,1,'%'],
  ['partScale','粒子密度',0,1.6,.05,'%', 'particles',100],
  ['trailMs','粒子拖尾',0,800,10,' ms', 'particles'],
  ['manualVolume','手弹音量',0,100,1,'%'],
  ['manualVelocity','手弹力度',1,127,1,''],
];
function choose(id,stage = !fx.value.calm) {
  store.setFxPatch(applyStyle(id,stage));
}
function resetStyle() {
  store.setFxPatch({...applyStyle(fx.value.waterfallStyle), columnWidth:78, keyFill:100, keySpec:35, keyShadow:65,
    keyAO:85, ivoryRoughness:38, ebonyRoughness:22, rings:true, keySpill:45, afterglow:160, keyLight:true, noteAlpha:1, bloomThr:.5});
}
</script>
<template>
  <section class="waterfall-ui" :class="{compact}">
    <div class="preset-row" role="group" :aria-label="t('音符主题')">
      <button v-for="s in styles" :key="s.id" :aria-pressed="s.id===fx.waterfallStyle"
              class="preset" :class="s.id" :style="{'--first':s.colors[0],'--second':s.colors[1]}"
              @click="choose(s.id)">
        <span class="sample" aria-hidden="true"><i/><i/><i/><i/><i/></span>
        {{ t(s.label) }}
      </button>
    </div>
    <div class="choices">
      <template v-if="!compact">
        <button :aria-pressed="fx.calm" @click="choose(fx.waterfallStyle,false)">{{ t('清晰演奏') }}</button>
        <button :aria-pressed="!fx.calm" @click="choose(fx.waterfallStyle,true)">{{ t('舞台效果') }}</button>
        <button class="reset" @click="resetStyle">{{ t('重置主题') }}</button>
      </template>
      <label v-if="!compact">{{ t('实时画质') }}
        <select :value="fx.performanceTier" @change="store.setFxAny('performanceTier',$event.target.value)">
          <option value="auto">{{ t('自动') }} · {{ t(levels[tier][1]) }}</option>
          <option v-for="[id,label] in levels" :key="id" :value="id">{{ t(label) }}</option>
        </select>
      </label>
      <label>{{ t('导出画质') }}
        <select :value="fx.exportTier" @change="store.setFxAny('exportTier',$event.target.value)">
          <option v-for="[id,label] in levels" :key="id" :value="id">{{ t(label) }}</option>
        </select>
      </label>
    </div>
    <template v-if="!compact">
      <div class="choices">
        <label v-for="[key,label] in [['fullRange','全部 88 键'],['calm','减少动态效果'],['rings','冲击环']]" :key="key">
          <input type="checkbox" :checked="fx[key]" @change="store.setFx(key,$event.target.checked)">{{ t(label) }}
        </label>
        <span v-if="fallback" role="status">{{ t('3D 不可用，已启用平面键盘') }}</span>
        <template v-else-if="fx.keys3d && fx.keysOn">
          <button :aria-pressed="fx.persp===0" @click="store.setFxAny('persp',0)">{{ t('正俯视') }}</button>
          <button :aria-pressed="fx.persp===.4" @click="store.setFxAny('persp',.4)">{{ t('轻斜视') }}</button>
          <input type="range" :aria-label="t('键盘透视')" min="0" max="1" step=".05" :value="fx.persp"
                 @input="store.setFxAny('persp',+$event.target.value)"/>
        </template>
      </div>
      <details>
        <summary>{{ t('光影、粒子与手弹') }}</summary>
        <div class="control-grid">
          <label v-for="[key,name,min,max,step,unit,needs,mult] in sliders" :key="key">
            <span>{{ t(name) }}</span><output>{{ Math.round(fx[key]*(mult||1)) }}{{ unit }}</output>
            <input type="range" :aria-label="t(name)" :min="min" :max="max" :step="step" :value="fx[key]"
                   :disabled="needs && (!fx[needs] || (needs==='particles' && fx.calm) || (needs==='keys3d' && fallback))"
                   @input="store.setFxAny(key,+$event.target.value)"/>
          </label>
        </div>
      </details>
    </template>
  </section>
</template>
<style scoped>
.waterfall-ui { display:grid; gap:var(--sp-3); padding:var(--sp-3); border-bottom:1px solid var(--hairline); font-size:var(--fs-sm); color:var(--text); }
.preset-row { display:grid; grid-template-columns:repeat(5,minmax(0,1fr)); gap:var(--sp-2); }
.waterfall-ui button { cursor:pointer; font:inherit; color:inherit; background:var(--surface); border:1px solid var(--hairline); border-radius:var(--r-sm); padding:4px 8px; }
.waterfall-ui button:hover { border-color:var(--accent); }
.waterfall-ui button[aria-pressed="true"] { color:var(--accent); border-color:var(--accent); background:color-mix(in srgb,var(--accent) 11%,var(--surface)); }
.waterfall-ui .preset { display:grid; justify-items:stretch; padding:3px 3px 5px; gap:var(--sp-1); }
.sample { position:relative; overflow:hidden; border-radius:calc(var(--r-sm) / 2); height:46px; background:radial-gradient(ellipse at 44% 110%,color-mix(in srgb,var(--first) 42%,black),color-mix(in srgb,var(--first) 13%,black) 68%); }
.sample::after { content:''; position:absolute; inset:auto 0 4px; height:1px; background:var(--first); box-shadow:0 0 6px var(--first); }
.sample i { position:absolute; width:9%; background:var(--first); height:54%; bottom:5px; left:17%; border-radius:var(--r-pill); box-shadow:inset 0 0 2px white,0 0 7px var(--first); }
.sample i:nth-child(2) { bottom:70%; height:22%; left:32%; }
.sample i:nth-child(3) { left:46%; bottom:5px; height:28%; }
.sample i:nth-child(4) { left:65%; bottom:29%; height:42%; background:var(--second); box-shadow:0 0 9px var(--second); }
.sample i:nth-child(5) { left:79%; bottom:75%; height:54%; background:var(--second); }
.crystal i { clip-path:polygon(30% 0,70% 0,100% 15%,100% 85%,70% 100%,30% 100%,0 85%,0 15%); }
.ember i { clip-path:polygon(50% 0,100% 80%,85% 100%,20% 100%,0 80%); }
.ribbon i { width:5%; border-radius:var(--r-sm); }
.aurora i { background:linear-gradient(var(--second),var(--first)); }
.dust .sample::before { content:''; position:absolute; inset:0; background:radial-gradient(circle,var(--second) .5px,transparent 1px) 2px 4px/9px 13px; opacity:.74; }
.choices, .choices label { display:flex; flex-wrap:wrap; align-items:center; gap:var(--sp-2); }
.choices label { margin-right:6px; color:var(--text2); }
.choices select { padding:4px 6px; color:var(--text); background:var(--surface); border-radius:var(--r-sm); border:1px solid var(--hairline); }
.choices input[type=range] { width:74px; flex:1; }
.waterfall-ui input { accent-color:var(--accent); cursor:pointer; margin:0; }
.waterfall-ui .reset { margin-left:auto; background:transparent; border-color:transparent; color:var(--text2); }
summary { cursor:pointer; font-weight:600; }
.control-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(155px,1fr)); margin-top:10px; gap:var(--sp-2) var(--sp-5); }
.control-grid label { display:grid; grid-template-columns:1fr auto; gap:calc(var(--sp-1) / 2); }
.control-grid label:has(:disabled) { opacity:.48; }
.control-grid output { font-variant-numeric:tabular-nums; color:var(--text2); }
.control-grid input { width:100%; grid-column:1/-1; }
.compact { padding:0; border:0; grid-template-columns:repeat(auto-fit,minmax(min(290px,100%),1fr)); }
.compact .sample { height:26px; }
</style>
