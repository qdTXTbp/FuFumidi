<script setup>
// 音色工坊：选择 / 下载 / 管理 SF2 音色库，并持久化「播放时使用」的选择
import { ref, reactive, computed, onMounted, onBeforeUnmount } from 'vue';
import Icon from '../components/Icon.vue';
import SynthVoiceLab from '../components/SynthVoiceLab.vue';
import { useAppStore } from '../stores/app';
import { useSettingsStore } from '../stores/settings';
import { setActiveSoundfontRef, tryDefaultGm, getSynth, ensureAudio, playbackSource,
  setManualPreset, applySoundfont, readyForMidi } from '../audio.js';
import { t, getLang } from '../core/i18n.js';
import { orderList, isPinned, togglePin, loadUserMeta } from '../core/usermeta.js';
import CatalogOrderMenu from '../components/CatalogOrderMenu.vue';
import { useCatalogOrder } from '../core/catalog_order.js';

const app = useAppStore();
const settings = useSettingsStore();
const toast = (m, type) => app.toast(m, type);
const bridge = window.fuBridge;

const registry = ref([]);
const librarySearch=ref('');
const libraryStatus=ref('all');
const visibleRegistry=computed(()=>{
  const words=librarySearch.value.trim().toLowerCase().split(/\s+/);
  return registry.value.filter(item=>{
    const local=item.source==='builtin'||item.downloaded;
    if (libraryStatus.value==='local'&&!local) return false;
    if (libraryStatus.value==='remote'&&local) return false;
    const corpus=[sfName(item),sfCategory(item),item.id,item.license,sfDesc(item)].join(' ').toLowerCase();
    return words.every(word=>corpus.includes(word));
  });
});
const customs = ref([]);
const sfDir = ref('');
const loading = ref(false);
const busySf = ref(false);          // 大音色加载遮罩（解析需短暂占用主线程）
const selectedPath=ref('internal');
const activePath=computed(()=>playbackSource.value.source || (playbackSource.value.status==='idle'?selectedPath.value:''));
const choices=computed(()=>{
  if(!playbackSource.value.preset)return [];
  const presets=getSynth()?._sf2Presets;
  return [...(presets||[])].sort((a,b)=>a-b).map(k=>({
    key:k,text:Math.floor(k/128)+' / '+(k%128)+'  '+(presets.names?.get(k)||'')
  }));
});
function hearPreset(){
  const {ctx,synth}=ensureAudio();
  if(ctx.state==='suspended')void ctx.resume();
  synth.preview(60,undefined,94,.68);
}
   // 当前启用的音色来源（'internal' 或 SF2 路径）
const defaultGm = ref(true);           // P0-5：启动时自动加载内置 GM 音色（设置 default_gm）
const prog = reactive({});            // 下载进度 { id: { percent, active, error } }
let offProg = null;
const previewBuf = reactive({});      // 预览按钮忙碌态
const canceling = reactive({});       // 已请求取消的 id：用于忽略后续进度事件

/* ---------------- 用户元数据（名字 / 作者 / 来源 / 标签 / 分类） ----------------
   落在**数据根**的 usermeta.json（见 main/usermeta.js）。为什么必须单独存：
   sf-workshop:list 每次刷新都会**重算**，用户改的东西写进那份结果里，刷新即丢。
   约定：字段为空 = 用原始值（所以"恢复原名"就是把字段清空）。 */
const meta = reactive({});            // "<kind>:<id>" → { name, author, source, tags, category, ... }
async function loadMeta() {
  try {
    if (bridge && bridge.usermeta && bridge.usermeta.list) {
      const r = await bridge.usermeta.list();
      if (r && r.ok && r.items) {
        for (const k of Object.keys(meta)) delete meta[k];
        Object.assign(meta, r.items);
      }
    }
  } catch (e) {}
}
const sfMeta = (item) => ((item && item.id) ? (meta['sf:' + item.id] || {}) : {});
function sfLocale(item) {
  const lang = getLang();
  const table = (item && item.i18n) || {};
  return table[lang] || table[lang === 'zh-Hant' ? 'zh-Hant' : String(lang).split('-')[0]] || table.en || null;
}
/** 展示名：用户改过就用用户的，其次当前语言 i18n，最后原始名。 */
const sfName = (item) => sfMeta(item).name || ((sfLocale(item) && sfLocale(item).name) || (item ? item.name : ''));
const sfDesc = (item) => (sfLocale(item) && sfLocale(item).desc) || (item ? item.desc : '');
const sfAuthor = (item) => sfMeta(item).author || '';
const sfTags = (item) => sfMeta(item).tags || [];
const sfCategory = (item) => sfMeta(item).category || ((sfLocale(item) && sfLocale(item).category) || (item ? (item.category || '') : ''));

/** 来源标签：**只按 source 出**，不再看 downloaded —— "来源分不清"的根因就是看了 downloaded。 */
const SF_SOURCE_LABEL = () => ({ builtin: t('随包内置'), downloaded: t('精选下载'), imported: t('本地导入'), curated: t('未安装') });
const sfSourceLabel = (item) => SF_SOURCE_LABEL()[(item && item.source) || ''] || '';

/* ---------------- 编辑导入项（名字 / 作者 / 来源 / 标签 / 分类） ---------------- */
const editId = ref('');
const editForm = reactive({ name: '', author: '', source: '', tags: '', category: '' });
function startEdit(item) {
  if (!item) return;
  const m = sfMeta(item);
  editForm.name = m.name || ''; editForm.author = m.author || ''; editForm.source = m.source || '';
  editForm.tags = (m.tags || []).join('，'); editForm.category = m.category || '';
  editId.value = item.id;
}
function cancelEdit() { editId.value = ''; }
async function saveEdit(item) {
  if (!bridge || !bridge.usermeta || !bridge.usermeta.set) { toast(t('请使用桌面版保存'), 'warn'); return; }
  const patch = {
    name: editForm.name.trim(), author: editForm.author.trim(), source: editForm.source.trim(),
    category: editForm.category.trim(),
    tags: editForm.tags.split(/[，,\s]+/).map((s) => s.trim()).filter(Boolean),
  };
  const r = await bridge.usermeta.set('sf', item.id, patch);
  if (r && r.ok) { editId.value = ''; await loadMeta(); toast(t('已保存'), 'ok'); }
  else toast(t('保存失败：') + ((r && r.error) || ''), 'warn');
}
async function resetEdit(item) {
  if (!bridge || !bridge.usermeta || !bridge.usermeta.remove) return;
  const r = await bridge.usermeta.remove('sf', item.id);
  if (r && r.ok) { editId.value = ''; await loadMeta(); toast(t('已恢复原始名称'), 'ok'); }
}

/* ---------------- 我的音色搜索：名字 / 作者 / 标签 / 分类 一起搜 ---------------- */
const sfQuery = ref('');
/** 套上用户排序与顶置（与资源中心四页**同一张表、同一套规则**）。 */
const customsOrdered = computed(() => orderList('sf', customs.value));
const customsShown = computed(() => {
  const q = sfQuery.value.trim().toLowerCase();
  if (!q) return customsOrdered.value;
  return customsOrdered.value.filter((it) => [sfName(it), it.name, sfAuthor(it), sfCategory(it), sfTags(it).join(' '), sfDesc(it) || '']
    .join(' ').toLowerCase().indexOf(q) >= 0);
});

/* ---------------- 顶置 / 拖拽排序（导入的音色库） ---------------- */
loadUserMeta();
const cardOrder=useCatalogOrder('sf',()=>customsOrdered.value.map(x=>x.id),text=>toast(text,'warn'));
const sfDragId=cardOrder.dragging;
async function sfPin(it) { await togglePin('sf', it.id); }
function fmtSize(b) {
  if (!b) return '—';
  if (b > 1 << 30) return (b / (1 << 30)).toFixed(1) + ' GB';
  if (b > 1 << 20) return (b / (1 << 20)).toFixed(1) + ' MB';
  return (b / 1024).toFixed(0) + ' KB';
}

async function refresh() {
  loading.value = true;
  try {
    await loadMeta();          // 先把用户改过的名字/标签读进来，再渲染列表
    if (bridge && bridge.sfWorkshop && bridge.sfWorkshop.list) {
      const r = await bridge.sfWorkshop.list() || { registry: [], customs: [], dir: '' };
      registry.value = r.registry || [];
      customs.value = r.customs || [];
      sfDir.value = r.dir || '';
    } else {
      // 网页端：无主进程，仅展示内置 GeneralUser 说明
      registry.value = [];
      customs.value = [];
    }
  } catch (e) {
    toast(t('获取音色清单失败：') + String(e.message || e), 'error');
  }
  loading.value = false;
  await loadActive();
}

async function loadActive() {
  try {
    const s = await settings.load() || {};
    selectedPath.value = (s && s.active_soundfont) || 'internal';
    defaultGm.value = (s && s.default_gm) !== false;
  } catch (e) {}
}

const usingInternal = computed(() => activePath.value === 'internal' || !activePath.value);

function isActive(item) {
  return item && item.path && activePath.value === item.path;
}

// 启用某音色（立即生效 + 持久化）；失败自动重试一次（大 sf2 首载偶发失败）
async function enable(item) {
  if (!item || !item.path) { toast(t('该音色尚未就绪，请先下载或导入'), 'warn'); return; }
  // ★ 超限的音色**加载器读不进来**（`file:readSoundFont` 上限 512MB），
  //   提前拦住并说清原因，别让用户等到"无法读取音色文件"这种无从下手的报错。
  if (item.overLimit) {
    toast(t('该音色超出加载上限（512MB），暂不支持启用'), 'warn');
    return;
  }
  busySf.value = true;
  try {
    const r=await setActiveSoundfontRef(item.path);
    if(r?.superseded)return;
    if(r?.ok && r.using==='sf2'){
      const saved=await settings.save({active_soundfont:item.path});
      if(saved?.ok)selectedPath.value=item.path;
      toast(saved?.ok?t('已启用音色「')+sfName(item)+t('」'):t('已临时启用，设置保存失败'),saved?.ok?'ok':'warn');
    }else toast(t('音色加载失败，请在音色工坊重新选择')+' · '+(r?.error||''),'warn');
  } finally {
    busySf.value = false;
  }
}

async function enableInternal() {
  await settings.save({ active_soundfont: 'internal', default_gm: false });
  await setActiveSoundfontRef('internal');
  selectedPath.value = 'internal';
  defaultGm.value = false;
  toast(t('已使用默认合成器（并关闭内置 GM 自动加载）'), 'ok');
}
/** P0-5：开关默认 GM 自动加载（下次音频初始化/首播生效） */
async function toggleDefaultGm() {
  defaultGm.value = !defaultGm.value;
  await settings.save({ default_gm: defaultGm.value });
  // 打开时立即试一次（不等下次首播）；加载失败会静默保持内置合成器
  if (defaultGm.value) void tryDefaultGm();
  toast(defaultGm.value ? t('已开启内置 GM 自动加载（下次首播生效）') : t('已关闭内置 GM 自动加载'), 'ok');
}

async function download(item) {
  if (!bridge || !bridge.sfWorkshop || !item || !item.id) return;
  if (prog[item.id] && prog[item.id].active) return;
  prog[item.id] = { percent: 0, active: true, error: '' };
  toast(t('开始下载「') + sfName(item) + t('」') + '…');
  try {
    const r = await bridge.sfWorkshop.download(item.id);
    if (r && r.ok) {
      prog[item.id] = { percent: 100, active: false };
      toast(t('音色「') + sfName(item) + t('」下载完成') + (r.existed ? t('（已存在）') : ''), 'ok');
    } else {
      prog[item.id] = { percent: 0, active: false, error: (r && r.error) || t('下载失败') };
      toast(t('下载失败：') + ((r && r.error) || ''), 'error');
    }
    await refresh();
  } catch (e) {
    prog[item.id] = { percent: 0, active: false, error: String(e.message || e) };
    toast(t('下载失败：') + String(e.message || e), 'error');
  } finally {
    delete canceling[item.id];
  }
}

/**
 * 取消下载。
 *
 * ★ **不要立刻把 UI 清掉** —— 早先是 `prog[id] = {percent:0, active:false}` 直接清，
 *   万一主进程那边没真取消（`ctrl` 还是 null 时 abort 是空操作），
 *   下一批进度事件又会把进度条点亮 → 用户看到"取消失败 + 闪动"。
 *   现在：立 `canceling` 标记挡住后续事件 → 通知主进程 → 由 `download()` 的
 *   返回值（`cancelled`）来收尾。
 */
async function cancelDownload(item) {
  if (!item || !item.id) return;
  canceling[item.id] = true;
  const cur = prog[item.id] || {};
  prog[item.id] = { ...cur, active: true, notice: t('正在取消…') };
  try {
    const r = bridge && bridge.sfWorkshop ? await bridge.sfWorkshop.cancel(item.id) : null;
    if (r && r.ok === false) {
      // 主进程说没有进行中的下载 —— 如实告知，并恢复按钮
      delete canceling[item.id];
      prog[item.id] = { percent: 0, active: false, error: '' };
      toast((r && r.error) || t('该音色当前没有进行中的下载'), 'warn');
    }
  } catch (e) {
    delete canceling[item.id];
    toast(t('取消失败：') + String(e.message || e), 'error');
  }
}

async function importLocal() {
  if (!bridge || !bridge.sfWorkshop || !bridge.sfWorkshop.import) { toast(t('请使用桌面版导入音色'), 'warn'); return; }
  try {
    const r = await bridge.sfWorkshop.import();
    if (r && r.ok) { toast(t('已导入音色「') + r.name + t('」'), 'ok'); await refresh(); }
    else if (r && !r.canceled) toast(t('导入失败：') + ((r && r.error) || ''), 'error');
  } catch (e) { toast(t('导入失败：') + String(e.message || e), 'error'); }
}

async function removeItem(item) {
  if(isActive(item)){
    toast(t('请先切换音色，再删除当前音色库'),'warn');
    return;
  }
  const r = await (bridge.sfWorkshop.remove(item.id));
  if (r && r.ok) {
    toast(t('已删除音色「') + sfName(item) + t('」'), 'ok');
    await refresh();
  } else {
    toast(t('删除失败：') + ((r && r.error) || ''), 'error');
  }
}

function openDir() {
  if (bridge && bridge.sfWorkshop && bridge.sfWorkshop.openDir) { bridge.sfWorkshop.openDir(); }
}

// 许可受限音色（manual）：跳转官方下载页，用户解压后经「导入 .sf2 音色」导入
function openOfficial(item) {
  const url = item && item.officialUrl;
  if (!url) return;
  if (bridge && bridge.openExternal) bridge.openExternal(url);
  else if (typeof window !== 'undefined') window.open(url, '_blank');
}

async function preview(item) {
  previewBuf[item.id] = true;
  const {ctx,synth}=ensureAudio();
  if(ctx.state==='suspended')void ctx.resume();
  busySf.value=true;
  let previous,generation;
  try {
    await readyForMidi();
    previous=synth.soundfont.source;
    if(previous!==item.path && app.playing){
      toast(t('请暂停播放后试听其他音色库'),'warn');
      return;
    }
    if(previous!==item.path){
      const result=await applySoundfont(item.path);
      if(!result?.ok)throw Error(result?.error||t('音色不可用'));
    }
    generation=synth.soundfont.generation;
    synth.preview(60,undefined,96,.7);
    await new Promise(resolve=>setTimeout(resolve,850));
  }catch(e){
    toast(t('预览失败：')+String(e.message||e),'error');
  }finally{
    if(previous && previous!==item.path && synth===getSynth() && generation===synth.soundfont.generation)
      await applySoundfont(previous);
    previewBuf[item.id]=false;
    busySf.value=false;
  }
}
onMounted(() => {
  refresh();
  if (bridge && bridge.sfWorkshop && bridge.sfWorkshop.onProgress) {
    offProg = bridge.sfWorkshop.onProgress((p) => {
      if (!p || !p.id) return;
      // ★ 已请求取消后，**忽略后续进度事件** —— 否则后台还在跑的那一轮
      //   会把进度条又点亮，看着像"取消没生效"。
      if (canceling[p.id]) return;
      if (p.done) {
        prog[p.id] = { percent: 100, active: false, error: '' };
      } else if (p.retrying) {
        // ★ 换源/续传是**正常过程**，不是失败：进度条原地保留 + 单独一行提示。
        //   早先这里按 `error` 处理，把 percent 清成 0、active 置 false，
        //   下一轮事件又点亮 → 就是用户看到的"进度条闪动"。
        const cur = prog[p.id] || {};
        prog[p.id] = {
          percent: typeof p.percent === 'number' ? p.percent : (cur.percent || 0),
          active: true, error: '',
          notice: (p.round && p.rounds)
            ? t('第 ') + p.round + '/' + p.rounds + t(' 轮未完成，正在换源/续传…')
            : (p.notice || ''),
        };
      } else if (p.error) {
        prog[p.id] = { percent: 0, active: false, error: p.error };
      } else {
        prog[p.id] = { percent: p.percent || 0, active: true, error: '' };
      }
    });
  }
});
onBeforeUnmount(() => { if (offProg) { try { offProg(); } catch (e) {} offProg = null; } });
</script>

<template>
  <div class="page page-flat">
    <!-- 大音色解析需短暂占用主线程，期间给出遮罩提示，避免误以为卡死 -->
    <Transition name="fade">
    <div v-if="busySf" class="sf-busy-mask">
      <div class="sf-busy-box">
        <Icon name="music" :size="18" />
        <span>{{ t('正在加载音色库…首次解析大音色需要几秒，请稍候') }}</span>
      </div>
    </div>
    </Transition>
    <div class="page-head page-head-sm">
      <div class="page-ic"><Icon name="music" :size="20" /></div>
      <div>
        <div class="page-title">{{ t('音色工坊') }}</div>
        <div class="page-sub">{{ t('选择播放 MIDI 时使用的音色库 · 支持 SF2 下载 / 导入 / 默认合成器') }}</div>
      </div>
    </div>

    <!-- ============ 当前音色 ============ -->
    <div class="card sf-card active-card">
      <div class="sf-head">
        <Icon name="spark" :size="15" />
        <span>{{ t('当前使用的音色') }}</span>
        <span class="sf-active-name">{{ usingInternal ? t('默认合成器') : (activePath.split(/[\\/]/).pop() || '') }}</span>
      </div>
      <div class="sf-active-hint" v-if="playbackSource.status==='loading'" role="status">{{ t('音色加载中，就绪后请重新按键') }}</div>
      <div class="sf-active-hint" v-else-if="playbackSource.status==='error'" role="alert">{{ t('音色加载失败，请在音色工坊重新选择') }} · {{ playbackSource.error }}</div>
      <div class="sf-active-hint" v-else>
        {{ usingInternal
          ? t('正在使用内置 Web Audio 合成器（无外部音色文件，兼容性最好）。')
          : t('正在使用所选 SF2 音色库播放，切换后立即生效并长期保存。') }}
      </div>
      <div v-if="choices.length" class="sf-audition">
        <label for="sf-preset">{{ t('试弹音色') }}</label>
        <select class="text-input" id="sf-preset" :value="playbackSource.preset.key"
          :disabled="busySf" @change="setManualPreset($event.target.value)">
          <option v-for="p in choices" :key="p.key" :value="p.key">{{p.text}}</option>
        </select>
        <button type="button" class="btn sm" :disabled="busySf" @click="hearPreset"><Icon name="play" :size="14"/>{{ t('试听') }}</button>
        <small>{{ t('仅用于试弹，不改变乐曲音轨') }}</small>
        <span v-if="playbackSource.alternative" role="status">{{t('原预设不可用，已选用本库可用音色')}}</span>
      </div>
      <div class="sf-actions" style="margin-top:12px">
        <button class="btn sm" @click="enableInternal" :disabled="usingInternal && !defaultGm && playbackSource.status!=='error'">{{ t('使用默认合成器') }}</button>
        <button class="btn sm" @click="openDir" :disabled="!sfDir">{{ t('打开音色目录') }}</button>
        <button class="btn sm primary" @click="importLocal">{{ t('导入 .sf2 音色') }}</button>
      </div>
      <label class="sf-defgm" :title="t('首次播放时后台加载内置 GeneralUser GS（29.8MB），不阻塞首屏；关掉则始终用默认合成器。')">
        <input type="checkbox" :checked="defaultGm" :disabled="!bridge" @change="toggleDefaultGm" />
        <span>{{ t('启动时自动加载内置 GM 音色（推荐）') }}</span>
      </label>
      <SynthVoiceLab :activate="enableInternal" :enabled="usingInternal && !defaultGm" />
      <div class="sf-hint" v-if="!bridge">{{ t('网页版暂不支持音色工坊内置下载，请使用桌面版体验完整功能。') }}</div>
    </div>

    <!-- ============ 内置精选 ============ -->
    <div class="card sf-card">
      <div class="sf-head">
        <Icon name="box" :size="15" />
        <span>{{ t('内置精选音色库') }}</span>
        <em class="sf-sub">{{ visibleRegistry.length }} / {{registry.length}}</em>
        <div class="sf-reg-filter">
          <input class="text-input" type="search" v-model="librarySearch" :placeholder="t('搜索音色库')" :aria-label="t('搜索音色库')"/>
          <select v-model="libraryStatus" :aria-label="t('全部状态')">
            <option value="all">{{ t('全部状态') }}</option>
            <option value="local">{{ t('本地') }}</option>
            <option value="remote">{{ t('可下载') }}</option>
          </select>
        </div>
      </div>
      <div v-if="loading" class="sf-empty">{{ t('加载中…') }}</div>
      <div v-else-if="!registry.length" class="sf-empty">{{ bridge ? t('暂无音色库信息') : t('请使用桌面版') }}</div>
      <div v-else-if="!visibleRegistry.length" class="sf-empty">
        <button class="btn sm" @click="librarySearch='';libraryStatus='all'">{{t('清除筛选')}}</button>
      </div>
      <div v-else class="sf-grid">
        <div v-for="item in visibleRegistry" :key="item.id" class="sf-tile" :class="{ active: isActive(item) }">
          <div class="sf-tile-top">
            <div class="sf-tile-name">{{ sfName(item) }}<span v-if="item.version" class="sf-ver"> v{{ item.version }}</span></div>
            <span v-if="item.source === 'builtin' || item.source === 'downloaded'" :class="['plg-tag', 'on']">{{ sfSourceLabel(item) }}</span>
          </div>
          <div class="sf-tile-desc">{{ sfDesc(item) }}</div>
          <div class="sf-tile-meta"><span class="sf-cat">{{ sfCategory(item) }}</span>{{ fmtSize(item.expected) }} · {{ item.license }}</div>
          <div v-if="item.slow" class="sf-tile-slow">{{ t('该音色源较慢，下载可能需数分钟，请耐心等待') }}</div>
          <div v-if="item.downloaded" class="sf-tile-meta" style="color:var(--success-text)">{{ t('本地 ') + fmtSize(item.size) }}</div>
          <!-- ★ 磁盘上有文件但不合格（旧版本/截断/过大）：说清要重新下载，别让「启用」点下去才失败 -->
          <div v-if="item.stale" class="sf-tile-note">{{ t('检测到旧版文件（') + fmtSize(item.size) + t('），需重新下载') }}</div>
          <div class="sf-tile-bar" v-if="prog[item.id] && prog[item.id].active">
            <div class="sf-tile-fill" :style="{ transform: 'scaleX(' + (((prog[item.id].percent || 0)) / 100) + ')' }"></div>
          </div>
          <div class="sf-tile-err" v-else-if="prog[item.id] && prog[item.id].error">{{ prog[item.id].error }}</div>
          <div class="sf-tile-note" v-else-if="prog[item.id] && prog[item.id].notice">{{ prog[item.id].notice }}</div>
          <div class="sf-tile-actions">
            <template v-if="prog[item.id] && prog[item.id].active">
              <span class="sf-pct">{{ prog[item.id].percent || 0 }}%</span>
              <button class="btn sm ghost" @click="cancelDownload(item)">{{ t('取消') }}</button>
            </template>
            <template v-else>
              <!-- ★ 超出加载上限：既不给下载（下了也用不了）也不给启用，直接说明原因 -->
              <span v-if="item.overLimit" class="sf-overlimit" :title="t('立体声合成的单文件加载上限为 512MB')">
                {{ t('暂不支持（超出音色加载上限）') }}
              </span>
              <template v-else>
                <button v-if="!item.downloaded && item.manual" class="btn sm primary" @click="openOfficial(item)" :title="t('受许可条款限制，请从官网下载解压后导入')">{{ t('前往官网') }}</button>
                <button v-if="!item.downloaded && !item.manual" class="btn sm primary" @click="download(item)" :disabled="!bridge">{{ t('下载') }}</button>
                <button v-if="item.downloaded && !item.overLimit" class="btn sm primary" :class="{ on: isActive(item) }" @click="enable(item)" :disabled="busySf">{{ isActive(item) ? t('使用中') : t('启用') }}</button>
              </template>
              <button v-if="item.downloaded && !isActive(item)" class="btn sm ghost" :disabled="previewBuf[item.id]" @click="preview(item)">{{ previewBuf[item.id] ? t('试听…') : t('试听') }}</button>
              <button v-if="(item.downloaded || item.stale) && !item.builtin" class="btn sm ghost danger" @click="removeItem(item)">{{ t('删除') }}</button>
            </template>
          </div>
        </div>
      </div>
    </div>

    <!-- ============ 我的音色（**只列本地导入**） ============
         从「内置精选」下载的音色在上面的栏里，**不再重复出现在这里** ——
         两栏内容重叠是用户实测报告过的缺陷（数据层按注册表路径排除，见 main/soundfonts.js）。 -->
    <div class="card sf-card">
      <div class="sf-head">
        <Icon name="folder" :size="15" />
        <span>{{ t('我的音色') }}</span>
        <em class="sf-sub">{{ customs.length + t(' 个') }}</em>
      </div>
      <div class="sf-hint" style="color:var(--steel)">
        {{ t('这里只列你自己导入的音色文件；从「内置精选」下载的在上一栏，两处不会重复。名字、作者、来源、标签、分类都可以改，改完会被记住。') }}
      </div>
      <div v-if="customs.length" class="row" style="gap:var(--sp-2);margin-top:8px;align-items:center">
        <input v-model="sfQuery" class="text-input" :placeholder="t('搜名字 / 作者 / 标签 / 分类')" style="max-width:250px;padding:5px 8px" />
        <span class="muted small" v-if="sfQuery">{{ t('匹配 ') + customsShown.length + t(' 个') }}</span>
      </div>
      <div v-if="!customs.length" class="sf-empty">{{ t('还没有自定义音色，点击「导入 .sf2 音色」添加本地音色文件。') }}</div>
      <div v-else-if="!customsShown.length" class="sf-empty">{{ t('没有匹配的音色') }}</div>
      <div v-else class="sf-grid">
        <div v-for="item in customsShown" :key="item.id" class="sf-tile"
             :class="{ active: isActive(item), pinned: isPinned('sf', item), dragging: sfDragId === item.id }"
             draggable="true" data-order-card tabindex="0" role="group"
              :aria-label="sfName(item)" :title="t('在组内拖动排序，或按 Alt + ↑ / ↓ 移动')" aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown Alt+Home Alt+End"
              @keydown="cardOrder.onKey($event,item.id,()=>customsShown.map(x=>x.id))"
              @dragstart="cardOrder.start(item.id,$event)" @dragend="cardOrder.finish"
              @dragover.prevent @drop.prevent="cardOrder.drop(item.id,customsShown.map(x=>x.id))">
          <div class="sf-tile-top">
            <div class="sf-tile-name">{{ sfName(item) }}</div>
                <CatalogOrderMenu :order="cardOrder" :card-id="item.id" :card-name="sfName(item)" :get-visible="()=>customsShown.map(x=>x.id)" />
            <button class="cat-pin" :class="{ on: isPinned('sf', item) }" @click.stop="sfPin(item)"
                    :title="isPinned('sf', item) ? t('取消顶置') : t('顶置')">📌</button>
            <span class="plg-tag on">{{ sfSourceLabel(item) }}</span>
          </div>
          <div class="sf-tile-desc">{{ sfDesc(item) }}</div>
          <div class="sf-tile-meta" v-if="sfAuthor(item) || sfCategory(item) || sfTags(item).length">
            <span v-if="sfAuthor(item)">{{ t('作者：') + sfAuthor(item) }}</span>
            <span v-if="sfCategory(item)" class="sf-cat">{{ sfCategory(item) }}</span>
            <span v-for="tg in sfTags(item)" :key="tg" class="plg-tag">{{ tg }}</span>
          </div>
          <div class="sf-tile-meta">{{ fmtSize(item.size) }}</div>
          <!-- 编辑：名字 / 作者 / 来源 / 分类 / 标签 —— 存进数据根的 usermeta.json，更新不会丢 -->
          <div v-if="editId === item.id" class="sf-edit">
            <input v-model="editForm.name" class="text-input" :placeholder="t('名字')" />
            <input v-model="editForm.author" class="text-input" :placeholder="t('作者')" />
            <input v-model="editForm.source" class="text-input" :placeholder="t('来源')" />
            <input v-model="editForm.category" class="text-input" :placeholder="t('分类')" />
            <input v-model="editForm.tags" class="text-input" :placeholder="t('标签（逗号分隔）')" />
            <div class="row" style="gap:var(--sp-2)">
              <button class="btn sm primary" @click="saveEdit(item)">{{ t('保存') }}</button>
              <button class="btn sm ghost" @click="cancelEdit">{{ t('取消') }}</button>
              <button class="btn sm ghost danger" @click="resetEdit(item)">{{ t('恢复原名') }}</button>
            </div>
          </div>
          <div class="sf-tile-actions">
            <!-- ★ 自定义音色同样可能超过 512MB 读取上限（例如手动导入的 1.18GB Salamander）：
                 直接说明原因，别给一个必然失败的「启用」 -->
            <span v-if="item.overLimit" class="sf-overlimit" :title="t('立体声合成的单文件加载上限为 512MB')">{{ t('暂不支持（超出音色加载上限）') }}</span>
            <button v-else class="btn sm primary" :class="{ on: isActive(item) }" @click="enable(item)" :disabled="busySf">{{ isActive(item) ? t('使用中') : t('启用') }}</button>
            <button v-if="!isActive(item) && !item.overLimit" class="btn sm ghost" :disabled="previewBuf[item.id]" @click="preview(item)">{{ previewBuf[item.id] ? t('试听…') : t('试听') }}</button>
            <button class="btn sm ghost" @click="editId === item.id ? cancelEdit() : startEdit(item)">{{ editId === item.id ? t('收起') : t('编辑') }}</button>
            <button class="btn sm ghost danger" @click="removeItem(item)">{{ t('删除') }}</button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* P0-5 默认 GM 自动加载开关（只用 token，别写死颜色/字号） */
.sf-audition { display:flex; flex-wrap:wrap; align-items:center; gap:var(--sp-2); margin-block:var(--sp-3); }
.sf-audition select { width:min(300px,100%); font-variant-numeric:tabular-nums; }
.sf-audition small { color:var(--ink2); font-size:var(--fs-xs); }
.sf-defgm { display: flex; align-items: center; gap: var(--sp-2); margin-top: var(--sp-2); font-size: var(--fs-sm); opacity: .85; cursor: pointer; user-select: none; }
.sf-defgm input { accent-color: var(--brand); cursor: pointer; }
.sf-card { padding: 18px 20px; margin-bottom: 14px; }
.sf-head { display: flex; align-items: center; gap: var(--sp-2); font-size: var(--fs-md); font-weight: 700; color: var(--ink); margin-bottom: 12px; letter-spacing: -0.2px; }
.sf-head em.sf-sub { font-style: normal; font-size: var(--fs-sm); font-weight: 500; color: var(--stone); margin-left: 2px; }
.sf-active-name { margin-left: auto; font-size: var(--fs-md); font-weight: 600; color: var(--accent); word-break: break-all; text-align: right; }
.sf-active-hint { font-size: var(--fs-sm); color: var(--stone); line-height: 1.7; }
.sf-hint { font-size: var(--fs-sm); color: var(--amber); margin-top: 10px; }
/* 导入项的元数据编辑表单 */
.sf-edit { display: flex; flex-direction: column; gap: var(--sp-2); margin: 8px 0; padding: 8px; border: 1px solid var(--hairline); border-radius: var(--r-md); background: var(--surface-soft); }
.sf-edit .text-input { width: 100%; padding: 5px 8px; font-size: var(--fs-sm); }
.sf-empty { font-size: var(--fs-md); color: var(--stone); padding: 14px 2px; }
.sf-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); gap: var(--sp-3); margin-top: 4px; }
.sf-tile {
  border: 1px solid var(--hairline); border-radius: var(--r-md); padding: 12px 14px;
  background: color-mix(in srgb, var(--surface-soft) 45%, transparent);
  display: flex; flex-direction: column; gap: var(--sp-2); transition: border-color var(--motion-fast) var(--ease-out), box-shadow var(--motion-fast) var(--ease-out);
}
.sf-tile.active { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
.sf-tile-top { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-2); }
.sf-tile-name { font-size: var(--fs-md); font-weight: 700; color: var(--ink); line-height: 1.3; }
.sf-ver { font-size: var(--fs-xs); font-weight: 500; color: var(--stone); margin-left: 4px; }
.sf-tile-desc { font-size: var(--fs-sm); color: var(--slate); line-height: 1.6; min-height: 36px; }
.sf-tile-meta { font-size: var(--fs-xs); color: var(--stone); }
.sf-cat { display: inline-block; margin-right: 6px; padding: 1px 6px; border-radius: var(--r-pill); font-size: var(--fs-xs); color: var(--slate); background: var(--surface-soft); }
.sf-tile-slow { font-size: var(--fs-xs); color: var(--amber); line-height: 1.5; }
.sf-tile-actions { display: flex; align-items: center; gap: var(--sp-2); margin-top: auto; flex-wrap: wrap; padding-top: 2px; }
.sf-tile-actions .btn { flex: 1; justify-content: center; }
.sf-tile-actions .btn.ghost { flex: 0 1 auto; }
.sf-tile-actions .btn.danger { flex: 0 1 auto; }
.sf-pct { font-size: var(--fs-sm); color: var(--accent); font-variant-numeric: tabular-nums; }
.sf-tile-bar { height: 5px; border-radius: var(--r-pill); background: var(--surface-soft); overflow: hidden; }
.sf-tile-fill { height: 100%; background: var(--accent); border-radius: var(--r-pill); transition: transform var(--motion-base) var(--ease-out); }
.sf-tile-err { font-size: var(--fs-xs); color: var(--error); word-break: break-all; }
.sf-busy-mask { position: fixed; inset: 0; z-index: 1200; display: flex; align-items: center; justify-content: center; background: color-mix(in srgb, var(--canvas) 55%, transparent); backdrop-filter: blur(2px); }
/* 加载遮罩淡入淡出 */
.fade-enter-active, .fade-leave-active { transition: opacity var(--motion-base) var(--ease-out); }
.fade-enter-from, .fade-leave-to { opacity: 0; }
.sf-busy-box { display: flex; align-items: center; gap: var(--sp-3); background: var(--surface); color: var(--ink); font-size: var(--fs-md); font-weight: 600; padding: 14px 20px; border-radius: var(--r-md); border: 1px solid var(--hairline); box-shadow: 0 8px 30px rgba(0,0,0,0.14); animation: sf-busy-pulse 1.2s var(--ease-in-out) infinite; }
@keyframes sf-busy-pulse { 0%,100% { opacity: 1; } 50% { opacity: 0.55; } }
.sf-overlimit { font-size: var(--fs-sm); color: var(--stone); align-self: center; }
.sf-tile-note { font-size: var(--fs-sm); color: var(--stone); }
.sf-tile-note { font-size: var(--fs-sm); color: var(--stone); }
.sf-reg-filter { display:flex; align-items:center; gap:var(--sp-2); min-width:0; margin-inline-start:auto; font-weight:400; }
.sf-reg-filter input,.sf-reg-filter select { color:var(--text); background:var(--surface); padding:6px 9px; border:1px solid var(--hairline); border-radius:var(--r-md); min-width:0; font-size:var(--fs-sm); }
.sf-card .sf-head,.sf-card .sf-actions { flex-wrap:wrap; }
.card.sf-card { border-radius:var(--r-lg); padding:var(--sp-4); background:var(--surface); box-shadow:none; }
.sf-card .sf-grid { grid-template-columns:repeat(auto-fill,minmax(min(100%,255px),1fr)); }
.sf-grid .sf-tile { min-width:0; padding:var(--sp-3); border-radius:var(--r-md); background:var(--surface-soft); }
.sf-grid .sf-tile.active { border-color:var(--accent); background:color-mix(in srgb,var(--accent) 6%,var(--surface)); }
.sf-tile .sf-tile-top { flex-wrap:wrap; overflow-wrap:anywhere; }
.sf-tile .sf-tile-actions { border-top:1px solid var(--hairline); padding-top:var(--sp-2); margin-top:auto; }
@container resources (max-width:650px) {
  .sf-reg-filter { width:100%; }
  .sf-reg-filter input { flex:1; }
}
</style>