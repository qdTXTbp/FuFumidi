<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { rhythm } from './useRhythm.js';
import { t } from '../../core/i18n.js';
import { MusicClock } from '../../core/rhythm/audio.js';
import { openControls } from '../../core/rhythm/controls.js';
import { calibrationTaps, limitOffset, rounds, signed, suggestion } from '../../core/rhythm/calibration.js';
import { clamp } from '../../core/rhythm/score.js';
import { errorText, label } from '../../core/rhythm/labels.js';
const emit=defineEmits(['begin','update:active']);
const r=rhythm(),o=r.o;
const input=ref(o.offset),visual=ref(r.feel.visual),show=ref(false);
const stage=ref(-1),at=ref(0),pulses=ref([]),estimate=ref(null),recommended=ref(null);
const status=ref(''),last=ref(null),sync=ref(true),check=ref(null),baseline=ref(null);
const names=computed(()=>[t('偏移粗测'),t('慢速复测'),t('快速复测'),t('试打')]);
const active=computed(()=>stage.value>=0);
const preview=computed(()=>stage.value===3);
const viewTime=computed(()=>at.value+visual.value);
const hits=computed(()=>pulses.value.filter(ms=>ms<=at.value).length);
const visible=computed(()=>pulses.value.filter(ms=>ms-viewTime.value<=1050&&ms-viewTime.value>=-190));
const lit=computed(()=>show.value&&pulses.value.some(ms=>viewTime.value>=ms&&viewTime.value<ms+84));
const phase=computed(()=>active.value?names.value[stage.value]:t('延迟校准'));
const hint=delta=>[Math.round(delta)>0?t('晚按'):Math.round(delta)<0?t('早按'):'',signed(delta)].join(' ').trim();
let sound,control,frame,measure,first,coarse,trialOffset,serial=0;
function setInput(ms){
  input.value=limitOffset(ms);check.value=null;status.value='';
}
function setVisual(ms){
  visual.value=clamp(Math.round(Number(ms)||0),-300,300);
  if(!active.value)status.value='';
}
function stop(){
  serial++;cancelAnimationFrame(frame);
  control?.close();control=null;sound?.close();sound=null;
  if(active.value)r.restoreMain();
  stage.value=-1;emit('update:active',false);
  measure=null;pulses.value=[];at.value=0;last.value=null;
  window.removeEventListener('blur',cancel);
  document.removeEventListener('visibilitychange',visibility);
}
function cancel(){stop();estimate.value=null;status.value='';}
function visibility(){if(document.hidden)cancel();}
function restore(){
  cancel();input.value=o.offset;visual.value=r.feel.visual;
  sync.value=true;estimate.value=recommended.value=baseline.value=check.value=null;
}
watch(()=>r.offsetKey,restore);
watch(()=>o.volume,level=>{
  if(!sound)return;
  if(!level)cancel();
  else sound.volume(level);
});
onBeforeUnmount(stop);
function save(){
  if(active.value)return;
  r.calibrate(input.value);r.feel.visual=visual.value;
  status.value=t('已保存本设备校准');
}
function next(index,guess){
  stage.value=index;at.value=0;last.value=estimate.value=null;
  measure=calibrationTaps(index,guess);pulses.value=measure.pulses;
  sound.seek(0);
  for(const ms of measure.pulses)sound.click(true,ms);
}
function finish(){
  const result=measure.estimate();estimate.value=result;
  if(!result.stable){status.value=t('本轮按键不足或波动过大，保留原值。');stop();return;}
  if(stage.value===0){coarse=result.value;next(1,coarse);return;}
  if(stage.value===1){first=result;next(2,coarse);return;}
  if(preview.value){
    check.value={before:result.value-o.offset,after:result.value-trialOffset};
  }else{
    recommended.value=suggestion(first,result);
    if(recommended.value==null)status.value=t('两轮偏差不一致，请重新测量。');
    else{
      baseline.value=recommended.value-o.offset;input.value=recommended.value;
      show.value=true;status.value=t('试听时调整画面，使音符在重音响起时到线。');
    }
  }
  stop();
}
function tick(){
  control?.poll();
  if(!sound||!measure)return;
  if(sound.ctx.state!=='running'){status.value=label('soundUnavailable');stop();return;}
  at.value=sound.audibleAt();
  if(at.value>800)sync.value=sound.synced;
  if(at.value>=measure.end)finish();
  if(sound)frame=requestAnimationFrame(tick);
}
async function run(test=false){
  if(active.value)return;
  emit('begin');emit('update:active',true);stage.value=test?3:0;
  status.value='';estimate.value=null;check.value=null;
  if(test){show.value=true;trialOffset=input.value;}
  else{show.value=false;recommended.value=null;baseline.value=null;}
  r.stopListening();r.silenceMain();
  const id=++serial;
  window.addEventListener('blur',cancel);
  document.addEventListener('visibilitychange',visibility);
  try{
    const clock=new MusicClock({notes:[]},{targets:[],extras:[]},{volume:o.volume,speed:1,offset:0},
      {output:r.output,feedback:{lowLatency:r.feel.lowLatency,click:.95}});
    sound=clock;
    control=openControls({device:o.device,keys:r.keys,octave:o.octave,midiId:r.midiId,
      action:(item,stamp)=>{
        if(item.kind!=='down'||!measure||id!==serial)return;
        const delta=measure.tap(clock.audibleAt(stamp));
        if(delta==null)return;
        estimate.value=measure.estimate();last.value=delta-(test?trialOffset:o.offset);
      },lost:()=>{status.value=label('noDevice');stop();},pause:cancel});
    await Promise.all([clock.prepare(),control.connect()]);
    if(id!==serial)return;
    next(test?3:0,0);tick();
  }catch(e){if(id===serial){status.value=errorText(e);stop();}}
}
</script>
<template>
  <section class="beat-cal" data-no-sfx>
    <div class="bc-touch" :class="{pulse:lit}" data-rhythm-key
      @pointerdown="control?.pointerDown($event,0)" @mousedown="control?.pointerDown($event,0)" @contextmenu.prevent>
      <div class="bc-caption">
        <strong>{{phase}}</strong>
        <span v-if="active">{{hits}} / {{rounds[stage].count}}</span>
      </div>
      <div v-if="show" aria-hidden="true" class="bc-lane">
        <i v-for="ms in visible" :key="ms" class="bc-note" :style="{top:(77-(ms-viewTime)*.073)+'%'}"></i>
        <i class="bc-line"></i>
      </div>
      <div v-if="!show||!active" class="bc-instruction">
        <strong>{{t('请在音乐重音时按下')}}</strong>
        <span>{{['pointer','touch'].includes(o.device)?t('跟拍'):t('按下任意演奏键')}}</span>
      </div>
      <div class="bc-caption">
        <span>{{t('有效次数')}} {{estimate?.valid||0}}</span>
        <b v-if="last!=null">{{hint(last)}}</b>
      </div>
    </div>
    <div class="bc-options">
      <div class="bc-metrics">
        <span>{{t('当前补偿')}} <b>{{signed(o.offset)}}</b></span>
        <span>{{t('建议补偿')}} <b>{{recommended==null?'—':signed(recommended)}}</b></span>
        <span>{{t('波动')}} <b>{{estimate?.total>=3?estimate.mad+' ms':'—'}}</b></span>
      </div>
      <div class="bc-step">
        <label for="bc-lag">{{t('延迟补偿')}}</label>
        <button v-for="d in [-10,-1]" :key="d" class="rh-btn" :disabled="active" @click="setInput(input+d)">{{d}}</button>
        <input id="bc-lag" class="rh-num" type="number" min="-500" max="500" :value="input" :disabled="active" @change="setInput($event.target.value);$event.target.value=input">
        <button v-for="d in [1,10]" :key="d" class="rh-btn" :disabled="active" @click="setInput(input+d)">+{{d}}</button>
      </div>
      <div class="bc-step">
        <label for="bc-visual">{{t('画面偏移')}}</label>
        <button v-for="d in [-10,-1]" :key="d" class="rh-btn" @click="setVisual(visual+d)">{{d}}</button>
        <input id="bc-visual" class="rh-num" type="number" min="-300" max="300" :value="visual" @change="setVisual($event.target.value);$event.target.value=visual">
        <button v-for="d in [1,10]" :key="d" class="rh-btn" @click="setVisual(visual+d)">+{{d}}</button>
      </div>
      <p>{{t('听到节拍就按一下。正值用于抵消偏晚的输入，不影响工作台录音。')}}</p>
      <div class="rh-row">
        <label class="rh-check"><input type="checkbox" v-model="show">{{t('显示音符')}}</label>
        <button v-if="active" class="rh-btn rh-push" @click="cancel">{{t('取消')}}</button>
        <template v-else>
          <button class="rh-btn rh-push" :disabled="!o.volume" @click="run(false)">{{estimate?t('重新测量'):t('开始校准')}}</button>
          <button class="rh-btn soft" :disabled="!o.volume" @click="run(true)">{{t('试打')}}</button>
        </template>
      </div>
      <p v-if="!o.volume">{{t('请先调高音量')}}</p>
      <p v-if="check">{{t('试听偏差')}} · {{hint(check.before)}} → {{hint(check.after)}}</p>
      <p v-else-if="baseline!=null">{{t('中位偏差')}} · {{hint(baseline)}}</p>
      <p v-if="!sync">{{t('当前设备未提供输出时间戳，请以试打为准。')}}</p>
      <p v-if="status" role="status">{{status}}</p>
      <div class="rh-row">
        <button class="rh-btn text" @click="restore">{{t('恢复原值')}}</button>
        <button class="rh-btn primary rh-push" :disabled="active" @click="save">{{t('完成并保存')}}</button>
      </div>
    </div>
  </section>
</template>
<style scoped>
.beat-cal{display:grid;grid-template-columns:minmax(220px,1fr) minmax(350px,1.12fr);gap:var(--sp-4);font-variant-numeric:tabular-nums}
.bc-touch{position:relative;min-height:220px;isolation:isolate;touch-action:none;overflow:hidden;border:1px solid var(--rh-edge);background:linear-gradient(var(--rh-bg),var(--rh-wash));border-radius:var(--r-lg);display:flex;flex-direction:column;justify-content:space-between;padding:var(--sp-4);user-select:none}
.bc-caption,.bc-step,.bc-metrics{display:flex;gap:var(--sp-2);align-items:center;justify-content:space-between}
.bc-instruction{display:grid;gap:var(--sp-2);text-align:center}
.bc-caption span,.bc-instruction span,.bc-metrics{font-size:var(--fs-sm);color:var(--rh-quiet)}
.bc-lane{position:absolute;inset:0;z-index:-1}
.bc-line,.bc-line:after,.bc-note{position:absolute;top:77%;background:var(--rh-main);height:2px;left:0;width:100%}
.bc-line:after,.bc-note{content:"";left:50%;top:50%;border-radius:50%;width:22px;height:22px;transform:translate(-50%,-50%);border:2px solid var(--accent);background:var(--canvas)}
.bc-note,.pulse .bc-line:after{background:var(--accent);box-shadow:0 0 18px var(--rh-edge)}
.bc-options{display:grid;gap:var(--sp-3)}
.bc-metrics{flex-wrap:wrap}
.bc-metrics b{color:var(--ink);display:block}
.bc-step label{margin-right:auto;font-size:var(--fs-sm)}
.bc-step .rh-btn{padding:4px;min-width:34px}
.bc-step .rh-num{width:70px;text-align:center}
@media(max-width:790px){.beat-cal{grid-template-columns:minmax(0,1fr)}.bc-touch{min-height:150px}.bc-step{gap:3px}}
</style>
