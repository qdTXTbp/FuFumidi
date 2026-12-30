<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import Icon from '../Icon.vue';
import { fieldLocked } from '../../core/rhythm/theme-fields.js';
import { t } from '../../core/i18n.js';
const props=defineProps({theme:Object,details:Boolean,locked:Boolean,quiet:Boolean});
const emit=defineEmits(['layout','details','option','commit']);
const opened=ref(false),list=ref(null),root=ref(null),trigger=ref(null),gear=ref(null),close=ref(null);
const modes=computed(()=>[
  {id:'fan',name:t('扩散模式'),path:'M3 18 9 5 M21 18 15 5 M12 20V5 M3 18 Q12 23 21 18'},
  {id:'line',name:t('垂直模式'),path:'M4 19V5 M12 19V5 M20 19V5 M3 19H21'},
  {id:'arc',name:t('弧形模式'),path:'M4 15V5 M12 20V5 M20 15V5 M3 15 Q12 25 21 15'}
]);
const current=computed(()=>modes.value.find(m=>m.id===props.theme.layout)||modes.value[1]);
const options=computed(()=>[
  ['guides',t('演奏辅助线'),props.theme.guides!==false],
  ['centerGuide',t('突出中位线'),!!props.theme.centerGuide,props.theme.guides===false],
  ['chordLinks',t('同步按键连接线'),props.theme.chordLinks!==false],
  ['comboFx',t('连续演奏效果'),props.theme.comboFx!==false],
  ['hints',t('音符显示键名'),!!props.theme.hints]
]);
const back=computed(()=>props.theme.layers.find(layer=>layer.key==='back'));
const level=computed(()=>back.value.visible?Math.round(back.value.opacity*100):0);
function focusMode(id) {
  nextTick(()=>list.value?.querySelectorAll('button')[id]?.focus({preventScroll:true}));
}
function toggleModes(){
  opened.value=!opened.value;
  if(opened.value)focusMode(modes.value.indexOf(current.value));
}
function cycle(e,i){
  const n=({ArrowUp:(i+2)%3,ArrowDown:(i+1)%3,Home:0,End:2})[e.key];
  if(n!==undefined){e.preventDefault();focusMode(n);}
}
function dismiss(){
  opened.value=false;
  trigger.value?.focus({preventScroll:true});
}
function choose(id){
  dismiss();
  if(id!==props.theme.layout)emit('layout',id);
}
function detail(value){
  opened.value=false;
  emit('details',value);
  nextTick(()=>(value?close:gear).value?.focus({preventScroll:true}));
}
function outside(e){
  if(!root.value?.contains(e.target))opened.value=false;
}
function cleanup(){
  document.removeEventListener('pointerdown',outside,true);
  document.removeEventListener('focusin',outside,true);
}
watch(opened,on=>{
  cleanup();
  if(on){
    document.addEventListener('pointerdown',outside,true);
    document.addEventListener('focusin',outside,true);
  }
});
onBeforeUnmount(cleanup);
</script>

<template>
  <div ref="root" class="stage-switch" :class="{quiet}" @keydown.esc="opened && (dismiss(),$event.preventDefault())">
    <Transition name="lane-menu">
      <div v-if="opened" class="lane-menu" role="menu" ref="list" :aria-label="t('轨道布局')">
        <button v-for="(mode,i) in modes" :key="mode.id" :data-layout="mode.id" type="button"
          role="menuitemradio" :aria-checked="current.id===mode.id" :tabindex="current.id===mode.id?0:-1"
          @keydown="cycle($event,i)" data-no-sfx @click="choose(mode.id)">
          <svg aria-hidden="true" viewBox="0 0 24 24"><path :d="mode.path"/></svg>
          {{mode.name}}<Icon v-if="current.id===mode.id" name="check" :size="16"/>
        </button>
      </div>
    </Transition>
    <button ref="trigger" type="button" class="lane-trigger" :aria-expanded="opened" aria-haspopup="menu" data-theme-layout
        :disabled="locked||fieldLocked(theme,'layout')" :title="fieldLocked(theme,'layout')?t('请先解锁图层'):undefined"
        @click="toggleModes" @keydown.down.prevent="opened ? focusMode(0) : toggleModes()">
      <svg class="lane-glyph" aria-hidden="true" viewBox="0 0 24 24"><path :d="current.path"/></svg>
      <span :key="current.id">{{current.name}}</span>
      <Icon class="lane-caret" name="chevron" :size="15"/>
    </button>
    <button ref="gear" type="button" class="stage-gear" :aria-expanded="details" data-theme-details :disabled="locked"
        @click="detail(!details)" :title="t('详细设置')" :aria-label="t('详细设置')">
      <Icon name="gear" :size="18"/><span>{{t('详细设置')}}</span>
    </button>
  </div>
  <Transition name="detail-glide">
    <aside v-if="details" class="stage-details" :class="{quiet}" role="region" :aria-label="t('详细设置')"
           @keydown.esc.stop.prevent="detail(false)">
      <header>
        <Icon name="sliders" :size="18"/><strong>{{t('详细设置')}}</strong>
        <button ref="close" type="button" data-details-close @click="detail(false)" :aria-label="t('关闭')"><Icon name="close" :size="18"/></button>
      </header>
      <div class="stage-options">
        <button v-for="[id,label,on,disabled] in options" :key="id" role="switch" :data-option="id"
          :aria-checked="on" :class="{inset:id==='centerGuide'}" data-no-sfx :disabled="locked||disabled||fieldLocked(theme,id)"
          :title="fieldLocked(theme,id)?t('请先解锁图层'):undefined" @click="emit('option',id,!on)">
          {{label}} <span class="stage-knob"><i><Icon :name="on?'check':'minus'" :size="12"/></i></span>
        </button>
        <label v-for="item in [['back',t('背景效果'),level],['glow',t('光效'),Math.round(theme.glow*100)]]" :key="item[0]">
          <span>{{item[1]}}</span><output>{{item[2]}}%</output>
          <input type="range" min="0" max="100" :aria-label="item[1]" :value="item[2]" :style="{ '--quick-fill':item[2]+'%' }" :data-quick="item[0]"
            :disabled="locked||fieldLocked(theme,item[0])" :title="fieldLocked(theme,item[0])?t('请先解锁图层'):undefined"
            @change="emit('commit')" @input="emit('option',item[0],+$event.target.value/100)">
        </label>
      </div>
    </aside>
  </Transition>
</template>

<style scoped>
.stage-switch,.stage-details {
  --highlight:color-mix(in srgb,var(--accent) 15%,var(--surface));
  --sheet:color-mix(in srgb,var(--surface) 96%,transparent);
  position:absolute;font-size:var(--fs-md);color:var(--ink);
}
.stage-switch { z-index:5;left:16px;bottom:12px;display:flex;align-items:center;gap:var(--sp-2); }
.stage-switch button,.stage-details button {
  display:inline-flex;align-items:center;gap:var(--sp-2);font:inherit;color:inherit;cursor:pointer;
  border:0;background:transparent;min-height:34px;padding-inline:12px;
}
.stage-switch button:disabled,.stage-details button:disabled { opacity:.5;cursor:not-allowed; }
.stage-switch .lane-trigger,.stage-switch .stage-gear,.lane-menu,.stage-details {
  border:1px solid var(--hairline);background:var(--sheet);box-shadow:var(--shadow-lg);backdrop-filter:blur(18px);
}
.stage-switch .lane-trigger,.stage-switch .stage-gear { min-height:38px;border-radius:var(--r-pill);font-weight:650; }
.stage-switch .lane-trigger { min-width:clamp(144px,18cqw,206px); }
.stage-switch :is(.lane-trigger,.stage-gear):is(:hover,[aria-expanded=true]) { color:var(--brand-text);background:var(--highlight); }
.stage-switch :is(.lane-caret,.lane-menu button > svg + svg) { margin-inline-start:auto; }
.stage-switch .lane-glyph,.lane-menu svg:first-child { width:20px;height:20px;stroke:currentColor;fill:none;stroke-width:1.65;stroke-linecap:round; }
.lane-menu {
  display:grid;gap:2px;position:absolute;bottom:calc(100% + 6px);left:0;padding:var(--sp-1);
  width:max-content;min-width:clamp(144px,18cqw,206px);border-radius:var(--r-lg);transform-origin:10% bottom;
}
.lane-menu button { border-radius:var(--r-md);text-align:left;justify-content:flex-start; }
.lane-menu button:hover,.stage-options button:hover:not(:disabled) { background:var(--surface-muted); }
.lane-menu button[aria-checked=true] { color:var(--brand-text);background:var(--highlight);font-weight:650; }
.lane-trigger[aria-expanded=true] .lane-caret { transform:rotate(180deg); }
.stage-gear[aria-expanded=true] :first-child { transform:rotate(65deg); }
.stage-details {
  inset:0 0 0 auto;z-index:6;width:min(335px,42%);display:flex;flex-direction:column;
  border-width:0 0 0 1px;
}
.stage-details header { display:flex;align-items:center;gap:var(--sp-2);padding:12px 14px 10px 20px;border-bottom:1px solid var(--hairline); }
.stage-details header strong { flex:1;font-size:var(--fs-lg); }
.stage-details header button { border-radius:var(--r-pill);padding-inline:8px;background:var(--surface-muted); }
.stage-options { display:grid;align-content:start;overflow:auto;padding:var(--sp-3);gap:var(--sp-1);overscroll-behavior:contain; }
.stage-options button { justify-content:space-between;text-align:left;min-height:42px;border-radius:var(--r-md); }
.stage-options button.inset { padding-inline-start:26px;color:var(--text2); }
.stage-knob { width:38px;flex:none;padding:3px;border-radius:var(--r-pill);background:var(--text3); }
.stage-knob i { display:grid;place-items:center;width:16px;height:16px;border-radius:50%;background:var(--surface);color:var(--text2); }
.stage-options [aria-checked=true] .stage-knob { background:var(--accent); }
.stage-options [aria-checked=true] i { transform:translateX(16px);color:var(--brand-text); }
.stage-options label { display:grid;grid-template-columns:1fr auto;gap:var(--sp-1);padding:7px 12px; }
.stage-options output { color:var(--brand-text);font-weight:600;font-variant-numeric:tabular-nums; }
.stage-options input[type="range"] {
  width:100%;grid-column:1/-1;accent-color:var(--accent);height:24px;margin:0;cursor:pointer;
  background:linear-gradient(to right,var(--accent) 0 var(--quick-fill),var(--hairline) var(--quick-fill) 100%) center/100% 4px no-repeat;
}
.stage-options input[type="range"]:disabled { cursor:default;opacity:.5; }
.stage-options input[type="range"]:focus-visible { outline:2px solid var(--accent);outline-offset:1px; }
@container (max-width:800px) {
  .stage-switch { left:8px;bottom:8px;gap:var(--sp-1); }
  .stage-switch .stage-gear span { display:none; }
  .stage-switch .stage-gear { padding:0 9px; }
  .stage-details { width:min(300px,56%); }
  .stage-options { padding:var(--sp-2); }
  .stage-options button { min-height:36px;padding-inline:8px; }
}
@container (max-width:520px) {
  .stage-switch .lane-trigger { min-width:0;padding-inline:9px; }
  .stage-switch .lane-glyph { display:none; }
  .stage-details { width:min(300px,90%); }
}
@media(prefers-reduced-motion:no-preference) {
  .stage-switch:not(.quiet) :is(.lane-caret,.stage-gear> :first-child), .stage-details:not(.quiet) .stage-knob i { transition:transform 210ms cubic-bezier(.2,.85,.2,1.15); }
  .stage-switch:not(.quiet) .lane-menu-enter-active button { animation:stage-label-in .16s .02s ease-out both; }
  .stage-switch:not(.quiet) .lane-menu-enter-active button:nth-child(2) { animation-delay:.045s; }
  .stage-switch:not(.quiet) .lane-menu-enter-active button:nth-child(3) { animation-delay:.07s; }
  .stage-switch:not(.quiet) .lane-trigger span { animation:stage-label-in .18s ease-out; }
  .stage-switch:not(.quiet) .lane-menu-enter-active,.stage-switch:not(.quiet) .lane-menu-leave-active { transition:transform 170ms cubic-bezier(.2,.8,.2,1),opacity 140ms ease; }
  .lane-menu-enter-from,.lane-menu-leave-to { transform:translateY(7px) scale(.955);opacity:0; }
  .stage-details:not(.quiet):is(.detail-glide-enter-active,.detail-glide-leave-active) { transition:transform .26s cubic-bezier(.18,.78,.2,1),opacity .2s ease; }
  .detail-glide-enter-from,.detail-glide-leave-to { transform:translateX(100%);opacity:0; }
  .detail-glide-enter-active:not(.quiet) .stage-options>* { animation:stage-label-in .24s ease-out .08s backwards; }
  .detail-glide-enter-active:not(.quiet) .stage-options>:nth-child(n+4) { animation-delay:.13s; }
}
@keyframes stage-label-in { from { opacity:0;transform:translateY(5px); } }
</style>
