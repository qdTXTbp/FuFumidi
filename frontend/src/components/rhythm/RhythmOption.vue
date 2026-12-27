<script setup>
import { computed, ref } from 'vue';
import { t } from '../../core/i18n.js';
import { clamp } from '../../core/rhythm/score.js';
import Icon from '../Icon.vue';

const props=defineProps({
  title:{type:String,required:true},type:{type:String,default:'link'},
  modelValue:[String,Boolean,Number],text:String,choices:Object,
  min:{type:Number,default:0},max:{type:Number,default:1},step:{type:Number,default:1},
  unit:String,active:Boolean,lit:Boolean
});
const emit=defineEmits(['update:modelValue','action','preview']);
const isButton=computed(()=>['link','toggle','key'].includes(props.type));
const percent=computed(()=>Math.round(props.modelValue*100));
const priorVolume=ref(null);
const assign=v=>emit('update:modelValue',v);
function click(){
  if(props.type==='toggle')assign(!props.modelValue);
  if(isButton.value)emit('action');
}
function setNumber(v){
  if(!Number.isFinite(v))return;
  const value=clamp(Math.round(v/props.step)*props.step,props.min,props.max);
  assign(Number(value.toFixed(3)));
}
function mute(){
  if(props.modelValue>0){
    priorVolume.value=props.modelValue;
    assign(0);
  }else{
    assign(priorVolume.value??.5);
    emit('preview');
  }
}
function numericChange(e){
  setNumber(e.target.valueAsNumber);
  if(!e.target.validity.valid||!e.target.value)e.target.value=String(props.modelValue);
}
</script>
<template>
  <component :is="isButton?'button':type==='choice'?'label':'div'"
    :class="['co-row','co-'+type,{active,lit}]"
    :role="type==='toggle'?'switch':isButton||type==='choice'?undefined:'group'"
    :aria-checked="type==='toggle'?!!modelValue:undefined" :aria-pressed="type==='key'?!!active:undefined"
    :aria-label="isButton||type==='choice'?undefined:title" @click="click">
    <span class="co-label">{{title}}</span>
    <div v-if="type==='range'" class="co-range-group">
      <button class="co-speaker" :aria-label="modelValue?t('静音'):t('取消静音')" @click="mute" :title="modelValue?t('静音'):t('取消静音')">
        <svg aria-hidden="true" viewBox="0 0 35 24">
          <path fill="currentColor" d="M3 7h5l9-6v22l-9-6H3a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1"/>
          <g stroke="currentColor" stroke-width="3" stroke-linecap="round" fill="none">
            <path v-if="modelValue" d="M21 6q6 6 0 12" opacity=".85"/>
            <path v-if="modelValue>.5" d="M27 3q9 9 0 18" opacity=".55"/>
            <path v-if="!modelValue" d="m22 8 8 8m0-8-8 8"/>
          </g>
        </svg>
      </button>
      <output aria-hidden="true">{{percent}}%</output>
      <input type="range" :value="percent" min="0" max="100" step="1" :style="{'--co-value':percent+'%'}" :aria-label="title" :aria-valuetext="percent+'%'"
        @input="assign($event.target.valueAsNumber/100)" @change="emit('preview')"/>
    </div>
    <div v-else-if="type==='step'" class="co-step-group">
      <button :disabled="modelValue<=min" :aria-label="t('减少')+title" @click="setNumber(modelValue-step)"><Icon name="minus"/></button>
      <label><input type="number" :min="min" :max="max" :step="step" :aria-label="title" :value="modelValue"
        @keydown.enter="$event.target.blur()" @change="numericChange"/><small v-if="unit">{{unit}}</small></label>
      <button :disabled="modelValue>=max" :aria-label="t('增加')+title" @click="setNumber(modelValue+step)"><Icon name="plus"/></button>
    </div>
    <template v-else>
      <div class="co-end">
        <div v-if="type==='toggle'" class="co-switch" aria-hidden="true">
          <span><Icon :name="modelValue?'check':'close'"/></span>
        </div>
        <template v-else-if="type==='choice'">
          <span class="co-text" aria-hidden="true">{{choices[modelValue]}}</span>
          <select :aria-label="title" :value="modelValue" @change="assign($event.target.value);emit('preview')">
            <option v-for="(label,k) in choices" :key="k" :value="k">{{label}}</option>
          </select>
          <i class="co-arrow" aria-hidden="true"></i>
        </template>
        <kbd v-else-if="type==='key'">{{active?'…':text}}</kbd>
        <template v-else>
          <span class="co-text">{{text}}</span>
          <i class="co-go"><Icon name="forward"/></i>
        </template>
      </div>
    </template>
  </component>
</template>
<style scoped>
.co-row {
  --co-control:clamp(11.7em,25%,17em);
  display:flex;position:relative;align-items:center;justify-content:space-between;width:100%;
  min-height:max(2.95em,42px);margin:0;padding:0;border:0;color:var(--ink);background:var(--surface);
  font:inherit;font-weight:560;text-align:left;transition:background-color .16s,box-shadow .16s;
}
.co-row:where(button,label),.co-row button,.co-row select,.co-row input[type=range]{cursor:pointer;}
.co-row button,.co-row select,.co-row input {font:inherit;color:inherit;background:none;border:0;margin:0;padding:0;}
.co-row button {display:inline-flex;justify-content:center;align-items:center;}
.co-row button:disabled {cursor:default;opacity:.38;}
.co-label {min-width:0;margin:.44em 1em;line-height:1.36;overflow-wrap:anywhere;}
.co-end {display:flex;align-items:center;justify-content:flex-end;min-width:0;max-width:60%;flex:none;padding:var(--sp-1) 1em;gap:var(--sp-3);}
.co-text {text-align:end;line-height:1.34;min-width:0;overflow-wrap:anywhere;color:var(--hall-link);}
.co-switch {
  display:flex;align-items:center;font-size:clamp(var(--fs-md),.89em,var(--fs-lg));width:3.32em;height:1.78em;flex:none;
  border-radius:var(--r-pill);box-shadow:inset 0 0 0 1px var(--hall-edge);transition:background-color .17s;
}
.co-switch span {display:grid;place-items:center;width:1.42em;height:1.42em;margin-inline-start:.18em;transition:transform .17s ease-out;border-radius:50%;}
.co-switch svg {width:.96em;height:.96em;stroke-width:2.6;}
.co-row[aria-checked=true] .co-switch span {transform:translateX(108.45%);}
.co-go,.co-arrow {display:grid;place-items:center;pointer-events:none;flex:none;width:1.5em;height:1.5em;transition:transform .16s;}
.co-go {border-radius:50%;}
.co-go svg {width:1.02em;height:1.02em;stroke-width:2.4;}
.co-link:enabled:is(:hover,:focus-visible) .co-go {transform:translateX(2px);}
.co-arrow::before {content:'';border-inline-end:2px solid currentColor;border-bottom:2px solid currentColor;width:.46em;height:.46em;transform:translateY(-.1em) rotate(45deg);color:var(--hall-link);}
.co-row select {position:absolute;inset:0;width:100%;height:100%;opacity:0;}
.co-row.co-choice:focus-within {outline:2px solid var(--accent);outline-offset:1px;}
.co-row kbd {display:flex;align-items:center;justify-content:center;min-width:2.35em;min-height:1.92em;
  font:680 1em/1.25 var(--mono);border:1px solid var(--border-strong);border-bottom-width:3px;
  border-radius:var(--r-sm);padding:0 .4em;}
.co-row.lit {transition:none;}
.co-row.lit kbd {transform:translateY(1px);border-color:var(--accent);}
.co-range-group {flex:none;width:clamp(15em,46%,37em);display:flex;align-items:center;padding:0 1.15em;gap:.65em;}
.co-speaker {min-width:30px;min-height:32px;width:1.85em;height:2em;flex:none;}
.co-speaker svg {width:1.56em;height:auto;}
.co-speaker:hover {color:var(--hall-link);}
.co-range-group output {font-size:.94em;color:var(--hall-link);min-width:3.4em;flex:none;line-height:1.6;text-align:center;
  border-radius:var(--r-sm);font-variant-numeric:tabular-nums;}
.co-range-group input[type=range] {appearance:none;min-width:0;width:0;flex:1;height:max(2em,32px);}
.co-range-group input[type=range]::-webkit-slider-thumb {
  appearance:none;border:none;width:1em;height:1em;transition:transform .12s;
}
.co-range-group input[type=range]::-webkit-slider-thumb:hover {transform:scale(1.13);}
.co-step-group {display:flex;align-items:center;flex:none;justify-content:space-between;width:var(--co-control);padding:0 .52em;}
.co-step-group button {width:max(2.08em,32px);height:max(2.08em,32px);border-radius:var(--r-sm);flex:none;transition:transform .12s;}
.co-step-group button:enabled:hover{box-shadow:inset 0 0 0 1px var(--hall-rim);}
.co-step-group button:enabled:active{transform:scale(.94);}
.co-step-group svg {width:1.05em;height:1.05em;stroke-width:2.6;}
.co-step-group label {display:flex;align-items:center;justify-content:center;min-width:0;gap:var(--sp-1);font-variant-numeric:tabular-nums;}
.co-step-group input {text-align:center;width:3em;max-width:100%;min-width:0;min-height:2em;line-height:1.2;}
.co-step-group small {font-size:.8em;color:var(--hall-muted);}
.co-step-group input::-webkit-inner-spin-button,.co-step-group input::-webkit-outer-spin-button {appearance:none;}
@media(max-width:930px) {
  .co-range-group {width:51%;}
}
@media(max-width:630px){
  .co-row {--co-control:min(12em,60%);}
  .co-end {gap:var(--sp-1);padding-inline:.6em;}
  .co-label {margin-inline:.82em .42em;}
  .co-range-group {width:55%;padding-inline:var(--sp-2);gap:var(--sp-1);}
}
@media(max-width:380px){
  .co-step-group {padding-inline:var(--sp-1);}
  .co-range-group output {min-width:2.8em;font-size:.85em;}
  .co-range-group {padding-inline-end:.78em;}
}
</style>
