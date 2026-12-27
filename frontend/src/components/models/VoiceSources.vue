<script setup>
import { computed, ref, watch } from 'vue';
import Icon from '../Icon.vue';
import { useAppStore } from '../../stores/app';
import { t } from '../../core/i18n.js';
import { indexVoiceSources, validSourceURL, voiceSourcePage } from '../../core/voice_sources.js';

const props=defineProps({rows:{type:Array,default:()=>[]}});
const app=useAppStore(), bridge=window.fuBridge;
const query=ref(''), kind=ref(''), version=ref(''), page=ref(1);
const kinds=computed(()=>({series:t('作品'),voices:t('角色'),indexes:t('索引')}));
const icons={series:'layers',voices:'mic',indexes:'list'};
const catalog=computed(()=>indexVoiceSources(props.rows,kinds.value));
const visible=computed(()=>voiceSourcePage(catalog.value,{
  query:query.value,kind:kind.value,version:version.value,page:page.value,
}));
watch([query,kind,version],()=>{page.value=1;});
watch(()=>catalog.value.versions,options=>{
  if(version.value&&!options.some(opt=>opt.key===version.value))version.value='';
});
async function open(row){
  if(!bridge?.openExternal||!validSourceURL(row.url))return;
  try{
    const result=await bridge.openExternal(row.url);
    if(result===false||result?.ok===false||result?.error)throw Error(result?.error||t('加载失败'));
  }catch(error){app.toast(error?.message||t('加载失败'),'warn');}
}
function reset(){query.value='';kind.value='';version.value='';}
</script>

<template>
  <section class="voice-sources" data-voice-sources :aria-label="t('角色来源')">
    <div class="source-toolbar">
      <div class="title">
        <b>{{t('角色来源')}}</b>
        <small aria-live="polite">{{visible.total}} / {{catalog.items.length}}</small>
      </div>
      <label class="search-box">
        <Icon name="search" :size="15"/>
        <input type="search" v-model="query" data-source-query :placeholder="t('搜索作品、角色或来源')" :aria-label="t('搜索作品、角色或来源')">
      </label>
      <select v-model="kind" data-source-kind :aria-label="t('类型')">
        <option value="">{{t('全部类型')}}</option>
        <option v-for="(label,id) in kinds" :key="id" :value="id">{{label}}</option>
      </select>
      <select v-model="version" data-source-version :aria-label="t('模型版本')">
        <option value="">{{t('全部版本')}}</option>
        <option v-for="item in catalog.versions" :key="item.key" :value="item.key">{{item.label}}</option>
      </select>
      <div v-if="visible.pages>1" class="pages">
        <button class="icon-btn" data-source-prev :aria-label="t('上一页')" :title="t('上一页')"
          :disabled="visible.current===1" @click="page=visible.current-1"><Icon name="back" :size="14"/></button>
        <small>{{visible.current}} / {{visible.pages}}</small>
        <button class="icon-btn" data-source-next :aria-label="t('下一页')" :title="t('下一页')"
          :disabled="visible.current===visible.pages" @click="page=visible.current+1"><Icon name="forward" :size="14"/></button>
      </div>
    </div>
    <div v-if="visible.total" class="sources">
      <article v-for="({row,link},i) in visible.rows" :key="[row.pack,row.url,row.name,i].join('|')" data-source-card>
        <div class="heading">
          <Icon :name="icons[row.kind]||'box'" :size="15"/>
          <strong :title="row.name">{{row.name}}</strong>
          <span v-if="row.version" class="version" :title="row.version">{{row.version}}</span>
        </div>
        <small class="origin">{{[kinds[row.kind],row.lang&&t(row.lang),row.source].filter(Boolean).join(' · ')}}</small>
        <small v-if="row.notice" class="notice">{{t(row.notice)}}</small>
        <div class="actions">
          <small v-if="row.license" :title="t('许可')+' · '+row.license" class="license">{{row.license}}</small>
          <div class="buttons">
            <button v-if="link" class="btn sm ghost" :disabled="!bridge?.openExternal"
              :title="row.url" data-source-open @click="open(row)">{{t('来源页')}}<Icon name="forward" :size="12"/></button>
            <slot :row="row"/>
          </div>
        </div>
      </article>
    </div>
    <div class="empty" v-else>
      <small>{{t('无匹配结果')}}</small>
      <button v-if="query||kind||version" class="btn sm" @click="reset">{{t('清除筛选')}}</button>
    </div>
  </section>
</template>

<style scoped>
.voice-sources {display:grid;grid-template-columns:minmax(0,1fr);gap:var(--sp-2);min-width:0;container:sources / inline-size;color:var(--text);margin:var(--sp-3) 0}
.source-toolbar,.title,.pages,.search-box,.heading,.actions,.buttons,.empty {display:flex;align-items:center;gap:var(--sp-2);min-width:0}
.source-toolbar,.actions,.buttons {flex-wrap:wrap}
.title {white-space:nowrap;margin-right:var(--sp-1);font-size:var(--fs-md)}
small,.search-box {font-size:var(--fs-sm);color:var(--text2)}
.title small,.pages small {font-family:var(--font-num);font-variant-numeric:tabular-nums}
.search-box,select {background:var(--surface);border:1px solid var(--hairline);border-radius:var(--r-sm);height:34px;padding-inline:var(--sp-2)}
.search-box {flex:1 1 195px}
.search-box:focus-within {border-color:var(--accent)}
.search-box input {width:100%;min-width:0;color:var(--text);font-size:var(--fs-sm);border:0;background:transparent;outline:0;padding:0}
select {max-width:100%;color:var(--text);font-size:var(--fs-sm)}
.pages {gap:var(--sp-1);margin-left:auto}
.sources {display:grid;gap:var(--sp-2);grid-template-columns:repeat(3,minmax(0,1fr))}
article {display:flex;flex-direction:column;gap:var(--sp-1);padding:var(--sp-3);border:1px solid var(--hairline);border-radius:var(--r-md);background:var(--surface);min-width:0}
.heading {color:var(--t-info)}
strong {flex:1;min-width:0;color:var(--text);font-size:var(--fs-md)}
strong,.version {white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.version {max-width:44%;background:var(--surface-soft);font-size:var(--fs-xs);color:var(--text2);padding:2px var(--sp-2);border-radius:var(--r-pill)}
.origin,.notice,.license {overflow-wrap:anywhere}
.notice {color:var(--t-warn)}
.actions {margin-top:auto;padding-top:var(--sp-1)}
.buttons {margin-left:auto;gap:var(--sp-1)}
.empty {padding:var(--sp-3);justify-content:center;background:var(--surface-soft);border-radius:var(--r-sm)}
@container sources (max-width:860px) {
  .sources {grid-template-columns:repeat(2,minmax(0,1fr))}
  .title {width:100%;margin-right:0}
}
@container sources (max-width:565px) {
  .sources {grid-template-columns:minmax(0,1fr)}
  .source-toolbar {display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}
  .search-box {grid-column:1/-1}
  .pages {grid-row:1;grid-column:2}
  .title {min-height:30px}
  select {min-width:0}
  article {padding:var(--sp-2) var(--sp-3)}
}
</style>
