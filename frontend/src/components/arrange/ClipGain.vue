<script setup>
import {computed,onBeforeUnmount,onDeactivated,ref,watch} from 'vue';
import {pointerDrag} from '../../core/direct-manipulation.js';
import {t} from '../../core/i18n.js';

const props=defineProps({value:Number,revision:Number,disabled:Boolean,height:Number});
const emit=defineEmits(['change','interacting']);
const min=-60,max=24,preview=ref(null),outside=ref(false);
const range=computed(()=>Math.max(8,props.height-26));
const db=computed(()=>preview.value??props.value);
const y=computed(()=>15+(max-db.value)*range.value/(max-min));
const text=computed(()=>t('增益')+' '+db.value.toFixed(1)+' dB');
const limit=value=>Math.max(min,Math.min(max,Math.round(value*10)/10));
function change(value){
  const next=limit(value);
  if(!props.disabled&&Number.isFinite(next)&&next!==props.value)emit('change',next);
}
function clear(){
  preview.value=null;outside.value=false;
  emit('interacting',false);
}
const drag=pointerDrag({
  threshold:2,
  start(e,s){
    if(props.disabled)return false;
    s.root.focus({preventScroll:true});
    emit('interacting',true);
    return {initial:props.value,revision:props.revision,scale:range.value};
  },
  move(e,s){
    const box=s.root.closest('.lanes').getBoundingClientRect();
    const strip=s.root.parentElement.getBoundingClientRect();
    outside.value=s.x<strip.left||s.x>=strip.right||s.y<box.top||s.y>=box.bottom;
    preview.value=limit(s.payload.initial-s.dy*(max-min)/s.payload.scale*(e.shiftKey ? .1 : 1));
  },
  tap:clear,cancel:clear,
  commit(e,s){
    const next=preview.value;
    const valid=!outside.value&&s.payload.revision===props.revision;
    clear();
    if(valid)change(next);
  },
});
function key(e){
  if(e.ctrlKey||e.altKey||e.metaKey||e.isComposing||props.disabled||drag.active)return;
  const step=e.shiftKey ? .1 : 1;
  const next=({ArrowUp:db.value+step,ArrowRight:db.value+step,ArrowDown:db.value-step,
    ArrowLeft:db.value-step,Home:min,End:max,'0':0})[e.key];
  if(!Number.isFinite(next))return;
  e.stopPropagation();e.preventDefault();change(next);
}
function wheel(e){
  if(e.currentTarget!==document.activeElement||props.disabled||drag.active||e.ctrlKey||e.metaKey||!e.deltaY)return;
  e.stopPropagation();e.preventDefault();
  change(db.value-Math.sign(e.deltaY)*(e.shiftKey ? .1 : 1));
}
const cancel=()=>drag.cancel('change');
watch(()=>[props.disabled,props.value,props.height,props.revision],cancel);
onBeforeUnmount(cancel);
onDeactivated(cancel);
</script>
<template>
  <span class="gain-line" role="slider" :tabindex="disabled?-1:0" :aria-disabled="disabled"
    :aria-label="t('增益')" :aria-valuemin="min" :aria-valuemax="max" :aria-valuenow="db" :aria-valuetext="text"
    aria-orientation="vertical" :title="(disabled?t('已锁定'):text)+' · −60…+24 dB · 0 dB'"
    :style="{top:y+'px'}" @pointerdown="drag.down" @dblclick.stop="change(0)" @keydown="key" @wheel="wheel">
    <span v-if="preview!==null" class="readout" :class="{invalid:outside}">{{outside?t('取消'):text}}</span>
  </span>
</template>
<style scoped>
.gain-line{position:absolute;z-index:2;height:10px;transform:translateY(-50%);touch-action:none;cursor:ns-resize;color:var(--text)}
.gain-line::before{content:'';position:absolute;top:4px;left:0;right:0;height:2px;background:currentColor;opacity:.78}
.gain-line:hover,.gain-line:focus-visible{color:var(--brand-coral);outline:1px solid currentColor}
.gain-line[aria-disabled=true]{cursor:not-allowed;opacity:.45}
.readout{position:absolute;top:-10px;left:0;padding:1px 5px;white-space:nowrap;background:var(--surface);font-size:var(--fs-xs);color:var(--text);pointer-events:none}
.readout.invalid{color:var(--t-err)}
</style>
