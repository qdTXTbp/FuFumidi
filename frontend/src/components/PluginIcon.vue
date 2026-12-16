<template>
  <span class="plugin-icon" :style="{ width: size + 'px', height: size + 'px', fontSize: Math.round(size * 0.78) + 'px' }">
    <img v-if="src && !failed" :src="src" alt="" @error="failed = true" @load="failed = false" />
    <span v-else-if="textIcon" class="plugin-icon-emoji">{{ textIcon }}</span>
    <Icon v-else name="extension" :size="Math.round(size * 0.7)" />
  </span>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import Icon from './Icon.vue';

const props = withDefaults(defineProps<{
  icon?: string;
  name?: string;
  base?: string;
  size?: number;
}>(), { icon: '', name: '', base: '', size: 22 });

const failed = ref(false);
watch(() => props.icon, () => { failed.value = false; });

function isImageUrl(raw: string) {
  const s = raw.trim();
  if (/^data:image\/(png|jpe?g|webp|gif|svg\+xml);/i.test(s)) return s;
  if (/^https?:\/\//i.test(s)) return s;
  if (/^\/\//.test(s)) return 'https:' + s;
  return '';
}

const textIcon = computed(() => {
  const raw = String(props.icon || '').trim();
  if (!raw) return '';
  if (isImageUrl(raw)) return '';
  // 插件平台目前把 emoji 放在 icon 字段里（🎹 / 📦 / 🎼）。
  // 只有看起来像文件路径的值才当图片，其余按文本 emoji 渲染。
  if (/[/\\]/.test(raw)) return '';
  if (/\.(png|jpe?g|webp|gif|svg)$/i.test(raw)) return '';
  return raw.length <= 12 ? raw : '';
});

const src = computed(() => {
  const raw = String(props.icon || '').trim();
  if (!raw) return '';
  const direct = isImageUrl(raw);
  if (direct) return direct;
  if (!props.base) return '';
  if (!/[/\\]/.test(raw) && !/\.(png|jpe?g|webp|gif|svg)$/i.test(raw)) return '';
  try {
    const base = new URL(props.base);
    const u = new URL(raw, base.origin + '/');
    return /^https?:$/.test(u.protocol) ? u.href : '';
  } catch (e) {
    return '';
  }
});
</script>

<style scoped>
.plugin-icon { display: inline-flex; align-items: center; justify-content: center; flex: none; overflow: hidden; border-radius: inherit; line-height: 1; }
.plugin-icon img { width: 100%; height: 100%; object-fit: contain; display: block; }
.plugin-icon-emoji { display: block; line-height: 1; text-align: center; }
.plugin-icon :deep(svg) { display: block; }
</style>
