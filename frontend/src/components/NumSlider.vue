<script setup>
// 参数滑块：拖动 + **直接输入数值**（用户要求：所有功能的滑块都允许直接输入）。
//
// 为什么做成组件而不是给每个 <input type="range"> 旁边加一个数字框：
//   本仓库有 ~35 个参数滑块散在 9 个文件里，各写一份必然分叉（占位、步长、越界钳制、
//   键盘行为各不相同）。收敛到一个组件，行为才可能一致。
//
// ★ 钳制策略：输入过程中**不钳**（否则输 "1" 想打 "15" 会被 1 卡住），
//   失焦 / 回车时才钳到 [min, max] 并对齐 step。这样"输入 5"和"拖到 5"结果一样。
import { computed, ref, watch, nextTick, onBeforeUnmount, onDeactivated } from 'vue';
import { t } from '../core/i18n.js';
import { pointerDrag } from '../core/direct-manipulation.js';
import { numericRange, sliderAxis, wheelTicks } from '../core/parameter.js';

const props = defineProps({
  modelValue: { type: Number, default: 0 },
  defaultValue: Number,
  defer: Boolean,
  min: { type: Number, default: 0 },
  max: { type: Number, default: 100 },
  step: { type: Number, default: 1 },
  disabled: { type: Boolean, default: false },
  /** 数字框后缀，例如 ms / Hz / %（只影响显示） */
  unit: { type: String, default: '' },
  /** 数字框宽度（px）：默认 68，窄容器可传更小 */
  inputWidth: { type: Number, default: 68 },
  /* ★ 下面几个用来接住原来挂在 <input> 身上的东西：
     混音台的推子靠 class 与 --fill 才长成推子的样子，音量条还带 id/name/aria。
     不接住它们，替换成组件就会把这些外观与可测性一起弄丢。 */
  /** 原来挂在 range 上的 class（给内层 range，不是外套） */
  rangeClass: { type: String, default: '' },
  /** 原来挂在 range 上的 :style（例如 --fill 的填充比例） */
  rangeStyle: { type: [String, Object, Array], default: null },
  inputId: { type: String, default: '' },
  inputName: { type: String, default: '' },
  ariaLabel: { type: String, default: '' },
  /* ★ 布局紧的地方**不要数字框**（用户明确要求）。判据是量出来的，不是感觉：
     竖排推子（EQ 的 writing-mode: vertical-lr）、固定小宽的 range（88px / 96px）、
     行内本来就有读数（42px 标签 + 54px 读数）、紧凑列表行 —— 再塞一个数字框会把滑块压没。
     这些位置只保留滑块，行为与改造前完全一致。 */
  noInput: { type: Boolean, default: false },
});
const emit = defineEmits(['update:modelValue', 'change']);

const range=ref(null), field=ref(null), precise=ref(null);
const limits=computed(()=>numericRange(props));
const initial=props.modelValue;
const value=computed(()=>limits.value.parse(props.modelValue,limits.value.lo));
const resetValue=computed(()=>limits.value.parse(props.defaultValue ?? initial, value.value));
const format=x=>Number(x).toFixed(limits.value.precision);
const display=ref(null),typing=ref(false),draft=ref(format(value.value));
const current=computed(()=>display.value ?? value.value);
const formatted=computed(()=>format(current.value));
const bounds=computed(()=>limits.value.lo+' – '+limits.value.hi+' '+props.unit);
const label=computed(()=>props.ariaLabel||props.inputName||props.inputId||t('参数值'));
const help=computed(()=>label.value+'  ·  '+bounds.value+'  ·  '+t('双击复位')+' '+format(resetValue.value)+'  ·  '+t('回车精确输入'));
watch(formatted,x=>{if (!typing.value) draft.value=x;});
const blocked=()=>props.disabled || range.value?.matches(':disabled') || range.value?.closest?.('[inert]');

function publish(v,from=value.value,previewed=false) {
  if (blocked()) return;
  draft.value=format(v);
  if (v===from) return;
  if (!previewed) emit('update:modelValue',v);
  emit('change',v);
}
function preview(v,s) {
  if (blocked()) { drag.cancel('disabled'); return; }
  if (s.payload.last===v) return;
  s.payload.last=v;
  display.value=v;
  if (!props.defer) emit('update:modelValue',v);
}
function finish(e,s) {
  if (blocked()) return rollback('disabled',s);
  const {origin,last}=s.payload;
  display.value=null;
  publish(last,origin,!props.defer);
}
function rollback(reason,s){
  const {origin,last}=s.payload;
  display.value=null;
  // A change of track or preset may replace the value while a pointer is held.
  // An old preview must never write its original value into the new source.
  const external=reason==='external';
  draft.value=format(external?value.value:origin);
  if (!external && !props.defer && last!==origin) emit('update:modelValue',origin);
}
let tap;
const drag=pointerDrag({
  threshold:1, consumeTap:true,
  start(e,s){
    if (blocked()) return false;
    const el=s.root;
    el.focus({preventScroll:true});
    const css=getComputedStyle(el);
    const axis=sliderAxis(el.getBoundingClientRect(),css.writingMode.startsWith('vertical'),css.direction==='rtl');
    const spec=limits.value;
    const origin=value.value;
    const center=spec.index(origin)/Math.max(1,spec.ticks);
    const delta=axis.ratio(e)-center;
    const same=tap && e.timeStamp-tap.at<380 && Math.hypot(e.clientX-tap.x,e.clientY-tap.y)<5;
    tap=null;
    return {origin,last:origin,spec,axis,delta:Math.abs(delta)<=axis.hit?delta:0,same};
  },
  move(e,s){
    const {axis,delta,spec}=s.payload;
    preview(spec.at(Math.round((axis.ratio(e)-delta)*spec.ticks)),s);
  },
  tap(e,s){
    if (!s.payload.same)tap={x:e.clientX,y:e.clientY,at:e.timeStamp};
    finish(e,s);
  },
  commit:finish,
  cancel:rollback,
});
watch(()=>props.modelValue,()=>{
  const state=drag.state?.payload;
  if (state && value.value!==(props.defer?state.origin:state.last)) drag.cancel('external');
  if (typing.value) draft.value=format(value.value);
});
function down(e) {
  if (e.button!==0||blocked())return;
  if (!drag.down(e)) { e.preventDefault();return; }
  e.preventDefault();
  const s=drag.state,{axis,spec,same,delta}=s.payload;
  preview(same?resetValue.value:spec.at(Math.round((axis.ratio(e)-delta)*spec.ticks)),s);
}
function reset(){ if(!drag.active) publish(resetValue.value); }
function onSlide(e) {
  // Native arrows, Home, End and accessible range input.
  if (!drag.active) publish(limits.value.parse(e.target.value,value.value));
}
let rest=0,last=0;
function resetWheel(){rest=last=0;}
function wheel(e){
  if (blocked()||drag.active||e.currentTarget!==document.activeElement||e.ctrlKey||e.metaKey||
     !e.deltaY||Math.abs(e.deltaX)>Math.abs(e.deltaY))return;
  e.preventDefault();
  e.stopPropagation();
  const d=wheelTicks(e.deltaY,e.deltaMode,e.timeStamp-last<240?rest:0);
  last=e.timeStamp;rest=d.rest;
  if(!d.steps)return;
  const spec=limits.value;
  const base=typing.value?spec.parse(draft.value,value.value):value.value;
  const x=spec.at(spec.index(base)+d.steps*(e.shiftKey?10:1));
  if (typing.value) draft.value=format(x);
  else publish(x);
}
function finishTyping(commit=true){
  resetWheel();
  if (!typing.value)return;
  typing.value=false;
  const v=commit&&!blocked()?limits.value.parse(draft.value,value.value):value.value;
  publish(v);
  draft.value=format(v);
  if(precise.value?.matches(':popover-open')) precise.value.hidePopover();
}
function typedKey(e){
  if(e.defaultPrevented||e.isComposing||!['Enter','Escape'].includes(e.key))return;
  e.preventDefault();
  e.stopPropagation();
  finishTyping(e.key==='Enter');
  range.value?.focus({preventScroll:true});
}
async function exact(){
  if (drag.active||blocked())return;
  if (!props.noInput){field.value?.focus();field.value?.select();return;}
  const box=range.value.getBoundingClientRect();
  const el=precise.value;
  el.style.left=Math.max(4,Math.min(innerWidth-124,box.left+box.width/2-60))+'px';
  el.style.top=Math.max(4,Math.min(innerHeight-48,box.top>52?box.top-46:box.bottom+4))+'px';
  el.showPopover();
  await nextTick();
  if(!el.isConnected||!el.matches(':popover-open')||blocked())return;
  field.value?.focus({preventScroll:true});
  field.value?.select();
}
function stop(){
  tap=null;
  drag.cancel('inactive');
  finishTyping(false);
}
onDeactivated(stop);
onBeforeUnmount(stop);
watch(()=>[props.min,props.max,props.step,props.disabled,props.defer,props.noInput],stop);
</script>

<template>
  <span class="numslider" :class="{ 'ns-disabled':disabled }">
    <input ref="range" class="numslider-range" :class="rangeClass" type="range" :id="inputId || null" :name="inputName || null"
           :aria-label="label" :style="rangeStyle" :title="help" :aria-valuetext="formatted + unit"
           :min="limits.lo" :max="limits.hi" :step="limits.quantum" :disabled="disabled" :value="current"
           @pointerdown="down" @input="onSlide" @dblclick.prevent.stop="reset" @wheel="wheel" @blur="resetWheel"
           @contextmenu.prevent.stop="exact" @keydown.enter.stop.prevent="exact" @keydown.f2.stop.prevent="exact"
           @keydown.backspace.stop.prevent="reset">
    <span ref="precise" :class="noInput ? 'ns-pop' : 'ns-field'" :popover="noInput ? 'auto' : null">
      <input ref="field" class="numslider-num" type="number" :aria-label="label" :min="limits.lo" :max="limits.hi"
             :step="limits.quantum" :disabled="disabled" :value="draft" :title="bounds"
             :style="{width: (noInput ? 98 : inputWidth) + 'px'}"
             @focus="typing=true" @wheel="wheel" @input="typing=true;draft=$event.target.value" @blur="finishTyping()" @keydown="typedKey">
      <span v-if="unit && !noInput" class="numslider-unit">{{ unit }}</span>
    </span>
  </span>
</template>

<style scoped>
.ns-field{display:contents}
.numslider-range{touch-action:none}
.numslider-range:focus-visible,.numslider-num:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.ns-disabled :is(.numslider-range,.numslider-num){cursor:not-allowed;opacity:.55}
.ns-pop{position:fixed;inset:auto;margin:0;padding:var(--sp-2);border:1px solid var(--hairline);border-radius:var(--r-sm);background:var(--surface);color:var(--ink)}
.ns-pop .numslider-num{writing-mode:horizontal-tb;direction:ltr;min-height:24px}
</style>
