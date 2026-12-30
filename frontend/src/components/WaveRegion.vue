<script setup>
import { computed, ref, watch, onBeforeUnmount, onDeactivated } from 'vue';
import { pointerDrag } from '../core/direct-manipulation.js';
import { regionPreview } from '../core/wave_region.js';
import { t } from '../core/i18n.js';
import { takeClock as clock } from '../core/cover_takes.js';

const props=defineProps({
  duration:Number, position:Number, selection:Object, disabled:Boolean, compact:Boolean,
});
const emit=defineEmits(['preview','seek','range']);
const draft=ref(null);
const display=computed(()=>draft.value?.range || props.selection);
const cursor=computed(()=>draft.value?.seek ?? props.position ?? 0);
const pct=seconds=>Math.max(0,Math.min(100,seconds/(props.duration||1)*100))+'%';
function sample(root,e) {
  const box=root.getBoundingClientRect();
  return (e.clientX-box.left) / Math.max(1,box.width)*props.duration;
}
function begin(e,state) {
  if(props.disabled || !props.duration) return false;
  const anchor=sample(state.root,e);
  const handle=e.target.closest('[data-wave]');
  const action=handle?.dataset.wave || 'new';
  const grabOffset=handle?.classList.contains('playhead') ? anchor-cursor.value : 0;
  const source=props.selection;
  if(action==='seek' || action==='new') preview(regionPreview(props.duration,source,'seek',anchor,anchor,grabOffset));
  else if(source) preview({range:source});
  return {anchor,action,source,grabOffset};
}
function preview(next) {
  draft.value=next;
  emit('preview',next);
}
function move(e,{root,payload}) {
  const {anchor,action,source,grabOffset}=payload;
  preview(regionPreview(props.duration,source,action,anchor,sample(root,e),grabOffset));
}
function publish(value) {
  if (!value || props.disabled) return;
  if (value.range) {
    const original=props.selection;
    if (original && Math.abs(original.start-value.range.start)<1e-7 && Math.abs(original.end-value.range.end)<1e-7) return;
    emit('range',value.range);
  } else emit('seek',value.seek);
}
function finish(e,{root,payload,moved}) {
  const value=moved ? draft.value :
    payload.action==='start' || payload.action==='end' ? null :
    regionPreview(props.duration,null,'seek',payload.anchor,sample(root,e),payload.grabOffset);
  preview(null);
  publish(value);
}
const gesture=pointerDrag({start:begin,move,commit:finish,tap:finish,cancel:()=>preview(null)});
function keyboard(e) {
  if (props.disabled || gesture.active || !props.duration || e.ctrlKey || e.altKey || e.metaKey) return;
  const key=e.key;
  if(!['ArrowLeft','ArrowRight','ArrowDown','ArrowUp','Home','End'].includes(key))return;
  e.preventDefault();e.stopPropagation();
  const action=e.currentTarget.dataset.wave;
  const at=action==='seek'?cursor.value:action==='end'?props.selection?.end:props.selection?.start;
  const step=e.shiftKey ? .5 : .01;
  const to=key==='Home'?0:key==='End'?props.duration:at+(key==='ArrowLeft'||key==='ArrowDown'?-step:step);
  publish(regionPreview(props.duration,props.selection,action,at,to));
}
const cancel=()=>gesture.cancel('source');
watch([()=>props.duration,()=>props.disabled,()=>props.selection?.start,()=>props.selection?.end],cancel);
onDeactivated(cancel);
onBeforeUnmount(cancel);
defineExpose({cancel});
</script>
<template>
  <div class="wave-region" :class="{compact,disabled:disabled||!duration}" @pointerdown="gesture.down">
    <div class="timebar" data-wave="seek" role="slider" :aria-label="t('播放位置')" :aria-disabled="disabled||!duration"
      :tabindex="disabled||!duration?-1:0" :aria-valuemax="duration" :aria-valuenow="cursor"
      :aria-valuetext="clock(cursor)" @keydown="keyboard"></div>
    <div v-if="display && duration>0" class="highlight" :style="{left:pct(display.start),width:pct(display.end-display.start)}"
      data-wave="move" :title="t('移动选区')" role="slider" :aria-label="t('移动选区')" :aria-disabled="disabled"
      :aria-valuemax="duration-(display.end-display.start)" :aria-valuenow="display.start"
      :aria-valuetext="clock(display.start)+' – '+clock(display.end)" :tabindex="disabled?-1:0" @keydown.self="keyboard">
      <span v-for="side in ['start','end']" :key="side" class="grip" :class="side" :data-wave="side"
        :title="t(side==='start'?'设置起点':'设置终点')" :aria-label="t(side==='start'?'设置起点':'设置终点')"
        role="slider" :aria-disabled="disabled" :tabindex="disabled?-1:0" @keydown="keyboard"
        :aria-valuenow="display[side]" :aria-valuemin="side==='start'?0:display.start+.1"
        :aria-valuemax="side==='start'?display.end-.1:duration" :aria-valuetext="clock(display[side])"></span>
    </div>
    <div class="playhead" data-wave="seek" :title="t('播放位置')" :style="{left:pct(cursor)}"></div>
  </div>
</template>
<style scoped>
.wave-region{--bar-size:25px;position:absolute;inset:0;touch-action:none;cursor:crosshair;user-select:none;overflow:hidden}
.wave-region.compact{--bar-size:12px}
.wave-region.disabled{cursor:default}
.wave-region.disabled>*{pointer-events:none}
.timebar{position:absolute;inset:0 0 auto;height:var(--bar-size);cursor:ew-resize}
.highlight{position:absolute;inset-block:var(--bar-size) 0;background:color-mix(in srgb,var(--accent) 14%,transparent);border-inline:1px solid var(--accent);cursor:grab}
.highlight:active{cursor:grabbing}
.grip{position:absolute;width:19px;cursor:ew-resize;z-index:2}
.grip.start{left:-10px;top:0;height:54%}
.grip.end{right:-10px;bottom:0;height:46%}
.grip:after{position:absolute;content:"";background:var(--accent);border:1px solid var(--surface);inset:50% auto auto 50%;transform:translate(-50%,-50%);width:6px;height:min(20px,84%);border-radius:var(--r-sm)}
.grip:hover:after,.grip:focus-visible:after{width:8px;background:var(--ink)}
.wave-region :focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.playhead{position:absolute;inset-block:0;cursor:ew-resize;width:12px;transform:translateX(-50%);background:linear-gradient(90deg,transparent 5px,var(--ink) 5px 7px,transparent 7px)}
.playhead:before{content:"";position:absolute;left:1px;top:0;border:5px solid transparent;border-top-color:var(--ink)}
</style>
