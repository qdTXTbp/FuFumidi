<script setup>
import { t } from '../../core/i18n.js';
defineProps({ count:{type:Number,required:true} });
</script>
<template>
  <span class="lv-stars" role="img" :title="t('难度')+' '+count+'/15'" :aria-label="t('难度')+' '+count+'/15'">
    <svg viewBox="0 0 270 20" aria-hidden="true">
      <g v-for="n in 15" :key="n" :transform="'translate('+((n-1)*18+9)+' 10)'">
        <template v-if="n<=count">
          <path d="M-5.3-6.3L.7-4.3L6.2-8Q8-8.5 7.7-6.8L5.8-.5L8 4.4Q8.6 6.3 6.6 6.1L.7 4.5L-4.1 8.5Q-6.4 9.7-6.1 7L-5.3 1L-7.9-4.3Q-8.3-7-5.3-6.3Z" />
          <path class="lv-glint" d="M-5-5L1-3L6-6L1 0Q-3 0-5-5Z"/>
        </template>
        <path v-else d="M0-4L4 0L0 4L-4 0Z" class="lv-dim"/>
      </g>
    </svg>
  </span>
</template>
<style scoped>
.lv-stars{display:inline-flex;width:clamp(105px,14cqw,230px);max-width:100%;vertical-align:middle;line-height:1;}
.lv-stars svg{width:100%;height:auto;overflow:visible;}
.lv-stars path{fill:var(--lib-lemon);stroke:var(--lib-clay);stroke-width:1.3;stroke-linejoin:round;}
.lv-stars .lv-glint{fill:var(--lib-cream);opacity:.53;stroke:none;}
.lv-stars .lv-dim{fill:currentColor;opacity:.34;stroke:none;}
</style>
