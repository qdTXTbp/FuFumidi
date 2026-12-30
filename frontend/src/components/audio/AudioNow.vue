<script setup>
import { computed, nextTick, ref, shallowRef, watch } from 'vue';
import { useAppStore } from '../../stores/app';
import { useListening } from '../../stores/listening.js';
import { t } from '../../core/i18n.js';
import { fmtTime } from '../../core/util.js';
import { audioLyricIndex, vAudioCover } from '../../core/media-library/metadata.js';
import { readLibraryLyrics } from '../../core/media-library/analyser.js';
import Icon from '../Icon.vue';
import AudioOutput from './AudioOutput.vue';

defineEmits(['link']);
const audio=useListening(), app=useAppStore();
const row=computed(()=>audio.current || audio.selected);
const owns=computed(()=>!!row.value && app.isAudio && row.value.id===app.currentId && !app.studioPlaying);
const running=computed(()=>owns.value && app.playing);
const at=computed(()=>owns.value?app.curSec:0);
const duration=computed(()=>owns.value && app.totalSec>0 ? app.totalSec : row.value?.duration || 0);
const favorite=computed(()=>audio.favs.has(row.value?.id));
const details=computed(()=>{
  const item=row.value;
  if (!item) return '';
  const codec=item.codec?.startsWith('pcm_')?'PCM':item.codec?.toUpperCase();
  return [codec,item.sampleRate>0 && item.sampleRate/1000+' kHz',item.bits>0 && item.bits+' bit']
    .filter(Boolean).join('  ·  ');
});
const queue=computed(()=>(audio.queue.length || audio.queueCursor?.slot==='' || !owns.value) ? audio.queue : audio.library);
const lyrics=shallowRef(null), loading=ref(false), unavailable=ref(false), retry=ref(0);
const pane=ref('queue'), list=ref(null), follow=ref(true), offset=ref(0);
const pageSize=64;
const isLyrics=computed(()=>pane.value==='lyrics');
const items=computed(()=>isLyrics.value ? lyrics.value?.lines || [] : queue.value);
const page=computed(()=>items.value.slice(offset.value,offset.value+pageSize));
const index=computed(()=>{
  if (!owns.value) return -1;
  return isLyrics.value ? audioLyricIndex(lyrics.value?.lines,at.value) :
    audio.queueSlots?audio.queueSlots.indexOf(audio.activeSlot):queue.value.findIndex(entry=>entry.id===row.value.id);
});
let requested='', lastAutoTop=0;
function place(top) {
  const box=list.value;
  if (!box) return;
  box.scrollTop=top;
  lastAutoTop=box.scrollTop;
}
function scrolled() {
  // Scrollbar drags, focus navigation and assistive scrolling can move the
  // list without a wheel or touch event. Don't pull a target out from under
  // the pointer when the player advances to the next line.
  if (list.value && Math.abs(lastAutoTop-list.value.scrollTop)>1) follow.value=false;
}
function open(p,manual=true) {
  if (manual) requested=p;
  pane.value=p;
  follow.value=true;
  offset.value=0;
  place(0);
}
function pageBy(dir) {
  follow.value=false;
  offset.value=Math.max(0,offset.value+dir*pageSize);
  place(0);
}
// A title or cover change replaces the row object, but should not take
// someone away from the queue or a lyric page they are reading.
watch([()=>row.value?.id,()=>row.value?.path,()=>row.value?.mtimeMs,()=>row.value?.fp,
  ()=>row.value?.startSec,()=>row.value?.endSec,()=>row.value?.duration,retry],async (_,__,onCleanup)=>{
  const item=row.value;
  let valid=true;
  onCleanup(()=>{valid=false;});
  lyrics.value=null;
  unavailable.value=false;
  loading.value=!!item;
  if (!item) return;
  open(requested||'queue',false);
  try {
    const data=await readLibraryLyrics(item);
    if (!valid) return;
    lyrics.value=data;
    if (data && requested!=='queue') open('lyrics',false);
  } catch { if (valid) unavailable.value=true; }
  finally { if(valid)loading.value=false; }
},{immediate:true});
watch([index,follow,items,pane,()=>items.value.length],async ()=>{
  if (!follow.value) {
    // A shortened queue can remove the current page and its pager.
    if(offset.value && offset.value>=items.value.length){
      offset.value=Math.floor(Math.max(0,items.value.length-1)/pageSize)*pageSize;
      place(0);
    }
    return;
  }
  if (index.value<0) {
    if (!owns.value || at.value<(lyrics.value?.lines?.[0]?.sec||0)) {
      offset.value=0;
      place(0);
    }
    return;
  }
  offset.value=Math.floor(index.value/pageSize)*pageSize;
  await nextTick();
  const box=list.value,target=box?.querySelector('[aria-current="true"]');
  if (target && follow.value) place(target.offsetTop-(box.clientHeight-target.offsetHeight)/2);
},{immediate:true,flush:'post'});
function toggle() {
  if (owns.value) return app.togglePlay();
  if (row.value) return audio.play(row.value.id);
}
async function jump(sec) {
  if (!Number.isFinite(sec) || app.studioPlaying) return;
  const id=row.value.id;
  if (!owns.value) await audio.play(id);
  if (app.isAudio && app.currentId===id) {
    follow.value=true;
    app.seekSec(sec);
  }
}
</script>

<template>
  <section class="audio-now" data-audio-now :aria-label="t('正在播放')">
    <div v-if="!row" class="blank">
      <Icon name="audioFile" :size="40"/>
      <button class="btn" type="button" @click="audio.selectList('all')">{{ t('选择音频') }}</button>
    </div>
    <div v-else class="layout">
      <div class="session">
        <div class="art" aria-hidden="true">
          <Icon name="audioFile" :size="52"/>
          <img v-audio-cover="row" alt="" decoding="async">
        </div>
        <div class="meta">
          <h2 :title="row.title||row.displayName">{{ row.title||row.displayName }}</h2>
          <p v-if="row.artist||row.album" :title="[row.artist,row.album].filter(Boolean).join(' · ')">
            {{ [row.artist,row.album].filter(Boolean).join(' · ') }}
          </p>
          <div v-if="details || (owns && !row.legacy)" class="stream">
            <small v-if="details">{{ details }}</small>
            <small v-if="owns && !row.legacy" class="decoder" data-audio-decoder>
              {{ ['pcm','armed'].includes(app.audioOutputMode)?t('PCM 分块播放'):audio.decoded?t('本地解码'):t('原生播放') }}
            </small>
          </div>
        </div>
        <div class="controls">
          <label v-if="duration>0" class="scrub">
            <time>{{ fmtTime(at) }}</time>
            <input type="range" min="0" :max="duration" step=".01" :aria-label="t('播放进度')" :value="at"
              :aria-valuetext="fmtTime(at)" :disabled="!owns" @input="app.seekSec(Number($event.target.value))">
            <time>{{ fmtTime(duration) }}</time>
          </label>
          <div class="transport">
            <button type="button" :aria-pressed="favorite" :title="favorite?t('取消收藏'):t('收藏')"
              :aria-label="favorite?t('取消收藏'):t('收藏')" :disabled="audio.locked" @click="audio.toggle(row.id)">
              <Icon :name="favorite?'heart':'heart-o'" :size="17"/>
            </button>
            <button type="button" :title="t('上一首')" :aria-label="t('上一首')" :disabled="!owns || audio.decoding" @click="app.skip(-1)">
              <Icon name="prev" :size="19"/>
            </button>
            <button type="button" class="primary" :title="running?t('暂停'):t('播放')" :aria-label="running?t('暂停'):t('播放')"
              :disabled="audio.decoding || app.studioPlaying" @click="toggle"><Icon :name="running?'pause':'play'" :size="22"/></button>
            <button type="button" :title="t('下一首')" :aria-label="t('下一首')" :disabled="!owns || audio.decoding" @click="app.skip(1)">
              <Icon name="next" :size="19"/>
            </button>
            <button type="button" :title="t('MIDI 联动')" :aria-label="t('MIDI 联动')" @click="$emit('link',row)">
              <Icon name="merge" :size="17"/>
            </button>
          </div>
          <button v-if="audio.missing[row.id] && !row.legacy" type="button" class="btn sm" @click="audio.locate(row.id)">
            <Icon name="folder" :size="14"/>{{ t('重新定位') }}
          </button>
        </div>
      </div>
      <div class="panel">
        <header>
          <button type="button" :aria-pressed="isLyrics" @click="open('lyrics')"><Icon name="lyrics" :size="15"/>{{ t('歌词') }}</button>
          <button type="button" :aria-pressed="!isLyrics" @click="open('queue')">
            <Icon name="list" :size="15"/>{{ t('播放队列') }} <small>{{ queue.length }}</small>
          </button>
          <AudioOutput/>
        </header>
        <div v-if="!items.length" class="blank">
          <Icon :name="isLyrics?'lyrics':'list'" :size="28"/>
          <span role="status">{{ isLyrics ? (loading?t('加载中'):unavailable?t('无法读取歌词'):t('暂无歌词')) : t('播放队列为空') }}</span>
          <button v-if="isLyrics && unavailable" class="btn sm" type="button" @click="retry++">{{ t('重试') }}</button>
          <button v-else-if="!isLyrics" type="button" class="btn sm" @click="audio.selectList('all')">{{ t('选择音频') }}</button>
        </div>
        <div v-else ref="list" class="lines" @scroll.passive="scrolled" @pointerdown.self="follow=false" @wheel="follow=false" @touchstart="follow=false" @keydown.up="follow=false"
          @keydown.down="follow=false" @keydown.page-up="follow=false" @keydown.page-down="follow=false">
          <template v-if="isLyrics">
            <template v-for="(line,i) in page" :key="offset+i">
              <button v-if="line.text && lyrics.timed" type="button" class="lyric" :aria-current="offset+i===index?'true':undefined"
                :title="fmtTime(line.sec)" :disabled="app.studioPlaying" @click="jump(line.sec)">{{ line.text }}</button>
              <p v-else-if="line.text">{{ line.text }}</p>
              <div v-else class="rest" aria-hidden="true">···</div>
            </template>
          </template>
          <template v-else>
            <button v-for="(entry,i) in page" :key="offset+i" class="entry" type="button" :aria-current="offset+i===index?'true':undefined"
              :disabled="app.studioPlaying" @click="audio.play(entry.id,queue,audio.queueSlots?.[offset+i])">
              <span class="tile"><Icon name="music" :size="16"/><img v-audio-cover="entry" alt="" decoding="async"></span>
              <span class="caption"><b>{{ entry.title||entry.displayName }}</b><small v-if="entry.artist">{{ entry.artist }}</small></span>
              <time v-if="entry.duration>0">{{ fmtTime(entry.duration) }}</time>
            </button>
          </template>
        </div>
        <footer v-if="items.length>pageSize || (!follow && index>=0)">
          <button type="button" v-if="offset>0" @click="pageBy(-1)">{{ t('上一页') }}</button>
          <button type="button" v-if="!follow && index>=0" @click="follow=true"><Icon name="target" :size="14"/>{{ t('跟随播放') }}</button>
          <button type="button" v-if="offset+pageSize<items.length" @click="pageBy(1)">{{ t('下一页') }}</button>
        </footer>
      </div>
    </div>
  </section>
</template>

<style scoped>
.audio-now {
  flex:1;min-width:0;min-height:0;overflow:auto;display:flex;container:local-now / size;
  color:var(--ink);font-size:var(--fs-md);padding:var(--sp-2);box-sizing:border-box;
}
.layout {
  display:grid;flex:1;min-width:0;min-height:320px;grid-template-columns:minmax(0,1fr) minmax(0,1.08fr);gap:var(--sp-5);
  padding:clamp(var(--sp-3),3cqw,var(--sp-6));border:1px solid var(--hairline);border-radius:var(--r-lg);
  background:radial-gradient(ellipse at 15% 10%,var(--accent-dim),transparent 65%),var(--surface);
}
.session,.panel,.controls,.blank {display:flex;flex-direction:column;align-items:center;justify-content:center;min-width:0;gap:var(--sp-3)}
.blank {color:var(--steel);flex:1}
.art,.tile {display:grid;place-items:center;position:relative;aspect-ratio:1;overflow:hidden;color:var(--accent)}
.art {
  width:min(82%,max(124px,100cqh - 260px),396px);
  background:linear-gradient(145deg,var(--accent-dim),var(--surface)),var(--canvas);
  border-radius:var(--r-lg);box-shadow:var(--sh-3);
}
.art::before {
  content:"";position:absolute;inset:0;opacity:.56;
  background:repeating-radial-gradient(circle at 100% 0%,transparent 0 6%,var(--accent-dim) 6% 7%);
}
img {position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.meta {width:100%;display:grid;gap:var(--sp-1);text-align:center}
.meta h2,.meta p,.caption>* {overflow:hidden;white-space:nowrap;text-overflow:ellipsis;margin:0}
.meta h2 {font-size:clamp(var(--fs-lg),2.5cqw,var(--fs-2xl));line-height:var(--lh-tight)}
.meta p,small,time,.rest {color:var(--steel)}
.stream {display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:var(--sp-2)}
.decoder {color:var(--accent);background:var(--accent-dim);border-radius:var(--r-pill);padding:0 var(--sp-2)}
small,time {font-size:var(--fs-xs)}
time {font-family:var(--font-num);font-variant-numeric:tabular-nums}
.controls {width:min(100%,380px)}
.scrub,.transport,header,footer,button {display:flex;gap:var(--sp-2);align-items:center}
.scrub {width:100%}
.scrub input {min-width:0;flex:1;accent-color:var(--accent);cursor:pointer}
button {justify-content:center;cursor:pointer;border:0;border-radius:var(--r-sm);background:transparent;color:var(--steel);font:inherit;padding:var(--sp-2)}
button:hover:not(:disabled) {background:var(--surface-soft);color:var(--ink)}
button:disabled {opacity:.45;cursor:default}
button:focus-visible {outline:2px solid var(--accent);outline-offset:-2px}
.transport button {width:36px;height:36px;border-radius:var(--r-pill)}
.transport .primary,.transport .primary:hover:not(:disabled) {
  width:48px;height:48px;color:var(--on-accent,#fff);background:var(--accent);box-shadow:var(--sh-2);
}
.transport .primary:hover:not(:disabled) {filter:brightness(1.1)}
button[aria-pressed=true],.entry[aria-current] {color:var(--accent);background:var(--accent-dim)}
.panel {min-height:0;align-items:stretch;justify-content:flex-start}
header {border-bottom:1px solid var(--hairline);padding-bottom:var(--sp-2);flex-wrap:wrap}
header,footer {font-size:var(--fs-sm)}
footer {justify-content:flex-end;flex-wrap:wrap}
.lines {flex:1;min-height:0;overflow:auto;position:relative;overscroll-behavior:contain;overflow-anchor:none;scroll-behavior:auto}
.lyric,.lines p,.rest {padding:var(--sp-3);text-align:left;white-space:pre-line;overflow-wrap:anywhere;font-size:var(--fs-lg);line-height:var(--lh-base)}
.lyric {width:100%;justify-content:flex-start;line-height:28px}
.lyric[aria-current] {
  color:var(--accent);font-size:var(--fs-xl);font-weight:var(--fw-strong);
  background:var(--accent-dim);box-shadow:inset 3px 0 var(--accent);
}
.lines p {margin:0;user-select:text}
.entry {width:100%;justify-content:flex-start;gap:var(--sp-3)}
.tile {width:36px;flex:none;border-radius:var(--r-sm);background:var(--surface-soft)}
.caption {display:grid;min-width:0;text-align:left;gap:var(--sp-1);flex:1}
.caption b {font-weight:var(--fw-medium)}
@container local-now (max-width:620px) {
  .layout {min-height:344px;grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(152px,1fr);gap:var(--sp-3)}
  .session {display:grid;grid-template-columns:minmax(48px,25%) minmax(0,1fr)}
  .controls {grid-column:1/-1;justify-self:center}
  .art {width:100%;border-radius:var(--r-md)}
  .meta {text-align:left}
  .stream {justify-content:flex-start}
  .transport {gap:var(--sp-1)}
  .panel {gap:var(--sp-2)}
}
@container local-now (max-height:400px) {
  .layout {padding:var(--sp-2);gap:var(--sp-2)}
  .art {width:min(100%,80px)}
  .session,.controls {gap:var(--sp-2)}
}
</style>
