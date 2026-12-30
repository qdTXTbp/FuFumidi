<script setup>
import { ref, computed } from 'vue';
import WaveRegion from './WaveRegion.vue';
import Icon from './Icon.vue';
import { t } from '../core/i18n.js';
import { takeClock as clock } from '../core/cover_takes.js';

const props=defineProps({wave:Object,disabled:Boolean});
const emit=defineEmits(['seek','range']);
const preview=ref(null);
const current=computed(()=>preview.value?.seek ?? props.wave.position);
const bounds=computed(()=>preview.value?.range || props.wave.range);
function setBoundary(side) {
  const at=current.value;
  const region=bounds.value;
  const start=side==='start'?at:region?.start||0;
  const end=side==='end'?at:region?.end||props.wave.duration;
  if (end-start>=.1-1e-8) emit('range',{start,end});
}
</script>
<template>
  <div class="dialogue-wave">
    <div class="signal">
      <svg :viewBox="'0 0 '+wave.columns+' 100'" preserveAspectRatio="none" aria-hidden="true">
        <path :d="wave.path" stroke="currentColor" stroke-width="1.2" fill="none"/>
      </svg>
      <WaveRegion :duration="wave.duration" :selection="wave.range" :position="wave.position" :disabled="disabled" compact
        @preview="preview=$event" @seek="emit('seek',$event)" @range="emit('range',$event)"/>
    </div>
    <div class="line">
      <span>{{bounds ? clock(bounds.start)+' – '+clock(bounds.end) : clock(current)}}</span>
      <button class="btn sm ghost" :disabled="disabled||(bounds?.end??wave.duration)-current<.1-1e-8"
        :title="t('设置起点')" :aria-label="t('设置起点')" @click="setBoundary('start')">A</button>
      <button class="btn sm ghost" :disabled="disabled||current-(bounds?.start||0)<.1-1e-8"
        :title="t('设置终点')" :aria-label="t('设置终点')" @click="setBoundary('end')">B</button>
      <button class="btn sm ghost" :disabled="disabled||!wave.range"
        :title="t('清除选区')" :aria-label="t('清除选区')" @click="emit('range',null)">
        <Icon name="close" :size="12"/>
      </button>
    </div>
  </div>
</template>
<style scoped>
.dialogue-wave{min-width:0;display:grid;gap:2px}
.signal{position:relative;height:62px;background:var(--surface-soft);border:1px solid var(--hairline);border-radius:var(--r-sm);overflow:hidden}
.signal>svg{width:100%;height:46px;margin-top:12px;color:var(--accent);pointer-events:none}
.line{display:flex;align-items:center;gap:var(--sp-1);font-size:var(--fs-xs);color:var(--text2);font-variant-numeric:tabular-nums}
.line>span{margin-right:auto}
.line button{min-width:22px;height:22px;min-height:22px;padding:2px 5px}
</style>
