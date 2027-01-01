<script setup>
import NativeDettatoImport from '../components/models/NativeDettatoImport.vue';
import {guideActions} from '../core/guide_actions.js';
// 模型管理：独立页面，卡片式管理全部模型（转录 / 人声分离 / 其它）
// - 卡片：用处 + 架构徽标 + 大小 + 状态
// - 点击卡片 → 右侧详情抽屉（含下载/删除）
import { probeTranscription } from '../core/transcribe-probe.js';
import { rememberModelRun, modelBytes, modelStatus, progressAfter, visibleModels, withModelRuns } from '../core/resource-models.js';
import { nextTick, ref, reactive, computed, watch, onMounted, onBeforeUnmount } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Icon from '../components/Icon.vue';
import DiffSingerCatalog from './DiffSingerCatalog.vue';
import ScoreEngines from '../components/models/ScoreEngines.vue';
import GptVoices from '../components/models/GptVoices.vue';
import AudioSources from '../components/models/AudioSources.vue';
import AudioCompatibility from '../components/models/AudioCompatibility.vue';
import { audioFormats } from '../core/audio_compatibility750.js';
import { audioSources } from '../core/audio_sources750.js';
import RvcModelPanel from '../components/cover/RvcModelPanel.vue';
import AceComposeModels from '../components/models/AceComposeModels.vue';
import { useAppStore } from '../stores/app';
import { t } from '../core/i18n.js';
import { confirmModelDownload } from '../core/model-terms.js';

const app = useAppStore();
const toast = (m, type) => app.toast(m, type);
const bridge = window.fuBridge;

const scoreEngines = ref(null);
const kinds = ['transcribe', 'omr', 'separate', 'other', 'gpt'];
const TABS = computed(() => [
  { id: 'all', label: t('全部模型'), ic: 'layers' },
  { id: 'transcribe', label: t('转录模型'), ic: 'transcribe' },
  { id: 'omr', label: t('识谱'), ic: 'scan' },
  { id: 'separate', label: t('人声分离'), ic: 'splitAudio' },
  { id: 'other', label: t('修复·VR'), ic: 'box' },
  { id: 'ds', label: t('声库 · DiffSinger'), ic: 'spark' },
  { id: 'rvc', label: t('翻唱 · RVC'), ic: 'mic' },
  { id: 'gpt', label: t('语音 · GPT-SoVITS'), ic: 'render' },
  { id: 'ace', label: t('作曲'), ic: 'spark' },
  { id: 'sources', label: t('更多音源'), ic: 'performance' },
  { id: 'compatibility', label: t('兼容性'), ic: 'info' },
]);
const route=useRoute();
const router=useRouter();
const curTab=ref('transcribe');
function openCatalog(value) {
  const id=String(value||'');
  if (['utau','tuning','models','diffsinger'].includes(id)) curTab.value='ds';
  else curTab.value=TABS.value.some(s=>s.id===id) ? id : 'transcribe';
}
watch(()=>route.query.m,openCatalog,{immediate:true});
function selectCategory(id) {
  openCatalog(id);
  router.replace({query:{...route.query,tab:'model',m:id}});
}
async function showTransfers(){
  selectCategory('all');
  await nextTick();
  resetFilters();
  stateFilter.value='active';
}
const listKind=computed(()=>curTab.value);
const showGrid=computed(()=>curTab.value==='all'||kinds.includes(curTab.value));

/* ---------------- 模型列表与进度 ---------------- */
const list = ref([]);
const prog = reactive({});            // id -> {active, percent, speed, received, total, done, error}
const loading = ref(false);
const detail = ref(null);             // 当前选中模型（详情抽屉）

const query = ref('');
const stateFilter = ref('all');
const archFilter = ref('');
const compact = ref(false);
const order = ref('default');
const catalog = computed(() => list.value.filter(m=>kinds.includes(m.kind)));
const category = computed(() => listKind.value === 'all' ? catalog.value : list.value.filter(m => m.kind === listKind.value));
const installed = computed(()=>category.value.filter(m=>m.exists));
// 识谱页签顶部另有引擎卡片（未筛选时挂载），指标把它们一并算入，与左侧徽标保持一致。
const OMR_ENGINE_FALLBACK_TOTAL = 3; // 内置识谱 + Audiveris + homr（ScoreEngines 未挂载时的兜底）
const omrEngineStats = computed(()=>{
  if (listKind.value !== 'omr') return { total: 0, installed: 0 };
  const api = scoreEngines.value;
  const s = api && typeof api.getStats === 'function' ? api.getStats() : null;
  return s && s.total ? s : { total: OMR_ENGINE_FALLBACK_TOTAL, installed: 0 };
});
const omrEngineTotal = computed(()=>listKind.value === 'omr' ? omrEngineStats.value.total : OMR_ENGINE_FALLBACK_TOTAL);
const installedCount = computed(()=>installed.value.length + omrEngineStats.value.installed);
const totalCount = computed(()=>category.value.length + omrEngineStats.value.total);
const footprint = computed(()=>installed.value.reduce((n,m)=>n+modelBytes(m),0));
const activeCount = computed(()=>catalog.value.filter(m=>prog[m.id]?.active).length);
const filtered = computed(()=>!!(query.value || archFilter.value || stateFilter.value!=='all'));
const stateLabels=computed(()=>({
  installed:t('已安装'), available:t('可下载'), repair:t('需要修复'), external:t('外部来源'),
  missing:t('缺失'), active:t('下载中'),verified:t('文件已校验'),untried:t('待试运行'),ready:t('运行通过'),attention:t('上次运行异常')
}));
const stateOf=m=>modelStatus(m,prog[m.id]);
const architectures = computed(() => [...new Set(category.value.map(m => m.arch).filter(Boolean))]);
function resetFilters() {
  query.value = '';
  stateFilter.value = 'all';
  archFilter.value = '';
}
watch(listKind, resetFilters);
const tabbedList = computed(()=>visibleModels(category.value,prog,{
  arch:archFilter.value, state:stateFilter.value, query:query.value, sort:order.value
}));
function countFor(tb) {
  if (tb === 'all') return catalog.value.length;
  if (tb === 'ds' || tb === 'rvc' || tb === 'ace') return null;
  if (tb === 'sources') return audioSources.length;
  if (tb === 'compatibility') return audioFormats.length;
  // 识谱页签除模型列表外还有顶部「识谱引擎」卡片（内置识谱 / Audiveris / homr），一并计入。
  if (tb === 'omr') return list.value.filter(m => m.kind === tb).length + omrEngineTotal.value;
  return list.value.filter(m => m.kind === tb).length;
}

function kindIcon(m) { return m.kind === 'omr' ? 'scan' : m.kind === 'separate' ? 'splitAudio' : (m.kind === 'tts' || m.kind === 'rvc') ? 'mic' : m.kind === 'transcribe' ? 'transcribe' : 'model'; }
/** kind → 给用户看的分类名（详情抽屉用）。
 *  ★ 新增 kind **必须**来这里加一行 —— 漏了会把它显示成「修复工具」，
 *    分类名写错比不显示更糟。 */
function kindLabel(k) {
  if (k === 'separate') return t('人声分离');
  if (k === 'transcribe') return t('转录模型');
  if (k === 'omr') return t('识谱');
  if (k === 'tts') return t('音色');
  if (k === 'rvc') return t('RVC 模型');
  if (k === 'gpt') return 'GPT-SoVITS';
  return t('修复工具');
}
/** 外部门户（论坛 / 网盘 / Spaces）：不能一键下载，只把用户送去该去的地方 */
function openExternal(m) {
  if (!m || !m.url) return;
  try { if (bridge.openExternal) bridge.openExternal(m.url); else window.open(m.url, '_blank'); } catch (e) {}
}

function human(n) {
  if (!n) return '—';
  if (n >= 1e9) return (n / 1e9).toFixed(2) + ' GB';
  if (n >= 1e6) return (n / 1e6).toFixed(0) + ' MB';
  if (n >= 1e3) return (n / 1e3).toFixed(0) + ' KB';
  return n + ' B';
}
function speedTxt(bps) {
  if (!bps) return '';
  return bps >= 1e6 ? (bps / 1e6).toFixed(1) + ' MB/s' : (bps / 1e3).toFixed(0) + ' KB/s';
}

let request=0;
async function refresh() {
  if (!bridge || !bridge.modelList) return;
  const seq=++request;
  scoreEngines.value?.refresh();
  try {
    loading.value=true;
    const rows=(await bridge.modelList())||[];
    // A newer progress event may already have requested another list. Return
    // this response to the caller even when only the newer list may be painted.
    if(seq!==request)return rows;
    list.value=withModelRuns(rows);
    for (const m of rows) {
      if (m.active && !prog[m.id]?.active) prog[m.id]={active:true,percent:0};
      else if (!m.active && prog[m.id]?.active && !pending.has(m.id)) delete prog[m.id];
    }
    if (detail.value) detail.value = list.value.find(m => m.id === detail.value.id) || null;
    return rows;
  } catch { if (seq === request) toast(t('加载失败'), 'warn'); }
  finally { if (seq === request) loading.value=false; }
}
const pending = new Set();
const probeId=ref('');
const probeText=ref('');
async function testBuiltin(m) {
  if (probeId.value || m.id!=='dettato' || !m.verified || !bridge?.reviewClip) return;
  probeText.value='';
  const id='review-check-'+crypto.randomUUID();
  probeId.value=id;
  try {
    const r=await probeTranscription(bridge,id);
    if (r.canceled) return;
    if (r.ok) {
      rememberModelRun(m,r.execution);
      probeText.value=[t('试运行通过'),r.execution.device.toUpperCase(),(r.ms/1000).toFixed(1)+' s'].join(' · ');
    } else {
      rememberModelRun(m,null,r.issue);
      probeText.value=t('试运行失败')+(r.issue?' · '+r.issue:'');
    }
    await refresh();
  } catch {
    probeText.value=t('试运行失败');
  } finally { probeId.value=''; }
}
function setProg(p) {
  prog[p.id] = progressAfter(prog[p.id],p);
}
function onProgress(p) {
  if (!p || !p.id) return;
  setProg(p);
  if ((p.done || p.canceled) && !pending.has(p.id) && list.value.some(m => m.id === p.id)) refresh();
}

/* ---------------- 下载 ---------------- */
async function startDownload(m) {
  if (!bridge || !bridge.modelDownload || m.downloadable===false || pending.has(m.id)) return;
  if(m.builtin && m.needsRepair && !await app.confirmDialog({title:m.name,msg:t('只联网修复损坏或缺失的组件')+' · '+human(m.downloadBytes),okText:t('修复')}))return;
  const role=m.termsRequired || m.id.startsWith('gsv_voice_');
  if (!await confirmModelDownload(app,m,t)) return;
  if (pending.has(m.id)) return;
  pending.add(m.id);
  if (prog[m.id]?.active) { pending.delete(m.id); return; }
  prog[m.id] = { active: true, percent: 0, speed: 0, received: 0, total: 0 };
  const guide=guideActions.followJob('resources.install',m.id,'模型正在下载，完成校验后再继续。');
  bridge.modelDownload(m.id, m.kind === 'gpt' ? undefined : 'huggingface', role).then(async r => {
    prog[m.id] = { active: false, percent: r?.ok ? 100 : 0, done: !!r?.ok, speed: 0 };
    if (!r?.canceled && !r?.ok) { prog[m.id].error = (r && r.error) || t('下载失败'); prog[m.id].done = false; }
    const refreshed=await refresh();
    if(r?.ok&&refreshed?.some(v=>v.id===m.id&&v.exists&&!v.needsRepair&&(!v.builtin||v.verified)))guide('',true);
    else if(r?.ok&&!refreshed)guide('打开模型详情，确认文件校验状态。',false,true);
    else guide('下载未完成。可检查资源中心的错误提示并重试。',false,true);
  }).catch(e => {
    guide('下载未完成。可检查资源中心的错误提示并重试。',false,true);
    prog[m.id] = { active: false, done: false, error: String((e && e.message) || e) };
  }).finally(()=>pending.delete(m.id));
}
function cancelDownload(id) {
  if (bridge && bridge.modelCancel) bridge.modelCancel(id);
}
function deleteModel(m) {
  if (!bridge || !bridge.modelDelete) return;
  if (!window.confirm(t('删除模型「') + m.name + t('」？'))) return;
  bridge.modelDelete(m.id).then(r => {
    if (!r?.ok) throw new Error(r?.error || t('删除失败'));
    delete prog[m.id];
    refresh();
    toast(t('已删除'), 'ok');
  }).catch(e => toast(e?.message || t('删除失败'), 'warn'));
}

/* ---------------- 运行时包（2026-10-21 统一下载/管理通道） ----------------
 * hFT-Transformer / YourMT3+ / MIROS 都是「解包型」条目：主进程
 * main/models.js 的 installUnpackEntry 统一处理（下载 → 校验 → 解包 →
 * unpackMarker 验收 → 清理临时产物），界面这里只负责把形态说清楚。 */
const RUNTIME_BUNDLE_IDS = ['hft_transformer', 'yourmt3', 'miros'];
function isRuntimeBundle(m) {
  return !!m && (RUNTIME_BUNDLE_IDS.indexOf(m.id) >= 0 || !!m.unpack);
}
/** 分卷描述：有 partSizes 按实际大小算，没有再只报片数（不再硬编码 25MB）。 */
function partsText(m) {
  const n = Number(m && m.parts) || 0;
  if (!n) return '';
  const sizes = (m && m.partSizes) || [];
  if (sizes.length === n) {
    const each = sizes[0];
    // 末片通常小一截，均片大小时给范围
    const min = Math.min.apply(null, sizes);
    const max = Math.max.apply(null, sizes);
    const one = human(min);
    return n + ' × ~' + one + (max !== min ? '（合计 ' + human(sizes.reduce((a, b) => a + b, 0)) + '）' : '');
  }
  return String(n);
}

/* ---------------- 下载详情抽屉（下载进度通知已移到全局顶部） ---------------- */
const dismiss=ref(null);
let trigger;
function showDetail(m,event){
  trigger=event.currentTarget;
  detail.value=m;
  if(m.exists&&!m.needsRepair&&(!m.builtin||m.verified))guideActions.follow('resources.install',m.id,'',true);
  nextTick(()=>dismiss.value?.focus());
}
function closeDetail() {
  detail.value=null;
  nextTick(()=>trigger?.focus());
}
function wrapFocus(event){
  const nodes=event.currentTarget.querySelectorAll('button:not(:disabled)');
  const first=nodes[0], last=nodes[nodes.length-1];
  if (event.shiftKey && event.target===first) {event.preventDefault();last?.focus();}
  if (!event.shiftKey && event.target===last) {event.preventDefault();first?.focus();}
}

/* ---------------- 生命周期 ---------------- */
let off = null;
onMounted(async () => {
  if (bridge && bridge.onModelProgress) off = bridge.onModelProgress(onProgress);
  await refresh();

});
onBeforeUnmount(() => { if (off) try { off(); } catch (e) {} });
</script>

<template>
  <div class="page page-flat vm-page">
    <nav class="vm-rail" :aria-label="t('模型分类')">
      <div class="vm-tabs">
        <button v-for="tb in TABS" :key="tb.id" class="vm-tab" :data-guide="'vm-tab-' + tb.id"
                :aria-current="curTab === tb.id ? 'page' : undefined" :class="{ active: curTab === tb.id }" @click="selectCategory(tb.id)">
          <Icon :name="tb.ic" :size="16" /><span>{{ tb.label }}</span><span v-if="countFor(tb.id) != null" class="tb-cnt">{{ countFor(tb.id) }}</span>
        </button>
      </div>
      <button v-if="activeCount" class="vm-activity" @click="showTransfers">
        <Icon name="download" :size="15" />{{ t('下载中') }}<b>{{activeCount}}</b>
      </button>
    </nav>
    <section class="vm-main">
      <div class="vm-heading">
        <strong>{{ TABS.find(tb=>tb.id===curTab)?.label }}</strong>
        <template v-if="showGrid">
          <span class="vm-metric">{{ t('已安装') }} {{installedCount}} / {{totalCount}}</span>
          <span v-if="footprint" class="vm-metric vm-size" :title="t('本类已安装文件')">{{human(footprint)}}</span>
          <span class="vm-grow"></span>
          <button class="icon-btn" @click="refresh" :disabled="loading" :title="t('刷新')" :aria-label="t('刷新')"><Icon name="refresh" :size="15" /></button>
          <button class="icon-btn" :title="compact?t('卡片视图'):t('列表视图')" :aria-label="compact?t('卡片视图'):t('列表视图')" @click="compact=!compact">
            <Icon :name="compact?'panel':'list'" :size="16" />
          </button>
        </template>
      </div>
    <div :key="curTab" class="vm-tab-body">
    <AudioCompatibility v-if="curTab === 'compatibility'" @catalog="selectCategory" />
    <AudioSources v-else-if="curTab === 'sources'" />
    <DiffSingerCatalog v-else-if="curTab === 'ds'" />
    <RvcModelPanel v-else-if="curTab === 'rvc'" />
    <AceComposeModels v-else-if="curTab === 'ace'" />
    <div v-else class="vm-filter">
      <label class="vm-search">
        <Icon name="search" :size="15" />
        <input data-guide="model-search" :data-guide-matches="tabbedList.length" v-model="query" type="search" :placeholder="t('搜索名称、用途、架构或来源')" :aria-label="t('搜索名称、用途、架构或来源')">
      </label>
      <select v-model="archFilter" :aria-label="t('全部架构')">
        <option value="">{{ t('全部架构') }}</option>
        <option v-for="arch in architectures" :key="arch" :value="arch">{{ arch }}</option>
      </select>
      <select v-model="stateFilter" :aria-label="t('全部状态')">
        <option value="all">{{ t('全部状态') }}</option>
        <option v-for="state in ['ready','verified','untried','attention']" :key="state" :value="state">{{ stateLabels[state] }}</option>
        <option value="installed">{{ t('已安装') }}</option>
        <option value="available">{{ t('可下载') }}</option>
        <option value="active">{{ t('下载中') }}</option>
        <option value="repair">{{ t('需要修复') }}</option>
        <option value="external">{{ t('外部来源') }}</option>
      </select>
      <select v-model="order" :aria-label="t('排序')">
        <option value="default">{{t('默认排序')}}</option>
        <option value="size">{{t('容量从大到小')}}</option>
        <option value="name">{{t('名称')}}</option>
      </select>
      <button v-if="filtered" type="button" class="btn sm ghost" @click="resetFilters">{{ t('清除筛选') }}</button>
      <span v-if="filtered" class="vm-count" aria-live="polite">{{ tabbedList.length }} / {{ category.length }}</span>
    </div>
      <ScoreEngines v-if="listKind==='omr' && !filtered" ref="scoreEngines" />
      <GptVoices v-if="listKind==='gpt' && !filtered" :models="category" :progress="prog" @download="startDownload" @cancel="cancelDownload" />
      <div v-if="showGrid" class="vm-grid" :key="listKind" :class="{ compact }" :aria-busy="loading">
        <article v-for="m in tabbedList" :key="m.id" class="vm-card" :data-guide-model-id="m.id" :data-guide-verified="!!m.verified" :data-guide-builtin="!!m.builtin" :class="{down:prog[m.id]?.active}">
          <button type="button" class="vm-open" @click="showDetail(m, $event)" :title="m.use || m.note || m.name" aria-haspopup="dialog">
            <span class="vm-ic"><Icon :name="kindIcon(m)" :size="17"/></span>
            <span class="vm-identity"><strong :title="m.name">{{m.name}}</strong><small><template v-if="m.builtin">{{t('内置')}} · </template>{{m.arch || kindLabel(m.kind)}}</small></span>
            <Icon class="vm-next" name="chevron" :size="13"/>
          </button>
          <span class="vm-use" :title="m.use || m.note">{{m.use || m.note}}</span>
          <div class="vm-foot">
            <span class="vm-state" :data-state="stateOf(m)">
              <i></i>{{stateOf(m)==='active' ? (prog[m.id].percent || 0)+'%' : stateLabels[stateOf(m)]}}
            </span>
            <span v-if="!m.external" class="vm-size">{{ human(prog[m.id]?.active ? prog[m.id].total || modelBytes(m) : modelBytes(m)) }}</span>
            <button v-if="m.external" class="btn sm" @click="openExternal(m)">{{t('打开来源')}}</button>
            <button v-else-if="prog[m.id]?.active" class="btn sm" @click="cancelDownload(m.id)">{{ t('取消') }}</button>
            <button v-else-if="(m.needsRepair || !m.exists) && m.downloadable !== false" class="btn sm vm-get" @click="startDownload(m)">
              <Icon name="download" :size="13"/>{{m.needsRepair?t('修复'):prog[m.id]?.error?t('重试'):t('下载')}}
            </button>
            <button v-else class="btn sm ghost" @click="showDetail(m,$event)">{{t('详情')}}</button>
          </div>
          <small v-if="prog[m.id]?.active && prog[m.id]?.host" class="muted">{{prog[m.id].host}} {{prog[m.id].transport==='node'?t('直连'):prog[m.id].transport==='chromium'?t('系统网络'):''}} · {{human(prog[m.id].speed || 0)}}/s</small>
          <div v-if="prog[m.id]?.error" class="vm-error" role="alert" :title="prog[m.id].error">{{prog[m.id].error}}</div>
          <progress v-if="prog[m.id]?.active" class="vm-progress" max="100" :value="prog[m.id].percent || 0" :aria-label="m.name"></progress>
        </article>
        <div v-if="!tabbedList.length" class="vm-empty" role="status">
          <Icon :name="loading?'refresh':'search'" :size="24"/>
          <b>{{loading ? t('正在加载…') : category.length ? t('没有匹配的模型') : t('该分类暂无模型')}}</b>
          <button v-if="!loading && filtered" class="btn sm" @click="resetFilters">{{t('清除筛选')}}</button>
        </div>
      </div>
    </div>
    </section>

    <Teleport to="body">
    <!-- Remove immediately on Escape, including for hidden windows with paused animation frames. -->
      <div v-if="detail" class="vm-scrim" @click.self="closeDetail">
        <div class="vm-drawer" role="dialog" aria-modal="true" :aria-label="detail.name" @keydown.esc.stop="closeDetail" @keydown.tab="wrapFocus">
          <div class="vm-drawer-head">
            <span class="dm-ic"><Icon :name="kindIcon(detail)" :size="16" /></span>
            <div class="dm-title">
              <b>{{ detail.name }}</b>
              <small>{{ detail.arch }} · {{ kindLabel(detail.kind) }}</small>
            </div>
            <button ref="dismiss" class="icon-btn" :aria-label="t('关闭')" style="margin-left:auto" @click="closeDetail"><Icon name="close" :size="15" /></button>
          </div>

          <div class="vm-drawer-body">
            <div class="vm-hero">
              <div class="hero-use">{{ detail.use || detail.note || '—' }}</div>
            </div>
            <div class="vm-meta">
              <div class="meta-row"><span class="meta-k">{{ t('架构') }}</span><span>{{ detail.arch || '—' }}</span></div>
              <div class="meta-row"><span class="meta-k">{{ t('分类') }}</span><span>{{ kindLabel(detail.kind) }}</span></div>
              <div class="meta-row"><span class="meta-k">{{ t('大小') }}</span><span>{{ human(modelBytes(detail)) }}</span></div>
              <div v-if="detail.builtin" class="meta-row"><span class="meta-k">{{t('内置')}}</span><span>{{ human(detail.bundleBytes) }} · {{t('本地')}} {{human(detail.userBytes)}} · SHA-256 {{detail.components - detail.missing.length}}/{{detail.components}}</span></div>
              <div v-if="detail.license || (detail.termsRequired && detail.homepage)" class="meta-row">
                <span class="meta-k">{{t('使用条款')}}</span>
                <button v-if="detail.homepage" class="btn ghost sm" @click="openExternal({url:detail.homepage})">{{ detail.license || t('打开来源') }} ↗</button>
                <span v-else>{{detail.license}}</span>
              </div>
              <div v-if="detail.repo" class="meta-row"><span class="meta-k">{{ t('来源') }}</span><span class="mono">{{ detail.repo }}</span></div>
              <!-- ★ 2026-10-21：分卷大小不再硬编码 25MB —— MIROS 的分片是 ~900MB/片，
                   写死会让用户以为下 6×25MB。有 partSizes 就按实际算，没有再只报片数。 -->
              <div v-if="detail.parts" class="meta-row"><span class="meta-k">{{ t('分卷') }}</span><span>{{ partsText(detail) }}</span></div>
              <!-- 运行时包（hFT / YourMT3+ / MIROS）：解包型条目，下的是「运行时 + 权重」一整套 -->
              <div v-if="isRuntimeBundle(detail)" class="meta-row"><span class="meta-k">{{ t('类型') }}</span><span>{{ t('运行时包（含依赖 + 权重，解包后即用）') }}</span></div>
            </div>
            <p v-if="detail.run" class="vm-note" data-model-last-run>{{t('上次运行')}} · {{ new Date(detail.run.time).toLocaleString() }} · {{detail.run.problem||detail.run.device?.toUpperCase()||t('运行通过')}}</p>
          <p v-if="detail.builtin && detail.missing.length" class="vm-note">{{ detail.missing.join(' · ') }}</p>
          <p v-if="detail.builtin && detail.verified" class="vm-note" role="status">{{ probeId?t('试运行中'):probeText||t('用内置短音验证转录，不读取曲库。') }}</p>
          <p v-if="detail.verified" class="vm-note">{{t('文件已校验')}}<template v-if="!detail.run && detail.kind==='transcribe'"> · {{t('待试运行')}}</template></p>
          <p v-if="detail.use && detail.note && detail.use!==detail.note" class="vm-note">{{ detail.note }}</p>

            <div v-if="prog[detail.id] && prog[detail.id].active" class="vm-prog-box">
              <div class="vm-prog-bar"><i :style="{ transform: 'scaleX(' + (((prog[detail.id].percent || 0)) / 100) + ')' }"></i></div>
              <div class="vm-prog-txt">
                <span class="pc">{{ (prog[detail.id].percent || 0) }}%</span>
                <span v-if="prog[detail.id].host">{{prog[detail.id].host}} {{prog[detail.id].transport==='node'?t('直连'):prog[detail.id].transport==='chromium'?t('系统网络'):''}}</span>
                <span v-if="prog[detail.id].speed">⚡ {{ speedTxt(prog[detail.id].speed) }}</span>
                <span>{{ human(prog[detail.id].received) }} / {{ human(prog[detail.id].total) }}</span>
              </div>
            </div>
            <div v-if="prog[detail.id] && prog[detail.id].error" class="vm-err">{{ prog[detail.id].error }}</div>
          </div>

          <div class="vm-drawer-foot">
            <div v-if="detail.type==='native-cli' && !prog[detail.id]?.active" class="df-group">
              <button v-if="!detail.exists || detail.needsRepair" class="btn sm primary" @click="startDownload(detail)">{{ t('下载') }}</button>
              <NativeDettatoImport @installed="refresh"/>
              <button v-if="detail.exists" class="btn sm ghost danger" @click="deleteModel(detail)">{{t('卸载引擎，保留权重')}}</button>
            </div>
            <div v-else-if="detail.external" class="df-group">
              <button class="btn sm primary" @click="openExternal(detail)">{{ t('打开来源') }}</button>
            </div>
            <div v-else-if="detail.downloadable===false" class="df-group">{{stateLabels[stateOf(detail)]}}</div>
            <div v-else-if="!(prog[detail.id] && prog[detail.id].active)" class="df-group">
              <button v-if="detail.builtin && detail.verified && bridge?.reviewClip" class="btn sm primary" @click="probeId?bridge.cancel?.(probeId):testBuiltin(detail)">{{probeId?t('取消'):t('试运行')}}</button>
            <button v-if="detail.exists && !detail.bundled" class="btn sm ghost danger" @click="deleteModel(detail)">{{ t('删除') }}</button>
              <button v-if="!detail.builtin || !detail.exists" class="btn sm primary" @click="startDownload(detail)">{{ detail.type==='ghsplit'||detail.type==='pack' ? detail.exists||detail.needsRepair ? t('校验并补齐') : t('下载') : detail.exists ? t('重新下载') : t('下载') }}</button>
            </div>
            <button v-else class="btn sm ghost danger" @click="cancelDownload(detail.id)">{{ t('取消下载') }}</button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>

.vm-page { display:grid; grid-template-columns: 184px minmax(0,1fr); align-items:start; gap:var(--sp-4); padding:0; }
.vm-rail { display:grid; gap:var(--sp-2); position:sticky; top:var(--sp-2); min-width:0; padding:var(--sp-2); border:1px solid var(--hairline); background:var(--surface); border-radius:var(--r-lg); }
.vm-tabs { display:grid; gap:var(--sp-1); }
.vm-tab,.vm-activity { display:flex; align-items:center; gap:var(--sp-2); border:0; background:transparent; color:var(--text2); font-size:var(--fs-sm); cursor:pointer; padding:10px; border-radius:var(--r-md); text-align:start; line-height:1.35; }
.vm-tab svg,.vm-activity svg,.vm-open svg { flex:none; }
.vm-tab:hover,.vm-activity:hover { background:var(--surface-soft); color:var(--text); }
.vm-tab.active,.vm-get.btn { color:var(--accent); background:color-mix(in srgb,var(--accent) 10%,var(--surface)); font-weight:600; }
.vm-activity { border-top:1px solid var(--hairline); color:var(--accent); }
.vm-tab span:not(.tb-cnt) { overflow-wrap:anywhere; }
.tb-cnt,.vm-activity b { margin-inline-start:auto; font-size:var(--fs-xs); font-variant-numeric:tabular-nums; }
.vm-main { min-width:0; container: catalog / inline-size; }
.vm-tab-body { animation: fu-reveal-up var(--spring-dur-base, var(--dur-base)) var(--spring-ease-base, var(--ease)) backwards; }
.vm-heading { display:flex; align-items:center; flex-wrap:wrap; gap:var(--sp-2); min-height:36px; margin-bottom:var(--sp-3); }
.vm-heading strong { font-size:var(--fs-lg); margin-inline-end:var(--sp-1); }
.vm-metric { color:var(--text2); font-size:var(--fs-xs); white-space:nowrap; }
.vm-filter { display:flex; flex-wrap:wrap; gap:var(--sp-2); align-items:center; margin-bottom:var(--sp-3); }
.vm-filter select,.vm-search { min-width:0; min-height:34px; border:1px solid var(--hairline); padding:0 9px; background:var(--surface); color:var(--text2); border-radius:var(--r-md); font-size:var(--fs-sm); }
.vm-search { flex:1 1 210px; display:flex; align-items:center; gap:var(--sp-2); }
.vm-search:focus-within { border-color:var(--accent); }
.vm-search input { color:var(--text); min-width:0; flex:1; padding:0; border:none; outline:none; box-shadow:none; background:transparent; }
.vm-filter select { max-width:145px; flex:0 1 auto; text-overflow:ellipsis; }
.vm-count { font-size:var(--fs-xs); font-variant-numeric:tabular-nums; color:var(--text2); white-space:nowrap; }
.vm-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(min(100%,258px),1fr)); gap:var(--sp-3); animation: fu-reveal-up var(--spring-dur-base, var(--dur-base)) var(--spring-ease-base, var(--ease)) backwards; }
.vm-card { position:relative; overflow:hidden; min-width:0; padding:var(--sp-3); background:var(--surface); border:1px solid var(--hairline); border-radius:var(--r-lg); display:flex; flex-direction:column; gap:var(--sp-2);
  transition: transform var(--spring-dur-base, var(--dur-base)) var(--spring-ease-base, var(--ease)),
              box-shadow var(--spring-dur-base, var(--dur-base)) var(--spring-ease-base, var(--ease)),
              border-color var(--spring-dur-base, var(--dur-base)) var(--spring-ease-base, var(--ease)); }
.vm-card:hover { transform: translate3d(0, -3px, 0); box-shadow: var(--sh-2); }
.vm-card:hover,.vm-card:focus-within,.vm-card.down { border-color:color-mix(in srgb,var(--accent) 45%,var(--hairline)); }
.vm-open { display:flex; align-items:center; gap:var(--sp-2); min-width:0; cursor:pointer; text-align:left; color:var(--text); background:transparent; padding:1px; border:0; border-radius:var(--r-sm); }
.vm-ic { height:32px; width:32px; border-radius:var(--r-md); flex:none; display:grid; place-items:center; background:color-mix(in srgb,var(--accent) 10%,var(--surface)); color:var(--accent); }
.vm-identity { display:grid; gap:2px; min-width:0; flex:1; }
.vm-identity strong,.vm-identity small,.vm-error { white-space:nowrap; text-overflow:ellipsis; overflow:hidden; }
.vm-identity strong { font-size:var(--fs-md); font-weight:600; line-height:1.4; }
.vm-identity small,.vm-next,.vm-size { color:var(--text2); font-size:var(--fs-xs); font-variant-numeric:tabular-nums; }
.vm-use { font-size:var(--fs-sm); line-height:1.5; color:var(--text2); overflow-wrap:anywhere; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }
.vm-foot { display:flex; flex-wrap:wrap; align-items:center; gap:var(--sp-2); margin-top:auto; padding-top:var(--sp-2); border-top:1px solid var(--hairline); }
.vm-foot .btn { margin-left:auto; gap:var(--sp-1); }
.vm-state { font-size:var(--fs-xs); display:inline-flex; align-items:center; gap:var(--sp-1); color:var(--text2); }
.vm-state i { width:6px; height:6px; border-radius:50%; background:currentColor; }
.vm-state[data-state=installed] { color:var(--t-ok); }
.vm-state[data-state=active] { color:var(--accent); }
.vm-state[data-state=repair],.vm-state[data-state=missing],.vm-error { color:var(--t-err); }
.vm-error { font-size:var(--fs-xs); grid-column:1/-1; }
.vm-progress { position:absolute; inset:auto 0 0; height:3px; width:100%; border:0; appearance:none; }
.vm-progress::-webkit-progress-bar { background:var(--surface-soft); }
.vm-progress::-webkit-progress-value { background:var(--accent); }
.vm-grid.compact { grid-template-columns:minmax(0,1fr); gap:var(--sp-1); }
.compact .vm-card { display:grid; align-items:center; grid-template-columns:minmax(0,1fr) minmax(0,1fr) 215px; gap:var(--sp-3); padding:9px var(--sp-3); border-radius:var(--r-md); }
.compact .vm-foot { border:0; margin:0; padding:0; }
.compact .vm-next { display:none; }
.vm-empty { grid-column:1/-1; padding:46px 6px; display:grid; justify-items:center; gap:var(--sp-3); color:var(--text2); }
@container catalog (max-width:675px) {
  .vm-search { flex-basis:100%; }
  .vm-filter select { flex:1; max-width:none; }
  .compact .vm-card { grid-template-columns:minmax(0,1fr) 205px; }
  .compact .vm-use { display:none; }
}
@container catalog (max-width:440px) {
  .vm-heading { gap:var(--sp-1); }
  .vm-heading .vm-size { display:none; }
  .compact .vm-card { grid-template-columns:minmax(0,1fr); gap:var(--sp-1); }
  .vm-count { display:none; }
}
@container resources (max-width:870px) {
  .vm-page { grid-template-columns:minmax(0,1fr); gap:var(--sp-3); }
  .vm-rail { position:static; padding:0; border:none; background:none; display:flex; flex-wrap:wrap; gap:var(--sp-1); }
  .vm-tabs { display:contents; }
  .vm-tab,.vm-activity { padding:6px 8px; gap:var(--sp-1); border:0; }
}
@container resources (max-width:620px) {
  .vm-tab svg,.vm-activity svg,.vm-tab .tb-cnt { display:none; }
}
/* ===== 抽屉 ===== */
.vm-scrim { position: fixed; inset: 0; background: rgba(8,10,16,.45); -webkit-backdrop-filter: blur(8px) saturate(1.4); backdrop-filter: blur(8px) saturate(1.4); z-index: 130; display: flex; align-items: center; justify-content: center; padding: 24px; }
.scrim-bg { background: linear-gradient(160deg, rgba(16,18,28,.6), rgba(8,10,16,.5)); }
.vm-drawer { width: 440px; max-width: 94vw; max-height: 88vh; background: var(--glass-bg-strong); -webkit-backdrop-filter: var(--glass-blur); backdrop-filter: var(--glass-blur); border: 1px solid color-mix(in srgb, var(--on-accent) 26%, transparent); border-radius: var(--r-lg); box-shadow: var(--shadow-lg); display: flex; flex-direction: column; overflow: hidden; }
.vm-drawer-head { display: flex; align-items: center; gap: var(--sp-3); padding: 14px 16px; border-bottom: 1px solid var(--hairline); }
.dm-ic { display: inline-flex; width: 34px; height: 34px; flex:none; align-items: center; justify-content: center; border-radius: var(--r-md); background: linear-gradient(135deg, var(--brand-coral), color-mix(in srgb, var(--brand-coral) 70%, var(--data-6))); color: var(--on-accent); }
.dm-title { display: flex; flex-direction: column; min-width: 0; }
.dm-title b { font-size: var(--fs-lg); color: var(--ink); }
.dm-title small { font-size: var(--fs-xs); color: var(--stone); }
.vm-drawer-body { padding: 14px 16px 8px; overflow-y: auto; }
.vm-hero { background: linear-gradient(135deg, color-mix(in srgb, var(--brand-coral) 8%, transparent), color-mix(in srgb, var(--data-6) 8%, transparent)); border: 1px solid color-mix(in srgb, var(--brand-coral) 22%, transparent); border-radius: var(--r-md); padding: 12px 14px; margin-bottom: 12px; }
.hero-use { font-size: var(--fs-md); color: var(--ink); line-height: 1.65; }
.vm-meta { border: 1px solid var(--hairline); border-radius: var(--r-md); padding: 4px 14px; }
.meta-row { display: flex; align-items: center; gap: var(--sp-3); padding: 8px 0; border-bottom: 1px dashed var(--hairline); font-size: var(--fs-sm); color: var(--ink); }
.meta-row:last-child { border-bottom: 0; }
.meta-k { color: var(--stone); width: 52px; flex: none; font-size: var(--fs-sm); }
.meta-row .mono { font-family: var(--mono); color: var(--slate); overflow: hidden; text-overflow: ellipsis; }
.vm-note { font-size: var(--fs-sm); color: var(--stone); margin: 10px 2px; line-height: 1.65; }
.vm-drawer-foot { display: flex; justify-content: flex-end; gap: var(--sp-2); padding: 12px 16px; border-top: 1px solid var(--hairline); background: var(--surface); }
.df-group { display: flex; gap: var(--sp-2); }

/* ===== 进度 ===== */
.vm-prog-box { margin-top: 8px; }
.vm-prog-bar { height: 8px; border-radius: var(--r-pill); background: var(--surface-soft); overflow: hidden; }
.vm-prog-bar i { display: block; height: 100%; border-radius: var(--r-pill); background: linear-gradient(90deg, var(--accent), var(--brand-coral)); transition: transform var(--motion-base) var(--ease-out); }
.vm-prog-txt { display: flex; align-items: center; gap: var(--sp-3); font-size: var(--fs-xs); color: var(--stone); margin-top: 6px; }
.vm-prog-txt .pc { font-weight: 800; font-size: var(--fs-md); color: var(--ink); font-family: var(--mono); }
.vm-prog-name { font-size: var(--fs-sm); font-weight: 600; color: var(--ink); margin-bottom: 5px; }
.vm-err { color: var(--error); font-size: var(--fs-sm); margin-top: 8px; }

.vm-grow { flex:1; }
.vm-next { transform:rotate(-90deg); }
</style>
