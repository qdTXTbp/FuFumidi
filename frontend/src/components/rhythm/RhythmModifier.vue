<script setup>
import Icon from '../Icon.vue';
defineProps({kind:String,name:String,detail:String,selected:Boolean,alternative:Boolean});
defineEmits(['select']);
import RhythmMedal from './RhythmMedal.vue';
</script>
<template>
  <button :class="['co-card',{alternative}]" :aria-pressed="!!selected" @click="$emit('select')" :data-mod="kind">
    <span class="co-badge" aria-hidden="true"><Icon v-if="selected" name="check"/></span>
    <RhythmMedal :kind="kind"/>
    <span class="co-description"><b>{{name}}</b><span>{{detail}}</span></span>
  </button>
</template>
<style scoped>
.co-card{
  position:relative;display:flex;align-items:center;min-height:5.39em;min-width:0;
  gap:.6em;padding:.6em;color:var(--co-paper);background:color-mix(in srgb,var(--co-slate) 89%,transparent);
  border:0;
  box-shadow:inset 0 0 0 .08em var(--co-slate),inset 0 0 0 .19em color-mix(in srgb,var(--co-snow) 14%,transparent);
  text-align:left;font:inherit;cursor:pointer;transition:background-color .2s,transform .18s;
}
.co-card:hover,.co-card:focus-visible{outline:.13em solid var(--co-paper);outline-offset:.06em;}
.co-card:active{transform:scale(.992);}
.co-card[aria-pressed=true]{
  color:var(--co-ink);background:var(--co-paper);
  box-shadow:inset 0 0 0 .08em var(--co-paper),inset 0 0 0 .18em color-mix(in srgb,var(--co-black) 13%,transparent);
}
.co-badge {display:grid;place-items:center;flex:none;width:1.14em;height:1.14em;border-radius:50%;
  border:.1em solid color-mix(in srgb,var(--co-sky) 38%,transparent);}
.co-badge svg {width:1.23em;height:1.23em;color:var(--co-mint);stroke-width:4.5;}
.alternative .co-badge:before {content:'';height:.12em;width:1em;background-color:color-mix(in srgb,var(--co-sky) 38%,transparent);transform:rotate(-45deg);}
.co-card[aria-pressed=true] .co-badge {border:0;}
.co-description {display:flex;align-items:start;flex-direction:column;gap:.26em;min-width:0;font-size:1em;line-height:1.32;overflow-wrap:anywhere;}
.co-description b {
  font-size:.89em;line-height:1.3;border-radius:var(--r-pill);text-align:center;min-width:5.7em;
  padding:.02em .81em;color:var(--co-yellow);background:color-mix(in srgb,var(--co-ink) 87%,var(--co-sky));
}
@media(max-width:1120px) {
  .co-card{gap:.43em;}
}
</style>
