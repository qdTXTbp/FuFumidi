<script setup>
import {computed,watch,shallowRef,ref,onBeforeUnmount} from 'vue';
import {useCreationStore} from '../../stores/creation.js';
import {readVersion} from '../../core/creation/repository.js';
import {clock} from '../../core/creation/document.js';
import {diffDocs,restorePhrase,metrics} from '../../core/creation/review.js';
import {seconds,labels} from '../../core/creation/labels.js';
import {t} from '../../core/i18n.js';
import Icon from '../Icon.vue';
const c=useCreationStore(),names=computed(labels);
const emit=defineEmits(['play','stop','seek']);
const old=shallowRef(null),selected=ref(''),name=ref(''),limit=ref(true),pg=ref(0);
const time=computed(()=>clock(c.doc));
const previous=computed(()=>c.project.versions.find(v=>v.id===selected.value));
const changes=computed(()=>old.value?diffDocs(old.value,c.doc,{track:c.track,region:limit.value?c.region:null}):[]);
const stats=computed(()=>['add','delete','change','cc','event'].map(k=>[k,changes.value.filter(x=>x.type===k).length]));
const agreement=computed(()=>old.value?metrics(old.value,c.doc,limit.value?c.region:null):null);
let generation=0;
function summary(v){
  const stamp=new Date(v.at);
  return v.name+' · '+stamp.toLocaleDateString()+' '+stamp.toLocaleTimeString();
}
function display(d){
  if(d.fields?.length)return d.fields.map(k=>(names.value[k]||k)+' '+(d.old[k]??'–')+' → '+(d.current[k]??'–')).join(' · ');
  const show=e=>typeof e==='string'?e:e?.name??e?.midi??e?.cv??e?.val??e?.program??e?.us??e?.num??'–';
  return show(d.old)+' → '+show(d.current);
}
watch(()=>c.project.head,()=>{
  selected.value=c.version.parent||c.project.versions.at(-1)?.id||'';
},{immediate:true});
watch(selected,async id=>{
  const request=++generation;
  old.value=null;c.preview=null;
  if(!id)return;
  try{
    const doc=await readVersion(c.project,id);
    if(request===generation)old.value=doc;
  }catch(e){c.error=e.message;}
},{immediate:true});
watch(changes,()=>{pg.value=0;});
onBeforeUnmount(()=>{generation++;c.preview=null;});
async function snapshot(){
  if(!name.value.trim())return;
  if(await c.edit(c.doc,name.value,'snapshot'))name.value='';
}
function audition(past){
  c.preview=past?{doc:old.value,title:previous.value.name}:null;
  emit('play',c.region.from);
}
async function restore(partial){
  const doc=partial?restorePhrase(c.doc,old.value,c.region,c.track):old.value;
  await c.edit(doc,(partial?t('恢复选段'):t('恢复整版'))+' · '+previous.value.name,'restore',{from:selected.value});
}
</script>
<template>
  <section class="cd-panel">
    <h3>{{t('版本对照')}}<small>{{c.project.versions.length}} {{t('个版本')}}</small></h3>
    <form class="cd-row" @submit.prevent="snapshot"><input v-model="name" data-named-version :placeholder="t('快照名称')" maxlength="80"><button class="cd-primary" :disabled="!name.trim()||c.busy">{{t('保存快照')}}</button></form>
    <small>{{t('当前版本')}} · {{summary(c.version)}}</small>
    <p v-if="c.version.report?.model">{{c.version.report.model}} · {{c.version.report.elapsed}} ms <template v-if="c.version.report.agreement">· {{t('与当前版本一致度')}} {{(c.version.report.agreement.f1*100).toFixed(1)}}%</template></p>
    <label class="cd-col">{{t('对照版本')}}
      <select v-model="selected" data-diff-version>
        <option v-for="(v,i) in c.project.versions" :key="v.id" :value="v.id">v{{i+1}} · {{summary(v)}}</option>
      </select>
    </label>
    <template v-if="old">
      <div class="cd-row">
        <button class="cd-flex" :class="{active:c.preview}" @click="audition(true)"><Icon name="play" :size="13"/>A · {{t('对照')}}</button>
        <button class="cd-flex" :class="{active:!c.preview}" @click="audition(false)"><Icon name="play" :size="13"/>B · {{t('当前')}}</button>
      </div>
      <label class="cd-row"><input type="checkbox" v-model="limit">{{t('只比较选段')}}</label>
      <div class="cd-box">
        <div class="cd-row cd-wrap">
          <small v-for="[key,num] in stats" :key="key">{{names[key]}} <b>{{num}}</b></small>
        </div>
        <small>{{t('全声部起音一致度')}} · F1 {{(agreement.f1*100).toFixed(1)}}%</small>
        <small>{{t('平均收音偏差')}} · {{agreement.releaseMs?.toFixed(1)??'–'}} ms</small>
      </div>
      <div class="cd-row cd-wrap">
        <button :disabled="c.busy||c.project.head===selected" data-restore-part @click="restore(true)">{{t('恢复选段')}}</button>
        <button :disabled="c.busy||c.project.head===selected" data-restore-all @click="restore(false)">{{t('恢复整版')}}</button>
      </div>
      <p>{{t('恢复选段保留锁定的音符。恢复整版会另存版本，原有快照仍可访问。')}}</p>
      <div class="cd-row"><b>{{t('差异')}} · {{changes.length}}</b>
        <button class="cd-push" :disabled="!pg" @click="pg--" :aria-label="t('上一页')"><Icon name="prev" :size="14"/></button>
        <button :disabled="(pg+1)*24>=changes.length" @click="pg++" :aria-label="t('下一页')"><Icon name="next" :size="14"/></button>
      </div>
      <div class="cd-list">
        <button v-for="(d,i) in changes.slice(24*pg,24*pg+24)" :key="i" class="change" @click="emit('seek',time.sec(d.tick))">
          <b>{{names[d.type]}} · {{seconds(time.sec(d.tick))}}</b><small>{{display(d)}}</small>
        </button>
      </div>
    </template>
  </section>
</template>
<style scoped>
.change{flex-direction:column;align-items:flex-start;overflow-wrap:anywhere}
</style>
