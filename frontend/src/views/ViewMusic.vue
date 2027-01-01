<script setup>
import { showView } from '../core/view-switch.js';
import { ref, computed, watch, nextTick } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Icon from '../components/Icon.vue';
import { useListening } from '../stores/listening.js';
import { useAppStore } from '../stores/app';
import AudioLink from '../components/audio/AudioLink.vue';
import AudioNow from '../components/audio/AudioNow.vue';
import { videoRoute } from '../core/media-library/audio-video.js';
import AudioVisual from '../components/audio/AudioVisual.vue';
function linkRow(row) {
  if (row) audio.alignmentId=row.id;
  openSection('link');
}
import AudioLibrary from '../components/audio/AudioLibrary.vue';
import ViewPlay from './ViewPlay.vue';
import ViewViz from './ViewViz.vue';
import ViewRoll from './ViewRoll.vue';
import ViewScore from './ViewScore.vue';
import { t } from '../core/i18n.js';
const audio = useListening();
const app = useAppStore();
const route = useRoute();
const sections = computed(() => [
  ['library','list',t('曲目')], ['now','play2',t('正在播放')],
  ['visual','viz',t('可视化')], ['link','merge',t('MIDI 联动')],
]);
const linkedStage=ref('');
function openLinked(purpose) {
  linkedStage.value=purpose==='practice'?'score':'viz';
}
watch(()=>[audio.prefs.tab,audio.audioMode],()=>{linkedStage.value='';});
function openSection(id) {
  linkedStage.value='';
  audio.prefs.tab=id;
  audio.savePrefs();
}
const router = useRouter();
// 兼容旧深链：#/music?tab=edit|lyrics → 工作台
if (route.query.tab === 'edit') router.replace({ path: '/views', query: { ...route.query } });
const tabs = [
  { id: 'play', label: t('演奏'), ic: 'performance' },
  { id: 'viz', label: t('可视化'), ic: 'viz' },
  // 卷帘：独立板块（2026-11-21）。和「可视化」那种瀑布流是两种读法：
  // 这里是横轴时间 / 纵轴音高的静态卷帘 + 播放头，适合核对"哪一拍在哪个音"。
  { id: 'roll', label: t('卷帘'), ic: 'roll' },
  { id: 'score', label: t('乐谱'), ic: 'score' },
];
const comps = { play: ViewPlay, viz: ViewViz, roll: ViewRoll, score: ViewScore };
const validTab = (id) => tabs.some(x => x.id === id);
const tab = ref(validTab(String(route.query.tab || '')) ? String(route.query.tab) : tabs[0].id);
const cur = computed(() => comps[tab.value]);
function select(id) {
  tab.value = id;
  router.replace({ query: { ...route.query, tab: id } });
}
/** 分组页签的键盘模型：左右/上下键切换、Home/End 到首尾（role=tablist 的约定） */
function onTabKey(e, i) {
  const n = tabs.length;
  let next = -1;
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (i + 1) % n;
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (i - 1 + n) % n;
  else if (e.key === 'Home') next = 0;
  else if (e.key === 'End') next = n - 1;
  if (next < 0 || next === i) return;
  e.preventDefault(); e.stopPropagation();
  select(tabs[next].id);
  // tabindex 只在激活页签上，切完把焦点跟过去（否则焦点留在 tabindex=-1 的按钮上）
  const root = e.currentTarget && e.currentTarget.parentElement;
  nextTick(() => {
    const els = root ? root.querySelectorAll('.gp-tab') : [];
    if (els[next]) els[next].focus();
  });
}
watch([() => route.path, () => route.query.tab], ([path, v]) => {
  if (path !== '/music') return;
  const id = String(v || '');
  if (validTab(id)) { tab.value = id; if (route.path==='/music' && !app.ui.guideOpen) audio.browse('midi'); }
});
</script>
<template>
  <div class="group-page">
    <div class="music-switch">
      <div class="sources" role="group" :aria-label="t('曲库')">
        <button :aria-pressed="!audio.audioMode" @click="audio.browse('midi')"><Icon name="performance" :size="15"/>{{ t('MIDI 曲库') }}</button>
        <button :aria-pressed="audio.audioMode" @click="audio.browse('audio')"><Icon name="audioFile" :size="15"/>{{ t('音频曲库') }}</button>
      </div>
      <button v-if="linkedStage" class="btn" @click="linkedStage=''"><Icon name="back" :size="14"/>{{ t('返回对齐') }}</button>
      <div v-if="audio.audioMode" class="group-tabs" role="group" :aria-label="t('视图')" v-slide-tabs>
        <button v-for="[id,ic,label] of sections" :key="id" :data-audio-section="id" class="gp-tab"
          :class="{on:audio.prefs.tab===id}" :aria-pressed="audio.prefs.tab===id" @click="openSection(id)">
          <Icon :name="ic" :size="14"/>{{ label }}
        </button>
      </div>
      <div v-else class="group-tabs" role="tablist" :aria-label="t('视图')" v-slide-tabs>
      <button v-for="(x, i) in tabs" :key="x.id" class="gp-tab" role="tab"
              :class="{ on: tab === x.id }" :aria-selected="tab === x.id ? 'true' : 'false'" :tabindex="tab === x.id ? 0 : -1"
              @click="select(x.id)" @keydown="onTabKey($event, i)">
        <Icon :name="x.ic" :size="14" /> {{ t(x.label) }}
      </button>
      </div>
    </div>
    <Transition v-if="audio.audioMode" :css="false" @enter="showView">
      <component v-if="linkedStage" :is="comps[linkedStage]"/>
      <AudioLink v-else-if="audio.prefs.tab==='link'" @section="openSection" @stage="openLinked"/>
      <AudioNow v-else-if="audio.prefs.tab==='now'" @link="linkRow"/>
      <AudioVisual v-else-if="audio.prefs.tab==='visual'" @link="linkRow" @export="router.push(videoRoute($event))"/>
      <AudioLibrary v-else @section="openSection"/>
    </Transition>
    <Transition :css="false" @enter="showView">
      <KeepAlive :max="tabs.length"><component v-if="!audio.audioMode" :is="cur" :key="tab" /></KeepAlive>
    </Transition>
  </div>
</template>
<style scoped>
/* .group-page / .group-tabs / .gp-tab 统一由 styles.css 提供（三大类分组页共用），
   这里只声明本组特有的子视图高度约束 */
.group-page > :deep(.score-view) { flex: 1; min-height: 0; }
.music-switch{display:flex;align-items:center;gap:var(--sp-2);padding:var(--sp-2) var(--page-pad-x);flex:none;background:var(--canvas);border-bottom:1px solid var(--hairline);flex-wrap:wrap}
.sources{display:flex;align-items:center;gap:2px;padding:3px;border:1px solid var(--hairline);border-radius:var(--r-sm);background:var(--surface-soft)}
.sources button{display:inline-flex;gap:var(--sp-1);align-items:center;border:none;font-size:var(--fs-sm);padding:var(--sp-2) var(--sp-3);background:transparent;color:var(--steel);cursor:pointer;border-radius:calc(var(--r-sm) - 2px);font-weight:600}
.sources button[aria-pressed=true]{background:var(--surface);box-shadow:0 1px 4px var(--hairline);color:var(--accent)}
.sources button:hover{color:var(--ink)}
.music-switch .group-tabs{padding:0;flex:1;min-width:min(360px,100%);position:relative;overflow-x:auto;border:none;background:transparent;gap:var(--sp-1)}
@media (max-width:1150px){.music-switch .gp-tab{padding-inline:var(--sp-2)}.music-switch{padding-inline:var(--sp-2)}}
</style>
