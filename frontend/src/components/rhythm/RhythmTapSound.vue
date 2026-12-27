<script setup>
import { ref,shallowRef,onBeforeUnmount,computed } from 'vue';
import RhythmDialog from './RhythmDialog.vue';
import Icon from '../Icon.vue';
import { t } from '../../core/i18n.js';
import { save, remove } from '../../core/rhythm/archive.js';
import { MusicClock } from '../../core/rhythm/audio.js';
import { feedbackLevel } from '../../core/rhythm/feedback.js';
import { readTapFile, TAP_EXTENSIONS } from '../../core/rhythm/tap-sfx.js';
import { errorText } from '../../core/rhythm/labels.js';

const {r}=defineProps({r:{type:Object,required:true}});
defineEmits(['close']);
const input=ref(null),draft=shallowRef(null),playing=ref(''),busy=ref(false),saving=ref(false);
const message=ref(''),warning=ref(''),current=computed(()=>draft.value||r.tapSfx);
const cues=computed(()=>({hit:t('命中音'),good:t('良好'),hold:t('长按与松开'),combo:t('连击提示'),wrong:t('失误提示'),break:t('断连提示')}));
const levels=computed(()=>({key:t('按键音'),hit:t('命中音'),wrong:t('失误提示')}));
let clock,timer,dead=false;
function stop(){
  clearTimeout(timer);clock?.close();clock=null;playing.value='';
}
function clear(){
  stop();warning.value=message.value='';
}
function fail(error){
  const hints={tapFormat:t('请选择可播放的 WAV、OGG 或 MP3 文件。'),tapSize:t('音效文件不能超过 2 MiB。'),
    tapDuration:t('音效不能超过 3 秒。'),tapSilent:t('音效文件中没有可听见的声音。')};
  warning.value=hints[error.message]||errorText(error);
}
async function audition(kind,clip=current.value,select=false){
  clear();busy.value=true;
  try{
    const sound=clock=new MusicClock({notes:[]},{targets:[],extras:[]},{volume:r.o.volume,speed:1,offset:0},
      {output:r.output,feedback:r.feel,tapSfx:kind==='key'?clip?.bytes:undefined});
    await sound.prepare();
    if(dead||clock!==sound)return;
    if(sound.tapError)throw sound.tapError;
    if(select)draft.value=clip;
    const audible=feedbackLevel(r.feel,kind)||(kind==='hold'&&feedbackLevel(r.feel,'tail'));
    if(!r.o.volume||!audible){
      message.value=t('已静音，调整音量后可试听。');stop();return;
    }
    playing.value=kind;
    sound.fx.trigger(kind);
    if(kind==='hold')sound.fx.trigger('tail',0,sound.ctx.currentTime+.35);
    timer=setTimeout(stop,kind==='key'&&clip?3200:kind==='hold'?650:380);
  }catch(e){stop();fail(e);}
  finally{busy.value=false;}
}
async function choose(event){
  const file=event.target.files?.[0];
  event.target.value='';
  if(!file)return;
  clear();busy.value=true;draft.value=null;
  try{
    const next=await readTapFile(file);
    if(!dead)await audition('key',next,true);
  }catch(e){fail(e);}
  finally{busy.value=false;}
}
async function apply(next){
  clear();saving.value=true;
  try{
    if(next)await save('profile','tapSfx',next);
    else await remove('profile','tapSfx');
    r.tapSfx=next;draft.value=null;
    message.value=next?t('已应用本地音效'):t('已恢复内置按键音');
  }catch(e){fail(e);}
  finally{saving.value=false;}
}
onBeforeUnmount(()=>{dead=true;stop();});
</script>
<template>
  <RhythmDialog :title="t('按键与判定音效')" :locked="saving" @close="$emit('close')">
    <div data-rhythm-stage data-sfx-dialog class="rh-flow" :aria-busy="busy||saving">
      <div class="rh-row">
        <button class="rh-btn soft" data-sfx="open" :disabled="busy||saving" @click="input.click()">
          <Icon name="music"/>{{t('选择短音效')}}
        </button>
        <input ref="input" data-sfx-file hidden type="file" :accept="TAP_EXTENSIONS" @change="choose"/>
        <span class="rh-hint">WAV / OGG / MP3 · ≤ 2 MiB · ≤ 3 s</span>
      </div>
      <p class="rh-hint">{{t('按键时播放一次，乐器音色不变。仅在本机使用。')}}</p>
      <div class="tap-info">
        <span class="rh-hint">{{t('当前按键音')}}</span>
        <strong data-sfx-current>{{r.tapSfx?.name||t('内置按键音')}}</strong>
        <template v-if="draft">
          <strong data-sfx-draft>{{draft.name}}</strong>
          <span class="rh-hint">{{t('此音效尚未应用。')}}</span>
        </template>
        <div class="rh-row">
          <button class="rh-btn" data-sfx="key" :disabled="busy||saving" @click="audition('key')" :aria-pressed="playing==='key'">
            <Icon name="play"/>{{t('试听按键音')}}
          </button>
          <button v-if="draft" class="rh-btn primary" data-sfx="apply" :disabled="busy||saving" @click="apply(draft)">{{t('使用此音效')}}</button>
          <button v-if="draft" class="rh-btn text" :disabled="busy||saving" @click="clear();draft=null">{{t('取消')}}</button>
          <button v-else-if="r.tapSfx" class="rh-btn text" data-sfx="remove" :disabled="busy||saving" @click="apply(null)">{{t('移除本地音效')}}</button>
        </div>
      </div>
      <p class="rh-feedback" role="alert" v-if="warning">{{warning}}</p>
      <p role="status" class="rh-hint" v-else-if="message">{{message}}</p>
      <h3>{{t('试听判定')}}</h3>
      <div class="rh-row">
        <button v-for="(name,k) in cues" :key="k" class="rh-btn" :data-sfx="k" :aria-pressed="playing===k"
          :disabled="busy||saving" @click="audition(k)">{{name}}</button>
      </div>
      <label class="rh-field" v-for="(name,k) in levels" :key="k">
        <span>{{name}} · {{Math.round(r.feel[k]*100)}}%</span>
        <input type="range" min="0" max="1" step=".01" v-model.number="r.feel[k]" :disabled="busy||saving"
          @input="clear" @change="audition(k)"/>
      </label>
    </div>
  </RhythmDialog>
</template>
<style scoped>
.tap-info{display:grid;gap:var(--sp-2);background:var(--surface);border:1px solid var(--hairline);
  padding:var(--sp-3);border-radius:var(--r-md);overflow-wrap:anywhere;}
.rh-btn svg{width:1.1em;height:1.1em;}
</style>
