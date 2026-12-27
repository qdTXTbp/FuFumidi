<script setup>
import { engineHint, executionLabel, executionRequestedLabel } from '../core/engineHint.js';
// 全局任务中心：转录 / 下载 / 渲染 / 导出 / 更新 / OMR 等长任务的统一入口。
// 主进程任务与当前窗口的创作助手任务由同一个 store 展示与取消。
import { ref, computed, onMounted, onBeforeUnmount, watch, nextTick } from 'vue';
import Icon from './Icon.vue';
import StudioMidiButton from './StudioMidiButton.vue';
import { t } from '../core/i18n.js';
import { useTasksStore } from '../stores/tasks';
import { usePluginInstallStore } from '../stores/pluginInstall';
import { useRouter } from 'vue-router';
import { useAppStore } from '../stores/app';
import { playSfx } from '../core/sfx.js';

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
const list = computed(() => tasksStore.tasks.filter((x) => !hidden.value.includes(x.id)));
const running = computed(() => list.value.filter((x) => x.status === 'running'));
const finished = computed(() => list.value.filter((x) => x.status !== 'running'));
const activeCount = computed(() => running.value.length);
const shown = computed(() => {
  const q = query.value.trim().toLowerCase();
  const result = list.value.filter((it) => {
    if (filter.value === 'active' && it.status !== 'running') return false;
    if (filter.value === 'done' && it.status !== 'done') return false;
    if (filter.value === 'error' && it.status !== 'error') return false;
    if (filter.value === 'canceled' && it.status !== 'canceled') return false;
    if (kindFilter.value !== 'all' && it.kind !== kindFilter.value) return false;
    if (q && !(String(it.title || '') + ' ' + String(it.kind || '') + ' ' + kindLabel(it.kind) + ' ' + String(it.error || '')).toLowerCase().includes(q)) return false;
    return true;
  });
  if (order.value === 'name') result.sort((a, b) => a.title.localeCompare(b.title));
  if (order.value === 'long') {
    const duration = it => (it.endedAt || now.value) - it.startedAt;
    result.sort((a, b) => duration(b) - duration(a));
  }
  return result;
});
const kindOptions = computed(() => [...new Set(list.value.map((x) => x.kind).filter(Boolean))]);
const counts = computed(() => ({ running: list.value.filter((x) => x.status === 'running').length, done: list.value.filter((x) => x.status === 'done').length, error: list.value.filter((x) => x.status === 'error').length }));
const STATUS_LABEL = { running: '进行中', done: '已完成', error: '失败', canceled: '已取消' };
const KIND_LABEL = { pluginDownload: '插件下载', pluginInstall: '插件安装', pluginRollback: '插件回滚', assistant: '创作助手', cover: '翻唱', transcribe: '转录', download: '下载', model: '模型', render: '渲染', export: '导出', update: '更新', omr: '识谱', separate: '分离', convert: '渲染', format: '格式转换', task: '任务' };
const KIND_ICON = { pluginDownload: 'extension', pluginInstall: 'extension', pluginRollback: 'extension', assistant: 'spark', cover: 'mic', transcribe: 'transcribe', convert: 'convert', render: 'render', export: 'export', download: 'download', model: 'model', update: 'update', omr: 'scan', separate: 'splitAudio', task: 'task' };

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
watch(open, (show) => {
  clearInterval(timer);
  if (show) {
    now.value = Date.now();
    timer = setInterval(() => { now.value = Date.now(); }, 1000);
    nextTick(() => search.value?.focus());
  } else nextTick(() => trigger.value?.focus());
});
let noticeTimer;
const mountedAt = Date.now();
onBeforeUnmount(() => { clearInterval(timer); clearTimeout(noticeTimer); });
watch(() => app.ui.immersive, (immersive) => { if (immersive) open.value = false; });

// 外部取消/结束后自动切到“全部”，否则已完成任务在“进行中”页签里看不到。
watch(activeCount, (n, old) => {
  if (old > 0 && n === 0 && finished.value.length) filter.value = 'all';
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
    if (old === 'running' && it.status === 'done') { app.toast(t('任务完成：') + it.title, 'ok'); if (it.kind !== 'transcribe' && !cue) cue = 'success'; }
    else if (old === 'running' && it.status === 'error') { app.toast(t('任务失败：') + it.title + (it.error ? ' · ' + it.error : ''), 'warn'); if (it.kind !== 'transcribe') cue = 'error'; }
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
    const result = await window.fuBridge.modelDownload(it.modelId, 'huggingface');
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
function eta(it) { if (it.status !== 'running') return ''; const p = Number(it.progress) || 0; if (p <= 0 || p >= 1) return ''; return t('剩余约 ') + fmtDur((now.value - it.startedAt) / p * (1 - p)); }
function kindLabel(k) { return t(KIND_LABEL[k] || k || '任务'); }
function iconOf(k) { return KIND_ICON[k] || 'task'; }
</script>

<template>
  <div class="task-center" data-guide="task-center" @keydown.esc.stop="open = false">
    <button ref="trigger" class="tc-dock" data-guide="task-center-btn" aria-controls="task-drawer"
      :aria-expanded="open" @click="toggleOpen">
      <Icon name="task" :size="15" />
      <b>{{ t('任务中心') }}</b>
      <template v-if="activeCount">
        <span class="tc-active">{{ activeCount }} {{ t('进行中') }}</span>
        <span class="tc-summary">{{ running[0].title }}</span>
        <span class="tc-meter"><i :style="{ width: fmtProgress(running[0].progress) }"></i></span>
        <span>{{ fmtProgress(running[0].progress) }}</span>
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
      <aside v-if="open" id="task-drawer" class="tc-panel" :aria-label="t('任务中心')">
        <div class="tc-head">
          <span class="tc-head-ic"><Icon name="task" :size="15" /></span>
          <b>{{ t('任务中心') }}</b>
          <span class="tc-count">{{ counts.running }} {{ t('进行中') }} · {{ counts.done }} {{ t('已完成') }}<template v-if="counts.error"> · {{ counts.error }} {{ t('失败') }}</template></span>
          <span class="tc-grow"></span>
          <button class="icon-btn tc-refresh" :title="t('刷新')" :aria-label="t('刷新')" @click="tasksStore.refresh()"><Icon name="refresh" :size="14" /></button>
          <button class="icon-btn" :title="t('关闭')" :aria-label="t('关闭')" @click="open = false"><Icon name="close" :size="14" /></button>
        </div>
        <button v-if="installer.confirm && !installer.confirm.failed && !installer.busySlug" class="btn sm tc-plugin-review" @click="showPlugins">
          <Icon name="extension" :size="14" />{{ t('待确认安装') }} · {{ installer.confirm.manifest.name }}
        </button>
        <div v-if="cancelable.length || hidden.length || finished.length || tasksStore.tasks.length" class="tc-controls">
          <button v-if="cancelable.length" class="btn sm ghost" @click="cancelAll">{{ t('取消全部') }}</button>
          <button v-if="hidden.length" class="btn sm ghost" @click="hidden = []">{{ t('显示全部') }}</button>
          <button v-if="finished.length" class="btn sm ghost" @click="dismissFinished">{{ t('收起完成') }}</button>
          <button v-if="finished.length || hidden.length" class="btn sm ghost" @click="clearFinished">{{ t('清除已完成') }}</button>
          <button v-if="tasksStore.tasks.length" class="btn sm ghost" @click="exportReport">{{ t('导出报告') }}</button>
        </div>
        <div class="tc-tools">
          <input ref="search" v-model="query" :aria-label="t('搜索任务')" class="tc-search" :placeholder="t('搜索任务')" />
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
        <div class="tc-tabs" role="tablist" v-slide-tabs="'soft'">
          <button :class="{ on: filter === 'active' }" @click="filter = 'active'">{{ t('进行中') }} <i v-if="counts.running">{{ counts.running }}</i></button>
          <button :class="{ on: filter === 'all' }" @click="filter = 'all'">{{ t('全部') }} <i v-if="list.length">{{ list.length }}</i></button>
          <button :class="{ on: filter === 'done' }" @click="filter = 'done'">{{ t('已完成') }} <i v-if="counts.done">{{ counts.done }}</i></button>
          <button :class="{ on: filter === 'error' }" @click="filter = 'error'">{{ t('失败') }} <i v-if="counts.error">{{ counts.error }}</i></button>
          <button :class="{ on: filter === 'canceled' }" @click="filter = 'canceled'">{{ t('已取消') }}</button>
        </div>
        <div v-if="!shown.length" class="tc-empty">
          <span class="tc-empty-ic"><Icon name="task" :size="22" /></span>
          <b>{{ filter === 'active' ? t('当前没有进行中的任务') : t('暂无任务') }}</b>
          <span class="tc-empty-hint">{{ t('转录、下载、导出等长任务会显示在这里') }}</span>
        </div>
        <TransitionGroup v-else name="fade" tag="div" class="tc-list">
          <div v-for="it in shown" :key="it.id" class="tc-item" :class="{ expanded: expandedId === it.id }">
            <button class="tc-main" @click="expandedId = expandedId === it.id ? '' : it.id">
              <span class="tc-kind"><Icon :name="iconOf(it.kind)" :size="13" /></span>
              <span class="tc-title-wrap">
                <span class="tc-title">{{ it.title }}</span>
                <span class="tc-sub">{{ kindLabel(it.kind) }} · {{ elapsed(it) }}<template v-if="eta(it)"> · {{ eta(it) }}</template></span>
              </span>
              <span class="tc-status" :class="'st-' + it.status">{{ t(it.paused ? '已暂停' : STATUS_LABEL[it.status] || it.status) }}</span>
            </button>
            <div class="tc-bar"><i :style="{ transform: 'scaleX(' + (Number(it.progress) || 0) + ')' }"></i></div>
            <div class="tc-foot">
              <span>{{ fmtProgress(it.progress) }}</span>
              <span v-if="it.result?.execution" class="tc-sub" :title="executionLabel(it.result.execution)">{{ executionLabel(it.result.execution) }}</span>
              <span v-if="it.result?.execution && executionRequestedLabel(it.result.execution)" class="tc-sub">{{ executionRequestedLabel(it.result.execution) }}</span>
              <span v-if="it.error" class="tc-error">{{ engineHint(it.issue) || it.error }}</span>
              <span class="tc-grow"></span>
              <button v-if="['pluginDownload', 'pluginInstall', 'pluginRollback'].includes(it.kind)" class="btn sm ghost tc-plugins" @click="showPlugins">{{ t('插件中心') }}</button>
              <button v-if="it.kind==='assistant'" class="btn sm ghost" @click="showAssistant">{{ t('查看批次') }}</button>
              <StudioMidiButton v-if="it.status === 'done' && it.kind === 'assistant'" :task-id="it.id" @sent="open = false" />
              <StudioMidiButton v-else-if="it.status === 'done' && it.kind === 'transcribe' && /\.midi?$/i.test(resultPath(it))"
                :path="resultPath(it)" @sent="open = false" />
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
      </aside>
    </Transition>
  </div>
</template>

<style scoped>
.task-center { display: contents; }
.tc-dock {
  grid-column: 1 / -1; grid-row: 2; display: flex; align-items: center; gap: var(--sp-2);
  min-width: 0; padding: 7px var(--sp-4); color: var(--text2); background: var(--canvas);
  font-size: var(--fs-xs); border: 0; border-top: 1px solid var(--hairline); cursor: pointer;
}
.tc-dock:hover, .tc-dock[aria-expanded="true"] { background: var(--surface); color: var(--text); }
.tc-dock b, .tc-active { flex: none; }
.tc-active { color: var(--accent-sky); }
.tc-summary { flex: 1; min-width: 0; text-align: left; text-overflow: ellipsis; white-space: nowrap; overflow: hidden; }
.tc-meter { width: min(12vw, 140px); height: 4px; background: var(--hairline); border-radius: var(--r-sm); overflow: hidden; }
.tc-meter i { display: block; height: 100%; background: var(--accent-sapphire); }
.tc-panel {
  /* 覆盖式抽屉：贴在内容区右侧（不占网格列，打开时主区不再被挤窄瞬移）。
     背景/毛玻璃在 brand.css 里统一成 Zilux2 Frost 面板。 */
  position: absolute;
  grid-area: 1 / 1 / 2 / 2;
  top: 8px;
  right: 8px;
  bottom: 8px;
  width: min(420px, calc(100% - 16px));
  z-index: 32;
  min-height: 0;
  overflow: auto;
  padding: var(--sp-4);
  display: flex;
  flex-direction: column;
  gap: var(--sp-3);
  color: var(--text);
  border: 1px solid var(--hairline);
  border-radius: var(--r-lg);
  box-shadow: var(--shadow-lg);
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
.tc-panel > * { flex-shrink: 0; }
.tc-dock:focus-visible, .tc-panel :focus-visible { outline: 2px solid var(--accent-sapphire); outline-offset: -2px; }
.tc-detail .tc-error, .tc-result { max-width: none; white-space: pre-wrap; overflow-wrap: anywhere; }
.tc-head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); }
.tc-head-ic { color: var(--accent-sky); display: grid; place-items: center; }
.tc-count { color: var(--text3); font-size: var(--fs-xs); font-family: var(--font-num); }
.tc-grow { flex: 1; }
.tc-controls { display: flex; flex-wrap: wrap; gap: var(--sp-1); }
.tc-tools { display: flex; flex-wrap: wrap; gap: var(--sp-1); align-items: center; }
.tc-search { flex: 1 1 100px; min-width: 0; height: 28px; padding: 0 9px; border: 1px solid var(--hairline); border-radius: var(--r-sm); background: var(--surface); color: var(--text); font-size: var(--fs-xs); outline: none; }
.tc-search:focus { border-color: color-mix(in srgb, var(--accent-sky) 45%, var(--hairline)); }
.tc-kind-select { height: 28px; max-width: 108px; padding: 0 6px; border: 1px solid var(--hairline); border-radius: var(--r-sm); background: var(--surface); color: var(--text2); font-size: var(--fs-xs); }
.tc-result { color: var(--text2); font-size: var(--fs-xs); font-family: var(--font-num); word-break: break-all; }
.tc-tabs { display: flex; flex-wrap: wrap; gap: var(--sp-1); border-bottom: 1px solid var(--hairline); padding-bottom: var(--sp-1); }
.tc-tabs button { border: 0; background: transparent; color: var(--text3); padding: var(--sp-1) var(--sp-2); border-radius: var(--r-sm); font-size: var(--fs-xs); }
.tc-tabs button.on { color: var(--text); background: color-mix(in srgb, var(--accent-sapphire) 12%, var(--surface)); }
.tc-tabs i { font-style: normal; color: var(--accent-sky); margin-left: 3px; }
.tc-empty { color: var(--text3); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: var(--sp-2); padding: 44px var(--sp-4); text-align: center; }
.tc-empty-ic { width: 48px; height: 48px; border-radius: var(--r-lg); display: grid; place-items: center; color: var(--accent); background: color-mix(in srgb, var(--accent) 8%, var(--surface)); border: 1px solid var(--hairline); box-shadow: var(--sh-1); }
.tc-empty b { color: var(--text2); font-size: var(--fs-sm); font-weight: 600; }
.tc-empty-hint { font-size: var(--fs-xs); color: var(--text3); }
.tc-refresh:hover svg { transform: rotate(120deg) scale(1.08); }
.tc-list { display: flex; flex-direction: column; gap: var(--sp-2); }
.tc-item { display: flex; flex-direction: column; gap: var(--sp-1); padding: var(--sp-2); border: 1px solid var(--hairline); border-radius: var(--r-md); background: var(--surface); }
.tc-item.expanded { border-color: color-mix(in srgb, var(--accent-sky) 26%, var(--hairline)); }
.tc-main { display: flex; align-items: center; gap: var(--sp-2); width: 100%; border: 0; background: transparent; padding: 0; text-align: left; cursor: pointer; color: var(--text); }
.tc-kind { width: 22px; height: 22px; border-radius: var(--r-sm); display: grid; place-items: center; color: var(--accent-sky); background: color-mix(in srgb, var(--accent-sapphire) 10%, var(--surface-soft)); flex: none; }
.tc-title-wrap { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 1px; }
.tc-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs-sm); color: var(--text); }
.tc-sub { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text3); font-size: var(--fs-xs); font-family: var(--font-num); }
.tc-status { color: var(--text3); font-size: var(--fs-xs); flex: none; }
.tc-status.st-running { color: var(--accent-sky); }
.tc-status.st-error { color: var(--t-err); }
.tc-status.st-done { color: var(--t-ok); }
.tc-bar { height: 3px; background: var(--surface-soft); border-radius: var(--r-sm); overflow: hidden; }
.tc-bar i { display: block; height: 100%; background: linear-gradient(90deg, var(--accent-sapphire), var(--accent-sky)); transform-origin: left center; transition: transform var(--dur-1) linear; }
.tc-plugin-review { white-space: normal; overflow-wrap: anywhere; max-height: 4em; overflow: hidden; }
.tc-foot { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); color: var(--text3); font-size: var(--fs-xs); font-family: var(--font-num); }
.tc-error { color: var(--t-err); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 220px; }
.tc-detail { border-top: 1px solid var(--hairline); padding-top: var(--sp-2); display: flex; flex-direction: column; gap: 3px; }
.tc-log { color: var(--text3); font-size: var(--fs-xs); font-family: var(--font-num); line-height: 1.5; word-break: break-all; }
.tc-log-actions { display: flex; justify-content: flex-end; margin-top: var(--sp-1); }
</style>
