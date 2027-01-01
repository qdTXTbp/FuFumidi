<script setup>
import { computed } from 'vue';
import { t } from '../../core/i18n.js';
const props=defineProps({info:Object,disabled:Boolean});
const choice=defineModel({type:String,default:''});
const current=computed(()=>choice.value || props.info?.precision || 'auto');
const options=computed(()=>[{id:'auto'},...(props.info?.precisions||[])]);
const selected=computed(()=>options.value.find(v=>v.id===current.value));
const shared=computed(()=>options.value[1] && options.value[1].bytes-options.value[1].unique);
const size=n=>n>=1e9?(n/1e9).toFixed(2)+' GB':Math.ceil(n/1e6)+' MB';
</script>
<template>
  <fieldset class="precision" :disabled="disabled">
    <legend>{{ t('模型精度') }}</legend>
    <div class="choices">
      <label v-for="item in options" :key="item.id" :class="{active:current===item.id}">
        <input type="radio" :checked="item.id===current" :value="item.id" @change="choice=item.id">
        <b>{{ item.id==='auto'?t('自动'):item.id.toUpperCase() }}</b>
        <small>{{ item.id==='auto'?t('按硬件推荐'):item.remaining===0?t('已安装'):size(item.unique) }}</small>
      </label>
    </div>
    <div v-if="shared" class="estimate" aria-live="polite">
      <span>{{ t('共享组件') }} {{ size(shared) }} · {{ t('已安装的文件可复用') }}</span>
      <strong v-if="selected?.bytes">{{ selected.remaining?t('预计还需下载')+' '+size(selected.remaining):t('已安装') }}</strong>
    </div>
    <small v-if="current!=='auto'">{{ t('手动选择需显卡支持，切换后重启作曲服务生效。') }}</small>
  </fieldset>
</template>
<style scoped>
.precision{min-width:0;padding:0;border:none;margin:0;color:var(--text)}
legend{font-weight:600;padding:0;margin-bottom:10px}
.choices{display:grid;grid-template-columns:repeat(auto-fit,minmax(100px,1fr));gap:var(--sp-2)}
label{position:relative;cursor:pointer;display:grid;gap:var(--sp-1);padding:14px 11px;border:1px solid var(--hairline);border-radius:var(--r-md);background:var(--surface);transition:background .15s,border-color .15s}
label:hover,.active{border-color:var(--accent)}
.active{background:color-mix(in srgb,var(--accent) 14%,var(--surface))}
label:focus-within{outline:2px solid var(--accent);outline-offset:2px}
input{position:absolute;right:8px;top:10px;accent-color:var(--accent);width:14px;height:14px}
b{font-size:var(--fs-md)}small,.estimate{font-size:var(--fs-sm);color:var(--text2)}
.estimate{display:flex;gap:var(--sp-2) var(--sp-4);flex-wrap:wrap;justify-content:space-between;margin:10px 0 4px;font-variant-numeric:tabular-nums}
strong{color:var(--text)}
fieldset:disabled label{cursor:default}
</style>
