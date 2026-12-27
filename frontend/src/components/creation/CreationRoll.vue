<script setup>
import {computed,onBeforeUnmount,onMounted,ref,watch} from 'vue';
import {useCreationStore} from '../../stores/creation.js';
import {clock,measures,lastTick,moveBeat} from '../../core/creation/document.js';
import {themeColor,TRACK_FALLBACK} from '../../core/palette.js';
import {noteName} from '../../core/util.js';
import {seconds} from '../../core/creation/labels.js';
import {t} from '../../core/i18n.js';
import Icon from '../Icon.vue';
import ChordStrip from '../arrange/ChordStrip.vue';
import {recalculateHarmony} from '../../core/arrange_review.js';
import {detectHarmony,protectChords} from '../../core/chord_track.js';
const props=defineProps({peaks:Float32Array,duration:Number,threshold:Number,playing:Boolean});
const emit=defineEmits(['seek','choose','insert','bars']);
const c=useCreationStore();
const cv=ref(),wrap=ref(),left=ref(0),drag=ref(null);
const gutter=43,top=32,wave=72,px=ref(0);
const score=computed(()=>c.preview?.doc||c.doc);
const origin=computed(()=>clock(c.doc));
const time=computed(()=>clock(score.value));
const bars=computed(()=>measures(score.value));
const length=computed(()=>Math.max(.1,time.value.sec(lastTick(score.value))));
const span=computed(()=>Math.min(length.value,Math.max(1,16/c.zoom)));
const overview=computed(()=>c.panel==='arrange');
const visibleTracks=computed(()=>score.value.tracks.filter(t=>t.notes.length));
const harmony=computed(()=>{
  const manual=score.value.markers.filter(m=>m.kind==='chord');
  return manual.length?manual:analyse(score.value);
});
function harmonySong(doc){
  return {tpb:doc.tpb,tracks:doc.tracks,sigMap:doc.meters,totalTicks:lastTick(doc)};
}
function analyse(doc){
  return protectChords(detectHarmony(harmonySong(doc),{bars:measures(doc)}),doc.markers);
}
function analyseSelection(){
  if(c.preview||c.busy||!c.region)return;
  writeHarmony(recalculateHarmony(harmonySong(c.doc),null,harmony.value,c.region,bars.value));
}
function writeHarmony(chords){
  if(c.preview||c.busy)return;
  c.edit(doc=>({...doc,markers:[...doc.markers.filter(m=>m.kind!=='chord'),...chords].sort((a,b)=>a.tick-b.tick)}),t('和弦轨'),'arrange');
}
const max=computed(()=>Math.max(0,length.value-span.value));
const items=computed(()=>{
  const events=[],muted=new Set(c.muted);
  let lo=127,hi=0;
  for(const [index,tr] of score.value.tracks.entries()){
    if(!overview.value&&muted.has(tr.id))continue;
    for(const n of tr.notes){
      const active=!c.track||tr.id===c.track;
      if(active){lo=Math.min(lo,n.midi);hi=Math.max(hi,n.midi);}
      events.push({id:n.id,n,index,track:tr.id,active,start:time.value.sec(n.start),end:time.value.sec(n.end)});
    }
  }
  if(hi<lo){lo=48;hi=72;}
  const padding=Math.max(2,Math.ceil((22-hi+lo)/2));
  return {events:events.sort((a,b)=>Number(a.active)-Number(b.active)),lo:Math.max(0,lo-padding),hi:Math.min(127,hi+padding)};
});
const pos=computed(()=>gutter+(c.playhead-left.value)/span.value*(px.value-gutter));
const drawState={notes:[],anchors:[],row:8,body:0};
let observer,themeObserver,frame;
function keepVisible(sec){
  if(sec<left.value||sec>=left.value+span.value-.01)left.value=Math.min(max.value,Math.max(0,sec-span.value*.18));
}
function paint(){
  const canvas=cv.value;if(!canvas||!score.value)return;
  const w=canvas.clientWidth,h=canvas.clientHeight;
  px.value=w;
  if(w<80||h<80)return;
  const ratio=Math.min(3,window.devicePixelRatio||1);
  canvas.width=Math.round(w*ratio);canvas.height=Math.round(h*ratio);
  const ctx=canvas.getContext('2d');
  ctx.setTransform(ratio,0,0,ratio,0,0);
  const ink=themeColor('--ink'),soft=themeColor('--surface'),bg=themeColor('--canvas'),
    line=themeColor('--hairline'),secondary=themeColor('--steel'),accent=themeColor('--accent'),warn=themeColor('--amber');
  const x=sec=>gutter+(sec-left.value)/span.value*(w-gutter);
  const rect=(color,x,y,width,height,opacity=1)=>{
    ctx.globalAlpha=opacity;ctx.fillStyle=color;ctx.fillRect(x,y,width,height);ctx.globalAlpha=1;
  };
  const label=(str,left,y,color=secondary,font='11px system-ui')=>{
    ctx.fillStyle=color;ctx.font=font;ctx.fillText(str,left,y);
  };
  const body=top+(props.peaks?.length?wave:0)+18;
  const {lo,hi,events}=items.value;
  const row=(h-body)/(hi-lo+1);
  drawState.row=row;drawState.body=body;drawState.notes=[];drawState.anchors=[];
  rect(bg,0,0,w,h);rect(soft,0,0,w,top);
  if(!overview.value)for(let note=lo;note<=hi;note++){
    const y=body+(hi-note)*row,black=[1,3,6,8,10].includes(note%12);
    if(black)rect(soft,0,y,w,row);
    if(note%12===0)rect(line,0,y+row-1,w,1);
    if(black)rect(secondary,0,y,24,Math.max(1,row-.5),.72);
    if(note%12===0||note%12===5&&row>8)label(noteName(note),6,y+row*.7,ink,'10px system-ui');
  }
  const t0=time.value.tick(left.value),t1=time.value.tick(left.value+span.value);
  const start=bars.value.indexAt(t0),end=bars.value.indexAt(t1);
  ctx.save();ctx.beginPath();ctx.rect(gutter,0,w-gutter,h);ctx.clip();
  const a=x(c.region.from),b=x(c.region.to);
  rect(accent,a,0,b-a,3,.95);
  rect(accent,a,top,b-a,h-top,.035);
  const stride=Math.max(1,Math.ceil((end-start+1)*52/(w-gutter)));
  let anchorCount=0;
  for(let j=start;j<=end;j+=stride){
    const bar=bars.value.at(j);
    const gap=Math.max(1,Math.round(score.value.tpb*4/bar.den));
    const step=Math.max(gap,Math.ceil(bar.length/48));
    const originX=x(time.value.sec(bar.start));
    rect(line,originX,0,1,h);
    label(String(j+1),originX+5,15,ink,'600 11px system-ui');
    if(stride>1)continue;
    for(let tick=bar.start;tick<bar.end&&anchorCount<2048;tick+=step){
      anchorCount++;
      const startX=x(time.value.sec(tick));
      if(tick!==bar.start){
        rect(line,startX,body,1,h-body,.54);
        rect(secondary,startX,top-5,1,5,.56);
      }
      if(c.panel==='tempo'&&tick>0&&tick<lastTime.value){
        rect(accent,startX-3,top-10,6,6,.82);drawState.anchors.push({x:startX,tick});
      }
    }
  }
  for(const point of time.value.map){
    if(point.tick<t0||point.tick>t1)continue;
    const cx=x(point.sec);
    rect(accent,cx,0,1,body,.4);
    if(c.panel==='tempo'||!point.tick)label('♩ '+Math.round(6e7/point.us),cx+8,28,accent,'10px system-ui');
    if(point.tick)drawState.anchors.push({x:cx,tick:point.tick});
  }
  if(props.peaks?.length){
    const middle=top+wave/2;
    rect(accent,gutter,middle,w-gutter,1,.35);
    const factor=props.peaks.length/props.duration;
    for(let col=0;col<w-gutter;col++){
      const idx=(left.value+col/(w-gutter)*span.value)*factor;
      const stop=Math.min(props.peaks.length,Math.ceil(idx+span.value/(w-gutter)*factor));
      let amp=0;
      for(let j=Math.floor(idx);j<stop;j++)amp=Math.max(amp,props.peaks[j]);
      if(amp)rect(accent,gutter+col,middle-amp*31,1,amp*62,.68);
    }
  }
  rect(soft,gutter,body-18,w,18);
  for(const m of harmony.value){
    if(m.kind!=='chord'||m.tick>t1||m.end<=t0)continue;
    const anchor=x(time.value.sec(m.tick)),limit=x(time.value.sec(m.end));
    if(limit-anchor>29)label(m.name,anchor+4,body-5,secondary,'600 10px system-ui');
  }
  if(a>gutter)rect(secondary,gutter,body,a-gutter,h-body,.06);
  if(b<w)rect(secondary,b,body,w-b,h-body,.06);
  const colors=score.value.tracks.map((_,i)=>themeColor('--track-'+(i%8+1),TRACK_FALLBACK[i%8]));
  if(overview.value){
    const lanes=visibleTracks.value;
    const height=(h-body)/Math.max(1,lanes.length);
    const numbers=new Map(lanes.map((tr,i)=>[tr.id,i]));
    const groups=new Map(),muted=new Set(c.muted);
    for(const tr of lanes){
      const y=body+height*numbers.get(tr.id);
      if(tr.id===c.track)rect(accent,gutter,y,w-gutter,height,.09);
      rect(line,gutter,y,w-gutter,1);
      groups.set(tr.id,{lo:127,hi:0});
    }
    for(const {track,n} of events){
      const range=groups.get(track);if(!range)continue;
      range.lo=Math.min(range.lo,n.midi);range.hi=Math.max(range.hi,n.midi);
    }
    for(const item of events){
      if(item.end<left.value||item.start>left.value+span.value)continue;
      const {track,n,index}=item,range=groups.get(track);if(!range)continue;
      const y=body+numbers.get(track)*height;
      const start=x(item.start),width=Math.max(2,x(item.end)-start);
      const opacity=muted.has(track) ? .16 : (!c.track||c.track===track) ? .98 : .57;
      rect(colors[index],start,y+2,width,Math.max(1,height-4),opacity*.12);
      const pitch=(range.hi-n.midi+1)/(range.hi-range.lo+2);
      rect(colors[index],start,y+height*(.1+pitch*.75),width,Math.max(1,Math.min(4,height*.14)),opacity);
    }
    ctx.restore();
    ctx.save();
    for(const [i,tr] of lanes.entries()){
      const index=score.value.tracks.indexOf(tr),y=body+i*height;
      rect(colors[index],0,y+1,3,Math.max(1,height-2));
      if(height>12)label(String(index+1).padStart(2,'0'),10,y+height/2+3,tr.id===c.track?accent:secondary);
    }
  }else for(const item of events){
    if(item.end<left.value||item.start>left.value+span.value||item.n.midi>hi||item.n.midi<lo)continue;
    const {n,index,active}=item;
    const l=x(item.start),y=body+(hi-n.midi)*row;
    const width=Math.max(3,x(item.end)-l-1),height=Math.max(2,row-.9);
    const color=n.confidence!=null&&n.confidence<props.threshold?warn:colors[index];
    rect(color,l,y,width,height,active?.84:.14);
    if(n.locked)rect(ink,l,y,Math.min(3,width),height,.85);
    if(item.id===c.focus){
      ctx.strokeStyle=ink;ctx.lineWidth=1.8;ctx.strokeRect(l-1,y-1,width+2,height+2);
    }
    if(active)drawState.notes.push({...item,l,y,width,height});
  }
  ctx.restore();
  rect(line,gutter-1,0,1,h);
  label(t('小节'),5,20);
  label('MIDI',5,body-5,secondary,'10px system-ui');
  if(props.peaks?.length)label(t('原声'),5,top+wave/2+4,accent);
}
const lastTime=computed(()=>lastTick(score.value));
function refresh(){cancelAnimationFrame(frame);frame=requestAnimationFrame(paint);}
function point(e){
  const bounds=cv.value.getBoundingClientRect();
  const x=e.clientX-bounds.left,y=e.clientY-bounds.top;
  const sec=Math.max(0,Math.min(length.value,left.value+(x-gutter)/(bounds.width-gutter)*span.value));
  return {x,y,sec};
}
function down(e){
  if(e.button!==0)return;
  const {x,y,sec}=point(e);
  if(x<gutter&&(!overview.value||y<drawState.body))return;
  if(y<top&&c.panel==='tempo'&&!c.preview){
    const anchor=drawState.anchors.find(a=>Math.abs(x-a.x)<9);
    if(anchor){drag.value={...anchor,sec,x};cv.value.setPointerCapture(e.pointerId);return;}
  }
  if(y<top&&e.shiftKey){
    const at=bars.value.indexAt(time.value.tick(sec))+1;
    emit('bars',Math.min(c.startBar,at),Math.max(c.startBar,at));
    return;
  }
  if(overview.value&&y>=drawState.body){
    const track=visibleTracks.value[Math.floor((y-drawState.body)*visibleTracks.value.length/(cv.value.clientHeight-drawState.body))];
    if(track)c.track=track.id;
    if(x>=gutter)emit('seek',sec);
    return;
  }
  const found=drawState.notes.findLast(p=>p.l-2<=x&&p.l+p.width+2>=x&&p.y-2<=y&&p.y+p.height+2>=y);
  if(found&&!c.preview){emit('choose',found.id);return;}
  emit('seek',sec);
}
function move(e){
  if(!drag.value)return;
  const {sec,x}=point(e);
  drag.value={...drag.value,sec,x};
}
function release(e){
  if(!drag.value)return;
  const {tick,sec}=drag.value;drag.value=null;
  if(e.type==='pointerup'&&Math.abs(sec-origin.value.sec(tick))>.001)
    c.edit(d=>moveBeat(d,tick,sec),t('拖动拍点'),'tempo');
}
function insert(e){
  if(c.preview)return;
  if(overview.value){c.panel='review';return;}
  const {x,y,sec}=point(e);
  if(y<drawState.body||x<gutter||drawState.notes.some(p=>p.l-2<=x&&p.l+p.width+2>=x&&p.y-2<=y&&p.y+p.height+2>=y))return;
  emit('insert',{start:origin.value.tick(sec),midi:items.value.hi-Math.floor((y-drawState.body)/drawState.row)});
}
function zoom(amount){
  const at=c.playhead;
  c.zoom=Math.max(.25,Math.min(12,c.zoom*amount));left.value=Math.min(max.value,Math.max(0,at-span.value*.25));
}
watch(()=>c.playhead,sec=>keepVisible(sec));
watch([left,score,span,items,()=>c.focus,()=>c.region,()=>c.panel,()=>props.peaks,()=>props.threshold],refresh);
watch(max,v=>{left.value=Math.min(left.value,v);});
onMounted(()=>{
  observer=new ResizeObserver(refresh);observer.observe(wrap.value);
  themeObserver=new MutationObserver(refresh);
  themeObserver.observe(document.documentElement,{attributes:true,attributeFilter:['class','style','data-theme']});
  keepVisible(c.playhead);refresh();
});
onBeforeUnmount(()=>{observer?.disconnect();themeObserver?.disconnect();cancelAnimationFrame(frame);});
</script>
<template>
  <div class="cd-roll">
    <div class="cd-row ruler">
      <button @click="left=Math.max(0,c.playhead-span*.2)" :title="t('定位播放头')" :aria-label="t('定位播放头')"><Icon name="target" :size="15"/></button>
      <span>{{seconds(left)}} – {{seconds(Math.min(length,left+span))}}</span>
      <span class="cd-ellipsis tip"/>
      <button @click="zoom(.8)" :aria-label="t('缩小')"><Icon name="minus" :size="14"/></button>
      <button @click="c.zoom=1" :title="t('重置缩放')">{{Math.round(c.zoom*100)}}%</button>
      <button @click="zoom(1.25)" :aria-label="t('放大')"><Icon name="plus" :size="14"/></button>
    </div>
    <ChordStrip v-if="harmony.length" :track="harmony" :tick="time.tick(c.playhead)" :editable="!c.preview&&!c.busy"
      :range="c.region" @local="analyseSelection" @analyse="writeHarmony(analyse(score))" @change="writeHarmony" @seek="tick=>emit('seek',time.sec(tick))"/>
    <div class="canvas-wrap" ref="wrap">
      <canvas :data-roll-mode="overview?'arrange':'review'" data-creation-roll ref="cv" tabindex="0" :aria-label="t('同步钢琴卷帘')" @pointerdown="down" @pointermove="move" @pointerup="release" @pointercancel="release" @dblclick="insert" @keydown.left.prevent="emit('seek',c.playhead-.1)" @keydown.right.prevent="emit('seek',c.playhead+.1)" />
      <i v-if="pos>=gutter&&pos<=px" :style="{left:pos+'px'}" class="cursor"/>
      <i v-if="drag" class="anchor" :style="{left:drag.x+'px'}"><span>{{seconds(drag.sec)}}</span></i>
    </div>
    <input v-if="max>0" v-model.number="left" type="range" min="0" :max="max" :step="Math.max(.005,span/500)" :aria-label="t('平移时间轴')">
  </div>
</template>
<style scoped>
.cd-roll{display:flex;flex:1;min-height:154px;flex-direction:column;min-width:0;overflow:hidden}
.canvas-wrap{flex:1;min-height:0;position:relative;overflow:hidden}
canvas{width:100%;height:100%;display:block;touch-action:none;cursor:crosshair}
.ruler{padding:5px 8px;font-size:var(--fs-xs);font-variant-numeric:tabular-nums;color:var(--steel);border-bottom:1px solid var(--hairline);white-space:nowrap}
.ruler .tip{margin-left:auto;font-size:var(--fs-xs)}
.ruler button{border-color:transparent;padding:3px 4px;background:none}
i{position:absolute;top:0;bottom:0;border-left:1.5px solid var(--danger);pointer-events:none}
.cursor:after{content:'';position:absolute;top:0;left:-5px;border:5px solid transparent;border-top:8px solid var(--danger)}
i.anchor{border-color:var(--accent)}
.anchor span{display:block;padding:4px;background:var(--accent);color:var(--on-accent,white);font-style:normal}
.cd-roll input[type="range"]{width:calc(100% - 58px);margin:4px 10px 4px auto;height:10px;accent-color:var(--accent)}
</style>
