<script setup>
import { onBeforeUnmount, ref, shallowReactive, watch } from 'vue';
import { t } from '../core/i18n.js';
import { exampleScore } from '../core/guide_example.js';
import { Listening } from '../core/creation/listening.js';
import CreationRoll from './creation/CreationRoll.vue';
import './creation/desk.css';

const props=defineProps({playing:Boolean});
const emit=defineEmits(['back','done']);
const score=shallowReactive(exampleScore());
const running=ref(false),failure=ref(false),done=ref(false);
let generation=0,listenFrom=0;
const player=new Listening(sec=>{
  score.playhead=sec;
  if(running.value&&score.changed&&!done.value&&sec>listenFrom+.05&&player.ctx?.state==='running'){
    done.value=true;
    emit('done');
  }
},()=>{running.value=false;score.playhead=score.region.from;});

function stop(){
  generation++;
  running.value=false;
  player.stop();
}
function reset(){
  stop();
  Object.assign(score,{doc:exampleScore().doc,track:'',focus:'',zoom:.75,startBar:1,endBar:0,playhead:0,changed:false});
  done.value=failure.value=false;
}
async function toggle(){
  if(running.value)return stop();
  if(props.playing)return;
  const ticket=++generation;
  failure.value=false;
  running.value=true;
  const region=score.region;
  listenFrom=score.playhead>=region.from&&score.playhead<region.to-.1?score.playhead:region.from;
  try{await player.play(score.doc,{region,from:listenFrom});}
  catch{if(generation===ticket){stop();failure.value=true;}}
}
function bars(first,last){
  stop();
  score.startBar=first;score.endBar=last;
  score.playhead=score.region.from;
}
function seek(sec){
  stop();
  score.playhead=sec;
  if(sec<score.region.from||sec>score.region.to){score.startBar=1;score.endBar=0;}
}
watch(()=>score.doc,()=>{stop();done.value=false;score.playhead=score.region.from;},{flush:'sync'});
watch(()=>props.playing,on=>{if(on)stop();},{flush:'sync'});
onBeforeUnmount(stop);
</script>

<template>
  <section v-focus-trap class="guide-card guide-example" data-guide-example role="dialog" aria-modal="true" aria-labelledby="guide-example-label" @keydown.stop>
    <div class="guide-top">
      <h2 id="guide-example-label">{{t('用练习 MIDI 校对')}}</h2>
      <button type="button" class="btn sm" @click="emit('back')">{{t('返回这一步')}}</button>
    </div>
    <p class="guide-lead">{{t('拖动音符，或用上下键选音、Alt 加上下键调力度。改好后试听。副本随关闭丢弃，不写入曲库或工程。')}}</p>
    <div class="cd dense">
      <CreationRoll :practice="score" :threshold=".65" :playing="running" @stop="stop"
        @insert="score.insert($event)" @choose="score.focus=$event" @bars="bars" @seek="seek" />
    </div>
    <div class="guide-bottom">
      <span role="status" :data-guide-edited="score.changed" :data-guide-listened="done">
        {{playing?t('请先暂停当前曲目，再试听练习。'):failure?t('练习播放失败。请检查音频设备后重试。'):done?t('已完成练习，未运行转录。'):score.changed?t('已修改，请试听'):''}}
      </span>
      <div class="guide-actions">
        <button type="button" class="btn sm" @click="reset">{{t('重置副本')}}</button>
        <button type="button" class="btn primary sm" :disabled="playing" @click="toggle">{{running?t('停止试听'):t('播放练习副本')}}</button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.guide-card.guide-example {width:min(1060px,calc(100vw - 32px));height:min(760px,88vh);display:flex;flex-direction:column;}
.guide-example .cd {flex:1;min-height:290px;border:1px solid var(--ui-edge);border-radius:var(--r-md);padding:var(--sp-1);}
.guide-top,.guide-bottom,.guide-actions {display:flex;align-items:center;justify-content:space-between;gap:var(--sp-2);flex-wrap:wrap;}
h2 {font-size:var(--fs-lg);margin:0;}
.guide-lead,.guide-bottom {font-size:var(--fs-sm);line-height:1.55;margin-block:var(--sp-2);}
</style>
