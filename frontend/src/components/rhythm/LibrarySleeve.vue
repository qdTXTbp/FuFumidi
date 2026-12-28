<script setup>
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { paintSleeve, sleeveColors } from '../../core/rhythm/library-art.js';

const props = defineProps({
  scene:{type:String,required:true}, identity:{type:String,default:''}, wide:Boolean, small:Boolean
});
const el = ref(null);
let resize, visibility, frame, last = '', visible = false;
function draw() {
  if (!visible || !el.value) return;
  const cv = el.value, w = cv.clientWidth, h = cv.clientHeight;
  if (!w || !h) return;
  const pixels = Math.min(props.small ? 256 : props.wide ? 1920 : 1280, Math.ceil(w * Math.max(window.devicePixelRatio || 1,1.35)));
  const height = props.wide ? Math.ceil(pixels * h / w) : pixels;
  const signature = [pixels,height,props.scene,props.identity].join(':');
  if (last === signature) return;
  cv.width = pixels;
  cv.height = height;
  paintSleeve(cv.getContext('2d'),pixels,height,props.scene,props.identity);
  last = signature;
}
function schedule() {
  cancelAnimationFrame(frame);
  if (visible) frame = requestAnimationFrame(draw);
}
onMounted(()=>{
  if (props.wide) { visible = true; draw(); }
  visibility = new IntersectionObserver(([e])=>{
    visible = e.isIntersecting;
    if (visible) draw();
  }, {rootMargin:'120px'});
  visibility.observe(el.value);
  resize = new ResizeObserver(schedule);
  resize.observe(el.value);
});
onBeforeUnmount(()=>{
  visibility?.disconnect(); resize?.disconnect(); cancelAnimationFrame(frame);
});
watch(()=>[props.scene,props.identity,props.small,props.wide],schedule);
</script>
<template>
  <canvas ref="el" class="lv-art" :style="{backgroundColor:sleeveColors(scene)[0]}" width="8" height="8" aria-hidden="true"/>
</template>
<style scoped>
.lv-art{display:block;position:absolute;inset:0;width:100%;height:100%;object-fit:cover;pointer-events:none;}
</style>
