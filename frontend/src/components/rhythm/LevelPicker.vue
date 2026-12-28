<script setup>
import { ref } from 'vue';
import { t } from '../../core/i18n.js';
import Icon from '../Icon.vue';

defineOptions({ inheritAttrs: false });
const emit=defineEmits(['pick']);
const picker=ref(null);
function choose(event) {
  const files=Array.from(event.target.files || []);
  event.target.value='';
  if (files.length) emit('pick',files);
}
</script>
<template>
  <input type="file" multiple hidden ref="picker" accept=".fulevel,.fupart" @change="choose">
  <button type="button" class="rh-btn" v-bind="$attrs" @click="picker.click()">
    <Icon name="import"/>{{ t('导入关卡') }}
  </button>
</template>
