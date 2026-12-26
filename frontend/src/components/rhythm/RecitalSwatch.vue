<script setup>
import { ref, onMounted, onBeforeUnmount, watch } from 'vue';
import { drawSwatch } from '../../core/rhythm/stage-art.js';
const props=defineProps({theme:{type:Object,required:true},lazy:Boolean});
const canvas=ref(null);
let observer;
function render(){
  const c=canvas.value?.getContext('2d');
  if(!c)return;
  c.setTransform(2,0,0,2,0,0);
  drawSwatch(c,206,104,props.theme);
}
onMounted(()=>{
  if(!props.lazy||typeof IntersectionObserver!=='function'){render();return;}
  observer=new IntersectionObserver(entries=>{
    if(entries.some(x=>x.isIntersecting)){
      observer.disconnect();render();
    }
  },{rootMargin:'150px'});
  observer.observe(canvas.value);
});
onBeforeUnmount(()=>observer?.disconnect());
watch(()=>props.theme,render,{deep:true,flush:'post'});
</script>
<template>
  <canvas ref="canvas" width="412" height="208" class="rc-swatch" aria-hidden="true"/>
</template>
<style scoped>
.rc-swatch{display:block;width:100%;aspect-ratio:206/104;object-fit:cover;}
</style>
