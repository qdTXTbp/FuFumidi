<script setup>
import { computed, onMounted, onBeforeUnmount, ref, nextTick } from 'vue';
import { useSettingsStore } from '../stores/settings';
import { updateBlocker } from '../core/updateGuard';
import { t } from '../core/i18n.js';
import Icon from './Icon.vue';

const controls = window.fuBridge?.windowControls;
const settings = useSettingsStore();
const sheet = ref(), cancelButton = ref();
const request = ref(null), remember = ref(false), warning = ref(''), error = ref(''), busy = ref(false);
const warningText = computed(() => {
  if (warning.value === 'UNSAVED') return t('有未保存的修改。退出会丢失这些修改，建议先返回保存。');
  if (warning.value === 'RECORDING') return t('录制尚未结束。退出会中断录制。');
  if (warning.value === 'CHECK_FAILED') return t('无法确认工程是否已保存。请先返回检查。');
  return request.value?.tray ? t('仍有任务在进行。退出会中断任务，最小化到托盘可让任务继续。') : t('仍有任务在进行。退出会中断任务。');
});
const reason = () => request.value?.blocked ? 'UNSAVED' : updateBlocker() || (request.value?.tasks ? 'WORK_ACTIVE' : '');
let off;

async function respond(action) {
  const current = request.value;
  if (!current || busy.value) return;
  error.value = '';
  if (action === 'quit' && !warning.value) {
    warning.value = reason();
    if (warning.value) {
      await nextTick();
      cancelButton.value?.focus();
      return;
    }
  }
  const persist = action!=='cancel' && current.mode==='ask' && remember.value && !(warning.value && action==='tray');
  busy.value = true;
  try {
    const result = await controls.answerClose({
      id:current.id, action, remember:persist, confirmed:!!warning.value,
    });
    if (request.value!==current) return;
    if (!result?.ok && result?.code!=='stale') {
      if (result?.code==='confirm') {
        current.tasks=true;
        warning.value=reason();
        if (!sheet.value.open) {
          sheet.value.showModal();
          await controls.answerClose({id:current.id,action:'shown',visible:true});
        }
        await nextTick();
        cancelButton.value?.focus();
      } else if (result?.code==='no-tray') {
        current.tray = false;
        remember.value = false;
        warning.value = '';
      } else error.value = t('设置保存失败，请重试。');
      return;
    }
    if (persist && result?.ok) settings.setLocal({ window_close_action:action });
    request.value = null;
    sheet.value?.close();
  } catch {
    error.value = t('窗口操作失败，请重试。');
  } finally { busy.value = false; }
}

async function open(message) {
  if (!message || !Number.isInteger(message.id)) return;
  request.value = message;
  busy.value = false;
  remember.value = false;
  error.value = '';
  warning.value = message.mode==='quit' ? reason() : '';
  if (message.mode==='quit' && !warning.value) { await respond('quit'); return; }
  await nextTick();
  if (request.value?.id!==message.id || !sheet.value) return;
  try {
    if (!sheet.value.open) sheet.value.showModal();
    cancelButton.value?.focus();
    const result=await controls.answerClose({ id:message.id, action:'shown', visible:true });
    if (result?.code==='stale' && request.value?.id===message.id) {
      request.value = null;
      sheet.value?.close();
    }
  } catch {
    // A native fallback is provided by the main process if the UI cannot open.
    request.value=null;
    sheet.value?.close();
  }
}

function stopHotkeys(e) {
  if (!sheet.value?.open || e.isComposing) return;
  // Keep editing shortcuts, rhythm inputs and Escape handlers behind this modal.
  e.stopImmediatePropagation();
  if (e.key==='Escape' && e.type==='keydown') {
    e.preventDefault();
    if (!e.repeat) void respond('cancel');
  }
}
onMounted(() => {
  if (!controls?.onCloseRequest || !controls.answerClose) return;
  off=controls.onCloseRequest(open);
  window.addEventListener('keydown',stopHotkeys,true);
  window.addEventListener('keyup',stopHotkeys,true);
});
onBeforeUnmount(() => {
  off?.();
  window.removeEventListener('keydown',stopHotkeys,true);
  window.removeEventListener('keyup',stopHotkeys,true);
  if (request.value) void respond('cancel');
});
</script>

<template>
  <dialog ref="sheet" class="close-sheet" data-window-close aria-labelledby="close-title"
          aria-describedby="close-explain" @cancel.prevent="respond('cancel')">
    <section v-if="request" :aria-busy="busy">
      <header>
        <h2 id="close-title">{{ warning ? t('确认退出应用？') : t('关闭主窗口时要怎么做？') }}</h2>
        <button class="icon-btn" :aria-label="t('关闭')" :disabled="busy" @click="respond('cancel')"><Icon name="close" :size="16" /></button>
      </header>
      <p id="close-explain" :class="{ warning: !!warning }">
        {{ warning ? warningText : request.tray ? t('最小化后音乐继续播放，双击托盘图标可恢复窗口。') : t('系统托盘不可用，可以取消或退出应用。') }}
      </p>
      <div v-if="!warning && request.mode==='ask'" class="close-preference">
        <label><input v-model="remember" type="checkbox" :disabled="busy" data-close-remember />{{ t('记住我的选择') }}</label>
        <small>{{ t('可在「设置 → 功能」中更改。') }}</small>
      </div>
      <p v-if="error" role="alert" class="warning">{{ error }}</p>
      <footer>
        <button ref="cancelButton" class="btn ghost" type="button" data-close-action="cancel"
          :disabled="busy" @click="respond('cancel')">{{ t('取消') }}</button>
        <button class="btn" type="button" data-close-action="quit" :disabled="busy" @click="respond('quit')">
          {{ warning ? t('仍要退出') : t('退出应用') }}
        </button>
        <button v-if="request.tray" type="button" class="btn primary" data-close-action="tray"
          :disabled="busy" @click="respond('tray')">
          <Icon name="toTray" :size="16" />{{ t('最小化到托盘') }}
        </button>
      </footer>
    </section>
  </dialog>
</template>

<style scoped>
.close-sheet {
  margin:auto; padding:0; width:min(448px, calc(100vw - 32px)); max-height:calc(100vh - 32px);
  color:var(--ink); background:var(--canvas); border:1px solid var(--hairline);
  border-radius:var(--r-lg); box-shadow:0 20px 62px rgb(0 0 0 / 22%); -webkit-app-region:no-drag;
}
.close-sheet::backdrop { background:rgb(9 15 28 / 36%); }
section { display:grid; gap:var(--sp-3); padding:var(--sp-5); }
header, footer, .close-preference, label { display:flex; align-items:center; gap:var(--sp-2); }
header { justify-content:space-between; }
h2, p { margin:0; }
h2 { font-size:var(--fs-lg); font-weight:650; line-height:1.45; }
p, small { color:var(--text2); line-height:1.6; }
p { font-size:var(--fs-sm); }
.close-preference { flex-wrap:wrap; justify-content:space-between; background:var(--surface);
  border:1px solid var(--hairline); border-radius:var(--r-md); padding:var(--sp-2) var(--sp-3); }
label { cursor:pointer; font-weight:500; min-height:28px; }
input { accent-color:var(--accent); width:16px; height:16px; margin:0; }
small { font-size:var(--fs-xs); }
.warning { color:var(--ink); border-inline-start:3px solid var(--accent); padding-inline-start:var(--sp-3); }
footer { flex-wrap:wrap; justify-content:flex-end; margin-top:var(--sp-1); }
footer button { min-height:34px; }
footer button:first-child { margin-inline-end:auto; }
@media (max-width:440px) { section { padding:var(--sp-3); } }
</style>
