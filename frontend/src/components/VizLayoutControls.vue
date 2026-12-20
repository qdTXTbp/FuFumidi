<script setup>
import { computed } from 'vue';
import { useVizBgStore } from '../stores/vizbg';
import { t } from '../core/i18n.js';
import { visualLayout, panelIds } from '../core/viz/dashboard.js';
defineProps({ dashboard: Boolean, disabled: Boolean });
const store = useVizBgStore();
const layout = store.layout;
const count = computed(() => panelIds.filter(id => layout[id]).length);
const name = computed(() => ['C','C♯','D','D♯','E','F','F♯','G','G♯','A','A♯','B'][layout.center % 12]
  + (Math.floor(layout.center / 12) - 1));
</script>
<template>
  <fieldset class="viz-layout" :disabled="disabled" :aria-label="t('画面布局')">
    <template v-if="dashboard">
      <label v-for="id in panelIds" :key="id">
        <input type="checkbox" v-model="layout[id]" :disabled="layout[id] && count === 1" />
        {{ id === 'spectrum' ? t('频谱瀑布') : id === 'scope' ? t('波形示波器') : t('实时和弦') }}
      </label>
    </template>
    <label>{{ t('键盘占比') }} <input type="range" min="10" max="25" step="1" v-model.number="layout.keyboard" /> {{ layout.keyboard }}%</label>
    <label><input type="checkbox" v-model="layout.pedal" />{{ t('显示踏板延音') }}</label>
    <label><input type="checkbox" v-model="layout.lock" />{{ t('锁定音域中心') }}</label>
    <label v-if="layout.lock" :title="t('放大瀑布流后可见音域变化')">
      {{ t('中心音') }} <input type="range" min="21" max="108" v-model.number="layout.center" /> {{ name }}
    </label>
    <button class="btn sm ghost" @click="Object.assign(layout, visualLayout())">{{ t('重置布局') }}</button>
    <small class="muted">{{ t('布局同步到预览和视频导出') }}</small>
  </fieldset>
</template>
<style scoped>
.viz-layout { display: flex; align-items: center; flex-wrap: wrap; gap: var(--sp-3); padding: var(--sp-2) 0; border: 0; min-width: 0; font-size: var(--fs-sm); }
label { display: inline-flex; gap: var(--sp-1); align-items: center; }
input[type=range] { width: 94px; }
</style>
