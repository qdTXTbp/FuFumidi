<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import Icon from '../Icon.vue';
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
const notices=computed(()=>({
  saved:t('已保存本设备校准'),
  unstable:t('本轮按键不足或波动过大，保留原值。'),
  mismatch:t('两轮偏差不一致，请重新测量。'),
  adjust:t('试听时调整画面，使音符在重音响起时到线。')
}));
const names=computed(()=>[t('偏移粗测'),t('慢速复测'),t('快速复测'),t('试打')]);
const active=computed(()=>stage.value>=0);
const preview=computed(()=>stage.value===3);
const viewTime=computed(()=>at.value+visual.value);
const hits=computed(()=>pulses.value.filter(ms=>ms<=at.value).length);
const visible=computed(()=>pulses.value.filter(ms=>ms-viewTime.value<=1050&&ms-viewTime.value>=-190));
const lit=computed(()=>show.value&&pulses.value.some(ms=>viewTime.value>=ms&&viewTime.value<ms+84));
const phase=computed(()=>active.value?names.value[stage.value]:t('延迟校准'));
// Audio rounds only acknowledge accepted taps. Never animate an independent
// beat in headphones mode, where a second clock would bias calibration.
const wave=[3,6,4,9,5,14,21,11,17,6,12,25,36,21,12,18,8,4];
const lane=computed(()=>show.value);
const settings=computed(()=>[
  {id:'bc-lag',name:t('延迟补偿'),icon:'volume',value:input.value,max:500,locked:active.value,set:setInput},
  {id:'bc-visual',name:t('画面偏移'),icon:'eye',value:visual.value,max:300,locked:false,set:setVisual}
]);
function enter(event,setting){
  setting.set(event.target.value);
  event.target.value=setting.id==='bc-lag'?input.value:visual.value;
}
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
  status.value='saved';
}
function next(index,guess){
  stage.value=index;at.value=0;last.value=estimate.value=null;
  measure=calibrationTaps(index,guess);pulses.value=measure.pulses;
  sound.seek(0);
  for(const ms of measure.pulses)sound.click(true,ms);
}
function finish(){
  const result=measure.estimate();estimate.value=result;
  if(!result.stable){status.value='unstable';stop();return;}
  if(stage.value===0){coarse=result.value;next(1,coarse);return;}
  if(stage.value===1){first=result;next(2,coarse);return;}
  if(preview.value){
    check.value={before:result.value-o.offset,after:result.value-trialOffset};
  }else{
    recommended.value=suggestion(first,result);
    if(recommended.value==null)status.value='mismatch';
    else{
      baseline.value=recommended.value-o.offset;input.value=recommended.value;
      show.value=true;status.value='adjust';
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
  <section class="beat-cal" :class="{quiet:o.reduceMotion,running:active,trial:preview}" :aria-label="t('延迟校准')" data-no-sfx>
    <div class="bc-touch" :class="{pulse:lit,showing:lane}" data-rhythm-key
      @pointerdown="control?.pointerDown($event,0)" @mousedown="control?.pointerDown($event,0)" @contextmenu.prevent>
      <div class="bc-caption">
        <strong role="status"><Icon :name="preview?'eye':'metro'" :size="18"/>{{phase}}</strong>
        <span v-if="active">{{hits}} / {{rounds[stage].count}}</span>
        <span v-else class="bc-state">{{signed(input)}}</span>
      </div>
      <div v-if="lane" aria-hidden="true" class="bc-lane">
        <i v-if="!active" class="bc-note" style="top:39%"></i>
        <i v-for="ms in visible" :key="ms" class="bc-note" :style="{top:(77-(ms-viewTime)*.073)+'%'}"></i>
        <i class="bc-line"></i>
      </div>
      <div v-else class="bc-instruction">
        <div class="bc-art" aria-hidden="true">
          <svg v-once viewBox="-170 -60 340 120" fill="none" stroke="currentColor">
            <g v-for="side in [-1,1]" :key="side" :transform="'scale('+side+' 1)'">
              <path v-for="(h,i) in wave" :key="i" :d="'M'+(168-5.9*i)+' '+(-h/2)+'v'+h" :opacity=".2+i*.043" stroke-linecap="round" stroke-width="2.5"/>
            </g>
            <circle r="54" stroke-dasharray="1 6.07" stroke-width="4" opacity=".6"/>
            <circle r="44" opacity=".38"/>
            <circle r="39" fill="currentColor" stroke="none" opacity=".12"/>
            <g stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round">
              <path d="M-21 6V0a21 21 0 0 1 42 0v6M-21 8a6 6 0 0 1 6-6h3v16h-3a6 6 0 0 1-6-6Zm42 0a6 6 0 0 0-6-6h-3v16h3a6 6 0 0 0 6-6Z"/>
              <path d="M-5 6v3m5-9v14M5 5v5" stroke-width="2.4"/>
            </g>
          </svg>
          <i v-if="last!=null" class="bc-response" :key="estimate?.total"></i>
        </div>
        <strong>{{t('请在音乐重音时按下')}}</strong>
        <span>{{['pointer','touch'].includes(o.device)?t('跟拍'):t('按下任意演奏键')}}</span>
      </div>
      <div class="bc-foot">
        <div class="bc-caption">
          <span>{{t('有效次数')}} <b>{{estimate?.valid||0}}</b></span>
          <b v-if="last!=null" class="bc-feedback" :key="estimate?.total">{{hint(last)}}</b>
        </div>
        <div v-if="active" class="bc-track" role="progressbar" :aria-label="t('有效次数')" :aria-valuenow="estimate?.valid||0" :aria-valuemax="rounds[stage].count">
          <i v-for="n in rounds[stage].count" :key="n" :class="{accepted:n<=(estimate?.valid||0)}"></i>
        </div>
      </div>
    </div>
    <div class="bc-options">
      <div class="bc-metrics">
        <span>{{t('当前补偿')}} <b>{{signed(o.offset)}}</b></span>
        <span>{{t('建议补偿')}} <b>{{recommended==null?'—':signed(recommended)}}</b></span>
        <span>{{t('波动')}} <b>{{estimate?.total>=3?estimate.mad+' ms':'—'}}</b></span>
      </div>
      <div class="bc-step" v-for="setting in settings" :key="setting.id" :class="{adjusting:active&&(preview===(setting.id==='bc-visual'))}">
        <label :for="setting.id"><Icon :name="setting.icon" :size="16"/>{{setting.name}}</label>
        <template v-for="d in [-10,-1,0,1,10]" :key="d">
          <button v-if="d" class="rh-btn" :disabled="setting.locked||setting.value*Math.sign(d)>=setting.max"
            :aria-label="setting.name+' '+signed(d)" @click="setting.set(setting.value+d)">{{d>0?'+'+d:d}}</button>
          <div v-else class="bc-number">
            <input :id="setting.id" class="rh-num" type="number" :min="-setting.max" :max="setting.max" :value="setting.value"
              :aria-label="setting.name+' (ms)'" :disabled="setting.locked" @keydown.enter="$event.target.blur()" @change="enter($event,setting)">
            <small aria-hidden="true">ms</small>
          </div>
        </template>
      </div>
      <div class="bc-modes">
        <button class="rh-btn rh-push" :class="{soft:!active||!preview}" :disabled="!o.volume||preview"
          @click="active?cancel():run(false)">
          <Icon :name="active&&!preview?'stop':'volume'" :size="17"/>
          {{active&&!preview?t('取消'):estimate?t('重新测量'):t('听音校准')}}
        </button>
        <button class="rh-btn" :class="{soft:preview||(!active&&recommended!=null)}" :disabled="!o.volume||(active&&!preview)"
          @click="preview?cancel():run(true)"><Icon :name="preview?'stop':'eye'" :size="17"/>{{preview?t('取消'):t('画面试打')}}</button>
      </div>
      <div class="bc-info">
        <label class="rh-check"><input type="checkbox" v-model="show">{{t('显示音符')}}</label>
        <p v-if="!o.volume">{{t('请先调高音量')}}</p>
        <p v-else-if="check">{{t('试听偏差')}} · {{hint(check.before)}} → {{hint(check.after)}}</p>
        <p v-else-if="baseline!=null">{{t('中位偏差')}} · {{hint(baseline)}}</p>
        <p v-else-if="!status">{{preview?t('重音到线时按下'):t('按得偏晚时增加延迟补偿')}}</p>
      </div>
      <p v-if="!sync">{{t('当前设备未提供输出时间戳，请以试打为准。')}}</p>
      <p v-if="status" role="status">{{Object.hasOwn(notices,status)?notices[status]:status}}</p>
      <div class="rh-row bc-save">
        <button class="rh-btn text" @click="restore"><Icon name="undo" :size="15"/>{{t('恢复原值')}}</button>
        <button class="rh-btn primary rh-push" :disabled="active" @click="save"><Icon name="check" :size="17"/>{{t('完成并保存')}}</button>
      </div>
    </div>
  </section>
</template>
<style scoped>
.beat-cal {
  display:grid;grid-template-columns:minmax(0,.9fr) minmax(380px,1.1fr);
  align-items:stretch;gap:var(--sp-5);font-variant-numeric:tabular-nums;
}
.bc-touch {
  position:relative;min-width:0;isolation:isolate;touch-action:none;overflow:hidden;
  border:1px solid var(--rh-edge);border-radius:var(--r-lg);min-height:294px;
  background:radial-gradient(ellipse at 50% 40%,color-mix(in srgb,var(--accent) 18%,transparent),transparent 76%),var(--canvas);
  display:flex;flex-direction:column;justify-content:space-between;padding:var(--sp-4);
  user-select:none;box-shadow:inset 0 1px 0 var(--rh-wash);
}
.bc-touch::before {
  content:'';position:absolute;inset:0;z-index:-2;opacity:.29;pointer-events:none;
  background:radial-gradient(var(--rh-edge) 1px,transparent 1px) center / 12px 12px;
  mask-image:linear-gradient(0deg,transparent,black 48%,transparent);
}
.running .bc-touch {cursor:pointer;border-color:color-mix(in srgb,var(--accent) 66%,var(--rh-edge));}
.bc-caption,.bc-info,.bc-track {display:flex;align-items:center;justify-content:space-between;gap:var(--sp-2);}
.bc-caption {font-size:var(--fs-md);}
.bc-caption strong,.bc-step label {display:flex;align-items:center;gap:var(--sp-2);}
.bc-caption strong svg,.bc-state,.bc-feedback,.bc-step label svg {color:var(--rh-main);flex:none;}
.bc-caption>span {font-family:var(--mono);font-size:var(--fs-md);}
.bc-touch>.bc-caption>span {border-radius:var(--r-pill);padding:.14em .76em;background:var(--surface);border:1px solid var(--rh-edge);}
.bc-instruction {display:grid;gap:var(--sp-1);text-align:center;}
.bc-instruction strong {font-size:var(--fs-lg);}
.bc-instruction span,.bc-foot span,.bc-metrics {color:var(--rh-quiet);}
.bc-art {position:relative;color:var(--rh-main);margin:0 auto var(--sp-2);width:min(100%,360px);}
.bc-art svg {display:block;width:100%;max-height:128px;}
.bc-response {position:absolute;left:50%;top:50%;height:68%;aspect-ratio:1;border:2px solid var(--accent);border-radius:50%;opacity:0;translate:-50% -50%;}
.bc-foot {display:grid;gap:var(--sp-2);min-height:36px;align-content:end;}
.bc-foot b {font-family:var(--mono);font-weight:650;color:var(--ink);}
.bc-track {gap:var(--sp-1);}
.bc-track i {height:4px;border-radius:var(--r-pill);flex:1;background:var(--rh-edge);}
.bc-track .accepted {background:var(--accent);}
.bc-lane {
  position:absolute;inset:0;z-index:-1;
  background:linear-gradient(to right,transparent 27%,var(--rh-edge) 27% calc(27% + 1px),var(--rh-wash) calc(27% + 1px) 50%,var(--rh-edge) 50% calc(50% + 1px),var(--rh-wash) calc(50% + 1px) 73%,var(--rh-edge) 73% calc(73% + 1px),transparent calc(73% + 1px));
  mask-image:linear-gradient(transparent,black 14% 83%,transparent);
}
.bc-line {position:absolute;top:77%;height:2px;width:100%;background:linear-gradient(to right,transparent,var(--rh-main) 27% 73%,transparent);}
.bc-line::after,.bc-note {
  content:"";position:absolute;left:50%;top:50%;border-radius:50%;width:26px;height:26px;transform:translate(-50%,-50%);
  corner-shape:round;border:2px solid var(--accent);background:transparent;box-shadow:0 0 0 6px var(--rh-wash);
}
.bc-note {background:var(--accent);border-color:var(--rh-bg);box-shadow:0 0 0 4px var(--rh-edge),0 0 17px var(--accent);}
.pulse .bc-line::after {border-color:var(--ink);box-shadow:0 0 0 6px var(--rh-edge),0 0 24px var(--accent);}
.bc-options {display:grid;align-content:space-between;gap:var(--sp-3);grid-template-columns:minmax(0,1fr);}
.bc-metrics,.bc-modes {display:grid;grid-template-columns:repeat(3,minmax(0,1fr));align-items:center;}
.bc-metrics {border:1px solid var(--hairline);border-radius:var(--r-md);text-align:center;background:var(--canvas);padding:var(--sp-2) 0;}
.bc-metrics span+span {border-inline-start:1px solid var(--hairline);}
.bc-metrics b {color:var(--ink);display:block;line-height:1.3;font-family:var(--mono);font-size:var(--fs-lg);}
.bc-metrics span:nth-child(2) b {color:var(--rh-main);}
.bc-step {display:grid;grid-template-columns:1fr repeat(2,2.85em) minmax(5.8em,.75fr) repeat(2,2.85em);gap:var(--sp-1);align-items:center;}
.bc-step label {color:var(--ink);font-size:var(--fs-md);line-height:1.2;}
.bc-step.adjusting label {color:var(--rh-main);font-weight:650;}
.bc-step .rh-btn {padding:0;min-height:36px;color:var(--rh-main);background:var(--surface-soft);font-family:var(--mono);}
.bc-number {position:relative;}
.bc-number small {position:absolute;right:.6em;top:50%;translate:0 -50%;color:var(--rh-quiet);pointer-events:none;}
.bc-step .rh-num {min-height:36px;width:100%;background:var(--canvas);padding:0 1.6em 0 .25em;text-align:center;font-size:var(--fs-md);font-weight:680;}
.bc-step .rh-num::-webkit-inner-spin-button {appearance:none;}
.bc-options .rh-btn {border-radius:var(--r-md);}
.bc-options .rh-btn:focus-visible {outline:2px solid var(--accent);outline-offset:1px;}
.bc-modes {gap:var(--sp-2);grid-template-columns:repeat(2,minmax(0,1fr));align-items:stretch;}
.bc-modes .rh-btn {width:100%;min-height:40px;font-weight:640;}
.bc-info .rh-check {flex:none;min-height:26px;}
.bc-info p {text-align:end;}
.bc-save {border-top:1px solid var(--hairline);padding-top:var(--sp-3);}
.bc-save .primary {min-height:38px;padding-inline:var(--sp-5);}
@media(prefers-reduced-motion:no-preference){
  .beat-cal:not(.quiet) .bc-instruction {animation:bc-show .2s ease-out;}
  .beat-cal:not(.quiet) .bc-response {animation:bc-echo .33s ease-out;}
  .beat-cal:not(.quiet) .bc-feedback {animation:bc-show .12s ease-out;}
  .beat-cal:not(.quiet) .bc-track i {transition:background-color .12s;}
}
@keyframes bc-show {from{opacity:0;transform:translateY(3px);}}
@keyframes bc-echo {from{opacity:.72;transform:scale(.84);}to{opacity:0;transform:scale(1.48);}}
@media(max-width:800px){
  .beat-cal {grid-template-columns:minmax(0,.82fr) minmax(362px,1.18fr);gap:var(--sp-3);}
  .bc-step {font-size:var(--fs-sm);}
  .bc-touch {padding:var(--sp-3);}
}
@media(max-width:680px){
  .beat-cal {grid-template-columns:minmax(0,1fr);}
  .bc-touch {min-height:226px;}
  .bc-art {width:min(76%,200px);margin-bottom:0;}
  .bc-options {gap:var(--sp-2);}
  .bc-save {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));align-items:stretch;gap:var(--sp-2);}
  .bc-save .rh-btn {width:100%;padding-inline:var(--sp-2);}
  .bc-instruction strong {font-size:var(--fs-md);}
}
@media(max-width:420px){
  .bc-step {grid-template-columns:repeat(2,1fr) 6.4em repeat(2,1fr);}
  .bc-step label {grid-column:1/-1;}
  .bc-save .rh-btn,.bc-modes .rh-btn {padding-inline:var(--sp-1);font-size:var(--fs-sm);}
  .bc-info {flex-wrap:wrap;}
  .bc-metrics b {font-size:var(--fs-md);}
}
</style>
