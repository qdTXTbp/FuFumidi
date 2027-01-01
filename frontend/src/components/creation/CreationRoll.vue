<script setup>
import {computed,onBeforeUnmount,onMounted,ref,shallowRef,watch} from 'vue';
import {useCreationStore} from '../../stores/creation.js';
import {clock,measures,lastTick,moveBeat} from '../../core/creation/document.js';
import {axisFor,clamp,indexParts,nearestStem,noteDrag,pitchRows,rollLayout} from '../../core/creation/roll-layout.js';
import {drawRoll,partColor} from '../../core/creation/roll-paint.js';
import {editNote} from '../../core/creation/review.js';
import {noteName} from '../../core/util.js';
import {seconds,labels} from '../../core/creation/labels.js';
import {pointerDrag} from '../../core/direct-manipulation.js';
import {t} from '../../core/i18n.js';
import Icon from '../Icon.vue';
import ChordStrip from '../arrange/ChordStrip.vue';
import {recalculateHarmony} from '../../core/arrange_review.js';
import {chordIndex,chordPair,detectHarmony,protectChords} from '../../core/chord_track.js';

const props=defineProps({peaks:Float32Array,duration:Number,threshold:Number,playing:Boolean,practice:Object});
const emit=defineEmits(['seek','choose','insert','bars','stop']);
const c=props.practice||useCreationStore(),names=computed(labels);
const cv=ref(),wrap=ref(),left=ref(0),cursor=ref('crosshair');
const showTracks=ref(true),showWave=ref(true),showVelocity=ref(true),showChords=ref(false);
const width=ref(600),height=ref(380),first=ref(0),drag=shallowRef(null),holding=ref(false);
const score=computed(()=>c.preview?.doc||c.timeline);
const time=computed(()=>clock(score.value));
const bars=computed(()=>measures(score.value));
const lastTime=computed(()=>lastTick(score.value));
const length=computed(()=>Math.max(.1,time.value.sec(lastTime.value)));
const span=computed(()=>Math.min(length.value,Math.max(1,16/c.zoom)));
const max=computed(()=>Math.max(0,length.value-span.value));
const parts=computed(()=>indexParts(score.value.tracks,time.value));
const selected=computed(()=>parts.value.find(p=>p.tr.id===c.track));
const active=computed(()=>selected.value?.tr.id||'');
const rows=computed(()=>pitchRows(parts.value,active.value));
const hasWave=computed(()=>!!props.peaks?.length&&props.duration>0);
const layout=computed(()=>rollLayout(width.value,height.value,parts.value.length,{
  overview:showTracks.value,velocity:showVelocity.value,wave:hasWave.value&&showWave.value,
}));
const axis=computed(()=>axisFor(layout.value,left.value,span.value));
const visible=computed(()=>parts.value.slice(first.value,first.value+layout.value.count));
const tick=computed(()=>time.value.tick(c.playhead));
const bar=computed(()=>bars.value.at(bars.value.indexAt(tick.value)));
const pos=computed(()=>axis.value.x(c.playhead));
const harmony=computed(()=>{
  const manual=score.value.markers.filter(m=>m.kind==='chord');
  return manual.length?manual:analyse(score.value);
});
const current=computed(()=>chordPair(harmony.value,tick.value));
const chords=computed(()=>{
  const x=axis.value.x,track=harmony.value,out=[];
  const {width:w,gutter}=layout.value;
  const from=Math.max(0,chordIndex(track,time.value.tick(left.value)));
  for(let i=from;i<track.length;i++){
    const m=track[i],a=Math.max(gutter,x(time.value.sec(m.tick)));
    if(a>=w)break;
    const b=Math.min(w,x(time.value.sec(m.end)));
    if(b>a){
      const width=b-a;
      const text=width>=m.name.length*6.9+3?m.name:'·';
      out.push({m,text,style:{left:a+'px',width:width+'px'}});
    }
  }
  return out;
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
function writeHarmony(track){
  if(c.preview||c.busy)return;
  c.edit(doc=>({...doc,markers:[...doc.markers.filter(m=>m.kind!=='chord'),...track].sort((a,b)=>a.tick-b.tick)}),t('和弦轨'),'arrange');
}
const partName=({tr,index})=>(tr.role&&names.value[tr.role])||tr.name||t('轨道')+' '+(index+1);
function selectTrack(id){
  if(!c.preview&&id!==c.track){c.track=id;c.focus='';}
}
function page(change){
  first.value=clamp(first.value+change,0,parts.value.length-layout.value.count);
}
function keepVisible(sec){
  if(sec<left.value||sec>=left.value+span.value-.01)left.value=clamp(sec-span.value*.18,0,max.value);
}
let observer,themeObserver,frame,hit={notes:[],anchors:[],stems:[],row:1};
const themeVersion=ref(0);
function tint(index){void themeVersion.value;return partColor(index);}
function paint(){
  if(!cv.value||!score.value)return;
  hit=drawRoll(cv.value,{
    layout:layout.value,axis:axis.value,parts:parts.value,visible:visible.value,track:active.value,muted:new Set(c.muted),
    time:time.value,bars:bars.value,rows:rows.value,region:c.region,score:score.value,left:left.value,span:span.value,
    threshold:props.threshold,focus:c.focus,tempo:c.panel==='tempo',lastTick:lastTime.value,
    peaks:props.peaks,duration:props.duration,preview:drag.value,
  });
}
function refresh(){cancelAnimationFrame(frame);frame=requestAnimationFrame(paint);}
function point(e){
  const bounds=cv.value.getBoundingClientRect();
  const x=e.clientX-bounds.left,y=e.clientY-bounds.top;
  return {x,y,sec:clamp(axis.value.sec(x),0,length.value)};
}
function findNote(x,y){
  return hit.notes.findLast(p=>p.l-1<=x&&p.l+p.width+1>=x&&p.y<=y&&p.y+p.height+1>=y);
}
function action(e){
  const {x,y,sec}=point(e),{top,body,end,gutter,lanes,strip,velocityHeight}=layout.value;
  if(x<gutter)return null;
  if(y<top&&e.shiftKey)return {mode:'bars',sec};
  if(y<top&&c.panel==='tempo'&&!c.preview&&!c.busy){
    const anchor=hit.anchors.find(a=>Math.abs(x-a.x)<8);
    if(anchor)return {mode:'tempo',tick:anchor.tick,x,sec};
  }
  if(y>=lanes&&y<body)return {mode:'track',track:visible.value[Math.floor((y-lanes)/strip)]?.tr.id,sec};
  if(y<body||c.preview||c.busy)return {mode:'seek',sec};
  const stem=y>=end&&velocityHeight;
  const note=stem?nearestStem(hit.stems,x,y,c.focus):findNote(x,y);
  if(!note)return {mode:'pan',sec};
  const edge=note.drum?0:Math.min(6,Math.floor(note.width*.22));
  const mode=note.locked?'locked':stem?'velocity':edge&&x<note.l+edge?'start':edge&&x>note.l+note.width-edge?'end':'move';
  return {mode,sec,...note};
}
const cursors={tempo:'ew-resize',velocity:'ns-resize',start:'ew-resize',end:'ew-resize',
  move:'grab',pan:'grab',locked:'pointer',seek:'crosshair',bars:'pointer',track:'pointer'};
function hover(e){
  if(!gesture.active)cursor.value=cursors[action(e)?.mode]||'default';
}
function tap(data){
  if(data.mode==='bars'){
    const at=bars.value.indexAt(time.value.tick(data.sec))+1;
    emit('bars',Math.min(c.startBar,at),Math.max(c.startBar,at));
  }else if(data.id)emit('choose',data.id);
  else{
    if(data.track)selectTrack(data.track);
    emit('seek',data.sec);
  }
}
function clear(){
  drag.value=null;holding.value=false;cursor.value='crosshair';
}
function saveNote(note,patch){
  if(!patch||c.busy||c.preview||note.locked||!Object.keys(patch).some(k=>patch[k]!==note.n[k]))return;
  c.focus=note.id;
  c.edit(d=>editNote(d,note.id,patch,{lockAfter:false}),t('人工校对'),'review');
}
const gesture=pointerDrag({
  start(e){
    const item=action(e);
    if(!item)return false;
    holding.value=true;
    return {...item,axis:axis.value,time:time.value,keys:rows.value.keys,row:hit.row,initial:left.value,doc:score.value};
  },
  move(e,{payload:data,dx,dy}){
    const {mode,n,id}=data;
    if(mode==='locked'||mode==='bars')return;
    if(mode==='pan'){
      cursor.value='grabbing';left.value=clamp(data.initial-dx*span.value/(width.value-layout.value.gutter),0,max.value);return;
    }
    if(!drag.value&&props.playing)emit('stop');
    const {x,y,sec}=point(e);
    const view={id,mode,x,y,sec};
    if(mode==='velocity'){
      const vel=clamp(Math.round(n.vel-dy*127/(layout.value.velocityHeight-11)),1,127);
      view.patch={vel};view.label=t('力度')+' '+vel;
    }else if(n){
      cursor.value=mode==='move'?'grabbing':'ew-resize';
      const patch=noteDrag(data,dx,dy),start=data.time.sec(patch.start??n.start),end=data.time.sec(patch.end??n.end);
      view.patch=patch;view.label=noteName(patch.midi??n.midi)+' · '+seconds(start)+' – '+seconds(end)+' · '+(end-start).toFixed(3)+' s';
    }else view.label=seconds(sec);
    drag.value=view;
  },
  commit(e,{payload:data}){
    const next=drag.value;
    clear();
    if(!next||score.value!==data.doc)return;
    if(data.mode==='tempo'){
      if(!c.preview&&!c.busy&&Math.abs(next.sec-data.time.sec(data.tick))>.001)c.edit(d=>moveBeat(d,data.tick,next.sec),t('拖动拍点'),'tempo');
    }else if(next.id)saveNote(data,next.patch);
    else tap({...data,sec:next.sec});
  },
  tap(e,{payload:data}){clear();tap(data);},
  cancel(reason,{payload:data}){if(data.mode==='pan')left.value=clamp(data.initial,0,max.value);clear();},
});
function insert(e){
  if(c.preview||c.busy)return;
  const {x,y,sec}=point(e),{body,end,gutter}=layout.value;
  if(y<body||y>=end||x<gutter||findNote(x,y))return;
  const midi=rows.value.keys[Math.floor((y-body)/hit.row)];
  if(midi!=null)emit('insert',{start:time.value.tick(sec),midi});
}
function keydown(e){
  if(gesture.active||e.ctrlKey||e.metaKey)return;
  if(e.key==='ArrowLeft'||e.key==='ArrowRight')emit('seek',c.playhead+(e.key==='ArrowLeft'?-.1:.1));
  else if(e.key==='ArrowUp'||e.key==='ArrowDown'){
    const list=hit.notes,idx=list.findIndex(p=>p.id===c.focus);
    const delta=e.key==='ArrowUp'?1:-1;
    if(e.altKey&&idx>=0){
      const note=list[idx];saveNote(note,{vel:clamp(note.n.vel+delta*(e.shiftKey?10:1),1,127)});
    }else if(list.length)emit('choose',list[idx<0?0:(idx+delta+list.length)%list.length].id);
  }else return;
  e.preventDefault();e.stopPropagation();
}
function zoom(amount,x=clamp(pos.value,layout.value.gutter,width.value)){
  const previous=axis.value;
  c.zoom=clamp(c.zoom*amount,.25,12);
  left.value=previous.zoomLeft(x,span.value,length.value);
}
function wheel(e){
  if(gesture.active)return;
  const {x,y}=point(e),{gutter,lanes,body,count}=layout.value;
  if(e.ctrlKey||e.metaKey)zoom(Math.exp(-clamp(e.deltaY,-150,150)*.002),clamp(x,gutter,width.value));
  else if(y>=lanes&&y<body&&parts.value.length>count&&!e.shiftKey)page(Math.sign(e.deltaY));
  else if(e.shiftKey||Math.abs(e.deltaX)>Math.abs(e.deltaY)){
    left.value=clamp(left.value+(e.deltaX||e.deltaY)*span.value/(width.value-gutter),0,max.value);
  }else return;
  e.preventDefault();e.stopPropagation();
}
watch([selected,()=>layout.value.count,parts],()=>{
  page(0);
  const i=parts.value.indexOf(selected.value),count=layout.value.count;
  if(i>=0&&count&&(i<first.value||i>=first.value+count))first.value=Math.max(0,i-count+1);
},{immediate:true});
watch(()=>c.project?.id,()=>{first.value=0;left.value=0;keepVisible(c.playhead);});
watch(()=>c.playhead,sec=>{if(!gesture.active)keepVisible(sec);});
watch([left,score,span,active,visible,layout,drag,()=>c.muted,()=>c.focus,()=>c.region,()=>c.panel,()=>props.peaks,()=>props.duration,()=>props.threshold],refresh);
watch([score,active,layout],()=>gesture.cancel('changed'));
watch(max,v=>{left.value=Math.min(left.value,v);});
onMounted(()=>{
  observer=new ResizeObserver(([entry])=>{
    width.value=Math.max(120,Math.round(entry.contentRect.width));height.value=Math.max(180,Math.round(entry.contentRect.height));
    refresh();
  });
  observer.observe(wrap.value);
  themeObserver=new MutationObserver(()=>{themeVersion.value++;refresh();});
  themeObserver.observe(document.documentElement,{attributes:true,attributeFilter:['class','style','data-theme']});
  keepVisible(c.playhead);refresh();
});
onBeforeUnmount(()=>{gesture.cancel('unmount');observer?.disconnect();themeObserver?.disconnect();cancelAnimationFrame(frame);});
</script>
<template>
  <div class="cd-roll" :data-dragging="holding" data-roll-mode="linked">
    <div class="cd-row ruler">
      <button @click="left=clamp(c.playhead-span*.2,0,max)" :title="t('定位播放头')" :aria-label="t('定位播放头')"><Icon name="target" :size="15"/></button>
      <span class="meter" data-roll-meter>{{+time.bpm(tick).toFixed(1)}} BPM · {{bar.num}}/{{bar.den}}</span>
      <span class="times">{{seconds(left)}} – {{seconds(Math.min(length,left+span))}}</span>
      <span class="cd-push"/>
      <button v-if="hasWave" data-roll-wave :aria-pressed="showWave" :class="{active:showWave}" @click="showWave=!showWave">{{t('原声')}}</button>
      <button data-roll-parts :aria-pressed="showTracks" :class="{active:showTracks}" @click="showTracks=!showTracks">{{t('声部')}}</button>
      <template v-if="showTracks&&parts.length>layout.count">
        <button data-part-prev :disabled="!first" :title="t('上一组声部')" :aria-label="t('上一组声部')" @click="page(-layout.count)"><Icon class="flip" name="chevron" :size="13"/></button>
        <button data-part-next :disabled="first+layout.count>=parts.length" :title="t('下一组声部')" :aria-label="t('下一组声部')" @click="page(layout.count)"><Icon name="chevron" :size="13"/></button>
      </template>
      <button data-roll-velocity :aria-pressed="showVelocity" :class="{active:showVelocity}" @click="showVelocity=!showVelocity">{{t('力度')}}</button>
      <i class="cd-divider"/>
      <button @click="zoom(.8)" :disabled="c.zoom<=.25" :aria-label="t('缩小')"><Icon name="minus" :size="14"/></button>
      <button data-roll-reset @click="zoom(1/c.zoom)" :title="t('重置缩放')">{{Math.round(c.zoom*100)}}%</button>
      <button @click="zoom(1.25)" :disabled="c.zoom>=12" :aria-label="t('放大')"><Icon name="plus" :size="14"/></button>
    </div>
    <ChordStrip v-if="showChords&&harmony.length" :track="harmony" :tick="tick" :editable="!c.preview&&!c.busy"
      :range="c.region" @local="analyseSelection" @analyse="writeHarmony(analyse(score))" @change="writeHarmony" @seek="tick=>emit('seek',time.sec(tick))"/>
    <div class="canvas-wrap" ref="wrap" @wheel="wheel">
      <canvas data-roll-mode="linked" data-creation-roll ref="cv" tabindex="0"
        :aria-label="t('同步钢琴卷帘')" :aria-description="t('上下键选音，Alt 加上下键调整力度，Esc 取消拖动')"
        :style="{cursor}" @pointerdown="gesture.down" @pointermove="hover" @dblclick="insert" @keydown="keydown"/>
      <div class="harmony" :style="{top:layout.top+'px',height:layout.chord+'px'}">
        <button :style="{width:layout.gutter+'px'}" data-chord-toggle :class="{active:showChords}" :disabled="!harmony.length" :aria-expanded="showChords"
          :title="t('编辑和弦')" @click="showChords=!showChords">{{t('和弦')}}<Icon name="chevron" :class="{flip:showChords}" :size="11"/></button>
        <button v-for="{m,text,style} in chords" :key="m.tick" :style="style" :aria-label="m.name" :aria-current="current.now===m?'true':undefined"
          :title="m.name+' · '+seconds(time.sec(m.tick))" :data-chord-at="m.tick" @click="emit('seek',time.sec(m.tick))">
          <span>{{text}}</span>
        </button>
      </div>
      <div v-if="visible.length" class="part-titles" :style="{top:layout.lanes+'px',width:layout.gutter+'px'}" role="group" :aria-label="t('声部')">
        <button v-for="p in visible" :key="p.tr.id" :data-part="p.tr.id" :disabled="!!c.preview" :aria-pressed="p.tr.id===active"
          :class="{muted:c.muted.includes(p.tr.id)}" :title="partName(p)" :style="{'--tone':tint(p.index),height:layout.strip+'px'}" @click="selectTrack(p.tr.id===active?'':p.tr.id)">
          <span class="cd-ellipsis">{{partName(p)}}</span><Icon v-if="p.tr.locked" name="lock" :size="11"/>
        </button>
      </div>
      <i v-if="pos>=layout.gutter&&pos<=width" :style="{left:pos+'px'}" class="cursor"/>
      <i v-if="drag" class="anchor" :style="{left:clamp(drag.x,layout.gutter,width-1)+'px'}"/>
      <output v-if="drag" class="value-tip" :style="{left:clamp(drag.x+10,6,width-220)+'px',top:clamp(drag.y-32,3,height-32)+'px'}">{{drag.label}}</output>
    </div>
    <input v-if="max>0" v-model.number="left" data-roll-pan type="range" min="0" :max="max" :step="Math.max(.005,span/500)" :aria-label="t('平移时间轴')" :style="{marginLeft:layout.gutter+'px'}">
    <div class="roll-info cd-row">
      <span class="cd-ellipsis part-caption" :style="{'--tone':selected?tint(selected.index):'var(--accent)'}">{{selected?partName(selected):t('全部声部')}}</span>
      <span v-if="rows.drums" data-roll-drums>{{t('鼓组网格')}}</span>
      <span class="cd-push">{{t('小节')}} {{bar.index+1}}</span>
      <span v-if="harmony.length" class="cd-ellipsis" data-roll-chords>{{current.now?.name||'—'}}　→　{{current.next?.name||'—'}}</span>
    </div>
  </div>
</template>
<style scoped>
.cd-roll{display:flex;flex:1;min-height:280px;flex-direction:column;min-width:0;container-type:inline-size}
.canvas-wrap{flex:1;min-height:192px;position:relative;overflow:hidden;isolation:isolate}
canvas{width:100%;height:100%;display:block;touch-action:none;outline-offset:-2px}
.ruler,.roll-info{padding:4px 8px;font-size:var(--fs-xs);font-variant-numeric:tabular-nums;color:var(--steel);white-space:nowrap;flex:none;gap:var(--sp-1)}
.ruler{overflow-x:auto;scrollbar-width:thin;border-bottom:1px solid var(--hairline)}
.meter{font-weight:600;color:var(--ink)}
.times{margin-left:12px}
.roll-info{border-top:1px solid var(--hairline);gap:var(--sp-3);min-height:25px}
.part-caption{display:flex;align-items:center;gap:var(--sp-2);max-width:55%;color:var(--ink);font-weight:600}
.part-caption:before,.part-titles button:before{content:'';flex:none;width:7px;height:7px;border-radius:50%;background:var(--tone)}
.cd-roll .ruler button{border-color:transparent;padding:3px 6px;background:none;min-height:24px;font-size:var(--fs-xs)}
.flip{transform:rotate(180deg)}
.harmony,.part-titles{position:absolute;left:0}
.harmony{width:100%;border-block:1px solid var(--hairline);background:var(--surface)}
.cd-roll .canvas-wrap button{border:0;background:none;min-height:0;border-radius:0;font-size:var(--fs-xs);justify-content:flex-start;color:var(--steel);padding:0 7px;overflow:hidden;outline-offset:-2px}
.harmony button{position:absolute;height:100%;text-overflow:ellipsis}
.cd-roll .harmony button{box-shadow:inset 1px 0 var(--hairline);font-weight:600}
.cd-roll .harmony button[data-chord-at]{padding:0 1px;justify-content:center;white-space:nowrap;font-variant-numeric:tabular-nums}
.cd-roll .harmony button:is(:first-child,[aria-current="true"]){color:var(--accent);background:var(--cd-soft)}
.cd-roll .part-titles button{display:flex;width:100%;gap:var(--sp-1);box-shadow:inset 0 1px var(--hairline);white-space:nowrap}
.cd-roll .part-titles button[aria-pressed="true"]{background:color-mix(in srgb,var(--tone) 12%,transparent);color:var(--ink);font-weight:650;box-shadow:inset 3px 0 var(--tone)}
.part-titles .muted span{text-decoration:line-through}
.canvas-wrap i{position:absolute;top:0;bottom:0;border-left:1.5px solid var(--danger);pointer-events:none}
.cursor:after{content:'';position:absolute;top:0;left:-5px;border:5px solid transparent;border-top:8px solid var(--danger)}
.canvas-wrap .anchor{border-color:var(--accent)}
.value-tip{position:absolute;max-width:96%;pointer-events:none;padding:5px 9px;border-radius:var(--r-sm);background:var(--accent);color:var(--on-accent,white);font-size:var(--fs-xs);font-variant-numeric:tabular-nums}
.cd-roll input[type="range"]{width:auto;margin:2px 8px;height:12px;accent-color:var(--accent)}
@container (max-width: 600px){.times{display:none}.ruler{gap:2px}}
@container (max-width: 385px){.meter,.cd-divider{display:none}.ruler{padding-inline:3px}.cd-roll .ruler button{padding-inline:4px}}
</style>
