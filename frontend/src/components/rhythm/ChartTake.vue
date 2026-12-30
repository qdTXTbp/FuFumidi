<script setup>
import { onMounted,onBeforeUnmount,ref,watch } from 'vue';
import { t } from '../../core/i18n.js';
import Icon from '../Icon.vue';
import { openControls } from '../../core/rhythm/controls.js';
import { MusicClock } from '../../core/rhythm/audio.js';
import { Session } from '../../core/rhythm/session.js';
import { settings } from '../../core/rhythm/chart.js';
import { snapTime, newAction } from '../../core/rhythm/edit.js';
import { keyName } from '../../core/rhythm/input.js';
import { label } from '../../core/rhythm/labels.js';
import { rhythm } from './useRhythm.js';
const props=defineProps({chart:Object,device:String,grid:Number,track:Number,from:Number,to:Number});
const emit=defineEmits(['finish','cursor']);
const r=rhythm();
const count=ref(0),before=ref(0);
const pending=new Map(),items=[];
let ctrl,audio,frame,stopped=false,ready=false;
function release(){
  stopped=true;cancelAnimationFrame(frame);
  ctrl?.close();audio?.close();r.restoreMain();
}
function finish(keep=true){
  if(stopped)return;
  if(keep)ctrl?.releaseAll();
  release();emit('finish',keep?items:[]);
}
async function begin(){
  try{
    r.stopListening();r.silenceMain();
    const opts=settings({...r.o,auto:true,entry:'free',from:props.from,to:props.to,loop:false});
    const backing={...props.chart,targets:[],events:[]};
    const sim=new Session(r.music,backing,opts,{preview:true});
    audio=new MusicClock(r.music,backing,opts,{output:r.output,feedback:r.feel,tapSfx:r.tapSfx?.bytes});
    ctrl=openControls({device:props.device,midiId:r.midiId,keys:r.keys,pause:()=>finish(),
      enabled:()=>ready,lost:()=>{r.error=label('noDevice');finish();},
      action:(e,stamp)=>{
        if(!ready)return;
        const time=audio.stamp(stamp);
        if(e.kind==='up'){
          const n=pending.get(e.token);
          if(n&&time-n.at>=320&&n.kind!=='pedal'){
            const end=Math.min(snapTime(r.music,time,props.grid,true),props.to);
            if(end>n.at){n.kind='hold';n.end=end;}
          }
          pending.delete(e.token);return;
        }
        if(time<props.from-110||time>=props.to)return;
        const at=Math.max(props.from,snapTime(r.music,time,props.grid));
        if(at>=props.to)return;
        const item=newAction(r.music,at,e.lane%r.keys.length,e.lane===r.keys.length?'pedal':'tap',props.track);
        if(e.pitch!=null)item.pitch=e.pitch;
        if(r.performance.editorSound)audio.fx.trigger('key',item.lane);
        pending.set(e.token,item);items.push(item);count.value=items.length;
      }});
    await Promise.all([ctrl.connect(),audio.prepare()]);if(stopped)return;
    audio.seek(sim.now,sim.start);ready=true;
    const update=()=>{
      if(stopped)return;
      const problem=audio.outputIssue||audio.backing?.issue;
      if(problem){r.fail(problem);finish();return;}
      ctrl.poll();if(stopped)return;
      sim.advance(audio.position);audio.tick(sim);before.value=Math.ceil((props.from-sim.now)/(500*opts.speed));
      emit('cursor',sim.now);
      if(sim.now>=props.to)finish();else frame=requestAnimationFrame(update);
    };update();
  }catch(e){if(!stopped){r.fail(e);finish(false);}}
}
watch(()=>r.settingsPage,page=>{if(page)finish();});
onMounted(begin);
onBeforeUnmount(release);
</script>
<template>
  <div class="rh-take" data-rhythm-stage>
    <div class="rh-row"><Icon name="record" :size="17"/><strong>{{before>0?before:t('敲击录入')}}</strong>
      {{label(device)}} · {{count}} {{t('个动作')}}
      <button class="rh-btn text rh-push" @click="finish(false)">{{t('放弃本次')}}</button>
      <button class="rh-btn primary" @click="finish()"><Icon name="stop" :size="13"/>{{t('完成录入')}}</button>
    </div>
    <div class="rh-quad">
      <button v-for="(key,i) in r.keys" :key="i" @pointerdown="ctrl?.pointerDown($event,i)">{{device==='keyboard'?keyName(key):i+1}}</button>
    </div>
  </div>
</template>
