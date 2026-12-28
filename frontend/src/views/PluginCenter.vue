<!--
  插件中心（应用内）—— 数据来自平台 http://platform.fufumidi.de5.net 的
  /api/store/manifest/{channel}，由主进程代取（见 main/plugins.js 的 plugins:catalog）。
  下载与安装走既有的两段式 IPC：installFromPlatform（只下载 + 回报包内清单）→ confirmInstall
  （用户看清包里有什么之后再解压落地、重扫插件、立即可用）。

  ★ 为什么不在应用里用 <webview>/iframe 直接嵌平台页面：
    平台页面会自己发起下载（浏览器行为），装不进应用的插件目录；而插件是本地可信代码，
    必须在解压前把清单摊给用户看。所以这里只取**目录数据**，下载与安装仍走主进程。
-->
<script setup lang="ts">
import { useUpdateGuard, protectWrite } from '../core/updateGuard';
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue';
import Icon from '../components/Icon.vue';
import PluginIcon from '../components/PluginIcon.vue';
import PluginHost from '../components/PluginHost.vue';
import { t } from '../core/i18n.js';
import { useAppStore } from '../stores/app';
import { storeToRefs } from 'pinia';
import { useTasksStore } from '../stores/tasks';
import { usePluginInstallStore } from '../stores/pluginInstall';

const app = useAppStore();
const toast = (m: string, kind?: string) => app.toast(m, kind as any);

const loading = ref(false);
const err = ref('');
const url = ref('');
const plugins = ref<any[]>([]);
const channel = ref<'stable' | 'beta'>('stable');
const stale = ref(false);
const fetchedAt = ref(0);
const query = ref('');
const category = ref('');
const tasks = useTasksStore();
const installer = usePluginInstallStore();
const { busySlug, downloadSlug, installError, confirm } = storeToRefs(installer);
const transfer = computed(() => tasks.running.find(item =>
  item.kind === 'pluginDownload' && item.title === downloadSlug.value));
const percent = computed(() => Math.round((transfer.value?.progress || 0) * 100));
async function cancelDownload() {
  if (!transfer.value) return;
  const result = await tasks.cancel(transfer.value.id);
  if (!result?.ok) toast(t('取消失败：') + (result?.error || ''), 'warn');
}
const storeDetail = ref<any>(null);
const detailFields = [['input', '输入'], ['output', '输出'], ['usage', '使用位置'], ['releaseNotes', '更新说明']];
async function copyLog() {
  try { await navigator.clipboard.writeText(pluginLog.value); } catch (e) { toast(String(e), 'bad'); }
}
const tab = ref<'store' | 'installed'>('store');
const localPlugins = ref<any[]>([]);
const localQuery = ref('');
const localFilter = ref('all');
const available = computed(() => new Map(plugins.value.filter(hasUpdate)
  .map(p => [p.manifest?.id || p.slug, p] as const)));
const installedRows = computed(() => localPlugins.value.map(p => ({
  ...p, upgrade: available.value.get(p.id)?.installedVersion === p.version ? available.value.get(p.id) : null,
})));
const filters = computed(() => [
  { id: 'all', label: '全部', count: installedRows.value.length },
  { id: 'update', label: '可更新', count: installedRows.value.filter(p => p.upgrade).length },
  { id: 'failed', label: '异常插件', count: installedRows.value.filter(p => p.status === 'failed').length },
  { id: 'disabled', label: '已禁用', count: installedRows.value.filter(p => p.status === 'disabled').length },
]);
const visibleLocal = computed(() => {
  const q = localQuery.value.trim().toLocaleLowerCase();
  return installedRows.value.filter(p => (localFilter.value === 'all' ||
    (localFilter.value === 'update' ? !!p.upgrade : p.status === localFilter.value)) &&
    [p.id, p.name, p.description, p.author].some(v => String(v || '').toLocaleLowerCase().includes(q)));
});
const logs = ref<Record<string, string>>({});
const logId = ref('');
const pluginLog = computed(() => logs.value[logId.value] || '');
const uninstallTarget = ref<any>(null);
const uninstallKeepSettings = ref(true);
const uiPlugin = ref<any>(null);
const detailTarget = ref<any>(null);
const bridge = window.fuBridge as any;
const categories = { midi: 'MIDI 处理', batch: '批量操作', note: '分析与检查' } as Record<string, string>;
const categoryKeys = computed(() => [...new Set<string>(plugins.value.map(p => p.category).filter(Boolean))]);
const visiblePlugins = computed(() => {
  const search = query.value.trim().toLocaleLowerCase();
  return plugins.value.filter(p => (!category.value || p.category === category.value) &&
    (!search || [p.name, p.slug, p.summary, p.manifest?.description, p.manifest?.author].some(v => String(v || '').toLocaleLowerCase().includes(search))));
});
let requestId = 0;
let displayedChannel = '';
async function load() {
  const id = ++requestId;
  const requested = channel.value;
  if (displayedChannel !== requested) {
    plugins.value = [];
    category.value = '';
    stale.value = false;
    fetchedAt.value = 0;
  }
  loading.value = true;
  err.value = '';
  try {
    const r = await bridge.plugins.catalog(requested);
    if (id !== requestId) return;
    displayedChannel = requested;
    if (r.ok) {
      url.value = r.url;
      plugins.value = r.plugins;
      stale.value = !!r.stale;
      fetchedAt.value = r.fetchedAt || 0;
    } else { err.value = r.error || t('加载插件中心失败'); }
  } catch (e) {
    if (id === requestId) err.value = String(e);
  } finally {
    if (id === requestId) loading.value = false;
  }
}
function isInstalled(p: any) { return !!p.installedVersion; }
function hasUpdate(p: any) { return !!p.update && p.compatible !== false; }
function failure(r: any, fallback: string) {
  if (r?.code === 'ID_MISMATCH') return t('插件包标识与目录不一致');
  return r?.error || (r?.code === 'BUSY' ? t('有任务正在处理，请稍后重试') : t(fallback));
}
function human(n: number) {
  if (!n) return '—';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}

let mounted = true;
async function download(p?: any) {
  if (operationBusy.value) return;
  busySlug.value = p ? 'download' : 'local';
  downloadSlug.value = p?.slug || '';
  const source = p ? url.value : t('导入本地 ZIP');
  storeDetail.value = null;
  installError.value = '';
  try {
    const r = p ? await bridge.plugins.installFromPlatform(p.slug, p.version, p.manifest?.id || p.slug) : await bridge.plugins.importZip();
    if (!r.ok) {
      if (r.code !== 'CANCELED') toast(failure(r, '下载失败'), 'bad');
      return;
    }
    confirm.value = { ...r, source: r.sourceHost || source };
  } catch (e) { toast(String(e), 'bad'); }
  finally { busySlug.value = ''; downloadSlug.value = ''; }
}
async function doInstall() {
  const c = confirm.value;
  if (!c || c.failed || busySlug.value) return;
  busySlug.value = 'install';
  installError.value = '';
  try {
    const r = await bridge.plugins.confirmInstall(c.token, !!c.existing, !!c.downgrade);
    if (!r.ok) {
      installError.value = failure(r, '安装失败');
      confirm.value = { ...c, failed: true };
      await loadLocal();
      return;
    }
    confirm.value = null;
    toast(r.plugin?.status === 'ready' ? t('已安装') : t('已安装，可以启用插件'), 'ok');
    installer.installed++;
  } catch (e) { installError.value = String(e); }
  finally { busySlug.value = ''; }
}
function cancel() {
  if (busySlug.value === 'install') return;
  const target = confirm.value;
  if (!target) return;
  confirm.value = null;
  void bridge.plugins.cancelInstall(target.token).catch((e: unknown) => toast(String(e), 'bad'));
}
const switching = ref('');
const operationBusy = computed(() => !!(switching.value || busySlug.value || confirm.value));
const runningCommands = ref(new Map<string, string>());
useUpdateGuard(() => operationBusy.value || runningCommands.value.size ? 'PLUGIN_ACTIVE' : null);
let localRequestId = 0;
async function loadLocal(rescan = false) {
  const request = ++localRequestId;
  try {
    const list = rescan ? await bridge.plugins.rescan() : await bridge.plugins.list();
    if (request !== localRequestId || !mounted) return;
    localPlugins.value = list;
    if (detailTarget.value) detailTarget.value = list.find((p: any) => p.id === detailTarget.value.id) || null;
    if (rescan) toast(t('已重新扫描插件目录'), 'ok');
  } catch (e) { if (request === localRequestId && mounted) toast(String(e), 'bad'); }
}
async function togglePlugin(p: any, enabled: boolean, open = false) {
  if (operationBusy.value) return;
  switching.value = p.id;
  let shouldOpen = false;
  try {
    const r = await bridge.plugins.setEnabled(p.id, enabled);
    if (!r?.ok) toast(failure(r, '加载失败'), 'bad');
    else shouldOpen = open;
  } catch (e) { toast(String(e), 'bad'); }
  finally { await loadLocal(); switching.value = ''; }
  if (mounted && shouldOpen) openPlugin(localPlugins.value.find(item => item.id === p.id));
}
async function rescanPlugins() {
  if (!operationBusy.value) await loadLocal(true);
}
function openPlugin(p: any) { if (p?.hasUi && p.status === 'ready') uiPlugin.value = p; }
function statusLabel(p: any) {
  return p.status === 'starting' ? t('启动中') : p.status === 'failed' ? t('加载失败') : p.status === 'ready' ? t('可用') : t('已禁用');
}
async function runCommand(p: any, command: string) {
  if (operationBusy.value || runningCommands.value.has(p.id)) return;
  runningCommands.value.set(p.id, command);
  try {
    const r = await protectWrite<any>(() => bridge.plugins.invoke(p.id, command, {}));
    toast(r?.ok ? t('运行完成') : failure(r, '加载失败'), r?.ok ? 'ok' : 'bad');
  } catch (e) { toast(String(e), 'bad'); }
  finally { runningCommands.value.delete(p.id); }
}
function openDetails(p: any) { detailTarget.value = p; }
function closeDetails() { detailTarget.value = null; }
function sigLabel(sig: any) {
  const st = sig && sig.state;
  if (st === 'valid') return t('验签通过');
  if (st === 'invalid') return t('验签失败');
  if (st === 'unknown') return t('缺少验签公钥');
  return t('未签名');
}
const permissionText: Record<string, string> = {
  'engine': '运行本地 Python 引擎脚本',
  'engine.run': '运行本地 Python 引擎脚本',
  'settings': '读写本插件自己的设置',
  'ui': '向插件窗口发送界面消息和提示',
  'events': '监听并发送应用事件',
  'app': '读取当前曲目的基本信息',
  'commands': '注册可由界面调用的命令',
};
function permissionLabel(name: string) { return t(permissionText[name] || name); }
async function rollback(p: any) {
  if (operationBusy.value || !p.previousVersion) return;
  closeDetails();
  const accepted = await app.confirmDialog({
    title: t('恢复插件版本'), okText: t('确认恢复'),
    msg: p.name + ' · v' + p.version + ' → v' + p.previousVersion + '\n' + t('将同时恢复升级前的插件设置，是否继续？'),
  });
  if (!accepted || !mounted || operationBusy.value) return;
  switching.value = p.id;
  try {
    const result = await bridge.plugins.rollback(p.id, p.previousVersion);
    if (!result.ok) { toast(failure(result, '无法恢复插件版本'), 'bad'); return; }
    toast(t('已恢复插件版本') + ' · v' + result.version, 'ok');
    localFilter.value = 'all';
    void load();
  } catch (e) { toast(String(e), 'bad'); }
  finally { await loadLocal(); switching.value = ''; }
}
function askUninstall(p: any) {
  uninstallTarget.value = p;
  uninstallKeepSettings.value = true;
}
function closeUninstall() { if (!switching.value) uninstallTarget.value = null; }
async function doUninstall() {
  const p = uninstallTarget.value;
  if (!p || operationBusy.value) return;
  switching.value = p.id;
  try {
    const r = await protectWrite<any>(() => bridge.plugins.uninstall(p.id, { keepSettings: uninstallKeepSettings.value }));
    if (!r || !r.ok) { toast(failure(r, '无法删除插件'), 'bad'); return; }
    toast(t('已卸载插件：') + p.name + (r.trashedTo ? t('（文件已移入回收目录）') : ''), 'ok');
    uninstallTarget.value = null;
    void load();
  } catch (e: any) { toast(String((e && e.message) || e), 'bad'); }
  finally { await loadLocal(); switching.value = ''; }
}
function localIcon(p: any) {
  if (p && p.icon) return p.icon;
  const hit = plugins.value.find((x) => x.slug === p.id || (x.manifest && x.manifest.id === p.id));
  return (hit && hit.icon) || '';
}
function openPluginDir() { if (bridge.plugins.openDir) bridge.plugins.openDir(); }

function openDocs() { if (bridge.plugins.openDocs) bridge.plugins.openDocs(); }
/* 插件网（第三方作者的发布入口）：只允许打开平台域名下的相对路径，主进程侧也做了白名单 */
const platformHost = ref('');
async function openPlatform(rel: string) {
  try {
    const r = bridge.plugins.openPlatform ? await bridge.plugins.openPlatform(rel) : null;
    if (!r || !r.ok) toast(t('打开插件网失败'), 'bad');
  } catch (e: any) { toast(String((e && e.message) || e), 'bad'); }
}
async function loadPlatformInfo() {
  try {
    const r = bridge.plugins.platformInfo ? await bridge.plugins.platformInfo() : null;
    if (r && r.ok && r.host) platformHost.value = String(r.host);
  } catch (e) { /* 拿不到就不显示 */ }
}

const modal = ref<HTMLElement | null>(null);
const active = ref(true);
onActivated(() => { active.value = true; });
onDeactivated(() => {
  active.value = false;
  uiPlugin.value = storeDetail.value = detailTarget.value = uninstallTarget.value = null;
});
let previousFocus: HTMLElement | null = null;
const activeModal = computed(() => active.value && (confirm.value || storeDetail.value || detailTarget.value || uninstallTarget.value));
watch(activeModal, async (current, previous) => {
  if (current && !previous) previousFocus = document.activeElement as HTMLElement;
  await nextTick();
  if (previous && !current && active.value && previousFocus?.isConnected) previousFocus.focus();
}, { immediate: true });
// A pending confirmation can already exist when this resource tab mounts.
// Wait for the teleported element itself, including the initial mount.
watch(modal, (dialog) => {
  dialog?.querySelector<HTMLElement>('button:not([disabled])')?.focus();
}, { flush: 'post' });
function modalKeys(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.stopPropagation();
    if (confirm.value) cancel();
    else if (storeDetail.value) storeDetail.value = null;
    else if (detailTarget.value) closeDetails();
    else closeUninstall();
  }
  if (e.key !== 'Tab') return;
  const buttons = Array.from(modal.value?.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled])') || []);
  const target = e.shiftKey ? buttons.at(-1) : buttons[0];
  if (document.activeElement === (e.shiftKey ? buttons[0] : buttons.at(-1))) { e.preventDefault(); target?.focus(); }
}
let offLog: any;
let offState: any;
watch(tab, (v) => { if (v === 'installed') void loadLocal(); else void load(); });
watch(() => installer.installed, () => {
  localFilter.value = 'all';
  localQuery.value = '';
  if (tab.value === 'installed') void loadLocal();
  else tab.value = 'installed';
  void load();
});
onMounted(() => {
  void loadLocal();
  void load();
  offState = bridge.plugins.onState?.(() => void loadLocal());
  offLog = bridge.plugins.onLog?.((item: any) => {
    const id = item?.id || '*';
    if (!logId.value && id !== '*') logId.value = id;
    logs.value[id] = ((logs.value[id] || '') + '\n' + String(item?.line || '')).trim().slice(-8000);
  });
});
onBeforeUnmount(() => { mounted = false; offLog?.(); offState?.(); });
</script>

<template>
  <div class="pc" data-mcp-sensitive>
    <div class="pc-toolbar">
      <div class="pc-tabs" v-slide-tabs="'soft'">
        <button class="pc-tab" :class="{ on: tab === 'store' }" @click="tab = 'store'">
          <Icon name="extension" :size="14" /> {{ t('发现插件') }}
          <span class="pc-tab-count">{{ loading ? '…' : plugins.length }}</span>
        </button>
        <button class="pc-tab" :class="{ on: tab === 'installed' }" @click="tab = 'installed'">
          <Icon name="installed" :size="14" /> {{ t('已安装') }}
          <span class="pc-tab-count">{{ localPlugins.length }}</span>
        </button>
      </div>
      <div class="pc-actions">
        <template v-if="tab === 'store'">
          <select class="pc-ch" :aria-label="t('正式通道')" :value="channel" @change="channel = ($event.target as HTMLSelectElement).value as any; load()">
            <option value="stable">{{ t('正式通道') }}</option>
            <option value="beta">{{ t('测试通道') }}</option>
          </select>
          <button class="btn sm" :disabled="loading" @click="load">
            <Icon name="refresh" :size="13" /> {{ loading ? t('加载中…') : t('刷新') }}
          </button>
        </template>
        <template v-else>
          <button class="btn sm" :disabled="operationBusy" @click="download()"><Icon name="import" :size="13" /> {{ t('导入本地 ZIP') }}</button>
          <details class="pc-more"><summary>{{ t('更多操作') }}</summary>
            <button class="btn sm" @click="openPluginDir">{{ t('打开插件目录') }}</button>
            <button class="btn sm" :disabled="operationBusy" @click="rescanPlugins">{{ t('重新扫描') }}</button>
          </details>
        </template>
      </div>
    </div>

    <div v-if="downloadSlug" class="pc-transfer">
      <Icon name="download" :size="16" />
      <b :title="downloadSlug">{{ downloadSlug }}</b>
      <span role="status">{{ percent ? percent + '%' : t('下载中…') }}</span>
      <progress v-if="percent" :value="percent" max="100" :aria-label="t('插件下载')" />
      <progress v-else :aria-label="t('插件下载')" />
      <button v-if="transfer" class="btn sm" @click="tasks.inspect(transfer.id)">{{ t('任务中心') }}</button>
      <button v-if="transfer" class="btn sm" @click="cancelDownload">{{ t('取消') }}</button>
    </div>

    <template v-if="tab === 'installed'">
      <div class="pc-filter pc-library-filter">
        <div class="pc-pills">
          <button v-for="f in filters" :key="f.id" class="pc-tab" :data-filter="f.id"
            :aria-pressed="localFilter === f.id" :class="{ on: localFilter === f.id }" @click="localFilter = f.id">
            {{ t(f.label) }} <span class="pc-tab-count">{{ f.count }}</span>
          </button>
        </div>
        <input v-model="localQuery" type="search" :placeholder="t('搜索已安装插件')" :aria-label="t('搜索已安装插件')" />
      </div>
      <div v-if="localFilter === 'update'" class="pc-update-source" role="status">
        <span>{{ t(channel === 'stable' ? '正式通道' : '测试通道') }} ·
          {{ loading ? t('加载中…') : err ? t('加载插件中心失败') : stale ? t('正在显示缓存目录') : t('可更新') }}</span>
        <button class="btn sm" :disabled="loading" @click="load">{{ t('刷新') }}</button>
      </div>
      <div v-if="!localPlugins.length" class="pc-note">
        <Icon name="info" :size="15" />
        <div>
          <b>{{ t('插件目录') }}</b>
          <span>{{ t('用户目录/fufumidi/plugins/<插件名>/，内含 plugin.json 与入口脚本；开关立即生效。插件等同本地可信代码。') }}</span>
        </div>
      </div>
      <div v-if="!localPlugins.length" class="pc-empty">
        <div class="pc-empty-ic"><Icon name="box" :size="22" /></div>
        <b>{{ t('还没有安装任何插件') }}</b>
        <p>{{ t('去插件中心挑一个，或把插件文件夹放进插件目录后点「重新扫描」。') }}</p>
        <button class="btn sm" @click="tab = 'store'"><Icon name="extension" :size="13" /> {{ t('去插件中心') }}</button>
      </div>
      <div v-else-if="!visibleLocal.length" class="pc-empty">
        <b>{{ localFilter === 'update' && loading ? t('加载中…') : t('没有匹配的已安装插件') }}</b>
        <button class="btn sm" @click="localFilter = 'all'; localQuery = ''">{{ t('显示全部插件') }}</button>
      </div>
      <div v-else class="pc-inst-list">
        <div v-for="p in visibleLocal" :key="p.id" :data-plugin="p.id" class="pc-inst" :class="{ 'pc-failed': p.status === 'failed' }">
          <div class="pc-inst-ic"><PluginIcon :icon="localIcon(p)" :name="p.name" :size="18" /></div>
          <div class="pc-inst-info">
            <div class="pc-inst-title"><b>{{ p.name }}</b><span class="pc-ver">v{{ p.version }}</span><span v-if="p.builtin" class="pc-badge">{{ t('内置') }}</span><span class="pc-badge" :class="{ on: p.status === 'ready' }">{{ statusLabel(p) }}</span></div>
            <small v-if="p.author">{{ p.author }}</small>
            <small>{{ p.error || p.description || p.id }}</small>
          </div>
          <button v-if="p.upgrade" class="btn sm primary pc-upgrade" :disabled="operationBusy || loading"
            @click="download(p.upgrade)">{{ t('更新') }} · v{{ p.upgrade.version }}</button>
          <button class="btn sm pc-local-details" :disabled="operationBusy" @click.stop="openDetails(p)">{{ t('详情') }}</button>
          <button v-if="p.hasUi && p.status === 'ready'" class="btn sm pc-inst-open" :disabled="operationBusy" @click.stop="openPlugin(p)">{{ t('打开') }}</button>
          <button v-if="p.hasUi && p.status !== 'ready'" class="btn sm" :disabled="operationBusy" @click="togglePlugin(p, true, true)">{{ t('启用并打开') }}</button>
          <label class="pc-switch" :title="p.enabled ? t('点击禁用') : t('点击启用')">
            <input type="checkbox" :checked="p.enabled" :disabled="operationBusy" :aria-label="p.name" @change="togglePlugin(p, ($event.target as HTMLInputElement).checked)" />
            <span></span>
          </label>
        </div>
      </div>
      <section v-if="localPlugins.some(p => logs[p.id] || p.error)" class="pc-log-card">
        <div class="pc-log-head"><b>{{ t('插件日志') }}</b>
          <select class="pc-ch" v-model="logId" :aria-label="t('插件日志')">
            <option value="">{{ t('暂无日志') }}</option>
            <option v-for="p in localPlugins" :key="p.id" :value="p.id">{{ p.name }}</option>
          </select>
          <button class="btn sm" :disabled="!pluginLog" @click="copyLog">{{ t('复制日志') }}</button>
        </div>
        <div class="pc-log">{{ pluginLog || t('暂无日志') }}</div>
      </section>
    </template>

    <template v-else>
      <div class="pc-filter">
        <input v-model="query" :placeholder="t('搜索插件名称、用途或作者')" :aria-label="t('搜索插件名称、用途或作者')" />
        <select v-model="category" class="pc-ch" :aria-label="t('所有类别')">
          <option value="">{{ t('所有类别') }}</option>
          <option v-for="key in categoryKeys" :key="key" :value="key">{{ t(categories[key] || key) }}</option>
        </select>
        <details class="pc-more"><summary>{{ t('更多操作') }}</summary>
          <button class="btn sm" @click="openPlatform('/upload')">{{ t('上传插件 ↗') }}</button>
          <button class="btn sm" @click="openPlatform('/')">{{ t('打开插件网 ↗') }}</button>
          <button class="btn sm" @click="openDocs">{{ t('开发者文档') }}</button>
        </details>
      </div>
      <p v-if="stale" class="pc-note" role="status">{{ t('已离线，显示上次成功刷新的目录') }} · {{ new Date(fetchedAt).toLocaleString() }}</p>
      <div v-if="err" class="pc-alert">
        <Icon name="info" :size="15" />
        <div><b>{{ t('插件中心暂时不可用') }}</b><span>{{ err }}</span><em v-if="url">{{ url }}</em></div>
        <button class="btn sm" @click="load">{{ t('重试') }}</button>
      </div>

      <div v-if="loading && !plugins.length" class="pc-grid">
        <div v-for="i in 4" :key="i" class="pc-card pc-skel"><i></i><i></i><i></i></div>
      </div>
      <div v-else-if="!plugins.length && !err" class="pc-empty">
        <div class="pc-empty-ic"><Icon name="extension" :size="22" /></div>
        <b>{{ t('插件中心目前没有上架的插件') }}</b>
        <p>{{ t('切换测试通道，或稍后刷新重试。') }}</p>
        <button class="btn sm" @click="load"><Icon name="refresh" :size="13" /> {{ t('刷新') }}</button>
      </div>

      <div v-else-if="plugins.length && !visiblePlugins.length" class="pc-empty">{{ t('没有符合条件的插件') }}</div>
      <div v-else class="pc-grid">
        <article v-for="p in visiblePlugins" :key="p.slug" class="pc-card">
          <div class="pc-card-top">
            <div class="pc-ic">
              <PluginIcon :icon="p.icon" :name="p.name" :base="url" :size="22" />
            </div>
            <div class="pc-name">
              <b>{{ p.name || p.slug }}</b>
              <span class="pc-ver">v{{ p.version }}</span>
              <span v-if="isInstalled(p)" class="pc-badge on">{{ hasUpdate(p) ? t('可更新') : t('已安装') }}</span>
            </div>
          </div>
          <p class="pc-sum">{{ p.summary || (p.manifest && p.manifest.description) || t('暂无简介') }}</p>
          <div class="pc-meta">
            <span class="pc-badge" :class="{ on: p.compatible === true }">{{ p.compatible === true ? t('兼容当前版本') : p.compatible === false ? t('与当前版本不兼容') : t('兼容性未声明') }}</span>
            <span v-if="p.category" class="pc-chip">{{ t(categories[p.category] || p.category) }}</span>
            <span v-if="p.size">{{ human(p.size) }}</span>
            <span v-if="p.downloads != null">{{ p.downloads }} {{ t('次下载') }}</span>
          </div>
          <div class="pc-card-foot">
            <span class="pc-author">{{ p.manifest && p.manifest.author ? p.manifest.author : p.slug }}</span>
            <button class="btn sm primary" :disabled="operationBusy" @click="storeDetail = p">{{ t('查看详情') }}</button>
          </div>
        </article>
      </div>
    </template>

    <Teleport to="body">
    <template v-if="active">
    <Transition name="ov">
    <div v-if="storeDetail" class="pc-mask" data-mcp-sensitive @click.self="storeDetail = null">
      <div ref="modal" class="pc-dlg" role="dialog" aria-modal="true" aria-labelledby="pc-store-title" @keydown="modalKeys">
        <div class="pc-dlg-head"><b id="pc-store-title">{{ storeDetail.name || storeDetail.slug }}</b></div>
        <div class="pc-dlg-body">
          <p class="pc-desc">{{ storeDetail.summary || storeDetail.manifest?.description }}</p>
          <div class="pc-kv"><span>{{ t('版本') }}</span><b>{{ storeDetail.version }}</b></div>
          <div v-if="(storeDetail.manifest?.apiVersion ?? storeDetail.apiVersion) != null" class="pc-kv"><span>{{ t('API 版本') }}</span><b>v{{ storeDetail.manifest?.apiVersion ?? storeDetail.apiVersion }}</b></div>
          <div class="pc-kv"><span>{{ t('作者') }}</span><b>{{ storeDetail.manifest?.author || "—" }}</b></div>
          <div v-for="[field, label] in detailFields" :key="field" v-show="storeDetail[field] || storeDetail.manifest?.[field]" class="pc-kv">
            <span>{{ t(label) }}</span><b>{{ storeDetail[field] || storeDetail.manifest?.[field] }}</b>
          </div>
          <p v-if="storeDetail.compatible !== true" class="pc-warn">{{ storeDetail.compatible === false ? t('与当前版本不兼容') : t('兼容性未声明') }}</p>
        </div>
        <div class="pc-dlg-foot">
          <button class="btn sm" @click="storeDetail = null">{{ t('关闭') }}</button>
          <button class="btn sm primary" :disabled="operationBusy || storeDetail.compatible === false" @click="download(storeDetail)">
            {{ busySlug ? t('下载中…') : hasUpdate(storeDetail) ? t('更新') : storeDetail.downgrade ? t('安装较旧版本') : isInstalled(storeDetail) ? t('重新安装') : t('下载并检查') }}
          </button>
        </div>
      </div>
    </div>
    </Transition>
    <Transition name="ov">
    <div v-if="confirm" class="pc-mask" data-mcp-sensitive @click.self="cancel">
      <div ref="modal" class="pc-dlg" role="dialog" aria-modal="true" aria-labelledby="pc-install-title" @keydown="modalKeys">
        <div class="pc-dlg-head">
          <span class="pc-dlg-ic"><Icon name="box" :size="17" /></span>
          <div><b id="pc-install-title">{{ t('确认安装插件') }}</b><small>{{ t('请确认包内清单与来源') }}</small></div>
          <button class="pc-x" :disabled="!!busySlug" @click="cancel" :aria-label="t('关闭')"><Icon name="close" :size="14" /></button>
        </div>
        <div class="pc-dlg-body">
          <div class="pc-kv"><span>{{ t('名称') }}</span><b>{{ confirm.manifest.name }}</b></div>
          <div class="pc-kv"><span>{{ t('版本') }}</span><b>{{ confirm.manifest.version }}</b></div>
          <div class="pc-kv"><span>{{ t('API 版本') }}</span><b>{{ confirm.manifest.apiVersion == null ? t('旧版兼容接口') : 'v' + confirm.manifest.apiVersion }}</b></div>
          <div class="pc-kv"><span>{{ t('作者') }}</span><b>{{ confirm.manifest.author || '—' }}</b></div>
          <div class="pc-kv"><span>{{ t('入口') }}</span><b>{{ confirm.manifest.entry || 'index.js' }}</b></div>
          <div v-if="confirm.existing" class="pc-kv"><span>{{ t('当前版本') }}</span><b>{{ confirm.existing.version }}</b></div>
          <div class="pc-kv pc-source"><span>{{ t('来源') }}</span><b>{{ confirm.source }}</b></div>
          <div v-if="confirm.manifest.permissions && confirm.manifest.permissions.length" class="pc-kv"><span>{{ t('权限') }}</span><b>{{ confirm.manifest.permissions.map(permissionLabel).join(' · ') }}</b></div>
          <p v-if="!confirm.manifest.permissionsDeclared" class="pc-warn">{{ t('未声明权限，宿主按旧版兼容模式允许调用。') }}</p>
          <div class="pc-kv"><span>{{ t('清单签名') }}</span><b>{{ sigLabel(confirm.manifest.signature) }}</b></div>
          <div class="pc-kv"><span>SHA-256</span><b class="pc-hash">{{ confirm.sha256 }}</b></div>
          <p class="pc-desc">{{ confirm.manifest.description || '' }}</p>
          <p v-if="confirm.files.length" class="pc-files">{{ t('包内文件（') }}{{ confirm.files.length }}{{ t(' 个）：') }}{{ confirm.files.slice(0, 12).map((file: any) => file.path).join('、') }}{{ confirm.files.length > 12 ? ' …' : '' }}</p>
          <p v-if="installError" class="pc-warn" role="alert">{{ installError }}</p>
          <p class="pc-warn"><Icon name="warn" :size="14" /> {{ t('插件等同本地可信代码，会在独立 worker 中运行；确认来源可信后再安装。') }}</p>
        </div>
        <div class="pc-dlg-foot">
          <button class="btn sm" :disabled="!!busySlug" @click="cancel">{{ t('取消') }}</button>
          <button class="btn sm primary" :disabled="!!busySlug || confirm.failed" @click="doInstall">{{ busySlug ? t('正在安装…') : confirm.downgrade ? t('安装较旧版本') : confirm.existing ? t('覆盖安装') : t('安装') }}</button>
        </div>
      </div>
    </div>
    </Transition>
    <Transition name="ov">
    <PluginHost v-if="uiPlugin" :plugin="uiPlugin" @close="uiPlugin = null" />
    </Transition>

    <Transition name="ov">
    <div v-if="detailTarget" class="pc-mask" data-mcp-sensitive @click.self="closeDetails">
      <div ref="modal" class="pc-dlg" role="dialog" aria-modal="true" :aria-label="detailTarget.name || detailTarget.id" @keydown="modalKeys">
        <div class="pc-dlg-head">
          <span class="pc-dlg-ic"><Icon name="info" :size="17" /></span>
          <div><b>{{ detailTarget.name }}</b><small>{{ t('插件详情') }}</small></div>
          <button class="pc-x" @click="closeDetails" :aria-label="t('关闭')"><Icon name="close" :size="14" /></button>
        </div>
        <div class="pc-dlg-body">
          <div class="pc-kv"><span>{{ t('版本') }}</span><b>{{ detailTarget.version || '—' }}</b></div>
          <div class="pc-kv"><span>{{ t('作者') }}</span><b>{{ detailTarget.author || '—' }}</b></div>
          <div class="pc-kv"><span>{{ t('状态') }}</span><b>{{ statusLabel(detailTarget) }}</b></div>
          <div class="pc-kv"><span>{{ t('应用版本范围') }}</span><b>{{ detailTarget.appVersionRange || t('兼容性未声明') }}</b></div>
          <div class="pc-kv"><span>{{ t('API 版本') }}</span><b>{{ detailTarget.apiVersion == null ? t('旧版兼容接口') : 'v' + detailTarget.apiVersion }}</b></div>
          <div class="pc-kv"><span>{{ t('上一个可用版本') }}</span><b>{{ detailTarget.previousVersion ? 'v' + detailTarget.previousVersion : t('无') }}</b></div>
          <div class="pc-kv"><span>{{ t('安装来源') }}</span><b>{{ detailTarget.builtin ? t('内置') : detailTarget.receipt?.source === 'platform' ? t('插件平台') : detailTarget.receipt?.source === 'local' ? t('导入本地 ZIP') : t('未记录') }}</b></div>
          <template v-if="detailTarget.receipt">
            <div class="pc-kv"><span>{{ t('清单签名') }}</span><b>{{ sigLabel({ state: detailTarget.receipt.signature }) }}</b></div>
            <div class="pc-kv"><span>SHA-256</span><b class="pc-hash">{{ detailTarget.receipt.sha256 }}</b></div>
            <p class="pc-desc">{{ t('安装时的压缩包摘要和清单签名仅供核对，未重新检查当前文件。') }}</p>
          </template>
          <div class="pc-kv"><span>{{ t('权限') }}</span><b>{{ detailTarget.permissions?.map(permissionLabel).join(' · ') || (detailTarget.permissionsDeclared ? t('无') : t('未声明')) }}</b></div>
          <p v-if="!detailTarget.permissionsDeclared" class="pc-warn">{{ t('未声明权限，宿主按旧版兼容模式允许调用。') }}</p>
          <p v-if="detailTarget.apiVersion == null" class="pc-warn">{{ t('旧版插件未声明 API 版本，按兼容模式加载。') }}</p>
          <div class="pc-kv"><span>{{ t('命令') }}</span><b>{{ (detailTarget.commands && detailTarget.commands.length) ? detailTarget.commands.join(' · ') : t('无') }}</b></div>
          <p v-if="detailTarget.error" class="pc-warn">{{ detailTarget.error }}</p>
          <p class="pc-desc">{{ detailTarget.description || '—' }}</p>
          <p class="pc-warn"><Icon name="info" :size="14" /> {{ detailTarget.hasUi ? t('点击「打开」使用插件界面。') : t('需要当前 MIDI 时，请先打开曲目。') }}</p>
        </div>
        <div class="pc-dlg-foot">
          <button class="btn sm" @click="closeDetails">{{ t('关闭') }}</button>
          <button class="btn sm" @click="openPluginDir">{{ t('打开插件目录') }}</button>
          <button v-if="detailTarget.previousVersion" class="btn sm pc-rollback" :disabled="operationBusy"
            @click="rollback(detailTarget)">{{ t('恢复插件版本') }} · v{{ detailTarget.previousVersion }}</button>
          <button v-if="!detailTarget.builtin" class="btn sm danger" :disabled="operationBusy" @click="askUninstall(detailTarget); closeDetails()">{{ t('卸载') }}</button>
          <template v-if="detailTarget.status === 'ready' && !detailTarget.hasUi">
            <button v-for="command in detailTarget.userCommands" :key="command" class="btn sm"
              :disabled="operationBusy || runningCommands.has(detailTarget.id)"
              :aria-busy="runningCommands.get(detailTarget.id) === command"
              @click="runCommand(detailTarget, command)">{{ t('运行') }} · {{ command }}{{ runningCommands.get(detailTarget.id) === command ? '…' : '' }}</button>
          </template>
          <button v-if="detailTarget.hasUi && detailTarget.status === 'ready'" class="btn sm primary" @click="openPlugin(detailTarget); closeDetails()">{{ t('打开') }}</button>
        </div>
      </div>
    </div>
    </Transition>


    <Transition name="ov">
    <div v-if="uninstallTarget" class="pc-mask" data-mcp-sensitive @click.self="closeUninstall">
      <div ref="modal" class="pc-dlg" role="dialog" aria-modal="true" :aria-label="t('卸载插件')" @keydown="modalKeys">
        <div class="pc-dlg-head">
          <span class="pc-dlg-ic"><Icon name="trash" :size="17" /></span>
          <div><b>{{ t('卸载插件') }}</b><small>{{ t('插件目录会被移动到回收目录，之后可手动清理') }}</small></div>
          <button class="pc-x" :disabled="!!switching" @click="closeUninstall" :aria-label="t('关闭')"><Icon name="close" :size="14" /></button>
        </div>
        <div class="pc-dlg-body">
          <div class="pc-kv"><span>{{ t('名称') }}</span><b>{{ uninstallTarget.name }}</b></div>
          <div class="pc-kv"><span>{{ t('版本') }}</span><b>{{ uninstallTarget.version || '—' }}</b></div>
          <label class="pc-keep"><input type="checkbox" :disabled="!!switching" v-model="uninstallKeepSettings" /> {{ t('保留插件设置') }}</label>
          <p class="pc-warn"><Icon name="warn" :size="14" /> {{ t('卸载会先停止插件；如果文件被占用，会提示原因。') }}</p>
        </div>
        <div class="pc-dlg-foot">
          <button class="btn sm" :disabled="!!switching" @click="closeUninstall">{{ t('取消') }}</button>
          <button class="btn sm danger" :disabled="!!switching" @click="doUninstall">{{ t('卸载') }}</button>
        </div>
      </div>
    </div>
    </Transition>
    </template>
    </Teleport>
  </div>
</template>

<style scoped>
.pc-filter { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); }
.pc-filter input { flex: 1 1 16rem; min-width: 0; padding: 8px 10px; color: var(--text); background: var(--surface); border: 1px solid var(--hairline); border-radius: var(--r-sm); }
.pc-more { position: relative; padding: 6px; }
.pc-more summary { cursor: pointer; }
.pc-more[open] { display: flex; }
.pc-more button { margin-top: 4px; }
.pc :focus-visible { outline: 2px solid var(--accent-sapphire); outline-offset: 2px; }
/* ===== 插件中心：嵌入资源中心，使用统一卡片/标签/表格语言 ===== */
.pc { padding: clamp(10px, 1.8vw, 24px); display: flex; flex-direction: column; gap: var(--sp-4); }

.pc-hero { display: flex; align-items: center; gap: var(--sp-4); padding: 20px 22px; border: 1px solid var(--hairline); border-radius: var(--r-lg); background: linear-gradient(120deg, color-mix(in srgb, var(--accent-sapphire) 16%, var(--surface)), color-mix(in srgb, var(--accent-sky) 6%, var(--surface)) 55%, var(--surface)); box-shadow: var(--shadow-sm); }
.pc-hero-emblem { width: 52px; height: 52px; flex: none; display: grid; place-items: center; border-radius: var(--r-lg); color: var(--accent-sky); background: color-mix(in srgb, var(--accent-sky) 14%, transparent); border: 1px solid color-mix(in srgb, var(--accent-sky) 24%, transparent); }
.pc-hero-copy { min-width: 0; }
.pc-kicker { font-size: var(--fs-xs); letter-spacing: .16em; text-transform: uppercase; color: var(--accent-sky); margin-bottom: 3px; }
.pc-hero h2 { margin: 0; font-size: var(--fs-xl); color: var(--text); line-height: 1.25; }
.pc-hero p { margin: 5px 0 0; color: var(--text2); font-size: var(--fs-md); line-height: 1.6; }
.pc-hero-stats { display: flex; align-items: stretch; gap: var(--sp-2); margin-left: auto; flex: none; }
.pc-stat { min-width: 76px; padding: 8px 12px; border-radius: var(--r-md); border: 1px solid var(--hairline); background: color-mix(in srgb, var(--canvas) 52%, transparent); display: flex; flex-direction: column; gap: 1px; }
.pc-stat b { font-size: var(--fs-lg); color: var(--text); line-height: 1.2; font-family: var(--font-num, var(--mono)); }
.pc-stat span { font-size: var(--fs-xs); color: var(--text3); }
.pc-stat-ch b { color: var(--accent-sky); font-size: var(--fs-sm); letter-spacing: .06em; }

.pc-transfer { display: flex; align-items: center; flex-wrap: wrap; gap: var(--sp-2); padding: 10px 12px; border: 1px solid var(--hairline); border-radius: var(--r-md); background: var(--canvas); color: var(--text2); font-size: var(--fs-sm); }
.pc-transfer b { max-width: 45%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--ink); }
.pc-transfer progress { flex: 1; min-width: 68px; height: 6px; accent-color: var(--accent-sapphire); }
.pc-toolbar { display: flex; align-items: center; gap: var(--sp-3); flex-wrap: wrap; padding: 6px; border: 1px solid var(--hairline); border-radius: var(--r-lg); background: color-mix(in srgb, var(--surface) 72%, transparent); }
.pc-tabs { display: flex; gap: 2px; }
.pc-tab { display: inline-flex; align-items: center; gap: var(--sp-2); height: 34px; padding: 0 14px; border: 0; border-radius: var(--r-md); background: transparent; color: var(--text2); font-size: var(--fs-md); cursor: pointer; transition: background var(--motion-fast) var(--ease-out), color var(--motion-fast) var(--ease-out); }
.pc-tab:hover { background: color-mix(in srgb, var(--accent-sky) 8%, transparent); color: var(--text); }
.pc-tab.on { background: color-mix(in srgb, var(--accent-sapphire) 22%, var(--surface)); color: var(--text); font-weight: 600; }
.pc-tab-count { min-width: 19px; padding: 0 6px; border-radius: var(--r-pill); background: color-mix(in srgb, var(--canvas) 60%, transparent); color: var(--text3); font-size: var(--fs-xs); line-height: 18px; text-align: center; font-family: var(--font-num, var(--mono)); }
.pc-tab.on .pc-tab-count { color: var(--accent-sky); }
.pc-actions { display: flex; align-items: center; gap: var(--sp-2); margin-left: auto; flex-wrap: wrap; }
.pc-ch { height: 30px; padding: 0 8px; border: 1px solid var(--hairline); border-radius: var(--r-sm); background: var(--surface); color: var(--text); font-size: var(--fs-sm); }
.pc-docs { display: inline-flex; align-items: center; gap: var(--sp-1); font-size: var(--fs-sm); color: var(--accent-sky); cursor: pointer; }
.pc-docs:hover { text-decoration: underline; }

.pc-net { display: flex; align-items: center; gap: var(--sp-3); padding: 14px 16px; border: 1px solid color-mix(in srgb, var(--accent-sky) 22%, var(--hairline)); border-radius: var(--r-lg); background: linear-gradient(100deg, color-mix(in srgb, var(--accent-sky) 10%, var(--surface)), var(--surface) 65%); }
.pc-net-ic { width: 38px; height: 38px; flex: none; border-radius: var(--r-md); display: grid; place-items: center; color: var(--accent-sky); background: color-mix(in srgb, var(--accent-sky) 13%, transparent); }
.pc-net-tx { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.pc-net-tx b { font-size: var(--fs-md); color: var(--text); }
.pc-net-tx small { color: var(--text2); font-size: var(--fs-sm); line-height: 1.5; }
.pc-net-host { font-family: var(--font-num, var(--mono)); color: var(--text3) !important; font-size: var(--fs-xs) !important; }
.pc-net-act { margin-left: auto; display: flex; gap: var(--sp-2); flex: none; }

.pc-alert { display: flex; align-items: flex-start; gap: var(--sp-2); padding: 12px 14px; border: 1px solid color-mix(in srgb, var(--brand-coral) 34%, var(--hairline)); border-radius: var(--r-md); background: color-mix(in srgb, var(--brand-coral) 8%, var(--surface)); color: var(--text); }
.pc-alert > div { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.pc-alert b { font-size: var(--fs-md); }
.pc-alert span { color: var(--text2); font-size: var(--fs-sm); overflow-wrap: anywhere; }
.pc-alert em { color: var(--text3); font-size: var(--fs-xs); font-style: normal; overflow-wrap: anywhere; }
.pc-alert .btn { margin-left: auto; flex: none; }

.pc-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(310px, 1fr)); gap: var(--sp-3); }
.pc-card { display: flex; flex-direction: column; gap: var(--sp-2); padding: 16px; border: 1px solid var(--hairline); border-radius: var(--r-lg); background: color-mix(in srgb, var(--surface) 78%, transparent); min-width: 0; transition: border-color var(--motion-fast) var(--ease-out), transform var(--motion-fast) var(--ease-out); }
.pc-card:hover { border-color: color-mix(in srgb, var(--accent-sky) 30%, var(--hairline)); transform: translateY(-1px); }
.pc-card-top { display: flex; align-items: center; gap: var(--sp-3); min-width: 0; }
.pc-ic { width: 42px; height: 42px; flex: none; border-radius: var(--r-md); display: grid; place-items: center; background: color-mix(in srgb, var(--accent-sky) 9%, var(--surface-soft)); color: var(--accent-sky); overflow: hidden; }
.pc-ic img { width: 100%; height: 100%; object-fit: cover; }
.pc-name { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; min-width: 0; }
.pc-name b { font-size: var(--fs-md); color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
.pc-ver { font-size: var(--fs-xs); color: var(--text3); font-family: var(--font-num, var(--mono)); }
.pc-badge { font-size: var(--fs-xs); padding: 0 7px; border-radius: var(--r-pill); border: 1px solid var(--hairline); color: var(--text3); line-height: 18px; }
.pc-badge.on { border-color: color-mix(in srgb, var(--success-text, var(--t-ok)) 38%, transparent); color: var(--success-text, var(--t-ok)); background: color-mix(in srgb, var(--success-text, var(--t-ok)) 8%, transparent); }
.pc-sum { margin: 0; min-height: 38px; color: var(--text2); font-size: var(--fs-sm); line-height: 1.6; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.pc-meta { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; color: var(--text3); font-size: var(--fs-xs); margin-top: auto; }
.pc-chip { padding: 0 6px; border-radius: var(--r-sm); background: color-mix(in srgb, var(--accent-sky) 9%, transparent); color: var(--accent-sky); line-height: 18px; }
.pc-card-foot { display: flex; align-items: center; gap: var(--sp-2); padding-top: 10px; border-top: 1px solid var(--hairline); }
.pc-author { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text3); font-size: var(--fs-xs); flex: 1; }
.pc-card-foot .btn { flex: none; }

.pc-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: var(--sp-2); padding: 42px 20px; border: 1px dashed var(--hairline); border-radius: var(--r-lg); background: color-mix(in srgb, var(--surface) 48%, transparent); text-align: center; }
.pc-empty-ic { width: 44px; height: 44px; border-radius: var(--r-lg); display: grid; place-items: center; color: var(--text3); background: color-mix(in srgb, var(--surface) 70%, transparent); }
.pc-empty b { color: var(--text); font-size: var(--fs-md); }
.pc-empty p { margin: 0; color: var(--text3); font-size: var(--fs-sm); max-width: 460px; }
.pc-empty .btn { margin-top: 4px; }

.pc-note { display: flex; align-items: flex-start; gap: var(--sp-2); padding: 11px 14px; border: 1px solid var(--hairline); border-radius: var(--r-md); background: color-mix(in srgb, var(--surface) 62%, transparent); color: var(--text2); }
.pc-note > div { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.pc-note b { color: var(--text); font-size: var(--fs-sm); }
.pc-note span { font-size: var(--fs-sm); line-height: 1.55; }
.pc-inst-list { display: flex; flex-direction: column; gap: var(--sp-2); }
.pc-inst { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-3); padding: 13px 15px; border: 1px solid var(--hairline); border-radius: var(--r-md); background: color-mix(in srgb, var(--surface) 72%, transparent); }
.pc-inst-open { flex: none; }
.pc-inst-uninstall { flex: none; color: var(--error); border-color: color-mix(in srgb, var(--error) 35%, var(--hairline)); }
.pc-keep { display: flex; align-items: center; gap: var(--sp-2); font-size: var(--fs-sm); color: var(--text2); }
.pc-inst-ic { width: 36px; height: 36px; flex: none; border-radius: var(--r-sm); display: grid; place-items: center; color: var(--accent-sky); background: color-mix(in srgb, var(--accent-sky) 9%, transparent); }
.pc-inst-info { flex: 1 1 12rem; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.pc-inst-title { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; }
.pc-pills, .pc-update-source { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); }
.pc-update-source { justify-content: space-between; color: var(--text2); font-size: var(--fs-sm); }
.pc-library-filter input { flex: 1 1 12rem; }
.pc-inst.pc-failed { border-color: color-mix(in srgb, var(--error) 40%, var(--hairline)); }
.pc-failed .pc-inst-info small { color: var(--error); }
.pc-switch input:focus-visible + span { outline: 2px solid var(--accent-sapphire); outline-offset: 3px; }
.pc-inst-title b { overflow-wrap: anywhere; font-size: var(--fs-md); color: var(--text); }
.pc-inst-info small { color: var(--text3); font-size: var(--fs-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pc-switch { position: relative; width: 38px; height: 21px; flex: none; cursor: pointer; }
.pc-switch input { position: absolute; opacity: 0; width: 0; height: 0; }
.pc-switch span { position: absolute; inset: 0; border-radius: var(--r-pill); background: var(--hairline); transition: background var(--motion-fast) var(--ease-out); }
.pc-switch span::after { content: ''; position: absolute; top: 2px; left: 2px; width: 17px; height: 17px; border-radius: 50%; background: var(--canvas); transition: transform var(--motion-fast) var(--ease-out); }
.pc-switch input:checked + span { background: var(--accent-sapphire); }
.pc-switch input:checked + span::after { transform: translateX(17px); }

.pc-log-card { border: 1px solid var(--hairline); border-radius: var(--r-md); background: color-mix(in srgb, var(--surface) 62%, transparent); overflow: hidden; }
.pc-log-head { display: flex; align-items: center; gap: var(--sp-2); padding: 10px 14px; border-bottom: 1px solid var(--hairline); color: var(--text); font-size: var(--fs-sm); }
.pc-log-dot { width: 6px; height: 6px; border-radius: 50%; margin-left: auto; background: var(--success-text, var(--t-ok)); opacity: .8; }
.pc-log { max-height: 200px; overflow: auto; padding: 12px 14px; color: var(--text2); font-family: var(--mono); font-size: var(--fs-sm); line-height: 1.7; white-space: pre-wrap; word-break: break-all; }
.pc-skel { min-height: 172px; background: color-mix(in srgb, var(--surface) 52%, transparent); }
.pc-skel i { display: block; height: 12px; border-radius: var(--r-sm); background: linear-gradient(90deg, color-mix(in srgb, var(--surface-soft) 55%, transparent), color-mix(in srgb, var(--surface-soft) 90%, transparent), color-mix(in srgb, var(--surface-soft) 55%, transparent)); background-size: 200% 100%; animation: pcShimmer 1.2s linear infinite; }
.pc-skel i:nth-child(1) { width: 45%; height: 36px; }
.pc-skel i:nth-child(2) { width: 92%; }
.pc-skel i:nth-child(3) { width: 68%; }
@keyframes pcShimmer { from { background-position: 180% 0; } to { background-position: -20% 0; } }

.pc-mask { position: fixed; inset: 0; z-index: 140; display: grid; place-items: center; padding: 24px; background: rgba(4, 10, 18, .55); backdrop-filter: blur(8px); }
.pc-dlg { display: flex; flex-direction: column; width: min(500px, calc(100vw - 48px)); max-width: 100%; overflow-wrap: anywhere; border: 1px solid var(--hairline); border-radius: var(--r-lg); background: color-mix(in srgb, var(--surface) 96%, var(--canvas)); box-shadow: var(--shadow-lg); max-height: 90vh; overflow: auto; }
.pc-dlg-head { display: flex; align-items: center; gap: var(--sp-2); padding: 14px 16px; border-bottom: 1px solid var(--hairline); }
.pc-dlg-ic { width: 34px; height: 34px; border-radius: var(--r-sm); display: grid; place-items: center; color: var(--accent-sky); background: color-mix(in srgb, var(--accent-sky) 12%, transparent); flex: none; }
.pc-dlg-head > div { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.pc-dlg-head b { color: var(--text); font-size: var(--fs-md); }
.pc-dlg-head small { color: var(--text3); font-size: var(--fs-xs); }
.pc-x { margin-left: auto; width: 28px; height: 28px; border: 0; border-radius: var(--r-sm); background: transparent; color: var(--text3); cursor: pointer; display: grid; place-items: center; }
.pc-x:hover { background: var(--surface-soft); color: var(--text); }
.pc-dlg-body { min-height: 76px; overflow-y: auto; padding: 14px 16px; display: flex; flex-direction: column; gap: var(--sp-2); }
.pc-kv { display: flex; gap: var(--sp-3); font-size: var(--fs-sm); }
.pc-hash { font-family: monospace; user-select: all; }
.pc-kv span { width: 30%; overflow-wrap: anywhere; flex: none; color: var(--text3); }
.pc-kv b { min-width: 0; color: var(--text); font-weight: 600; overflow-wrap: anywhere; }
.pc-desc { margin: 2px 0 0; color: var(--text2); font-size: var(--fs-sm); line-height: 1.7; }
.pc-files { margin: 0; color: var(--text3); font-size: var(--fs-xs); line-height: 1.6; overflow-wrap: anywhere; }
.pc-warn { display: flex; align-items: flex-start; gap: var(--sp-2); margin: 4px 0 0; padding: 9px 10px; border-radius: var(--r-sm); background: color-mix(in srgb, var(--brand-coral) 8%, transparent); color: var(--brand-coral); font-size: var(--fs-xs); line-height: 1.6; }
.pc-dlg-foot { flex: none; display: flex; flex-wrap: wrap; justify-content: flex-end; gap: var(--sp-2); padding: 12px 16px; border-top: 1px solid var(--hairline); background: color-mix(in srgb, var(--canvas) 32%, transparent); }

@media (max-width: 900px) {
  .pc-hero { flex-wrap: wrap; }
  .pc-hero-stats { width: 100%; margin-left: 0; }
  .pc-net { flex-wrap: wrap; }
  .pc-net-act { width: 100%; margin-left: 0; }
  .pc-grid { grid-template-columns: repeat(auto-fill, minmax(min(260px, 100%), 1fr)); }
  .pc-inst { flex-wrap: wrap; }
  .pc-dlg-foot { flex-wrap: wrap; }
}
.pc .pc-toolbar { padding:var(--sp-2); background:var(--surface); border:1px solid var(--hairline); border-radius:var(--r-lg); gap:var(--sp-2); flex-wrap:wrap; }
.pc .pc-filter { gap:var(--sp-2); flex-wrap:wrap; min-width:0; }
.pc .pc-filter input { flex:1 1 200px; max-width:100%; min-width:0; }
.pc .pc-grid { grid-template-columns:repeat(auto-fill,minmax(min(100%,268px),1fr)); gap:var(--sp-3); }
.pc-grid .pc-card,.pc .pc-inst { min-width:0; border:1px solid var(--hairline); background:var(--surface); border-radius:var(--r-lg); box-shadow:none; padding:var(--sp-3); }
.pc-grid .pc-card:hover { border-color:color-mix(in srgb,var(--accent) 45%,var(--hairline)); }
.pc .pc-card-foot { padding-top:var(--sp-2); border-top:1px solid var(--hairline); }
@container resources (max-width:670px) {
  .pc .pc-ch { max-width:100%; }
  .pc .pc-actions,.pc .pc-inst,.pc .pc-pills { flex-wrap:wrap; max-width:100%; min-width:0; }
  .pc .pc-actions { margin-inline-start:0; }
}
</style>
