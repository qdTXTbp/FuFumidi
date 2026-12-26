<script setup>
import { computed } from 'vue';
import { recital } from '../../core/rhythm/recitals.js';
import { THEMES } from '../../core/rhythm/theme.js';
const props=defineProps({index:Number,spinning:Boolean});
const marker=computed(()=>recital(props.index));
const colors=computed(()=>{
  const tone=THEMES[marker.value.index];
  return {'--tone-left':tone.keys[0].color,'--tone-right':tone.keys[5].color,'--tone-deep':tone.base,'--tone-shade':tone.fade};
});
</script>
<template>
  <span class="rc-disc" :class="{'is-playing':spinning}" :style="colors" aria-hidden="true">
    <span class="rc-vinyl"></span>
    <span class="rc-medallion">
      <svg viewBox="0 0 24 24"><path :d="marker.path"/></svg>
    </span>
  </span>
</template>
<style scoped>
.rc-disc{
  --corner-shape:round;position:relative;display:grid;place-items:center;aspect-ratio:1;isolation:isolate;
  color:var(--tone-left);border-radius:50%;box-shadow:0 4px 18px color-mix(in srgb,var(--rh-dark) 40%,transparent);
  background:conic-gradient(from 33deg,var(--tone-deep),var(--rh-dark) 8%,var(--tone-shade) 22%,var(--tone-left) 27%,var(--tone-deep) 32%,var(--rh-deep) 48%,var(--tone-deep) 58%,var(--rh-dark) 68%,var(--tone-right) 78%,var(--tone-shade) 82%,var(--tone-deep));
}
.rc-disc::before,.rc-disc::after,.rc-vinyl{content:'';position:absolute;inset:0;border-radius:50%;pointer-events:none;}
.rc-disc::before{background:url('../../assets/recital/Metal048A.jpg') center/cover;mix-blend-mode:soft-light;opacity:.52;}
.rc-disc::after{inset:2%;border:1px solid color-mix(in srgb,var(--tone-left) 42%,transparent);outline:1px solid color-mix(in srgb,var(--tone-right) 23%,transparent);outline-offset:3px;}
.rc-vinyl{background:repeating-radial-gradient(circle closest-side,transparent 0,transparent 1.5px,color-mix(in srgb,var(--rh-dark) 47%,transparent) 2px,color-mix(in srgb,var(--rh-dark) 47%,transparent) 3px);}
.rc-medallion{position:relative;width:42%;aspect-ratio:1;display:grid;place-items:center;border-radius:50%;background:linear-gradient(145deg,var(--tone-left),var(--tone-right));color:var(--tone-deep);border:2px solid var(--tone-deep);outline:1px solid var(--tone-left);outline-offset:2px;}
.rc-medallion::before{content:'';position:absolute;inset:7%;border:1px solid currentColor;border-radius:50%;opacity:.56;}
.rc-medallion svg{width:65%;fill:none;stroke:currentColor;stroke-linejoin:round;stroke-linecap:round;stroke-width:1.4;}
.rc-disc.is-playing>.rc-medallion{animation:rc-spin 9s linear infinite;}
@keyframes rc-spin{to{transform:rotate(1turn);}}
@media(prefers-reduced-motion:reduce){.rc-disc.is-playing>.rc-medallion{animation:none;}}
</style>
