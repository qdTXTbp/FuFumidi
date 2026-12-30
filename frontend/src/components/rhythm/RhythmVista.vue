<script setup>
import { surfaceSize } from '../../core/rhythm/surface-scale.js';
import { ref, watch, onMounted, onBeforeUnmount, onActivated } from 'vue';
import { vista } from '../../core/rhythm/art.js';
const props=defineProps({ scene:String, map:Boolean });
const el=ref(null);
let size;
function draw(){
  const c=el.value;if(!c||c.clientWidth<1||c.clientHeight<1)return;
  const d=Math.min(devicePixelRatio||1,2);
  const {w,h}=surfaceSize(c.clientWidth,c.clientHeight,d);
  c.width=w;c.height=h;
  vista(c.getContext('2d'),c.width,c.height,props.scene,props.map);
}
onMounted(()=>{size=new ResizeObserver(draw);size.observe(el.value);draw();});
onActivated(draw);
onBeforeUnmount(()=>size?.disconnect());
watch(()=>[props.scene,props.map],draw);
</script>
<template><canvas class="rh-art" aria-hidden="true" ref="el"></canvas></template>
<style scoped>.rh-art{display:block;width:100%;height:100%;position:absolute;inset:0;pointer-events:none}</style>
