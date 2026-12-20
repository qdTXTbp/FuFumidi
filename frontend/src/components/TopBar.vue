<script setup>
import { ref, onMounted, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Icon from './Icon.vue';
import SongTabs from './SongTabs.vue';
import { navHistory } from '../core/nav_history.js';
import { t } from '../core/i18n.js';

/* P1-14 B3：后退 / 前进（hash 路由自定义历史栈；与浏览器语义一致，但只在应用内导航） */
const route = useRoute();
const router = useRouter();
const canBack = ref(false);
const canForward = ref(false);
function syncNavState() {
  const s = navHistory.snapshot();
  canBack.value = s.canBack;
  canForward.value = s.canForward;
}
function applyNavTarget(target) {
  if (!target) return;
  navHistory.state.applying = true;
  Promise.resolve(router.push(target)).finally(() => {
    navHistory.state.applying = false;
    syncNavState();
  });
}
function goBack() { applyNavTarget(navHistory.back()); }
function goForward() { applyNavTarget(navHistory.forward()); }
onMounted(syncNavState);
watch(() => route.fullPath, syncNavState);
navHistory.onChange(syncNavState);
</script>

<template>
  <header class="topbar" role="navigation" :aria-label="t('主导航')">
    <button class="icon-btn nav-hist" data-guide="nav-back" :disabled="!canBack" :title="t('后退')" :aria-label="t('后退')" @click="goBack">
      <Icon name="back" :size="16" />
    </button>
    <button class="icon-btn nav-hist" data-guide="nav-forward" :disabled="!canForward" :title="t('前进')" :aria-label="t('前进')" @click="goForward">
      <Icon name="forward" :size="16" />
    </button>
    <div id="topbar-tabs-slot" class="topbar-tabs-slot"><SongTabs /></div>
    <div class="topbar-spacer"></div>
  </header>
</template>
