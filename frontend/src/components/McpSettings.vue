<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { t } from '../core/i18n.js';
import { createMcpSettings, MCP_ERRORS, MCP_PROFILES } from '../core/mcpSettings.js';
import { formatMcpConfig } from '../core/mcpClientConfig.js';
import Icon from './Icon.vue';

const api = window.fuBridge?.mcp;
const { state, refresh, changeAccess, dispose } = createMcpSettings(api);
const confirmFull = ref(false);
const format = ref('json');
const reveal = ref(false);
const preview = ref(null);
const copyNotice = ref('');
const status = computed(() => {
  if (!api) return t('仅桌面版支持 MCP');
  if (!state.ready) return state.error ? t('无法确认服务状态') : t('检查服务中…');
  if (!state.enabled) return t('MCP 已关闭');
  if (!state.running) return t('已开启，服务未启动');
  return state.connections ? t('客户端已连接') + ' · ' + state.connections : t('已开启，等待客户端');
});
const active = computed(() => MCP_PROFILES.find(p => p.id === state.profile));
const selection = computed(() => confirmFull.value ? 'full' : state.requested || state.profile);
const snippet = computed(() => {
  if (!state.running || !state.config || confirmFull.value) return '';
  try { return formatMcpConfig(state.config, format.value); }
  catch { return ''; }
});
const guide = computed(() => {
  if (format.value === 'codex') return t('将配置合并到 Codex 的 config.toml，重启客户端。');
  if (format.value === 'vscode') return t('将 servers 下的 fufumidi 合并到 VS Code 的 mcp.json，启动服务。');
  return t('将 mcpServers 下的 fufumidi 合并到客户端配置，重启客户端。');
});

function selectProfile(profile) {
  confirmFull.value = profile === 'full' && state.profile !== 'full';
  if (!confirmFull.value && profile !== state.profile) changeAccess(state.enabled, profile);
}
function authorizeFull() {
  confirmFull.value = false;
  changeAccess(true, 'full', true);
}
function toggleAccess() {
  confirmFull.value = false;
  changeAccess(!state.enabled, state.profile);
}

let noticeTimer;
let copyVersion = 0;
function resetPreview() {
  clearTimeout(noticeTimer);
  copyVersion++;
  reveal.value = false;
  copyNotice.value = '';
}
watch(snippet, resetPreview, { flush: 'sync' });
async function copyConfig() {
  if (!snippet.value) return;
  const version = ++copyVersion;
  clearTimeout(noticeTimer);
  try {
    await navigator.clipboard.writeText(snippet.value);
    if (version !== copyVersion) return;
    copyNotice.value = '已复制到剪贴板';
    noticeTimer = setTimeout(() => { copyNotice.value = ''; }, 3000);
  } catch {
    if (version !== copyVersion) return;
    reveal.value = true;
    copyNotice.value = '请手动复制选中的配置。';
    await nextTick();
    preview.value?.focus();
    preview.value?.select();
  }
}

let poll;
onMounted(() => {
  if (!api) return;
  refresh();
  poll = setInterval(() => { if (!document.hidden) refresh(); }, 4000);
});
onBeforeUnmount(() => {
  clearInterval(poll);
  resetPreview();
  dispose();
});
</script>

<template>
  <section class="mcp" data-guide="mcp-settings" data-mcp-sensitive :aria-label="t('MCP 客户端')">
    <header class="row">
      <div class="grow">
        <strong class="service" role="status">
          <span class="dot" :class="{ live: state.running && !state.error }"></span>{{ status }}
        </strong>
        <p>{{ t('外部 AI 访问权限') }} · {{ state.ready ? t(active.name) : '—' }}</p>
      </div>
      <button type="button" class="btn sm" data-guide="mcp-refresh"
              :disabled="!api || state.saving || state.checking" @click="refresh(true)">
        <Icon name="refresh" :size="15" />{{ t('刷新状态') }}
      </button>
      <button type="button" class="btn sm" :class="{ primary: !state.enabled }" data-guide="mcp-access"
              :disabled="state.saving || (!state.enabled && (!state.ready || confirmFull))" @click="toggleAccess">
        {{ state.enabled ? t('关闭并断开') : t('开启 MCP') }}
      </button>
    </header>
    <div v-if="state.error || (state.config && !snippet && !confirmFull) || (state.enabled && !state.running)" class="row issue">
      <span v-if="state.error || (state.config && !snippet && !confirmFull)" class="grow" role="alert">
        {{ t(MCP_ERRORS[state.error] || MCP_ERRORS.INVALID_CONFIG) }}
      </span>
      <button v-if="state.ready && state.enabled && !state.running" type="button" class="btn sm" data-guide="mcp-retry"
              :disabled="state.saving" @click="changeAccess(true, state.profile)">{{ t('重试启动') }}</button>
    </div>

    <fieldset :disabled="!state.ready || state.saving" :aria-busy="state.saving">
      <legend>{{ t('访问范围') }}</legend>
      <div class="profiles">
        <label v-for="item in MCP_PROFILES" :key="item.id" class="scope" :class="{ chosen: selection === item.id }">
          <input type="radio" name="mcp-profile" :value="item.id"
                 :checked="selection === item.id" @change="selectProfile(item.id)" />
          <span><b>{{ t(item.name) }}</b><small>{{ t(item.detail) }}</small></span>
        </label>
      </div>
    </fieldset>
    <div v-if="confirmFull" class="grant" role="group" :aria-label="t('完整控制')">
      <p id="mcp-grant-info" role="alert">
        {{ t('已连接的 AI 可以直接编辑、保存和运行任务，无需逐项确认。授权在重启后仍然有效。') }}
      </p>
      <div class="row">
        <button type="button" class="btn sm primary" data-guide="mcp-confirm-full" aria-describedby="mcp-grant-info"
                :disabled="state.saving" @click="authorizeFull">{{ t('确认授权并开启完整控制') }}</button>
        <button type="button" class="btn sm" @click="confirmFull = false">{{ t('取消') }}</button>
      </div>
    </div>
    <p v-else-if="state.enabled && state.profile === 'full'" class="issue">
      {{ t('已连接的 AI 可以直接编辑、保存和运行任务，无需逐项确认。授权在重启后仍然有效。') }}
    </p>
    <p>{{ t('更改立即生效。关闭或切换权限后，旧配置失效，请重新复制。') }}</p>

    <div v-if="!confirmFull" class="client">
      <div class="row">
        <label class="grow" for="mcp-format">{{ t('客户端配置') }}</label>
        <select id="mcp-format" v-model="format" class="ov-input" data-guide="mcp-format">
          <option value="json">{{ t('通用 JSON') }}</option>
          <option value="codex">Codex · TOML</option>
          <option value="vscode">VS Code · JSON</option>
        </select>
        <button type="button" class="btn sm" :disabled="!snippet" :aria-expanded="reveal"
                data-guide="mcp-preview" @click="reveal = !reveal">
          <Icon name="eye" :size="15" />{{ reveal ? t('隐藏配置') : t('查看配置') }}
        </button>
        <button type="button" class="btn sm primary" :disabled="!snippet" aria-describedby="mcp-privacy"
                data-guide="mcp-copy" @click="copyConfig">
          <Icon name="copy" :size="15" />{{ t('复制配置') }}
        </button>
      </div>
      <p v-if="!state.enabled">{{ t('开启 MCP 后可复制配置。使用时请保持 FuFumidi 运行。') }}</p>
      <p v-else>{{ guide }} {{ t('请保持 FuFumidi 运行。') }}</p>
      <p id="mcp-privacy"><Icon name="lock" :size="13" />{{ t('配置含本机信息，仅交给可信的本地客户端，请勿公开。') }}</p>
      <p role="status" class="notice">{{ copyNotice ? t(copyNotice) : '' }}</p>
      <textarea v-if="reveal && snippet" ref="preview" :value="snippet" readonly spellcheck="false"
                rows="7" :aria-label="t('客户端配置')" data-guide="mcp-snippet" />
    </div>
    <details>
      <summary>{{ t('连接诊断') }}</summary>
      <div class="row">
        <span>{{ t('本地通信') }} · stdio</span>
        <span>{{ t('客户端连接数') }} · {{ state.ready ? state.connections : '—' }}</span>
        <span>{{ t('最近检查') }} · {{ state.checkedAt ? new Date(state.checkedAt).toLocaleTimeString() : '—' }}</span>
      </div>
      <p>{{ t('未连接时，请确认客户端支持 stdio，使用最新配置并重启客户端。') }}</p>
    </details>
  </section>
</template>

<style scoped>
.mcp {
  display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--sp-3);
  padding: var(--sp-1) 0 var(--sp-3); font-size: var(--fs-md);
  line-height: 1.5; overflow-wrap: anywhere;
}
.row, .service { display: flex; align-items: center; flex-wrap: wrap; gap: var(--sp-2); }
.grow { flex: 1 1 130px; }
.service { font-size: var(--fs-lg); }
.dot { width: 8px; height: 8px; border-radius: 50%; background: var(--text2); }
.live { background: var(--success-text); }
.mcp p, .scope small, details .row { display: block; margin: 0; font-size: var(--fs-sm); color: var(--text2); }
.mcp .notice { color: var(--success-text); }
.notice:empty { display: none; }
fieldset { border: 0; padding: 0; margin: 0; min-width: 0; }
legend, summary, .client label { padding: 0; font-weight: 600; }
.profiles { margin-top: var(--sp-2); display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--sp-2); }
.scope {
  display: flex; align-items: center; gap: var(--sp-2); cursor: pointer; padding: var(--sp-2) var(--sp-3);
  border: 1px solid var(--hairline); border-radius: var(--r-md); background: var(--surface-soft);
}
.scope input { flex: none; margin: 0; accent-color: var(--accent); }
.scope.chosen { border-color: var(--accent); background: var(--accent-dim); }
.scope:focus-within { outline: 2px solid var(--accent); outline-offset: 2px; }
.scope b { font-weight: 600; }
fieldset:disabled .scope { cursor: default; }
.mcp .issue, .grant p { color: var(--t-err); }
.client, details { padding-top: var(--sp-3); border-top: 1px solid var(--hairline); }
.client, .grant { display: grid; gap: var(--sp-2); }
.client .ov-input { width: auto; max-width: 100%; }
.client p :deep(svg) { margin-inline-end: var(--sp-1); vertical-align: text-bottom; }
.client textarea {
  width: 100%; resize: vertical; font: var(--fs-sm)/1.5 var(--mono); color: inherit; user-select: text;
  background: var(--surface-soft); border: 1px solid var(--hairline); border-radius: var(--r-md); padding: var(--sp-2);
}
summary { cursor: pointer; }
details .row { display: flex; gap: var(--sp-3); margin: var(--sp-2) 0; }
@container settings (max-width: 520px) {
  .profiles { grid-template-columns: minmax(0, 1fr); }
  .grow { flex-basis: 100%; }
  .mcp .btn { white-space: normal; height: auto; min-height: 32px; }
}
</style>
