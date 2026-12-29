<script setup>
import { defineAsyncComponent } from 'vue';
const StudioLauncher = defineAsyncComponent(() => import('../components/editor/StudioBar.vue'));
import { useTasksStore } from '../stores/tasks';
import { computed, onActivated, onMounted, ref } from 'vue';
import Icon from '../components/Icon.vue';
import ExportHistory from '../components/ExportHistory.vue';
import { useAppStore } from '../stores/app';
import { useSettingsStore } from '../stores/settings';
import { ensureAudio } from '../audio.js';
import { encodeMidi } from '../core/midi.js';
import { t } from '../core/i18n.js';
import DotSprite from '../components/DotSprite.vue';
const dotHover=ref(false);
import { getAppVersion } from '../core/version.js';
import { fmtTime } from '../core/util.js';
// 立绘（全身，透明底）：用户要求「立绘放到工具里」—— 首页是工具内最大的静态位。
// 小尺寸位（侧栏 38px、文档 nav 36px）用的是头像特写 build 出来的 assets/logo.png，
// 立绘缩到那个尺寸只剩一条竖线，认不出人。

const app = useAppStore();
const state = app;
const settingsStore = useSettingsStore();
function wallpaperChoice(open) {
  state.ui.wallpaperSuggestion = false;
  if (open) state.ui.wallpaperOpen = true;
  try { localStorage.setItem('fufumidi_wallpaper_prompted', '1'); } catch { /* use the settings store */ }
  void settingsStore.save({ wallpaper_prompt_done: true });
}
const setView = (v) => app.setView(v);
const selectSong = (id) => app.selectSong(id);
const currentSong = computed(() => app.currentSong);
const recentSongs = computed(() => (state.songs || []).slice(-6).reverse());
const appVersion = ref('');
const engineReady = computed(() => !!(bridge && bridge.convert));
const currentTracks = computed(() => (currentSong.value && currentSong.value.song ? currentSong.value.song.tracks.length : 0));
onMounted(async () => { try { appVersion.value = String(await getAppVersion() || '').replace(/^v/i, ''); } catch (e) {} });
const importFiles = (items) => app.importFiles(items);
const setTempo = (v) => app.setTempo(v);
const setTrackVol = (i, v) => app.setTrackVol(i, v);
const setTrackPan = (i, v) => app.setTrackPan(i, v);
const toggleTrackMute = (i) => app.toggleTrackMute(i);
const toggleTrackSolo = (i) => app.toggleTrackSolo(i);

function openGuide() { state.ui.guideOpen = true; }
/** 首页 → 调试工具 · 全局体检（settingsTab 用 'gpu'，体检区块就在那个标签页里） */
function openHealth() {
  // 用户反馈：点首页这张卡应当直接落到「反馈」页（体检 + 反馈 + 诊断包都在那一页）
  state.ui.settingsTab = 'feedback';
  state.ui.settingsOpen = true;
}
function openFuMiVoice() {
  const url = 'https://github.com/qdTXTbp/FuMiVoice/releases/latest';
  try { if (bridge && bridge.openExternal) { bridge.openExternal(url); return; } } catch (e) {}
  try { window.open(url, '_blank'); } catch (e) {}
}
function openUpdate() {
  state.ui.settingsTab = 'update';
  state.ui.settingsOpen = true;
}

const bridge = window.fuBridge;
const tasks = useTasksStore();
const failedPlugins = ref(0);
const updateProblem = ref('');
const drafts = ref([]);
const selectedDraft = ref('');
const versions = ref([]);
const selectedRevision = ref('');
const recoveryBusy = ref(false);
const selectedItem = computed(() => selectedRevision.value
  ? versions.value.find(item => item.name === selectedRevision.value)
  : drafts.value.find(item => item.docId === selectedDraft.value));
async function loadVersions() {
  const id = selectedDraft.value;
  versions.value = [];
  selectedRevision.value = '';
  if (!id) return;
  const history = await bridge.project.autosaveHistory(id);
  if (selectedDraft.value === id) versions.value = history;
}
async function openRecovery() {
  recoveryBusy.value = true;
  try {
    const list = await bridge.project.autosaveList();
    drafts.value = list.filter(item => item.meta?.kind === 'edit' || item.meta?.kind === 'studio');
    selectedDraft.value = drafts.value[0]?.docId || '';
    if (!selectedDraft.value) app.toast(t('暂无编辑草稿'));
    else await loadVersions();
  } catch (error) { app.toast(String(error), 'warn'); }
  finally { recoveryBusy.value = false; }
}
async function restoreCopy() {
  if (recoveryBusy.value || !selectedItem.value) return;
  const expected = selectedItem.value.ts;
  recoveryBusy.value = true;
  try {
    const draft = await bridge.project.autosaveRead(selectedDraft.value, selectedRevision.value);
    if (!draft.ok) throw Error(draft.error || t('草稿为空'));
    if (draft.meta?.kind === 'studio') {
      if (draft.ts !== expected || !draft.data?.json?.studio) throw Error(t('草稿已变化，请重新打开草稿列表'));
      const { useSingerStore } = await import('../stores/singer');
      const singer = useSingerStore();
      if (singer.busy || !await app.confirmDialog({msg:t('将切换工程。请先保存需要保留的修改。')})) return;
      const resolved = Object.fromEntries((draft.data.assets || []).map(a => [a.id,a.srcPath]));
      const error = singer.applyProjectData({json:draft.data.json,resolved,draft:true});
      if (error) throw Error(error);
      drafts.value = [];
      setView('edit');
      return;
    }
    if (!draft.data?.midi?.length) throw Error(t('草稿为空'));
    if (draft.ts !== expected) throw Error(t('草稿已变化，请重新打开草稿列表'));
    const name = (draft.meta.title || t('未命名')) + t('（恢复）') + '-' + draft.ts + '.mid';
    const ids = await app.importFiles([{ name, bytes: new Uint8Array(draft.data.midi) }]);
    if (ids?.length) {
      drafts.value = [];
      setView('edit');
    }
  } catch (error) { app.toast(t('恢复失败：') + error.message, 'warn'); }
  finally { recoveryBusy.value = false; }
}
onActivated(async () => {
  drafts.value = [];
  if (!bridge) return;
  const [plugins, update] = await Promise.allSettled([bridge.plugins?.list(), bridge.update?.protectionStatus()]);
  if (plugins.status === 'fulfilled') failedPlugins.value = plugins.value?.filter(p => p.status === 'failed').length || 0;
  const result = update.status === 'fulfilled' && update.value?.result;
  updateProblem.value = result?.phase === 'rollbackFailed' ? t('应用更新回滚失败')
    : result?.phase === 'rolledBack' ? t('应用更新失败，已恢复上一版') : '';
});
const needsAttention = computed(() => !!(failedPlugins.value || updateProblem.value || tasks.tasks.some(item => item.status === 'error')));
function bufToB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}
function b64ToBuf(b64) {
  const s = atob(b64);
  const arr = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) arr[i] = s.charCodeAt(i);
  return arr;
}
async function saveProject() {
  const song = currentSong.value && currentSong.value.song;
  if (!song) { app.alertDialog({ msg: t('请先载入 MIDI 文件') }); return; }
  const midiBytes = encodeMidi(song.tracks.map(t => ({ name: t.name, program: t.program, ch: t.ch, notes: t.notes, ccs: t.ccs || [] })),
    { division: song.tpb, tempoMap: song.tempoMap, sigMap: song.sigMap });
  const { player } = ensureAudio();
  const ver = (await getAppVersion()).replace(/^v/i, '');
  const proj = {
    app: 'FuFumidi', version: ver || '3.1.8',
    fileName: song.name || 'project',
    midi: bufToB64(midiBytes),
    speed: state.tempo || 1,
    loop: { on: state.loop, start: player ? player.loopStart : 0, end: player ? player.loopEnd : 0 },
    mixer: state.tracks.map((t, i) => ({ vol: t.vol, pan: t.pan, mute: !!t.mute, solo: !!t.solo })),
  };
  const bytes = new TextEncoder().encode(JSON.stringify(proj));
  const name = (song.name || 'project').replace(/\.midi?$/i, '') + '.fufu';
  try {
    if (bridge && bridge.saveBinary) {
      const r = await bridge.saveBinary({ name, data: Array.from(bytes) });
      if (r && r.ok) app.alertDialog({ msg: t('已保存工程：') + r.path });
      else if (r && !r.canceled) app.alertDialog({ msg: t('保存工程失败') });
    } else {
      const blob = new Blob([bytes], { type: 'application/json' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      app.alertDialog({ msg: t('已保存工程') });
    }
  } catch (e) { app.alertDialog({ msg: t('保存工程失败：') + (e.message || e) }); }
}
function continueWork() {
  if (currentSong.value) setView('edit');
  else setView('transcode');
}
async function pickMidi() {
  if (!bridge || !bridge.pickFile || !bridge.readBinary) { app.alertDialog({ msg: t('请使用桌面版导入 MIDI') }); return; }
  try {
    const p = await bridge.pickFile({ filters: [{ name: t('MIDI'), extensions: ['mid', 'midi'] }], multi: true });
    if (!p) return;
    const paths = Array.isArray(p) ? p : [p];
    const items = [];
    for (const fp of paths) {
      try {
        const bytes = await bridge.readBinary(fp);
        items.push({ name: String(fp).replace(/^.*[\\/]/, ''), bytes });
      } catch (e) {}
    }
    if (items.length) app.importWithPicker(items);
  } catch (e) { app.alertDialog({ msg: t('导入失败：') + (e.message || e) }); }
}
async function openProject() {
  if (!bridge || !bridge.pickFile || !bridge.readBinary) { app.alertDialog({ msg: t('请使用桌面版打开工程') }); return; }
  try {
    const p = await bridge.pickFile({ filters: [{ name: t('FuFumidi 工程'), extensions: ['fufu'] }] });
    if (!p) return;
    const bytes = await bridge.readBinary(p);
    const proj = JSON.parse(new TextDecoder('utf-8').decode(new Uint8Array(bytes)));
    if (!proj || !proj.midi) { app.alertDialog({ msg: t('不是有效的工程文件') }); return; }
    await importFiles([{ name: proj.fileName || 'project.mid', bytes: b64ToBuf(proj.midi) }]);
    if (proj.speed) setTempo(proj.speed);
    if (Array.isArray(proj.mixer)) {
      proj.mixer.forEach((m, i) => {
        if (!state.tracks[i]) return;
        if (m.vol != null) setTrackVol(i, m.vol);
        if (m.pan != null) setTrackPan(i, m.pan);
        if (m.mute && !state.tracks[i].mute) toggleTrackMute(i);
        if (m.solo && !state.tracks[i].solo) toggleTrackSolo(i);
      });
    }
    if (proj.loop && proj.loop.on) {
      state.loop = true;
      const { player } = ensureAudio();
      player.setLoop(true, proj.loop.start || 0, proj.loop.end || (currentSong.value && currentSong.value.song.totalTicks) || 0);
    }
    app.alertDialog({ msg: t('已打开工程') });
  } catch (e) { app.alertDialog({ msg: t('解析工程失败：') + (e.message || e) }); }
}
</script>

<template>
  <div class="page home-view">
    <div class="home-head">
      <div>
        <div class="brand-eyebrow">{{ t('WORKSPACE') }}</div>
        <h1 class="home-title">{{ currentSong ? t('继续上次的工作') : t('开始你的下一首') }}</h1>
        <p class="home-sub">{{ currentSong ? t('继续编辑、转录或导出。') : t('导入 MIDI 或音频，本地完成其余工作。') }}</p>
      </div>
      <div class="home-head-actions">
        <button class="btn ghost" @click="openGuide">{{ t('帮助') }}</button>
        <button v-if="bridge?.project?.autosaveList" class="btn ghost" :disabled="recoveryBusy" @click="openRecovery">{{ t('恢复草稿') }}</button>
        <StudioLauncher launcher />
        <button class="btn ghost" @click="openProject">{{ t('导入旧工程') }} (.fufu)</button>
        <button v-if="currentSong" class="btn primary" @click="pickMidi"><Icon name="import" :size="14" />{{ t('导入 MIDI') }}</button>
      </div>
    </div>

    <section v-if="drafts.length" class="card home-recovery">
      <b>{{ t('工程草稿与历史快照') }}</b>
      <select v-model="selectedDraft" :disabled="recoveryBusy" :aria-label="t('恢复草稿')" @change="loadVersions().catch(e => app.toast(String(e), 'warn'))">
        <option v-for="draft in drafts" :key="draft.docId" :value="draft.docId">{{ draft.meta.title || t('未命名') }} · {{ new Date(draft.ts).toLocaleString() }}</option>
      </select>
      <select v-model="selectedRevision" :disabled="recoveryBusy" :aria-label="t('历史快照')">
        <option value="">{{ t('最近一次自动保存') }}</option>
        <option v-for="rev in versions" :key="rev.name" :value="rev.name">{{ new Date(rev.ts).toLocaleString() }}</option>
      </select>
      <span v-if="selectedItem">{{ selectedItem.meta.tracks }} {{ t('音轨') }} · {{ fmtTime(selectedItem.meta.totalSec || 0) }}</span>
      <button class="btn sm primary" :disabled="recoveryBusy || !selectedItem" @click="restoreCopy">{{ selectedItem?.meta?.kind === 'studio' ? t('恢复为新工程') : t('恢复为新曲目') }}</button>
      <button class="btn sm ghost" @click="drafts = []">{{ t('关闭') }}</button>
    </section>
    <ExportHistory />
    <div class="home-top">
      <section class="card home-hero brand-frame">
        <button class="home-hero-mascot" type="button" aria-haspopup="dialog" :aria-label="t('Dot 智能助手')"
          :title="t('Dot 智能助手')" @click="state.ui.dotOpen=true"
          @pointerenter="dotHover=true" @pointerleave="dotHover=false" @focus="dotHover=true" @blur="dotHover=false">
          <DotSprite :action="dotHover?'wave':state.playing?'conduct':'idle'"/>
          <span>Dot</span>
        </button>
        <template v-if="currentSong">
          <div class="home-hero-top">
            <div class="home-cover"><Icon name="music" :size="26" /></div>
            <div class="home-hero-copy">
              <h2 class="home-hero-title">{{ currentSong.song ? currentSong.song.name : currentSong.name }}</h2>
              <div class="home-meta">
                <span>{{ currentTracks }} {{ t('轨') }}</span>
                <span v-if="currentSong.song && currentSong.song.totalSec">{{ fmtTime(currentSong.song.totalSec) }}</span>
                <span>{{ t('本地工程') }}</span>
              </div>
            </div>
            <button class="btn ghost sm" @click="setView('music')">{{ t('在曲库中查看') }}</button>
          </div>
          <div class="home-wave" aria-hidden="true"><i v-for="n in 48" :key="n" :style="{ height: (10 + ((n * 37) % 30)) + 'px', '--i': n }"></i></div>
          <div class="home-hero-actions">
            <button class="btn primary" @click="continueWork"><Icon name="edit" :size="14" />{{ t('继续编辑') }}</button>
            <button class="btn ghost" @click="setView('transcode')"><Icon name="transcribe" :size="14" />{{ t('继续转录') }}</button>
            <span class="home-status-inline"><i></i>{{ state.playing ? t('正在播放') : t('已就绪') }}</span>
          </div>
        </template>
        <template v-else>
          <div class="home-empty">
            <div class="home-empty-ic"><Icon name="import" :size="26" /></div>
            <div>
              <h2 class="home-hero-title">{{ t('拖入 MIDI 或音频开始') }}</h2>
              <p>{{ t('也可从曲库导入，或直接转录。') }}</p>
              <div class="home-hero-actions">
                <button class="btn primary" @click="pickMidi"><Icon name="import" :size="14" />{{ t('导入 MIDI') }}</button>
                <button class="btn ghost" @click="setView('transcode')"><Icon name="transcribe" :size="14" />{{ t('音频转 MIDI') }}</button>
              </div>
            </div>
          </div>
        </template>
      </section>

      <section class="card home-status">
        <div class="home-status-head"><span>{{ t('工作区状态') }}</span><span class="tag" :class="{ ok: !needsAttention }">{{ needsAttention ? t('需要处理') : t('可用') }}</span></div>
        <div class="home-status-row"><span class="dot" :class="{ warn: !engineReady }"></span><span>{{ t('本地引擎') }}</span><b>{{ engineReady ? t('桌面版') : t('仅浏览器') }}</b></div>
        <div class="home-status-row"><span class="dot"></span><span>{{ t('曲库') }}</span><b>{{ state.songs.length }} {{ t('首') }}</b></div>
        <div class="home-status-row"><span class="dot"></span><span>{{ t('运行模式') }}</span><b>{{ t('离线') }}</b></div>
        <button v-if="updateProblem" class="btn sm ghost" @click="openUpdate">{{ updateProblem }}</button>
        <button v-if="failedPlugins" class="btn sm ghost" @click="setView('plugins')">{{ t('异常插件') }} · {{ failedPlugins }}</button>
        <div class="home-status-sep"></div>
        <div class="home-status-row muted"><span>{{ t('版本') }}</span><b>v{{ appVersion || '—' }}</b></div>
        <div class="home-status-actions">
          <button class="btn ghost sm" @click="openHealth"><Icon name="info" :size="13" />{{ t('体检') }}</button>
          <button class="btn ghost sm" @click="state.ui.settingsOpen = true"><Icon name="gear" :size="13" />{{ t('设置') }}</button>
        </div>
      </section>
    </div>

    <div class="home-actions">
      <button class="card home-action" @click="setView('rhythm')">
        <span class="home-action-ic"><Icon name="rhythm" :size="18" /></span>
        <span><b>{{ t('音游') }}</b><small>{{ t('演奏 · 冒险 · 写谱') }}</small></span>
        <Icon name="forward" :size="14" />
      </button>
      <button class="card home-action" @click="setView('views')">
        <span class="home-action-ic"><Icon name="workbench" :size="18" /></span>
        <span><b>{{ t('打开工作台') }}</b><small>{{ t('编辑 · 编排 · 调教 · 翻唱') }}</small></span>
        <Icon name="forward" :size="14" />
      </button>
      <button class="card home-action" @click="state.ui.appearanceOpen = true">
        <span class="home-action-ic"><Icon name="palette" :size="18" /></span>
        <span><b>{{ t('外观与壁纸') }}</b><small>{{ t('主题 · 壁纸') }}</small></span>
        <Icon name="forward" :size="14" />
      </button>
    </div>

    <section v-if="tasks.tasks.length" class="card home-recovery">
      <b>{{ t('最近任务') }}</b>
      <button v-for="item in tasks.tasks.slice(0, 3)" :key="item.id" class="btn ghost sm home-task"
        :title="item.error || item.title" @click="tasks.inspect(item.id)">
        {{ item.title }} · {{ item.status === 'running' ? Math.round(item.progress * 100) + '%' : t(item.status === 'error' ? '失败' : item.status === 'done' ? '已完成' : item.paused ? '已暂停' : '已取消') }}
      </button>
    </section>
    <section class="card home-fumivoice">
      <img class="home-fumivoice-ic" src="../assets/logo.png" alt="" width="48" height="48" />
      <div class="home-fumivoice-copy">
        <b>{{ t('FuMiVoice 手机版') }}</b>
        <span>{{ t('Android 播放器 · SoundFont · 瀑布钢琴卷帘 · 音频导出') }}</span>
      </div>
      <button class="btn primary sm" @click="openFuMiVoice"><Icon name="download" :size="13" />{{ t('下载 Android 版') }}</button>
    </section>

    <section class="card home-recent">
      <div class="home-recent-head">
        <h3>{{ t('最近项目') }}</h3>
        <button class="btn ghost sm" @click="setView('music')">{{ t('查看全部') }}</button>
      </div>
      <div v-if="!recentSongs.length" class="home-recent-empty">{{ t('暂无曲目，导入一首开始。') }}</div>
      <div v-else class="home-recent-list">
        <button v-for="s in recentSongs" :key="s.id" class="home-recent-row" :class="{ active: s.id === state.currentId }" @click="selectSong(s.id)">
          <span class="home-recent-thumb"><Icon name="music" :size="14" /></span>
          <span class="home-recent-name"><b>{{ s.name }}</b><small>{{ s.song ? s.song.tracks.length : (s.meta.tracks || 0) }} {{ t('轨') }}<template v-if="s.song?.totalSec"> · {{ fmtTime(s.song.totalSec) }}</template></small></span>
          <span class="tag" v-if="s.id === state.currentId">{{ t('当前') }}</span>
          <Icon name="forward" :size="13" />
        </button>
      </div>
    </section>

    <section v-if="state.ui.wallpaperSuggestion && !settingsStore.settings.wallpaper_prompt_done && !settingsStore.settings.custom_wallpaper"
      class="card home-wallpaper" :aria-label="t('发现动态壁纸')">
      <Icon name="wallpaper" :size="20" />
      <div>
        <b>{{ t('发现动态壁纸') }}</b>
        <p>{{ t('从壁纸库选择背景，或导入本地文件。') }}</p>
      </div>
      <button class="btn sm" @click="wallpaperChoice(true)">{{ t('打开壁纸库') }}</button>
      <button class="btn sm ghost" @click="wallpaperChoice(false)">{{ t('暂不') }}</button>
    </section>
  </div>
</template>

<style scoped>
/* 2026-12 重新设计：对齐参考站 —— 顶部大标题（DM Sans 600 紧字距）+ 深色极光舞台 Hero
   （参考站 gradient-stage-ink：珊瑚/紫/洋红径向光 + 深底，白色标题 + 珊瑚药丸 CTA）
   + 白卡状态面板 + 三个带彩色淡染图标的入口卡 + 最近项目列表。 */
.home-wallpaper { display: flex; align-items: center; flex-wrap: wrap; gap: var(--sp-3); margin-top: var(--sp-3); padding: var(--sp-4); }
.home-wallpaper > div { flex: 1 1 200px; min-width: 0; }
.home-wallpaper p { color: var(--text3); font-size: var(--fs-sm); margin: var(--sp-1) 0 0; }
.home-wallpaper > svg { color: var(--accent); flex: none; }
.home-fumivoice { display: flex; align-items: center; gap: var(--sp-3); padding: var(--sp-4) var(--sp-5); margin-top: var(--sp-4); border-color: var(--hairline) !important; }
.home-fumivoice-ic { width: 48px; height: 48px; flex: none; object-fit: cover; border-radius: var(--r-md); background: var(--surface); box-shadow: 0 0 0 1px var(--hairline), 0 4px 12px color-mix(in srgb, var(--text) 13%, transparent); }
.home-fumivoice-copy { min-width: 0; display: flex; flex-direction: column; gap: 3px; flex: 1; }
.home-fumivoice-copy b { color: var(--text); font-size: var(--fs-md); }
.home-fumivoice-copy span { color: var(--text2); font-size: var(--fs-xs); }
@media (max-width: 760px) { .home-fumivoice { flex-wrap: wrap; } .home-fumivoice .btn { width: 100%; } }

.home-view { max-width: 1280px; }
.home-head { display: flex; flex-wrap: wrap; align-items: flex-end; gap: var(--sp-4); margin-bottom: var(--sp-5); }
.home-title { font-size: var(--fs-2xl); line-height: 1.12; margin: var(--sp-2) 0 0; font-weight: 600; letter-spacing: -.02em; }
.home-sub { margin: var(--sp-2) 0 0; color: var(--text3); font-size: var(--fs-md); }
.home-head-actions { margin-left: auto; display: flex; flex-wrap: wrap; max-width: 100%; gap: var(--sp-2); }
.home-top { display: grid; grid-template-columns: minmax(0, 1.6fr) minmax(260px, .72fr); gap: var(--sp-4); }
.home-hero {
  position: relative;
  padding: var(--sp-5) 140px 22px var(--sp-5);
  overflow: hidden;
  color: var(--on-stage);
  border: 1px solid transparent !important;
  border-radius: var(--r-lg);
  background:
    radial-gradient(ellipse at 18% 0%, color-mix(in srgb, var(--brand-coral) 32%, transparent) 0%, transparent 55%),
    radial-gradient(ellipse at 82% 100%, color-mix(in srgb, var(--brand-purple) 26%, transparent) 0%, transparent 55%),
    radial-gradient(ellipse at 50% 55%, color-mix(in srgb, var(--brand-magenta) 14%, transparent) 0%, transparent 62%),
    linear-gradient(135deg, var(--stage-ink-1) 0%, var(--stage-ink-2) 50%, var(--stage-ink-3) 100%) !important;
  box-shadow: var(--sh-2);
  min-height: 196px;
}
.home-hero-mascot { --dot-size:136px; background:transparent; border:0; box-shadow:none; position:absolute; right:var(--sp-2); top:50%; transform:translateY(-50%); max-height:100%; display:flex; flex-direction:column; align-items:center; justify-content:center; padding:0; color:inherit; z-index:2; cursor:pointer; }
.home-hero-mascot > span:last-child { border-radius:var(--r-sm); background:color-mix(in srgb,var(--stage-ink-1) 65%,transparent); padding:0 var(--sp-3); color:var(--on-stage); font-size:var(--fs-xs); font-weight:650; }
.home-hero > :not(.home-hero-mascot) { position: relative; z-index: 1; }
.home-recovery { margin: var(--sp-3) 0; padding: var(--sp-4); display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); }
.home-recovery select { min-width: 0; max-width: 100%; color: var(--text); background: var(--surface); padding: 6px; border: 1px solid var(--hairline); border-radius: var(--r-sm); }
.home-task { max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
.home-hero-top { display: flex; align-items: flex-start; gap: var(--sp-3); }
.home-cover { width: 62px; height: 62px; border-radius: var(--r-md); display: grid; place-items: center; background: color-mix(in srgb, var(--on-stage) 12%, transparent); color: var(--on-stage); border: 1px solid color-mix(in srgb, var(--on-stage) 18%, transparent); flex: none; }
.home-hero-copy { min-width: 0; }
.home-hero-title { margin: 2px 0 0; font-size: var(--fs-2xl); line-height: 1.15; font-weight: 600; letter-spacing: -.02em; color: var(--on-stage); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.home-meta { display: flex; flex-wrap: wrap; gap: var(--sp-2); margin-top: 9px; color: var(--on-stage-soft); font-family: var(--font-num); font-size: var(--fs-xs); }
.home-meta span { border: 1px solid color-mix(in srgb, var(--on-stage) 16%, transparent); border-radius: var(--r-pill); padding: 2px var(--sp-2); }
.home-hero-actions { display: flex; align-items: center; gap: var(--sp-2); margin-top: var(--sp-4); }
.home-hero-actions .btn { min-height: 34px; }
/* 参考站落地页 CTA：珊瑚药丸主按钮 + 白色描边次按钮（只作用于深色 Hero 内） */
.home-hero .btn.primary { background: var(--brand-coral); border-color: var(--brand-coral); color: var(--on-brand); box-shadow: 0 8px 22px color-mix(in srgb, var(--brand-coral) 35%, transparent); }
.home-hero .btn.primary:hover { background: color-mix(in srgb, var(--brand-coral) 86%, var(--on-brand)); border-color: var(--brand-coral); color: var(--on-brand); }
.home-hero .btn.ghost { background: color-mix(in srgb, var(--on-stage) 8%, transparent); border-color: color-mix(in srgb, var(--on-stage) 22%, transparent); color: var(--on-stage); }
.home-hero .btn.ghost:hover { background: color-mix(in srgb, var(--on-stage) 16%, transparent); border-color: color-mix(in srgb, var(--on-stage) 34%, transparent); color: var(--on-stage); }
.home-hero .btn.ghost.sm { background: transparent; border-color: color-mix(in srgb, var(--on-stage) 20%, transparent); }
.home-status-inline { margin-left: auto; display: flex; align-items: center; gap: var(--sp-2); color: var(--on-stage-soft); font-size: var(--fs-xs); }
.home-status-inline i { width: 6px; height: 6px; border-radius: 50%; background: var(--t-ok); box-shadow: 0 0 0 4px color-mix(in srgb, var(--t-ok) 22%, transparent); }
.home-wave { display: flex; align-items: center; gap: var(--sp-1); height: 44px; margin: 16px 0 2px; opacity: .92; }
.home-wave i { display: block; width: 3px; border-radius: var(--r-sm); background: linear-gradient(180deg, var(--brand-coral), var(--brand-magenta)); opacity: .9;
  transform-origin: center; animation: fu-home-wave 2.8s var(--ease-standard) infinite alternate; animation-delay: calc(var(--i, 0) * -70ms); }
/* 装饰性均衡器：缓慢呼吸（只动 transform/opacity，不走布局）。reduce-motion 下由 motion.css 全局停掉。 */
@keyframes fu-home-wave { from { transform: scaleY(.68); opacity: .58; } to { transform: scaleY(1.12); opacity: .96; } }
.home-empty { display: flex; align-items: center; gap: var(--sp-4); min-height: 150px; }
.home-empty-ic { width: 56px; height: 56px; border-radius: var(--r-lg); display: grid; place-items: center; background: color-mix(in srgb, var(--on-stage) 12%, transparent); border: 1px solid color-mix(in srgb, var(--on-stage) 18%, transparent); color: var(--on-stage); flex: none; }
.home-empty h2 { margin: 0; }
.home-empty p { margin: 7px 0 0; color: var(--on-stage-soft); font-size: var(--fs-sm); line-height: 1.6; }
.home-empty .home-hero-actions { margin-top: 14px; }
.home-status { padding: var(--sp-5); display: flex; flex-direction: column; }
.home-status-head { display: flex; align-items: center; justify-content: space-between; font-size: var(--fs-md); font-weight: 600; margin-bottom: var(--sp-2); }
.home-status-row { display: flex; align-items: center; gap: var(--sp-2); min-height: 30px; color: var(--text2); font-size: var(--fs-sm); }
.home-status-row b { margin-left: auto; color: var(--text3); font-family: var(--font-num); font-size: var(--fs-xs); font-weight: 400; }
.home-status-row .dot { width: 6px; height: 6px; border-radius: 50%; background: var(--t-ok); flex: none; }
.home-status-row .dot.warn { background: var(--t-warn); }
.home-status-row.muted { color: var(--text3); }
.home-status-sep { height: 1px; background: var(--hairline); margin: 9px 0; }
.home-status-actions { display: flex; gap: var(--sp-2); margin-top: var(--sp-3); }
.home-actions { display: grid; grid-template-columns: repeat(3, 1fr); gap: var(--sp-3); margin-top: var(--sp-4); }
.home-action { display: flex; align-items: center; gap: var(--sp-3); padding: var(--sp-4); text-align: left; border-radius: var(--r-lg); }
.home-action:hover { border-color: color-mix(in srgb, var(--ink) 16%, var(--hairline)) !important; background: var(--canvas) !important; box-shadow: var(--sh-2); }
.home-action > svg { margin-left: auto; color: var(--text3); flex: none; }
.home-action-ic { width: 38px; height: 38px; border-radius: var(--r-md); display: grid; place-items: center; flex: none; background: color-mix(in srgb, var(--accent) 10%, transparent); color: var(--accent); }
.home-action:nth-child(1) .home-action-ic { background: color-mix(in srgb, var(--brand-coral) 10%, transparent); color: var(--brand-coral); }
.home-action:nth-child(2) .home-action-ic { background: color-mix(in srgb, var(--accent) 10%, transparent); color: var(--accent); }
.home-action:nth-child(3) .home-action-ic { background: color-mix(in srgb, var(--brand-purple) 10%, transparent); color: var(--brand-purple); }
.home-action b { display: block; font-size: var(--fs-lg); font-weight: 600; color: var(--text); letter-spacing: -.01em; }
.home-action small { display: block; margin-top: 3px; color: var(--text3); font-size: var(--fs-xs); }
.home-recent { margin-top: var(--sp-4); padding: 0; overflow: hidden; }
.home-recent-head { display: flex; align-items: center; padding: var(--sp-4) var(--sp-5); border-bottom: 1px solid var(--hairline); }
.home-recent-head h3 { margin: 0; font-size: var(--fs-lg); font-weight: 600; letter-spacing: -.01em; }
.home-recent-head .btn { margin-left: auto; }
.home-recent-list { display: flex; flex-direction: column; }
.home-recent-row { display: flex; align-items: center; gap: var(--sp-3); padding: var(--sp-3) var(--sp-5); border: 0; border-bottom: 1px solid var(--hairline); text-align: left; background: transparent; color: var(--text2); }
.home-recent-row:last-child { border-bottom: 0; }
.home-recent-row:hover, .home-recent-row.active { background: var(--surface); }
.home-recent-thumb { width: 34px; height: 34px; border-radius: var(--r-md); background: color-mix(in srgb, var(--accent) 10%, transparent); color: var(--accent); display: grid; place-items: center; flex: none; }
.home-recent-name { min-width: 0; flex: 1; }
.home-recent-name b { display: block; color: var(--text); font-size: var(--fs-md); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.home-recent-name small { display: block; margin-top: 2px; color: var(--text3); font-family: var(--font-num); font-size: var(--fs-xs); }
.home-recent-row > svg { color: var(--text3); flex: none; }
.home-recent-empty { padding: var(--sp-6); text-align: center; color: var(--text3); font-size: var(--fs-sm); }
/* 主内容区 ≈ 视口 − 侧栏/导航（约 580px）：1280 宽窗口里只剩 ~700px。
   双栏 home-top（1.6fr / .72fr）会把 Hero 压到 ~440px —— 标题只剩 4 个字、meta 竖着叠、
   「已就绪」被挤成竖排。所以 ≤1440 就改单栏：Hero 全宽，状态卡落到 Hero 下面。
   （home-head 的换行阈值仍按 1100：1280 下标题与操作按钮还排得下。） */
@media (max-width: 1440px) {
  .home-top { grid-template-columns: 1fr; }
  /* 单栏后状态卡别拉成 700px 的稀疏长条（上下好几百 px，把音游/工作台入口挤出首屏）：
     压成一条紧凑的四列状态行 + 底部操作行。 */
  .home-status { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); column-gap: var(--sp-4); align-items: center; padding: var(--sp-4) var(--sp-5); }
  .home-status-head { grid-column: 1 / -1; justify-content: flex-start; gap: var(--sp-2); margin-bottom: var(--sp-1); }
  .home-status-sep { display: none; }
  .home-status-row { min-height: 24px; }
  .home-status > .btn { grid-column: 1 / -1; justify-self: start; }
  .home-status-actions { margin-top: 0; grid-column: 1 / -1; justify-content: flex-end; }
}
@media (max-width: 1100px) { .home-head { align-items: flex-start; flex-direction: column; } .home-head-actions { margin-left: 0; } }
@media (max-width: 760px) { .home-actions { grid-template-columns: 1fr; } .home-hero { padding-right: 22px; } .home-hero-mascot { display:none; } .home-hero-title { font-size: var(--fs-lg); } }
</style>
