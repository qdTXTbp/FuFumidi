<script setup>
import {computed,nextTick,onBeforeUnmount,onDeactivated,ref,shallowRef,watch} from 'vue';
import {pointerDrag} from '../../core/direct-manipulation.js';
import {t} from '../../core/i18n.js';
import Icon from '../Icon.vue';

const props=defineProps({regions:Array,head:Number,zoom:Number,scrollX:Number,grid:Number,song:Object,selected:String,loop:Object});
const emit=defineEmits(['edit','select','pan','loop','seek','interacting','wheelTimeline']);
const root=ref(null),menu=ref(null),toggle=ref(null),details=ref(false),draft=shallowRef(null);
const current=computed(()=>props.regions.find(r=>r.id===props.selected)||props.regions[0]);
const display=computed(()=>draft.value?.next||current.value);
const looping=computed(()=>props.loop?.start===current.value?.startTick&&props.loop?.end===current.value?.endTick);
const maxTick=0x0fffffff;
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
const x=tick=>(tick-props.scrollX)*props.zoom;
const stamp=tick=>props.song.baseSec(tick).toFixed(3);
function label(r){return (r.name||t('区间'))+' · '+stamp(r.startTick)+' – '+stamp(r.endTick)+' s';}
function position(r){
  const shown=draft.value?.source===r?display.value:r;
  return {left:x(shown.startTick)+'px',width:Math.max(12,x(shown.endTick)-x(shown.startTick))+'px'};
}
function reveal(r){
  const el=root.value;
  if(!el)return;
  const a=x(r.startTick),b=x(r.endTick);
  if(a<0||a>el.clientWidth-12)emit('pan',(a-12)/props.zoom);
  else if(b>el.clientWidth&&b-a<el.clientWidth-24)emit('pan',(b-el.clientWidth+12)/props.zoom);
}
function choose(r){
  emit('select',r.id);reveal(r);
}
function toggleEditor(open=!details.value){
  details.value=open;
  if(open)nextTick(()=>{menu.value?.focus();menu.value?.select();});
  else toggle.value?.focus({preventScroll:true});
}
function input(r,field,e){
  if(e.isComposing||!r||drag.active)return;
  const value=field==='name'?e.target.value.trim().slice(0,120):e.target.valueAsNumber;
  const numeric=Number.isSafeInteger(value)&&value>=0&&value<=maxTick;
  const valid=field==='name'?!!value:numeric&&(field==='startTick'?value<r.endTick:value>r.startTick);
  e.target.value=valid?value:r[field];
  if(!valid||value===r[field])return;
  const next={...r,[field]:value};
  emit('edit',r,next);
  if(field!=='name')reveal(next);
}
function discardInput(e){
  if(e.isComposing||e.keyCode===229)return;
  e.preventDefault();e.stopPropagation();
  if(e.target.tagName==='INPUT')e.target.value=current.value[e.target.name];
  toggleEditor(false);
}
function project(r,edge,at){
  if(edge==='startTick')return {...r,startTick:clamp(at,0,r.endTick-1)};
  if(edge==='endTick')return {...r,endTick:clamp(at,r.startTick+1,maxTick)};
  const delta=clamp(at-r.startTick,-r.startTick,maxTick-r.endTick);
  return {...r,startTick:r.startTick+delta,endTick:r.endTick+delta};
}
function key(e,r){
  if(drag.active||e.isComposing||e.ctrlKey||e.metaKey||e.altKey)return;
  if(!['ArrowLeft','ArrowRight','Delete','F2'].includes(e.key))return;
  e.preventDefault();e.stopPropagation();
  if(e.key==='Delete'){
    if(e.repeat)return;
    emit('edit',r,null);
    nextTick(()=>toggle.value?.focus({preventScroll:true}));
    return;
  }
  emit('select',r.id);
  if(e.key==='F2')return toggleEditor(true);
  const step=(e.shiftKey?1:props.grid)*(e.key==='ArrowLeft'?-1:1);
  const next=project(r,'',r.startTick+step);
  emit('edit',r,next);reveal(next);
}
let frame=0;
function projectDrag(s){
  const {source,edge,left}=s.payload;
  const box=root.value.getBoundingClientRect();
  const valid=s.x>=box.left&&s.x<box.right&&s.y>=box.top&&s.y<box.bottom;
  const at=source[edge||'startTick']+props.scrollX-left+s.dx/props.zoom;
  const grid=s.payload.free?1:props.grid;
  const next=project(source,edge,Math.round(at/grid)*grid);
  draft.value={source,next:valid?next:source,valid};
  s.root.style.cursor=!valid?'not-allowed':edge?'ew-resize':'grabbing';
  if(!valid)return 0;
  return Math.max(0,s.x-box.right+24)-Math.max(0,box.left+24-s.x);
}
function edgePan(){
  frame=0;
  const s=drag.state;
  if(!s?.moved||!root.value)return;
  const amount=projectDrag(s);
  if(!amount)return;
  emit('pan',amount*.4/props.zoom);
  frame=requestAnimationFrame(edgePan);
}
function end(s,restore=false){
  cancelAnimationFrame(frame);frame=0;
  s.root.style.cursor='';draft.value=null;
  if(restore)emit('pan',s.payload.left-props.scrollX);
  emit('interacting',false);
}
const drag=pointerDrag({
  start(e,s){
    const source=props.regions[Number(s.root.dataset.index)];
    if(!source)return false;
    emit('interacting',true);
    return {source,edge:e.target.dataset.edge||'',left:props.scrollX,free:e.ctrlKey||e.metaKey||e.altKey};
  },
  move(e,s){
    if(projectDrag(s)&&!frame)frame=requestAnimationFrame(edgePan);
  },
  tap(e,s){end(s);},
  cancel(reason,s){end(s,reason!=='route');},
  commit(e,s){
    projectDrag(s);
    const {source,next,valid}=draft.value;
    end(s,!valid);
    if(!valid||!props.regions.includes(source))return;
    emit('select',source.id);emit('edit',source,next);
  },
});
function cancel(){drag.cancel('route');details.value=false;}
watch(()=>[props.regions,props.zoom,props.head,props.grid],()=>drag.cancel('change'));
watch(()=>props.song,cancel);
onDeactivated(cancel);
onBeforeUnmount(cancel);
</script>
<template>
  <section class="arr-regions" :aria-label="t('区间')">
    <div class="line">
      <div class="controls" :style="{width:head+'px'}">
        <select :value="current.id" :aria-label="t('区间')" @change="choose(regions[$event.target.selectedIndex])">
          <option v-for="r in regions" :key="r.id" :value="r.id">{{r.name||t('区间')}}</option>
        </select>
        <button ref="toggle" :title="t('编辑')" :aria-label="t('编辑')+' · '+t('区间')" :aria-expanded="details" @click="toggleEditor()"><Icon name="edit" :size="13"/></button>
        <button :title="t('循环')" :aria-label="t('循环')" :aria-pressed="looping" @click="emit('loop',[current.startTick,current.endTick])"><Icon name="loop" :size="13"/></button>
      </div>
      <div ref="root" class="track" @wheel="emit('wheelTimeline',$event)">
        <button v-for="(r,i) in regions" :key="r.id" class="region" :style="position(r)" :data-index="i"
          :aria-pressed="r===current" :aria-label="label(r)" :title="label(r)+' · ←→ · F2'" :class="{moving:draft?.source===r}"
          @click="choose(r)" @dblclick="toggleEditor(true)" @pointerdown="drag.down" @keydown="key($event,r)">
          <span class="start" data-edge="startTick" :title="t('起点')"></span>{{r.name||t('区间')}}<span class="end" data-edge="endTick" :title="t('终点')"></span>
        </button>
      </div>
      <output v-if="draft">{{draft.valid?label(display):t('取消')}}</output>
    </div>
    <div v-if="details" class="fields" @keydown.esc="discardInput">
      <label>{{t('名称')}}<input ref="menu" name="name" maxlength="120" :value="current.name" @change="input(current,'name',$event)" @keydown.enter="!$event.isComposing && $event.target.blur()"/></label>
      <label>{{t('起点')}}<input type="number" name="startTick" min="0" :max="current.endTick-1" :step="grid" :value="current.startTick" @change="input(current,'startTick',$event)"/></label>
      <label>{{t('终点')}}<input type="number" name="endTick" :min="current.startTick+1" :step="grid" :value="current.endTick" @change="input(current,'endTick',$event)"/></label>
      <span>{{stamp(current.startTick)}} – {{stamp(current.endTick)}} s</span>
      <button @click="emit('seek',current.startTick)">{{t('定位')}}</button>
      <button @click="emit('edit',current,null)">{{t('删除')}}</button>
      <button @click="toggleEditor(false)">{{t('关闭')}}</button>
    </div>
  </section>
</template>
<style scoped>
.arr-regions {flex:none;min-width:0;font-size:var(--fs-xs);border-bottom:var(--line)}
.line,.controls,.fields,.fields label {display:flex;align-items:center;min-width:0;position:relative}
.controls {flex:none;box-sizing:border-box;padding-inline:4px;gap:3px}
select,input,button {color:var(--text);font:inherit;background:var(--surface);border:1px solid var(--hairline);border-radius:var(--r-sm);height:24px}
select {min-width:0;flex:1}
button {cursor:pointer;display:grid;place-items:center;padding-inline:6px}
button[aria-pressed=true] {border-color:var(--brand);color:var(--brand)}
.track {height:28px;position:relative;flex:1;min-width:0;overflow:hidden}
.region {position:absolute;top:2px;display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding:0 8px;touch-action:none;
  background:color-mix(in srgb,var(--brand) 10%,var(--surface));cursor:grab;scale:none!important;box-sizing:border-box}
.region[aria-pressed=true] {z-index:1}
.region.moving {z-index:2}
.region span {position:absolute;inset-block:0;width:min(9px,25%);cursor:ew-resize;background:currentColor;opacity:.34}
.start {left:0}.end {right:0}
.region:focus-visible {outline:2px solid var(--text);outline-offset:-2px}
output {position:absolute;right:5px;top:3px;z-index:3;background:var(--surface);padding:3px;pointer-events:none;max-width:65%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fields {gap:var(--sp-2);overflow-x:auto;padding:3px 6px;white-space:nowrap}
.fields>* {flex:none}
.fields label {gap:var(--sp-1)}
.fields input {width:94px;padding:2px 5px;box-sizing:border-box}
</style>
