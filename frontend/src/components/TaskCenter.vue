<script setup>
import { engineHint, executionLabel, executionRequestedLabel } from '../core/engineHint.js';
// 全局任务中心：转录 / 下载 / 渲染 / 导出 / 更新 / OMR 等长任务的统一入口。
// 主进程任务与当前窗口的创作助手任务由同一个 store 展示与取消。
import { ref, computed, onMounted, onBeforeUnmount, watch, nextTick } from 'vue';
import Icon from './Icon.vue';
import StudioMidiButton from './StudioMidiButton.vue';
import { t } from '../core/i18n.js';
import { confirmModelDownload } from '../core/model-terms.js';
import { studioStages } from '../core/dsStudioRequest.js';
import { useTasksStore } from '../stores/tasks';
import { usePluginInstallStore } from '../stores/pluginInstall';
import { useRouter } from 'vue-router';
import { useAppStore } from '../stores/app';
import { playSfx } from '../core/sfx.js';
import { taskResources } from '../core/task-resources.js';

function displayTitle(it) {
  if (it?.kind !== 'dsStudio') return it?.title || '';
  const key = String(it.title || '').replace(/^DiffSinger · /, '');
  return studioStages[key] ? 'DiffSinger · ' + t(studioStages[key]) : it.title;
}
const tasksStore = useTasksStore();
const installer = usePluginInstallStore();
const router = useRouter();
function showPlugins() {
  open.value = false;
  void router.push({ path: '/resources', query: { tab: 'plugins' } });
}
const app = useAppStore();
const open = ref(false);
const filter = ref('all');
const query = ref('');
const kindFilter = ref('all');
const order = ref('new');
const expandedId = ref('');
const hidden = ref([]);
const now = ref(Date.now());
const trigger = ref(null);
const search = ref(null);
const statusTabs = ref(null);
const results = ref(null);
const list = computed(() => tasksStore.tasks.filter((x) => !hidden.value.includes(x.id)));
const running = computed(() => list.value.filter((x) => x.status === 'running'));
const finished = computed(() => list.value.filter((x) => x.status !== 'running'));
const activeCount = computed(() => running.value.length);
const resources = computed(() => open.value ? taskResources(running.value, now.value) : null);
const inference = computed(() => running.value.find(it => it.inference)?.inference);
const foreground = computed(() => running.value.find(it => !it.inference?.position) || running.value[0]);
const resourceDetails = computed(() => {
  const r = resources.value;
  return r ? t('预留显存') + ' ' + r.gpuReserveMiB + ' MiB · ' + t('转录并发上限') + ' ' + r.gpuSharedLimit : '';
});
const shown = computed(() => {
  const q = query.value.trim().toLowerCase();
  const result = list.value.filter((it) => {
    if (filter.value === 'active' && it.status !== 'running') return false;
    if (filter.value === 'done' && it.status !== 'done') return false;
    if (filter.value === 'error' && it.status !== 'error') return false;
    if (filter.value === 'canceled' && it.status !== 'canceled') return false;
    if (kindFilter.value !== 'all' && it.kind !== kindFilter.value) return false;
    if (q && !(displayTitle(it) + ' ' + String(it.kind || '') + ' ' + kindLabel(it.kind) + ' ' + String(it.error || '')).toLowerCase().includes(q)) return false;
    return true;
  });
  if (order.value === 'name') result.sort((a, b) => displayTitle(a).localeCompare(displayTitle(b)));
  if (order.value === 'long') {
    const duration = it => (it.endedAt || now.value) - it.startedAt;
    result.sort((a, b) => duration(b) - duration(a));
  }
  return result;
});
const kindOptions = computed(() => [...new Set(list.value.map((x) => x.kind).filter(Boolean))]);
const counts = computed(() => {
  const out = { running: 0, done: 0, error: 0, canceled: 0 };
  for (const task of list.value) if (Object.hasOwn(out,task.status)) out[task.status]++;
  return out;
});
const statusItems = computed(() => [
  { id: 'active', label: t('进行中'), count: counts.value.running },
  { id: 'all', label: t('全部'), count: list.value.length },
  { id: 'done', label: t('已完成'), count: counts.value.done },
  { id: 'error', label: t('失败'), count: counts.value.error },
  { id: 'canceled', label: t('已取消'), count: counts.value.canceled },
]);
const filtered = computed(() => !!query.value.trim() || kindFilter.value !== 'all' || filter.value !== 'all');
function clearSearch() {
  query.value = '';
  search.value?.focus();
}
function resetFilters() {
  filter.value = kindFilter.value = 'all';
  clearSearch();
}
function escape(e) {
  if (e.isComposing || e.defaultPrevented) return;
  e.preventDefault();
  if (query.value && e.target === search.value) clearSearch();
  else open.value = false;
}
function statusKey(e, index) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
  e.preventDefault();
  e.stopPropagation();
  const n = statusItems.value.length;
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : (index + (e.key === 'ArrowRight' ? 1 : -1) + n) % n;
  filter.value = statusItems.value[next].id;
  nextTick(() => statusTabs.value?.querySelector('[aria-selected="true"]')?.focus());
}
watch([query, filter, kindFilter, order], () => {
  if (results.value) results.value.scrollTop = 0;
});
watch(kindOptions, options => {
  if (kindFilter.value !== 'all' && !options.includes(kindFilter.value)) kindFilter.value = 'all';
});
const STATUS_LABEL = { running: '进行中', done: '已完成', error: '失败', canceled: '已取消' };
const KIND_LABEL = { dsStudio:'本机制库', pluginDownload: '插件下载', pluginInstall: '插件安装', pluginRollback: '插件回滚', assistant: '创作助手', cover: '翻唱', ace: '作曲', aceInstall: '作曲组件', transcribe: '转录', download: '下载', model: '模型', render: '渲染', export: '导出', update: '更新', omr: '识谱', separate: '分离', convert: '渲染', format: '格式转换', task: '任务' };
const KIND_ICON = { dsStudio:'spark', pluginDownload: 'extension', pluginInstall: 'extension', pluginRollback: 'extension', assistant: 'spark', cover: 'mic', ace: 'spark', aceInstall: 'download', transcribe: 'transcribe', convert: 'convert', render: 'render', export: 'export', download: 'download', model: 'model', update: 'update', omr: 'scan', separate: 'splitAudio', task: 'task' };

let timer;
const prev = new Map();
onMounted(() => { void tasksStore.refresh(); });
watch(() => tasksStore.inspectId, async id => {
  if (!id) return;
  tasksStore.inspectId = '';
  hidden.value = hidden.value.filter(item => item !== id);
  query.value = '';
  filter.value = kindFilter.value = 'all';
  expandedId.value = id;
  open.value = true;
  await nextTick();
  document.querySelector('.tc-item.expanded')?.scrollIntoView({ block: 'nearest' });
}, { immediate: true });
watch(open, (show, previous) => {
  clearInterval(timer);
  if (show) {
    now.value = Date.now();
    timer = setInterval(() => { now.value = Date.now(); }, 1000);
    nextTick(() => search.value?.focus());
  } else if (previous) nextTick(() => trigger.value?.focus());
}, { immediate: true });
let noticeTimer;
const mountedAt = Date.now();
onBeforeUnmount(() => { clearInterval(timer); clearTimeout(noticeTimer); });
watch(() => app.ui.immersive, (immersive) => { if (immersive) open.value = false; });

// 外部取消/结束后自动切到“全部”，否则已完成任务在“进行中”页签里看不到。
watch(activeCount, (n, old) => {
  if (filter.value === 'active' && old > 0 && n === 0 && finished.value.length) filter.value = 'all';
});

// 页面不在前台时也能知道结果：只有 running → done/error 的迁移才提示。
watch(() => list.value.map((x) => x.id + ':' + x.status).join('|'), () => {
  const ids = new Set(list.value.map(it => it.id));
  const started = [];
  let cue = '';
  for (const id of prev.keys()) if (!ids.has(id)) prev.delete(id);
  for (const it of list.value) {
    const old = prev.get(it.id);
    prev.set(it.id, it.status);
    // The owning views already report these results. A second toast can cover
    // the package name and the pending confirmation dialog.
    if (['assistant', 'pluginDownload', 'pluginInstall', 'pluginRollback'].includes(it.kind)) continue;
    if (!old) {
      if (it.status === 'running' && it.startedAt >= mountedAt && it.kind !== 'transcribe') started.push(it.id);
      continue;
    }
    if (old === 'running' && it.status === 'done') { app.toast(t('任务完成：') + displayTitle(it), 'ok'); if (it.kind !== 'transcribe' && !cue) cue = 'success'; }
    else if (old === 'running' && it.status === 'error') { app.toast(t('任务失败：') + displayTitle(it) + (it.error ? ' · ' + it.error : ''), 'warn'); if (it.kind !== 'transcribe') cue = 'error'; }
  }
  // Coalesce each batch. Short jobs play only the outcome, failed tasks take priority.
  if (cue) { clearTimeout(noticeTimer); playSfx(cue,'task'); }
  else if (started.length) {
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      if (started.some(id => prev.get(id) === 'running')) playSfx('notify','task');
    }, 450);
  }
});

async function toggleOpen() {
  open.value = !open.value;
  if (open.value) await tasksStore.refresh();
}
const retrying = ref(new Set());
async function retryModel(it) {
  if (retrying.value.has(it.modelId)) return;
  retrying.value.add(it.modelId);
  filter.value = 'all';
  try {
    const model = (await window.fuBridge.modelList()).find(m => m.id === it.modelId);
    if (model && !await confirmModelDownload(app,model,t)) return;
    const result = await window.fuBridge.modelDownload(it.modelId, 'huggingface', !!model?.termsRequired);
    if (!result?.ok) app.toast(result?.error || t('下载失败'), 'warn');
  } catch (e) { app.toast(String(e), 'warn'); }
  finally { retrying.value.delete(it.modelId); await tasksStore.refresh(); }
}
const cancelable = computed(() => running.value.filter(it => it.cancelable || it.modelId));
async function cancelAll() {
  const items = [...cancelable.value];
  if (!items.length || !await app.confirmDialog({ msg: t('确认取消所有可取消的任务？') + ' (' + items.length + ')' })) return;
  for (const item of items) {
    if (cancelable.value.some(active => active.id === item.id)) await doCancel(item);
  }
  await tasksStore.refresh();
}
function exportReport() {
  // Do not include filenames, local paths, raw errors or logs in a shareable report.
  const tasks = tasksStore.tasks.map(({ kind, status, startedAt, endedAt, progress, paused }) =>
    ({ kind, status, startedAt, endedAt, progress, paused }));
  const report = JSON.stringify({ exportedAt: new Date().toISOString(), tasks }, null, 2);
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([report], { type: 'application/json' }));
  link.download = 'fufumidi-tasks-' + Date.now() + '.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
async function copyTask(it) {
  try { await navigator.clipboard.writeText(JSON.stringify(it, null, 2)); toastCopy(); }
  catch (error) { app.toast(String(error), 'warn'); }
}
function showAssistant() {
  open.value=false;
  tasksStore.openAssistant=true;
  app.setView('transcribe');
}
function openCompose(it) {
  open.value = false;
  const sid = it?.result?.sessionId ? String(it.result.sessionId) : '';
  const query = sid ? { tab: 'compose', ace: sid, aceOpen: String(Date.now()) } : { tab: 'compose' };
  void router.push({ path: '/transcode', query });
}
async function doCancel(it) {
  const r = it.modelId
    ? await window.fuBridge.modelCancel(it.modelId).catch(error => ({ ok: false, error: String(error) }))
    : await tasksStore.cancel(it.id);
  filter.value = 'all';
  if (!r || !r.ok) app.toast(t('取消失败：') + ((r && r.error) || ''), 'warn');
}
function dismissFinished() {
  hidden.value = [...hidden.value, ...finished.value.map((x) => x.id)];
  filter.value = 'all';
  app.toast(t('已收起完成的任务'), 'ok');
}
async function clearFinished() {
  const r = await tasksStore.clearFinished();
  hidden.value = [];
  if (!r || !r.ok) app.toast(t('清除失败'), 'warn');
  else app.toast(t('已清除完成的任务'), 'ok');
}
function resultPath(it) { const r = it && it.result; if (!r) return ''; return String(r.out || r.path || r.target || r.manifestPath || ''); }
function openResult(it) { const p = resultPath(it); if (p) { try { window.fuBridge.openOutput(p); } catch (e) {} } }
function copyTaskLogs(it) {
  const logs = (it && it.logs) || [];
  const text = logs.map((l) => (typeof l === 'string' ? l : String(l && l.txt != null ? l.txt : l))).join('\n');
  if (!text) return;
  const done = () => toastCopy();
  let ok = false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(text).then(done, () => legacyCopy(text)); ok = true; }
  } catch (e) { ok = false; }
  if (!ok) legacyCopy(text);
}
function legacyCopy(text) {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
  } catch (e) {}
  toastCopy();
}
function toastCopy() { try { app.toast(t('已复制到剪贴板'), 'ok'); } catch (e) {} }
function fmtProgress(p) { return Math.max(0, Math.min(100, Math.round((Number(p) || 0) * 100))) + '%'; }
function fmtDur(ms) { const s = Math.max(0, Math.round((Number(ms) || 0) / 1000)); return s < 60 ? s + 's' : Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
function elapsed(it) { return fmtDur((it.endedAt || now.value) - it.startedAt); }
function eta(it) {
  if (it.status !== 'running' || it.inference?.position || it.kind === 'aceInstall') return '';
  const p = Number(it.progress) || 0, start = it.inference?.startedAt ?? it.startedAt;
  if (p <= 0 || p >= 1 || now.value <= start) return '';
  return t('剩余约 ') + fmtDur((now.value - start) / p * (1 - p));
}
function kindLabel(k) { return t(KIND_LABEL[k] || k || '任务'); }
function iconOf(k) { return KIND_ICON[k] || 'task'; }
</script>

<template>
  <div class="task-center" data-guide="task-center" @keydown.esc.stop="escape">
    <button ref="trigger" class="tc-dock" data-guide="task-center-btn" aria-controls="task-drawer"
      :aria-expanded="open" @click="toggleOpen">
      <Icon name="task" :size="15" />
      <b>{{ t('任务中心') }}</b>
      <template v-if="activeCount">
        <span class="tc-active">{{ activeCount }} {{ t('进行中') }}</span>
        <span class="tc-summary">{{ displayTitle(foreground) }}</span>
        <span class="tc-meter"><i :style="{ width: fmtProgress(foreground.progress) }"></i></span>
        <span>{{ foreground.inference?.position ? t('排队中') : fmtProgress(foreground.progress) }}</span>
      </template>
      <span v-else-if="installer.confirm && !installer.confirm.failed && !installer.busySlug" class="tc-summary">{{ t('待确认安装') }} · {{ installer.confirm.manifest.name }}</span>
      <span v-else class="tc-summary">{{ counts.error ? counts.error + ' ' + t('失败') : t('当前没有进行中的任务') }}</span>
      <Icon name="chevron" :size="14" :style="{ transform: open ? 'rotate(90deg)' : 'rotate(-90deg)' }" />
    </button>

    <!-- 抽屉改为覆盖层（不再挤占 work-area 第二列造成主区瞬移）：背景遮罩淡入 + 面板弹簧滑入带轻微过冲 -->
    <Transition name="tc-fade">
      <div v-if="open" class="tc-scrim" aria-hidden="true" @click="open = false"></div>
    </Transition>
    <Transition name="tc-drawer">
      <aside v-if="open" id="task-drawer" class="tc-panel" role="dialog" v-focus-trap :aria-label="t('任务中心')">
        <div class="tc-head">
          <span class="tc-head-ic"><Icon name="task" :size="15" /></span>
          <b>{{ t('任务中心') }}</b>
          <span class="tc-count" v-if="list.length" role="status">{{ shown.length }} / {{ list.length }}</span>
          <span class="tc-grow"></span>
          <button class="icon-btn tc-refresh" :title="t('刷新')" :aria-label="t('刷新')" @click="tasksStore.refresh()"><Icon name="refresh" :size="14" /></button>
          <button class="icon-btn" :title="t('关闭')" :aria-label="t('关闭')" @click="open = false"><Icon name="close" :size="14" /></button>
        </div>
        <div v-if="resources" class="tc-budget" :data-pressure="resources.pressure" :title="resourceDetails">
          <span>{{ t('空闲显存') }} <strong>{{ resources.gpuFreeMiB }} / {{ resources.gpuTotalMiB }}</strong> MiB</span>
          <b v-if="resources.pressure !== 'normal'" role="status">{{ resources.pressure === 'critical' ? t('显存余量不足') : t('显存紧张') }}</b>
          <span v-if="resources.activeInference || resources.queuedInference" class="tc-queue">
            {{ t('推理中') }} <strong>{{ resources.activeInference }}</strong> ·
            {{ t('排队中') }} <strong>{{ resources.queuedInference }}</strong>
          </span>
          <div class="tc-budget-bar" role="meter" :aria-label="t('空闲显存')" aria-valuemin="0"
            :aria-valuemax="resources.gpuTotalMiB" :aria-valuenow="resources.gpuFreeMiB"
            :aria-valuetext="resources.gpuFreeMiB + ' / ' + resources.gpuTotalMiB + ' MiB · ' + resourceDetails">
            <i :style="{ transform: 'scaleX(' + resources.freeRatio + ')' }"></i>
            <em :style="{ left: resources.reserveRatio * 100 + '%' }"></em>
          </div>
        </div>
        <div v-else-if="inference" class="tc-budget">
          <span>{{ t('转录并发上限') }} <strong>{{ inference.sharedLimit }}</strong></span>
          <span class="tc-queue">{{ t('推理中') }} <strong>{{ inference.active }}</strong> ·
            {{ t('排队中') }} <strong>{{ inference.waiting }}</strong></span>
        </div>
        <button v-if="installer.confirm && !installer.confirm.failed && !installer.busySlug" class="btn sm tc-plugin-review" @click="showPlugins">
          <Icon name="extension" :size="14" />{{ t('待确认安装') }} · {{ installer.confirm.manifest.name }}
        </button>
        <div class="tc-tools">
          <div class="tc-search-field">
            <Icon name="search" :size="14" />
            <input ref="search" v-model="query" :aria-label="t('搜索任务')" class="tc-search" :placeholder="t('搜索任务')" />
            <button v-if="query" class="icon-btn" :aria-label="t('清除')" @click="clearSearch"><Icon name="close" :size="12" /></button>
          </div>
          <select :aria-label="t('全部类型')" v-model="kindFilter" class="tc-kind-select">
            <option value="all">{{ t('全部类型') }}</option>
            <option v-for="k in kindOptions" :key="k" :value="k">{{ kindLabel(k) }}</option>
          </select>
          <select v-model="order" :aria-label="t('任务排序')" class="tc-kind-select">
            <option value="new">{{ t('最新优先') }}</option>
            <option value="long">{{ t('耗时最长') }}</option>
            <option value="name">{{ t('名称') }}</option>
          </select>
        </div>
        <div class="tc-tabs" role="tablist" v-slide-tabs="'soft'" ref="statusTabs" :aria-label="t('任务中心')">
          <button v-for="(item,i) in statusItems" :key="item.id" :id="'tc-tab-' + item.id"
            role="tab" :tabindex="filter === item.id ? 0 : -1" :aria-selected="filter === item.id"
            aria-controls="tc-results" :class="{ on: filter === item.id }"
            @keydown="statusKey($event, i)" @click="filter = item.id">
            {{ item.label }}<i v-if="item.count">{{ item.count }}</i>
          </button>
        </div>
        <!-- Keep row animation for live task updates. A new filter must replace
             the list immediately so old, actionable rows never cover results. -->
        <div id="tc-results" :key="filter + ':' + kindFilter + ':' + query.trim()" ref="results" role="tabpanel" class="tc-results" :aria-labelledby="'tc-tab-' + filter">
        <div v-if="!shown.length" class="tc-empty">
          <span class="tc-empty-ic"><Icon :name="filtered ? 'search' : 'task'" :size="22" /></span>
          <b>{{ filtered ? t('无匹配结果') : t('暂无任务') }}</b>
          <button v-if="filtered" class="btn sm" @click="resetFilters">{{ t('清除筛选') }}</button>
          <span v-else class="tc-empty-hint">{{ t('转录、下载、导出等长任务会显示在这里') }}</span>
        </div>
        <TransitionGroup v-else name="fade" tag="div" class="tc-list">
          <div v-for="it in shown" :key="it.id" class="tc-item" :class="{ expanded: expandedId === it.id }">
            <button class="tc-main" :aria-expanded="expandedId === it.id" @click="expandedId = expandedId === it.id ? '' : it.id">
              <span class="tc-kind"><Icon :name="iconOf(it.kind)" :size="13" /></span>
              <span class="tc-title-wrap">
                <span class="tc-title" :title="displayTitle(it)">{{ displayTitle(it) }}</span>
                <span class="tc-sub">{{ kindLabel(it.kind) }} · {{ elapsed(it) }}<template v-if="eta(it)"> · {{ eta(it) }}</template></span>
              </span>
              <span v-if="it.inference?.position" class="tc-status st-running">{{ t('排队中') }} {{ it.inference.position }}/{{ it.inference.waiting }}</span>
              <span v-else class="tc-status" :class="'st-' + it.status">{{ t(it.paused ? '已暂停' : STATUS_LABEL[it.status] || it.status) }}</span>
              <Icon class="tc-toggle" name="chevron" :size="13" />
            </button>
            <div v-if="it.status === 'running' && !it.inference?.position" class="tc-bar" role="progressbar" :aria-label="displayTitle(it)"
              :aria-valuenow="parseInt(fmtProgress(it.progress), 10)">
              <i :style="{ transform: 'scaleX(' + Math.min(1,Math.max(0, Number(it.progress) || 0)) + ')' }"></i>
            </div>
            <div class="tc-foot">
              <span v-if="!it.inference?.position">{{ fmtProgress(it.progress) }}</span>
              <span v-if="it.result?.execution" class="tc-sub" :title="executionLabel(it.result.execution)">{{ executionLabel(it.result.execution) }}</span>
              <span v-if="it.result?.execution && executionRequestedLabel(it.result.execution)" class="tc-sub">{{ executionRequestedLabel(it.result.execution) }}</span>
              <span v-if="it.error" class="tc-error">{{ engineHint(it.issue) || it.error }}</span>
              <span class="tc-grow"></span>
              <button v-if="['pluginDownload', 'pluginInstall', 'pluginRollback'].includes(it.kind)" class="btn sm ghost tc-plugins" @click="showPlugins">{{ t('插件中心') }}</button>
              <button v-if="it.kind==='assistant'" class="btn sm ghost" @click="showAssistant">{{ t('查看批次') }}</button>
              <StudioMidiButton v-if="it.status === 'done' && it.kind === 'assistant'" :task-id="it.id" @sent="open = false" />
              <StudioMidiButton v-else-if="it.status === 'done' && it.kind === 'transcribe' && /\.midi?$/i.test(resultPath(it))"
                :path="resultPath(it)" @sent="open = false" />
              <button v-if="it.kind === 'ace'" class="btn sm ghost" @click="openCompose(it)">{{ it.status === 'done' ? t('打开成曲') : t('查看进度') }}</button>
              <button v-if="resultPath(it)" class="btn sm ghost" @click="openResult(it)">{{ t('打开输出文件') }}</button>
              <button v-if="it.modelId && (it.status === 'error' || it.status === 'canceled')" class="btn sm ghost"
                :disabled="retrying.has(it.modelId) || running.some(task => task.modelId === it.modelId)"
                @click="retryModel(it)">{{ t(it.paused ? '继续下载' : '重试') }}</button>
              <button v-if="it.status === 'running' && (it.cancelable || it.modelId)" class="btn sm ghost" @click="doCancel(it)">{{ it.kind==='assistant' ? t('取消批次') : t('取消') }}</button>
            </div>
            <div v-if="expandedId === it.id" class="tc-detail">
              <div v-if="resultPath(it)" class="tc-result">{{ t('输出：') }}{{ resultPath(it) }}</div>
              <strong v-if="engineHint(it.issue)">{{ engineHint(it.issue) }}</strong>
              <div v-if="it.error" class="tc-error">{{ it.error }}</div>
              <div v-for="(l, i) in (it.logs || []).slice(-6)" :key="i" class="tc-log">{{ l }}</div>
              <div v-if="!it.error && !(it.logs && it.logs.length)" class="tc-log muted">{{ t('暂无更多详情') }}</div>
              <div class="tc-log-actions">
                <button class="btn sm ghost" @click="copyTask(it)">{{ t('复制任务') }}</button>
                <button v-if="it.logs?.length" class="btn sm ghost" @click="copyTaskLogs(it)"><Icon name="copy" :size="12" /> {{ t('复制日志') }}</button>
              </div>
            </div>
          </div>
        </TransitionGroup>
        </div>
        <div v-if="cancelable.length || hidden.length || finished.length || tasksStore.tasks.length" class="tc-controls">
          <button v-if="tasksStore.tasks.length" class="btn sm ghost" @click="exportReport"><Icon name="export" :size="13" />{{ t('导出报告') }}</button>
          <button v-if="hidden.length" class="btn sm ghost" @click="hidden = []">{{ t('显示全部') }}</button>
          <button v-if="finished.length" class="btn sm ghost" @click="dismissFinished">{{ t('收起完成') }}</button>
          <button v-if="finished.length || hidden.length" class="btn sm ghost" @click="clearFinished">{{ t('清除已完成') }}</button>
          <button v-if="cancelable.length" class="btn sm ghost tc-cancel-all" @click="cancelAll">{{ t('取消全部') }}</button>
        </div>
      </aside>
    </Transition>
  </div>
</template>

<style scoped>
.task-center { display: contents; }
.tc-dock {
  grid-column: 1 / -1; grid-row: 2; display: flex; align-items: center; gap: var(--sp-2);
  min-width: 0; padding: 6px var(--sp-4); color: var(--text2); background: var(--ui-panel,var(--canvas));
  font-size: var(--fs-xs); border: 0; border-top: 1px solid var(--ui-edge); cursor: pointer;
}
.tc-dock:hover, .tc-dock[aria-expanded="true"] { background: var(--ui-hover); color: var(--text); }
.tc-dock b, .tc-active { flex: none; }
.tc-active { color: var(--accent-sky); }
.tc-summary { flex: 1; min-width: 0; text-align: left; text-overflow: ellipsis; white-space: nowrap; overflow: hidden; color: var(--ui-muted); }
.tc-meter { width: min(12vw, 140px); height: 4px; background: var(--hairline); border-radius: var(--r-sm); overflow: hidden; }
.tc-meter i { display: block; height: 100%; background: var(--accent-sapphire); }
.tc-panel {
  /* Reserve no grid column. Keep the transport and the dock in place. */
  position: absolute;
  grid-area: 1 / 1 / 2 / 2;
  top: 8px;
  right: 8px;
  bottom: 8px;
  width: min(484px, calc(100% - 16px));
  z-index: 32;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  container: tasks / size;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
  color: var(--text);
  border: 1px solid var(--hairline);
  border-radius: var(--r-lg);
  box-shadow: var(--shadow-lg);
}
#task-drawer.tc-panel {
  background: var(--ui-popover,var(--canvas)) !important;
  border-color: var(--ui-edge) !important;
  -webkit-backdrop-filter: none !important;
  backdrop-filter: none !important;
  box-shadow: var(--sh-3);
}
.tc-scrim {
  position: absolute;
  grid-area: 1 / 1 / 2 / 2;
  inset: 0;
  z-index: 31;
  background: color-mix(in srgb, var(--ink) 16%, transparent);
  -webkit-backdrop-filter: blur(2px);
  backdrop-filter: blur(2px);
}
.tc-panel > * { flex: none; min-width: 0; }
.tc-dock:focus-visible, .tc-panel :deep(:is(button,select):focus-visible) { outline: 2px solid var(--accent); outline-offset: -2px; }
.tc-head { display: flex; align-items: center; gap: var(--sp-2); padding: var(--sp-3) var(--sp-3) 0; }
.tc-head b { font-size: var(--fs-lg); }
.tc-head-ic { color: var(--accent); display: grid; place-items: center; }
.tc-count { color: var(--ui-muted); font-size: var(--fs-xs); font-variant-numeric: tabular-nums; }
.tc-grow { flex: 1; }
.tc-budget {
  --meter: var(--accent);
  display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--sp-1) var(--sp-2);
  padding-inline: var(--sp-3); color: var(--ui-muted); font-size: var(--fs-xs);
  font-variant-numeric: tabular-nums; overflow-wrap: anywhere;
}
.tc-budget[data-pressure="critical"] { --meter: var(--t-err); }
.tc-budget[data-pressure="low"] { --meter: var(--t-warn); }
.tc-budget strong { color: var(--text); }
.tc-budget b { color: color-mix(in srgb, var(--meter) 72%, var(--text)); }
.tc-queue { margin-inline-start: auto; }
.tc-budget-bar { position: relative; width: 100%; height: 4px; border-radius: var(--r-pill); overflow: hidden; background: var(--ui-edge); }
.tc-budget-bar i { display: block; height: 100%; background: var(--meter); transform-origin: left; }
.tc-budget-bar em { position: absolute; inset-block: 0; width: 2px; margin-left: -1px; background: var(--text); }
.tc-controls {
  display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-1);
  border-top: 1px solid var(--ui-edge); padding: var(--sp-2) var(--sp-3);
}
.tc-controls .btn { padding-inline: var(--sp-2); font-size: var(--fs-xs); }
.tc-cancel-all { margin-inline-start: auto; color: var(--t-err); }
.tc-tools {
  display: grid; grid-template-columns: minmax(0,1fr) minmax(0,26%) minmax(0,26%);
  gap: var(--sp-2); margin-inline: var(--sp-3);
}
.tc-tools .tc-search-field, .tc-tools .tc-kind-select {
  display: flex; align-items: center; gap: var(--sp-1); min-width: 0; min-height: 34px;
  padding: 0 var(--sp-2); border: 1px solid var(--ui-edge); border-radius: var(--r-sm);
  background: var(--ui-field); color: var(--text2); font-size: var(--fs-sm);
}
.tc-search-field:focus-within { box-shadow: inset 0 0 0 1px var(--accent); }
.tc-search-field .tc-search {
  flex: 1; min-width: 0; width: 100%; height: 30px; padding: 0;
  border: none; background: transparent; color: var(--text); font-size: var(--fs-sm); outline: none; box-shadow: none;
}
.tc-tools option { background: var(--ui-popover); color: var(--text); }
.tc-tabs { display: flex; flex-wrap: wrap; gap: 2px; margin-inline: var(--sp-3); }
.tc-tabs button {
  position: relative; z-index: 1; flex: 1 0 auto; cursor: pointer;
  border: none; background: transparent; color: var(--ui-muted); white-space: nowrap;
  min-height: 30px; padding: var(--sp-1) var(--sp-2); border-radius: var(--r-sm); font-size: var(--fs-sm);
}
.tc-tabs button.on { color: var(--accent); font-weight: 600; }
.tc-tabs button:not(.on):hover { background: var(--ui-hover); color: var(--text); }
.tc-tabs i { font-style: normal; margin-left: 4px; font-size: var(--fs-xs); font-variant-numeric: tabular-nums; }
.tc-tabs :deep(.fu-tab-ind) { border-radius: var(--r-sm); }
.tc-panel .tc-results {
  flex: 1; min-height: 96px; overflow: auto; overscroll-behavior: contain;
  padding: var(--sp-2) var(--sp-3); scroll-padding-block: var(--sp-2); background: var(--ui-inset);
  border-top: 1px solid var(--ui-edge);
}
.tc-results:has(+ .tc-controls) { margin-bottom: calc(-1 * var(--sp-2)); }
.tc-empty {
  min-height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: var(--sp-2); padding: var(--sp-3); text-align: center;
}
.tc-empty-ic { display: grid; place-items: center; color: var(--ui-muted); }
.tc-empty b { color: var(--text2); font-size: var(--fs-sm); font-weight: 600; }
.tc-empty-hint { font-size: var(--fs-xs); color: var(--ui-muted); }
.tc-refresh:hover :deep(svg) { transform: rotate(80deg); }
.tc-list { display: flex; flex-direction: column; gap: var(--sp-2); }
.tc-item {
  display: flex; flex-direction: column; gap: var(--sp-2); min-width: 0; padding: var(--sp-3);
  border: 1px solid var(--ui-edge); border-radius: var(--r-md); background: var(--ui-popover);
}
.tc-item.expanded { border-color: color-mix(in srgb, var(--accent) 48%, var(--ui-edge)); }
.tc-main {
  display: flex; align-items: center; gap: var(--sp-2); width: 100%; min-width: 0;
  border: none; background: transparent; padding: 0; text-align: left; cursor: pointer; color: var(--text);
}
.tc-kind {
  flex: none; width: 30px; aspect-ratio: 1; border-radius: var(--r-sm);
  display: grid; place-items: center; color: var(--accent); background: var(--ui-inset);
}
.tc-title-wrap { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 2px; }
.tc-title, .tc-sub, .tc-error { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tc-title { font-size: var(--fs-sm); color: var(--text); font-weight: 600; }
.tc-sub { color: var(--ui-muted); font-size: var(--fs-xs); font-variant-numeric: tabular-nums; }
.tc-status { color: var(--ui-muted); font-size: var(--fs-xs); flex: none; }
.tc-status.st-running { color: var(--accent); }
.tc-status.st-error, .tc-error { color: var(--t-err); }
.tc-status.st-done { color: var(--t-ok); }
.tc-toggle { flex: none; color: var(--ui-muted); transition: transform var(--motion-fast); }
.tc-main[aria-expanded="true"] .tc-toggle { transform: rotate(90deg); }
.tc-bar { height: 4px; background: var(--ui-edge); border-radius: var(--r-pill); overflow: hidden; }
.tc-bar i { display: block; height: 100%; background: var(--accent-grad,var(--accent)); transform-origin: left; transition: transform var(--motion-fast) linear; }
.tc-plugin-review { margin-inline: var(--sp-3); white-space: normal; overflow-wrap: anywhere; max-height: 4em; overflow: hidden; }
.tc-foot, .tc-log-actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-1); }
.tc-foot { color: var(--ui-muted); font-size: var(--fs-xs); font-variant-numeric: tabular-nums; }
.tc-foot > * { max-width: 100%; }
.tc-detail {
  display: flex; flex-direction: column; gap: var(--sp-1);
  border-top: 1px solid var(--ui-edge); padding-top: var(--sp-2);
  font-size: var(--fs-xs); overflow-wrap: anywhere; user-select: text;
}
.tc-detail .tc-error, .tc-result, .tc-log { white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.5; }
.tc-result, .tc-log { color: var(--text2); font-family: var(--font-num); }
.tc-log-actions { justify-content: flex-end; margin-top: var(--sp-1); }
@container tasks (max-width: 386px) {
  .tc-tools { grid-template-columns: repeat(2,minmax(0,1fr)); }
  .tc-search-field { grid-column: 1 / -1; }
  .tc-head b { font-size: var(--fs-md); }
  .tc-tabs button { font-size: var(--fs-xs); padding-inline: var(--sp-1); }
  .tc-item { padding: var(--sp-2); }
  .tc-kind { width: 24px; }
}
@container tasks (max-height: 340px) {
  .tc-panel .tc-results { flex: none; min-height: 0; overflow: visible; }
  .tc-head { position: sticky; top: 0; padding-block: var(--sp-1); z-index: 3; background: var(--ui-popover); }
}
</style>
