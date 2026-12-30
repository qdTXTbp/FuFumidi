<script setup>
import { t } from '../core/i18n.js';
import { stoneScene, selectStoneScene } from '../stores/stoneScene.js';
</script>

<template>
  <select data-stone-scene class="select-input" :aria-label="t('石阶场景')" :value="stoneScene" @change="selectStoneScene($event.target.value)">
    <option value="classic">{{ t('经典石阶') }}</option>
    <option value="court">{{ t('云上回廊') }}</option>
  </select>
</template>
