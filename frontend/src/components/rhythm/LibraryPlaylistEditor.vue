<script setup>
import { computed, ref } from 'vue';
import { usePlaylistStore } from '../../stores/playlist';
import { t } from '../../core/i18n.js';
import { membershipChanges } from '../../core/rhythm/library.js';
import { libraryInk } from '../../core/rhythm/library-art.js';
import { rhythm } from './useRhythm.js';
import RhythmDialog from './RhythmDialog.vue';
import LibraryCover from './LibraryCover.vue';
import Icon from '../Icon.vue';

const r=rhythm(),lists=usePlaylistStore();
const props=defineProps({
  playlist:{type:String,default:''}, items:{type:Array,required:true}, current:Object
});
const emit=defineEmits(['save','close']);
const list=computed(()=>lists.playlists.find(x=>x.id===props.playlist));
const name=ref(list.value?.name||'');
const existing=computed(()=>new Set(props.items.map(row=>row.id)));
const initial=new Set(list.value?.songIds.filter(id=>existing.value.has(id))||[]);
const moves=[];
const selected=ref(new Set(initial));
const term=ref(''),limit=ref(40),onlyChosen=ref(false),busy=ref(false),copy=ref(false);
const currentId=props.current?.origin==='player'?props.current.id:'';
const canCopy=!!props.current&&!currentId&&!!r.bytes&&!r.fixed;
const songs=computed(()=>new Map(props.items.map(row=>[row.id,row])));
const ordered=computed(()=>[...selected.value].map(id=>songs.value.get(id)).filter(Boolean));
const rows=computed(()=>{
  const q=term.value.trim().toLocaleLowerCase();
  const visible=onlyChosen.value?ordered.value:props.items;
  return q?visible.filter(x=>x.title.toLocaleLowerCase().includes(q)||x.style?.toLocaleLowerCase().includes(q)):visible;
});
const allChosen=computed(()=>rows.value.length>0&&rows.value.every(row=>selected.value.has(row.id)));
function move(i,step){
  const target=ordered.value[i+step];
  if(!target)return;
  const from=ordered.value[i],result=[...ordered.value];
  result.splice(i,1);result.splice(i+step,0,from);
  selected.value=new Set(result.map(row=>row.id));
  moves.push({from:from.id,to:target.id,before:step<0});
}
const changes=computed(()=>membershipChanges(list.value?.songIds||[],initial,selected.value,existing.value));
function toggle(ids,on){
  for (const id of ids) on ? selected.value.add(id) : selected.value.delete(id);
}
async function submit(){
  if(busy.value||!name.value.trim()||(props.playlist&&!list.value))return;
  busy.value=true;
  try{
    const prev=lists.activePlaylistId;
    const title=name.value.trim(),{added,removed}=changes.value;
    const id=props.playlist||lists.create(title);
    if(list.value&&list.value.name!==title)lists.rename(id,title);
    try{
      if(removed.length||moves.length)lists.select(id);
      if(removed.length)lists.removeSongs(removed);
      if(added.length)lists.addToPlaylist(id,added);
      for(const {from,to,before} of moves)lists.moveSong(from,to,before);
    }finally{
      if(prev!==lists.activePlaylistId)lists.select(prev);
    }
    if(copy.value&&canCopy){
      const filename=props.current.title+'.mid';
      const ids=await r.app.importFiles([{name:filename,bytes:r.bytes}],id,{background:true});
      if(!ids?.length)r.app.toast(t('曲目未加入歌单'),'warn');
    }
    emit('save',id);
  }catch(e){r.fail(e);emit('close');}
  finally{busy.value=false;}
}
</script>
<template>
  <RhythmDialog :title="playlist?t('编辑歌单'):t('新建歌单')" :locked="busy" wide @close="emit('close')">
    <form class="lv-pl" :style="libraryInk" @submit.prevent="submit">
      <input v-model="name" type="text" :placeholder="t('歌单名称')" :aria-label="t('歌单名称')" maxlength="128" required autofocus>
      <label v-if="canCopy" class="rh-check">
        <input type="checkbox" v-model="copy">{{t('将当前曲目保存到资料库和此歌单')}} · {{current.title}}
      </label>
      <div class="rh-row">
        <input type="search" v-model="term" :placeholder="t('搜索曲名或风格')" :aria-label="t('搜索')" @input="limit=40">
        <button type="button" class="rh-btn text" :disabled="!rows.length" @click="toggle(rows.map(x=>x.id),!allChosen)">{{allChosen?t('取消全选'):t('全选')}}</button>
        <button type="button" class="rh-btn" :aria-pressed="onlyChosen" @click="onlyChosen=!onlyChosen;limit=40">{{t('已选')}} {{selected.size}}</button>
      </div>
      <div class="lv-members">
        <div class="lv-member" v-for="(item,i) in rows.slice(0,limit)" :key="item.id">
          <label class="rh-check">
            <input type="checkbox" :checked="selected.has(item.id)" @change="toggle([item.id],$event.target.checked)">
            <span><LibraryCover :item="item" small/></span>
            <b :title="item.title">{{item.title}}</b>
            <em v-if="item.id===currentId">{{t('当前曲目')}}</em>
          </label>
          <template v-if="onlyChosen&&!term.trim()">
            <button type="button" :disabled="!i" :aria-label="t('上移')+' · '+item.title" @click="move(i,-1)">
              <Icon name="chevron" :size="14"/>
            </button>
            <button type="button" :disabled="i===ordered.length-1" :aria-label="t('下移')+' · '+item.title" @click="move(i,1)">
              <Icon name="chevron" :size="14"/>
            </button>
          </template>
        </div>
        <p v-if="!rows.length">{{items.length?t('没有匹配的曲目'):t('歌单建好后可直接导入 MIDI。')}}</p>
        <button v-if="rows.length>limit" type="button" class="rh-btn" @click="limit+=80">{{t('显示更多')}} · {{rows.length-limit}}</button>
      </div>
      <p v-if="changes.removed.length">{{t('将从此歌单移除')}} {{changes.removed.length}} {{t('首，资料库与其他歌单保留。')}}</p>
      <p v-else>{{t('与音乐资料库的歌单同步，只列出可演奏的 MIDI。')}}</p>
      <div class="rh-row">
        <button type="button" class="rh-btn text" :disabled="busy" @click="emit('close')">{{t('取消')}}</button>
        <button type="submit" class="rh-btn primary rh-push" :disabled="busy||!name.trim()||!!playlist&&!list"><Icon name="check" :size="14"/>{{t('保存')}}</button>
      </div>
    </form>
  </RhythmDialog>
</template>
<style scoped>
.lv-pl,.lv-members{display:grid;grid-template-columns:minmax(0,1fr);gap:var(--sp-3);}
.lv-pl{--corner-shape:round;}
.lv-pl .rh-btn{border-radius:var(--r-pill);}
.lv-pl .rh-btn.primary{background:linear-gradient(110deg,var(--lib-lemon),var(--lib-ember) 65%,var(--lib-coral));color:var(--lib-tobacco);min-width:8em;font-weight:700;}
.lv-pl input[type=text]{font-size:var(--fs-lg);font-weight:660;padding:var(--sp-3);}
.lv-pl input[type=search]{flex:1;min-width:100px;}
.lv-members{max-height:40vh;overflow:auto;scrollbar-width:thin;gap:var(--sp-1);
  background:linear-gradient(155deg,var(--lib-ink),var(--lib-mid) 65%,var(--lib-plum));border-radius:var(--r-md);padding:var(--sp-2);}
.lv-members p{color:var(--lib-parchment);padding:var(--sp-4);text-align:center;}
.lv-member,.lv-member .rh-check{display:flex;align-items:center;min-width:0;gap:var(--sp-2);}
.lv-member{padding-inline:8px;border-radius:var(--r-pill);color:var(--lib-cream);}
.lv-member .rh-check{flex:1;padding-block:4px;}
.lv-member b{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.lv-member input{accent-color:var(--lib-honey);}
.lv-member em{flex:none;color:var(--lib-lemon);font-style:normal;font-size:var(--fs-xs);}
.lv-member button{display:grid;place-items:center;background:transparent;border:0;border-radius:50%;padding:7px;color:var(--lib-cream);}
.lv-member button:not(:disabled):hover{background:var(--lib-violet);}
.lv-member button:first-of-type svg{transform:rotate(180deg);}
.lv-member:hover,.lv-member:has(input:checked){background:color-mix(in srgb,var(--lib-lilac) 14%,transparent);}
.lv-member span{flex:none;position:relative;width:34px;height:34px;border:1px solid var(--lib-parchment);border-radius:50%;overflow:hidden;}
</style>
