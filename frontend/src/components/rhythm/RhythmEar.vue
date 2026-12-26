<script setup>
import { computed,ref,onBeforeUnmount } from 'vue';
import { t } from '../../core/i18n.js';
import { rhythm } from './useRhythm.js';
import { noteName } from '../../core/rhythm/score.js';
import { MusicClock } from '../../core/rhythm/audio.js';
import { exerciseFrom, rhythmError } from '../../core/rhythm/ear.js';
import RhythmDialog from './RhythmDialog.vue';
defineEmits(['close']);
const r=rhythm(),mode=ref('rhythm'),advanced=ref(false),index=ref(0),answers=ref([]),playing=ref(false),error=ref('');
const task=computed(()=>exerciseFrom(r.music,mode.value,index.value,advanced.value));
const result=computed(()=>{
  const e=task.value,values=answers.value;
  if(!e)return null;
  if(e.mode==='rhythm')return values.length<e.at.length?null:rhythmError(e.at,values)<=e.tolerance;
  if(e.mode==='melody')return values.length<e.tones.length?null:values.every((v,i)=>v===e.tones[i]);
  return values.length?values[0]===e.answer:null;
});
const label=v=>mode.value==='chord'?(v===3?t('小三和弦'):t('大三和弦')):mode.value==='interval'?
  (v>0?'↑':'↓')+' '+Math.abs(v)+' '+t('半音'):noteName(v);
let audio,timer;
function stop(){audio?.close();audio=null;clearTimeout(timer);playing.value=false;r.restoreMain();}
function reset(next=0){stop();answers.value=[];index.value+=next;}
async function listen(){
  reset();
  r.stopListening();r.silenceMain();playing.value=true;error.value='';
  const e=task.value;
  const notes=e.tones.map((pitch,i)=>({pitch,at:e.at[i],end:e.at[i]+(e.mode==='chord'?880:Math.min(360,(e.at[i+1]??e.at[i]+360)-e.at[i])),vel:80,program:0}));
  const player=audio=new MusicClock({notes},{targets:[],extras:[]},{speed:1,offset:0,volume:r.o.volume},{output:r.output});
  try{
    await player.prepare();if(audio!==player)return;
    player.seek(0);
    for(const n of notes)player.voice(n,n.at);
    timer=setTimeout(stop,notes.at(-1).end+260);
  }catch(e){error.value=e.message;stop();}
}
onBeforeUnmount(stop);
</script>
<template>
  <RhythmDialog :title="t('听音练习')" @close="$emit('close')">
    <div class="rh-flow" data-rhythm-stage>
      <div class="rh-row"><select v-model="mode" :aria-label="t('题型')" @change="reset()">
        <option v-for="(name,k) in {rhythm:t('节奏模仿'),melody:t('旋律问答'),interval:t('音程听辨'),chord:t('和弦听辨')}" :value="k" :key="k">{{name}}</option>
      </select><label><input type="checkbox" v-model="advanced" @change="reset()">{{t('进阶')}}</label></div>
      <template v-if="task">
        <p>{{task.example?t('本段未找到三和弦，使用基础练习。'):r.music.title}}</p>
        <p>{{mode==='rhythm'?t('听完后按原节奏敲击，第一拍不计起始偏移。'):mode==='melody'?t('按听到的顺序选出音名。'):mode==='interval'?t('判断第二个音相对第一个音的方向和半音数。'):t('大三和弦的三音距根音四个半音，小三和弦为三个。')}}</p>
        <button class="rh-btn soft" @click="playing?reset():listen()">{{playing?t('停止试听'):t('听题')}}</button>
        <div class="rh-row">
          <button v-if="mode==='rhythm'" class="rh-btn primary" :disabled="playing||result!==null" @click="answers.push(performance.now())">{{t('跟拍')}} {{answers.length}} / {{task.at.length}}</button>
          <button v-for="v in task.choices" :key="v" class="rh-btn" :disabled="playing||result!==null" @click="answers.push(v)">{{label(v)}}</button>
        </div>
        <p v-if="mode==='melody'">{{answers.map(noteName).join(' · ')}}</p>
        <div class="rh-strip" v-if="result!==null">
          <b>{{result?t('正确'):t('再试一次')}}</b>
          <span v-if="mode==='rhythm'">{{t('平均偏差')}} {{rhythmError(task.at,answers)}} ms</span>
          <span v-else>{{task.tones.map(noteName).join(' · ')}} {{task.answer!=null?label(task.answer):''}}</span>
        </div>
        <p role="alert" v-if="error">{{error}}</p>
      </template>
      <p v-else>{{t('当前片段没有适用动作')}}</p>
      <div class="rh-row"><button class="rh-btn" @click="reset()">{{t('重置')}}</button>
        <button class="rh-btn primary rh-push" @click="reset(1)">{{t('下一题')}}</button></div>
    </div>
  </RhythmDialog>
</template>
