<script setup>
import { computed, ref, onMounted, onBeforeUnmount, watch, nextTick } from 'vue';

const props = defineProps({
  items: { type: Array, required: true },
  rowHeight: { type: Number, required: true },
  pinned: String,
  resetKey: String,
  selectRange: Function,
});
const viewport = ref(null);
const top = ref(0);
const height = ref(480);
const focused = ref(null);
const windowed = computed(() => props.items.length > 160);
const positions = computed(() => new Map(props.items.map((item, i) => [item.id, i])));
const rows = computed(() => {
  const count = props.items.length;
  const h = props.rowHeight;
  const start = windowed.value ? Math.max(0, Math.min(count - 1, Math.floor(top.value / h)) - 6) : 0;
  const end = windowed.value ? Math.min(count, start + Math.ceil(height.value / h) + 14) : count;
  const indices = Array.from({ length: end - start }, (_, i) => start + i);
  // 滚动时保留拖拽源及键盘焦点所在行。
  if (windowed.value) {
    const pin = id => {
      if (!id) return;
      const i = positions.value.get(id) ?? -1;
      if (i >= 0 && !indices.includes(i)) indices.push(i);
    };
    pin(props.pinned);
    pin(focused.value);
    indices.sort((a, b) => a - b);
  }
  return indices.map(index => ({
    index, item: props.items[index],
    style: windowed.value ? { position: 'absolute', top: index * h + 'px', left: 0, right: 0,
      height: h + 'px', boxSizing: 'border-box', margin: 0 } : undefined,
  }));
});
function sync() {
  if (!viewport.value) return;
  top.value = viewport.value.scrollTop;
  height.value = viewport.value.clientHeight;
}
let observer;
onMounted(() => {
  observer = new ResizeObserver(sync);
  observer.observe(viewport.value);
  sync();
});
onBeforeUnmount(() => observer?.disconnect());
watch(() => props.resetKey, () => { if (viewport.value) viewport.value.scrollTop = 0; sync(); });
watch(() => props.items.length, () => nextTick(sync));
function remember(e) {
  const index = e.target.closest('[data-song-index]')?.dataset.songIndex;
  focused.value = props.items[index]?.id;
}
async function move(e) {
  const extend = e.shiftKey && props.selectRange;
  if (e.altKey || (!extend && (!windowed.value || e.ctrlKey || e.metaKey))) return;
  const row = e.target.closest('[data-song-index]');
  if (!row || (e.target !== row && e.target.type !== 'checkbox')) return;
  const current = Number(row.dataset.songIndex);
  const page = Math.max(1, Math.floor(height.value / props.rowHeight) - 1);
  const last = props.items.length - 1;
  const target = { ArrowDown: current + 1, ArrowUp: current - 1, PageDown: current + page,
    PageUp: current - page, Home: 0, End: last }[e.key];
  if (typeof target !== 'number') return;
  e.stopPropagation();
  e.preventDefault();
  const next = Math.max(0, Math.min(last, target));
  // The virtual window captures navigation before row handlers. Delegate
  // range selection using real list members, including off-screen targets.
  if (extend) props.selectRange(e, props.items[next], props.items[current]);
  const y = next * props.rowHeight;
  const root = viewport.value;
  if (y < top.value) root.scrollTop = y;
  else if (y + props.rowHeight > top.value + height.value) root.scrollTop = y + props.rowHeight - height.value;
  sync();
  await nextTick();
  const el = root.querySelector('[data-song-index="' + next + '"]');
  (e.target === row ? el : el?.querySelector('input'))?.focus({ preventScroll: windowed.value });
}
</script>

<template>
  <div ref="viewport" class="song-window" @scroll.passive="sync" @keydown.capture="move"
       @focusin="remember" @focusout="focused = null">
    <div v-if="windowed" aria-hidden="true" :style="{ height: items.length * rowHeight + 'px', flexShrink: 0, pointerEvents: 'none' }"></div>
    <slot v-for="row in rows" :key="row.item.id" v-bind="row" />
    <slot v-if="!items.length" name="empty" />
  </div>
</template>

<style scoped>
.song-window { position: relative; overflow-anchor: none; }
</style>
