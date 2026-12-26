<script setup>
import {computed,ref,watch} from 'vue';
import {useCreationStore} from '../../stores/creation.js';
import {useAppStore} from '../../stores/app';
import {readAsset,fileName} from '../../core/creation/repository.js';
import {labels} from '../../core/creation/labels.js';
import {fmtSize} from '../../core/util.js';
import {t} from '../../core/i18n.js';
import Icon from '../Icon.vue';
const c=useCreationStore(),app=useAppStore(),names=computed(labels);
const target=ref(''),input=ref(),query=ref(''),rename=ref(''),result=ref('');
const assets=computed(()=>c.project.assets.filter(a=>[a.name,a.kind,a.sha256,a.path].join(' ').toLowerCase().includes(query.value.trim().toLowerCase())));
const index=computed(()=>new Map(c.project.assets.map(a=>[a.id,a])));
const info=a=>[a.kind==='midi'?'MIDI':names.value[a.kind]||a.kind,a.size?fmtSize(a.size):'',a.embedded?t('已内嵌'):t('外部引用')].filter(Boolean).join(' · ');
watch(()=>c.project.name,value=>{rename.value=value;},{immediate:true});
async function choose(e){
  const file=e.target.files[0];e.target.value='';
  if(!file)return;
  if(target.value)return c.relink(target.value,file);
  if(file.size>256*1024**2){c.error='tooLarge';return;}
  try{
    const bytes=await file.arrayBuffer();
    const kind=/\.(wav|mp3|ogg|flac|opus|m4a|aac|aiff?)$/i.test(file.name)?'audio':/\.(mp4|mov|webm|mkv)$/i.test(file.name)?'video':
      /\.(mid|midi)$/i.test(file.name)?'midi':/\.(pdf|png|jpe?g|webp|xml|mxl|musicxml)$/i.test(file.name)?'score':'input';
    await c.attach([{name:file.name,bytes,kind,path:window.fuBridge.pathForFile?.(file)||''}]);
  }catch(e){c.error=e.message;}
}
async function verify(){
  const ids=await c.checkAssets();
  if(ids)result.value=ids.length?t('缺少或校验不符')+' · '+ids.length:t('素材校验通过');
}
async function save(a){
  try{
    const data=await readAsset(a);
    const saved=await window.fuBridge.saveBinary({name:fileName(a.name),data,saveCopy:true});
    if(!saved.canceled&&!saved.ok)c.error=saved.error||'projectStorage';
  }catch(e){c.error=e.message;}
}
async function drop(){
  const ok=await app.confirmDialog({title:t('删除本地工程'),msg:c.project.name+'\n'+t('将删除该工程的所有快照和未被其他工程引用的素材副本。原始文件保留。此操作无法撤销。'),okText:t('删除工程')});
  if(ok)await c.drop();
}
</script>
<template>
  <section class="cd-panel">
    <h3>{{t('素材关系')}}<small>{{c.project.assets.length}}</small></h3>
    <div class="cd-row"><input v-model="rename" maxlength="100" :aria-label="t('工程名称')"><button :disabled="!rename.trim()||c.busy" @click="c.update({name:rename.trim()})">{{t('重命名')}}</button></div>
    <input type="file" hidden ref="input" @change="choose" data-asset-input>
    <div class="cd-row cd-wrap">
      <button @click="target='';input.click()"><Icon name="plus" :size="13"/>{{t('添加素材')}}</button>
      <button data-check-assets @click="verify" :disabled="c.busy">{{t('检查素材')}}</button>
      <button data-project-backup class="cd-primary" @click="c.savePack" :disabled="c.busy">{{t('备份工程')}}</button>
    </div>
    <p v-if="result" role="status">{{result}}</p>
    <p>{{t('备份会包含各版本及内嵌素材。外部引用需在迁移后重新定位。')}}</p>
    <input type="search" :placeholder="t('搜索名称、路径或哈希')" v-model="query">
    <article class="cd-box" v-for="a in assets" :key="a.id" :data-asset="a.kind">
      <small v-for="id in a.parents" :key="id" class="cd-ellipsis" :title="index.get(id)?.name">↳ {{index.get(id)?.name}}</small>
      <b class="file">{{a.name}}</b>
      <small>{{info(a)}} <template v-if="a.version"> · v{{c.project.versions.findIndex(v=>v.id===a.version)+1}}</template></small>
      <small v-if="a.sha256" :title="a.sha256" class="cd-ellipsis">SHA-256 · {{a.sha256}}</small>
      <small v-if="a.path" class="cd-ellipsis" :title="a.path">{{a.path}}</small>
      <strong v-if="c.missing.includes(a.id)" class="cd-error">{{t('缺少或校验不符')}}</strong>
      <div class="cd-row cd-wrap">
        <button @click="target=a.id;input.click()">{{t('重新定位')}}</button>
        <button v-if="a.embedded" @click="save(a)">{{t('导出副本')}}</button>
        <button v-if="a.kind==='audio'&&c.audio?.id!==a.id" @click="c.edit(d=>({...d,source:{...d.source,sourceId:a.id}}),t('切换原声'),'source')">{{t('设为原声')}}</button>
      </div>
    </article>
    <button class="cd-error" @click="drop" :disabled="c.busy"><Icon name="trash" :size="14"/>{{t('删除本地工程')}}</button>
  </section>
</template>
<style scoped>.file{overflow-wrap:anywhere}</style>
