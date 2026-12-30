<script setup>
import {computed,onMounted,ref} from 'vue';
import {useCreationStore} from '../../stores/creation.js';
import {t} from '../../core/i18n.js';
import Icon from '../Icon.vue';

const props=defineProps({returnLabel:String});
const c=useCreationStore();
const description=computed(()=>c.opened?t('返回页面')+' · '+props.returnLabel:
  [t('创作工程'),t('校对与编排'),c.project?.name].filter(Boolean).join(' · '));
const input=ref();
const number=computed(()=>c.project?.versions.indexOf(c.version)+1||0);
onMounted(()=>c.ready());
async function pick(e){
  const file=e.target.files[0];e.target.value='';
  if(!file)return;
  c.open();
  if(/\.fuflow$/i.test(file.name))return c.openPack(file);
  if(file.size>64*1024**2){c.error='tooLarge';return;}
  try{await c.create({name:file.name,path:window.fuBridge?.pathForFile?.(file)||'',bytes:new Uint8Array(await file.arrayBuffer()),engine:'MIDI'});}
  catch(err){c.error=err.message;}
}
function toggle(){
  if(c.opened){c.opened=false;c.saveLayout();}
  else c.open(c.panel);
}
</script>
<template>
  <div class="cd-header">
    <input ref="input" data-creation-file type="file" hidden accept=".mid,.midi,.fuflow" @change="pick">
    <button class="cd-project" data-creation-open :class="{active:c.opened}" :title="description" :aria-label="description" @click="toggle" :aria-expanded="c.opened">
      <Icon name="layers" :size="15"/>
      <b>{{t('创作工程')}}</b>
      <span v-if="c.project&&!c.opened" class="cd-project-title">{{c.project.name}}</span>
      <small v-if="number">v{{number}}</small>
      <Icon v-if="c.opened" name="back" :size="14"/>
    </button>
    <button data-creation-import class="cd-open" :title="t('打开 MIDI 或工程备份')" :aria-label="t('打开 MIDI 或工程备份')" @click="input.click()" :disabled="c.busy"><Icon name="folder" :size="16"/></button>
  </div>
</template>
<style scoped>
.cd-header{display:flex;align-items:center;margin-left:auto;gap:var(--sp-1);min-width:0;flex-shrink:1}
.cd-header button{display:inline-flex;align-items:center;gap:var(--sp-2);border:1px solid transparent;border-radius:var(--r-md);height:32px;padding:0 9px;color:var(--steel);cursor:pointer;background:transparent;min-width:0}
.cd-header .cd-project{background:var(--surface-soft);max-width:230px}
.cd-header button:hover,.cd-header button.active{background:var(--accent-dim);color:var(--accent)}
.cd-header b{white-space:nowrap;font-size:var(--fs-sm)}
.cd-header .cd-project.active{background:var(--accent);color:var(--on-accent)}
.cd-header .cd-project-title{font-size:var(--fs-xs);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:112px}
.cd-header .cd-project{min-width:max-content}
.cd-header .cd-project:has(.cd-project-title){min-width:104px}
.cd-header .cd-project:focus-visible{outline-offset:-2px}
.cd-header small{font-variant-numeric:tabular-nums}
.cd-header svg,.cd-header .cd-open{flex-shrink:0}
@media(max-width:1140px){.cd-header .cd-project-title,.cd-header small{display:none}.cd-header button{padding:0 5px;gap:var(--sp-1)}.cd-header .cd-project:has(.cd-project-title){min-width:max-content}}
</style>
