<script setup>
import {ref,computed,watch,onBeforeUnmount,onMounted,onDeactivated} from 'vue';
import { t } from '../../core/i18n.js';

const props=defineProps({duration:Number,song:Object,analysis:Object,map:Object,at:Number,audio:Number,midi:Number});
const emit=defineEmits(['point','seek']);
const cv=ref(null),zoom=ref(1),scroll=ref(0);
const clamp=(value,max)=>Math.min(max,Math.max(0,value));
const duration=computed(()=>Number.isFinite(props.duration)&&props.duration>0?props.duration:0);
const span=computed(()=>(duration.value||1)/zoom.value);
const limit=computed(()=>Math.max(0,duration.value-span.value));
const left=computed(()=>clamp(scroll.value,limit.value));
const pos=a=>(a-left.value)/span.value;
const visible=a=>Number.isFinite(a)&&pos(a)>=-1e-10&&pos(a)<=1+1e-10;
const marker=a=>visible(a)?{left:'min(calc(100% - 2px), '+(100*clamp(pos(a),1))+'%)'}:{display:'none'};
const seconds=s=>Number.isFinite(s)?s.toFixed(3)+' s':'—';
const preview=ref(null),zone=ref(''),cursor=ref('crosshair');
const head=computed(()=>zone.value==='seek'?preview.value:props.at);
const display=computed(()=>Math.max(0,head.value||0));
const aPoint=computed(()=>zone.value==='audio'?preview.value:props.audio);
const mPoint=computed(()=>props.map?.midiToAudio(zone.value==='midi'?preview.value:props.midi));
let resize,renderId=0,drag=null;
function rerender(){if(!renderId)renderId=requestAnimationFrame(()=>{renderId=0;render();});}
onMounted(()=>{
  resize=new ResizeObserver(rerender);
  resize.observe(cv.value);
  window.addEventListener('blur',cancel);
  document.addEventListener('visibilitychange',cancel);
});
onDeactivated(cancel);
onBeforeUnmount(()=>{
  cancel();resize?.disconnect();cancelAnimationFrame(renderId);
  window.removeEventListener('blur',cancel);
  document.removeEventListener('visibilitychange',cancel);
});
watch([()=>props.song,()=>props.analysis,()=>props.map,left,span],rerender);
watch(duration,fit);
watch([()=>props.song,()=>props.map],cancel);
function render(){
  const c=cv.value;if(!c?.clientWidth)return;
  const w=c.clientWidth,h=c.clientHeight,dpr=Math.min(devicePixelRatio||1,2);
  if(c.width!==Math.round(w*dpr))c.width=Math.round(w*dpr);
  if(c.height!==Math.round(h*dpr))c.height=Math.round(h*dpr);
  const g=c.getContext('2d');
  if(!g)return;
  g.setTransform(dpr,0,0,dpr,0,0);g.clearRect(0,0,w,h);
  const css=getComputedStyle(c),color=name=>css.getPropertyValue('--'+name).trim();
  const x=a=>pos(a)*w;
  const grid=color('hairline'),ink=color('steel'),blue=color('accent');
  const spacing=Math.max(.001,span.value*84/w);
  const step=Math.pow(10,Math.floor(Math.log10(spacing)));
  const interval=[1,2,5,10].find(k=>k*step>=spacing)*step;
  const sec0=Math.floor(left.value/interval)*interval;
  g.globalAlpha=.055;g.fillStyle=blue;g.fillRect(0,0,w,22);
  g.globalAlpha=1;g.font='11px system-ui';g.fillStyle=ink;
  for(let i=0;i<180;i++){
    const sec=sec0+interval*i;
    if(x(sec)>w)break;
    g.fillStyle=grid;g.fillRect(x(sec),22,1,h-22);
    g.fillStyle=ink;g.fillText(sec.toFixed(interval<.01?3:interval<1?2:1)+' s',x(sec)+4,15);
  }
  g.fillStyle=grid;g.fillRect(0,h*.53,w,1);
  const peaks=props.analysis?.peaks||[],seconds=props.analysis?.duration||props.duration;
  g.fillStyle=blue;
  const base=h*.28+12;
  const first=Math.max(0,Math.floor(left.value/seconds*peaks.length));
  const last=Math.min(peaks.length,Math.ceil((left.value+span.value)/seconds*peaks.length));
  for(let k=first;k<last;k++){
    const px=x(seconds*k/peaks.length),size=Math.max(1,x(seconds*(k+1)/peaks.length)-px);
    if(px < -size || px>w)continue;
    const [lo,hi]=peaks[k];
    g.fillRect(px,base-hi*h*.18,size,Math.max(1,(hi-lo)*h*.18));
  }
  g.globalAlpha=.4;
  for(const sec of props.analysis?.onsets||[])if(x(sec)>=0&&x(sec)<=w)g.fillRect(x(sec),h*.48,1,h*.04);
  g.globalAlpha=1;
  const {song,map}=props;
  if(!song||!map)return;
  const from=Math.max(map.audioStart,left.value),to=Math.min(map.audioEnd,left.value+span.value);
  if(from>=to)return;
  const start=map.audioToMidi(from),end=map.audioToMidi(to);
  if(start==null||end==null)return;
  const projected=[];
  let low=128,high=0;
  for(const track of song.tracks)for(const n of track.notes) {
    const a=song.baseSec(n.start);if(a>end)break;
    const b=song.baseSec(n.end??(n.start+n.dur));
    if(b<start)continue;
    const pitch=n.midi??n.pitch??n.note??n.key??60;
    low=Math.min(low,pitch);high=Math.max(high,pitch);
    const x0=x(map.midiToAudio(Math.max(start,a))??map.audioStart);
    const x1=x(map.midiToAudio(Math.min(end,b))??map.audioEnd);
    projected.push([x0,x1,pitch,n.vel??96]);
  }
  const intervalPitch=Math.max(10,high-low);
  const dy=h*.35/intervalPitch;
  const palette=color('ink');
  g.fillStyle=palette;
  for(const [a,b,p,v] of projected){
    g.globalAlpha=.48+.5*Math.min(v/127,1);
    g.fillRect(a,h*.755+((low+high)*.5-p)*dy,Math.max(2,b-a),Math.min(6,Math.max(2,dy*.86)));
  }
  g.globalAlpha=.75;g.fillStyle=blue;
  for(const pin of map.anchors){
    const px=x(pin.audioSec+map.offsetSec);
    g.fillRect(px-1,22,2,h-22);
    g.save();g.translate(px,h*.53);g.rotate(Math.PI/4);g.fillRect(-4,-4,8,8);g.restore();
  }
  g.globalAlpha=1;
}

// Pointer motion previews only. A single pointer-up commits the edit, so a
// scrub never starts multiple decoders or creates a saved alignment anchor.
function pan(to){scroll.value=clamp(to,limit.value);}
function fit(){cancel();zoom.value=1;scroll.value=0;}
function scale(factor,ratio){
  if(!duration.value||drag)return;
  const position=ratio??(visible(props.at)?clamp(pos(props.at),1):.5);
  const target=left.value+span.value*position;
  zoom.value=Math.min(256,Math.max(1,zoom.value*factor));
  pan(target-span.value*position);
}
function hit(e,box){
  const y=e.clientY-box.top;
  if(zoom.value>1&&(e.button===1||e.shiftKey))return 'pan';
  if(y<22)return 'seek';
  return y<box.height*.53?'audio':'midi';
}
function begin(e){
  if(!duration.value||drag||e.button!==0&&!(e.button===1&&zoom.value>1))return;
  const c=cv.value,box=c.getBoundingClientRect();
  const area=hit(e,box);
  if(!box.width||(area==='midi'&&!props.map))return;
  e.preventDefault();
  c.focus({preventScroll:true});
  c.setPointerCapture(e.pointerId);
  drag={id:e.pointerId,x:e.clientX,left:left.value,box};
  zone.value=area;
  move(e);
}
function move(e){
  if(!drag){
    const area=hit(e,cv.value.getBoundingClientRect());
    cursor.value=area==='pan'?'grab':area==='seek'?'ew-resize':'crosshair';
    return;
  }
  if(e.pointerId!==drag.id)return;
  const {box}=drag;
  if(zone.value==='pan'){
    pan(drag.left+(drag.x-e.clientX)/box.width*span.value);
    return;
  }
  const value=clamp(left.value+span.value*clamp((e.clientX-box.left)/box.width,1),duration.value);
  preview.value=zone.value==='midi'?props.map?.audioToMidi(value):value;
}
function clearDrag(){
  const id=drag.id;
  drag=null;preview.value=null;zone.value='';cursor.value='crosshair';
  if(cv.value?.hasPointerCapture(id))cv.value.releasePointerCapture(id);
}
function cancel(){
  if(!drag)return;
  if(zone.value==='pan')pan(drag.left);
  clearDrag();
}
function interrupted(e){
  if(drag?.id===e.pointerId)cancel();
}
function finish(e){
  if(drag?.id!==e.pointerId)return;
  move(e);
  const value=preview.value,kind=zone.value;
  clearDrag();
  if(!Number.isFinite(value))return;
  if(kind==='seek')emit('seek',value);
  else if(kind==='audio'||kind==='midi')emit('point',kind,value);
}
function wheel(e){
  if(!duration.value||drag)return;
  const box=cv.value.getBoundingClientRect();
  if(!box.width)return;
  if((e.ctrlKey||e.metaKey)&&e.deltaY){
    scale(e.deltaY<0?2:.5,clamp((e.clientX-box.left)/box.width,1));
  }else if(zoom.value>1&&(e.shiftKey||Math.abs(e.deltaX)>Math.abs(e.deltaY))){
    const distance=e.deltaX||e.deltaY;
    pan(left.value+span.value*distance*(e.deltaMode===2?1:(e.deltaMode===1?24:1)/box.width));
  }else return;
  e.preventDefault();
  e.stopPropagation();
}
function keydown(e){
  if(e.ctrlKey||e.metaKey||e.altKey||!duration.value)return;
  if(drag){
    if(e.key!=='Escape')return;
    cancel();
  }else if(['+','='].includes(e.key))scale(2);
  else if(e.key==='-')scale(.5);
  else if(e.key==='0')fit();
  else if(e.key==='PageUp'||e.key==='PageDown')pan(left.value+(e.key==='PageUp'?-.8:.8)*span.value);
  else {
    const at=display.value,step=e.shiftKey?1:.01;
    const target={Home:0,End:duration.value,ArrowLeft:at-step,ArrowRight:at+step,ArrowDown:at-1,ArrowUp:at+1}[e.key];
    if(!Number.isFinite(target))return;
    const value=clamp(target,duration.value);
    if(!visible(value))pan(value-span.value*.5);
    emit('seek',value);
  }
  e.preventDefault();
  e.stopPropagation();
}
</script>
<template>
  <div class="joint-graph">
    <div class="y-labels"><span>{{t('音频')}}</span><span>MIDI</span></div>
    <div class="scope">
      <canvas ref="cv" tabindex="0" role="slider" aria-valuemin="0" :aria-valuemax="duration"
        :aria-valuenow="Number(display.toFixed(3))" :aria-valuetext="seconds(display)" :aria-disabled="!duration"
        :aria-label="t('音频波形与 MIDI 音符')" :title="t('拖动标尺定位，点选波形或音符取点。Ctrl + 滚轮缩放，Shift + 拖动平移。左右微调，0 复位。')"
        :style="{cursor:zone==='pan'?'grabbing':cursor}" @pointerdown="begin" @pointermove="move" @pointerup="finish"
        @lostpointercapture="interrupted" @pointercancel="interrupted" @blur="cancel" @wheel="wheel" @keydown="keydown"/>
      <i class="head" :class="{scrub:zone==='seek'}" :style="marker(head)"></i>
      <i class="pin top" :style="marker(aPoint)"></i><i class="pin bottom" :style="marker(mPoint)"></i>
    </div>
    <div class="navigation">
      <button class="btn" :disabled="zoom<=1" :aria-label="t('缩小')" @click="scale(.5)">−</button>
      <button class="fit" :title="t('显示全部')" :aria-label="t('显示全部')" :disabled="zoom===1" @click="fit">{{ zoom }}×</button>
      <button class="btn" :disabled="!duration||zoom>=256" :aria-label="t('放大')" @click="scale(2)">+</button>
      <input type="range" min="0" :max="limit||1" step="any" :value="left" @input="pan($event.target.valueAsNumber)"
        :aria-label="t('时间范围')" :aria-valuetext="seconds(left)+' – '+seconds(left+span)" :disabled="zoom===1">
      <span class="readout">{{ zone==='midi'?'MIDI ':'' }}{{ seconds(zone&&zone!=='pan'?preview:head>=0?head:null) }}</span>
    </div>
  </div>
</template>
<style scoped>
.joint-graph{container-type:inline-size;display:grid;grid-template-columns:54px minmax(0,1fr);background:var(--surface);border:1px solid var(--hairline);border-radius:var(--r-sm);overflow:hidden;min-width:0}
.y-labels{font-size:var(--fs-xs);color:var(--steel);display:grid;place-items:center;padding-top:22px;border-right:1px solid var(--hairline)}
.scope{position:relative;overflow:hidden}
canvas{display:block;width:100%;height:clamp(178px,30vh,340px);touch-action:none;cursor:crosshair}
canvas:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.head.scrub{width:2px;background:var(--accent)}
.fit,.readout{font-variant-numeric:tabular-nums;font-size:var(--fs-xs);white-space:nowrap}
.fit{width:4em;background:transparent;color:var(--ink);border:0;height:24px;font-weight:600;cursor:pointer}
.fit:disabled{cursor:default}
.fit:hover:not(:disabled){color:var(--accent)}
.readout{min-width:9em;text-align:right;color:var(--ink)}
@container (max-width:380px){.readout{display:none}}
i{position:absolute;pointer-events:none;width:1px;background:var(--accent)}
.head{top:0;bottom:0;background:var(--ink)}
.pin{width:2px}.pin::before{content:'';position:absolute;left:-3px;top:0;width:8px;height:8px;border-radius:50%;background:var(--accent)}
.top{top:22px;bottom:47%}.bottom{top:53%;bottom:0}
.navigation{grid-column:1/-1;display:flex;align-items:center;gap:var(--sp-2);padding:var(--sp-2);border-top:1px solid var(--hairline);font-size:var(--fs-sm)}
.navigation input{min-width:50px;flex:1;accent-color:var(--accent)}
.navigation .btn{min-height:24px;height:24px;padding:0 var(--sp-2)}
</style>
