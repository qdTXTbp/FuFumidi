<script setup>
import { t } from '../core/i18n.js';
import { noteName } from '../core/util.js';
defineProps({ changes: { type:Array, required:true } });
function describe(n) {
  return n ? noteName(n.midi) + ' · ' + n.start + '–' + n.end + ' · ' + n.vel : t('删除');
}
</script>
<template>
  <section class="batch-diff">
    <b aria-live="polite">{{ t('将更改的音符') }} · {{ changes.length }}</b>
    <span v-if="changes.length">{{ t('音高 · 起止 tick · 力度（最多显示 6 项）') }}</span>
    <div v-for="(change,i) in changes.slice(0,6)" :key="i">
      {{ describe(change.before) }} → <strong>{{ describe(change.after) }}</strong>
    </div>
  </section>
</template>
<style scoped>
.batch-diff { display:grid; gap:var(--sp-1); font-size:var(--fs-sm); color:var(--text2); font-variant-numeric:tabular-nums; max-height:28vh; overflow:auto; }
.batch-diff strong { color:var(--text); }
</style>
