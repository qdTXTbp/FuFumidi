<script setup>
import { useId } from 'vue';
import { RHYTHM_LIBRARY as tone } from '../../core/palette.js';
const id='coin-'+useId();
</script>
<template>
  <svg class="recital-coin" width="1.3em" height="1.3em" viewBox="0 0 64 64" aria-hidden="true">
    <defs>
      <linearGradient :id="id" x1=".27" x2=".65" y1="0" y2="1">
        <stop :stop-color="tone.cream"/>
        <stop offset=".26" :stop-color="tone.blush"/>
        <stop offset=".53" :stop-color="tone.iris"/>
        <stop offset=".8" :stop-color="tone.evening"/>
        <stop offset="1" :stop-color="tone.surf"/>
      </linearGradient>
      <linearGradient :id="id+'-ink'" x1="0" x2=".3" y1="0" y2="1">
        <stop :stop-color="tone.mauve"/>
        <stop offset="1" :stop-color="tone.midnight"/>
      </linearGradient>
    </defs>
    <circle cx="32" cy="32" r="30" :fill="tone.steel" :stroke="tone.iris" stroke-width="2"/>
    <circle cx="31" cy="30.7" r="28.2" :fill="'url(#'+id+')'" :stroke="tone.cream" stroke-width="2"/>
    <circle cx="31" cy="30.7" r="24" :stroke="tone.violet" stroke-width="1.3" opacity=".65" fill="none"/>
    <path d="M8 35A25 25 0 0 1 47 12Q22 18 8 35" :fill="tone.cream" opacity=".56"/>
    <path d="M30 40C25 39 25 29 34 29C47 29 47 46 33 46C21 46 16 34 25 25C31 19 40 13 35 6C20 16 47 56 32 56Q26 56 26 51" fill="none" :stroke="'url(#'+id+'-ink)'" stroke-linecap="round" stroke-linejoin="round" stroke-width="3.2"/>
    <circle cx="27" cy="51" r="3.3" :fill="tone.midnight"/>
    <path d="M13 14Q18 14 18 6Q19 14 25 14Q18 15 18 22Q17 15 13 14M42 46Q48 46 48 39Q49 46 55 46Q48 47 48 53Q47 47 42 46" :fill="tone.cream"/>
  </svg>
</template>
