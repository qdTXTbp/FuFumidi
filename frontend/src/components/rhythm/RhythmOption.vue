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
    <svg class="co-watermark" aria-hidden="true" viewBox="0 0 240 64">
      <g fill="none" stroke="currentColor" stroke-width="7">
        <path d="m-10-2 43 34-43 34M17-2l44 34-44 34m21-34C74-2 94-6 143 32 94 70 74 66 38 32Zm116 0 18-14 20 14-20 14Z"/>
        <path d="m66 32 21-12 21 12-21 12Zm118-25 37 25-37 25M-7 32h29"/>
      </g>
    </svg>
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
      <output>{{percent}}</output>
      <input type="range" :value="percent" min="0" max="100" step="1" :style="{'--co-value':percent+'%'}" :aria-label="title"
        @input="assign($event.target.valueAsNumber/100)" @change="emit('preview')"/>
    </div>
    <div v-else-if="type==='step'" class="co-step-group">
      <button :disabled="modelValue<=min" :aria-label="t('减少')+title" @click="setNumber(modelValue-step)"><Icon name="minus"/></button>
      <label><input type="number" :min="min" :max="max" :step="step" :aria-label="title" :value="modelValue"
        @keydown.enter="$event.target.blur()" @change="numericChange"/><small v-if="unit">{{unit}}</small></label>
      <button :disabled="modelValue>=max" :aria-label="t('增加')+title" @click="setNumber(modelValue+step)"><Icon name="plus"/></button>
    </div>
    <template v-else>
      <div class="co-tip" aria-hidden="true">
        <svg viewBox="0 0 180 64" fill="currentColor">
          <path v-for="n in 3" :key="n" :transform="'translate('+((n-1)*58)+')'" :opacity="n===1?.24:n===2?.48:1" d="M32 1C37 21 45 27 63 32 44 38 37 44 32 63 27 43 20 38 1 32 20 27 27 20 32 1"/>
        </svg>
      </div>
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
  --co-control:26%;
  --co-shade:color-mix(in srgb,var(--co-paper) 80%,transparent);
  --co-detail:color-mix(in srgb,var(--co-ink) 22%,transparent);
  isolation:isolate;position:relative;display:flex;align-items:center;justify-content:space-between;
  width:100%;min-height:max(2.35em,34px);margin:0;padding:0;border:0;border-radius:var(--r-pill);
  overflow:hidden;background-color:var(--co-shade);color:var(--co-ink);
  box-shadow:0 .04em .18em color-mix(in srgb,var(--co-black) 23%,transparent);
  text-align:left;font:inherit;font-weight:650;
  transition:background-color .17s,box-shadow .17s;
}
.co-row:where(button,label),.co-row button,.co-row select,.co-row input[type=range]{cursor:pointer;}
.co-row button,.co-row select,.co-row input{font:inherit;color:inherit;background:none;border:0;margin:0;padding:0;}
.co-row button{display:inline-flex;justify-content:center;align-items:center;}
.co-row button:disabled{cursor:default;opacity:.38;}
.co-row :is(button,input):focus-visible{outline:.14em solid var(--co-ink);outline-offset:.1em;}
.co-row:focus-visible,.co-row:focus-within,.co-row:hover,.co-row.active,.co-row.lit{
  outline:0;background-color:var(--co-paper);
  box-shadow:0 0 0 .1em var(--co-snow),0 0 .45em color-mix(in srgb,var(--co-ivory) 48%,transparent);
}
.co-row.lit{background-color:var(--co-ivory);}
.co-watermark {position:absolute;left:0;top:50%;width:8.95em;transform:translateY(-50%);pointer-events:none;color:var(--co-gold);opacity:.14;z-index:-1;}
.co-label {margin:.38em .8em .38em 1.2em;line-height:1.35;overflow-wrap:anywhere;}
.co-tip {display:flex;position:absolute;inset:0 0 0 auto;width:var(--co-control);pointer-events:none;
  z-index:-1;color:color-mix(in srgb,var(--co-gold) 63%,transparent);background:color-mix(in srgb,var(--co-gold) 21%,transparent);}
.co-tip svg {position:absolute;top:0;right:100%;height:100%;transform:translateX(17.8%);}
.co-end {display:flex;align-items:center;justify-content:center;width:var(--co-control);flex:none;padding:0 1.5em;}
.co-text {text-align:center;line-height:1.25;overflow-wrap:anywhere;max-width:100%;padding-block:.35em;}
.co-switch {display:flex;align-items:center;width:3.9em;height:1.76em;border-radius:var(--r-pill);
  background:color-mix(in srgb,var(--co-ink) 49%,var(--co-paper));box-shadow:inset 0 0 0 .1em var(--co-detail);
  transition:background-color .19s;}
.co-switch span {display:grid;place-items:center;width:1.42em;height:1.42em;transition:transform .19s;
  border-radius:50%;background-color:var(--co-paper);color:var(--co-sky);margin-inline-start:.17em;}
.co-switch svg {width:1.12em;height:1.12em;stroke-width:3;}
.co-row[aria-checked=true] .co-switch {background:var(--co-gold);box-shadow:inset 0 0 0 .1em color-mix(in srgb,var(--co-ink) 12%,transparent);}
.co-row[aria-checked=true] .co-switch span {transform:translateX(150.7%);background:var(--co-ivory);box-shadow:0 0 .4em var(--co-ivory);}
.co-go,.co-arrow {position:absolute;right:.58em;display:grid;place-items:center;pointer-events:none;width:1.08em;height:1.08em;}
.co-go {border-radius:50%;background:var(--co-ink);color:var(--co-gold);}
.co-go svg {width:.85em;height:.85em;stroke-width:4;}
.co-arrow::before {content:'';border:.38em solid transparent;border-top:.44em solid currentColor;transform:translateY(23%);}
.co-row select {position:absolute;inset:0;width:100%;height:100%;opacity:0;}
.co-row option {background:var(--co-ivory);color:var(--co-ink);}
.co-row kbd {display:flex;align-items:center;justify-content:center;min-width:1.58em;
  background:var(--co-snow);color:var(--co-black);font:700 1.08em/1.28 Georgia,serif;border-radius:calc(var(--r-sm) / 3);
  box-shadow:0 0 0 .07em var(--co-detail);padding:0 .16em;}
.co-row.active kbd,.co-row.lit kbd {box-shadow:0 0 .6em var(--co-gold);background:var(--co-yellow);}
.co-range-group {flex:none;width:41%;display:flex;align-items:center;padding-right:2.25%;gap:.53em;}
.co-speaker {width:1.66em;height:1.6em;flex:none;}
.co-speaker svg {width:100%;height:auto;}
.co-range-group output {font-size:1.08em;box-shadow:inset 0 0 0 .1em color-mix(in srgb,var(--co-ink) 8%,transparent);
  width:2.75em;flex:none;line-height:1.42;text-align:center;border-radius:calc(var(--r-sm)/2);font-variant-numeric:tabular-nums;}
.co-range-group input[type=range] {
  appearance:none;min-width:0;width:auto;flex:auto;height:1.62em;margin-inline-start:.65em;
  background:linear-gradient(to right,var(--co-ivory) var(--co-value),color-mix(in srgb,var(--co-black) 60%,transparent) var(--co-value)) center / 100% .32em no-repeat;
}
.co-range-group input[type=range]::-webkit-slider-thumb {
  appearance:none;border:none;width:.67em;height:.67em;transform:rotate(45deg);background:var(--co-ivory);
  border-radius:.04em;box-shadow:0 0 0 .085em color-mix(in srgb,var(--co-black) 35%,transparent),0 0 0 .19em var(--co-ivory),0 0 0 .25em var(--co-detail);
}
.co-range-group input[type=range]::-webkit-slider-thumb:hover {transform:rotate(45deg) scale(1.13);}
.co-step-group {display:flex;align-items:center;flex:none;justify-content:space-between;width:var(--co-control);padding:0 .37em;}
.co-step-group button {background:var(--co-ink);color:var(--co-paper);width:1.66em;height:1.66em;border-radius:50%;
  flex:none;transition:transform .15s;}
.co-step-group button:not(:disabled):active{transform:scale(.9);}
.co-step-group svg{width:1.19em;height:1.19em;stroke-width:4;}
.co-step-group label {display:flex;align-items:center;justify-content:center;min-width:0;font-variant-numeric:tabular-nums;}
.co-step-group input {text-align:center;width:3em;max-width:100%;min-width:0;font-size:1.13em;line-height:1.2;}
.co-step-group small{font-size:.72em;}
.co-step-group input::-webkit-inner-spin-button,.co-step-group input::-webkit-outer-spin-button {appearance:none;}
@media(max-width:1300px){.co-row{--co-control:max(29%,10.8em);}.co-range-group{width:45%;}}
@media(max-width:930px){.co-row{--co-control:max(31%,11.5em);}.co-range-group {width:49%;}}
@media(max-width:630px){
  .co-row{--co-control:max(36%,10em);}
  .co-range-group {width:54%;gap:.25em;margin-right:.4em;}
  .co-range-group input[type=range]{margin-inline-start:0;}
  .co-row {min-height:2.85em;border-radius:1.5em;}
}
@media(max-width:430px){
  .co-end {padding-inline:1.08em;}
  .co-range-group output{width:2em;font-size:.9em;}
  .co-go,.co-arrow{right:.16em;}
}
</style>
