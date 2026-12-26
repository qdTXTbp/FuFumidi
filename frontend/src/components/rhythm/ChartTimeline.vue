<script setup>
import { computed, ref, shallowRef } from 'vue';
import { t } from '../../core/i18n.js';
import { label } from '../../core/rhythm/labels.js';
import { clamp, lowerBound, noteName, clock, beatTime } from '../../core/rhythm/score.js';
import { laneFor, inRange, snapTime, moveItems } from '../../core/rhythm/edit.js';
const p=defineProps({
  count:{type:Number,default:4},music:Object,part:Object,first:Number,last:Number,selected:Array,cursor:Number,grid:Number,
  track:Number,recording:Boolean,zoom:Number,visibleRoute:String
});
const emit=defineEmits(['cursor','insert','select','move','span']);
const surface=ref(null),drag=shallowRef(null),box=ref(null),offset=ref(0);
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
const laneNames=computed(()=>[...Array.from({length:p.count},(_,i)=>String(i+1)),t('演出'),t('事件')]);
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
    for(const v of shown)if(!p.visibleRoute||!v.route||v.route===p.visibleRoute)rows[laneFor(v,p.count)]?.push(v);
  }
  return rows;
});
function position(e){
  const rect=surface.value.getBoundingClientRect();
  const left=clamp(e.clientX-rect.left,0,rect.width);
  const top=clamp(e.clientY-rect.top,0,rect.height-1);
  const at=snapTime(p.music,start.value+duration.value*left/rect.width,p.grid);
  return {at,lane:Math.floor(top/rect.height*(p.count+2)),left,top};
}
function begin(e,item=null){
  if(e.button!==0||p.recording)return;
  e.preventDefault();
  const s=position(e);emit('cursor',s.at);
  const multi=e.shiftKey||e.ctrlKey||e.metaKey;
  if(item){
    if(multi&&primary.value.has(item)){emit('select',p.selected.filter(x=>x!==item));return;}
    if(!primary.value.has(item))emit('select',multi?[...p.selected,item]:[item]);
    emit('cursor',item.at);
  }
  surface.value.setPointerCapture(e.pointerId);
  drag.value={s,item,id:e.pointerId,multi};
}
function motion(e){
  const d=drag.value;if(!d||d.id!==e.pointerId)return;
  const pos=position(e);
  if(d.item){offset.value=pos.left-d.s.left;return;}
  if(Math.abs(pos.left-d.s.left)+Math.abs(pos.top-d.s.top)<5)return;
  box.value={left:Math.min(pos.left,d.s.left)+'px',top:Math.min(pos.top,d.s.top)+'px',
    width:Math.abs(pos.left-d.s.left)+'px',height:Math.abs(pos.top-d.s.top)+'px'};
}
function release(e){
  const d=drag.value;if(!d||d.id!==e.pointerId)return;
  const pos=position(e);
  if(d.item){
    if(Math.abs(pos.left-d.s.left)>4||pos.lane!==d.s.lane){
      const next=moveItems(p.selected,p.music,pos.at-d.s.at,pos.lane-d.s.lane,p.track,p.count);
      emit('move',next);
    }
  }else if(box.value){
    const a=Math.min(pos.at,d.s.at),b=Math.max(pos.at,d.s.at);
    const selected=lanes.value.slice(Math.min(d.s.lane,pos.lane),Math.max(d.s.lane,pos.lane)+1)
      .flat().filter(x=>x.at<=b&&(x.end??x.at)>=a);
    emit('select',d.multi?[...new Set([...p.selected,...selected])]:selected);
    emit('span',a,b);
  }else if(d.multi)emit('select',[]);
  else emit('insert',d.s.at,d.s.lane);
  abort();
}
function abort(){box.value=null;drag.value=null;offset.value=0;}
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
        <div class="re-surface" ref="surface" @pointerdown="begin($event)" @pointermove="motion" @pointerup="release" @pointercancel="abort" @lostpointercapture="abort">
          <div v-for="(line,i) in ticks" :key="i" :class="['re-bar',line.kind]" :style="{left:line.left}"></div>
          <div v-for="(items,i) in lanes" :key="i" :class="['re-lane',i===p.count?'row-stage':i===p.count+1?'row-event':'row-key']">
            <button v-for="(v,j) in items" :key="j" class="re-mark"
              :class="{picked:primary.has(v),locked:v.lock,extra:v.extra,optional:v.optional,fork:v.type==='branch'}"
              :style="{left:x(v.at),width:v.type?'auto':Math.max(0,100*(v.end-v.at)/duration)+'%',transform:primary.has(v)?'translateX('+offset+'px)':''}"
              :title="title(v)" :aria-label="title(v)" @pointerdown.stop="begin($event,v)" @click.stop="($event.detail===0)&&emit('select',[v])">
              {{v.type?label(v.type):v.extra?'◇':v.kind==='hold'?'━':v.lock?'◆':'●'}}
            </button>
          </div>
          <div class="re-lasso" v-if="box" :style="box"></div>
        </div>
        <div class="re-needle" v-if="cursor>=start&&cursor<=stop" :style="{left:x(cursor)}"></div>
      </div>
    </div>
  </div>
</template>
