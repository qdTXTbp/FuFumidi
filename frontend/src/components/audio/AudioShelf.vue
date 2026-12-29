<script setup>
import { computed } from 'vue';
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
</script>

<template>
  <div class="local-shelf">
    <label class="lookup"><Icon name="search" :size="14"/>
      <input v-model="audio.prefs.query" type="search" :placeholder="t('搜索音频')" :aria-label="t('搜索音频')" @input="search">
    </label>
    <nav :aria-label="t('音频曲库')">
      <button v-for="[id,icon,title] of groups" :key="id" class="entry" :class="{active:audio.prefs.list===id}" @click="show(id)">
        <Icon :name="icon" :size="15"/><span>{{ title }}</span><small>{{ audio.counts[id] }}</small>
      </button>
    </nav>
    <header><b>{{ t('歌单') }}</b><button :title="t('新建歌单')" :aria-label="t('新建歌单')" :disabled="audio.locked" @click="toLibrary();audio.create()"><Icon name="plus" :size="15"/></button></header>
    <nav class="lists" :aria-label="t('歌单')">
      <button v-for="p of audio.playlists" :key="p.id" class="entry" :class="{active:audio.prefs.list===p.id}" :title="p.name" @click="show(p.id)">
        <Icon name="folder" :size="15"/><span>{{ p.name }}</span><small>{{ p.songIds.length }}</small>
      </button>
    </nav>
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
.entry span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.entry small{font-variant-numeric:tabular-nums;color:inherit;opacity:.82}
header{justify-content:space-between;padding-left:var(--sp-2);border-top:1px solid var(--hairline);padding-top:var(--sp-2);font-size:var(--fs-xs)}
.lists{flex:1;overflow:auto;min-height:0}
footer{font-size:var(--fs-xs);color:var(--stone);padding:var(--sp-2)}
@media(max-height:600px){.local-shelf{overflow-y:auto}.lists{flex:auto;overflow:visible}.entry{padding-block:var(--sp-1);min-height:28px}}
</style>
