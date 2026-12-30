<script setup>
import { computed } from 'vue';
import { CREATE_TABS } from '../../core/workspace_tabs.js';
import { t } from '../../core/i18n.js';
import Icon from '../Icon.vue';

const props = defineProps({ tab: { type: String, required: true }, detail: String });
const item = computed(() => CREATE_TABS.find(x => x.id === props.tab));
</script>

<template>
  <header class="page-head creation-heading" :data-creation-heading="tab">
    <span aria-hidden="true" class="page-ic"><Icon :name="item.ic" :size="22" /></span>
    <h2 class="page-title">{{ t(item.label) }}</h2>
    <slot name="picker" />
    <span v-if="detail" class="creation-detail" :title="detail">{{ detail }}</span>
    <div v-if="$slots.default" class="creation-controls"><slot /></div>
  </header>
</template>

<style scoped>
.page-head.creation-heading {
  /* The tab indicator moves already. Keep the title and hit targets stationary. */
  animation: none;
  min-width: 0; min-height: 38px; flex: none; margin: 0 0 var(--creation-gap, var(--sp-3));
  gap: var(--sp-2); align-items: center;
}
.creation-heading .page-ic { flex: none; }
.creation-heading .page-title { margin: 0; flex: none; }
.creation-detail {
  min-width: 0; max-width: 55%; margin-left: var(--sp-1); color: var(--steel);
  font-size: var(--fs-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.creation-controls {
  margin-left: auto; min-width: 0; max-width: 100%; display: flex; align-items: center;
  justify-content: flex-end; gap: var(--sp-2); flex-wrap: wrap;
}
@container (max-width: 760px) {
  .creation-detail { display: none; }
  .creation-controls { gap: var(--sp-1); }
}
</style>
