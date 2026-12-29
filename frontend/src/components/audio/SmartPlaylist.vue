<script setup>
import {computed,onMounted,reactive,ref} from 'vue';
import {useListening} from '../../stores/listening.js';
import {smartCount,smartRule,smartText} from '../../core/media-library/smart.js';
import {t} from '../../core/i18n.js';
import Icon from '../Icon.vue';

const props=defineProps({list:Object});
const emit=defineEmits(['close']);
const audio=useListening();
const fields=computed(()=>[
  ['artist',t('艺术家')],['album',t('专辑')],['title',t('曲名')],['genre',t('流派')],
  ['tags',t('标签')],['folder',t('文件夹')],['codec',t('编码')],['duration',t('时长（秒）')],
  ['c',t('播放次数')],['favorites',t('我的收藏')],
]);
const orders=computed(()=>[
  ['added',t('添加时间')],['title',t('曲名')],['artist',t('艺术家')],['album',t('专辑')],
  ['duration',t('时长')],['c',t('播放次数')],['last',t('最近播放')],
]);
const dialog=ref(null);
const id=props.list?.id;
const name=ref(props.list?.name||'');
const draft=reactive(smartRule(props.list?.smart)||
  {version:1,field:'artist',compare:'contains',value:'',liked:false,order:'added',direction:'desc'});
const text=computed(()=>smartText.includes(draft.field));
const count=computed(()=>smartCount(draft,audio.library,audio.favs,audio.stats));
const valid=computed(()=>name.value.trim().length&&smartRule(draft)&&!audio.loading&&audio.ready&&!audio.locked);
function reset(){
  draft.value=text.value?'':1;
  draft.compare=text.value?'contains':'min';
  if(draft.field==='favorites')draft.liked=false;
}
function save(){
  if(valid.value&&audio.saveSmart(id,name.value,draft))dialog.value.close();
}
onMounted(()=>dialog.value.showModal());
</script>
<template>
  <Teleport to="body">
    <dialog ref="dialog" class="smart-list" aria-labelledby="smart-heading" @close="emit('close')" @keydown.stop>
      <form @submit.prevent="save">
        <header><Icon name="spark" :size="17"/><strong id="smart-heading">{{id?t('编辑智能歌单'):t('新建智能歌单')}}</strong></header>
        <label>{{t('歌单名称')}}
          <input v-model="name" type="text" autocomplete="off" autofocus required maxlength="120">
        </label>
        <section>
          <select v-model="draft.field" :aria-label="t('匹配字段')" @change="reset">
            <option v-for="[key,label] in fields" :key="key" :value="key">{{label}}</option>
          </select>
          <template v-if="draft.field!=='favorites'">
            <select v-model="draft.compare" :aria-label="t('条件')">
              <template v-if="text">
                <option value="contains">{{t('包含')}}</option><option value="exact">{{t('等于')}}</option>
              </template>
              <template v-else>
                <option value="min">{{t('至少')}}</option><option value="max">{{t('至多')}}</option>
              </template>
            </select>
            <input v-if="text" v-model="draft.value" maxlength="180" type="text" required :aria-label="t('匹配值')">
            <input v-else v-model.number="draft.value" type="number" min="0" step="1" required :aria-label="t('匹配值')">
          </template>
        </section>
        <label v-if="draft.field!=='favorites'" class="like"><input v-model="draft.liked" type="checkbox">{{t('仅限收藏')}}</label>
        <section>
          <span>{{t('排序')}}</span>
          <select v-model="draft.order" :aria-label="t('排序')">
            <option v-for="[key,label] in orders" :key="key" :value="key">{{label}}</option>
          </select>
          <select v-model="draft.direction" :aria-label="t('排序方向')">
            <option value="desc">{{t('降序')}}</option><option value="asc">{{t('升序')}}</option>
          </select>
        </section>
        <footer>
          <small aria-live="polite">{{t('自动更新')}} · {{count}}</small>
          <button class="btn" type="button" @click="dialog.close()">{{t('取消')}}</button>
          <button class="btn primary" type="submit" :disabled="!valid">{{t('保存')}}</button>
        </footer>
      </form>
    </dialog>
  </Teleport>
</template>
<style scoped>
.smart-list{margin:auto;width:min(430px,92vw);max-height:92vh;border:1px solid var(--hairline);border-radius:var(--r-lg);background:var(--canvas);color:var(--ink);font-size:var(--fs-sm);padding:var(--sp-5);box-shadow:var(--shadow-lg)}
.smart-list::backdrop{background:rgb(0 0 0/.4)}
form,label{display:grid;gap:var(--sp-3);min-width:0}
label{gap:var(--sp-1)}
header,footer,section,.like{display:flex;align-items:center;gap:var(--sp-2);min-width:0}
header{font-size:var(--fs-md)}
header :deep(svg){color:var(--accent)}
footer{border-top:1px solid var(--hairline);padding-top:var(--sp-3);flex-wrap:wrap}
section>*{flex:1}
section>span{flex:0 0 auto}
section input{flex:1.4}
select,input:not([type=checkbox]){box-sizing:border-box;min-width:0;border:1px solid var(--hairline);border-radius:var(--r-sm);background:var(--surface-soft);color:inherit;padding:var(--sp-2);font:inherit}
select option{background:var(--canvas);color:var(--ink)}
small{margin-right:auto;color:var(--steel);font-size:var(--fs-xs)}
@media(max-width:420px){section{flex-wrap:wrap}section input{flex:1 0 100%}}
</style>
