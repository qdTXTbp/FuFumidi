<script setup>
// DiffSinger 声库目录（资源中心 · 模型管理 → DiffSinger）
// ------------------------------------------------------------
// 数据源：作者 GitHub 发布页 + ModelScope aihobbyist/ACG-DiffSinger-VoiceDB
//   - 清单由 scripts/diffsinger-ms/sync.mjs 从官方 API 抽取，完整列出、不遗漏；
//   - 分组：作品（原神 / 崩坏：星穹铁道）→ 目录（地区 / 部分）→ 角色；
//   - 搜索：模型名称 / 分类 / 说明 全字段匹配；筛选：作品 + 目录 + 状态；
//   - 下载：直连 ModelScope 官方地址（全球同源），完成后自动解压注册。
import { ref, reactive, computed, watch, onMounted, onActivated, onDeactivated, onBeforeUnmount } from 'vue';
import Icon from '../components/Icon.vue';
import { useAppStore } from '../stores/app';
import { useVoicebankStore } from '../stores/voicebank';
import { useSingerStore } from '../stores/singer';
import { useDiffsingerStore } from '../stores/diffsinger';
import { t } from '../core/i18n.js';
import ItemMetaEditor from '../components/models/ItemMetaEditor.vue';
// 用户元数据：名字/作者/标签/分类 + 顶置/排序（四页共用一张表，见 core/usermeta.js）
import { loadUserMeta, orderList, displayName, authorOf, tagsOf, isPinned, togglePin, saveOrder, mergeSubsetOrder } from '../core/usermeta.js';

loadUserMeta();      // 进页面读一次用户改动（异步，不阻塞渲染）

const app = useAppStore();
const vbStore = useVoicebankStore();
const singerStore = useSingerStore();
const ds = useDiffsingerStore();
const toast = (m, type) => app.toast(m, type);
const bridge = window.fuBridge;

const loading = ref(false);
const data = ref(null);
const errMsg = ref('');
const query = ref('');
/** DiffSinger 的条目没有 id 字段，用 path 兜底 name 当稳定键（:key 用的也是 path）。 */
const dsId = (m) => String((m && (m.path || m.name)) || '');
/** 套上用户排序（顶置优先 → order → 原顺序）。map 出的对象带 id，供元数据查询用。 */
const dsOrdered = (models) => orderList('ds', (models || []).map((m) => Object.assign({}, m, { id: dsId(m) })));
const editItem = ref(null);
async function pin(m) { await togglePin('ds', dsId(m)); }

/* ---------------- 拖拽排序 ----------------
   ★ 分类/搜索**不再禁止拖拽**：旧版禁止，结果在「原神」这类分类里根本排不了序（实测反馈）。
     现在改成：先算出**可见项**的新顺序，再回填到**全量顺序**里它们占据的位置上
     （mergeSubsetOrder）—— 没显示的条目一个都不动。 */
const dragId = ref('');
/** ★ 两个 id 列表都必须走 dsOrdered（= 用户排序后的**显示**顺序）。
 *  DiffSinger 的用户排序是在**模板**里套的（v-for dsOrdered(c.models)），不在 filteredWorks 里 ——
 *  如果这里取原始顺序，一旦已有自定义 order，indexOf 算出的下标就和用户看到的对不上，
 *  拖动会落到错误的位置。
 *  另外：DS 的排序是**按 category 分桶**的（每桶内部排），所以两个列表都按桶拼：
 *  写下去的 order 是全局 1..n，但只有同桶内的相对大小有意义 —— 这与模板行为一致。 */
/** 当前**可见**（经分类/搜索过滤后）的显示顺序。 */
function flatDsIds() {
  const out = [];
  for (const w of filteredWorks.value) for (const c of w.categories) for (const m of dsOrdered(c.models)) out.push(dsId(m));
  return out;
}
/** **全量**（未过滤）的显示顺序 —— 回填的目标。 */
function allDsIds() {
  const out = [];
  for (const w of works.value) for (const c of w.categories) for (const m of dsOrdered(c.models)) out.push(dsId(m));
  return out;
}
function dragStart(m, ev) {
  dragId.value = dsId(m);
  try { ev.dataTransfer.effectAllowed = 'move'; ev.dataTransfer.setData('text/plain', dsId(m)); } catch (e) {}
}
function dragEnd() { dragId.value = ''; }
async function dropOn(m) {
  const from = dragId.value;
  dragId.value = '';
  const to = dsId(m);
  if (!from || !to || from === to) return;
  const vis = flatDsIds();
  const i = vis.indexOf(from);
  const j = vis.indexOf(to);
  if (i < 0 || j < 0) return;
  vis.splice(j, 0, vis.splice(i, 1)[0]);                      // 可见项的新顺序
  await saveOrder('ds', mergeSubsetOrder(allDsIds(), vis));   // 回填到全量位置上
}
const workFilter = ref('all');
const catFilter = ref('all');
const stateFilter = ref('all');   // all | available | installed | placeholder

/* 进度只做**这一份**：真正的主人是 diffsinger store（下载在后台继续、切页签也不丢），
   这里保留一个 reactive 镜像只是为了模板写法不变；卸载重挂时从 store 恢复。 */
const prog = reactive({});        // name -> {active, percent, received, total, error}

/* ---------------- 数据加载 ---------------- */
// 把目录统计回写共享 store，供 ViewModels 页签徽标 / 页面副标题显示真实数量
// （此前 countFor('diffsinger') 恒为 0，用户看到「可下载声库数量为 0」）
function publishStats() {
  if (!data.value) return;
  const st = data.value.stats || {};
  vbStore.setDiffsingerStats(st);
  let installed = 0;
  for (const w of (data.value.works || [])) {
    for (const c of (w.categories || [])) {
      for (const m of (c.models || [])) if (m.installed) installed++;
    }
  }
  vbStore.setDiffsingerInstalled(installed);
}

async function refresh() {
  if (!bridge || !bridge.diffsingerMsCatalog) { errMsg.value = t('当前环境不支持声库目录'); return; }
  loading.value = true;
  try {
    const r = await bridge.diffsingerMsCatalog();
    if (r && r.ok) { data.value = r; errMsg.value = ''; publishStats(); }
    else errMsg.value = (r && r.error) || t('加载失败');
  } catch (e) {
    errMsg.value = String((e && e.message) || e);
  } finally {
    loading.value = false;
  }
}

/* ---------------- 分组与统计 ---------------- */
const works = computed(() => (data.value && data.value.works) || []);
const stats = computed(() => (data.value && data.value.stats) || { total: 0, available: 0, placeholder: 0, works: [] });

function countWork(w) {
  return w.categories.reduce((s, c) => s + c.models.length, 0);
}

/** 当前作品下的所有目录（供目录筛选下拉） */
const catOptions = computed(() => {
  const seen = [];
  for (const w of works.value) {
    if (workFilter.value !== 'all' && w.id !== workFilter.value) continue;
    for (const c of w.categories) if (!seen.includes(c.label)) seen.push(c.label);
  }
  return seen;
});

/** 按「作品 → 目录 → 模型」逐层应用搜索与筛选 */
const filteredWorks = computed(() => {
  const q = query.value.trim().toLowerCase();
  const out = [];
  for (const w of works.value) {
    if (workFilter.value !== 'all' && w.id !== workFilter.value) continue;
    const cats = [];
    for (const c of w.categories) {
      if (catFilter.value !== 'all' && c.label !== catFilter.value) continue;
      const models = c.models.filter((m) => {
        if (stateFilter.value === 'available' && m.placeholder) return false;
        if (stateFilter.value === 'installed' && !m.installed) return false;
        if (stateFilter.value === 'placeholder' && !m.placeholder) return false;
        if (!q) return true;
        const keyed = { ...m, id: dsId(m) };
        const words = [m.name, m.category, m.desc, m.work, m.lang, m.author, m.license,
          m.registryId ? 'GitHub' : 'ModelScope', displayName('ds', keyed), authorOf('ds', keyed), ...tagsOf('ds', keyed)]
          .join(' ').toLowerCase();
        return q.split(/\s+/).every(term => words.includes(term));
      });
      if (models.length) cats.push({ ...c, models });
    }
    if (cats.length) out.push({ ...w, categories: cats });
  }
  return out;
});

const shownCount = computed(() => filteredWorks.value.reduce((s, w) => s + w.categories.reduce((x, c) => x + c.models.length, 0), 0));
const hasFilter = computed(() => !!(query.value.trim() || workFilter.value !== 'all' || catFilter.value !== 'all' || stateFilter.value !== 'all'));

function resetFilters() {
  query.value = '';
  workFilter.value = 'all';
  catFilter.value = 'all';
  stateFilter.value = 'all';
}
function pickWork(id) {
  workFilter.value = id;
  catFilter.value = 'all';
}

/* ---------------- 工具 ---------------- */
function human(n) {
  if (!n) return '—';
  if (n >= 1e9) return (n / 1e9).toFixed(2) + ' GB';
  if (n >= 1e6) return (n / 1e6).toFixed(0) + ' MB';
  if (n >= 1e3) return (n / 1e3).toFixed(0) + ' KB';
  return n + ' B';
}

/* ---------------- 下载 ---------------- */
function isBusy(name) { return !!(prog[name] && prog[name].active); }

/** 目录 + 歌手下拉数据源一起刷新：装完/删完声库后，
 *  歌声合成页（ViewSing）的歌手下拉读的是 singer store 的 banks —— 不刷它就是「装了选不到」。 */
async function refreshAll() {
  await refresh();
  await singerStore.loadBanks();
}

async function startDownload(m) {
  if (m.registryId) {
    if (isBusy(m.name)) return;
    const msg = await ds.downloadVoicebank(m.registryId);
    if (msg) toast(msg, 'warn');
    await refreshAll();
    return;
  }
  if (!bridge || !bridge.diffsingerMsDownload) return;
  if (m.placeholder) { toast(t('该声库上游尚未上传权重，暂不可下载'), 'warn'); return; }
  if (isBusy(m.name)) return;
  ds.initMsProgress();
  // ★ 写 store（本地 prog 由 watch 镜像）—— 组件卸载后进度仍在
  ds.msSet(m.name, { active: true, percent: 0, received: 0, total: m.size || 0, error: '', done: false, phase: 'download' });
  bridge.diffsingerMsDownload({ name: m.name, path: m.path }).then((r) => {
    if (r && r.ok) {
      ds.msSet(m.name, { active: false, percent: 100, done: true, received: 0, total: 0, error: '', phase: 'done' });
      toast(t('已安装：') + m.name, 'ok');
      refreshAll();
    } else if (r && r.canceled) {
      ds.msSet(m.name, { active: false, percent: 0, done: false, received: 0, total: 0, error: '', phase: 'canceled' });
    } else {
      const msg = (r && r.error) || t('下载失败');
      ds.msSet(m.name, { active: false, percent: 0, done: false, received: 0, total: 0, error: msg, phase: 'error' });
      toast(msg, 'warn');
    }
  }).catch((e) => {
    ds.msSet(m.name, { active: false, percent: 0, done: false, received: 0, total: 0, error: String((e && e.message) || e), phase: 'error' });
  });
}
function cancelDownload(m) {
  if (m.registryId) return ds.cancelVoicebankDownload(m.registryId);
  if (bridge && bridge.diffsingerMsCancelDownload) bridge.diffsingerMsCancelDownload(m.name);
}

/** 把 store 里的进度镜像到本地（切页签回来立刻能看到真实进度） */
function syncFromStore() {
  for (const k of Object.keys(ds.msProgress)) prog[k] = ds.msProgress[k];
  for (const k of Object.keys(prog)) if (!(k in ds.msProgress)) delete prog[k];
  for (const work of works.value) for (const cat of work.categories) for (const m of cat.models) {
    const state = m.registryId && ds.vbProgress[m.registryId];
    if (state) prog[m.name] = { ...state, active: !state.done };
  }
}

/** 阶段文案：下载 / 解压 / 安装（与全局通知条进度语义一致） */
function phaseText(name) {
  const st = prog[name];
  if (!st) return '';
  if (st.phase === 'extract') return st.text || t('正在解压…');
  if (st.done) return t('安装完成');
  if (st.error) return st.error;
  return st.text || t('正在下载…');
}
function fmtSpeed(bps) {
  if (!bps) return '';
  return bps >= 1e6 ? (bps / 1e6).toFixed(1) + ' MB/s' : (bps / 1e3).toFixed(0) + ' KB/s';
}

// A catalogue preview never replaces project tracks, takes or undo history.
const preview = ref('');
const playing = ref(false);
let player = null;
let previewUrl = '';
let revision = 0;
function stopPreview() {
  revision++;
  if (player) {
    player.onended = player.onerror = null;
    player.pause();
    player = null;
  }
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = preview.value = '';
  playing.value = false;
}
onDeactivated(stopPreview);
onBeforeUnmount(stopPreview);
async function listen(m) {
  if (playing.value && preview.value === m.path) return stopPreview();
  if (preview.value || singerStore.busy) return;
  const ticket = ++revision;
  preview.value = m.path;
  try {
    const result = await bridge.diffsingerRender({
      voicebank: m.dir, bpm: 100, device: singerStore.device || 'auto',
      notes: [60, 64, 67].map((pitch, index) => ({
        pitch, lyric: 'la', startBeat: index, durBeat: index === 2 ? 1.5 : 1,
      })),
      params: { language: 'zh', steps: 10, vocoder: ds.vocoderPick || '' },
    });
    if (ticket !== revision) return;
    if (!result?.ok || !result.bytes?.length) throw new Error(result?.error || t('试听失败'));
    previewUrl = URL.createObjectURL(new Blob([new Uint8Array(result.bytes)], { type: 'audio/wav' }));
    player = new Audio(previewUrl);
    player.onended = stopPreview;
    player.onerror = () => { toast(t('试听失败'), 'warn'); stopPreview(); };
    await player.play();
    if (ticket === revision) playing.value = true;
  } catch (error) {
    if (ticket !== revision) return;
    stopPreview();
    toast(error.message || t('试听失败'), 'warn');
  }
}
async function addVoice(m) {
  stopPreview();
  const name = displayName('ds', m);
  const id = singerStore.addTrack('diffsinger');
  singerStore.patchTrack(id, { singer: m.dir, singerName: name, name });
  app.setView('utau');
  await singerStore.loadBanks();
}
async function installRuntime() {
  try {
    const err = ds.enabled ? await ds.installRuntime() : await ds.setEnabled(true);
    if (err) toast(err, 'warn');
  } catch (e) { toast(String(e.message || e), 'warn'); }
}

let stopWatch = null;
onMounted(async () => {
  // ★ 订阅在 store 里（幂等），组件只做镜像 —— 组件卸载不再让进度"消失"
  ds.initMsProgress();
  syncFromStore();
  stopWatch = watch([() => ds.msProgress, () => ds.vbProgress, works], syncFromStore);
  await Promise.all([refresh(), ds.loadStatus(), ds.loadVocoders()]);
});
onBeforeUnmount(() => { if (stopWatch) { try { stopWatch(); } catch (e) {} stopWatch = null; } });
// KeepAlive 保活：视图被缓存，切回来不会重跑 onMounted。别处（导入 zip / 删除声库）
// 改过声库目录后，这里的「已安装」标记与体积会停在旧值 —— 激活时重拉一次目录。
// 加 loading 守卫，避免和进行中的请求叠加。
onActivated(() => { if (!loading.value) refresh(); });
</script>

<template>
  <div class="ds-cat">
    <div class="ds-src ds-engine">
      <span class="ds-src-ic"><Icon name="model" :size="15" /></span>
      <div class="ds-src-txt">
        <b>DiffSinger · {{ ds.checking ? t('检查中…') : ds.ready ? t('已就绪') : t('组件管理') }}</b>
        <small>{{ ds.runtimeInstalling ? ds.runtimeText : t('声库自带声码器时优先使用。其他声库可安装通用声码器，按音频参数自动匹配。') }}</small>
        <small v-if="ds.runtimeError" role="alert">{{ ds.runtimeError }}</small>
      </div>
      <button v-if="ds.runtimeInstalling" class="btn sm" @click="ds.cancelRuntimeInstall()">{{ t('取消') }}</button>
      <button v-else-if="!ds.ready" class="btn sm primary" :disabled="ds.checking" @click="installRuntime">
        {{ ds.enabled ? t('安装缺失组件') : t('启用 DiffSinger') }}
      </button>
      <button class="btn sm ghost" @click="app.setView('banks')">{{ t('声库管理') }}</button>
    </div>
    <!-- 顶部：来源说明 + 统计 -->
    <div class="ds-src">
      <span class="ds-src-ic"><Icon name="spark" :size="14" /></span>
      <div class="ds-src-txt">
        <b>{{ t('DiffSinger 声库目录') }}</b>
        <small>
          {{ t('来源') }}：GitHub · {{ t('授权见各声库') }} / ModelScope ·
          {{ data && data.author ? data.author : '@红血球AE3803' }} ·
          {{ data && data.license ? data.license : 'CC-BY-NC-4.0' }} ·
          {{ t('共') }} {{ stats.total }} {{ t('个声库，其中可用') }} {{ stats.available }} {{ t('个') }}
          <template v-if="stats.placeholder"> · {{ stats.placeholder }} {{ t('个上游占位待发布') }}</template>
        </small>
      </div>
      <button class="btn sm ghost" @click="refresh">{{ t('刷新') }}</button>
    </div>

    <!-- 搜索 + 筛选 -->
    <div class="ds-bar">
      <div class="ds-search">
        <Icon name="search" :size="14" />
        <input v-model="query" type="text" :placeholder="t('搜索模型名称 / 分类 / 角色…')" />
        <button v-if="query" class="ds-clr" @click="query = ''"><Icon name="close" :size="12" /></button>
      </div>
      <select v-model="workFilter" class="ds-sel">
        <option value="all">{{ t('全部作品') }}</option>
        <option v-for="w in stats.works || []" :key="w.id" :value="w.id">{{ w.label }}（{{ w.models }}）</option>
      </select>
      <select v-model="catFilter" class="ds-sel">
        <option value="all">{{ t('全部分类') }}</option>
        <option v-for="c in catOptions" :key="c" :value="c">{{ c }}</option>
      </select>
      <select v-model="stateFilter" class="ds-sel">
        <option value="all">{{ t('全部状态') }}</option>
        <option value="available">{{ t('仅可用') }}</option>
        <option value="installed">{{ t('已安装') }}</option>
        <option value="placeholder">{{ t('占位待发布') }}</option>
      </select>
      <button v-if="hasFilter" class="btn sm ghost" @click="resetFilters">{{ t('清除筛选') }}</button>
    </div>

    <!-- 作品快捷切换 -->
    <div class="ds-works">
      <button class="ds-wchip" :class="{ active: workFilter === 'all' }" @click="pickWork('all')">
        {{ t('全部') }} <i>{{ stats.total }}</i>
      </button>
      <button v-for="w in stats.works || []" :key="w.id" class="ds-wchip" :class="{ active: workFilter === w.id }" @click="pickWork(w.id)">
        {{ w.label }} <i>{{ w.models }}</i>
      </button>
      <span class="ds-shown">{{ t('显示') }} {{ shownCount }} / {{ stats.total }}</span>
    </div>

    <!-- 错误 / 加载 -->
    <div v-if="errMsg" class="ds-err"><Icon name="info" :size="14" /> {{ errMsg }}</div>
    <div v-else-if="loading && !data" class="ds-loading">{{ t('正在加载声库目录…') }}</div>

    <!-- 分组列表：作品 → 目录 → 模型卡片 -->
    <div v-else class="ds-groups">
      <section v-for="(w, wi) in filteredWorks" :key="w.id" class="ds-work" :style="{ '--wi': wi }">
        <div class="ds-work-head">
          <span class="ds-work-ic"><Icon name="music" :size="15" /></span>
          <b>{{ w.label }}</b>
          <span class="ds-work-cnt">{{ countWork(w) }} {{ t('个声库') }} · {{ w.categories.length }} {{ t('个分类') }}</span>
        </div>

        <div v-for="c in w.categories" :key="c.source" class="ds-cat-block">
          <div class="ds-cat-head">
            <Icon name="folder" :size="13" />
            <b>{{ c.label }}</b>
            <span v-if="c.desc" class="ds-cat-desc">{{ c.desc }}</span>
            <span class="ds-cat-cnt">{{ c.models.length }}</span>
          </div>
          <div class="ds-grid" :class="{ 'ds-author': w.id === 'author' }">
            <div
              v-for="(m, mi) in dsOrdered(c.models)"
              :key="m.path"
              class="ds-card"
              :class="{ ph: m.placeholder, inst: m.installed, down: isBusy(m.name), pinned: isPinned('ds', m), dragging: dragId === dsId(m) }"
              draggable="true"
              @dragstart="dragStart(m, $event)" @dragend="dragEnd" @dragover.prevent @drop.prevent="dropOn(m)"
              :style="{ '--i': mi }"
            >
              <div class="ds-card-top">
                <span class="ds-name" :title="displayName('ds', m)">{{ displayName('ds', m) }}</span>
                <button class="cat-pin" :class="{ on: isPinned('ds', m) }" @click.stop="pin(m)"
                        :title="isPinned('ds', m) ? t('取消顶置') : t('顶置')">📌</button>
                <span v-if="m.installed" class="ds-badge inst">{{ t('已安装') }}</span>
                <span v-else-if="m.placeholder" class="ds-badge ph">{{ t('待发布') }}</span>
              </div>
              <div class="ds-catline">
                <span class="ds-tag">{{ m.work }}</span>
                <span class="ds-tag">{{ m.category }}</span>
              </div>
              <div class="ds-desc">{{ m.registryId ? t(m.desc) : m.desc }}</div>
              <div v-if="m.registryId" class="ds-license">
                {{ t(m.license) }}
                <button type="button" class="ds-btn re" @click="bridge.openExternal(m.url)">{{ t('打开来源') }}</button>
              </div>
              <div class="ds-catline" v-if="authorOf('ds', m) || tagsOf('ds', m).length">
                <span v-if="authorOf('ds', m)" class="ds-tag">{{ t('作者：') + authorOf('ds', m) }}</span>
                <span v-for="tg in tagsOf('ds', m)" :key="tg" class="cat-tag meta">{{ tg }}</span>
              </div>
              <button class="ds-edit-btn" @click="editItem = m">{{ t('编辑') }}</button>
              <div class="ds-foot">
                <span class="ds-size">{{ m.placeholder ? t('无权重') : human(m.size) }}</span>
                <div class="ds-acts">
                  <button
                    v-if="isBusy(m.name)"
                    class="ds-btn cancel"
                    @click="cancelDownload(m)"
                  >{{ t('取消') }} {{ prog[m.name].percent || 0 }}%</button>
                  <template v-else-if="m.installed && m.dir">
                    <button type="button" class="ds-btn re"
                      :disabled="singerStore.busy || (!!preview && (preview !== m.path || !playing))" @click="listen(m)">
                      {{ preview === m.path ? (playing ? t('停止') : t('正在渲染')) : t('试听') }}
                    </button>
                    <button type="button" class="ds-btn" :disabled="singerStore.busy" @click="addVoice(m)">{{ t('新建歌声轨') }}</button>
                  </template>
                  <button
                    v-else-if="!m.placeholder"
                    class="ds-btn"
                    :disabled="!ds.enabled"
                    @click="startDownload(m)"
                  ><Icon name="download" :size="12" /> {{ t('下载') }}</button>
                  <span v-else class="ds-btn dis">{{ t('暂不可用') }}</span>
                </div>
              </div>
              <div v-if="isBusy(m.name)" class="ds-prog">
                <div class="ds-prog-line">
                  <span class="ds-prog-ph">{{ phaseText(m.name) }}</span>
                  <span v-if="prog[m.name].speed" class="ds-prog-spd">⚡ {{ fmtSpeed(prog[m.name].speed) }}</span>
                </div>
                <div class="ds-bar-mini"><i :style="{ transform: 'scaleX(' + (((prog[m.name].percent || 0)) / 100) + ')' }"></i></div>
                <div class="ds-prog-meta">
                  <span>{{ prog[m.name].percent || 0 }}%</span>
                  <span v-if="!prog[m.name].phase || prog[m.name].phase === 'download'">{{ human(prog[m.name].received) }} / {{ human(prog[m.name].total) }}</span>
                </div>
              </div>
              <div v-if="prog[m.name] && prog[m.name].error" class="ds-card-err">{{ prog[m.name].error }}</div>
            </div>
          </div>
        </div>
      </section>

      <div v-if="!filteredWorks.length" class="ds-empty">
        <div class="ds-empty-ic"><Icon name="search" :size="28" /></div>
        <b>{{ t('没有匹配的声库') }}</b>
        <button v-if="hasFilter" class="btn sm ghost" @click="resetFilters">{{ t('清除筛选') }}</button>
      </div>
    </div>
  </div>
  <Transition name="ov">
    <ItemMetaEditor v-if="editItem" kind="ds" :item="editItem" :raw-name="editItem.name" @close="editItem = null" />
  </Transition>
</template>

<style scoped>
.ds-cat { display: flex; flex-direction: column; gap: var(--sp-4); }

/* 来源说明条 */
.ds-src { display: flex; align-items: center; gap: var(--sp-3); padding: 10px 14px; border: 1px solid var(--hairline); border-radius: var(--r-md); background: var(--surface-soft); }
.ds-src-ic { display: inline-flex; width: 26px; height: 26px; align-items: center; justify-content: center; border-radius: 50%; background: color-mix(in srgb, var(--brand-coral) 14%, transparent); color: var(--brand-coral); flex: 0 0 auto; }
.ds-src-txt { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
.ds-src-txt b { font-size: var(--fs-md); color: var(--ink); }
.ds-src-txt small { font-size: var(--fs-sm); color: var(--stone); }

/* 搜索与筛选条 */
.ds-bar { display: flex; gap: var(--sp-2); flex-wrap: wrap; align-items: center; }
.ds-search { display: flex; align-items: center; gap: var(--sp-2); flex: 1 1 240px; min-width: 200px; padding: 0 10px; height: 32px; border: 1px solid var(--hairline); border-radius: var(--r-md); background: var(--surface); color: var(--stone); }
.ds-search input { flex: 1; border: 0; outline: 0; background: transparent; color: var(--ink); font-size: var(--fs-md); min-width: 0; }
.ds-search input::placeholder { color: var(--stone); }
.ds-clr { display: inline-flex; border: 0; background: transparent; color: var(--stone); cursor: pointer; padding: 2px; border-radius: 50%; }
.ds-clr:hover { color: var(--ink); background: var(--surface-soft); }
.ds-sel { height: 32px; padding: 0 8px; border: 1px solid var(--hairline); border-radius: var(--r-md); background: var(--surface); color: var(--ink); font-size: var(--fs-md); cursor: pointer; max-width: 190px; }

/* 作品快捷切换 */
.ds-works { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; }
.ds-wchip { display: inline-flex; align-items: center; gap: var(--sp-2); padding: 4px 12px; border: 1px solid var(--hairline); border-radius: var(--r-pill); background: transparent; color: var(--steel); font-size: var(--fs-md); font-weight: 600; cursor: pointer; transition: background var(--motion-fast) var(--ease-out), color var(--motion-fast) var(--ease-out), border-color var(--motion-fast) var(--ease-out); }
.ds-wchip:hover { background: var(--surface-soft); color: var(--ink); }
.ds-wchip i { font-style: normal; font-size: var(--fs-xs); color: var(--stone); background: var(--surface-soft); border-radius: var(--r-lg); padding: 0 6px; line-height: 15px; }
.ds-wchip.active { background: color-mix(in srgb, var(--brand-coral) 15%, var(--surface)); border-color: color-mix(in srgb, var(--brand-coral) 32%, transparent); color: var(--ink); }
.ds-wchip.active i { background: color-mix(in srgb, var(--brand-coral) 14%, transparent); color: var(--brand-coral); }
.ds-shown { margin-left: auto; font-size: var(--fs-sm); color: var(--stone); }

/* 分组 */
.ds-groups { display: flex; flex-direction: column; gap: var(--sp-5); }
.ds-work-head { display: flex; align-items: center; gap: var(--sp-2); margin-bottom: 12px; padding-bottom: 8px; border-bottom: 1px solid var(--hairline); }
.ds-work-ic { display: inline-flex; width: 24px; height: 24px; align-items: center; justify-content: center; border-radius: var(--r-sm); background: color-mix(in srgb, var(--brand-coral) 12%, transparent); color: var(--brand-coral); }
.ds-work-head b { font-size: var(--fs-lg); color: var(--ink); }
.ds-work-cnt { font-size: var(--fs-sm); color: var(--stone); }

.ds-cat-block { margin-bottom: 14px; }
.ds-cat-head { display: flex; align-items: center; gap: var(--sp-2); margin-bottom: 8px; color: var(--steel); }
.ds-cat-head b { font-size: var(--fs-md); color: var(--ink); }
.ds-cat-desc { font-size: var(--fs-xs); color: var(--stone); }
.ds-cat-cnt { margin-left: auto; font-size: var(--fs-xs); color: var(--stone); }

/* 模型卡片网格 */
.ds-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: var(--sp-2); }
.ds-card { position: relative; display: flex; flex-direction: column; gap: var(--sp-2); padding: 10px 11px; border: 1px solid var(--hairline); border-radius: var(--r-md); background: var(--surface); overflow: hidden; transition: border-color var(--motion-fast) var(--ease-out), background var(--motion-fast) var(--ease-out); }
.ds-card:hover { border-color: color-mix(in srgb, var(--brand-coral) 30%, var(--hairline)); }
/* ---------- 动效（与全局同一套：0.2~0.34s + var(--ease-out)） ----------
   目录页原来只有进度条在动：切页签整块硬出现、卡片没有任何反馈。 */
.ds-work { animation: dsWorkIn var(--motion-slow) var(--ease-out) both; animation-delay: calc(min(var(--wi, 0), 6) * 55ms); }
@keyframes dsWorkIn { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
/* 卡片：逐个入场 + 悬停抬升（同屏几十张，延迟封顶 14 张，免得最后一张等半秒） */
.ds-card { animation: dsCardIn var(--motion-slow) var(--ease-out) both;
           animation-delay: calc(min(var(--i, 0), 14) * 22ms);
           transition: transform var(--motion-base) var(--ease-out), box-shadow var(--motion-base) var(--ease-out), border-color var(--motion-base) var(--ease-out), background var(--motion-base) var(--ease-out); }
@keyframes dsCardIn { from { opacity: 0; transform: translateY(6px) scale(.985); } to { opacity: 1; transform: none; } }
.ds-card:hover { transform: translateY(-2px); box-shadow: var(--shadow-sm, 0 4px 14px rgba(0,0,0,.08)); }
.ds-wchip { transition: background var(--motion-base) var(--ease-out), color var(--motion-base) var(--ease-out), border-color var(--motion-base) var(--ease-out), transform var(--motion-base) var(--ease-out); }
.ds-wchip:hover { transform: translateY(-1px); }
.ds-wchip.active { transition: background var(--motion-base) var(--ease-out), border-color var(--motion-base) var(--ease-out); }
.ds-card.inst { background: color-mix(in srgb, var(--brand-coral) 4%, var(--surface)); border-color: color-mix(in srgb, var(--brand-coral) 22%, var(--hairline)); }
.ds-card.ph { opacity: .62; }
.ds-card.down { border-color: color-mix(in srgb, var(--brand-coral) 45%, var(--hairline)); }
.ds-card-top { display: flex; align-items: center; gap: var(--sp-2); }
.ds-name { font-size: var(--fs-md); font-weight: 650; color: var(--ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ds-badge { font-size: var(--fs-xs); padding: 1px 6px; border-radius: var(--r-lg); line-height: 15px; flex: 0 0 auto; margin-left: auto; }
.ds-badge.inst { background: color-mix(in srgb, var(--brand-coral) 15%, transparent); color: var(--brand-coral); }
.ds-badge.ph { background: var(--surface-soft); color: var(--stone); }
.ds-catline { display: flex; gap: var(--sp-1); flex-wrap: wrap; }
.ds-tag { font-size: var(--fs-xs); padding: 1px 6px; border-radius: var(--r-sm); background: var(--surface-soft); color: var(--stone); }
.ds-desc { font-size: var(--fs-sm); color: var(--steel); line-height: 1.45; min-height: 32px; }
.ds-foot { display: flex; align-items: center; gap: var(--sp-2); margin-top: auto; }
.ds-size { font-size: var(--fs-xs); color: var(--stone); font-variant-numeric: tabular-nums; }
.ds-src.ds-engine, .ds-foot { flex-wrap: wrap; }
.ds-engine .ds-src-txt { flex-basis: 190px; }
.ds-acts { margin-left: auto; display: flex; gap: var(--sp-1); flex-wrap: wrap; }
.ds-btn:disabled { cursor: default; opacity: 0.6; }
.ds-grid.ds-author { grid-template-columns: repeat(auto-fit, minmax(min(100%, 330px), 1fr)); }
.ds-license { font-size: var(--fs-sm); line-height: 1.55; color: var(--steel); }
.ds-license .ds-btn { margin-inline-start: var(--sp-1); }
.ds-btn { display: inline-flex; align-items: center; gap: var(--sp-1); padding: 3px 10px; border: 1px solid color-mix(in srgb, var(--brand-coral) 34%, transparent); border-radius: var(--r-sm); background: color-mix(in srgb, var(--brand-coral) 12%, transparent); color: var(--brand-coral); font-size: var(--fs-sm); font-weight: 600; cursor: pointer; transition: background var(--motion-fast) var(--ease-out); }
.ds-btn:hover { background: color-mix(in srgb, var(--brand-coral) 20%, transparent); }
.ds-btn.re { border-color: var(--hairline); background: transparent; color: var(--steel); }
.ds-btn.re:hover { background: var(--surface-soft); color: var(--ink); }
.ds-btn.cancel { border-color: color-mix(in srgb, var(--brand-coral) 45%, transparent); background: transparent; color: var(--brand-coral); }
.ds-btn.dis { border-color: var(--hairline); background: transparent; color: var(--stone); cursor: not-allowed; }
.ds-bar-mini { height: 3px; border-radius: var(--r-sm); background: var(--surface-soft); overflow: hidden; }
.ds-bar-mini i { display: block; height: 100%; background: var(--brand-coral); transition: transform var(--motion-base) var(--ease-out); }

/* 卡片内进度：阶段文案 + 实时速度 + 字节数（与全局顶部通知条一致） */
.ds-prog { display: flex; flex-direction: column; gap: var(--sp-1); margin-top: 2px; }
.ds-prog-line { display: flex; align-items: center; gap: var(--sp-2); font-size: var(--fs-xs); color: var(--stone); }
.ds-prog-ph { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; min-width: 0; }
.ds-prog-spd { flex: 0 0 auto; color: var(--brand-coral); font-variant-numeric: tabular-nums; }
.ds-prog-meta { display: flex; align-items: center; justify-content: space-between; font-size: var(--fs-xs); color: var(--stone); font-variant-numeric: tabular-nums; }
/* 解压/安装阶段无字节进度，给进度条加流光表示“仍在工作” */
.ds-card.down .ds-bar-mini i { background: linear-gradient(90deg, var(--brand-coral), color-mix(in srgb, var(--brand-coral) 55%, var(--surface)), var(--brand-coral)); background-size: 200% 100%; animation: ds-flow 1.2s linear infinite; }
@keyframes ds-flow { to { background-position: -200% 0; } }
.ds-card-err { font-size: var(--fs-xs); color: var(--t-err); line-height: 1.35; }

/* 空态与提示 */
.ds-err { display: flex; align-items: center; gap: var(--sp-2); padding: 10px 14px; border: 1px solid color-mix(in srgb, var(--brand-coral) 30%, var(--hairline)); border-radius: var(--r-md); background: color-mix(in srgb, var(--brand-coral) 6%, var(--surface)); color: var(--ink); font-size: var(--fs-md); }
.ds-loading { padding: 32px; text-align: center; color: var(--stone); font-size: var(--fs-md); }
.ds-empty { display: flex; flex-direction: column; align-items: center; gap: var(--sp-3); padding: 44px 16px; color: var(--stone); }
.ds-empty-ic { color: var(--stone); opacity: .55; }
.ds-empty b { font-size: var(--fs-md); color: var(--steel); }
</style>
