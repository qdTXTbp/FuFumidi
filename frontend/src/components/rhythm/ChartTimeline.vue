<script setup>
import { computed, ref, onBeforeUnmount, onDeactivated, watch } from 'vue';
import { pointerDrag } from '../../core/direct-manipulation.js';
import { LANES } from '../../core/rhythm/chart.js';
import { t } from '../../core/i18n.js';
import { label } from '../../core/rhythm/labels.js';
import { clamp, lowerBound, noteName, clock, beatTime } from '../../core/rhythm/score.js';
import { laneFor, inRange, snapTime, moveItems, chartShift, nudgeTime } from '../../core/rhythm/edit.js';
const p=defineProps({
  music:Object,part:Object,first:Number,last:Number,selected:Array,cursor:Number,grid:Number,
  track:Number,recording:Boolean,zoom:Number,visibleRoute:String
});
const emit=defineEmits(['cursor','insert','select','move','span']);
const surface=ref(null),box=ref(null),offset=ref(0),laneOffset=ref(0),proposed=ref(null);
const start=computed(()=>p.music.bars[p.first].at);
const stop=computed(()=>p.music.bars[p.last].end);
const duration=computed(()=>Math.max(1,stop.value-start.value));
const bars=computed(()=>p.music.bars.slice(p.first,p.last+1));
const width=computed(()=>Math.max(400,bars.value.reduce((v,b)=>v+b.num*30*p.zoom,0)));
const x=at=>100*(at-start.value)/duration.value+'%';
// Place divisions at musical beats even if the tempo changes within a bar.
const ticks=computed(()=>{
  const lines=[],division=p.grid||1;
  for(const bar of bars.value){
    for(let i=0;i<bar.num*division;i++){
      const time=beatTime(bar,i/division);
      if(time>=bar.end)break;
      lines.push({left:x(time),kind:i===0?'bar':i%division?'tick':'beat'});
    }
  }
  return lines;
});
const laneNames=computed(()=>[...Array.from({length:LANES},(_,i)=>String(i+1)),t('演出'),t('事件')]);
const primary=computed(()=>new Set(p.selected));
const notes=computed(()=>{
  const list=p.music.notes,lo=lowerBound(list,start.value),hi=lowerBound(list,stop.value),dots=[];
  const step=Math.max(1,Math.ceil((hi-lo)/960));
  for(let i=lo;i<hi;i+=step){
    const n=list[i];if(p.track!==-1&&n.track!==p.track)continue;
    dots.push({left:x(n.at),top:Math.round((127-n.pitch)/127*28)+'px',width:100*(n.end-n.at)/duration.value+'%'});
  }
  return dots;
});
const lanes=computed(()=>{
  const rows=laneNames.value.map(()=>[]);
  for(const list of [p.part.targets,p.part.events]){
    const shown=inRange(list,start.value,stop.value+(p.last===p.music.bars.length-1?1:0));
    for(const v of shown)if(!p.visibleRoute||!v.route||v.route===p.visibleRoute)rows[laneFor(v,LANES)]?.push(v);
  }
  return rows;
});
function position(e){
  const rect=surface.value.getBoundingClientRect();
  const left=clamp(e.clientX-rect.left,0,rect.width);
  const top=clamp(e.clientY-rect.top,0,rect.height-1);
  const at=snapTime(p.music,start.value+duration.value*left/rect.width,p.grid);
  return {at,lane:Math.floor(top/rect.height*(LANES+2)),left,top};
}
let pendingItem;
function begin(e,item=null){
  pendingItem=item;
  if(gesture.down(e)&&!item)e.preventDefault();
  pendingItem=null;
}
function clear(){box.value=null;offset.value=0;laneOffset.value=0;proposed.value=null;}
function apply(items,delta,rows){
  const {dt,dy}=chartShift(items,p.music,delta,rows);
  if(!dt&&!dy)return;
  const next=moveItems(items,p.music,dt,dy,p.track);
  emit('move',next,items);
  emit('cursor',next[0].at);
}
const gesture=pointerDrag({
  start(e){
    if(p.recording)return false;
    const s=position(e),item=pendingItem,multi=e.shiftKey||e.ctrlKey||e.metaKey;
    const previous=p.selected,cursor=p.cursor;
    const remove=multi&&primary.value.has(item);
    const items=!item||primary.value.has(item)?previous:multi?[...previous,item]:[item];
    if(item&&!remove&&items!==previous)emit('select',items);
    emit('cursor',item?.at??s.at);
    return {s,item,multi,previous,cursor,items,remove};
  },
  move(e,{payload:d}){
    const pos=position(e);
    if(d.item){
      const {dt,dy}=chartShift(d.items,p.music,pos.at-d.s.at,pos.lane-d.s.lane);
      offset.value=surface.value.clientWidth*dt/duration.value;
      laneOffset.value=dy*surface.value.clientHeight/(LANES+2);
      proposed.value=d.item.at+dt;
      return;
    }
    box.value={left:Math.min(pos.left,d.s.left)+'px',top:Math.min(pos.top,d.s.top)+'px',
      width:Math.abs(pos.left-d.s.left)+'px',height:Math.abs(pos.top-d.s.top)+'px'};
  },
  commit(e,{payload:d}){
    const pos=position(e);
    clear();
    if(d.item){apply(d.items,pos.at-d.s.at,pos.lane-d.s.lane);return;}
    const a=Math.min(pos.at,d.s.at),b=Math.max(pos.at,d.s.at);
    const selected=lanes.value.slice(Math.min(d.s.lane,pos.lane),Math.max(d.s.lane,pos.lane)+1)
      .flat().filter(x=>x.at<=b&&(x.end??x.at)>=a);
    emit('select',d.multi?[...new Set([...d.previous,...selected])]:selected);
    emit('span',a,b);
  },
  tap(e,{payload:d}){
    clear();
    if(d.remove)emit('select',d.previous.filter(x=>x!==d.item));
    else if(!d.item&&d.multi)emit('select',[]);
    else if(!d.item)emit('insert',d.s.at,d.s.lane);
  },
  cancel(reason,{payload:d}){
    clear();
    if(reason==='unmount'||reason==='changed')return;
    emit('select',d.previous);
    emit('cursor',d.cursor);
  }
});
function nudge(e,item){
  if(gesture.active||p.recording||e.ctrlKey||e.metaKey||e.altKey||e.shiftKey||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key))return;
  e.preventDefault();e.stopPropagation();
  const horizontal=e.key==='ArrowLeft'||e.key==='ArrowRight';
  const step=e.key==='ArrowLeft'||e.key==='ArrowUp'?-1:1;
  const items=primary.value.has(item)?p.selected:[item];
  apply(items,horizontal?nudgeTime(p.music,item.at,step,p.grid)-item.at:0,horizontal?0:step);
}
watch([()=>p.part,()=>p.recording,()=>p.visibleRoute,()=>p.track,start,stop,()=>p.zoom,()=>p.grid],()=>gesture.cancel('changed'));
onDeactivated(()=>gesture.cancel('hidden'));
onBeforeUnmount(()=>gesture.cancel('unmount'));
function title(v){
  return clock(v.at)+' · '+v.at+' ms · '+(v.type?label(v.type)+' '+label(v.value||v.yes):label(v.kind)+' '+noteName(v.pitch))+(v.route?' / '+v.route:'');
}
</script>
<template>
  <div class="re-timeline">
    <div class="re-gutter">
      <div class="re-ref">MIDI</div>
      <div v-for="(row,i) in laneNames" :key="i" class="re-lane">{{row}}</div>
    </div>
    <div class="re-scroll">
      <div class="re-grid" :style="{minWidth:width+'px'}">
        <div class="re-ref" @pointerdown="emit('cursor',position($event).at)">
          <i v-for="(style,k) in notes" :key="k" :style="style"></i>
          <span v-for="b in bars" :key="b.i" :style="{left:x(b.at)}">{{b.i+1}} <small>{{b.num}}/{{b.den}}</small></span>
        </div>
        <div class="re-surface" ref="surface" @pointerdown="begin($event)">
          <div v-for="(line,i) in ticks" :key="i" :class="['re-bar',line.kind]" :style="{left:line.left}"></div>
          <div v-for="(items,i) in lanes" :key="i" :class="['re-lane',i===LANES?'row-stage':i===LANES+1?'row-event':'row-key']">
            <button v-for="(v,j) in items" :key="j" class="re-mark"
              :class="{picked:primary.has(v),locked:v.lock,extra:v.extra,optional:v.optional,fork:v.type==='branch'}"
              :style="{left:x(v.at),width:v.type?'auto':Math.max(0,100*(v.end-v.at)/duration)+'%',transform:primary.has(v)?'translate('+offset+'px,'+(v.type?0:laneOffset)+'px)':''}"
              :title="title(v)" :aria-label="title(v)" @pointerdown.stop="begin($event,v)" @keydown="nudge($event,v)" @click.stop="($event.detail===0)&&emit('select',[v])">
              {{v.type?label(v.type):v.extra?'◇':v.kind==='hold'?'━':v.lock?'◆':'●'}}
            </button>
          </div>
          <div class="re-lasso" v-if="box" :style="box"></div>
          <output v-if="proposed!=null" class="re-proposal" :style="{left:x(proposed)}">{{proposed}} ms</output>
        </div>
        <div class="re-needle" v-if="cursor>=start&&cursor<=stop" :style="{left:x(cursor)}"></div>
      </div>
    </div>
  </div>
</template>
