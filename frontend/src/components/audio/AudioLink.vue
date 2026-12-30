<script setup>
import {computed,ref,shallowRef,watch,onBeforeUnmount} from 'vue';
import {useRouter} from 'vue-router';
import Icon from '../Icon.vue';
import SongWindow from '../SongWindow.vue';
import AudioTimeline from './AudioTimeline.vue';
import {usePairDrop} from './pair-drop.js';
import {allowFiles} from './audio-drag.js';
import {useAppStore} from '../../stores/app';
import {useListening} from '../../stores/listening.js';
import {createTimeMap,midiOnsets,suggestAlignment} from '../../core/media-library/alignment.js';
import {purposes,versionOf,versionedChoices,editionNames,recoverablePair} from '../../core/media-library/pairing.js';
import {videoRoute} from '../../core/media-library/audio-video.js';
import {readMidiReference} from '../../core/media-library/linked.js';
import { t } from '../../core/i18n.js';
import { fmtTime } from '../../core/util.js';

const audio=useListening(),app=useAppStore(),router=useRouter();
const emit=defineEmits(['section','stage']);
const midiId=ref(''),data=shallowRef(null),song=shallowRef(null),progress=ref(-1);
const answer=shallowRef(null),loadError=ref(''),midiError=ref(false),pending=ref(false);
const usage=ref([...purposes]),offset=ref(0),pins=ref([]),inputA=ref(0),inputM=ref(0);
const options=computed(()=>({viz:t('可视化'),practice:t('练习'),rhythm:t('音游')}));
const row=computed(()=> audio.byId.get(audio.alignmentId)||audio.selected||audio.library[0]);
// Legacy blob playback has no local-audio stream ID. Leave existing links
// intact, but do not offer new rhythm mappings or launch a stream-only tool.
const legacyHint=computed(()=>t('旧版音频可用于可视化和练习。要玩音游或导出联动视频，请在音频曲库重新添加原文件并关联 MIDI。'));
const defaultUsage=source=>purposes.filter(k=>k!=='rhythm'||!source?.legacy);
const at=computed(()=>row.value && app.currentId===row.value.id?app.curSec:-1);
const midiIndex=computed(()=>new Map(app.midiSongs.map(m=>[m.id,m])));
const midi=computed(()=>midiIndex.value.get(midiId.value));
const existing=computed(()=>audio.links.filter(p=>p.audioId===row.value?.id));
const saved=computed(()=>existing.value.find(p=>p.midiId===midiId.value));
const recovery=computed(()=>recoverablePair(existing.value,row.value,midi.value,midiIndex.value));
const changed=computed(()=>!!saved.value && (saved.value.audioVersion!==versionOf(row.value)||saved.value.midiVersion!==versionOf(midi.value)));
const duration=computed(()=>data.value?.duration||row.value?.duration||(at.value>=0?app.totalSec:0));
const map=computed(()=>{
  if(!song.value || !duration.value || !Number.isFinite(offset.value))return null;
  try{return createTimeMap({offsetSec:offset.value/1000,anchors:pins.value,audioDuration:duration.value,midiDuration:song.value.totalSec});}
  catch{return null;}
});
const edited=computed(()=>{
  const linked=saved.value;
  if(!linked)return false;
  return Math.round((linked.offsetSec||0)*100000)/100!==offset.value ||
    purposes.some(k=>linked.purposes.includes(k)!==usage.value.includes(k)) ||
    !Array.isArray(linked.anchors) || linked.anchors.length!==pins.value.length ||
    pins.value.some(({audioSec,midiSec},i)=>linked.anchors[i]?.audioSec!==audioSec||linked.anchors[i]?.midiSec!==midiSec);
});
const warning=computed(()=>song.value&&duration.value&&Math.abs(song.value.totalSec-duration.value)>Math.max(1,duration.value*.03));
const picked=ref(new Set()),batch=ref(false),midiQuery=ref(''),sourceQuery=ref('');
const names=computed(()=>editionNames(app.midiSongs,audio.origins));
const matches=computed(()=>versionedChoices(audio.suggestions,audio.byId,midiIndex.value));
const selected=computed(()=>matches.value.filter(p=>picked.value.has(p.id)));
const replacing=computed(()=>midi.value?purposes.filter(k=>usage.value.includes(k)&&
  existing.value.some(p=>p.midiId!==midiId.value&&p.purposes.includes(k))):[]);
const filters=(list,q,id)=>{
  const key=q.trim().toLocaleLowerCase();
  const rows=key?list.filter(r=>(r.title||r.name||r.displayName||'').toLocaleLowerCase().includes(key)):list;
  const items=rows.slice(0,240),current=list.find(x=>x.id===id);
  if(current&&!items.includes(current))items.unshift(current);
  return items;
};
const audioItems=computed(()=>filters(audio.library,sourceQuery.value,row.value?.id));
const midiItems=computed(()=>filters(app.midiSongs,midiQuery.value,midiId.value));
function selectAudio(id){audio.alignmentId=id;audio.prefs.selected=id;audio.savePrefs();}
const pairOver=ref(false);
function pairDragOver(e){
  pairOver.value=allowFiles(e,()=>{pairOver.value=false;});
}
const {offer,importMidi,pairBusy,reset:resetPair}=usePairDrop((source,id)=>{
  if(source.id===row.value?.id&&id!==midiId.value)pickMidi(id);
});
function dropMidi(event){
  pairOver.value=false;
  const files=event.dataTransfer?.files;
  if(files?.length===1)return importMidi(row.value,files[0]);
  app.toast(t('请拖入一份 MIDI 文件（不超过 64 MB）'),'warn');
}
function signedOffset(record){
  const ms=Number((record.offsetSec*1000).toFixed(2));
  return (ms>0?'+':'')+ms+' ms';
}
const timelineVersion=ref(0);
let pendingSeek=null;
onBeforeUnmount(()=>{pendingSeek=null;});
function pickMidi(id){
  timelineVersion.value++;
  pendingSeek=null;
  midiId.value=id;
  const p=existing.value.find(l=>l.midiId===id);
  if(p)audio.alignmentFocus={audioId:p.audioId,midiId:id};
  pins.value=Array.isArray(p?.anchors)?p.anchors.filter(a=>Number.isFinite(a?.audioSec)&&Number.isFinite(a?.midiSec)).map(a=>({...a})):[];
  offset.value=p?Math.round((p.offsetSec||0)*100000)/100:0;
  usage.value=p?[...p.purposes]:defaultUsage(row.value);answer.value=null;
  inputM.value=inputA.value=0;
}
function point(k,s) {
  const time=Number(Math.max(0,s).toFixed(4));
  if(k==='midi')inputM.value=time;else inputA.value=time;
}
function addPin() {
  if(!Number.isFinite(inputA.value)||!Number.isFinite(inputM.value))return;
  const pin={audioSec:inputA.value,midiSec:inputM.value};
  const updated=[...pins.value,pin].sort((a,b)=>a.audioSec-b.audioSec);
  try {
    createTimeMap({offsetSec:offset.value/1000,anchors:updated,audioDuration:duration.value,midiDuration:song.value.totalSec});
    pins.value=updated;
  }catch {app.toast(t('锚点必须按两条时间线递增'),'warn');}
}
let scan=0;
function halt(){
  scan++;
  if(progress.value>=0)void window.fuBridge?.localAudio?.cancel('analysis');
  progress.value=-1;
}
onBeforeUnmount(halt);
async function analyze(){
  halt();
  const seq=scan,source=row.value;
  data.value=answer.value=null;loadError.value='';
  if(!source||source.legacy)return;
  progress.value=0;
  const api=window.fuBridge?.localAudio;
  const off=api?.onAnalysis(({id,percent})=>{if(seq===scan&&id===source.id)progress.value=percent;});
  try{
    const result=await api?.analyze(source.id);
    if(seq!==scan)return;
    if(result?.error || !result){loadError.value=result?.error||'AUDIO_RELOCATE';return;}
    data.value=result;
  }catch{if(seq===scan)loadError.value='AUDIO_RELOCATE';}
  finally{off?.();if(seq===scan)progress.value=-1;}
}
watch([()=>row.value?.id,()=>row.value?.path,()=>versionOf(row.value)],()=>{
  resetPair();pairOver.value=false;
  const request=audio.pendingMidi;
  audio.pendingMidi=null;
  const dropped=request?.audioId===row.value?.id&&midiIndex.value.has(request?.midiId)?request.midiId:'';
  const candidate=matches.value.find(p=>p.audioId===row.value?.id&&!p.ambiguous);
  const focus=audio.alignmentFocus;
  const remembered=focus?.audioId===row.value?.id&&existing.value.find(p=>p.midiId===focus?.midiId);
  pickMidi(dropped||remembered?.midiId||existing.value.find(p=>p.purposes.includes('viz'))?.midiId||existing.value[0]?.midiId||candidate?.midiId||'');
  if(row.value?.duration>600){halt();data.value=null;loadError.value='';}
  else void analyze();
},{immediate:true});
watch([midi,()=>versionOf(midi.value),()=>midi.value?.meta?.path],async([item],_,clean)=>{
  let active=true;clean(()=>{active=false;});
  song.value=null;midiError.value=false;
  if(!item)return;
  try{
    const decoded=await readMidiReference(item);
    if(active)song.value=decoded;
  }catch{if(active)midiError.value=true;}
},{immediate:true});
async function suggest(){
  if(!data.value)await analyze();
  if(!data.value||!song.value)return;
  answer.value=suggestAlignment(data.value.onsets,midiOnsets(song.value));
}
function apply(){
  if(!answer.value?.reliable)return;
  pins.value=answer.value.anchors.map(a=>({...a}));
  offset.value=Number((1000*answer.value.offsetSec).toFixed(2));
  answer.value=null;
}
async function seek(value){
  if(!row.value || !Number.isFinite(value))return;
  const id=row.value.id;
  // A decoder can still be opening during repeated clicks or keyboard seeks.
  // Keep the most recent target and never seek a different selection on return.
  if(pendingSeek?.id===id){pendingSeek.value=value;return;}
  if(app.currentId===id){app.seekSec(value);return;}
  const request={id,value};
  pendingSeek=request;
  try{
    await audio.play(id,[row.value]);
    if(pendingSeek===request&&app.currentId===id&&row.value?.id===id)app.seekSec(request.value);
  }finally{if(pendingSeek===request)pendingSeek=null;}
}
function audition(){
  if(at.value>=0)return app.togglePlay();
  return audio.play(row.value.id,[row.value]);
}
async function confirm(){
  if(!map.value||!usage.value.length)return;
  const p={audioId:row.value.id,midiId:midiId.value,offsetSec:offset.value/1000,anchors:pins.value,usage:usage.value,
    audioVersion:versionOf(row.value),midiVersion:versionOf(midi.value),audioDuration:duration.value,midiDuration:song.value.totalSec};
  if(audio.confirmLinks([p])){
    audio.alignmentFocus={audioId:p.audioId,midiId:p.midiId};
    app.toast(t('已保存联动'),'ok');
  }
}
async function restore(){
  const previous=recovery.value,id=midiId.value;
  if(!previous||!song.value||audio.locked||pending.value||loadError.value)return;
  pending.value=true;
  try{
    const msg=[names.value.get(id),signedOffset(previous),previous.purposes.map(k=>options.value[k]).join(' / ')].join(' · ');
    if(!await app.confirmDialog({title:t('恢复原有对齐'),msg}))return;
    if(recovery.value!==previous||midiId.value!==id||!song.value||loadError.value||audio.locked)return;
    if(audio.restoreLink(previous,previous.audioId,id)){
      pickMidi(id);app.toast(t('已保存联动'),'ok');
    }
  }finally{pending.value=false;}
}
async function unlink(p){
  if(await app.confirmDialog({title:t('解除关联'),msg:t('保留原音频和 MIDI')})){
    if(!existing.value.includes(p)||audio.locked)return;
    if(audio.unlink(p)&&p.midiId===midiId.value)pickMidi(existing.value[0]?.midiId||'');
  }
}
async function confirmMany(){
  const rows=selected.value;
  if(!rows.length||pending.value||audio.locked)return;
  if(new Set(rows.map(p=>p.audioId)).size!==rows.length){
    app.toast(t('批量配对时每首音频只选一份 MIDI'),'warn');return;
  }
  pending.value=true;
  try{
    const hasLegacy=rows.some(p=>audio.byId.get(p.audioId)?.legacy);
    const msg=hasLegacy?t('按零偏移关联。旧版音频仅用于可视化和练习，其他音频还可用于音游。'):t('按零偏移关联到可视化、练习和音游');
    if(!await app.confirmDialog({title:t('确认批量配对')+' · '+rows.length,msg}))return;
    if(selected.value.length!==rows.length||rows.some((r,i)=>selected.value[i].id!==r.id)){
      app.toast(t('候选已更改，请重新确认'),'warn');return;
    }
    if(audio.confirmLinks(rows.map(p=>({...p,source:'sibling',usage:defaultUsage(audio.byId.get(p.audioId))})))){
      selectAudio(rows[0].audioId);pickMidi(rows[0].midiId);picked.value.clear();batch.value=false;
      app.toast(t('已保存联动'),'ok');
    }
  }finally{pending.value=false;}
}
async function open(purpose){
  const pair=saved.value;
  if(!pair?.purposes.includes(purpose)||changed.value||edited.value||!map.value)return;
  if(purpose==='rhythm'){
    if(row.value.legacy)return app.toast(legacyHint.value,'warn');
    return router.push({path:'/rhythm',query:{audio:pair.audioId}});
  }
  if(at.value<0)await audio.play(pair.audioId,[row.value]);
  if(at.value<0||saved.value!==pair||changed.value||edited.value)return;
  emit('stage',purpose);
}
</script>
<template>
  <section class="pairing">
    <header>
      <h2>{{t('MIDI 联动')}}</h2>
      <button class="btn" :aria-pressed="batch" @click="batch=!batch"><Icon name="layers" :size="15"/>{{ t('批量配对') }} · {{matches.length}}</button>
    </header>
    <div v-if="!row" class="empty">
      <button class="btn primary" @click="emit('section','library')">{{t('添加本地音乐')}}</button>
    </div>
    <template v-else-if="batch">
      <div class="line">
        <button class="btn" @click="picked=new Set(matches.filter(p=>!p.ambiguous).map(p=>p.id))">{{t('选择唯一匹配')}}</button>
        <button class="btn" @click="picked.clear()">{{t('清空')}}</button>
        <button class="btn primary" :disabled="!selected.length||pending||audio.locked" @click="confirmMany">{{ t('确认批量配对') }} · {{selected.length}}</button>
      </div>
      <p v-if="!matches.length">{{t('暂无同目录同名候选')}}</p>
      <SongWindow v-else class="choices" :items="matches" :row-height="48" v-slot="{item:p,index,style}">
        <label :data-song-index="index" :style="style">
          <input type="checkbox" v-model="picked" :value="p.id">
          <span :title="audio.byId.get(p.audioId)?.path">{{audio.byId.get(p.audioId)?.displayName}}</span>
          <Icon name="merge" :size="15"/><b :title="names.get(p.midiId)">{{names.get(p.midiId)}}</b>
          <small>{{fmtTime(midiIndex.get(p.midiId)?.meta?.dur||0)}}</small>
          <small v-if="p.ambiguous">{{ t('多项候选') }}</small>
        </label>
      </SongWindow>
    </template>
    <template v-else>
      <div class="sources" data-pair-target :class="{'pair-over':pairOver}" :title="t('拖入 MIDI 预览配对')"
        @fufu-pair-midi.stop="offer(row,$event.detail?.midiId)" @dragover="pairDragOver"
        @dragleave="$event.currentTarget.contains($event.relatedTarget)||(pairOver=false)"
        @drop.stop.prevent="dropMidi">
        <label><b>{{t('音频')}}</b>
          <input v-if="audio.library.length>100" v-model="sourceQuery" :placeholder="t('搜索音频')">
          <select :value="row.id" @change="selectAudio($event.target.value)">
            <option v-for="r of audioItems" :key="r.id" :value="r.id">{{ r.title||r.displayName }} · {{ fmtTime(r.duration||0) }}</option>
          </select>
        </label>
        <label><b>MIDI</b>
          <input v-if="app.midiSongs.length>100" v-model="midiQuery" :placeholder="t('搜索曲目')">
          <select data-pair-midi :value="midiId" @change="pickMidi($event.target.value)">
            <option value="">{{t('选择 MIDI')}}</option>
            <option v-if="midiId&&!midi" disabled :value="midiId">{{t('MIDI 不可用')}}</option>
            <option v-for="m of midiItems" :key="m.id" :value="m.id">{{names.get(m.id)}} · {{fmtTime(m.meta?.dur||0)}}</option>
          </select>
        </label>
        <button class="btn" data-pair-open :disabled="pairBusy" @click="importMidi(row)"><Icon name="folder" :size="15"/>{{pairOver?t('拖入 MIDI 预览配对'):t('导入 MIDI')}}</button>
      </div>
      <div v-if="row.legacy" class="line legacy">
        <span>{{legacyHint}}</span>
        <button type="button" class="btn" :disabled="audio.locked||audio.loading||!audio.ready||pending"
          @click="audio.selectList('all');audio.ingest()"><Icon name="plus" :size="15"/>{{t('添加文件')}}</button>
      </div>
      <div v-if="existing.length" class="pairs">
        <div v-for="p of existing" :key="p.midiId" class="saved" :class="{selected:p.midiId===midiId}">
          <button @click="pickMidi(p.midiId)">{{names.get(p.midiId)||t('MIDI 不可用')}} · v{{p.version}} · {{signedOffset(p)}} · {{p.purposes.map(k=>options[k]).join(' / ')||t('未分配用途')}}</button>
          <button :title="t('解除关联')" :aria-label="t('解除关联')" @click="unlink(p)"><Icon name="close" :size="12"/></button>
        </div>
      </div>
      <div class="line" v-if="recovery">
        <button class="btn" data-pair-restore :disabled="!song||audio.locked||pending||!!loadError" @click="restore">{{t('恢复原有对齐')}}</button>
        <span>{{signedOffset(recovery)}} · {{recovery.purposes.map(k=>options[k]).join(' / ')}}</span>
      </div>
      <small v-if="replacing.length">{{t('确认后切换版本')}} · {{replacing.map(k=>options[k]).join(' / ')}}</small>
      <div class="line">
        <button class="btn" :disabled="audio.decoding" @click="audition"><Icon :name="at>=0&&app.playing?'pause':'play'" :size="14"/>{{ at>=0&&app.playing?t('暂停'):t('试听') }}</button>
        <span>{{fmtTime(Math.max(0,at))}} / {{fmtTime(duration||0)}}</span>
        <span class="grow"></span>
        <template v-if="progress>=0"><span>{{progress}}%</span><button class="btn" @click="halt">{{t('取消')}}</button></template>
        <template v-else-if="loadError">
          <span>{{t('无法读取音频')}}</span><button class="btn" @click="audio.locate(row.id)">{{t('重新定位')}}</button>
          <button class="btn" @click="analyze">{{t('重试')}}</button>
        </template>
        <button v-else-if="!data&&!row.legacy" class="btn" @click="analyze">{{t('分析波形')}}</button>
        <span v-if="midiError||changed||midiId&&!midi">{{t('MIDI 已更改，请重新选择')}}</span>
        <span v-else-if="warning">{{t('时长不一致')}}</span>
        <button v-if="!row.legacy" class="btn" :disabled="!song||progress>=0" @click="suggest"><Icon name="spark" :size="15"/>{{t('起音对齐建议')}}</button>
      </div>
      <div v-if="answer" class="line result" role="status">
        <template v-if="answer.reliable">
          <b>{{ t('匹配起音') }} · {{answer.matched}}</b>
          <span>{{(answer.offsetSec*1000).toFixed(1)}} ms</span>
          <span>{{ t('锚点') }} · {{answer.anchors.length}}</span>
          <button class="btn" @click="apply">{{ t('应用建议') }}</button>
        </template>
        <span v-else>{{t('无法可靠对齐，请手动设置锚点')}}</span>
        <button class="btn" @click="answer=null">{{ t('关闭') }}</button>
      </div>
      <AudioTimeline :key="timelineVersion" :analysis="data" :at="at" :duration="duration" :map="map" :song="song" :audio="inputA" :midi="inputM" @point="point" @seek="seek"/>
      <div class="line">
        <label>{{t('全局偏移')}} <input v-model.number="offset" data-pair-offset type="number" step="1"> ms</label>
        <button v-for="n in [-10,10]" :key="n" class="btn" @click="offset=Number(offset||0)+n">{{n>0?'+':''}}{{n}}</button>
        <span class="grow"></span>
        <button class="btn" @click="offset=0;pins=[]">{{ t('重置') }}</button>
      </div>
      <div class="line">
        <label>{{t('音频')}} <input v-model.number="inputA" type="number" min="0" :max="duration" step=".001"> s</label>
        <button class="btn" :disabled="at<0" @click="point('audio',at)">{{t('当前位置')}}</button>
        <label>MIDI <input v-model.number="inputM" type="number" min="0" :max="song?.totalSec" step=".001"> s</label>
        <button class="btn" :disabled="!song" @click="addPin"><Icon name="plus" :size="14"/>{{t('添加锚点')}}</button>
        <button class="btn" :disabled="!song" @click="seek(Math.max(0,inputA-1))">{{ t('试听此处') }}</button>
      </div>
      <div v-if="pins.length" class="pairs">
        <div v-for="(pin,i) of pins" :key="i" class="saved">
          <button @click="inputA=pin.audioSec;inputM=pin.midiSec;seek(pin.audioSec)">{{pin.audioSec.toFixed(3)}} ↔ {{pin.midiSec.toFixed(3)}}</button>
          <button :aria-label="t('删除锚点')" @click="pins.splice(i,1)"><Icon name="close" :size="12"/></button>
        </div>
      </div>
      <footer class="line">
        <label v-for="k of purposes" :key="k" :title="row.legacy&&k==='rhythm'?legacyHint:undefined">
          <input type="checkbox" v-model="usage" :value="k" :disabled="row.legacy&&k==='rhythm'">{{options[k]}}
        </label>
        <span v-if="song&&!map">{{t('请检查偏移和锚点')}}</span>
        <button class="btn primary" data-pair-confirm :disabled="!map||!usage.length||audio.locked||!!loadError" @click="confirm">{{ t('确认关联') }}</button>
        <span class="grow"></span>
        <span v-if="edited">{{t('确认后生效')}}</span>
        <template v-else-if="saved&&!changed&&midi&&map&&!midiError&&!loadError">
          <button v-if="saved.purposes.includes('viz')" data-pair-video type="button" class="btn" :disabled="row.legacy" :title="row.legacy?legacyHint:undefined" @click="router.push(videoRoute(row,true))">
            <Icon name="video" :size="15"/>{{t('导出联动视频')}}
          </button>
          <button v-for="k of saved.purposes" :key="k" class="btn" :disabled="row.legacy&&k==='rhythm'"
            :title="row.legacy&&k==='rhythm'?legacyHint:undefined" @click="open(k)"><Icon :name="k==='rhythm'?'rhythm':k==='viz'?'viz':'score'" :size="15"/>{{options[k]}}</button>
        </template>
      </footer>
    </template>
  </section>
</template>
<style scoped>
.pairing{flex:1;min-height:0;overflow:auto;padding:var(--sp-4) var(--page-pad-x);color:var(--ink);font-size:var(--fs-sm);font-variant-numeric:tabular-nums;container-type:inline-size}
.line,header,.saved,.pairs,label,.sources{display:flex;align-items:center;gap:var(--sp-2)}
header{justify-content:space-between;gap:var(--sp-3);margin-bottom:var(--sp-4)}
h2{margin:0;font-size:var(--fs-xl)}
.line,.pairs,.sources{flex-wrap:wrap;margin-block:var(--sp-3)}
.legacy span{flex:1 1 260px;line-height:1.55}
.grow{flex:1}
.sources label{flex:1;min-width:180px}
.sources select,.sources input{width:100%;min-width:0;flex:2}
.sources input{flex:1}
select,input:not([type=checkbox]){border:1px solid var(--hairline);padding:var(--sp-2);border-radius:var(--r-sm);color:var(--ink);font:inherit;background:var(--surface)}
input[type=number]{width:104px}
input{accent-color:var(--accent)}
label,.line span,small{color:var(--steel)}
label{white-space:nowrap}
.result{padding:var(--sp-2) var(--sp-3);border-radius:var(--r-sm);background:var(--accent-dim)}
.pairs{max-height:125px;overflow:auto;gap:var(--sp-1)}
.sources.pair-over{outline:2px dashed var(--accent);outline-offset:4px;border-radius:var(--r-sm)}
.saved{gap:0;border-radius:var(--r-sm);max-width:100%;overflow:hidden;background:var(--surface-soft)}
.saved.selected{background:var(--accent-dim);color:var(--accent)}
.saved button{background:transparent;border:0;color:inherit;font:inherit;display:inline-block;min-width:26px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding:var(--sp-2);cursor:pointer}
.saved button:hover{color:var(--accent)}
footer{position:sticky;bottom:calc(-1 * var(--sp-4));background:var(--canvas);padding-block:var(--sp-3);border-top:1px solid var(--hairline);z-index:1}
.choices{max-height:60vh;overflow:auto}
.choices label{height:48px;box-sizing:border-box;border-bottom:1px solid var(--hairline);cursor:pointer}
.choices label :is(b,span){flex:1;min-width:0;text-overflow:ellipsis;overflow:hidden}
.choices label:hover{background:var(--surface-soft)}
.empty{display:grid;place-items:center;min-height:230px}
@container(max-width:690px){.sources{display:grid;grid-template-columns:1fr}.sources label{min-width:0}.sources b{width:42px}footer{position:relative;bottom:auto}}
</style>
