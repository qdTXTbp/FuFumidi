<script setup>
import { ref, onBeforeUnmount, onMounted, watch } from 'vue';
import Icon from '../Icon.vue';
import BeatCalibration from './BeatCalibration.vue';
import { rhythm } from './useRhythm.js';
import RhythmDialog from './RhythmDialog.vue';
import { t } from '../../core/i18n.js';
import { listMidiInputs, watchMidiInputs } from '../../core/midiin.js';
import { feedbackPreset } from '../../core/rhythm/feel.js';
import { MusicClock } from '../../core/rhythm/audio.js';
import { keyName, SIX_KEYS, canBind, remapKeys } from '../../core/rhythm/input.js';
import { DEVICES, noteName } from '../../core/rhythm/score.js';
import { label, errorText } from '../../core/rhythm/labels.js';
defineEmits(['close']);
const r=rhythm(),o=r.o;
const rollover=ref(false),pressed=ref([]),peak=ref(0);
function measureKeys(e){
  if(!rollover.value||binding.value>=0||e.repeat||e.metaKey||e.ctrlKey||e.altKey)return;
  if(![...r.keys,...(o.duet?r.partnerKeys:[])].includes(e.code))return;
  e.stopPropagation();e.preventDefault();
  if(e.type==='keyup')pressed.value=pressed.value.filter(k=>k!==e.code);
  else if(!pressed.value.includes(e.code))pressed.value.push(e.code);
  peak.value=Math.max(peak.value,pressed.value.length);
}
function stopTest(){rollover.value=false;pressed.value=[];}
let preview;
async function tryFx(preset) {
  Object.assign(r.feel,feedbackPreset(preset));
  preview?.close();preview=null;
  if(!o.volume||!r.feel.fxEnabled){
    status.value=t('已静音，调整音量后可试听。');return;
  }
  status.value='';
  const test=new MusicClock({notes:[]},{targets:[],extras:[]},{volume:o.volume,speed:1,offset:0},{output:r.output,feedback:r.feel,tapSfx:r.tapSfx?.bytes});
  preview=test;
  try{
    await test.prepare();
    if(preview!==test)return;
    const now=test.ctx.currentTime;
    for(const [delay,kind] of [[0,'key'],[0,'hit'],[.4,'key'],[.4,'hold'],[.78,'tail'],[.98,'combo'],[1.24,'wrong'],[1.57,'break']])test.fx.trigger(kind,2,now+delay);
    setTimeout(()=>{if(preview===test){preview=null;test.close();}},1870);
  }catch(e){test.close();error.value=errorText(e);}
}
const inputs=ref([]),outputs=ref([]),status=ref(''),error=ref(''),binding=ref(-1);
const active=ref(false);
const sinks=typeof AudioContext!=='undefined'&&'setSinkId' in AudioContext.prototype;
let unwatch,scan=0;
async function refresh(){
  if(o.device==='midi'){
    inputs.value=await listMidiInputs();
    if(!inputs.value.some(i=>i.id===r.midiId))r.midiId=inputs.value[0]?.id||'';
  }
  if(o.device==='pad'){
    r.offset();
    status.value=Array.from(navigator.getGamepads?.()||[]).find(Boolean)?.id||t('请连接手柄并按任意键');
  }
}
async function speakers(){
  if(!sinks)return;
  const serial=++scan;
  let list;
  try{list=await navigator.mediaDevices?.enumerateDevices?.();}catch{return;}
  if(!list||serial!==scan)return;
  outputs.value=list.filter(v=>v.kind==='audiooutput'&&v.deviceId&&v.deviceId!=='default');
}
function beginMeasure(){
  stopTest();preview?.close();preview=null;binding.value=-1;error.value=status.value='';
}
function bind(e){
  if(binding.value<0)return;
  if(e.code==='Tab'){binding.value=-1;return;}
  e.preventDefault();e.stopPropagation();
  if(e.code==='Escape'){binding.value=-1;return;}
  if(e.ctrlKey||e.altKey||e.metaKey||!canBind(e.code)){
    error.value=t('使用字母、数字、方向键或常用标点');return;
  }
  const partner=binding.value>=6,slot=binding.value%6;
  const keys=remapKeys(partner?r.partnerKeys:r.keys,slot,e.code);
  if(!keys){binding.value=-1;return;}
  if(o.duet&&(partner?r.keys:r.partnerKeys).includes(e.code)){
    error.value=t('键位与另一位玩家重复');return;
  }
  if(partner)r.partnerKeys=keys;else r.keys=keys;binding.value=-1;error.value='';
}
watch(()=>[o.device,r.output,r.midiId],()=>{
  beginMeasure();refresh();
});
onMounted(()=>{
  refresh();speakers();unwatch=watchMidiInputs(refresh);
  navigator.mediaDevices?.addEventListener?.('devicechange',speakers);
  window.addEventListener('keydown',bind,true);
  for(const k of ['keyup','keydown'])window.addEventListener(k,measureKeys,true);
  window.addEventListener('blur',stopTest);
  window.addEventListener('gamepadconnected',refresh);window.addEventListener('gamepaddisconnected',refresh);
});
onBeforeUnmount(()=>{
  scan++;navigator.mediaDevices?.removeEventListener?.('devicechange',speakers);
  preview?.close();preview=null;
  for(const k of ['keyup','keydown'])window.removeEventListener(k,measureKeys,true);
  window.removeEventListener('blur',stopTest);
  unwatch?.();window.removeEventListener('keydown',bind,true);
  window.removeEventListener('gamepadconnected',refresh);window.removeEventListener('gamepaddisconnected',refresh);
});
</script>
<template>
  <RhythmDialog wide :title="t('按键与校准')" @close="$emit('close')">
    <div data-rhythm-stage class="rh-flow rd-panel" :class="{quiet:o.reduceMotion}">
      <div class="rd-devices">
      <label class="rh-field"><Icon name="kbd" :size="17"/>{{t('输入设备')}}<select v-model="o.device" :disabled="active">
        <option v-for="x in DEVICES" :key="x" :value="x">{{label(x)}}</option></select>
      </label>
      <label v-if="sinks" class="rh-field"><Icon name="volume" :size="17"/>{{t('音游输出')}}<select v-model="r.output" :disabled="active">
        <option value="">{{t('系统默认')}}</option>
        <option v-if="r.output&&!outputs.some(item=>item.deviceId===r.output)" :value="r.output" disabled>{{label('noDevice')}}</option>
        <option v-for="(item,i) in outputs" :key="item.deviceId" :value="item.deviceId">{{item.label||t('输出设备')+' '+(i+1)}}</option>
      </select></label>
      </div>
      <template v-if="o.device==='keyboard'">
        <div class="rh-row rd-binding">
          <div class="rd-keys">
            <strong v-if="o.duet">P1</strong>
            <button v-for="(key,i) in r.keys" :key="i" class="rh-btn" :disabled="active" @click="binding=i"
              :class="{down:pressed.includes(key)}" :aria-label="'P1 · '+(i+1)+' · '+keyName(key)" :aria-pressed="binding===i">{{binding===i?'…':keyName(key)}}</button>
          </div>
          <button :disabled="active" class="rh-btn rh-push" :aria-pressed="rollover" @click="rollover?stopTest():(rollover=true,peak=0)"><Icon name="kbd" :size="16"/>{{t('多键检测')}}</button>
          <button class="rh-btn text" @click="r.keys=SIX_KEYS.slice();binding=-1" :disabled="active">{{t('恢复默认')}}</button>
        </div>
        <div v-if="o.duet" class="rd-keys"><strong>P2</strong>
          <button v-for="(key,i) in r.partnerKeys" :key="i" class="rh-btn" :disabled="active" :aria-pressed="binding===6+i" @click="binding=i+6"
            :aria-label="'P2 · '+(i+1)+' · '+keyName(key)" :class="{down:pressed.includes(key)}">{{binding===6+i?'…':keyName(key)}}</button>
        </div>
        <div class="rd-register">
          <p v-if="rollover" role="status">{{t('同时按住演奏键')}} · {{pressed.map(keyName).join(' ')}} · {{t('峰值')}} {{peak}}</p>
          <p v-else :title="t('点击一个按键重新绑定。沉浸演奏使用半音键盘，Z 起下排，Q 起上排，[ 和 ] 移动八度。')">{{t('点击改键 · Z 起下排，Q 起上排 · [ ] 移动八度')}}</p>
          <label class="rh-field">{{t('起始音')}} <b>{{noteName(Math.max(0,48+o.octave*12))}}</b><input type="range" min="-4" max="5" :disabled="active" v-model.number="o.octave" step="1"
            :aria-valuetext="noteName(Math.max(0,48+o.octave*12))" :style="{'--rd-level':((o.octave+4)/9)*100+'%'}"></label>
        </div>
      </template>
      <div class="rh-row" v-if="o.device==='midi'">
        <select v-model="r.midiId" :aria-label="t('MIDI 输入')" :disabled="active">
          <option v-if="!inputs.length" value="">{{label('noDevice')}}</option>
          <option v-for="i in inputs" :key="i.id" :value="i.id">{{i.name}}</option>
        </select>
        <button class="rh-btn icon text" :disabled="active" :aria-label="t('刷新')" @click="refresh"><Icon name="refresh"/></button>
        <p>{{t('六键跟拍使用 C、D、E、F♯、G♯、A♯，相邻高半音同键，踏板使用 CC64。')}}</p>
      </div>
      <p v-if="o.device==='pad'">{{t('六键使用 ←、↓、LB、X、A、B。按住 LT 切换后六个半音，RB 踩踏板。')}}</p>
      <div class="rh-separator"></div>
      <label v-if="o.duet&&o.device==='midi'" class="rh-field">P2 · MIDI<select v-model="r.partnerId" :disabled="active">
        <option value="">{{t('选择设备')}}</option><option v-for="i in inputs" :key="i.id" :disabled="r.midiId===i.id" :value="i.id">{{i.name}}</option></select></label>
      <label v-if="o.duet" class="rh-field">P2 · {{t('延迟补偿')}}<input type="number" min="-500" max="500" class="rh-num" :disabled="active" v-model.number="r.partnerLag"></label>
      <BeatCalibration v-model:active="active" @begin="beginMeasure"/>
      <p v-if="status">{{status}}</p><div class="rh-feedback" role="alert" v-if="error">{{error}}</div>
      <div class="rd-volume">
        <p v-if="!Object.hasOwn(r.offsets,r.offsetKey)" class="rh-hint"><Icon name="info" :size="15"/>{{t('当前设备组合尚未校准')}}</p>
        <label class="rh-field"><Icon name="volume" :size="16"/>{{t('音量')}}<b>{{Math.round(o.volume*100)}}%</b><input type="range" min="0" max="1" step=".01" v-model.number="o.volume"
          :aria-valuetext="Math.round(o.volume*100)+'%'" :style="{'--rd-level':o.volume*100+'%'}"></label>
      </div>
      <div class="rd-more">
      <details class="rh-write">
        <summary><Icon name="mixer" :size="17"/>{{t('击键与混音')}}<Icon name="chevron" :size="15"/></summary>
        <div class="rh-row">
          <button v-for="(name,k) in {clear:t('清透'),beat:t('节奏'),minimal:t('极简')}" :key="k" class="rh-btn"
            :aria-pressed="r.feel.preset===k" :disabled="active" @click="tryFx(k)">{{name}} · {{t('试听')}}</button>
        </div>
        <label class="rh-field" v-for="(name,k) in {key:t('按键音'),hit:t('命中音'),wrong:t('失误提示'),backing:t('伴奏'),player:t('演奏乐器'),sample:t('采样音量'),click:t('节拍器')}" :key="k">
          {{name}} {{Math.round(r.feel[k]*100)}}%<input type="range" min="0" max="1" step=".01" v-model.number="r.feel[k]" :style="{'--rd-level':r.feel[k]*100+'%'}">
        </label>
      </details>
      <details class="rh-write">
        <summary><Icon name="eye" :size="17"/>{{t('演奏画面')}}<Icon name="chevron" :size="15"/></summary>
        <label class="rh-field">{{t('下落速度')}} {{r.feel.speed}}×<input type="range" min=".5" max="2.6" step=".05" v-model.number="r.feel.speed" :style="{'--rd-level':(r.feel.speed-.5)/2.1*100+'%'}"></label>
        <label class="rh-field">{{t('轨道宽度')}} {{Math.round(r.feel.width*100)}}%<input type="range" min=".62" max="1" step=".01" v-model.number="r.feel.width" :style="{'--rd-level':(r.feel.width-.62)/.38*100+'%'}"></label>
        <label class="rh-field">{{t('轨道透明度')}} {{Math.round(r.feel.opacity*100)}}%<input type="range" min="0" max="1" step=".01" v-model.number="r.feel.opacity" :style="{'--rd-level':r.feel.opacity*100+'%'}"></label>
        <label class="rh-field">{{t('判定线高度')}} {{r.feel.line}} px<input type="range" min="0" max="100" v-model.number="r.feel.line" :style="{'--rd-level':r.feel.line+'%'}"></label>
        <div class="rh-row"><label v-for="(name,k) in {flash:t('闪光'),delta:t('显示偏差'),contrast:t('高对比')}" class="rh-check" :key="k"><input type="checkbox" v-model="r.feel[k]">{{name}}</label></div>
      </details>
      </div>
      <div class="rh-row"><label class="rh-check"><input type="checkbox" v-model="o.reduceMotion">{{t('减弱动效')}}</label>
        <button class="rh-btn rh-push" @click="$emit('close')">{{t('关闭')}}</button>
      </div>
    </div>
  </RhythmDialog>
</template>
<style scoped>
:global(dialog.rh-dialog.wide:has(.rd-panel)) {
  width:min(886px,95vw);max-height:94dvh;border-radius:var(--r-lg);scrollbar-width:thin;
}
/* Foreground and control fill must switch in the same frame as the new theme. */
:global(html.theme-switching dialog.rh-dialog:has(.rd-panel)),
:global(html.theme-switching dialog.rh-dialog:has(.rd-panel) *) {transition:none !important;}
.rd-panel {font-variant-numeric:tabular-nums;}
.rd-devices,.rd-register,.rd-more,.rd-volume {
  display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--sp-5);align-items:center;
}
.rd-more {gap:var(--sp-3);align-items:start;}
.rd-devices label.rh-field,.rd-register label.rh-field,.rd-volume label.rh-field {color:var(--ink);font-size:var(--fs-md);flex-wrap:nowrap;}
.rd-panel .rh-field svg,.rd-panel summary svg,.rd-volume p svg {color:var(--rh-main);flex:none;}
.rd-devices select {flex:1;min-height:36px;background:var(--canvas);border-radius:var(--r-md);text-overflow:ellipsis;}
.rd-panel .rh-btn {min-height:36px;border-radius:var(--r-md);}
.rd-panel :is(button,summary,input):focus-visible {outline:2px solid var(--accent);outline-offset:2px;}
.rd-keys {display:flex;align-items:center;gap:var(--sp-2);min-width:0;}
.rd-keys .rh-btn {
  min-width:46px;padding:var(--sp-1) var(--sp-2);min-height:40px;
  background:linear-gradient(var(--surface-soft),var(--canvas));box-shadow:inset 0 -3px 0 var(--hairline);
  font-family:var(--mono);font-size:var(--fs-lg);font-weight:650;
}
.rd-keys .rh-btn:disabled {opacity:.78;}
.rd-keys .rh-btn:is([aria-pressed=true],.down) {background:var(--accent);color:var(--on-accent);translate:0 2px;box-shadow:none;}
.rd-keys .rh-btn.down {transition:none;}
.rd-panel .rh-field b {font-family:var(--mono);color:var(--rh-main);}
.rd-panel .rh-field input[type=range] {
  min-width:0;height:26px;margin:0;appearance:none;border-radius:var(--r-pill);
  background:linear-gradient(to right,var(--accent) var(--rd-level),var(--border-strong) var(--rd-level)) center/100% 4px no-repeat;
}
.rd-panel .rh-field input[type=range]::-webkit-slider-thumb {
  appearance:none;background:var(--surface);border:3px solid var(--accent);width:16px;height:16px;border-radius:50%;
}
.rd-volume label,.rd-register label {grid-column:2;}
.rd-volume .rh-field input,.rd-register .rh-field input {flex:1;}
.rd-volume p,.rd-panel summary {display:flex;align-items:center;gap:var(--sp-2);}
.rd-panel .rh-write {padding:0 var(--sp-3);border:1px solid var(--hairline);border-radius:var(--r-md);}
.rd-panel summary {list-style:none;color:var(--ink);min-height:38px;font-size:var(--fs-md);font-weight:620;}
.rd-panel summary svg:last-child {margin-inline-start:auto;}
.rd-panel [open] summary svg:last-child {transform:rotate(180deg);}
.rd-panel .rh-write[open] {padding-bottom:var(--sp-3);}
.rd-panel .rh-write .rh-field {min-height:33px;color:var(--ink);}
.rd-panel .rh-write .rh-row {gap:var(--sp-1);margin-bottom:var(--sp-2);}
.rd-panel .rh-write .rh-btn {padding-inline:var(--sp-2);font-size:var(--fs-sm);flex:auto;}
.rd-panel>.rh-row:last-child .rh-btn {padding-inline:var(--sp-6);}
@media(prefers-reduced-motion:no-preference) {
  .rd-panel:not(.quiet) summary svg {transition:transform .15s ease;}
  .rd-panel:not(.quiet) .rh-write[open]>:not(summary) {animation:rd-in .18s ease-out;}
  .rd-panel:not(.quiet) .rh-btn:not(.down):active:enabled {transform:translateY(1px);}
}
@keyframes rd-in {from{opacity:0;transform:translateY(-3px);}}
.rd-panel.quiet :deep(*) {transition:none !important;animation:none !important;}
:global(dialog.rh-dialog:has(.rd-panel.quiet)) {animation:none;}
@media(prefers-reduced-motion:reduce) {
  .rd-panel :deep(*) {transition:none !important;animation:none !important;}
}
@media(max-width:800px),(max-height:740px) {
  :global(dialog.rh-dialog.wide:has(.rd-panel) .rh-dialog-content){padding:var(--sp-4);--rh-gap:var(--sp-2);}
  .rd-devices,.rd-register,.rd-volume {gap:var(--sp-3);}
}
@media(max-width:680px){
  .rd-devices,.rd-register,.rd-more,.rd-volume {grid-template-columns:minmax(0,1fr);gap:var(--sp-2);}
  .rd-volume label,.rd-register label {grid-column:1;}
  .rd-keys {gap:var(--sp-1);width:100%;}
  .rd-keys .rh-btn {min-width:0;flex:1;padding-inline:var(--sp-1);font-size:var(--fs-md);}
  .rd-binding>.rh-btn {flex:auto;}
  .rd-devices .rh-field select {max-width:65%;}
}
</style>
