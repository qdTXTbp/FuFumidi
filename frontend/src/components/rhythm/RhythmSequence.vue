<script setup>
import { onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { t } from '../../core/i18n.js';
import { clamp, clock } from '../../core/rhythm/score.js';
import { settings, blankChart } from '../../core/rhythm/chart.js';
import { MusicClock } from '../../core/rhythm/audio.js';
import { Session } from '../../core/rhythm/session.js';
import { ScoreAnalysis } from '../../core/rhythm/analysis.js';
import { errorText } from '../../core/rhythm/labels.js';
import { rhythm } from './useRhythm.js';
import RhythmDialog from './RhythmDialog.vue';
import Icon from '../Icon.vue';

const r=rhythm(),source=r.pending;
const selected=ref(1),part=shallowRef(null),playing=ref(false),busy=ref(false),error=ref('');
const worker=new ScoreAnalysis();
let serial=0,player,raf;
function stop(){
  serial++;worker.dispose();cancelAnimationFrame(raf);player?.close();player=null;
  playing.value=busy.value=false;r.restoreMain();
}
function close(){stop();r.pending=null;}
function move(delta){selected.value=clamp(Math.round(+selected.value||1)+delta,1,source.sequences);}
function load(){
  move(0);stop();
  r.choose(source.bytes,{...source.meta,sequence:selected.value-1});
}
async function listen(){
  if(playing.value||busy.value){stop();return;}
  move(0);
  const id=++serial;busy.value=true;error.value='';
  try{
    const music=part.value||await worker.request(source.bytes,{...source.meta,sequence:selected.value-1});
    if(id!==serial)return;
    part.value=music;
    const from=music.notes[0].at;
    const opts=settings({auto:true,volume:r.o.volume,from,to:Math.min(music.length,from+10000)});
    const chart=blankChart(music,'fall');
    const sim=new Session(music,chart,opts,{countIn:0,preview:true});
    r.silenceMain();
    player=new MusicClock(music,chart,opts,{output:r.output});
    await player.prepare();
    if(id!==serial)return;
    player.seek(from);playing.value=true;busy.value=false;
    const frame=()=>{
      if(id!==serial)return;
      const problem=player.outputIssue||player.backing?.issue;
      if(problem){error.value=errorText(problem);stop();return;}
      sim.advance(player.position);player.tick(sim);
      if(sim.complete)stop();else raf=requestAnimationFrame(frame);
    };
    frame();
  }catch(e){if(id===serial){error.value=errorText(e);stop();}}
}
watch(selected,()=>{stop();part.value=null;error.value='';},{flush:'sync'});
onBeforeUnmount(stop);
</script>
<template>
  <RhythmDialog :title="t('选择独立乐段')" @close="close">
    <div class="rh-flow">
      <p>{{source.meta.title}} · SMF 2 · {{source.sequences}} {{t('个独立乐段')}}</p>
      <div class="rh-row">
        <button class="rh-btn icon" :disabled="selected<=1" @click="move(-1)" :aria-label="t('上一段')"><Icon name="back"/></button>
        <label>{{t('乐段')}}
          <select v-if="source.sequences<=256" v-model.number="selected"><option v-for="i in source.sequences" :key="i" :value="i">{{i}}</option></select>
          <input v-else type="number" min="1" :max="source.sequences" v-model.number="selected" @change="move(0)">
        </label>
        <button class="rh-btn icon" :disabled="selected>=source.sequences" @click="move(1)" :aria-label="t('下一段')"><Icon name="forward"/></button>
        <button class="rh-btn rh-push" @click="listen"><Icon :name="playing||busy?'stop':'play'"/>{{playing?t('停止试听'):busy?t('取消'):t('试听')}}</button>
      </div>
      <span v-if="part" class="rh-hint">{{clock(part.length)}} · {{part.bpm}} BPM · {{part.stems.length}} {{t('个声部')}} · {{part.notes.length}} {{t('个音符')}}</span>
      <div class="rh-feedback" role="alert" v-if="error">{{error}}</div>
      <button class="rh-btn primary" @click="load">{{t('载入选段')}}</button>
    </div>
  </RhythmDialog>
</template>
