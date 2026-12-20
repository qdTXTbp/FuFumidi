<template>
  <div class="plugin-host-mask" @click.self="$emit('close')">
    <div ref="cardEl" class="plugin-host-card" role="dialog" aria-modal="true" :aria-label="plugin?.name || '插件'">
      <div class="plugin-host-head">
        <b>{{ plugin?.name || '插件' }}</b>
        <span v-if="plugin?.version">v{{ plugin.version }}</span>
        <button class="icon-btn" :title="t('关闭')" :aria-label="t('关闭')" @click="$emit('close')"><Icon name="close" :size="14" /></button>
      </div>
      <div v-if="loading" class="plugin-host-state">{{ t('正在加载插件界面…') }}</div>
      <div v-else-if="error" class="plugin-host-state err">{{ error }}</div>
      <iframe
        v-else
        ref="frameEl"
        class="plugin-host-frame"
        sandbox="allow-scripts allow-forms"
        :srcdoc="srcdoc"
        :title="plugin?.name || '插件'"
      ></iframe>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import Icon from './Icon.vue';
import { t } from '../core/i18n.js';
import { useAppStore } from '../stores/app';
import { showPluginNotice } from '../core/plugin_ui.js';

const props = defineProps<{ plugin: any }>();
const emit = defineEmits<{ close: [] }>();
const app = useAppStore();
const bridge = (window as any).fuBridge;
const loading = ref(true);
const error = ref('');
const code = ref('');
const frameEl = ref<HTMLIFrameElement | null>(null);
const cardEl = ref<HTMLElement | null>(null);
let removeListener: (() => void) | null = null;
let previouslyFocused: HTMLElement | null = null;

const srcdoc = computed(() => {
  if (!code.value) return '';
  const id = String(props.plugin?.id || '');
  const readyEvent = 'fuplugin:' + id + ':ready';
  const safeCode = code.value.replace(/<\/script/gi, '<\\/script');
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;padding:0;background:transparent;color:var(--ink,#0c0d10);font:13px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif}
    *{box-sizing:border-box}
  </style><style>
    /* 旧版插件（akc/其它浅色 UI）在应用深色面板里的兼容主题 */
    body { color: #e6edf7; background: transparent; } /* ui-tokens-allow: isolated plugin iframe theme */
    .akc-root { color: #e6edf7 !important; } /* ui-tokens-allow: isolated plugin iframe theme */
    .akc-drop { background: rgba(255,255,255,.045) !important; border-color: rgba(255,255,255,.18) !important; color: #e6edf7 !important; } /* ui-tokens-allow: isolated plugin iframe theme */
    .akc-drop:hover { background: rgba(79,148,224,.10) !important; border-color: #4f94e0 !important; } /* ui-tokens-allow: isolated plugin iframe theme */
    .akc-main { color: #f2f6fc !important; } /* ui-tokens-allow: isolated plugin iframe theme */
    .akc-sub, .akc-note { color: #9aa8ba !important; } /* ui-tokens-allow: isolated plugin iframe theme */
    .akc-key { background: rgba(255,255,255,.05) !important; }
    .akc-keybadge { color: #e6edf7 !important; } /* ui-tokens-allow: isolated plugin iframe theme */
    .akc-meter { background: rgba(255,255,255,.10) !important; }
    .akc-lbl { color: #9aa8ba !important; } /* ui-tokens-allow: isolated plugin iframe theme */
    .akc-chip { background: rgba(255,255,255,.06) !important; border-color: rgba(255,255,255,.16) !important; color: #dfe8f5 !important; } /* ui-tokens-allow: isolated plugin iframe theme */
    .akc-chip.on { background: #2f6fb8 !important; border-color: #2f6fb8 !important; color: #fff !important; } /* ui-tokens-allow: isolated plugin iframe theme */
    .akc-btn { background: #2f6fb8 !important; color: #fff !important; } /* ui-tokens-allow: isolated plugin iframe theme */
    .akc-btn.ghost { background: rgba(255,255,255,.05) !important; color: #dfe8f5 !important; border-color: rgba(255,255,255,.16) !important; } /* ui-tokens-allow: isolated plugin iframe theme */
    .akc-log { background: rgba(0,0,0,.20) !important; color: #9aa8ba !important; } /* ui-tokens-allow: isolated plugin iframe theme */
    .akc-log b { color: #e6edf7 !important; } /* ui-tokens-allow: isolated plugin iframe theme */
    .akc-err { color: #ff9f9f !important; } /* ui-tokens-allow: isolated plugin iframe theme */
  </style></head><body>
  <div id="plugin-panel"></div>
  <script>
  (function(){
    var pending = new Map(); var seq = 0;
    function rpc(method, payload) {
      return new Promise(function(resolve, reject) {
        var rid = ++seq;
        pending.set(rid, { resolve: resolve, reject: reject });
        parent.postMessage({ type: 'fufumidi-plugin-rpc', id: rid, method: method, payload: payload }, '*');
      });
    }
    window.toast = function(text, type) {
      parent.postMessage({ type: 'fufumidi-plugin-notice', text: String(text || ''), kind: String(type || 'info') }, '*');
    };
    window.fuBridge = {
      pickFile: function(o) { return rpc('pickFile', o || {}); },
      plugins: { invoke: function(id, cmd, payload) { return rpc('invoke', { id: id, cmd: cmd, payload: payload }); } }
    };
    window.addEventListener('message', function(ev) {
      if (ev.source !== parent) return;
      var d = ev.data || {};
      if (d.type === 'fufumidi-plugin-event') {
        window.dispatchEvent(new CustomEvent(d.name, { detail: d.payload }));
        return;
      }
      if (d.type !== 'fufumidi-plugin-rpc-reply') return;
      var p = pending.get(d.id); if (!p) return;
      pending.delete(d.id);
      if (d.ok) p.resolve(d.result); else p.reject(new Error(d.error || 'plugin rpc failed'));
    });
    window.addEventListener('load', function() {
      setTimeout(function() { window.dispatchEvent(new CustomEvent(${JSON.stringify(readyEvent)})); }, 120);
    });
    // 弹窗打开时把 Esc 交回宿主（iframe 是独立文档，父窗口收不到它里面的按键）。
    window.addEventListener('keydown', function(ev) {
      if (ev.key === 'Escape') parent.postMessage({ type: 'fufumidi-plugin-escape' }, '*');
    }, true);
  })();
  <\/script>
  <script>${safeCode}<\/script>
  </body></html>`;
});

function onMessage(ev: MessageEvent) {
  const frame = frameEl.value && frameEl.value.contentWindow;
  if (!frame || ev.source !== frame) return;
  const d = ev.data || {};
  if (d && d.type === 'fufumidi-plugin-escape') { emit('close'); return; }
  if (d.type === 'fufumidi-plugin-notice') {
    showPluginNotice(app, props.plugin.id, { text: d.text, type: d.kind });
    return;
  }
  if (d.type !== 'fufumidi-plugin-rpc') return;
  const reply = (ok: boolean, result?: any, err?: string) => {
    try { frame.postMessage({ type: 'fufumidi-plugin-rpc-reply', id: d.id, ok: ok, result: result, error: err }, '*'); } catch (e) {}
  };
  (async () => {
    try {
      if (d.method === 'invoke') {
        const p = d.payload || {};
        const ownId = String(props.plugin?.id || '');
        const requestedId = p.id == null || p.id === '' ? ownId : String(p.id);
        if (!ownId || requestedId !== ownId) { reply(false, null, '插件界面不能调用其他插件的命令'); return; }
        const r = await bridge.plugins.invoke(ownId, p.cmd, p.payload);
        reply(true, r);
      } else if (d.method === 'pickFile') {
        const p = await bridge.pickFile(d.payload || {});
        reply(true, p || null);
      } else {
        reply(false, null, '不支持的插件接口：' + d.method);
      }
    } catch (e: any) {
      reply(false, null, String((e && e.message) || e));
    }
  })();
}

function focusableItems(): HTMLElement[] {
  const card = cardEl.value;
  if (!card) return [];
  return Array.from(card.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), iframe'));
}
function onDialogKeydown(ev: KeyboardEvent) {
  if (ev.key === 'Escape') {
    ev.preventDefault();
    ev.stopPropagation();
    emit('close');
    return;
  }
  if (ev.key !== 'Tab') return;
  const items = focusableItems();
  if (!items.length) return;
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement as HTMLElement | null;
  if (!active || !cardEl.value?.contains(active)) {
    ev.preventDefault();
    (ev.shiftKey ? last : first).focus();
  } else if (ev.shiftKey && active === first) {
    ev.preventDefault();
    last.focus();
  } else if (!ev.shiftKey && active === last) {
    ev.preventDefault();
    first.focus();
  }
}

onMounted(async () => {
  previouslyFocused = document.activeElement as HTMLElement | null;
  window.addEventListener('message', onMessage);
  window.addEventListener('keydown', onDialogKeydown, true);
  const offUi = bridge.plugins.onUi?.((event: any) => {
    const id = props.plugin.id;
    if (!id || event?.id !== id || event.name === '__toast') return;
    // Worker messages retain the original channel for older preload clients.
    const name = event.eventName ?? event.name;
    if (typeof name !== 'string' || !name || name === 'ready') return;
    frameEl.value?.contentWindow?.postMessage({
      type: 'fufumidi-plugin-event', name: 'fuplugin:' + id + ':' + name, payload: event.payload,
    }, '*');
  });
  removeListener = () => {
    window.removeEventListener('message', onMessage);
    offUi?.();
  };
  try {
    const r = await bridge.plugins.getUi(props.plugin.id);
    if (!r || !r.ok || !r.code) error.value = (r && r.error) || t('插件没有可用的界面');
    else code.value = r.code;
  } catch (e: any) { error.value = String((e && e.message) || e); }
  finally {
    loading.value = false;
    await nextTick();
    cardEl.value?.querySelector<HTMLElement>('.plugin-host-head .icon-btn')?.focus();
  }
});
onBeforeUnmount(() => {
  if (removeListener) removeListener();
  window.removeEventListener('keydown', onDialogKeydown, true);
  if (previouslyFocused && previouslyFocused.isConnected) {
    try { previouslyFocused.focus(); } catch (e) { /* 焦点目标已被移除 */ }
  }
});
</script>

<style scoped>
.plugin-host-mask { position: fixed; inset: 0; z-index: 180; display: flex; align-items: center; justify-content: center; padding: 24px; background: rgba(4, 10, 18, .55); backdrop-filter: blur(8px); }
.plugin-host-card { width: min(860px, 94vw); max-height: 88vh; display: flex; flex-direction: column; border: 1px solid var(--hairline); border-radius: var(--r-lg); background: var(--canvas); box-shadow: var(--shadow-lg); overflow: hidden; }
.plugin-host-head { display: flex; align-items: center; gap: var(--sp-2); padding: 12px 14px; border-bottom: 1px solid var(--hairline); flex: none; }
.plugin-host-head b { font-size: var(--fs-lg); color: var(--ink); }
.plugin-host-head span { font-size: var(--fs-xs); color: var(--text3); }
.plugin-host-head .icon-btn { margin-left: auto; }
.plugin-host-state { padding: 40px 24px; text-align: center; color: var(--text3); }
.plugin-host-state.err { color: var(--error); }
.plugin-host-frame { width: 100%; height: min(620px, 72vh); border: 0; background: transparent; display: block; }
</style>
