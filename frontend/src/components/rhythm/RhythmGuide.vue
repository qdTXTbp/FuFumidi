<script setup>
import { guideActions } from '../../core/guide_actions.js';
import { RATINGS } from '../../core/rhythm/evaluation.js';
import { computed, ref, onMounted, onBeforeUnmount, reactive } from 'vue';
import { t } from '../../core/i18n.js';
import { keyName } from '../../core/rhythm/input.js';
import { rhythm } from './useRhythm.js';
import DotSprite from '../DotSprite.vue';
import RhythmDialog from './RhythmDialog.vue';
import Icon from '../Icon.vue';

const emit=defineEmits(['close','options']);
const r=rhythm();
const keys=r.keys.slice();
const step=ref(0),hold=ref(0),hint=ref(''),pressed=reactive(new Map());
const lessons=computed(()=>[
  {name:t('短按'),desc:t('按一下亮起的键。演奏时，等音符落到判定线上再按。'),lanes:[1]},
  {name:t('同时按下'),desc:t('金线连着的两个音符要一起按。也可以点击下方的双键按钮试试。'),lanes:[0,keys.length-1]},
  {name:t('长按'),desc:t('按住亮起的键，等光柱填满后松开。困难音符需要在尾端松手。'),lanes:[keys.length-2]},
  {name:t('准备就绪'),desc:t('按 Esc 暂停演奏。想慢一点练习，可以在选曲后调低倍速。'),lanes:[]}
]);
const lesson=computed(()=>lessons.value[step.value]);
const done=computed(()=>step.value===3);
const active=i=>[...pressed.values()].includes(i);
const duration=700;
let frame=0,started=null;
function reset(){
  cancelAnimationFrame(frame);frame=0;started=null;
  hold.value=0;pressed.clear();hint.value='';
}
function interrupt(){
  if(!pressed.size)return;
  reset();hint.value=t('练习中断，请重新按下');
}
function background(){if(document.hidden)interrupt();}
function pick(i){reset();step.value=i;}
const report=guideActions.observe('rhythm.keys');
const played=new Set();
function pass(i){
  played.add(i);
  if(played.size===3)report?.('six-keys',{pressed:3});
  pick(i+1);
}
function down(token,lane,time){
  if(done.value||pressed.has(token))return;
  pressed.set(token,lane);
  if(!lesson.value.lanes.includes(lane)){hint.value=t('试试亮起的键');return;}
  hint.value='';
  if(!lesson.value.lanes.every(active))return;
  if(step.value<2){pass(step.value);return;}
  if(started!==null)return;
  started=time;
  function tick(){
    if(started===null)return;
    hold.value=Math.min(1,Math.max(0,(performance.now()-started)/duration));
    if(hold.value<1)frame=requestAnimationFrame(tick);
  }
  tick();
}
function up(token,time){
  if(!pressed.has(token))return;
  const lane=pressed.get(token);
  pressed.delete(token);
  if(step.value!==2||!lesson.value.lanes.includes(lane)||active(lane))return;
  // Use the input timestamps even when the progress animation was late.
  if(started!==null&&time-started>=duration)pass(2);
  else{reset();hint.value=t('再按久一点');}
}
function key(e){
  const i=keys.indexOf(e.code);
  if(i===-1)return;
  if(e.type==='keyup'){
    if(!pressed.has(e.code))return;
    up(e.code,e.timeStamp);
  }else{
    if(e.isComposing||e.metaKey||e.ctrlKey||e.altKey)return;
    if(!e.repeat)down(e.code,i,e.timeStamp);
  }
  e.preventDefault();e.stopPropagation();
}
function touch(e,i){
  if(e.button!==0)return;
  e.currentTarget.setPointerCapture?.(e.pointerId);
  down(e.pointerId,i,e.timeStamp);
}
function cancelKey(token){if(pressed.has(token))interrupt();}
function focusDown(e,i){
  if(!e.repeat&&!e.isComposing)down('focus-'+e.code,i,e.timeStamp);
}
function lostFocus(){
  if([...pressed.keys()].some(x=>String(x).startsWith('focus-')))interrupt();
}
onMounted(()=>{
  window.addEventListener('keydown',key,true);window.addEventListener('keyup',key,true);
  window.addEventListener('blur',interrupt);
  document.addEventListener('visibilitychange',background);
});
onBeforeUnmount(()=>{
  window.removeEventListener('keydown',key,true);window.removeEventListener('keyup',key,true);
  window.removeEventListener('blur',interrupt);
  document.removeEventListener('visibilitychange',background);reset();
});
</script>
<template>
  <RhythmDialog :title="t('演奏指南')" @close="emit('close')">
    <div class="rg-steps" role="group" :aria-label="t('六键练习')">
      <button v-for="(item,i) in lessons.slice(0,3)" :key="i" type="button" :aria-pressed="step===i"
        :data-guide-exercise="i" @click="pick(i)"><b>{{i+1}}</b>{{item.name}}</button>
    </div>
    <div class="rg-line">
      <DotSprite :action="done?'jump':hold?'conduct':'wave'" :quiet="r.o.reduceMotion"/>
      <div aria-live="polite">
        <strong>{{done?'✓':(step+1)+' / 3'}}　{{lesson.name}}</strong>
        <p>{{lesson.desc}}</p>
      </div>
    </div>
    <div class="rg-hands" aria-hidden="true"><span>{{t('左手')}}</span><span>{{t('右手')}}</span></div>
    <div class="rg-keys" role="group" :aria-label="t('六键练习')" :class="{chord:step===1}" :style="{'--n':keys.length}">
      <button v-for="(k,i) in keys" :key="k" :class="{target:lesson.lanes.includes(i),down:active(i),long:step===2&&lesson.lanes.includes(i)}"
        :aria-label="keyName(k)+(lesson.lanes.includes(i)?' · '+t('练习目标'):'')" :aria-pressed="active(i)"
        :disabled="done" @pointerdown.prevent="touch($event,i)" @pointerup="up($event.pointerId,$event.timeStamp)"
        @lostpointercapture="cancelKey($event.pointerId)" @pointercancel="cancelKey($event.pointerId)" @contextmenu.prevent
        @keydown.space.enter.prevent="focusDown($event,i)" @keyup.space.enter.prevent="up('focus-'+$event.code,$event.timeStamp)"
        @blur="lostFocus">
        <i :style="{'--held':hold}"></i><span>{{keyName(k)}}</span>
      </button>
    </div>
    <div class="rg-footer">
      <span v-if="step===2" class="rg-progress" role="progressbar" :aria-label="t('长按进度')" :aria-valuenow="Math.round(hold*100)">
        <i :style="{transform:'scaleX('+hold+')'}"></i>
      </span>
      <span aria-live="polite" class="rh-eyebrow">{{hold===1?t('松开'):hint}}</span>
      <button v-if="step===1" class="rh-btn soft rh-push" @click="pass(1)">{{t('双键')}}　{{keyName(keys[0])}} + {{keyName(keys.at(-1))}}</button>
      <button v-else-if="done" class="rh-btn soft rh-push" @click="pick(0)">{{t('再练一次')}}</button>
      <button v-else class="rh-btn text rh-push" @click="pick(step+1)">{{t('跳过')}} <Icon name="next" :size="14"/></button>
    </div>
    <details class="rg-rules">
      <summary>{{t('演奏评级与千音币')}}</summary>
      <p>{{t('演奏完成率按全曲计算，完美计 1，良好计 0.7，错失计 0。长按只计一次。')}}</p>
      <div><b v-for="item in RATINGS" :key="item.min">{{item.min}}% · {{t(item.title)}}</b></div>
      <p>{{t('内置或个人 MIDI 完整演奏达到 50% 后，普通、困难、大师分别奖励 20、40、60 币。高难度会补齐低档奖励，每曲最多 120 币。')}}</p>
      <p>{{t('练习、辅助、试听、回放和自编谱不发币。相同 MIDI 跨歌单共享奖励。每款藏品主题需 600 币。')}}</p>
    </details>
    <div class="rh-row rg-links">
      <button class="rh-btn" @click="emit('options','keys')"><Icon name="kbd"/>{{t('键位设置')}}</button>
      <button class="rh-btn" @click="emit('options','basic')"><Icon name="sliders"/>{{t('校准与速度')}}</button>
      <button class="rh-btn primary rh-push" @click="emit('close')">{{t('完成')}}</button>
    </div>
  </RhythmDialog>
</template>
<style scoped>
.rg-steps,.rg-hands{display:flex;align-items:center;gap:var(--sp-1);font-size:var(--fs-sm);}
.rg-steps{border:1px solid var(--hairline);border-radius:var(--r-md);padding:var(--sp-1);}
.rg-steps button,.rg-hands span{flex:1;text-align:center;}
.rg-steps button{display:flex;align-items:center;justify-content:center;gap:var(--sp-2);border:0;border-radius:var(--r-sm);background:transparent;color:inherit;padding:var(--sp-2);font:inherit;}
.rg-steps button:hover{background:var(--rh-pad);}
.rg-steps button[aria-pressed=true]{background:var(--rh-main);color:var(--rh-deep);font-weight:680;}
.rg-steps b{font-variant-numeric:tabular-nums;}
.rg-hands{font-weight:600;}
.rg-keys button:nth-child(4){border-inline-start:1px solid color-mix(in srgb,var(--rh-ice) 45%,transparent);}
.rg-progress{display:block;overflow:hidden;background:var(--rh-pad);border-radius:var(--r-sm);height:6px;width:clamp(40px,18%,96px);}
.rg-progress i{display:block;height:100%;background:var(--rh-main);transform-origin:left;}
.rg-footer,.rg-links{flex-wrap:wrap;}
.rg-rules{font-size:var(--fs-sm);line-height:1.6;}
.rg-rules summary{font-weight:640;cursor:pointer;}
.rg-rules div{display:flex;flex-wrap:wrap;gap:var(--sp-2) var(--sp-3);margin:6px 0;}
.rg-rules b{color:var(--rh-main);}
.rg-rules p{margin-top:5px;}
.rg-line,.rg-footer {display:flex;align-items:center;gap:var(--sp-3);}
.rg-line {min-height:96px;--dot-size:80px;}
.rg-line strong{display:block;margin-bottom:4px;font-size:var(--fs-lg);}
.rg-keys {position:relative;display:grid;grid-template-columns:repeat(var(--n),minmax(0,1fr));color:var(--rh-white);
  background:radial-gradient(ellipse at 50% 180%,var(--rh-pad),var(--rh-deep));border-radius:var(--r-lg);overflow:hidden;}
.rg-keys::before,.rg-keys::after {content:"";position:absolute;pointer-events:none;top:74px;inset-inline:4%;height:1px;
 background:linear-gradient(to right,transparent,var(--rh-white),transparent);}
.rg-keys.chord::after {height:4px;top:47px;inset-inline:calc(50% / var(--n));background:var(--rh-gold);box-shadow:0 0 13px var(--rh-gold);}
.rg-keys button {background:transparent;border:0;display:grid;justify-items:center;padding:0 2px 13px;touch-action:none;
  position:relative;z-index:1;min-width:0;user-select:none;}
.rg-keys button:focus-visible {outline-offset:-3px;}
.rg-keys i{position:relative;height:80px;width:14px;background:linear-gradient(to top,var(--rh-white),transparent) center top/1px 76px no-repeat;}
.rg-keys i::after,.rg-keys .target i::before {position:absolute;content:"";width:10px;height:10px;border-radius:50%;bottom:0;left:50%;
 transform:translateX(-50%);background:var(--rh-white);box-shadow:0 0 12px var(--rh-white);}
.rg-keys .target i::before {width:18px;height:18px;bottom:20px;border:2px solid var(--rh-ice);background:var(--rh-gold);
  box-shadow:0 0 13px var(--rh-gold);transform:translateX(-50%) rotate(45deg);border-radius:25%;}
.rg-keys .long i{background:linear-gradient(to top,var(--rh-cyan) calc(100% * var(--held)),var(--rh-pad) 0);}
.rg-keys .long i::before {bottom:calc(4px + 47px * var(--held));background:var(--rh-cyan);}
.rg-keys span{display:grid;place-content:center;margin-top:14px;min-width:32px;min-height:30px;padding-inline:3px;
  border-radius:var(--r-sm);background:var(--rh-pad);font:600 var(--fs-lg) var(--mono);max-width:100%;}
.rg-keys .target span {color:var(--rh-deep);background:var(--rh-gold);}
.rg-keys .down span {background:var(--rh-cyan);color:var(--rh-deep);}
.rg-links {border-top:1px solid var(--hairline);padding-top:var(--sp-3);}
</style>
