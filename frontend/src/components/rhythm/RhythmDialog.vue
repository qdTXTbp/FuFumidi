<script setup>
import { onMounted, onBeforeUnmount, ref } from 'vue';
import { t } from '../../core/i18n.js';
import Icon from '../Icon.vue';
const props=defineProps({title:String,wide:Boolean,locked:Boolean});
const box=ref(null);
const closing=ref(false);
const emit=defineEmits(['close']);
let closeTimer=0;
// 退场：先挂 .is-closing 播一次弹退动画（190ms 后再真正卸载）。
// 原生 <dialog>.close() 是瞬时的，不留这一段的话每个对话框关闭都会硬切。
function close(){
  if (closing.value||props.locked) return;
  closing.value = true;
  clearTimeout(closeTimer);
  closeTimer = setTimeout(() => emit('close'), 190);
}
onMounted(()=>box.value?.showModal());
onBeforeUnmount(()=>{ clearTimeout(closeTimer); box.value?.close(); });
</script>
<template>
  <Teleport to="body">
    <dialog ref="box" :aria-label="title" class="rh-dialog rh-scope" :class="{wide, 'is-closing': closing}" @cancel.prevent="close" @click.self="close">
      <div class="rh-dialog-content">
        <div class="rh-row"><h2>{{title}}</h2><button class="rh-btn icon text rh-push" @click="close" :disabled="locked" :aria-label="t('关闭')"><Icon name="close"/></button></div>
        <slot/>
      </div>
    </dialog>
  </Teleport>
</template>
