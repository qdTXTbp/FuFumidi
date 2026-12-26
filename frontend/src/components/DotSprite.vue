<script setup>
import { ref, onMounted, onBeforeUnmount, onActivated, onDeactivated, watch } from 'vue';
import { DOT_ATLAS, dotFrame } from '../core/dot-motion.js';

const props = defineProps({
  action: { type:String, default:'idle' },
  direction: { type:Number, default:null },
  quiet: Boolean,
});
const el = ref(null);
const position = ref('0 0');
const sheet = 'url("' + DOT_ATLAS + '")';
const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
let timer, observer, motionObserver, epoch, visible=false, active=true;

function tick() {
  clearTimeout(timer);
  if (!active || !visible || document.hidden) return;
  const reduce = props.quiet || media?.matches || document.documentElement.classList.contains('reduce-motion');
  const {row,col,delay}=dotFrame(props.action,performance.now()-epoch,{direction:props.direction,reduce});
  position.value=(col*100/7)+'% '+(row*10)+'%';
  if(delay) timer=setTimeout(tick,delay+1);
}
function restart() { epoch=performance.now();tick(); }
watch(()=>[props.action,props.direction,props.quiet],restart);
onMounted(()=>{
  visible=true;
  if (typeof IntersectionObserver==='function') {
    observer=new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;tick();});
    observer.observe(el.value);
  }
  motionObserver=new MutationObserver(tick);
  motionObserver.observe(document.documentElement,{attributes:true,attributeFilter:['class']});
  media?.addEventListener('change',tick);
  document.addEventListener('visibilitychange',tick);
  restart();
});
onActivated(()=>{active=true;restart();});
onDeactivated(()=>{active=false;clearTimeout(timer);});
onBeforeUnmount(()=>{
  active=false;
  clearTimeout(timer);
  observer?.disconnect();
  motionObserver?.disconnect();
  media?.removeEventListener('change',tick);
  document.removeEventListener('visibilitychange',tick);
});
</script>

<template>
  <span ref="el" class="dot-sprite" :data-dot="action" aria-hidden="true" :style="{backgroundImage:sheet,backgroundPosition:position}" />
</template>

<style scoped>
.dot-sprite {
  display:inline-block; flex:none; aspect-ratio:192/208; height:var(--dot-size, 84px);
  width:auto; vertical-align:middle; background-repeat:no-repeat; background-size:800% 1100%;
  pointer-events:none; user-select:none; transition:none!important;
}
</style>
