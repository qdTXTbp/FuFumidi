<script setup>
// 自定义窗口按钮（Zilux2 Frost）：三个圆形玻璃按钮装在胶囊里。
// 最大化 / 还原的图标切换、最大化后胶囊由圆角变方，全部由 html[data-maximized] 驱动（见 window-chrome.css）。
import { computed } from 'vue';
import { t } from '../core/i18n.js';
import { windowState, minimizeWindow, toggleMaximize, closeWindow } from '../core/windowChrome.js';

const supported = computed(() => windowState.supported);
const maxed = computed(() => windowState.maximized);
const maxLabel = computed(() => (maxed.value ? t('还原') : t('最大化')));
</script>

<template>
  <div v-if="supported" class="win-btns" role="group" :aria-label="t('窗口控制')">
    <button class="win-btn win-min" type="button" :title="t('最小化')" :aria-label="t('最小化')" @click="minimizeWindow()">
      <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.2 6h7.6" /></svg>
    </button>
    <button class="win-btn win-max" :class="{ 'is-max': maxed }" type="button" :title="maxLabel" :aria-label="maxLabel" @click="toggleMaximize()">
      <span class="win-ico ico-max" aria-hidden="true">
        <svg viewBox="0 0 12 12"><rect x="2.2" y="2.2" width="7.6" height="7.6" rx="0.8" /></svg>
      </span>
      <span class="win-ico ico-restore" aria-hidden="true">
        <svg viewBox="0 0 12 12"><rect x="1.8" y="3.8" width="6.4" height="6.4" rx="0.8" /><path d="M3.9 1.9h5.5c.4 0 .7.3.7.7v5.5" /></svg>
      </span>
    </button>
    <button class="win-btn win-close" type="button" :title="t('关闭')" :aria-label="t('关闭')" @click="closeWindow()">
      <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.7 2.7l6.6 6.6M9.3 2.7L2.7 9.3" /></svg>
    </button>
  </div>
</template>
