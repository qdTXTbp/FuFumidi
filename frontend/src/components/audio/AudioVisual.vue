<script setup>
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue';
import { useAppStore, libraryAudioElement, libraryAudioSource } from '../../stores/app';
import { useListening } from '../../stores/listening.js';
import { t } from '../../core/i18n.js';
import { createAudioSpectrum } from '../../core/viz/audio-spectrum.js';
import { createPlaybackAnalyser, readLibraryLyrics } from '../../core/media-library/analyser.js';
import { loadAudioCover } from '../../core/media-library/metadata.js';
import Icon from '../Icon.vue';

defineEmits(['link','export']);
const app=useAppStore(), audio=useListening();
const stage=ref(null), surface=ref(null), noSignal=ref(false), noWords=ref(false);
const row=computed(()=>audio.current || audio.selected);
const owns=computed(()=>!!row.value && app.isAudio && row.value.id===app.currentId && !app.studioPlaying);
const running=computed(()=>owns.value && app.playing);
const modes=computed(()=>[
  ['bars','chart',t('柱状频谱')],['ring','viz',t('环形频谱')],['waterfall','layers',t('频谱瀑布')],
  ['wave','audioFile',t('双声道波形')],['pulse','spark',t('节奏粒子')],
  ['sleeve','wallpaper',t('动态封面')],['lyrics','lyrics',t('歌词')],
]);
const mode=computed(()=>modes.value.find(([id])=>id===audio.prefs.visual)?.[0] || 'bars');
function choose(id) {
  audio.prefs.visual=id;
  audio.savePrefs();
}
function play() {
  if (owns.value) return app.togglePlay();
  if (row.value) return audio.play(row.value.id);
}

let started=false, request=0, layout, theme, motion, visual, ctx, tap, source, element;
let cover=null, lyrics=null, signal=null, lastTime=-1, accent='', dirty=true;
function stopSampling() {
  if (request) cancelAnimationFrame(request);
  request=0;
  element?.removeEventListener('seeking',clearHistory);
  source=null;
  element=null;
  tap?.dispose();
  tap=null;
}
function clearHistory() {
  signal=null;
  lastTime=-1;
  tap?.reset();
  schedule();
}
function attach(current,media) {
  // Switching from PCM to native playback preserves the graph input but
  // replaces the object that emits seek events.
  if (source===current && element===media) return;
  stopSampling();
  source=current;
  element=media;
  element?.addEventListener('seeking',clearHistory);
  signal=null;
  try { tap=current ? createPlaybackAnalyser(current) : null; }
  catch { tap=null; }
}
function schedule() {
  dirty=true;
  requestPaint();
}
function requestPaint() {
  if (started && !document.hidden && !request && row.value) request=requestAnimationFrame(paint);
}
function paint() {
  request=0;
  const canvas=surface.value, item=row.value;
  if (!started || !canvas || !ctx || !item || document.hidden) return;
  const el=owns.value ? libraryAudioElement() : null;
  const changing=el?.src && el.currentSrc!==el.src;
  const time=owns.value ? (changing ? app.curSec : el?.currentTime ?? app.curSec) : 0;
  if (running.value && !dirty && Math.floor(time*60)===Math.floor(lastTime*60)) {
    requestPaint();
    return;
  }
  dirty=false;
  if (running.value) {
    attach(libraryAudioSource(),el);
    if (changing || el?.seeking) signal=null;
    else if (tap && !el?.paused) {
      try { signal=tap.read(time,item.channels===1); }
      catch { tap.dispose(); tap=null; signal=null; }
    }
  } else {
    stopSampling();
    if (!owns.value || Math.abs(time-lastTime)>.04) signal=null;
  }
  noSignal.value=running.value && !tap;
  lastTime=time;
  if (canvas.width && canvas.height) {
    visual.draw(ctx,{
      ...signal,time,cover,lyrics,accent,
      title:item.title||item.displayName,artist:item.artist,
    },canvas.width,canvas.height);
  }
  if (running.value) requestPaint();
}
function fit() {
  const canvas=surface.value, box=stage.value;
  if (!canvas || !box) return;
  const w=box.clientWidth, h=box.clientHeight;
  if (!(w>0 && h>0)) return;
  const ratio=Math.min(window.devicePixelRatio||1,1920/Math.max(w,h),1080/Math.min(w,h));
  const width=Math.max(1,Math.round(w*ratio)), height=Math.max(1,Math.round(h*ratio));
  if (canvas.width!==width) canvas.width=width;
  if (canvas.height!==height) canvas.height=height;
  schedule();
}
function configure() {
  if (!started) return;
  const root=document.documentElement;
  const still=!!motion?.matches || root.classList.contains('reduce-motion');
  accent=getComputedStyle(stage.value).getPropertyValue('--accent').trim();
  visual?.dispose();
  visual=createAudioSpectrum({mode:mode.value,reducedMotion:still});
  schedule();
}
function visibility() {
  if (document.hidden) { stopSampling(); signal=null; }
  else fit();
}
function mount() {
  if (started) return;
  started=true;
  ctx=surface.value.getContext('2d',{alpha:false});
  motion=window.matchMedia('(prefers-reduced-motion: reduce)');
  motion.addEventListener('change',configure);
  theme=new MutationObserver(configure);
  theme.observe(document.documentElement,{attributes:true,attributeFilter:['class','style','data-theme']});
  layout=new ResizeObserver(fit);
  layout.observe(stage.value);
  document.addEventListener('visibilitychange',visibility);
  window.addEventListener('resize',fit);
  configure();
  fit();
}
function unmount() {
  if (!started) return;
  started=false;
  stopSampling();
  signal=null;
  visual?.dispose(); visual=null;
  motion?.removeEventListener('change',configure);
  layout?.disconnect(); theme?.disconnect();
  document.removeEventListener('visibilitychange',visibility);
  window.removeEventListener('resize',fit);
  ctx=null;
}
watch(mode,configure);
watch([running,owns,()=>owns.value && !running.value ? app.curSec : 0],schedule);
watch(row,(item,_,onCleanup)=>{
  let valid=true;
  onCleanup(()=>{valid=false;});
  cover=null; lyrics=null; noWords.value=false;
  stopSampling();
  clearHistory();
  if (!item) return;
  void loadAudioCover(item,()=>valid).then(async src=>{
    if (!src || !valid) return;
    const image=new Image();
    image.src=src;
    try { await image.decode(); } catch { return; }
    if (valid) { cover=image; schedule(); }
  });
  void readLibraryLyrics(item).catch(()=>null).then(data=>{
    if (valid) { lyrics=data; noWords.value=!data; schedule(); }
  });
},{immediate:true});
onMounted(mount);
onActivated(mount);
onDeactivated(unmount);
onBeforeUnmount(unmount);
</script>

<template>
  <section class="audio-visual" data-audio-visual :aria-label="t('音频可视化')">
    <header>
      <nav :aria-label="t('可视化模板')">
        <button v-for="[id,icon,label] in modes" :key="id" type="button" :aria-pressed="mode===id" @click="choose(id)">
          <Icon :name="icon" :size="15"/>{{ label }}
        </button>
      </nav>
      <select class="compact" :aria-label="t('可视化模板')" :value="mode" @change="choose($event.target.value)">
        <option v-for="[id,,label] in modes" :key="id" :value="id">{{ label }}</option>
      </select>
      <div v-if="row" class="actions">
        <button class="btn sm" type="button" :aria-label="running?t('暂停'):t('播放')"
          :title="running?t('暂停'):t('播放')" :disabled="audio.decoding || app.studioPlaying" @click="play">
          <Icon :name="running?'pause':'play'" :size="15"/>
        </button>
        <button class="btn sm" type="button" :aria-label="t('MIDI 联动')" :title="t('MIDI 联动')" @click="$emit('link',row)">
          <Icon name="merge" :size="15"/><span>{{ t('MIDI 联动') }}</span>
        </button>
        <button class="btn sm primary" type="button" :aria-label="t('导出视频')" :title="t('导出视频')"
          :disabled="row.legacy || !!audio.missing[row.id]" @click="$emit('export',row)">
          <Icon name="video" :size="15"/><span>{{ t('导出视频') }}</span>
        </button>
      </div>
    </header>
    <div class="stage" ref="stage">
      <canvas v-show="!!row" ref="surface" :aria-label="row?.title||row?.displayName||t('音频可视化')"/>
      <div v-if="!row" class="choose">
        <Icon name="audioFile" :size="38"/>
        <button type="button" class="btn" @click="audio.selectList('all')">{{ t('选择音频') }}</button>
      </div>
      <div v-else-if="noWords && mode==='lyrics'" class="notice">{{ t('暂无歌词') }}</div>
      <div v-else-if="noSignal && mode!=='lyrics' && mode!=='sleeve'" class="notice">{{ t('未获取音频信号') }}</div>
    </div>
  </section>
</template>

<style scoped>
.audio-visual {
  display:flex;flex-direction:column;gap:var(--sp-3);flex:1;min-width:0;min-height:0;
  container:local-spectrum / inline-size;color:var(--ink);overflow:auto;padding:var(--sp-2);box-sizing:border-box;
}
header,nav,.actions,nav button,.choose {display:flex;align-items:center;gap:var(--sp-2)}
header {justify-content:space-between;flex-wrap:wrap}
nav {flex-wrap:wrap;gap:var(--sp-1)}
nav button,.compact {
  min-height:32px;border:none;cursor:pointer;background:transparent;color:var(--steel);
  font-size:var(--fs-sm);border-radius:var(--r-sm);padding:var(--sp-2);font-weight:var(--fw-medium);
}
nav button:hover {background:var(--surface-soft);color:var(--ink)}
nav button[aria-pressed=true] {color:var(--accent);background:var(--accent-dim)}
.compact {display:none;color:var(--ink);border:1px solid var(--hairline);background:var(--surface);max-width:100%}
.actions {margin-left:auto}
.actions .btn {min-height:32px}
.stage {
  position:relative;flex:1;min-height:180px;display:grid;place-items:center;
  border-radius:var(--r-md);background:var(--surface);overflow:hidden;
}
canvas {display:block;position:absolute;inset:0;width:100%;height:100%}
.choose {flex-direction:column;color:var(--steel)}
.notice {
  position:absolute;right:var(--sp-3);bottom:var(--sp-3);color:var(--steel);background:var(--surface);
  border-radius:var(--r-sm);padding:var(--sp-1) var(--sp-2);font-size:var(--fs-xs);
}
@container local-spectrum (max-width:1040px) {
  nav {display:none}
  .compact {display:block;max-width:48%}
}
@container local-spectrum (max-width:540px) {
  .actions .btn span {display:none}
  .actions {gap:var(--sp-1)}
  .actions .btn {min-width:32px;padding:var(--sp-2)}
}
</style>
