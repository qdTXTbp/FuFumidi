<script setup>
import {stoneScene,stageStyles,sharedSceneOptions} from '../../stores/stoneScene.js';
import {useVizBgStore} from '../../stores/vizbg';
import {surfaceSize} from '../../core/rhythm/surface-scale.js';
import { ref, computed, watch, onBeforeUnmount, onMounted, nextTick } from 'vue';
import { createTimeMap } from '../../core/media-library/alignment.js';
import { scoreSong } from '../../core/rhythm/score.js';
import { stageVideo } from '../../core/rhythm/stage-media.js';
import { rhythm } from './useRhythm.js';
import { useTrackShelf } from './useTrackShelf.js';
import { sleeveScene } from '../../core/rhythm/library-art.js';
import LibrarySleeve from './LibrarySleeve.vue';
import { publicBackground } from '../../core/rhythm/theme.js';
const props=defineProps({look:Object,music:Object,bytes:Object,slow:Boolean,quiet:Boolean});
const vizBg=useVizBgStore();
const mapping=computed(()=>props.music?.recording?createTimeMap(props.music.recording):null);
const { sleeve } = useTrackShelf(rhythm());
// Keep the palette tied to the song even in replays. Never use cover photos
// as a stage texture. Personal photos remain available via the media picker.
const jacket=computed(()=>sleeve(props.music?.key||'',props.music?.scene));
const emit=defineEmits(['fallback']);
const canvas=ref(null),movie=ref(null),url=ref(''),failed=ref(false);
const bg=computed(()=>publicBackground(props.look?.background));
const css=computed(()=>({
  backgroundColor:bg.value.color,objectFit:bg.value.fit,
  filter:'brightness('+bg.value.brightness+') blur('+bg.value.blur+'px)',
  transform:bg.value.blur?'scale(1.045)':'none'
}));
const gradient=ref(null);
const videoClock=stageVideo(mediaError);
let viz,serial=0,frame=-Infinity,frozenAt=null,latest=null;
function clear(){
  videoClock.stop();
  if(url.value)URL.revokeObjectURL(url.value);
  url.value='';viz?.dispose?.();viz=null;frame=-Infinity;
}
function mediaError(event){
  const node=event.currentTarget||event;
  if(url.value&&node.getAttribute('src')===url.value)fallback();
}
function fallback(){
  if(failed.value)return;
  clear();
  failed.value=true;
  emit('fallback');
}
function repaint(){
  if(latest)render(latest.ms,latest.paused,latest.rate);
}
async function load(reset=true){
  const id=++serial;
  clear();failed.value=false;
  if(reset)frozenAt=null;
  const {type}=bg.value;
  try{
    if(type==='image'||type==='video'){
      if(!(props.look.blob instanceof Blob))return fallback();
      url.value=URL.createObjectURL(props.look.blob);
    }else if(type==='light'||type==='stone'){
      const {prepareLightStage,prepareStoneStage,stagePrefs}=await import('../../core/viz/stage.js');
      if(id!==serial)return;
      const {model:song}=await scoreSong(props.bytes,props.music||{});
      if(id!==serial)return;
      const quiet=props.quiet?{aPulse:false,aFocus:false,bBalance:true}:{};
      const config={...stagePrefs({...sharedSceneOptions(),...quiet,aLabels:'off'}),fx:vizBg.fxOpts(),
        reducedMotion:props.quiet};
      if(song.tracks?.reduce((sum,tr)=>sum+(tr.notes?.length||0),0)>24000){
        const {liveStage}=await import('../../core/viz/live-stage.js');
        if(id!==serial)return;
        viz=liveStage(song,config,type==='light',()=>{
          if(id===serial&&(latest?.paused||bg.value.frozen||props.quiet))repaint();
        });
      }else viz=type==='light'?prepareLightStage(song,config):prepareStoneStage(song,config);
    }
    await nextTick();
    if(id===serial)repaint();
  }catch{if(id===serial)fallback();}
}
function render(ms,paused=false,rate=1){
  latest={ms,paused,rate};
  if(failed.value||!Number.isFinite(ms))return;
  const b=bg.value,v=movie.value;
  const fixed=b.frozen||props.quiet;
  if(fixed)frozenAt??=ms;
  else frozenAt=null;
  const target=frozenAt??ms;
  if(b.type==='video'){
    if(v&&v.getAttribute('src')===url.value)videoClock.sync(v,target,paused||fixed,rate);
    return;
  }
  const cap=props.slow?12:Math.round(14+16*b.motion);
  // Throttle only uninterrupted forward playback. Seek, paused scrub and
  // surface changes always show the requested frame, even under load.
  const skip=target===frame||(!paused&&!fixed&&target>frame&&target-frame<rate*1000/cap);
  if(gradient.value){
    if(skip)return;
    const x=b.motion?50-50*Math.cos(target*Math.PI/(1000*(12-8*b.motion))):0;
    gradient.value.style.backgroundPosition=x+'% '+x*.5+'%';
    frame=target;
    return;
  }
  if(!viz||!canvas.value)return;
  const cv=canvas.value;
  if(!cv.clientWidth||!cv.clientHeight)return;
  const {w,h}=surfaceSize(cv.clientWidth,cv.clientHeight,Math.min(1,1400/cv.clientWidth));
  if(cv.width!==w||cv.height!==h){cv.width=w;cv.height=h;}
  else if(skip&&!viz.needsFrame?.())return;
  const ctx=cv.getContext('2d');
  try {
    const sec=mapping.value ? mapping.value.audioToMidi(target/1000) : Math.max(0,target/1000);
    if (sec==null)ctx.clearRect(0,0,w,h);
    else if(b.type==='stone')viz.draw(ctx,sec,w,h,!paused&&!fixed);
    else viz.render(ctx,sec,w,h,!paused&&!fixed);
    frame=target;
  }catch{fallback();}
}
function suspend(){
  if(latest)latest.paused=true;
  videoClock.stop();
}
defineExpose({render,suspend});
watch([()=>bg.value.type,()=>props.look?.blob,()=>props.music?.key,()=>props.music?.manualBpm,()=>props.bytes],
  ()=>load(),{flush:'post'});
watch([stoneScene,stageStyles,()=>props.quiet],()=>{
  if(['light','stone'].includes(bg.value.type))void load(false);
  else repaint();
},{flush:'post'});
watch([()=>bg.value.frozen,()=>bg.value.motion,mapping],()=>{frame=-Infinity;repaint();},{flush:'post'});
onMounted(()=>load());
onBeforeUnmount(()=>{serial++;clear();});
</script>
<template>
  <div class="rh-scene-media" :style="{backgroundColor:bg.color}">
    <LibrarySleeve v-if="bg.type==='sleeve'" :scene="sleeveScene(jacket)" :identity="jacket.id" :style="css" wide/>
    <canvas class="rh-scene-layer" v-else-if="['light','stone'].includes(bg.type)&&!failed" ref="canvas" :style="css"/>
    <video v-else-if="bg.type==='video'&&url&&!failed" :key="url" muted loop playsinline class="rh-scene-layer" ref="movie" :src="url" :style="css" @loadedmetadata="repaint" @error="mediaError"/>
    <img v-else-if="bg.type==='image'&&url&&!failed" :key="'image-'+url" class="rh-scene-layer" :src="url" alt="" :style="css" @error="mediaError"/>
    <div class="rh-scene-layer" v-else-if="bg.type==='gradient'" ref="gradient" :style="{...css,backgroundImage:'linear-gradient(136deg,'+bg.color+',var(--rh-deep),var(--rh-pad))'}"/>
    <span class="rh-scene-layer" :style="{opacity:bg.mask}"></span>
  </div>
</template>
<style scoped>
.rh-scene-media,.rh-scene-layer {position:absolute;inset:0;width:100%;height:100%;pointer-events:none;overflow:hidden;}
span.rh-scene-layer {background:var(--rh-deep);}
div.rh-scene-layer {background-size:200% 200%;}
</style>
