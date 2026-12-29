<script setup>
import {computed,nextTick,onBeforeUnmount,onDeactivated,onMounted,ref,shallowRef} from 'vue';
import {pointerDrag} from '../../core/direct-manipulation.js';
import {t} from '../../core/i18n.js';

const props=defineProps({
  rowId:{type:[String,Number],required:true}, name:{type:String,required:true},
  positions:{type:Map,required:true}, horizontal:Boolean, reason:{type:String,default:''},
});
const emit=defineEmits(['move','invalid']);
const grip=ref(null), open=ref(false), marker=shallowRef(null);
const index=computed(()=>props.positions.get(String(props.rowId))?.index??-1);
const disabled=computed(()=>index.value<0 || props.positions.size<2);
const reason=computed(()=>disabled.value?(props.reason||t('没有其他可移动的任务')):t('拖动排序'));
let frame=0, row=null;
function reset() {
  cancelAnimationFrame(frame);frame=0;marker.value=null;
  if(row)delete row.dataset.sorting;
}
function destination(s) {
  const list=s.payload;
  const hit=s.root.ownerDocument.elementFromPoint(s.x,s.y)?.closest('[data-job-id]');
  if(!hit || hit.parentElement!==list || disabled.value)return null;
  const target=props.positions.get(hit.dataset.jobId);
  if(!target)return null;
  const box=hit.getBoundingClientRect(), h=props.horizontal;
  const before=h?s.x<box.left+box.width/2:s.y<box.top+box.height/2;
  return {id:target.id,before,style:{
    left:(h?(before?box.left:box.right)-1:box.left)+'px',
    top:(h?box.top:(before?box.top:box.bottom)-1)+'px',
    width:(h?2:box.width)+'px',height:(h?box.height:2)+'px',
  }};
}
function render(s) {
  frame=0;
  const list=s.payload, box=list.getBoundingClientRect();
  marker.value=destination(s) || {invalid:true,style:{
    left:Math.max(6,Math.min(s.view.innerWidth-210,s.x+12))+'px',
    top:Math.max(6,Math.min(s.view.innerHeight-40,s.y+12))+'px',
  }};
  if(s.x<box.left || s.x>box.right || s.y<box.top || s.y>box.bottom)return;
  const edge=Math.min(42,box.height/4), y=s.y-box.top, bottom=box.bottom-s.y;
  const shift=Math.max(0,edge-bottom)-Math.max(0,edge-y);
  if(!shift)return;
  const old=list.scrollTop;
  list.scrollTop+=Math.sign(shift)*Math.ceil(Math.abs(shift)*.48);
  if(old!==list.scrollTop)frame=requestAnimationFrame(()=>render(s));
}
function focus() {
  nextTick(()=>{
    if(!grip.value)return;
    grip.value.focus({preventScroll:true});
    grip.value.scrollIntoView({block:'nearest',inline:'nearest'});
  });
}
function step(delta) {
  if(disabled.value)return;
  const target=Array.from(props.positions.values())[index.value+delta];
  if(!target)return;
  emit('move',props.rowId,target.id,delta<0);
  focus();
}
function close(){open.value=false;focus();}
const drag=pointerDrag({
  capture:false,
  start(e,s){
    if(disabled.value || !row)return false;
    if(e.currentTarget===row && (s.kind!=='mouse' || e.target.closest('input,select,textarea,a,[data-order],button:not([data-grab])')))return false;
    return row.parentElement||false;
  },
  move(e,s){
    row.dataset.sorting='true';
    if(!frame)frame=requestAnimationFrame(()=>render(s));
  },
  commit(e,s){
    const target=destination(s);
    reset();
    if(!target){
      emitInvalid();
      return;
    }
    if(target.id!==props.rowId)emit('move',props.rowId,target.id,target.before);
    focus();
  },
  cancel:reset,
});
function emitInvalid(){emit('invalid',t('请拖到同一队列中的可移动项'));}
function stop(){drag.cancel();reset();open.value=false;}
onMounted(()=>{
  row=grip.value.closest('[data-job-id]');
  row?.addEventListener('pointerdown',drag.down);
});
onDeactivated(stop);
onBeforeUnmount(()=>{stop();row?.removeEventListener('pointerdown',drag.down);});
</script>
<template>
  <span data-order @focusout="!$event.currentTarget.contains($event.relatedTarget)&&(open=false)" @keydown.esc.stop="close">
    <button ref="grip" type="button" data-order-grip :aria-label="reason+' · '+name" :title="reason" :disabled="disabled"
      :aria-expanded="open" @pointerdown.stop="drag.down" @click="open=!open"
      @keydown.up.prevent.stop="step(-1)" @keydown.down.prevent.stop="step(1)"
      @keydown.left.prevent.stop="step(-1)" @keydown.right.prevent.stop="step(1)">
      <svg width="14" height="16" viewBox="0 0 14 16" fill="currentColor" aria-hidden="true">
        <path d="M3 1h3v3H3zm5 0h3v3H8zM3 6.5h3v3H3zm5 0h3v3H8zM3 12h3v3H3zm5 0h3v3H8z"/>
      </svg>
    </button>
    <template v-if="open&&!disabled">
      <button v-for="d in [-1,1]" :key="d" type="button" :data-order-step="d"
        :title="d<0?t('上移'):t('下移')" :aria-label="(d<0?t('上移'):t('下移'))+' · '+name"
        :disabled="index+d<0||index+d>=positions.size" @click="step(d)">{{horizontal?(d<0?'←':'→'):(d<0?'↑':'↓')}}</button>
    </template>
    <Teleport v-if="marker" to="body">
      <span class="order-marker" :class="{invalid:marker.invalid}" :style="marker.style" aria-hidden="true">
        {{marker.invalid?t('请拖到同一队列中的可移动项'):''}}
      </span>
    </Teleport>
  </span>
</template>
<style scoped>
[data-order]{display:inline-flex;align-items:center;flex:none;gap:2px;color:var(--ui-muted)}
[data-order] button{display:grid;place-items:center;color:inherit;background:transparent;border:0;border-radius:var(--r-sm);min-width:26px;height:28px;padding:0;cursor:pointer}
[data-order] [data-order-grip]{touch-action:none;cursor:grab}
[data-order] button:disabled{opacity:.5;cursor:not-allowed}
[data-order] button:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
[data-order] button:not(:disabled):is(:hover,:focus-visible,[aria-expanded="true"]),[data-order-step]{background:var(--ui-hover);color:var(--ink)}
.order-marker{position:fixed;pointer-events:none;z-index:2147483000;background:var(--accent);border-radius:var(--r-sm)}
.order-marker.invalid{background:var(--ui-popover);border:1px solid var(--ui-edge);color:var(--ink);font-size:var(--fs-xs);padding:6px;max-width:196px}
@media(pointer:coarse){[data-order] button{min-width:36px;height:36px}}
</style>
