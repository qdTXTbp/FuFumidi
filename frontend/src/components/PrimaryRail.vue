<script setup>
import { warmView } from '../core/view-switch.js';
// Use the original VIEWS order for shortcuts even when inserting a new rail item.
// 调教和翻唱只有工作台一个宿主，旧链接也高亮工作台。
import { computed, ref } from 'vue';
import DotSprite from './DotSprite.vue';
const greet=ref(false);
import Icon from './Icon.vue';
import { useShortcutHints } from '../core/shortcut_hints.js';
const { hint: shortcutHint } = useShortcutHints();
import logoUrl from '../assets/logo.png';
import { useAppStore, viewParentOf, VIEWS } from '../stores/app';
import { t } from '../core/i18n.js';

const app = useAppStore();
const state = app;
const active = computed(() => viewParentOf(state.view));
const items = ['home', 'music', 'rhythm', 'views', 'transcode', 'resources']
  .map(id => VIEWS.find(view => view.id === id));
import { useRouter } from 'vue-router';
const router = useRouter();
function warmRoute(id) {
  const view = router.getRoutes().find(route => route.name === id)?.components?.default;
  // Resolved SFCs are objects. Only unresolved route loaders are functions.
  if (typeof view === 'function' && !view.displayName && !view.props) warmView(view);
}
function go(id) { app.setView(id); }
function openPalette() { state.ui.paletteOpen = true; }
function openAppearance() { state.ui.appearanceOpen = true; }
function openSettings() { state.ui.settingsOpen = true; }
function openGuide() { state.ui.guideOpen = true; }
function toggleSidebar() {
  if (active.value === 'rhythm') state.rhythmSidebarOpen = !state.rhythmSidebarOpen;
  else state.sidebarOpen = !state.sidebarOpen;
}
function togglePlayerbar() { state.playerbarOpen = !state.playerbarOpen; }
</script>

<template>
  <nav class="primary-rail" :aria-label="t('主导航')">
    <button class="rail-logo" :title="t('首页')" :aria-label="t('首页')" @click="go('home')">
      <img :src="logoUrl" alt="FuFumidi" />
    </button>
    <div class="rail-items" v-slide-tabs>
      <button v-for="it in items" :key="it.id" class="rail-item" :class="{ on: active === it.id }"
              :title="shortcutHint(t(it.label), 'view' + (VIEWS.findIndex(v=>v.id===it.id) + 1))" :aria-label="t(it.label)" :aria-current="active === it.id ? 'page' : null" @pointerenter="warmRoute(it.id)" @focus="warmRoute(it.id)" @click="go(it.id)">
        <Icon :name="it.ic" :size="20" />
        <span class="rail-label">{{ t(it.label) }}</span>
      </button>
    </div>
    <div class="rail-spacer"></div>
    <button class="rail-tool rail-dot" type="button" data-guide="dot" aria-haspopup="dialog"
      :title="t('Dot 智能助手')" :aria-label="t('Dot 智能助手')" @click="state.ui.dotOpen=true"
      @pointerenter="greet=true" @focus="greet=true" @pointerleave="greet=false" @blur="greet=false">
      <DotSprite :action="greet?'wave':'idle'" />
    </button>
    <button class="rail-tool" :title="shortcutHint(t('命令面板'), 'palette')" :aria-label="t('命令面板')" @click="openPalette"><Icon name="command" :size="18" /></button>
    <button class="rail-tool" data-guide="topbar-wallpaper" :title="t('外观')" :aria-label="t('外观')" @click="openAppearance"><Icon name="palette" :size="18" /></button>
    <button class="rail-tool" data-guide="topbar-help" :title="shortcutHint(t('帮助'), 'guide')" :aria-label="t('帮助')" @click="openGuide"><Icon name="help" :size="18" /></button>
    <button class="rail-tool" data-guide="topbar-settings" :title="t('设置')" :aria-label="t('设置')" @click="openSettings"><Icon name="gear" :size="18" /></button>
    <button class="rail-tool" data-guide="rail-sidebar" :aria-expanded="active==='rhythm'?state.rhythmSidebarOpen:state.sidebarOpen"  :title="t('侧边栏')" :aria-label="t('侧边栏')" @click="toggleSidebar"><Icon name="panel" :size="18" /></button>
    <button class="rail-tool" data-guide="rail-player" :title="t('播放栏')" :aria-label="t('播放栏')" @click="togglePlayerbar"><Icon name="player" :size="18" /></button>
  </nav>
</template>

<style scoped>
/* 2026-12 重新设计：白玻璃竖排导航 + 墨色药丸激活项（参考站 Navbar 的黑色药丸指示器） */
.primary-rail { grid-area: rail; width: 64px; display: flex; flex-direction: column; align-items: center; gap: var(--sp-1); padding: var(--sp-2) 0; border-right: 1px solid var(--hairline); background-color: color-mix(in srgb, var(--canvas) 86%, transparent); backdrop-filter: var(--glass-blur); position: relative; z-index: 8; }
.rail-logo { width: 40px; height: 40px; padding: 0; border-radius: var(--r-md); overflow: hidden; border: 1px solid var(--hairline); background: var(--surface); flex: none; margin-bottom: var(--sp-2); box-shadow: var(--sh-1); }
.rail-logo img { width: 100%; height: 100%; object-fit: cover; display: block; }
.rail-items { display: flex; flex-direction: column; align-items: center; gap: var(--sp-1); width: 100%; }
.rail-item { position: relative; width: 44px; height: 44px; border-radius: var(--r-md); border: 1px solid transparent; background: transparent; color: var(--stone); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 1px; cursor: pointer; transition: background var(--dur-1), color var(--dur-1), border-color var(--dur-1); }
.rail-item:hover { background: var(--surface); color: var(--ink); }
.rail-item.on { color: var(--on-accent); background: transparent; border-color: transparent; }
.rail-item.on:hover { background: transparent; color: var(--on-accent); }
.rail-item.on::before { display: none; }
.rail-label { font-size: var(--fs-xs); line-height: 1; white-space: nowrap; }
.rail-item.on .rail-label { font-weight: 600; }
.rail-spacer { flex: 1; }
.rail-tool { width: 38px; height: 36px; border-radius: var(--r-md); border: 1px solid transparent; background: transparent; color: var(--stone); display: grid; place-items: center; cursor: pointer; }
.rail-tool:hover { color: var(--ink); background: var(--surface); }
.primary-rail .rail-dot { --dot-size:43px; height:46px; width:44px; flex-shrink:0; padding:0; margin-bottom:var(--sp-1); }
@media (max-width: 900px) { .rail-label { display: none; } }
/* The actual available height also depends on the player, UI scale and font. */
.primary-rail { min-height:0; overflow-y:auto; scrollbar-width:none; }
.rail-items, .rail-tool { flex-shrink:0; }
@media (max-height: 780px) {
  .primary-rail, .rail-items { gap:2px; }
  .primary-rail { padding-block:4px; }
  .rail-item { height:41px; }
  .rail-logo, .primary-rail .rail-dot { margin-bottom:0; }
}
</style>
