<script setup>
import { ref, onBeforeUnmount, onDeactivated, watch } from 'vue';
import { getPlayer } from '../../audio.js';
import { useAppStore } from '../../stores/app';
import { t } from '../../core/i18n.js';
import { readTrackAudio } from '../../core/sing_transport.js';
import { positionInLoop, referenceLoop, referenceTime } from '../../core/arrange_reference.js';
const props=defineProps({ audio:Object, song:Object });
const emit=defineEmits(['position','offset','remove']);
const app=useAppStore();
const mode=ref('midi'), loading=ref(false), level=ref(.75);
let media, url='', request=0, frame=0, starting=false, position=null, last=0, lastPublish=0;
function reset(release=false) {
  request++;
  clearTimeout(frame);
  if(media) {
    media.pause();
    if(release){media.onended=media.onerror=null;media.removeAttribute('src');media.load();media=null;}
  }
  if(release&&url){URL.revokeObjectURL(url);url='';}
  loading.value=false;starting=false;mode.value='midi';
  position=null;emit('position',null);
}
function fail(error){
  reset(true);
  app.toast(t('参考音频试听失败：')+(error?.message||t('无法读取音频文件')),'warn');
}
function songTime() {
  const p=getPlayer();
  return p?.song===props.song ? p.currentSec() : app.curSec || 0;
}
function sync(force=false) {
  if (!media || mode.value==='midi') return;
  const target=referenceTime(position ?? songTime(),props.audio.offsetMs,media.duration);
  if (target===null || (mode.value==='mix'&&!app.playing)) {
    if(!media.paused)media.pause();
    return;
  }
  if(media.volume!==level.value)media.volume=level.value;
  const speed=app.tempo||1;
  if(media.playbackRate!==speed)media.playbackRate=speed;
  const drift=Math.abs(media.currentTime-target);
  if(force || drift>.20 || !media.seeking && drift>.065)media.currentTime=target;
  if(media.paused&&!starting){
    const token=request;
    starting=true;
    media.play().catch(error=>{
      if(request===token && error.name!=='AbortError') fail(error);
    }).finally(()=>{if(request===token)starting=false;});
  }
}
// Follow the audio clock even under an occluded/throttled canvas. A tick is
// just a sync point, never a fixed delta added to transport time.
function tick() {
  const now=performance.now();
  if(mode.value==='mix'){
    if(app.playing){
      sync();
      frame=window.setTimeout(tick,24);
    }
    return;
  }
  if(mode.value!=='solo') return;
  const range=referenceLoop(props.song,app.practice,app.loop);
  const next=positionInLoop(position+(now-last)*(app.tempo||1)/1000,range);
  if(next===null){reset();return;}
  last=now;
  const wrapped=next<position;
  position=next;
  if(now-lastPublish>18||wrapped){lastPublish=now;emit('position',next);}
  sync(wrapped);
  frame=window.setTimeout(tick,24);
}
async function choose(next) {
  if (next===mode.value && next!=='midi') {
    const at=position;
    reset();
    if(at!==null)app.seekSec(at);
    return;
  }
  const at=position;
  reset();
  if(at!==null)app.seekSec(at);
  if(next==='midi'){
    if(!app.playing)await app.togglePlay();
    return;
  }
  const token=request;
  loading.value=true;
  try {
    if(!url) {
      const bytes=await readTrackAudio(window.fuBridge,props.audio.path,()=>request===token);
      if(request!==token)return;
      if(!bytes?.byteLength)throw Error(t('无法读取音频文件'));
      url=URL.createObjectURL(new Blob([bytes]));
      media=new Audio(url);
      media.onerror=()=>fail();
    }
    if(next==='solo' && app.playing || next==='mix' && !app.playing) await app.togglePlay();
    if(request!==token)return;
    mode.value=next;
    if(next==='solo'){
      position=songTime();
      last=performance.now();lastPublish=0;frame=window.setTimeout(tick,24);
    } else frame=window.setTimeout(tick,24);
    sync(true);
  } catch(e){if(request===token)fail(e);}
  finally{if(request===token)loading.value=false;}
}
watch(()=>app.curSec,sec=>{
  if(mode.value==='mix')sync();
  else if(mode.value==='solo'){position=sec;last=performance.now();sync(true);}
});
watch(()=>app.playing,value=>{
  if(mode.value==='solo'&&value) {
    const at=position;reset();
    if(at!==null)app.seekSec(at);
  } else if(mode.value==='mix'){
    clearTimeout(frame);
    sync(true);
    if(value)frame=window.setTimeout(tick,24);
  }
});
watch([()=>props.audio.offsetMs,()=>app.tempo],()=>sync(true));
watch(level,()=>sync());
watch([()=>props.song,()=>props.audio.path],()=>reset(true));
onDeactivated(()=>reset(true));
onBeforeUnmount(()=>reset(true));
</script>
<template>
  <div class="reference" data-guide="arrange-ab">
    <b :title="audio.path">{{audio.name}}</b>
    <button v-for="(label,key) in {midi:'A · MIDI',solo:'B · '+t('原音'),mix:t('叠听')}" :key="key"
      :class="{on:mode===key}" class="btn sm" :aria-pressed="key===mode" :disabled="loading" @click="choose(key)">{{label}}</button>
    <label>{{t('原音延迟')}}<input type="number" min="-30000" max="30000" step="5" :value="audio.offsetMs||0"
      @change="emit('offset',Math.max(-30000,Math.min(30000,Math.round($event.target.valueAsNumber||0))))"> ms</label>
    <input type="range" v-model.number="level" min="0" max="1" step=".01" :aria-label="t('原音音量')">
    <button class="btn sm ghost" :aria-label="t('移除参考音频')" @click="reset(true);emit('remove')">×</button>
  </div>
</template>
<style scoped>
.reference{display:flex;flex-wrap:wrap;gap:var(--sp-2);align-items:center;padding:var(--sp-1) var(--sp-2);background:var(--surface);border:1px solid var(--hairline);border-radius:var(--r-md);font-size:var(--fs-sm)}
.reference b{max-width:22ch;white-space:nowrap;text-overflow:ellipsis;overflow:hidden}
.reference input[type=number]{width:9ch;background:var(--canvas);color:inherit;border:1px solid var(--hairline);border-radius:var(--r-sm);padding:4px}
.reference input[type=range]{max-width:110px}
.reference .on{color:var(--on-accent,white);background:var(--accent)}
.reference label{display:flex;align-items:center;gap:var(--sp-1)}
</style>
