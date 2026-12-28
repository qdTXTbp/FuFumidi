<script setup>
import { ref, computed, onMounted, onBeforeUnmount, watch, nextTick } from 'vue';
import Icon from '../Icon.vue';
import VoiceSources from '../models/VoiceSources.vue';
import sources from '../../core/voice_sources.json';
import voiceAliases from '../../core/hoyo_voice_aliases.json';
import { games, matchesWork, voiceCards, voiceFilter, makeVoiceIndex } from '../../core/voice_discovery.js';
import { t } from '../../core/i18n.js';
import { useAppStore } from '../../stores/app';

const app = useAppStore();
const bridge = window.fuBridge || {};
const toast = (message, kind = 'info') => app.toast(message, kind);
const models = ref([]);
const packs = ref([]);
const catalog = ref(null);
const loading = ref(false);
const busy = ref(false);
const checking = ref(new Set());
const progress = ref({});
const failed = ref({});
const error = ref('');
const section = ref('online');
const lang = ref('');
const work = ref('');
const q = ref('');
const pitch = ref('');
const page = ref(1);
const perPage = 30;
const entries = computed(() => [
  { id: 'online', text: t('在线下载'), count: packs.value.length },
  { id: 'local', text: t('本地音色'), count: models.value.length },
  { id: 'publisher', text: t('角色来源'), count: sources.rvc.length },
  { id: 'community', text: t('社区索引'), count: catalog.value?.models.length || 0 },
]);
const rows = computed(() => section.value === 'online' ? packs.value
  : section.value === 'local' ? models.value : catalog.value?.models || []);
const unique = key => [...new Set(rows.value.map(m => m[key]).filter(Boolean))];
const langs = computed(() => unique('lang'));
const works = computed(() => section.value==='online' ? unique('family') : unique('work'));
const packState = ref('');
const sourceOnly = ref('');
const choice = ref({});
const panel = ref(null);
const indexVoice = makeVoiceIndex(voiceAliases);
const indexed = computed(() => rows.value.map(m=>({
  m, index:indexVoice(m.family || m.work, m.character || m.name, m.lang,
    m.name, m.credit, m.license, m.author, m.sr ? (m.sr / 1000)+'k' : '', m.version),
})));
const origin = computed(() => packs.value.find(row=>row.source===sourceOnly.value)?.author || '');
const quickWorks = computed(() => [
  ['',t('全部')],['hoyo',t('米哈游')],...games.map(([,work])=>[work,t(work)]),
].map(([id,label])=>({id,label,count:packs.value.filter(m=>matchesWork(m.family,id)).length})).filter(x=>x.count));
const filtered = computed(() => {
  const matches=voiceFilter(q.value);
  const online=section.value==='online';
  return indexed.value.filter(({m,index}) => {
    if (lang.value && m.lang !== lang.value) return false;
    if (!matchesWork(online ? m.family : m.work,work.value)) return false;
    if (pitch.value && (m.kind === 'asset' || (m.f0 === false ? 'off' : 'on') !== pitch.value)) return false;
    if (online) {
      if (sourceOnly.value && m.source!==sourceOnly.value) return false;
      if (packState.value==='progress' ? !progress.value[m.id] : packState.value && m.state!==packState.value) return false;
    }
    return matches(index);
  }).map(row=>row.m);
});
const cards = computed(() => section.value==='online' ? voiceCards(filtered.value,choice.value) : filtered.value);
const pages = computed(() => Math.max(1, Math.ceil(cards.value.length / perPage)));
const shown = computed(() => cards.value.slice((page.value-1)*perPage, page.value*perPage));
function resetFilters() {
  lang.value = work.value = pitch.value = q.value = packState.value = sourceOnly.value = '';
  page.value=1;
}
watch(section, resetFilters);
watch([lang,work,pitch,q,packState,sourceOnly], () => { page.value=1; });
watch(pages, max => { page.value = Math.min(page.value, max); });
async function goPage(number) {
  if (!Number.isInteger(number) || number < 1 || number > pages.value) return;
  page.value=number;
  await nextTick();
  panel.value?.scrollIntoView({block:'start',behavior:'instant'});
}
function goCover(id) {
  app.pendingCoverVoice = id;
  app.setView('cover');
}
watch(pages, max => { page.value = Math.min(page.value, max); });

function speed(bps) {
  return bps >= 1e6 ? (bps / 1e6).toFixed(1)+' MB/s' : Math.max(1,Math.round(bps/1e3))+' KB/s';
}
function human(n) {
  if (!n) return '—';
  return n >= 1e9 ? (n/1e9).toFixed(2)+' GB' : (n/1e6).toFixed(1)+' MB';
}
const srTxt = sr => sr ? sr/1000 + ' kHz' : '';
const language = l => ['中文','日语','英语','韩语','未标语言'].includes(l) ? t(l) : l;
const message = e => e?.error || e?.message || t('失败');
let request = 0;
let unsubscribe;

async function refresh() {
  if (!bridge.rvcList) { error.value = t('请使用桌面版 FuFumidi'); return; }
  const seq = ++request;
  loading.value = true;
  error.value = '';
  try {
    const [local, remote] = await Promise.all([bridge.rvcList(), bridge.rvcDownloadStatus()]);
    if (seq !== request) return;
    if (!local?.ok) throw local;
    models.value = local.models || [];
    if (!remote?.ok) throw remote;
    packs.value = remote.items || [];
    for (const row of packs.value) if (row.progress && !progress.value[row.id]) progress.value[row.id] = row.progress;
  } catch (e) { if (seq === request) error.value = message(e); }
  finally { if (seq === request) loading.value = false; }
}
async function loadCatalog(update = false) {
  if (!bridge.rvcCatalog) return;
  busy.value = true;
  try {
    if (update) {
      const r = await bridge.rvcRefreshCatalog();
      if (!r?.ok) throw r;
    }
    const response = await bridge.rvcCatalog();
    if (!response?.ok) throw response;
    catalog.value = response.catalog;
  } catch (e) { toast(message(e), 'warn'); }
  finally { busy.value = false; }
}
async function openPage(url) {
  try {
    const r = await bridge.rvcOpenCatalogPage(url);
    if (!r?.ok) throw r;
  } catch (e) { toast(message(e), 'warn'); }
}
function onProgress(p) {
  if (p.done) {
    delete progress.value[p.id];
    if (!p.ok && !p.canceled) failed.value[p.id] = message(p);
    refresh();
  } else progress.value[p.id] = p;
}
async function showPublisher(row) {
  section.value='online';
  await nextTick();
  sourceOnly.value = row.url;
}
async function start(item) {
  if (progress.value[item.id] || item.state !== 'missing') return;
  if (item.researchOnly || item.termsRequired) {
    const notes = [item.credit, t(item.license), item.terms, ''];
    if (item.researchOnly) notes.push(t('仅供研究使用。确认已阅读并同意上游条款后下载。'));
    if (item.termsRequired) notes.push(t('已阅读上游条款，确认拥有所需授权并信任此来源的权重和检索索引。'));
    if (!await app.confirmDialog({title:item.name, msg:notes.join('\n'), okText:t('同意并下载')})) return;
  }
  const id = item.id;
  if (progress.value[id]) return;
  progress.value[id] = { percent: 0 };
  delete failed.value[id];
  try {
    const r = await bridge.rvcDownload(id, !!(item.researchOnly || item.termsRequired));
    if (!r?.ok && !r?.canceled && !r?.active) throw r;
    if (r?.ok) toast(item.name + ' · ' + t('已安装'), 'ok');
  } catch (e) { failed.value[id] = message(e); }
  finally { delete progress.value[id]; refresh(); }
}
async function cancel(id) {
  try {
    const r = await bridge.rvcCancelDownload(id);
    if (!r?.ok) throw r;
  } catch (e) { toast(message(e), 'warn'); refresh(); }
}
onMounted(() => {
  unsubscribe = bridge.onRvcDownloadProgress?.(onProgress);
  refresh();
  loadCatalog();
});
onBeforeUnmount(() => { request++; unsubscribe?.(); });

/* ---- 导入 ---- */
async function importFolder() {
  if (!bridge || !bridge.rvcPickFolder) return toast(t('请使用桌面版 FuFumidi'), 'warn');
  const picked = await bridge.rvcPickFolder();
  if (!picked || picked.canceled) return;
  const r = await bridge.rvcImportFolder(picked.dir, {}).catch((e) => ({ ok: false, error: String(e && e.message || e) }));
  if (r && r.ok) { toast(t('已导入') + '：' + r.model.name, 'ok'); section.value = 'local'; await refresh(); await probe(r.model.id); }
  else toast((r && r.error) || t('失败'), 'warn');
}

async function importFiles() {
  if (!bridge || !bridge.rvcPickFiles) return toast(t('请使用桌面版 FuFumidi'), 'warn');
  const picked = await bridge.rvcPickFiles();
  if (!picked || picked.canceled || !picked.files) return;
  const weights = picked.files.filter(p => /\.pth?$/i.test(p));
  const indexes = picked.files.filter(p => /\.index$/i.test(p));
  if (weights.length !== 1 || indexes.length > 1) return toast(t('请选择一份 .pth 或 .pt 权重，最多搭配一份 .index 索引。'), 'warn');
  const files = { model: weights[0], index: indexes[0] };
  const r = await bridge.rvcImportFiles(files, { name: String(files.model).replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '') })
    .catch((e) => ({ ok: false, error: String(e && e.message || e) }));
  if (r && r.ok) { toast(t('已导入') + '：' + r.model.name, 'ok'); section.value = 'local'; await refresh(); await probe(r.model.id); }
  else toast((r && r.error) || t('失败'), 'warn');
}

async function importZip() {
  if (!bridge || !bridge.rvcPickZip) return toast(t('请使用桌面版 FuFumidi'), 'warn');
  const picked = await bridge.rvcPickZip();
  if (!picked || picked.canceled) return;
  busy.value = true;
  const r = await bridge.rvcImportZip(picked.path, {}).catch((e) => ({ ok: false, error: String(e && e.message || e) }));
  busy.value = false;
  if (r && r.ok) { toast(t('已导入') + '：' + r.model.name, 'ok'); section.value = 'local'; await refresh(); await probe(r.model.id); }
  else toast((r && r.error) || t('失败'), 'warn');
}

/** 校正：让引擎读权重，把真实的 version / f0 / 采样率回写清单 */
async function probe(id) {
  if (!bridge || !bridge.rvcProbe || checking.value.has(id)) return;
  checking.value.add(id);
  try {
    const r = await bridge.rvcProbe(id).catch(() => null);
    await refresh();
    if (!models.value.some(m => m.id === id)) return;
    if (r?.ok) toast(t('校正完成'), 'ok');
    else if (r?.code === 'RVC_INVALID_WEIGHTS') toast(t('权重校验失败，请更换模型文件后重新校正。'), 'warn');
    else toast(t('未能校验音色，请检查推理包后重试。'), 'warn');
  } finally {
    checking.value.delete(id);
  }
}

async function remove(m) {
  if (!window.confirm(t('删除') + '「' + m.name + '」？' + (m.external ? '（' + t('引用式导入：删除只注销条目，不会删你的原文件') + '）' : ''))) return;
  const r = await bridge.rvcRemove(m.id).catch(() => null);
  if (r && r.ok) { toast(t('已删除'), 'ok'); await refresh(); }
  else toast((r && r.error) || t('删除失败'), 'warn');
}

</script>

<template>
  <div class="sm-wrap" ref="panel">
    <div class="sm-bar">
      <div class="sm-tabs" role="group" :aria-label="t('翻唱模型')">
        <button v-for="entry in entries" :key="entry.id" class="btn sm"
          :aria-pressed="section===entry.id" @click="section=entry.id">
          {{entry.text}} <span>{{ entry.count }}</span>
        </button>
      </div>
      <button class="btn sm ghost" :disabled="loading" @click="refresh"><Icon name="refresh" :size="14" /> {{ t('刷新') }}</button>
      <div class="sm-bar sm-imports">
        <button class="btn sm" :disabled="busy" @click="importFolder"><Icon name="folder" :size="13" /> {{ t('文件夹') }}</button>
        <button class="btn sm" :disabled="busy" @click="importFiles"><Icon name="import" :size="13" /> {{ t('文件') }}</button>
        <button class="btn sm" :disabled="busy" @click="importZip"><Icon name="box" :size="13" /> ZIP</button>
      </div>
    </div>
    <VoiceSources v-if="section==='publisher'" :rows="sources.rvc">
      <template #default="{row}">
        <button v-if="packs.some(m=>m.source===row.url)" class="btn sm" @click="showPublisher(row)">{{t('查看音色')}}</button>
      </template>
    </VoiceSources>
    <template v-else>
    <div class="sm-bar">
      <input class="text-input sm-search" type="search" v-model="q" :placeholder="t('搜索音色、来源或授权')"
        :aria-label="t('搜索音色、来源或授权')" @keydown.esc.stop="q=''" />
      <select v-if="langs.length" v-model="lang" class="text-input sm-sel" :aria-label="t('语言')">
        <option value="">{{t('全部语言')}}</option>
        <option v-for="l in langs" :key="l" :value="l">{{language(l)}}</option>
      </select>
      <select v-if="works.length" class="text-input sm-sel" v-model="work" :aria-label="t('作品')">
        <option value="">{{ t('全部作品') }}</option>
        <option v-if="section==='online'" value="hoyo">{{t('米哈游')}}</option>
        <option v-for="w in works" :key="w" :value="w">{{ t(w) }}</option>
      </select>
      <select v-if="section!=='community'" class="text-input sm-sel" v-model="pitch" :aria-label="t('音高控制')">
        <option value="">{{ t('全部音色') }}</option>
        <option value="on">{{ t('支持移调') }}</option>
        <option value="off">{{ t('无音高控制') }}</option>
      </select>
      <select v-if="section==='online'" v-model="packState" class="text-input sm-sel" :aria-label="t('全部状态')">
        <option value="">{{t('全部状态')}}</option>
        <option value="missing">{{t('可下载')}}</option>
        <option value="ready">{{t('已安装')}}</option>
        <option value="progress">{{t('下载中')}}</option>
      </select>
      <span class="muted small" role="status">{{filtered.length}} / {{rows.length}}</span>
    </div>
    <div class="sm-quick" v-if="section==='online' && quickWorks.length>1" role="group" :aria-label="t('作品')">
      <button v-for="key in quickWorks" :key="key.id" type="button"
        :aria-pressed="work===key.id" @click="work=key.id">
        {{key.label}} <small>{{key.count}}</small>
      </button>
      <button type="button" v-if="sourceOnly" class="sm-source" @click="sourceOnly=''">{{origin}} ×</button>
      <span v-if="pages>1" class="sm-paging">
        <button class="sm-step" :aria-label="t('上一页')" :disabled="page<=1" @click="goPage(page-1)">‹</button>
        <select class="text-input" :value="page" :aria-label="t('页码')" @change="goPage(Number($event.target.value))">
          <option v-for="n in pages" :key="n" :value="n">{{n}} / {{pages}}</option>
        </select>
        <button class="sm-step" :aria-label="t('下一页')" :disabled="page>=pages" @click="goPage(page+1)">›</button>
      </span>
    </div>
    <div v-if="error" class="sm-warn" role="alert">{{ error }}</div>
    <div v-if="section==='online'" class="sm-grid">
      <article v-for="{key,item,variants} in shown" :key="key" class="sm-card" :class="{ 'sm-base':item.kind==='asset' }">
        <div class="sm-head">
          <Icon :name="item.kind==='asset'?'box':'mic'" :size="16" />
          <strong :title="item.name">{{item.character || item.name}}</strong>
          <span v-if="item.character" class="sm-series">{{t(item.family)}}</span>
          <span class="sm-size">{{ human(item.size) }}</span>
        </div>
        <div v-if="variants.length>1" class="sm-langs" role="group" :aria-label="item.character+' · '+t('语言')">
          <button type="button" v-for="v in variants" :key="v.id" :aria-pressed="v.id===item.id"
            :title="v.name" @click="choice[key]=v.id">
            {{language(v.lang)}}<span v-if="v.state==='ready'" :aria-label="t('已安装')"> ✓</span><span v-else-if="progress[v.id]"> {{progress[v.id].percent}}%</span>
          </button>
        </div>
        <div class="sm-meta" v-if="item.kind==='voice'">
          <span v-if="variants.length===1">{{language(item.lang)}}</span>
          <span>{{srTxt(item.sr)}}</span>
          <span v-if="item.hasIndex">.index</span>
          <b :class="{ 'sm-ok':item.f0 }">{{item.f0 ? t('支持移调') : t('无音高控制')}}</b>
        </div>
        <div class="sm-meta" v-else>
          <span>{{ item.id==='rvc-hubert' ? t('RVC 内容编码器') : t('音高提取 · PM 可替代') }}</span>
          <b>{{t('仅限研究')}}</b>
        </div>
        <span class="sm-meta" :title="item.credit">{{item.credit}}</span>
        <div class="sm-bar sm-foot">
          <button class="sm-link" @click="openPage(item.source)">{{t('来源')}}</button>
          <button class="sm-link sm-policy" @click="openPage(item.terms)">{{t(item.license)}}{{item.researchOnly?' · '+t('使用条款'):''}}</button>
          <template v-if="item.state==='ready'">
            <span class="sm-right sm-ok">{{t('已安装')}}</span>
            <button v-if="item.kind==='voice'" type="button" class="btn sm" @click="goCover(item.id)">{{t('用于翻唱')}}</button>
          </template>
          <span v-else-if="item.state==='occupied'" class="sm-warn">{{t('目标目录冲突')}}</span>
          <button v-else-if="progress[item.id]" class="btn sm sm-right" @click="cancel(item.id)">
            {{t('取消')}} · {{progress[item.id].percent}}%
          </button>
          <button v-else class="btn sm sm-right" @click="start(item)">
            <Icon name="download" :size="14" /> {{failed[item.id] ? t('重试') : t('下载')}}
          </button>
        </div>
        <template v-if="progress[item.id]">
          <progress :value="progress[item.id].percent" max="100" :aria-label="item.name" />
          <span v-if="progress[item.id].speed>0" class="sm-size">{{speed(progress[item.id].speed)}}</span>
        </template>
        <div v-if="failed[item.id]" class="sm-warn" role="alert">{{failed[item.id]}}</div>
      </article>
    </div>
    <div v-else-if="section==='local'" class="sm-grid">
      <article v-for="m in shown" :key="m.id" class="sm-card">
        <div class="sm-head"><Icon name="mic" :size="16"/><strong>{{m.name}}</strong><span class="sm-size">{{human(m.size)}}</span></div>
        <div class="sm-meta"><span>{{m.engine?.toUpperCase()}} {{m.version}} {{srTxt(m.sr)}}</span>
          <span v-if="m.lang">{{language(m.lang)}}</span><span v-if="m.external">{{t('引用')}}</span>
          <span v-if="m.f0===false">{{t('无音高控制')}}</span>
        </div>
        <div class="sm-meta" :title="m.dir">{{m.dir}}</div>
        <div v-if="m.invalidWeights" class="sm-warn">{{t('权重校验失败，请更换模型文件后重新校正。')}}</div>
        <div v-else-if="!m.ready" class="sm-warn">{{m.missing?.length ? t('缺文件')+' · '+m.missing.join(' / ') : t('引擎未识别')}}</div>
        <div class="sm-bar sm-foot">
          <span v-if="m.license" class="sm-meta">{{m.license}}</span>
          <button v-if="m.ready" class="btn sm sm-right" @click="goCover(m.id)">{{t('用于翻唱')}}</button>
          <button class="btn sm" :class="{'sm-right':!m.ready}" :disabled="checking.has(m.id)" @click="probe(m.id)">{{checking.has(m.id)?t('正在校验音色…'):t('校验')}}</button>
          <button class="btn sm ghost danger" :disabled="checking.has(m.id)" @click="remove(m)">{{m.external?t('移除引用'):t('删除')}}</button>
        </div>
      </article>
    </div>
    <template v-else>
      <div class="sm-bar">
        <span class="muted small">CC BY-NC 4.0 · {{t('非商用 · 须署名训练者')}}</span>
        <button class="btn sm ghost" :disabled="busy" @click="loadCatalog(true)">{{ t('刷新目录') }}</button>
        <button class="btn sm" @click="openPage(catalog.repos[0].site)" :disabled="!catalog?.repos?.length">{{t('去 ModelScope 下载')}}</button>
      </div>
      <div v-if="shown.length" class="sm-cat">
        <div v-for="m in shown" :key="m.id" class="sm-bar sm-row">
          <b>{{m.name}}</b><span class="muted small">{{m.work}} · {{language(m.lang)}} · {{srTxt(m.sr)}}</span>
          <span class="sm-size">{{human(m.pthSize)}}<template v-if="m.indexSize"> + {{human(m.indexSize)}}</template></span>
        </div>
      </div>
    </template>
    <div v-if="!filtered.length && !loading && !error" class="muted small" role="status">
      {{section==='local' && !models.length ? t('还没有导入任何翻唱模型') : t('该分类暂无模型')}}
      <button v-if="q||lang||work||pitch||packState||sourceOnly" type="button" class="sm-link" @click="resetFilters">{{t('重置筛选')}}</button>
    </div>
    <div v-if="pages>1" class="sm-bar">
      <button class="btn sm" :disabled="page===1" @click="goPage(page-1)">{{t('上一页')}}</button>
      <span role="status">{{page}} / {{pages}}</span>
      <button class="btn sm" :disabled="page===pages" @click="goPage(page+1)">{{t('下一页')}}</button>
    </div>
    </template>
  </div>
</template>
<style scoped>
.sm-quick,.sm-paging,.sm-langs { display:flex; align-items:center; flex-wrap:wrap; gap:var(--sp-1); }
.sm-quick button,.sm-langs button { font:inherit; font-size:var(--fs-xs); color:var(--slate); padding:5px 8px; background:transparent; border:1px solid transparent; border-radius:var(--r-sm); cursor:pointer; line-height:1.4; }
.sm-quick button:hover:not(:disabled),.sm-langs button:hover { background:var(--surface-soft); color:var(--ink); }
.sm-quick button[aria-pressed="true"],.sm-langs button[aria-pressed="true"] { color:var(--accent); border-color:color-mix(in srgb,var(--accent) 24%,transparent); background:color-mix(in srgb,var(--accent) 9%,var(--surface)); font-weight:650; }
.sm-quick small { margin-left:3px; font-variant-numeric:tabular-nums; }
.sm-paging { margin-left:auto; flex-wrap:nowrap; }
.sm-paging .text-input { width:auto; min-width:72px; padding:3px 6px; font-size:var(--fs-xs); }
.sm-quick .sm-step { font-size:var(--fs-xl); line-height:1; }
.sm-quick button:disabled { opacity:.4; cursor:default; }
.sm-langs { gap:3px; align-self:flex-start; }
.sm-langs button { padding:3px 8px; border-color:var(--hairline); }
.sm-series { font-size:var(--fs-xs); color:var(--slate); }
.sm-quick .sm-source { border-color:var(--hairline); color:var(--accent); }
.sm-head strong { overflow-wrap:anywhere; }
.sm-foot .sm-policy { max-width:100%; text-align:left; }
.sm-grid .sm-foot .sm-link { font-size:var(--fs-xs); }

.sm-wrap { display:flex; flex-direction:column; gap:var(--sp-3); color:var(--ink); min-width:0; }
.sm-bar, .sm-tabs, .sm-head, .sm-meta { display:flex; flex-wrap:wrap; align-items:center; gap:var(--sp-2); min-width:0; }
.sm-tabs { gap:var(--sp-1); }
.sm-tabs button[aria-pressed="true"] { background:var(--accent); color:var(--on-brand); }
.sm-tabs span { font-size:var(--fs-xs); font-family:var(--mono); }
.sm-search { flex:1 1 180px; min-width:0; }
.sm-sel { width:auto; max-width:min(100%,236px); }
.sm-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(min(100%,292px),1fr)); gap:var(--sp-3); }
.sm-card { display:flex; flex-direction:column; gap:var(--sp-2); padding:var(--sp-3); border-radius:var(--r-lg); border:1px solid var(--hairline); min-width:0; background:var(--surface); overflow-wrap:anywhere; }
.sm-card.sm-base { background:var(--surface-soft); }
.sm-head { font-size:var(--fs-sm); }
.sm-imports, .sm-size, .sm-right { margin-left:auto; }
.sm-size { font-family:var(--mono); white-space:nowrap; }
.sm-meta, .sm-size { color:var(--slate); font-size:var(--fs-xs); }
.sm-foot { margin-top:auto; font-size:var(--fs-xs); }
.sm-ok, .sm-link { color:var(--accent); font-weight:600; }
.sm-link { padding:var(--sp-1) 0; border:0; background:transparent; cursor:pointer; font-size:inherit; }
.sm-link:hover { text-decoration:underline; }
.sm-warn { color:var(--error); font-size:var(--fs-sm); overflow-wrap:anywhere; }
.sm-cat { border:1px solid var(--hairline); border-radius:var(--r-lg); }
.sm-row { padding:var(--sp-2) var(--sp-3); font-size:var(--fs-sm); overflow-wrap:anywhere; }
.sm-row + .sm-row { border-top:1px solid var(--hairline); }
.sm-wrap :focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
.sm-wrap progress { width:100%; height:6px; accent-color:var(--accent); }
</style>
