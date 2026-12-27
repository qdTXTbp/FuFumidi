<script setup>
import { useId } from 'vue';
import { RHYTHM_SETTINGS } from '../../core/palette.js';
defineProps({kind:{type:String,required:true}});
const medal='co-medal-'+useId();
const ink=Object.fromEntries(Object.entries(RHYTHM_SETTINGS).map(([k,v])=>['--co-'+k,v]));
</script>
<template>
    <svg class="co-medal" :style="ink" :class="kind" viewBox="0 0 64 64" aria-hidden="true">
      <defs>
        <linearGradient :id="medal" x1="0" x2=".52" y1="0" y2="1">
          <stop stop-color="var(--co-snow)"/>
          <stop offset=".25" stop-color="var(--face)"/>
          <stop offset=".47" stop-color="var(--face)"/>
          <stop offset=".52" stop-color="var(--co-snow)"/>
          <stop offset=".61" stop-color="var(--face)"/>
          <stop offset="1" stop-color="var(--edge)"/>
        </linearGradient>
      </defs>
      <g :fill="'url(#'+medal+')'" stroke="var(--edge)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <g v-if="kind==='easy'||kind==='hard'">
          <circle cx="32" cy="32" r="25.6"/>
          <circle cx="32" cy="32" r="21.2" stroke="var(--edge)" fill="var(--core)"/>
          <circle cx="32" cy="32" r="18" stroke="var(--face)" stroke-width="1.45" stroke-dasharray="1 6" fill="none"/>
          <path :transform="kind==='easy'?'translate(11 11) scale(.655)':''" d="M32 2Q34 2 40 24 62 30 62 32T40 40Q34 62 32 62T24 40Q2 34 2 32T24 24Q30 2 32 2Z"/>
          <path d="m32 13 5 14 14 5-14 5-5 14-5-14-14-5 14-5Z" fill="var(--face)" stroke="none"/>
          <path d="m32 13 5 14 14 5-14 5-5-5Z" stroke="none" fill="var(--co-snow)"/>
        </g>
        <g v-else-if="kind==='noMiss'">
          <path d="M32 8C23 8 18 20 15 5 1 15 11 26 10 34 10 43 18 48 24 49L27 59 32 55 37 59 40 49Q54 45 54 34C53 26 63 15 49 5 46 20 41 8 32 8Z"/>
          <path d="M18 26Q22 33 29 31 27 41 19 37Z M46 26Q42 33 35 31 37 41 45 37Z" fill="var(--core)"/>
          <path d="M29 43 32 38 35 43Z" fill="var(--core)" stroke="none"/>
          <path d="M15 14 45 44M21 15 49 41" stroke="var(--co-ivory)" stroke-width="2" opacity=".62"/>
        </g>
        <g v-else>
          <path d="M5 18C20 7 43 26 59 16V49C38 59 25 38 5 49Z"/>
          <path d="M10 22C28 18 35 42 54 45 32 48 21 28 10 22Z" fill="var(--co-ivory)" stroke="none"/>
          <path d="m18 18 31 22M11 28 30 42" stroke="var(--co-ivory)" stroke-width="1.3"/>
        </g>
      </g>
    </svg>
</template>
<style scoped>
.co-medal{
  --metal:var(--co-yellow);
  --edge:color-mix(in srgb,var(--metal) 62%,var(--co-black));
  --core:color-mix(in srgb,var(--metal) 46%,var(--co-night));
  --face:color-mix(in srgb,var(--metal) 68%,var(--co-snow));
  width:1.97em;height:1.97em;flex:none;filter:drop-shadow(0 .06em .05em color-mix(in srgb,var(--co-night) 32%,transparent));
}
.co-medal.easy{--metal:var(--lib-sky,var(--co-azure));}
.co-medal.noMiss{--metal:var(--lib-rose,var(--t-danger,var(--co-gold)));}
.co-medal.veil{--metal:var(--lib-iris,var(--accent2));}
</style>
