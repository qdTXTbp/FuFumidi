<script setup>
import {stoneScene,stageStyles,sharedSceneOptions} from '../../stores/stoneScene.js';
import {useVizBgStore} from '../../stores/vizbg';
import {surfaceSize} from '../../core/rhythm/surface-scale.js';
import { ref, computed, watch, onBeforeUnmount, onMounted } from 'vue';
import { createTimeMap } from '../../core/media-library/alignment.js';
import { buildSong, parseMidi } from '../../core/midi.js';
import { rhythm } from './useRhythm.js';
import { useTrackShelf } from './useTrackShelf.js';
import { sleeveScene } from '../../core/rhythm/library-art.js';
import LibrarySleeve from './LibrarySleeve.vue';
import { publicBackground } from '../../core/rhythm/theme.js';
const props=defineProps({look:Object,music:Object,bytes:Object,slow:Boolean});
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
const stopped=ref(true);
let viz,serial=0,frame=-Infinity;
function clear(){
  if(url.value)URL.revokeObjectURL(url.value);
  url.value='';viz?.dispose?.();viz=null;frame=-Infinity;
}
function fallback(){
  failed.value=true;
  emit('fallback');
}
async function load(){
  const id=++serial;
  clear();failed.value=false;
  const {type}=bg.value;
  if(type==='image'||type==='video'){
    if(props.look.blob instanceof Blob)url.value=URL.createObjectURL(props.look.blob);
    else fallback();
  }else if(type==='light'||type==='stone'){
    try{
      const {prepareLightStage,prepareStoneStage,stagePrefs}=await import('../../core/viz/stage.js');
      if(id!==serial)return;
      const song=buildSong(parseMidi(props.bytes));
      const config={...stagePrefs({...sharedSceneOptions(),aLabels:'off'}),fx:vizBg.fxOpts(),
        reducedMotion:!!props.look?.reducedMotion};
      viz=type==='light'?prepareLightStage(song,config):prepareStoneStage(song,config);
      render(0,true,1);
    }catch{fallback();}
  }
}
function render(ms,paused=false,rate=1){
  if(failed.value)return;
  stopped.value=!!(paused||ms<0||props.slow);
  const b=bg.value,v=movie.value;
  if(v){
    if(b.frozen||ms<0){v.pause();return;}
    const time=ms/1000;
    if(v.duration>0&&Math.abs(v.currentTime-time%v.duration)>.28)v.currentTime=time%v.duration;
    if(paused){v.pause();return;}
    v.playbackRate=rate;
    if(v.paused)v.play().catch(e=>{if(e.name!=='AbortError')fallback();});
  }
  if(!viz||!canvas.value||b.frozen&&Number.isFinite(frame))return;
  const cap=props.slow?12:Math.round(14+16*b.motion);
  if(ms>=frame&&ms-frame<rate*1000/cap)return;
  const cv=canvas.value;
  if(!cv.clientWidth||!cv.clientHeight)return;
  const {w,h}=surfaceSize(cv.clientWidth,cv.clientHeight,Math.min(1,1400/cv.clientWidth));
  if(cv.width!==w||cv.height!==h){cv.width=w;cv.height=h;}
  const ctx=cv.getContext('2d');
  try {
    const sec=mapping.value ? mapping.value.audioToMidi(ms/1000) : Math.max(0,ms/1000);
    if (sec==null)ctx.clearRect(0,0,w,h);
    else if(b.type==='stone')viz.draw(ctx,sec,w,h);
    else viz.render(ctx,sec,w,h);
    frame=ms;
  }catch{clear();fallback();}
}
defineExpose({render});
watch([()=>props.look?.background?.type,()=>props.look?.blob,()=>props.music?.key],load);
watch([stoneScene,stageStyles],()=>{if(['light','stone'].includes(bg.value.type))void load();});
onMounted(load);
onBeforeUnmount(()=>{serial++;clear();});
</script>
<template>
  <div class="rh-scene-media" :style="{backgroundColor:bg.color}">
    <LibrarySleeve v-if="bg.type==='sleeve'" :scene="sleeveScene(jacket)" :identity="jacket.id" :style="css" wide/>
    <canvas class="rh-scene-layer" v-else-if="['light','stone'].includes(bg.type)&&!failed" ref="canvas" :style="css"/>
    <video v-else-if="bg.type==='video'&&url&&!failed" muted loop playsinline class="rh-scene-layer" ref="movie" :src="url" :style="css" @error="fallback"/>
    <img v-else-if="bg.type==='image'&&url&&!failed" class="rh-scene-layer" :src="url" alt="" :style="css" @error="fallback"/>
    <div class="rh-scene-layer" v-else-if="bg.type==='gradient'" :style="{...css,backgroundImage:'linear-gradient(136deg,'+bg.color+',var(--rh-deep),var(--rh-pad))',animationDuration:(12-8*bg.motion)+'s',animationPlayState:bg.frozen||!bg.motion||stopped?'paused':'running'}"/>
    <span class="rh-scene-layer" :style="{opacity:bg.mask}"></span>
  </div>
</template>
<style scoped>
.rh-scene-media,.rh-scene-layer {position:absolute;inset:0;width:100%;height:100%;pointer-events:none;overflow:hidden;}
span.rh-scene-layer {background:var(--rh-deep);}
div.rh-scene-layer {background-size:200% 200%;animation:rh-gradient 8s ease-in-out infinite alternate;}
@keyframes rh-gradient {to {background-position:100% 50%;}}
@media(prefers-reduced-motion:reduce){div.rh-scene-layer{animation:none;}}
</style>
