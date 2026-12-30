<script setup>
// Inspect the finished frame. The overlay owns every gesture while active,
// including taps above the keyboard. It cannot send notes or edit score data.
import {ref,computed,onMounted,onBeforeUnmount} from 'vue';
import {pointerDrag} from '../../core/direct-manipulation.js';
import {initialView,transformView,viewAngle,viewCSS} from '../../core/viz/view-motion.js';
import {t} from '../../core/i18n.js';
import Icon from '../Icon.vue';
const emit=defineEmits(['close']);
const surface=ref(null),mode=ref('pan'),pose=ref(initialView()),dragging=ref(false);
const options=computed(()=>[['pan',t('平移')],['scale',t('缩放')],['turn',t('画面旋转')]]);
const center={x:0,y:0};
const point=(x,y,r)=>({x:x-r.left-r.width/2,y:y-r.top-r.height/2});
const span=(a,b)=>Math.max(1,Math.hypot(a.x-b.x,a.y-b.y));
const angle=(a,b)=>Math.atan2(a.y-b.y,a.x-b.x)*180/Math.PI;
const mid=(a,b)=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2});
function display(value){
  pose.value=value;
  surface.value?.parentElement?.style.setProperty('--review-frame',viewCSS(value));
}
function reset(){drag.cancel();display(initialView());}
function close(){drag.cancel();emit('close');}
function update(e,s){
  const p=s.payload;
  const {r,first,other,original}=p;
  const now=point(s.x,s.y,r);
  dragging.value=true;
  if(other){
    const a=other.first,b=other.now;
    const ratio=span(now,b)/Math.max(8,span(first,a));
    const turn=viewAngle(angle(now,b)-angle(first,a));
    display(transformView(original,mid(first,a),mid(now,b),ratio,turn,r.width,r.height));return;
  }
  if(p.op==='pan'){
    display(transformView(original,first,now,1,0,r.width,r.height));
  }else if(p.op==='scale'){
    display(transformView(original,first,first,Math.exp((first.y-now.y)/172),0,r.width,r.height));
  }else{
    const turn=span(first,center)<22?(now.x-first.x)*.4:viewAngle(angle(now,center)-angle(first,center));
    const snapped=e.shiftKey?Math.round((original.angle+turn)/15)*15-original.angle:turn;
    display(transformView(original,center,center,1,snapped,r.width,r.height));
  }
}
function finish(s,accept){
  const secondary=s.payload.other?.id;
  if(secondary!=null&&s.root.hasPointerCapture?.(secondary))s.root.releasePointerCapture(secondary);
  if(!accept)display(s.payload.before);
  dragging.value=false;
}
const drag=pointerDrag({
  start(e){
    if(e.target.closest('button,[role=toolbar]'))return false;
    const r=surface.value.getBoundingClientRect();
    surface.value.focus({preventScroll:true});
    return {r,first:point(e.clientX,e.clientY,r),op:mode.value,original:pose.value,before:pose.value};
  },
  move:update,commit:(_,s)=>finish(s,true),
  tap:(_,s)=>finish(s,true),cancel:(cause,s)=>finish(s,cause==='pinch')
});
function down(e){
  const s=drag.state;
  if(!s)return drag.down(e);
  if(e.pointerType!=='touch'||s.kind!=='touch'||s.id===e.pointerId||s.payload.other)return;
  const p=s.payload,b=point(e.clientX,e.clientY,p.r);
  p.first=point(s.x,s.y,p.r);p.original=pose.value;
  p.other={id:e.pointerId,first:b,now:b};
  try{s.root.setPointerCapture(e.pointerId);}catch{drag.cancel();}
}
function move(e){
  const s=drag.state;
  if(s?.payload.other?.id!==e.pointerId)return;
  s.payload.other.now=point(e.clientX,e.clientY,s.payload.r);
  update(e,s);
}
function end(e){
  if(drag.state?.payload.other?.id===e.pointerId)drag.cancel(e.type==='pointerup'?'pinch':'cancel');
}
function wheel(e){
  if(drag.active||!e.deltaY||e.target.closest('[role=toolbar]'))return;
  e.preventDefault();
  const r=surface.value.getBoundingClientRect(),p=point(e.clientX,e.clientY,r);
  const delta=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?r.height:1);
  display(transformView(pose.value,p,p,Math.exp(-Math.max(-180,Math.min(180,delta))*.0015),0,r.width,r.height));
}
const steps=computed(()=>({
  pan:[['←',t('左移'),-24,0],['↑',t('上移'),0,-24],['↓',t('下移'),0,24],['→',t('右移'),24,0]],
  turn:[['↶',t('逆时针旋转'),0,0,1,-5],['↷',t('顺时针旋转'),0,0,1,5]],
  scale:[['−',t('缩小'),0,0,1/1.1,0,pose.value.zoom<=.5],['+',t('放大'),0,0,1.1,0,pose.value.zoom>=5]],
})[mode.value]);
function nudge(x,y,z=1,a=0){
  if(drag.active||!surface.value)return;
  const r=surface.value.getBoundingClientRect();
  display(transformView(pose.value,center,{x,y},z,a,r.width,r.height));
}
function keydown(e){
  if(e.key==='Escape'){e.stopPropagation();e.preventDefault();close();return;}
  if(drag.active||e.target!==surface.value||e.altKey||e.metaKey||e.ctrlKey)return;
  const n=e.shiftKey?40:10;
  const op={ArrowLeft:[-n,0],ArrowRight:[n,0],ArrowUp:[0,-n],ArrowDown:[0,n],
    '+':[0,0,1.1],'=':[0,0,1.1],'-':[0,0,1/1.1],'[':[0,0,1,-5],']':[0,0,1,5]}[e.key];
  if(!op&&e.key!=='Home')return;
  e.preventDefault();e.stopPropagation();
  if(!op){reset();return;}
  nudge(...op);
}
function select(op){mode.value=op;surface.value.focus({preventScroll:true});}
onMounted(()=>{surface.value.focus({preventScroll:true});window.addEventListener('resize',cancel);});
function cancel(){drag.cancel();}
onBeforeUnmount(()=>{
  window.removeEventListener('resize',cancel);
  drag.cancel();
  surface.value?.parentElement?.style.removeProperty('--review-frame');
});
</script>
<template>
  <div ref="surface" class="viz-nav" :class="[mode,{dragging}]" tabindex="0" :aria-label="t('镜头导航')"
       @keydown="keydown" @pointerdown="down" @pointermove="move" @pointerup="end"
       @lostpointercapture="end" @pointercancel="end" @wheel="wheel">
    <div role="toolbar" :aria-label="t('镜头导航')">
      <span>{{t('仅预览')}}</span>
      <button v-for="[op,label] in options" :key="op" type="button" :data-viz-nav="op"
        :aria-pressed="op===mode" @click="select(op)">{{label}}</button>
      <div class="nav-step" role="group" :aria-label="t('点按微调')">
        <button v-for="[icon,label,x,y,z,a,disabled] in steps" :key="label" type="button"
          :aria-label="label" :title="label" :disabled="disabled" @click="nudge(x,y,z,a)">{{icon}}</button>
      </div>
      <output>{{Math.round(pose.zoom*100)}}% · {{Math.round(pose.angle)}}°</output>
      <button type="button" data-viz-nav="reset" @click="reset">{{t('复位')}}</button>
      <button type="button" data-viz-nav="close" @click="close" :aria-label="t('退出导航')"><Icon name="close" :size="14"/></button>
    </div>
  </div>
</template>
<style scoped>
.viz-nav { position:absolute; inset:0; z-index:2; touch-action:none; user-select:none; cursor:grab; outline-offset:-3px; }
.viz-nav.scale { cursor:ns-resize; }
.viz-nav.turn { cursor:crosshair; }
.viz-nav.dragging { cursor:grabbing; }
.viz-nav [role=toolbar] {
  cursor:default; position:absolute; display:flex; flex-wrap:wrap; align-items:center; justify-content:center;
  left:50%; top:8px; transform:translateX(-50%); max-width:calc(100% - 16px); width:max-content;
  gap:var(--sp-1); padding:4px; background:var(--ui-popover); color:var(--ink);
  border:1px solid var(--ui-edge); border-radius:var(--r-md); box-shadow:0 4px 16px var(--ui-edge);
}
.viz-nav :is(span,output) { padding:0 5px; color:var(--ui-muted); font-size:var(--fs-xs); white-space:nowrap; font-variant-numeric:tabular-nums; }
.viz-nav button { display:inline-flex; align-items:center; justify-content:center; color:var(--ink); min-height:27px; min-width:27px; padding:2px 7px; font-size:var(--fs-sm); background:transparent; border:0; border-radius:var(--r-sm); cursor:pointer; }
.viz-nav button:enabled:hover { background:var(--ui-hover); }
.viz-nav .nav-step {display:flex;gap:2px;border-inline:1px solid var(--ui-edge);padding-inline:3px}
.viz-nav .nav-step button {font:600 16px / 1 var(--font-num, sans-serif);padding:2px}
.viz-nav .nav-step button:disabled {opacity:.4;cursor:default}
@media (pointer:coarse){.viz-nav button {min-width:38px;min-height:38px}}
.viz-nav button[aria-pressed=true] { background:var(--accent); color:var(--t-stage); }
</style>
