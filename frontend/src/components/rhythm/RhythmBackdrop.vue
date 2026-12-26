<script setup>
// One static SVG staff across the whole hall, independent of the active
// performance skin. The diamonds and the paper dots never cover controls.
const waves=Array.from({length:5},(_,i)=>'M-100 '+(475+i*8)+' C240 '+(608+i*11)+' 465 '+(648+i*6)+' 825 '+(535+i*6)+' S1350 '+(431+i*11)+' 1590 '+(522+i*8));
const glints=[[72,510,4],[183,595,9],[327,575,3],[526,621,6],[778,539,3],[1047,479,9],[1131,544,4],[1357,468,5],[1400,616,9]];
const notes=[[91,635,-18],[490,549,-9],[862,574,10],[1258,427,12]];
</script>
<template>
  <div class="rhall" aria-hidden="true">
    <svg viewBox="0 0 1440 720" preserveAspectRatio="none" fill="none">
      <defs>
        <linearGradient id="rhall-glass">
          <stop stop-color="var(--lib-blush)" stop-opacity=".7"/>
          <stop offset=".35" stop-color="var(--lib-lilac)" stop-opacity=".1"/>
          <stop offset=".78" stop-color="var(--lib-cream)" stop-opacity=".6"/>
          <stop offset="1" stop-color="var(--lib-lilac)" stop-opacity=".25"/>
        </linearGradient>
        <path id="rhall-star" fill="currentColor" d="M0-1Q.115-.13.87 0Q.115.13 0 1Q-.115.13-.87 0Q-.115-.13 0-1"/>
        <path id="rhall-pair" stroke="currentColor" stroke-width="1.8" fill="currentColor" d="M1 7V-6L12-9V3C5 1 4 9 10 7Q12 6 12 3V-6L1-3V7C-6 5-7 13-1 11Q1 10 1 7"/>
      </defs>
      <g stroke="url(#rhall-glass)">
        <path v-for="(d,i) in waves" :key="i" :d="d" :stroke-width="i===1?1.7:.75"/>
        <path d="M0 586 Q388 746 814 569 T1530 555" stroke-dasharray="1 7" stroke-width="2" stroke-linecap="round"/>
      </g>
      <use v-for="([x,y,s],i) in glints" :key="'g'+i" href="#rhall-star" :transform="'translate('+x+' '+y+') scale('+s+')'"/>
      <use v-for="([x,y,a],i) in notes" :key="'n'+i" href="#rhall-pair" :transform="'translate('+x+' '+y+') rotate('+a+')'" opacity=".38"/>
    </svg>
  </div>
</template>
<style scoped>
.rhall{position:absolute;inset:0;z-index:-1;pointer-events:none;overflow:hidden;
  background:
    radial-gradient(ellipse at 51% 106%,color-mix(in srgb,var(--lib-lilac) 42%,transparent),transparent 44%),
    radial-gradient(ellipse at 91% 40%,color-mix(in srgb,var(--lib-mauve) 20%,transparent),transparent 47%),
    linear-gradient(174deg,var(--lib-ink) 0%,color-mix(in srgb,var(--lib-ink) 78%,var(--lib-mid)) 24%,var(--lib-mid) 71%,var(--lib-violet) 92%,var(--lib-iris) 104%);}
.rhall::before,.rhall::after{content:"";position:absolute;inset:0;}
.rhall::before{
  background:radial-gradient(ellipse at 4% 101%,var(--lib-blush),transparent 28%),radial-gradient(ellipse at 97% 110%,var(--lib-blush),transparent 30%),
    linear-gradient(transparent 86%,color-mix(in srgb,var(--lib-lilac) 60%,transparent));opacity:.86;}
.rhall::after{background:radial-gradient(circle,var(--lib-cream) 0 .9px,transparent 1.5px) 0 0 / 6px 6px;
  mask-image:linear-gradient(transparent 71%,currentColor);opacity:.16;}
.rhall svg{height:100%;width:100%;display:block;color:var(--lib-petal);opacity:.68;position:relative;}
</style>
