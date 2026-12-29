<script setup>
import {ref,computed,watch,onBeforeUnmount,onMounted} from 'vue';
import { t } from '../../core/i18n.js';
const props=defineProps({duration:Number,song:Object,analysis:Object,map:Object,at:Number,audio:Number,midi:Number});
const emit=defineEmits(['point','seek']);
const cv=ref(null),zoom=ref(1),scroll=ref(0);
const span=computed(()=>Math.max(.1,props.duration||1)/zoom.value);
const left=computed(()=>scroll.value/1000*Math.max(0,(props.duration||1)-span.value));
const pos=(a)=>(a-left.value)/span.value;
const marker=(a)=>a==null||pos(a)<0||pos(a)>1?{display:'none'}:{left:(100*pos(a))+'%'};
let resize;
let renderId=0;
function rerender(){cancelAnimationFrame(renderId);renderId=requestAnimationFrame(render);}
onMounted(()=>{resize=new ResizeObserver(rerender);resize.observe(cv.value);});
onBeforeUnmount(()=>{resize?.disconnect();cancelAnimationFrame(renderId);});
watch([()=>props.song,()=>props.analysis,()=>props.map,left,span],rerender);
watch(()=>props.duration,()=>{zoom.value=1;scroll.value=0;});
function render(){
  const c=cv.value;if(!c?.clientWidth)return;
  const w=c.clientWidth,h=c.clientHeight,dpr=Math.min(devicePixelRatio||1,2);
  c.width=Math.round(w*dpr);c.height=Math.round(h*dpr);
  const g=c.getContext('2d');g.scale(dpr,dpr);
  const css=getComputedStyle(c),color=name=>css.getPropertyValue('--'+name).trim();
  const x=a=>pos(a)*w;
  const grid=color('hairline'),ink=color('steel'),blue=color('accent');
  const spacing=Math.max(.01,span.value*74/w);
  const step=Math.pow(10,Math.floor(Math.log10(spacing)));
  const interval=[1,2,5,10].find(k=>k*step>=spacing)*step;
  const sec0=Math.floor(left.value/interval)*interval;
  g.font='11px system-ui';g.fillStyle=ink;
  for(let i=0;i<180;i++){
    const sec=sec0+interval*i;
    if(x(sec)>w)break;
    g.fillStyle=grid;g.fillRect(x(sec),22,1,h-22);
    g.fillStyle=ink;g.fillText(sec.toFixed(interval<1?2:1)+' s',x(sec)+4,15);
  }
  g.fillStyle=grid;g.fillRect(0,h*.53,w,1);
  const peaks=props.analysis?.peaks||[],seconds=props.analysis?.duration||props.duration;
  g.fillStyle=blue;
  const base=h*.28+12;
  for(let k=0;k<peaks.length;k++){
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
  const start=map.audioToMidi(Math.max(map.audioStart,left.value))||0;
  const end=map.audioToMidi(Math.min(map.audioEnd,left.value+span.value))??song.totalSec;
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
let zone='';
function point(e){
  if(!zone)return;
  const box=cv.value.getBoundingClientRect();
  const value=left.value+span.value*Math.min(1,Math.max(0,(e.clientX-box.left)/box.width));
  if(zone==='midi'){
    const midi=props.map?.audioToMidi(value)??value;
    emit('point',zone,Math.min(midi,props.song?.totalSec||0));
  }else if(zone==='seek')emit('seek',value);
  else emit('point',zone,value);
}
function begin(e){
  if(e.button!==0)return;
  const c=cv.value,y=e.clientY-c.getBoundingClientRect().top;
  zone=y<22?'seek':y<c.clientHeight*.53?'audio':'midi';c.setPointerCapture(e.pointerId);
  point(e);
}
function scale(factor){
  const anchor=props.at>=0&&pos(props.at)>=0&&pos(props.at)<=1?props.at:left.value+span.value*.5;
  zoom.value=Math.min(256,Math.max(1,zoom.value*factor));
  scroll.value=Math.round(1000*Math.max(0,Math.min(1,(anchor-span.value*.5)/Math.max(.001,props.duration-span.value))));
}
</script>
<template>
  <div class="joint-graph">
    <div class="y-labels"><span>{{t('音频')}}</span><span>MIDI</span></div>
    <div class="scope">
      <canvas ref="cv" :aria-label="t('音频波形与 MIDI 音符')" @pointerdown="begin" @pointermove="point" @pointerup="zone=''" @lostpointercapture="zone=''"/>
      <i class="head" :style="marker(at)"></i>
      <i class="pin top" :style="marker(audio)"></i><i class="pin bottom" :style="marker(map?.midiToAudio(midi))"></i>
    </div>
    <div class="navigation">
      <button class="btn" :disabled="zoom<=1" :aria-label="t('缩小')" @click="scale(.5)">−</button>
      <span>{{ zoom }}×</span>
      <button class="btn" :disabled="zoom>=256" :aria-label="t('放大')" @click="scale(2)">+</button>
      <input type="range" v-model.number="scroll" :aria-label="t('时间范围')" min="0" max="1000" :disabled="zoom===1">
    </div>
  </div>
</template>
<style scoped>
.joint-graph{display:grid;grid-template-columns:54px minmax(0,1fr);background:var(--surface);border:1px solid var(--hairline);border-radius:var(--r-sm);overflow:hidden;min-width:0}
.y-labels{font-size:var(--fs-xs);color:var(--steel);display:grid;place-items:center;padding-top:22px;border-right:1px solid var(--hairline)}
.scope{position:relative;overflow:hidden}
canvas{display:block;width:100%;height:clamp(178px,30vh,340px);touch-action:none;cursor:crosshair}
i{position:absolute;pointer-events:none;width:1px;background:var(--accent)}
.head{top:0;bottom:0;background:var(--ink)}
.pin{width:2px}.pin::before{content:'';position:absolute;left:-3px;top:0;width:8px;height:8px;border-radius:50%;background:var(--accent)}
.top{top:22px;bottom:47%}.bottom{top:53%;bottom:0}
.navigation{grid-column:1/-1;display:flex;align-items:center;gap:var(--sp-2);padding:var(--sp-2);border-top:1px solid var(--hairline);font-size:var(--fs-sm)}
.navigation input{min-width:50px;flex:1;accent-color:var(--accent)}
.navigation .btn{min-height:24px;height:24px;padding:0 var(--sp-2)}
</style>
