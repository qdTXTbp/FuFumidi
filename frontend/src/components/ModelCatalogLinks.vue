<script setup>
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import { t } from '../core/i18n.js';
import Icon from './Icon.vue';

const props = defineProps({ group: { type: String, required: true } });
const router = useRouter();
const links = computed(() => {
  if (props.group === 'audio') return [
    { id: 'separate', label: t('人声分离') },
    { id: 'other', label: t('修复 · 去噪') },
  ];
  if (props.group === 'omr' || props.group === 'transcribe') {
    return [{ id: props.group, label: t('模型管理') }];
  }
  return [];
});
function open(id) {
  if (!links.value.some(link => link.id === id)) return;
  // Push a new entry without carrying source filenames or engine choices
  // into the model catalog. The app's Back button restores the cached view.
  return router.push({ path: '/resources', query: { tab: 'model', m: id } });
}
</script>

<template>
  <div class="model-catalog-links">
    <slot />
    <button v-for="link in links" :key="link.id" class="btn sm ghost" type="button"
      :data-model-link="link.id" @click="open(link.id)">
      <Icon name="model" :size="13" />{{ link.label }}
    </button>
  </div>
</template>

<style scoped>
.model-catalog-links {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--sp-1);
  min-width: 0;
}
.model-catalog-links > button:first-of-type { margin-inline-start: auto; }
.model-catalog-links > button { max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
</style>
