<script setup>
import {computed,ref} from 'vue';
import {audioDrag,beforeRow,historyKeys,allowFiles,restoreFocus} from './audio-drag.js';
import SmartPlaylist from './SmartPlaylist.vue';
import AudioDragGhost from './AudioDragGhost.vue';
import { useListening } from '../../stores/listening.js';
import { useRouter, useRoute } from 'vue-router';
import { t } from '../../core/i18n.js';
import Icon from '../Icon.vue';

const audio = useListening(), router = useRouter(), route = useRoute();
const groups = computed(() => [
  ['all', 'music', t('全部歌曲')], ['favorites', 'heart-o', t('我的收藏')],
  ['recent', 'clock', t('最近播放')], ['most', 'chart', t('常听')],
  ['queue', 'list', t('播放队列')],
]);
function toLibrary() {
  if (route.path !== '/music') router.push('/music');
}
function show(id) { audio.selectList(id); toLibrary(); }
function search() {
  audio.prefs.group = ''; audio.prefs.tab = 'library'; audio.savePrefs(); toLibrary();
}
const hover=ref(''),createSmart=ref(false);
const {drag,preview}=audioDrag({
  start(e){
    const el=e.target.closest('[data-audio-list]');
    if(!el||audio.locked||!audio.ready||audio.loading)return false;
    return {id:el.dataset.audioList,text:el.title,handle:!!e.target.closest('.handle')};
  },
  hit(el,s){
    const list=el?.closest('[data-audio-list]');
    if(list&&s.root.contains(list))return {id:list.dataset.audioList,before:beforeRow(list,s.y)};
    if(el===s.root)return {id:null};
  },
  commit(target,src){
    if(target.id!==undefined)audio.reorderLists(src.id,target.id,target.before);
  },
});
function step(e,id){
  if(!e.altKey||!['ArrowUp','ArrowDown'].includes(e.key))return;
  e.preventDefault();e.stopPropagation();
  const i=audio.playlists.findIndex(p=>p.id===id),up=e.key==='ArrowUp';
  const target=audio.playlists[i+(up?-1:1)];
  if(target){audio.reorderLists(id,target.id,up);restoreFocus(e.target);}
}
function over(e){
  if(!allowFiles(e,()=>{hover.value='';}))return;
  const target=e.target.closest('[data-audio-target]');
  hover.value=target&&!target.hasAttribute('data-read-only')?target.dataset.audioTarget:'';
}
function leave(e){if(!e.currentTarget.contains(e.relatedTarget))hover.value='';}
function drop(e){
  hover.value='';
  const id=e.target.closest('.entry')?.dataset.audioTarget;
  void audio.ingest('drop',Array.from(e.dataTransfer.files||[]),id);
}
</script>

<template>
  <div class="local-shelf" @keydown="historyKeys($event,audio)" @dragover="over" @dragleave="leave" @drop.stop.prevent="drop">
    <label class="lookup"><Icon name="search" :size="14"/>
      <input v-model="audio.prefs.query" type="search" :placeholder="t('搜索音频')" :aria-label="t('搜索音频')" @input="search">
    </label>
    <nav :aria-label="t('音频曲库')">
      <button v-for="[id,icon,title] of groups" :key="id" class="entry" :data-audio-target="id" :data-read-only="id==='recent'||id==='most'?'':null"
        :class="{active:audio.prefs.list===id,copying:(audio.dropList||hover)===id}" @click="show(id)">
        <Icon :name="icon" :size="15"/><span>{{ title }}</span><small>{{ audio.counts[id] }}</small>
      </button>
    </nav>
    <SmartPlaylist v-if="createSmart" @close="createSmart=false"/>
    <header><b>{{ t('歌单') }}</b>
      <button :title="t('新建智能歌单')" :aria-label="t('新建智能歌单')" :disabled="audio.locked||!audio.ready||audio.loading" @click="toLibrary();createSmart=true"><Icon name="spark" :size="15"/></button>
      <button :title="t('新建歌单')" :aria-label="t('新建歌单')" :disabled="audio.locked||!audio.ready||audio.loading" @click="toLibrary();audio.create()"><Icon name="plus" :size="15"/></button></header>
    <nav class="lists" tabindex="-1" data-audio-scroll :aria-label="t('歌单')" @pointerdown="drag.down">
      <button v-for="p of audio.playlists" :key="p.id" class="entry" :data-audio-list="p.id" :data-audio-target="p.id" :data-read-only="p.smart?'':null"
        :class="{active:audio.prefs.list===p.id,copying:(audio.dropList||hover)===p.id,
          before:preview?.id===p.id&&preview.before,after:preview?.id===p.id&&!preview.before}"
        aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" :title="p.name" @keydown="step($event,p.id)" @click="show(p.id)">
        <i class="handle" :title="t('拖动排序 · Alt + ↑↓')"><Icon name="drag" :size="15"/></i>
        <Icon :name="p.smart?'spark':'folder'" :size="15"/><span>{{ p.name }}</span><small>{{ p.smart?audio.smartCounts[p.id]:p.songIds.length }}</small>
      </button>
    </nav>
    <AudioDragGhost :preview="preview"/>
    <footer><Icon name="storage" :size="14"/>{{ t('仅存本机') }}</footer>
  </div>
</template>
<style scoped>
.local-shelf {display:flex;flex-direction:column;gap:var(--sp-3);min-height:0;flex:1;color:var(--steel);font-size:var(--fs-sm)}
.lookup,header,footer,button {display:flex;align-items:center;gap:var(--sp-2)}
.lookup {border-radius:var(--r-sm);padding:0 var(--sp-2);border:1px solid var(--hairline);background:var(--surface-soft);min-height:32px}
.lookup:focus-within{border-color:var(--accent)}
input {min-width:0;width:100%;color:var(--ink);font:inherit;background:none;padding:0;border:0;outline:none}
button{background:none;border:0;cursor:pointer;color:inherit;font:inherit;border-radius:var(--r-sm);padding:var(--sp-2);text-align:left}
button:hover{background:var(--surface-soft);color:var(--ink)}
.entry{width:100%;min-height:34px}
.entry.active{color:var(--accent);background:var(--accent-dim);font-weight:600}
.entry{user-select:none;touch-action:pan-y}
.entry.before{box-shadow:inset 0 2px var(--accent)}
.entry.after{box-shadow:inset 0 -2px var(--accent)}
.entry.copying{outline:1px dashed var(--accent);outline-offset:-1px;background:var(--accent-dim)}
.entry.copying small:before{content:"+ ";font-weight:700}
.handle{cursor:grab;touch-action:none;width:19px;height:26px;display:flex;align-items:center;justify-content:center;color:var(--stone);margin-block:-4px}
.lists .entry{cursor:grab}
.lists .entry:active{cursor:grabbing}
.entry span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.entry small{font-variant-numeric:tabular-nums;color:inherit;opacity:.82}
header b{margin-right:auto}
header{justify-content:space-between;padding-left:var(--sp-2);border-top:1px solid var(--hairline);padding-top:var(--sp-2);font-size:var(--fs-xs)}
.lists{flex:1;overflow:auto;min-height:0}
footer{font-size:var(--fs-xs);color:var(--stone);padding:var(--sp-2)}
@media(max-height:600px){.local-shelf{overflow-y:auto}.lists{flex:auto;overflow:visible}.entry{padding-block:var(--sp-1);min-height:28px}}
</style>
