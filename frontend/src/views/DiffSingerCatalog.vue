<script setup>
// DiffSinger 声库目录（资源中心 · 模型管理 → DiffSinger）
// ------------------------------------------------------------
// 只从作者主页下载，清单和校验值由主进程提供。
import { ref, computed, watch, onMounted, onActivated, onDeactivated, onBeforeUnmount } from 'vue';
import Icon from '../components/Icon.vue';
import { useAppStore } from '../stores/app';
import { useVoicebankStore } from '../stores/voicebank';
import { useSingerStore } from '../stores/singer';
import { useDiffsingerStore } from '../stores/diffsinger';
import { t } from '../core/i18n.js';
import voiceAliases from '../core/hoyo_voice_aliases.json';
import { makeVoiceIndex, voiceFilter, matchesWork, gameId } from '../core/voice_discovery.js';
const indexVoice = makeVoiceIndex(voiceAliases);
import { pickTrainingBank } from '../core/singer_training.js';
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

const external = [
  [
    "东方栀子",
    "https://dongfangzhizi.top/"
  ],
  [
    "レウィ Lewi",
    "https://kimimaron.wixsite.com/kimimarochan/%E3%83%AC%E3%82%A6%E3%82%A3-diffsinger"
  ],
  [
    "危険音激しい",
    "https://booth.pm/en/items/6736488"
  ],
  [
    "Kaiz AI",
    "https://www.printmov.com/kaiz"
  ],
  [
    "霖漓",
    "https://www.bilibili.com/video/BV1vCdaYFEmh/"
  ],
  [
    "韶羽",
    "https://www.bilibili.com/video/BV1Sm7MzPEVi/"
  ],
  [
    "流浪者 · 朔",
    "https://www.bilibili.com/video/BV11m421L7SH/"
  ],
  [
    "Nishiren Gard · 西蓮ガルド 2.1 Legacy",
    "https://github.com/Gardanana/Nishiren-AI-Diffsinger/releases/tag/v2.1"
  ],
  [
    "TIGER",
    "https://github.com/spicytigermeat/tiger_diffsinger/releases/tag/v106"
  ],
  [
    "DiffSinger 中文社区",
    "https://www.diffsinger.com/"
  ],
  [
    "社区声库汇总",
    "https://docs.qq.com/sheet/DQXNDY0pPaEpOc3JN"
  ],
  [
    "UtauDB",
    "https://utaudb.cc/search.php?software=diffsinger&view=list"
  ],
  [
    "VCPedia",
    "https://vcpedia.cn/DiffSinger"
  ]
];
const dragId = ref('');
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
const workFilter = ref('author');
const catFilter = ref('all');
const stateFilter = ref('all');
const importing = ref(false);
const prog = computed(() => ds.vbProgress);
const isBusy = m => !!prog.value[m.registryId] && !prog.value[m.registryId].done;
const more = computed(() => workFilter.value === 'links');
const others = computed(() => {
  if (!more.value && (stateFilter.value !== 'all' || catFilter.value !== 'all')) return [];
  const matches = voiceFilter(query.value);
  return external.filter(([name,url]) => {
    const guest = name.includes('流浪者');
    const index = ['DiffSinger 中文社区', '社区声库汇总', 'UtauDB', 'VCPedia'].includes(name);
    if (!more.value && workFilter.value !== 'all' &&
        (index || workFilter.value !== (guest ? 'genshin' : 'author'))) return false;
    return matches(indexVoice(guest?'genshin':'author',guest?'流浪者':name,guest?'日语':'',name,t(name),url,guest?'B2 C4':''));
  });
});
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

// Legacy imports may take longer to check than a later refresh after a
// download or removal. Only the latest response may update cards and counts.
let requestId = 0;
async function refresh() {
  if (!bridge || !bridge.diffsingerMsCatalog) { errMsg.value = t('当前环境不支持声库目录'); return; }
  const request = ++requestId;
  loading.value = true;
  try {
    const r = await bridge.diffsingerMsCatalog();
    if (request !== requestId) return;
    if (r && r.ok) { data.value = r; errMsg.value = ''; publishStats(); }
    else errMsg.value = (r && r.error) || t('加载失败');
  } catch (e) {
    if (request === requestId) errMsg.value = String((e && e.message) || e);
  } finally {
    if (request === requestId) loading.value = false;
  }
}

/* ---------------- 分组与统计 ---------------- */
const works = computed(() => (data.value && data.value.works) || []);
const pendingVocoders = computed(() => works.value.reduce((total, w) =>
  total + w.categories.reduce((n,c) => n + c.models.filter(m => m.dependencyOnly).length,0),0));
const stats = computed(() => (data.value && data.value.stats) || { total: 0, available: 0, placeholder: 0, works: [] });

function countWork(w) {
  return w.categories.reduce((s, c) => s + c.models.length, 0);
}

/** 当前作品下的所有目录（供目录筛选下拉） */
const catOptions = computed(() => {
  const seen = [];
  for (const w of works.value) {
    if (!matchesWork(w.id,workFilter.value)) continue;
    for (const c of w.categories) if (!seen.includes(c.label)) seen.push(c.label);
  }
  return seen;
});

/** 按「作品 → 目录 → 模型」逐层应用搜索与筛选 */
const filteredWorks = computed(() => {
  const q = query.value.trim();
  const matches = voiceFilter(q);
  const out = [];
  for (const w of works.value) {
    if (!matchesWork(w.id,workFilter.value)) continue;
    const cats = [];
    for (const c of w.categories) {
      if (catFilter.value !== 'all' && c.label !== catFilter.value) continue;
      const models = c.models.filter(m => {
        if (stateFilter.value === 'available' && m.installed) return false;
        if (stateFilter.value === 'installed' && !m.installed) return false;
        if (stateFilter.value === 'imported' && !(m.installSource === 'import' && (m.installed || m.dependencyOnly))) return false;
        if (stateFilter.value === 'active' && !isBusy(m)) return false;
        if (!q) return true;
        const keyed = { ...m, id: dsId(m) };
        return matches(indexVoice(w.id, m.name, m.lang, m.category, m.desc, m.work, m.author, m.source, m.path,
          m.dir?.split(/[\\/]/).pop(), displayName('ds', keyed), authorOf('ds', keyed), ...tagsOf('ds', keyed)));
      });
      if (models.length) cats.push({ ...c, models });
    }
    if (cats.length) out.push({ ...w, categories: cats });
  }
  return out;
});
const gamesCount = computed(() => stats.value.works.reduce((total,w)=>total+(gameId(w.id)?w.models:0),0));
const shownCount = computed(() => filteredWorks.value.reduce((n, work) => n + countWork(work), 0));
function resetFilters() {
  query.value = '';
  stateFilter.value = 'all';
  pickWork('author');
}
function pickWork(id) {
  if (more.value !== (id === 'links')) query.value = '';
  if (id === 'links') stateFilter.value = 'all';
  workFilter.value = id;
  catFilter.value = 'all';
}
function onQuery() {
  if (query.value.trim() && !more.value) { workFilter.value = 'all'; catFilter.value = 'all'; }
}

function human(n) {
  if (!n) return '—';
  if (n >= 1e9) return (n / 1e9).toFixed(2) + ' GB';
  if (n >= 1e6) return (n / 1e6).toFixed(0) + ' MB';
  if (n >= 1e3) return (n / 1e3).toFixed(0) + ' KB';
  return n + ' B';
}

/* ---------------- 下载 ---------------- */
async function refreshAll() {
  await Promise.all([refresh(), singerStore.loadBanks(), ds.loadStatus(), ds.loadVocoders()]);
}
async function importBank(folder) {
  if (importing.value) return;
  importing.value = true;
  try {
    const result = await pickTrainingBank(bridge, folder);
    if (!result) return;
    await ds.refreshImport(result);
    await singerStore.loadBanks();
    toast(t('已导入') + ' · ' + result.name, 'ok');
  } catch (err) { toast(err.message || t('导入失败'), 'warn'); }
  finally { importing.value = false; }
}
async function startDownload(m) {
  if (!m.registryId || isBusy(m) || m.installed || loading.value || importing.value) return;
  const info = [t(m.license), ''];
  if (!m.dependencyOnly) info.push(t(m.source) + ' · ' + human(m.transferSize || m.size));
  if (m.dependency) info.push('OpenVPI · ' + t('声码器') + ' ' + m.dependency + (m.dependencyOnly ? ' · ' + human(m.transferSize) : ''));
  if (!await app.confirmDialog({ title: m.name, msg: info.join('\n'), okText:t('同意并下载') })) return;
  const error = await ds.downloadVoicebank(m.registryId);
  if (error) toast(error, 'warn');
  await Promise.all([singerStore.loadBanks(), ds.loadStatus(), ds.loadVocoders()]);
}
function phaseText(m) {
  const p = prog.value[m.registryId];
  if (!p) return '';
  if (p.canceling) return t('正在取消…');
  if (p.phase === 'extract') return t('正在解压…');
  return (p.text || t('正在下载…')) + (p.speed ? ' · ' + fmtSpeed(p.speed) : '');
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
import { auditionWindow, previewLevel } from '../core/singer_quality.js';
async function listen(m) {
  if (playing.value && preview.value === m.path) return stopPreview();
  if (preview.value || singerStore.busy) return;
  const ticket = ++revision;
  preview.value = m.path;
  try {
    const result = await bridge.diffsingerRender(auditionWindow({
      voicebank: m.dir, bpm: 90, device: singerStore.device || 'auto',
      notes: [{ pitch: 62, lyric: m.lang === '日本語' ? 'あ' : 'la', startBeat: 0, durBeat: 1.5 }],
      params: { language: m.lang === '日本語' ? 'ja' : 'zh', steps: 12, vocoder: '' },
    }));
    if (ticket !== revision) return;
    if (!result?.ok || !result.bytes?.length) throw new Error(result?.error || t('试听失败'));
    previewUrl = URL.createObjectURL(new Blob([new Uint8Array(result.bytes)], { type: 'audio/wav' }));
    player = new Audio(previewUrl);
    player.volume = previewLevel(result.bytes);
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
  singerStore.patchTrack(id, { singer: m.dir, singerName: name, name, language: m.lang === '日本語' ? 'ja' : 'zh' });
  app.setView('singer');
  await singerStore.loadBanks();
}
async function installRuntime() {
  try {
    const err = ds.enabled ? await ds.installRuntime() : await ds.setEnabled(true);
    if (err) toast(err, 'warn');
  } catch (e) { toast(String(e.message || e), 'warn'); }
}

watch(() => ds.catalogRevision, refresh);
onMounted(() => Promise.all([refresh(), ds.loadStatus(), ds.loadVocoders()]));
onActivated(() => { if (!loading.value) refresh(); });
</script>

<template>
  <div class="ds-cat">
    <div class="ds-tools row">
      <span class="ds-status" :class="{ ready:ds.enabled && ds.depsOk }">
        <Icon name="model" :size="16"/>
        {{ ds.checking ? t('检查中…') : ds.enabled && ds.depsOk ? t('引擎就绪') : t('组件管理') }}
      </span>
      <span v-if="ds.runtimeInstalling" aria-live="polite">{{ ds.runtimeText }}</span>
      <button v-if="ds.runtimeInstalling" class="btn sm" @click="ds.cancelRuntimeInstall()">{{t('取消')}}</button>
      <button v-else-if="!ds.enabled || !ds.depsOk" class="btn sm primary" :disabled="ds.checking" @click="installRuntime">
        {{ds.enabled ? t('安装缺失组件') : t('启用 DiffSinger')}}
      </button>
      <span class="grow"></span>
      <button class="btn sm" @click="importBank(false)" :disabled="importing">{{ t('导入') }} ZIP / OUDEP</button>
      <button class="btn sm" @click="importBank(true)" :disabled="importing">{{ t('导入目录') }}</button>
      <button class="btn sm" @click="app.setView('banks')">{{ t('声库管理') }}</button>
      <button class="plain" :aria-label="t('刷新')" :title="t('刷新')" :disabled="loading" @click="refreshAll"><Icon name="refresh" :size="15"/></button>
    </div>
    <p v-if="ds.runtimeError" class="error" role="alert">{{ ds.runtimeError }}</p>
    <div class="ds-bar row">
      <label class="ds-search">
        <Icon name="search" :size="15"/>
        <input v-model="query" type="search" :placeholder="t('搜索歌手、角色、作品或来源')" :aria-label="t('搜索歌手、角色、作品或来源')" @input="onQuery">
      </label>
      <select v-if="!more && catOptions.length > 1" v-model="catFilter" :aria-label="t('全部分类')">
        <option value="all">{{ t('全部分类') }}</option>
        <option v-for="c in catOptions" :key="c" :value="c">{{ c }}</option>
      </select>
      <select v-if="!more" v-model="stateFilter" :aria-label="t('全部状态')">
        <option value="all">{{ t('全部状态') }}</option>
        <option value="available">{{ t('可下载') }}</option>
        <option value="installed">{{ t('已安装') }}</option>
        <option value="imported">{{ t('已导入') }}</option>
        <option value="active">{{ t('下载中') }}</option>
      </select>
    </div>
    <div class="ds-works row" role="group" :aria-label="t('作品')">
      <button v-if="gamesCount" class="ds-wchip" :aria-pressed="workFilter==='hoyo'" @click="pickWork('hoyo')">
        {{t('米哈游')}} <small>{{gamesCount}}</small>
      </button>
      <button v-for="w in stats.works" :key="w.id" class="ds-wchip" :aria-pressed="workFilter===w.id" @click="pickWork(w.id)">
        {{t(w.label)}} <small>{{w.models}}</small>
      </button>
      <button class="ds-wchip" :aria-pressed="workFilter==='all'" @click="pickWork('all')">{{t('全部')}} <small>{{stats.total}}</small></button>
      <button class="ds-wchip" :aria-pressed="more" @click="pickWork('links')">{{t('更多配布')}}</button>
      <span class="grow"></span>
      <span v-if="!more" class="muted" aria-live="polite">{{t('已安装')}} {{stats.installed || 0}}<template v-if="pendingVocoders"> · {{t('缺少匹配声码器')}} {{pendingVocoders}}</template> · {{t('显示')}} {{shownCount}}</span>
    </div>
    <p v-if="errMsg" class="error" role="alert">{{errMsg}}</p>
    <p v-else-if="loading && !data" aria-live="polite">{{ t('正在加载声库目录…') }}</p>
    <template v-else-if="!more">
      <section v-for="w in filteredWorks" :key="w.id" class="ds-work">
        <div v-if="w.id!=='author'" class="ds-work-head row">
          <b>{{t(w.label)}}</b>
          <span class="caution">{{t('同人 · 仅限非商业二创')}}</span>
          <button class="plain" @click="bridge.openExternal(w.categories[0].models[0].terms)">{{ t('授权条款') }}</button>
        </div>
        <div v-for="c in w.categories" :key="c.source" class="block">
          <div v-if="w.id!=='author'" class="category row">
            <Icon name="folder" :size="14"/>{{c.label}} <span class="muted">{{c.models.length}}</span>
          </div>
          <div class="ds-grid">
            <article v-for="m in dsOrdered(c.models)" :key="m.path" class="ds-card"
              :class="{down:isBusy(m), dragging:dragId === dsId(m)}"
              draggable="true" @dragstart="dragStart(m,$event)" @dragend="dragEnd" @dragover.prevent @drop.prevent="dropOn(m)">
              <div class="ds-top row">
                <strong class="ds-name" :title="displayName('ds', m)">{{displayName('ds', m)}}</strong>
                <button class="plain" :aria-pressed="isPinned('ds',m)" @click="pin(m)"
                  :title="isPinned('ds',m)?t('取消顶置'):t('顶置')" :aria-label="isPinned('ds',m)?t('取消顶置'):t('顶置')"><Icon name="pin" :size="14"/></button>
                <button class="plain" :title="t('编辑')" :aria-label="t('编辑')" @click="editItem=m"><Icon name="edit" :size="14"/></button>
              </div>
              <div class="muted row">
                <span>{{m.lang}}</span>
                <span v-if="w.id==='author'">{{authorOf('ds',m) || m.author}}</span>
                <span v-for="tg in tagsOf('ds',m)" :key="tg">{{tg}}</span>
              </div>
              <div v-if="m.dependencyOnly" class="caution">{{ t('缺少匹配声码器') }} · OpenVPI {{m.dependency}}</div>
              <div v-else-if="m.dependency" class="muted">{{ t('含声码器') }} · OpenVPI {{m.dependency}}</div>
              <details>
                <summary>{{t(m.source)}} · {{ t('来源与许可') }}</summary>
                <p v-if="m.desc">{{t(m.desc)}}</p>
                <p>{{ t(m.license) }}</p>
                <div class="row">
                  <button class="plain" @click="bridge.openExternal(m.terms || m.url)">{{ t('授权条款') }}</button>
                  <button class="plain" @click="bridge.openExternal(m.url)">{{ t('打开来源') }}</button>
                </div>
              </details>
              <div class="ds-foot row">
                <span v-if="m.installed || m.dependencyOnly" :class="m.installed ? 'ready' : 'muted'" :title="m.dir">
                  {{m.installSource === 'import' ? t('已导入') : m.installSource === 'download' ? t('已下载') : t('已安装')}}
                </span>
                <span v-else class="muted">{{human(m.transferSize || m.size)}}</span>
                <span class="grow"></span>
                <button v-if="isBusy(m)" class="btn sm ds-btn" :disabled="prog[m.registryId].canceling" @click="ds.cancelVoicebankDownload(m.registryId)">
                  {{t('取消')}} {{ prog[m.registryId].percent || 0 }}%
                </button>
                <template v-else-if="m.installed && m.dir">
                  <button class="btn sm ds-btn" :disabled="!ds.enabled || !ds.depsOk || singerStore.busy || (!!preview && (preview !== m.path || !playing))"
                    @click="listen(m)">{{preview===m.path ? (playing ? t('停止') : t('正在渲染')) : t('试听')}}</button>
                  <button class="btn sm primary ds-btn" :disabled="singerStore.busy" @click="addVoice(m)">{{ t('新建歌声轨') }}</button>
                </template>
                <button v-else class="btn sm primary ds-btn" :disabled="loading || importing" @click="startDownload(m)">
                  <Icon name="download" :size="13"/> {{m.dependencyOnly ? t('声码器') + ' · ' + human(m.transferSize) : m.needsRepair ? t('修复') : prog[m.registryId]?.error ? t('重试') : t('下载')}}
                </button>
              </div>
              <div v-if="isBusy(m)" class="progress muted" aria-live="polite">
                <progress :value="prog[m.registryId].percent" max="100"></progress>
                {{phaseText(m)}}
              </div>
              <div v-else-if="prog[m.registryId]?.error && !m.installed" class="error" role="alert">{{prog[m.registryId].error}}</div>
            </article>
          </div>
        </div>
      </section>
      <div v-if="!filteredWorks.length && !others.length" class="empty">
        <Icon name="search" :size="22"/><b>{{ t('没有匹配的声库') }}</b>
        <button class="btn sm" @click="resetFilters">{{ t('清除筛选') }}</button>
      </div>
    </template>
    <template v-if="!errMsg && (!loading || data) && (more || others.length)">
      <span class="muted">{{t('前往配布页核对许可，下载后手动导入。')}}</span>
      <div class="ds-grid">
        <button v-for="[name,url] in others" :key="url" class="ds-link row" @click="bridge.openExternal(url)">
          <strong>{{ t(name) }}</strong>
          <span class="muted">{{name.includes('流浪者') ? '日本語 · B2–C4' : url.split('/')[2]}}</span>
          <Icon name="export" :size="14"/>
        </button>
        <span v-if="!others.length">{{t('无匹配结果')}}</span>
      </div>
    </template>
  </div>
  <Transition name="ov">
    <ItemMetaEditor v-if="editItem" kind="ds" :item="editItem" :raw-name="editItem.name" @close="editItem=null"/>
  </Transition>
</template>

<style scoped>
.ds-cat,.ds-work,.block { display:flex;flex-direction:column;min-width:0;gap:var(--sp-3) }
.ds-cat { color:var(--text); font-size:var(--fs-sm); }
.ds-cat :focus-visible { outline:2px solid var(--accent); outline-offset:2px }
.row { display:flex; align-items:center; flex-wrap:wrap; gap:var(--sp-2); }
.grow { flex:1 }
.ds-tools,.ds-bar,.ds-works { min-width:0 }
.ds-status,.ds-search,.plain,.ds-wchip { display:inline-flex; align-items:center; gap:var(--sp-2); }
.ds-tools,.ds-status,.muted,.category { color:var(--text2) }
.ds-engine,.ds-works { border-bottom:1px solid var(--hairline); padding-bottom:var(--sp-3) }
.ds-search,select { min-width:0;min-height:34px; border:1px solid var(--hairline); border-radius:var(--r-md); background:var(--surface);color:var(--text2);padding:0 9px; }
.ds-search { flex:1 1 218px; }
.ds-search input { border:none; background:transparent; color:var(--text); min-width:0; flex:1; font-size:inherit; min-height:30px }
.ds-search input:focus { outline:none }
.ds-search:focus-within { border-color:var(--accent) }
select {max-width:100%;font-size:inherit}
.plain,.ds-wchip { color:var(--text2);border:0;background:transparent;cursor:pointer;padding:5px;border-radius:var(--r-md);font-size:inherit;}
.ds-wchip {padding:7px 10px;}
.ds-wchip small {font-variant-numeric:tabular-nums;opacity:.9}
.plain:hover,.ds-wchip:hover,.plain[aria-pressed=true] {background:var(--surface);color:var(--accent)}
.ds-wchip[aria-pressed=true] {background:color-mix(in srgb,var(--accent) 14%,var(--surface));color:var(--accent);font-weight:600}
.ready {color:var(--ok)}
.caution {color:var(--warning)}
.error {color:var(--danger);overflow-wrap:anywhere}
.ds-grid { display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,266px),1fr));gap:var(--sp-3); }
.ds-card,.ds-link { border:1px solid var(--hairline);border-radius:var(--r-lg);background:var(--surface);padding:var(--sp-3);min-width:0;overflow-wrap:anywhere; }
.ds-card { display:flex;flex-direction:column;gap:var(--sp-2); }
.ds-link { cursor:pointer; text-align:left; color:var(--text); }
.ds-link strong { flex:1 1 130px }
.ds-link:hover,.ds-card:hover,.ds-card.down,.ds-card:focus-within { border-color:color-mix(in srgb,var(--accent) 45%,var(--hairline)); }
.ds-card.dragging {opacity:.55}
.ds-name { flex:1;min-width:0;font-size:var(--fs-md);line-height:1.4 }
.ds-top {flex-wrap:nowrap; gap:var(--sp-1)}
.ds-foot { margin-top:auto;padding-top:var(--sp-1) }
.ds-foot .ds-btn { min-height:30px; }
details {color:var(--text2)}
summary {cursor:pointer}
summary:hover {color:var(--accent)}
details p {margin:var(--sp-2) 0 0;line-height:1.6}
details .plain,.ds-work-head .plain {color:var(--accent);padding-inline:0}
.ds-cat button:disabled { opacity:.55;cursor:default }
.progress { font-variant-numeric:tabular-nums }
progress { display:block;width:100%;height:6px;accent-color:var(--accent);margin-bottom:var(--sp-1) }
.empty { display:grid;gap:var(--sp-3);justify-items:center;padding:44px 0;color:var(--text2) }
</style>
