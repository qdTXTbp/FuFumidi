<script setup>
import { computed } from 'vue';
import { catalog, catalogId } from '../core/transcribe-models.js';
import { t } from '../core/i18n.js';
import { focusMenuButton } from '../core/menu.js';
import Icon from './Icon.vue';

const props = defineProps({
  mode: { type: String, required: true },
  modelValue: { type: String, required: true },
  size: { type: String, default: 'medium' },
  available: { type: Object, required: true },
  progress: { type: Object, required: true },
  entries: { type: Object, required: true },
});
const emit = defineEmits(['update:modelValue', 'download', 'cancel']);
const sourceId = computed(() => catalogId(props.modelValue,props.size));
const selected = computed(() => props.entries[sourceId.value]);
const active = computed(() => props.progress[sourceId.value]);
function ready(id) {
  if (id === 'basic' || id === 'piano_pt') return props.available[id];
  return props.available[catalogId(id, props.size)];
}
const labels = computed(() => ({
  basic:t('独奏'), muscriptor:t('多乐器'), dettato:t('乐器与鼓轨'), yourmt3:t('多轨'), miros:t('多轨'),
  piano_pt:t('含踏板'), piano_onnx:'CPU', aria:'CUDA', transkun:t('分段'), hft:t('轻量'),
}));
</script>

<template>
  <div class="tm-options" data-guide="model-options" role="group" :aria-label="mode==='piano'?t('钢琴模型'):t('通用模型')" @keydown="focusMenuButton">
    <button v-for="[key,name] in catalog[mode]" :key="key" type="button" class="tm-model"
      :aria-pressed="key === modelValue" @click="emit('update:modelValue', key)">
      <b>{{ name }}</b>
      <span>{{ labels[key] }}
        <Icon v-if="ready(key) === false" name="download" :size="13" :title="t('未下载')"/>
        <Icon v-else-if="key === modelValue" name="check" :size="13"/>
      </span>
    </button>
  </div>
  <div v-if="selected?.downloadable && !selected.exists" class="tm-install">
    <span>{{ selected.name }}</span>
    <template v-if="active?.active">
      <progress :value="active.percent || 0" max="100" />{{ active.percent || 0 }}%
      <button class="btn sm" @click="emit('cancel',sourceId)">{{t('取消')}}</button>
    </template>
    <button v-else class="btn sm primary" @click="emit('download',sourceId)">
      <Icon name="download" :size="14"/>{{selected.needsRepair ? t('修复') : t('下载')}}
      <span v-if="selected.downloadBytes">{{Math.ceil(selected.downloadBytes / 1e6)}} MB</span>
    </button>
  </div>
  <div v-if="modelValue === 'dettato'" class="tm-note">{{t('鼓轨需原音 ≥ 40 kHz')}}</div>
</template>

<style scoped>
.tm-options{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(116px,100%),1fr));gap:var(--sp-2)}
.tm-model{font:inherit;cursor:pointer;color:var(--ink);text-align:start;background:var(--canvas);border-radius:var(--r-md);border:1px solid var(--hairline);padding:11px 12px;min-width:0}
.tm-model:enabled:hover{border-color:var(--brand-blue)}
.tm-model:disabled{cursor:not-allowed}
.tm-model:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.tm-model[aria-pressed="true"]{border-color:var(--brand-blue);background:color-mix(in srgb,var(--brand-blue) 11%,var(--surface));color:var(--brand-blue)}
.tm-model b{display:block;overflow-wrap:anywhere;font-size:var(--fs-sm);line-height:1.45}
.tm-model span{display:flex;align-items:center;gap:var(--sp-1);justify-content:space-between;font-size:var(--fs-xs);margin-top:4px;color:var(--steel)}
.tm-model[aria-pressed="true"] span{color:inherit}
.tm-install{display:flex;gap:var(--sp-2);align-items:center;flex-wrap:wrap;border-bottom:1px solid var(--hairline);padding:var(--sp-3) 0;color:var(--steel);font-size:var(--fs-sm)}
.tm-install>span{margin-right:auto;overflow-wrap:anywhere}
.tm-install progress{max-width:35%;accent-color:var(--brand-blue)}
.tm-note{font-size:var(--fs-xs);color:var(--steel);margin-top:var(--sp-2)}
</style>
