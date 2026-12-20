<script setup>
import { onMounted, onBeforeUnmount, ref } from 'vue';
import { t } from '../../core/i18n.js';
import Icon from '../Icon.vue';
defineProps({title:String,wide:Boolean});
const box=ref(null);
defineEmits(['close']);
onMounted(()=>box.value?.showModal());
onBeforeUnmount(()=>box.value?.close());
</script>
<template>
  <Teleport to="body">
    <dialog ref="box" :aria-label="title" class="rh-dialog rh-scope" :class="{wide}" @cancel.prevent="$emit('close')" @click.self="$emit('close')">
      <div class="rh-dialog-content">
        <div class="rh-row"><h2>{{title}}</h2><button class="rh-btn icon text rh-push" @click="$emit('close')" :aria-label="t('关闭')"><Icon name="close"/></button></div>
        <slot/>
      </div>
    </dialog>
  </Teleport>
</template>
