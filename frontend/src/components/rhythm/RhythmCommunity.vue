<script setup>
import { ref, computed, shallowRef, onMounted, onBeforeUnmount, watch } from 'vue';
import Icon from '../Icon.vue';
import RhythmDialog from './RhythmDialog.vue';
import { t } from '../../core/i18n.js';
import { rhythm, readFile } from './useRhythm.js';
import { label, SIZE, errorText } from '../../core/rhythm/labels.js';
import { get, save, assetKeys, removePack, storeSong } from '../../core/rhythm/archive.js';
import { LIMIT, PART, checkChart } from '../../core/rhythm/package.js';
import { attachParts, estimateTransfer, importParts, installLevel, introduction, partIndex } from '../../core/rhythm/community.js';
import { findLocalMidi } from '../../core/rhythm/match.js';
import { decodeScore, digest, MODES } from '../../core/rhythm/score.js';
import { LIBRARY } from '../../core/rhythm/repertoire.js';
import { realign } from '../../core/rhythm/edit.js';
import { chartIssues } from '../../core/rhythm/chart.js';
const r=rhythm();
const bridge=window.fuBridge?.rhythm;
const vault=shallowRef(new Set()),starter=shallowRef(null),remote=shallowRef([]);
const blocks=shallowRef(new Map());
const busy=ref(''),host=ref(''),note=ref(''),warn=ref(false),amount=ref(0),total=ref(0);
const library=ref('installed'),q=ref(''),kind=ref(''),mode=ref(''),withMedia=ref(false);
const picker=ref(null),match=ref(null),media=ref(null),removeItem=shallowRef(null),align=shallowRef(null),shift=ref(0);
const waiting=shallowRef(null),available=shallowRef(new Set());
const rows=computed(()=>library.value==='installed'?r.packs:
  [starter.value?.row,...remote.value.filter(x=>x.hash!==starter.value?.row.hash)].filter(Boolean));
const filtered=computed(()=>rows.value.filter(row=>{
  const chart=row.chart||row;
  return (!q.value||[chart.title,chart.author].join(' ').toLowerCase().includes(q.value.toLowerCase()))&&
    (!kind.value||row.kind===kind.value)&&(!mode.value||chart.mode===mode.value);
}));
const replacement=computed(()=>{
  if(!align.value||!r.music)return null;
  const {chart,duration}=align.value;
  const max=duration||chart.targets.reduce((n,x)=>Math.max(n,x.end),1);
  const copy=realign(chart,r.music,max,Number(shift.value)||0);
  copy.title=chart.title+' · '+t('本地改编');return copy;
});
function info(s,isError=false){note.value=s;warn.value=isError;}
function installed(row){return r.packs.find(x=>x.hash===row.hash);}
function stats(row){return estimateTransfer(row,vault.value,!!installed(row),withMedia.value,blocks.value);}
function missing(row){return row.assets.filter(x=>!vault.value.has(x.hash));}
function incomplete(row){const rec=installed(row);return rec&&withMedia.value&&missing(rec).length>0;}
function update(row){return r.packs.some(x=>x.id===row.id&&x.version<row.version)&&!installed(row);}
let canceled=false,job='',done=0,off,leaving=false;
async function rebuild(){
  vault.value=new Set(await assetKeys());
  blocks.value=partIndex(r.packs,vault.value);
  const keys=new Set();
  for(const row of r.packs){
    if(row.kind!=='light'||await findLocalMidi(row.chart.musicKey))keys.add(row.hash);
  }
  available.value=keys;
}
async function operate(key,task){
  if(busy.value)return;
  canceled=false;done=amount.value=total.value=0;
  busy.value=key;info('');
  try{await task();}
  catch(e){info(errorText(e),e?.message!=='canceled');}
  finally{
    busy.value=job='';
    if(!leaving)try{await rebuild();}catch(e){info(errorText(e),true);}
  }
}
function abort(){
  if(!busy.value)return;
  canceled=true;
  if(job)bridge?.cancel(job).catch(()=>undefined);
}
function guard(){if(canceled||leaving)throw Error('canceled');}
async function catalog(){
  if(!bridge)throw Error('downloadError');
  job='index';
  const res=await bridge.catalog();guard();
  if(!res?.ok)throw Error(res?.error||'downloadError');
  remote.value=res.levels;host.value=res.host;
  await save('profile','catalog',{rows:res.levels,host:res.host,at:Date.now()});
}
async function object(hash){
  if(!bridge)throw Error('downloadError');
  guard();job=hash;
  let reply=await bridge.object(hash);guard();
  if(!reply?.ok&&reply?.error==='unknownObject'){
    await catalog();guard();job=hash;reply=await bridge.object(hash);
  }
  guard();
  if(!reply?.ok)throw Error(reply?.error||'downloadError');
  host.value=reply.host;return new Uint8Array(reply.data);
}
async function more(row){
  await attachParts(row,part=>object(part.hash),{canceled:()=>canceled||leaving,
    index:blocks.value,progress:part=>{done+=part.size;amount.value=done;}});
}
async function download(row,extras){
  await operate(row.hash,async()=>{
    total.value=estimateTransfer(row,vault.value,!!installed(row),extras,blocks.value).required;
    let rec=installed(row);
    if(!rec){
      const bytes=row===starter.value?.row?starter.value.body:await object(row.hash);
      guard();
      const {saved}=await installLevel(bytes,row);
      rec=saved;done=amount.value=bytes.length;
      await r.refresh();
    }
    if(extras)await more(rec);
    guard();info(t('已安装到本机'));library.value='installed';q.value='';
  });
}
async function local(e,partsOnly=false){
  const files=Array.from(e.target.files||[]);e.target.value='';
  if(!files.length)return;
  await operate('local',async()=>{
    const chunks=new Map(),levels=[];
    for(const f of files){
      if(/\.fulevel$/i.test(f.name)&&!partsOnly)levels.push(f);
      else if(/\.fupart$/i.test(f.name))chunks.set(await digest(await readFile(f,PART)),()=>readFile(f,PART));
    }
    if(partsOnly?!chunks.size:!levels.length)throw Error('invalid');
    let needs=false,missingAssets=0;
    try{
      for(const f of partsOnly?[null]:levels){
        guard();
        const result=partsOnly?{saved:waiting.value}:await installLevel(await readFile(f,LIMIT));
        needs=needs||result.missing;
        if(chunks.size)missingAssets+=await importParts(result.saved,chunks,{index:blocks.value,canceled:()=>canceled||leaving});
      }
      if(missingAssets)info(t('已保留匹配的分卷，仍缺少部分演出素材。'),true);
      else info(needs?label('needMidi'):t('已安装到本机'),needs);
    }finally{await r.refresh();library.value='installed';q.value=kind.value=mode.value='';}
  });
}
async function supplyMidi(e){
  const f=e.target.files?.[0];e.target.value='';if(!f)return;
  await operate('midi',async()=>{
    const item=waiting.value,bytes=await readFile(f);
    const music=await decodeScore(bytes,{title:f.name,sequence:item.chart.sequence,manualBpm:item.chart.manualBpm});
    if(music.key!==item.chart.musicKey)throw Error('mismatch');
    checkChart(item.chart,music);
    await storeSong(music,bytes);await r.refresh();info(t('原曲已匹配'));
  });
}
function remove(){
  const rec=removeItem.value;removeItem.value=null;
  operate('remove',async()=>{
    await removePack(rec.key);
    if(r.packKey===rec.key){
      r.fixed=null;r.assets=[];r.packKey='';
      if(r.local.some(x=>x.key===rec.chart.musicKey)){r.customAuto=false;await r.build();}
      else await r.song(LIBRARY[0],{tab:false});
    }
    await r.refresh();info(t('已移除'));
  });
}
function alignPreview(){
  const chart=replacement.value;
  r.launch({chart,options:{mode:chart.mode,entry:'free',level:'hard',from:0,to:0,auto:true,loop:false},preview:true});
}
async function init(){
  try{
    await rebuild();
    const prior=await get('profile','catalog');
    if(prior)remote.value=prior.rows;
    starter.value=await introduction();
    if(!r.packs.length)library.value='browse';
  }catch(e){info(errorText(e),true);}
}
onMounted(()=>{
  off=bridge?.onProgress?.(item=>{
    if(job===item.hash){amount.value=done+item.received;host.value=item.host;}
  });
  init();
});
watch(()=>r.active,x=>{if(!x)abort();});
onBeforeUnmount(()=>{leaving=true;abort();off?.();});
</script>

<template>
  <section class="rh-flow">
    <div class="rh-row">
      <div class="rh-seg" v-slide-tabs>
        <button :aria-pressed="library==='installed'" @click="library='installed'">{{t('已安装')}} · {{r.packs.length}}</button>
        <button :aria-pressed="library==='browse'" @click="library='browse'">{{t('浏览关卡')}}</button>
      </div>
      <input type="file" multiple hidden ref="picker" accept=".fulevel,.fupart" @change="local($event)">
      <input type="file" hidden ref="match" accept=".mid,.midi,.rmi,.kar" @change="supplyMidi">
      <input type="file" multiple hidden ref="media" accept=".fupart" @change="local($event,true)">
      <button class="rh-btn rh-push" :disabled="!!busy" @click="picker.click()"><Icon name="import"/>{{t('导入关卡')}}</button>
      <button class="rh-btn soft" :disabled="!!busy" @click="library='browse';operate('index',catalog)"><Icon name="refresh"/>{{t('刷新社区目录')}}</button>
    </div>
    <p>{{t('目录来自 GitHub 和 CNB，使用设置中的下载线路。本地导入可同时选择关卡和分卷。')}} {{host}}</p>
    <div class="rh-row">
      <input type="search" v-model="q" :placeholder="t('搜索关卡或作者')" :aria-label="t('搜索关卡或作者')">
      <select v-model="kind" :aria-label="t('关卡类型')">
        <option value="">{{t('全部类型')}}</option><option v-for="v in ['light','standard','deluxe']" :key="v" :value="v">{{label(v)}}</option>
      </select>
      <select v-model="mode" :aria-label="t('玩法')"><option value="">{{t('全部玩法')}}</option><option v-for="m in MODES" :key="m" :value="m">{{label(m)}}</option></select>
      <label v-if="library==='browse'" class="rh-check"><input type="checkbox" v-model="withMedia">{{t('同时获取可选演出素材')}}</label>
    </div>
    <div v-if="busy" class="rh-row">
      <span class="rh-hint">{{busy==='index'?t('正在刷新'):t('处理中')}} {{total?SIZE(amount)+' / '+SIZE(total):''}}</span>
      <progress v-if="total" :value="amount" :max="total"></progress><progress v-else></progress>
      <button class="rh-btn text rh-push" @click="abort">{{t('取消')}}</button>
    </div>
    <div v-if="note" role="status" :class="warn?'rh-feedback':'rh-hint'">{{note}}</div>
    <div v-if="!filtered.length&&!busy" class="rh-empty">{{t('没有匹配的关卡')}}</div>
    <div v-if="library==='browse'" class="rh-pack-grid">
      <article class="rh-box rh-flow" v-for="row in filtered" :key="row.hash">
        <div class="rh-row">
          <span class="rh-eyebrow">{{row===starter?.row?t('内置示例'):label(row.mode)}} · {{label(row.kind)}}</span>
          <span class="rh-mono rh-push">v{{row.version}}</span>
        </div>
        <h3>{{row.title}}</h3>
        <small>{{row.author}} · {{label(row.mode)}}</small>
        <p>{{row.description}}</p>
        <div class="rh-hint">{{row.kind==='light'?t('需匹配 MIDI'):t('包含 MIDI')}} · {{row.devices?.length?t('专属谱')+' '+row.devices.map(label).join(' / '):t('按设备适配')}}</div>
        <div class="rh-hint" v-if="row!==starter?.row">
          {{t('本次下载')}} {{SIZE(stats(row).required)}} · {{t('可复用')}} {{SIZE(stats(row).reused)}}
          <template v-if="row.parts.length"> · {{row.parts.length}} {{t('个可选分卷')}}</template>
        </div>
        <button class="rh-btn soft" :disabled="!!busy||!!installed(row)&&!incomplete(row)" @click="download(row,withMedia)">
          <Icon name="download" :size="16"/>{{installed(row)?incomplete(row)?t('补充演出素材'):t('已安装'):update(row)?t('安装新版'):t('安装关卡')}}
        </button>
      </article>
    </div>
    <div v-else class="rh-flow">
      <article class="rh-box rh-flow" v-for="row in filtered" :key="row.key">
        <div class="rh-row">
          <b>{{row.chart.title}}</b><span class="rh-mono">v{{row.version}}</span>
          <span>{{label(row.chart.mode)}} · {{label(row.kind)}}</span>
          <span class="rh-push rh-hint">{{row.chart.author}}</span>
        </div>
        <p>{{row.chart.description}} {{row.credit}}</p>
        <div v-if="missing(row).length" class="rh-row">
          <span class="rh-hint">{{t('缺少可选素材，将使用内置舞台。')}} {{missing(row).length}} / {{row.assets.length}}</span>
          <button class="rh-btn" :disabled="!!busy" @click="waiting=row;media.click()">{{t('导入分卷')}}</button>
          <button v-if="remote.some(x=>x.hash===row.hash)" :disabled="!!busy" class="rh-btn" @click="download(remote.find(x=>x.hash===row.hash),true)">{{t('补充演出素材')}}</button>
        </div>
        <div class="rh-row">
          <template v-if="available.has(row.hash)">
            <button class="rh-btn primary" :disabled="!!busy" @click="r.openItem(row,{entry:'free'})"><Icon name="play"/>{{t('去演奏')}}</button>
            <button class="rh-btn" :disabled="!!busy" @click="r.openItem(row,{entry:'ranked'})">{{t('竞技挑战')}}</button>
            <button class="rh-btn text" :disabled="!!busy" @click="r.openItem(row).then(m=>m&&r.draft())">{{t('复制到工坊')}}</button>
          </template>
          <button v-else class="rh-btn soft" :disabled="!!busy" @click="waiting=row;match.click()">{{t('选择匹配的 MIDI')}}</button>
          <button class="rh-btn text" v-if="r.music&&row.chart.musicKey!==r.music.key" @click="shift=0;align=row">{{t('对齐当前曲目')}}</button>
          <button class="rh-btn icon text rh-push" :disabled="!!busy" :title="t('移除')" @click="removeItem=row"><Icon name="trash"/></button>
        </div>
      </article>
    </div>
    <RhythmDialog v-if="removeItem&&r.active" :title="t('移除关卡')" @close="removeItem=null">
      <b>{{removeItem.chart.title}}</b><p>{{t('移除此版本与不再使用的素材。个人草稿、导入的 MIDI 和成绩会保留。')}}</p>
      <div class="rh-row"><button class="rh-btn" @click="removeItem=null">{{t('取消')}}</button><button class="rh-btn primary rh-push" @click="remove">{{t('移除')}}</button></div>
    </RhythmDialog>
    <RhythmDialog v-if="align&&r.active&&!r.run" :title="t('对齐当前曲目')" @close="align=null">
      <p>{{align.chart.title}} → {{r.music.title}}</p>
      <p>{{t('按时长缩放并重新匹配原音，移除额外伴奏。确认后另存为个人草稿。')}}</p>
      <label>{{t('整体偏移')}} <input type="number" class="rh-num" v-model.number="shift" step="10"> ms</label>
      <p>{{t('已匹配原音')}} {{replacement.targets.filter(x=>x.refs.length).length}} / {{replacement.targets.length}}</p>
      <p v-if="chartIssues(replacement,r.music).length" class="rh-feedback">{{chartIssues(replacement,r.music).map(label).join(' · ')}}</p>
      <div class="rh-row">
        <button class="rh-btn" :disabled="!!chartIssues(replacement,r.music).length" @click="alignPreview">{{t('演示')}}</button>
        <button class="rh-btn primary rh-push" @click="r.draft('adapt',replacement)">{{t('另存为个人草稿')}}</button>
      </div>
    </RhythmDialog>
  </section>
</template>
