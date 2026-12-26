<script setup>
// Zilux2 式「顶部通栏」：沉浸模式下顶栏被收起，鼠标靠近窗口上沿时玻璃通知栏从顶部滑下来，
// 露出品牌字标 + 自定义窗口按钮（拖动 / 最小化 / 最大化 / 关闭仍可用）。
// 平时不显示，只在 active（app.ui.immersive）且 Electron 窗口控制桥可用时响应。
import { computed, ref, watch, onMounted, onBeforeUnmount } from 'vue';
import WindowControls from './WindowControls.vue';
import { windowState } from '../core/windowChrome.js';

const props = defineProps({ active: Boolean });
const supported = computed(() => windowState.supported);
const open = ref(false);
let hideTimer = 0;

function clearHide() {
  if (hideTimer) { clearTimeout(hideTimer); hideTimer = 0; }
}
function scheduleHide() {
  if (hideTimer) return;
  hideTimer = setTimeout(() => { hideTimer = 0; if (open.value) open.value = false; }, 220);
}
function onMove(e) {
  if (!props.active || !supported.value) {
    if (open.value) open.value = false;
    return;
  }
  const y = Number(e && e.clientY);
  if (!Number.isFinite(y)) return;
  if (y <= 14) { clearHide(); open.value = true; return; }
  if (!open.value) return;
  if (y > 68) scheduleHide();
  else clearHide();
}
function hide() {
  clearHide();
  open.value = false;
}
watch(() => props.active, (v) => { if (!v) hide(); });

onMounted(() => {
  window.addEventListener('mousemove', onMove, { passive: true });
  window.addEventListener('mouseleave', hide);
  window.addEventListener('blur', hide);
});
onBeforeUnmount(() => {
  hide();
  window.removeEventListener('mousemove', onMove);
  window.removeEventListener('mouseleave', hide);
  window.removeEventListener('blur', hide);
});
</script>

<template>
  <div
    v-if="supported"
    class="window-peekbar"
    :class="{ 'is-open': open }"
    :aria-hidden="open ? 'false' : 'true'"
    :inert="!open"
    data-titlebar-peek
  >
    <div class="window-peekbar-brand">
      <span class="topbar-brand-name">FuFumidi</span>
    </div>
    <WindowControls />
  </div>
</template>
