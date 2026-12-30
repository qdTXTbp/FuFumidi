<script setup>
import {computed, ref, onBeforeUnmount, watch} from 'vue';
import {t} from '../../core/i18n.js';
import {pointerDrag} from '../../core/direct-manipulation.js';
import {clock} from '../../core/rhythm/score.js';
import {rotaryGesture, wheelStep} from '../../core/rhythm/record-wheel.js';
import {rhythm} from './useRhythm.js';
import Icon from '../Icon.vue';
import LibraryCover from './LibraryCover.vue';

const props=defineProps({item:Object,length:Number,enabled:Boolean,canTurn:Boolean,
  position:Number,count:Number,quiet:Boolean,source:String});
const emit=defineEmits(['select','preview']);
const r=rhythm();
const seeking=ref(null),turns=ref(0),draft=ref(null),error=ref(false);
const max=computed(()=>Math.max(0,props.length-1));
const displayed=computed(()=>seeking.value??Math.min(max.value,Math.max(0,r.auditionAt||0)));
const ratio=computed(()=>displayed.value/(max.value||1));
const duration=computed(()=>clock(props.length));
const playable=computed(()=>props.enabled&&max.value>0&&!r.recordLoading);
const label=computed(()=>r.recordLoading?t('加载中…'):r.listening?t('暂停试听'):t('试听'));
const point=computed(()=>({x:50+39*Math.sin(ratio.value*2*Math.PI),y:50-39*Math.cos(ratio.value*2*Math.PI)}));

let lastAt=-Infinity,orig=null,previewed=false;
function place(ms){
  if(!playable.value)return;
  r.seekRecord(Math.round(Math.max(0,Math.min(max.value,ms))));
}
function restore(){
  if(previewed&&orig?.source===props.source&&r.listening)place(orig.at);
  seeking.value=null;previewed=false;orig=null;
}
const scan=rotaryGesture({
  mode:'seek',enabled:()=>playable.value,
  position(){
    lastAt=-Infinity;
    orig={at:displayed.value,source:props.source};
    return ratio.value;
  },
  preview(turn){
    seeking.value=Math.round(turn*max.value);
    const now=performance.now();
    // Show the target on every move; don't rebuild audio for every pixel.
    if(r.listening&&now-lastAt>=110&&seeking.value<max.value-200){
      previewed=true;lastAt=now;place(seeking.value);
    }
  },
  commit(turn){place(turn*max.value);seeking.value=null;previewed=false;orig=null;},
  cancel:restore,
});
const stepFor=value=>Math.sign(value)*Math.round(Math.abs(value));
function resetTurn(){
  turns.value=0;
  emit('preview',null,0);
}
const select=rotaryGesture({
  mode:'track',enabled:()=>props.canTurn,position:()=>0,
  preview(value){const n=stepFor(value);turns.value=value;emit('preview',n,n-value);},
  commit(value){
    resetTurn();
    const n=stepFor(value)%props.count;
    if(n)emit('select',n);
  },
  cancel:resetTurn,
});
const wheel=wheelStep(()=>props.canTurn&&!select.active&&!scan.active,n=>emit('select',n));
function arrow(e,seek){
  if(e.altKey||e.ctrlKey||e.metaKey)return;
  const here=seek?displayed.value:props.position;
  const end=seek?max.value:props.count-1;
  const step=seek?(e.shiftKey?100:1000):1;
  const dest={Home:0,End:end,ArrowUp:here+step,ArrowRight:here+step,
    ArrowDown:here-step,ArrowLeft:here-step,PageUp:here+step*5,PageDown:here-step*5}[e.key];
  if(dest===undefined)return;
  e.stopPropagation();e.preventDefault();
  if(seek)place(dest);
  else if(props.canTurn&&dest!==here)emit('select',dest-here);
}
function accept(e){
  if(draft.value===null)return;
  const x=draft.value.trim().replace('：',':');
  const match=/^(?:(\d+):([0-5]?\d)|([0-9]+))(?:[.,](\d{1,3}))?$/.exec(x);
  const ms=match&&((+match[1]||0)*60+(+match[2]||+match[3]||0))*1000+(Number(match[4]?.padEnd(3,'0'))||0);
  if(!match||ms>props.length){
    if(e.type==='blur'){draft.value=null;error.value=false;return;}
    error.value=true; e.target.select();return;
  }
  error.value=false;draft.value=null;place(ms);e.target.blur();
}
function abortEdit(e){draft.value=null;error.value=false;e.target.blur();}
const center=pointerDrag({capture:false});
function clear(){center.cancel('change');scan.cancel('change');select.cancel('change');draft.value=null;error.value=false;}
watch(()=>[props.source,props.count],clear);
watch(()=>props.enabled,ok=>{if(!ok)scan.cancel('disabled');});
watch(()=>props.canTurn,ok=>{if(!ok)select.cancel('disabled');});
onBeforeUnmount(clear);
</script>
<template>
  <div class="lv-platter" :class="{quiet, turning:turns!==0, seeking:seeking!==null}" :style="{'--turn':(turns/12)+'turn'}">
    <button class="lv-label" type="button" :title="label" :aria-label="label" :aria-busy="r.recordLoading"
            :disabled="!playable" @pointerdown="center.down" @click="r.toggleRecord()">
      <span class="disc-print" :class="{playing:r.listening}">
        <LibraryCover :item="item" :key="item.id"/>
      </span>
      <i><Icon :name="r.recordLoading?'clock':r.listening?'pause':'play'" :size="26"/></i>
    </button>
    <div v-if="canTurn" class="dial-control lv-rim" role="slider" tabindex="0" :aria-label="t('旋转外缘选曲')"
         aria-valuemin="1" :aria-valuemax="count" :aria-valuenow="position+1" :aria-valuetext="item.title"
         @pointerdown="select.down" @wheel="wheel" @keydown="arrow($event,false)">
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle class="rim-finish" cx="50" cy="50" r="46.4" stroke-width="6.8"/>
        <circle class="ticks" cx="50" cy="50" r="46.4" stroke-width="2.4" pathLength="120" stroke-dasharray=".18 .82"/>
        <circle class="ticks major" cx="50" cy="50" r="46.4" stroke-width="3.4" pathLength="12" stroke-dasharray=".044 .956"/>
        <circle class="hit" cx="50" cy="50" r="46.5" stroke-width="7"><title>{{t('旋转外缘选曲')}}</title></circle>
      </svg>
    </div>
    <div class="dial-control lv-seek-ring" role="slider" :tabindex="playable?0:-1" :aria-label="t('拖动内环定位试听')"
         :aria-disabled="!playable" aria-valuemin="0" :aria-valuemax="max" :aria-valuenow="displayed" :aria-valuetext="clock(displayed)+' / '+duration"
         @pointerdown="scan.down" @keydown="arrow($event,true)">
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle class="cut" cx="50" cy="50" r="39" stroke-width="7.8"/>
        <circle class="bed" cx="50" cy="50" r="39" stroke-width="1.05"/>
        <circle class="played" cx="50" cy="50" r="39" pathLength="1" :stroke-dasharray="ratio+' 1'" transform="rotate(-90 50 50)" stroke-width="1.16"/>
        <circle class="cue" :cx="point.x" :cy="point.y" r="1.6" stroke-width=".54"/>
        <circle class="hit" cx="50" cy="50" r="39" stroke-width="7.9"><title>{{t('拖动内环定位试听')}}</title></circle>
      </svg>
    </div>
    <div class="dial-readout" :class="{invalid:error}" @pointerdown.stop>
      <input :aria-label="t('试听位置，分秒或秒数')" :title="t('试听位置，分秒或秒数')" :aria-invalid="error"
             type="text" inputmode="decimal" autocomplete="off" maxlength="14" :disabled="!playable"
             :value="draft??clock(displayed)" @focus="$event.target.select()" @input="draft=$event.target.value;error=false"
             @blur="accept" @keydown.enter.stop.prevent="accept" @keydown.esc.stop.prevent="abortEdit">
      <span>/ {{duration}}</span>
      <span v-if="error" role="alert">{{t('请输入有效时间')}}</span>
    </div>
    <span class="dial-hint" v-if="seeking!==null">{{clock(displayed)}}.{{String(displayed%1000).padStart(3,'0')}}</span>
  </div>
</template>
<style scoped>
.lv-platter{position:absolute;top:50%;left:71%;translate:-50% -50%;width:min(35cqw,65cqh);aspect-ratio:1;
  isolation:isolate;border-radius:50%;background:var(--lib-grain);box-shadow:0 6px 25px var(--shade),0 0 0 1px var(--frost);user-select:none;}
.lv-platter .lv-label{position:absolute;inset:15%;height:70%;width:70%;border-radius:50%;isolation:isolate;overflow:hidden;
  background:var(--print);border:2px solid var(--lib-cream);cursor:pointer;touch-action:manipulation;}
.disc-print{position:absolute;inset:0;overflow:hidden;border-radius:inherit;pointer-events:none;rotate:var(--turn);}
.lv-label i{position:absolute;inset:0;display:grid;place-items:center;border-radius:inherit;
  background:radial-gradient(transparent 45%,var(--shade));color:var(--rh-white);pointer-events:none;}
.lv-label i svg{width:clamp(32px,4.8cqw,80px);height:auto;aspect-ratio:1;padding:clamp(6px,1.1cqw,24px);border-radius:50%;
  background:color-mix(in srgb,var(--lib-grain) 70%,transparent);border:1px solid var(--frost);box-shadow:0 4px 10px var(--shade);transition:scale var(--dur-2);}
.lv-label:hover i svg{scale:1.08;}
.dial-control,.dial-control svg{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;border-radius:50%;fill:none;}
.dial-control .hit{stroke:transparent;pointer-events:stroke;cursor:grab;touch-action:none;}
.dial-control[aria-disabled=true] .hit{cursor:wait;}
.turning .lv-rim .hit,.seeking .lv-seek-ring .hit{cursor:grabbing;}
.rim-finish{stroke:color-mix(in srgb,var(--lib-grain) 76%,var(--print));}
.ticks{stroke:var(--lib-cream);opacity:.42;transform-origin:center;rotate:var(--turn);}
.ticks.major,.lv-rim:hover .ticks,.turning .ticks{opacity:1;}
.cut{stroke:color-mix(in srgb,var(--print) 38%,var(--lib-grain));}
.bed{stroke:var(--lib-cream);opacity:.32;}
.played{stroke:var(--lib-lemon);stroke-linecap:round;}
.cue{stroke:var(--print);fill:var(--lib-cream);}
.lv-seek-ring:hover .cue,.seeking .cue{r:2.15px;}
.dial-control:focus-visible{outline:2px solid var(--accent);outline-offset:2px;}
.lv-seek-ring:focus-visible{outline-offset:-3.5cqw;}
.dial-hint,.dial-readout{position:absolute;translate:-50% -50%;left:50%;top:68%;white-space:nowrap;display:flex;align-items:center;
  color:var(--rh-white);background:color-mix(in srgb,var(--lib-grain) 83%,transparent);border:1px solid var(--frost);border-radius:var(--r-pill);
  gap:var(--sp-1);font-size:clamp(11px,1.05cqw,18px);font-weight:580;font-variant-numeric:tabular-nums;line-height:1.25;padding:2px 10px;}
.dial-readout input{background:transparent;color:inherit;border:0;padding:0;text-align:center;font:inherit;width:5.2ch;min-height:24px;cursor:text;}
.dial-readout span{opacity:.83;}
.dial-readout:focus-within{outline:2px solid var(--accent);background:var(--lib-grain);}
.dial-readout:focus-within input{width:8ch;}
.dial-readout.invalid span[role=alert]{position:absolute;top:105%;left:50%;translate:-50% 0;background:var(--surface);color:var(--ink);padding:3px 8px;border-radius:var(--r-sm);}
.dial-hint{top:31%;min-height:24px;pointer-events:none;}
@media(prefers-reduced-motion:no-preference){
 .lv-platter:not(.quiet,.turning) .disc-print.playing{animation:press-turn 24s linear infinite;}
 @keyframes press-turn{from{rotate:0deg;}to{rotate:360deg;}}
}
.lv-platter.quiet .lv-label i svg{transition:none;scale:1;}
</style>
