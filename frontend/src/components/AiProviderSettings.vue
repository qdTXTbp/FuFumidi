<script setup>
import { computed, ref, watch } from 'vue';
import { t } from '../core/i18n.js';

const props = defineProps({ modelValue: { type:String, default:'' } });
const emit = defineEmits(['update:modelValue']);
const command = ref('');
const route = computed(() => ['@platform','@midi-api'].includes(props.modelValue.trim()) ? props.modelValue.trim() : '');
const result = ref(null), checking = ref(false);
let revision = 0;
watch(() => props.modelValue, value => {
  if (!route.value) command.value = value;
  revision++;
  result.value = null;
  checking.value = false;
}, {immediate:true,flush:'sync'});
function choose(event) {
  emit('update:modelValue',event.target.value || command.value);
}
async function check() {
  const current = ++revision;
  checking.value = true;
  result.value = null;
  try {
    const data = await window.fuBridge.ai.checkConfig(props.modelValue);
    if (current === revision) result.value = data;
  } catch {
    if (current === revision) result.value = {code:'unavailable'};
  } finally {
    if (current === revision) checking.value = false;
  }
}
const feedback = computed(() => {
  const item = result.value;
  if (!item) return '';
  if (item.ready) return [t('格式有效，尚未测试连接或运行程序'),
    item.route === 'command' ? t('自备程序') : item.destination, item.model].filter(Boolean).join(' · ');
  if (item.code === 'not-configured') return t('请设置自备程序或平台');
  if (item.code === 'command') return t('请检查自备程序路径和参数');
  if (item.code === 'endpoint') return t('请检查平台地址、协议及模型设置');
  return t('配置检查失败，请重试');
});
</script>

<template>
  <div class="ai-provider">
    <div class="provider-controls">
      <select class="select-input" :value="route" :aria-label="t('接入方式')" data-guide="ai-route" @change="choose">
        <option value="">{{ t('自备程序或启动环境') }}</option>
        <option value="@platform">{{ t('对话兼容接口') }}</option>
        <option value="@midi-api">{{ t('专用 MIDI 接口') }}</option>
      </select>
      <button type="button" class="btn sm" data-guide="ai-check" :disabled="checking" @click="check">{{ t('检查配置') }}</button>
    </div>
    <input v-if="!route" :value="modelValue" @input="emit('update:modelValue',$event.target.value)"
      class="ov-input mono" :placeholder="t('本地命令（可选）')" :aria-label="t('本地命令（可选）')" data-guide="ai-generate-cmd" />
    <div v-else class="fr-hint">
      <div>{{ route === '@platform' ? 'WAV / MP3 ≤ 12 MiB' : t('每个音频文件上限 64 MiB') }}</div>
      <div>FUFUMIDI_AI_ENDPOINT</div>
      <div>FUFUMIDI_AI_MODEL · {{ route === '@platform' ? t('必填') : t('可选') }}</div>
    </div>
    <div v-if="feedback" role="status" data-guide="ai-config-result" :class="{warn:!result.ready}">{{ feedback }}</div>
  </div>
</template>

<style scoped>
.ai-provider { display:grid; gap:var(--sp-2); width:100%; min-width:0; overflow-wrap:anywhere; font-size:var(--fs-sm); }
.provider-controls { display:flex; align-items:center; flex-wrap:wrap; gap:var(--sp-2); }
select { flex:1 1 auto; }
select, input { min-width:0; max-width:100%; }
</style>
