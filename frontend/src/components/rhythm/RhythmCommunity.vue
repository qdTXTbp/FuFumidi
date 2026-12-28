<script setup>
import { ref, computed, shallowRef, onMounted, onBeforeUnmount, watch } from 'vue';
import Icon from '../Icon.vue';
import LibraryCover from './LibraryCover.vue';
import { useCommunityShelf, kindName, shelfState, cacheChoices } from './useCommunityShelf.js';
import { useTrackShelf } from './useTrackShelf.js';
import { isLevel, KINDS, signature } from '../../core/rhythm/submission.js';
import { LEVELS,clock } from '../../core/rhythm/score.js';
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
import LevelPicker from './LevelPicker.vue';
const r=rhythm();
const bridge=window.fuBridge?.rhythm;
const vault=shallowRef(new Set()),starter=shallowRef(null),remote=shallowRef([]);
const blocks=shallowRef(new Map());
const busy=ref(''),host=ref(''),note=ref(''),warn=ref(false),amount=ref(0),total=ref(0);
const library=ref('installed'),q=ref(''),kind=ref(''),mode=ref(''),withMedia=ref(false);
const match=ref(null),media=ref(null),removeItem=shallowRef(null),align=shallowRef(null),shift=ref(0);
const waiting=shallowRef(null),available=shallowRef(new Set());
const level=ref(''),keys=ref(0),length=ref(''),favorites=ref(false),show=ref(36),trimAll=ref(false);
const {sleeve}=useTrackShelf(r);
const {saved,cached,receipts,quota,usage,pinnedPlan,preferences,platform,repo,valid,open,
  pin,pinnedByUser,source,trim,install,check,stateOf}=useCommunityShelf(r,{
    operate,info,object,guard,api:bridge,begin:bytes=>{total.value=bytes;}
  });
function unique(rows){
  return [...new Map(rows.filter(Boolean).map(row=>[signature(row),row])).values()];
}
const rows=computed(()=>library.value==='installed'?unique([...r.packs,...saved.value]):
  unique([starter.value?.row,...remote.value,...r.communityRows]));
const filtered=computed(()=>rows.value.filter(row=>{
  const chart=row.chart||row;
  if(r.communityMusic&&(!isLevel(row.kind)||chart.musicKey!==r.communityMusic))return false;
  if(favorites.value&&!pinnedByUser(row))return false;
  if(keys.value&&(!isLevel(row.kind)||(chart.lanes||row.lanes||4)!==keys.value))return false;
  if(length.value&&(!row.duration||length.value!==(row.duration<120000?'short':row.duration<300000?'medium':'long')))return false;
  if(level.value&&(row.level||'custom')!==level.value)return false;
  return (!q.value||[chart.title,chart.author,row.credit,row.description].join(' ').toLowerCase().includes(q.value.trim().toLowerCase()))&&
    (!kind.value||row.kind===kind.value)&&(!mode.value||chart.mode===mode.value);
}));
const visible=computed(()=>filtered.value.slice(0,show.value));
const anyFilter=computed(()=>q.value||mode.value||kind.value||length.value||keys.value||level.value||favorites.value||r.communityMusic);
function reset(){q.value=mode.value=kind.value=length.value=level.value=r.communityMusic='';keys.value=0;favorites.value=false;}
watch([q,keys,level,kind,mode,length,favorites,library],()=>{show.value=36;});
const useLabel=row=>row.kind==='midi'?t('去演奏'):row.kind==='theme'?t('预览主题'):
  row.kind==='sfx'?(r.personalSfx?.hash===row.hash?t('恢复默认'):t('使用音色')):t('用于当前曲目');
const entryArt=row=>sleeve((row.chart||row).musicKey||row.hash,row.chart?.scene||({theme:'glass',sfx:'radio',midi:'sail',background:'storm'})[row.kind]||'tide');
const owns=row=>isLevel(row.kind)?!!installed(row):cached.value.has(signature(row));
const statusTitle=row=>row.level&&row.level!=='custom'?label(row.level):t('自定义');
watch(kind,v=>{
  if(v&&!isLevel(v)){
    mode.value=level.value='';keys.value=0;
    if(v!=='midi')length.value='';
    r.communityMusic='';
  }
});
function resumeSubmission(row){
  return operate('draft',async()=>{
    const sourceKey=row.sourceKey;
    const source={kind:row.kind,sourceKey};
    if(isLevel(row.kind)){
      const draft=r.drafts.find(d=>d.id===row.id);
      if(!draft||!draft.chart)throw Error('invalidChart');
      const bytes=await findLocalMidi(draft.chart.musicKey);
      if(!bytes)throw Error('needMidi');
      if(!await r.choose(bytes,{chart:draft.chart,sequence:draft.chart.sequence,tab:false,assets:draft.assets}))return;
      Object.assign(source,{chart:draft.chart,id:draft.id,assets:draft.assets||[],credit:draft.credit||''});
    }else if(row.kind==='theme'){
      source.theme=r.themes.find(t=>t.id===row.id&&t.version===row.version);
      if(!source.theme)throw Error('incompatible');
    }else if(row.kind==='midi'&&sourceKey){
      const key=sourceKey.split('-')[0];
      if(key!==r.music?.key){
        if(!/^[a-f0-9]{64}\.\d+$/.test(key))throw Error('needMidi');
        const bytes=await findLocalMidi(key);
        if(!bytes)throw Error('needMidi');
        if(!await r.choose(bytes,{title:row.title,tab:false,sequence:Number(key.split('.')[1])}))return;
      }
    }
    guard();r.publishForm=source;
  });
}
const replacement=computed(()=>{
  if(!align.value||!r.music)return null;
  const {chart,duration}=align.value;
  const max=duration||chart.targets.reduce((n,x)=>Math.max(n,x.end),1);
  const copy=realign(chart,r.music,max,Number(shift.value)||0);
  copy.title=chart.title+' · '+t('本地改编');return copy;
});
function info(s,isError=false){note.value=s;warn.value=isError;}
const packs=computed(()=>new Map(r.packs.map(row=>[row.hash,row])));
function installed(row){return packs.value.get(row.hash);}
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
  catch(e){
    if(!leaving)info(e?.message==='cacheFull'?t('缓存已满，请调高上限或取消部分收藏。'):
      e?.message==='invalidHost'?t('请填写作者仓库名，例如 user/my-music。'):errorText(e),e?.message!=='canceled');
  }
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
  const directory=source();
  const res=await bridge.catalog(directory);guard();
  if(!res?.ok)throw Error(res?.error||'downloadError');
  const entries=res.notice?r.communityRows:res.items||[];
  await save('profile','market',{directory,items:entries,at:Date.now()});
  await save('profile','catalog',{rows:res.levels,host:res.host,at:Date.now()});
  r.communityRows=entries;remote.value=res.levels||[];host.value=res.host;
  if(res.notice)info(t('部分目录不可用，已保留上次成功的数据。'),true);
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
    guard();info(t('已安装到本机'));library.value='installed';reset();
  });
}
function addParts(e){
  const files=Array.from(e.target.files||[]);e.target.value='';
  return local(files,true);
}
async function local(files,partsOnly=false){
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
    }finally{await r.refresh();library.value='installed';reset();}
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
      else if(LIBRARY.length)await r.song(LIBRARY[0],{tab:false});
      else {r.chart=r.base=r.music=r.bytes=null;r.look=null;}
    }
    await r.refresh();info(t('已移除'));
  });
}
function alignPreview(){
  const chart=replacement.value;
  r.launch({chart,options:{mode:chart.mode,entry:'free',level:'9',from:0,to:0,auto:true,loop:false},preview:true});
}
async function init(){
  try{
    await rebuild();await open();
    const prior=await get('profile','catalog');
    if(prior){remote.value=prior.rows||[];host.value=prior.host||'';}
    starter.value=await introduction();
    if(!r.packs.length&&!saved.value.length||r.communityMusic)library.value='browse';
  }catch(e){info(errorText(e),true);}
}
onMounted(async()=>{
  off=bridge?.onProgress?.(item=>{
    if(job===item.hash){amount.value=done+item.received;host.value=item.host;}
  });
  const files=r.pendingLevels;
  r.pendingLevels=null;
  if(files)busy.value='init';
  await init();
  if(files&&!leaving){
    busy.value='';
    if(r.active)await local(files);
  }
});
watch(()=>r.active,x=>{if(!x)abort();});
onBeforeUnmount(()=>{leaving=true;abort();off?.();r.communityMusic='';});
</script>

<template>
  <section class="rh-flow rc-market">
    <header class="rh-hall-intro">
      <div>
        <span class="rh-eyebrow">{{t('曲谱交流')}}</span>
        <h2>{{t('社区关卡')}}</h2>
      </div>
      <div class="rh-row rh-push">
        <input type="file" hidden ref="match" accept=".mid,.midi,.rmi,.kar" @change="supplyMidi">
        <input type="file" multiple hidden ref="media" accept=".fupart" @change="addParts">
        <LevelPicker :disabled="!!busy" @pick="local"/>
        <button class="rh-btn" :aria-pressed="preferences" @click="preferences=!preferences"><Icon name="sliders"/>{{t('来源与缓存')}}</button>
        <button class="rh-btn primary" data-market-publish data-mcp-sensitive :disabled="!!busy" @click="r.publishForm={kind:'midi'}"><Icon name="plus"/>{{t('投稿')}}</button>
      </div>
    </header>
    <div v-if="preferences" class="rh-slate rh-flow cm-options">
      <div class="rh-row">
        <b>{{t('目录来源')}}</b>
        <select v-model="platform" :aria-label="t('目录来源')" :disabled="!!busy">
          <option value="default">{{t('默认目录')}}</option><option value="github">GitHub</option><option value="cnb">CNB</option>
        </select>
        <input v-if="platform!=='default'" type="text" v-model.trim="repo" :disabled="!!busy" :aria-label="t('作者仓库')" placeholder="owner/repo" maxlength="162">
        <button class="rh-btn rh-push" :disabled="!valid||!!busy" @click="library='browse';operate('index',catalog)"><Icon name="refresh"/>{{t('刷新社区目录')}}</button>
      </div>
      <p>{{t('目录来自 GitHub 和 CNB，使用设置中的下载线路。本地导入可同时选择关卡和分卷。')}} {{host}}</p>
      <div class="rh-row">
        <b>{{t('素材缓存')}}</b>
        <span>{{SIZE(usage)}} / </span>
        <select v-model.number="quota" :aria-label="t('缓存上限')" :disabled="!!busy">
          <option v-for="size in cacheChoices" :key="size" :value="size">{{size}} MiB</option>
        </select>
        <button class="rh-btn" @click="trim(false)" :disabled="!!busy">{{t('保存')}}</button>
        <button class="rh-btn text rh-push" :disabled="!!busy||pinnedPlan.size>=usage" @click="trimAll=true">{{t('清理未收藏素材')}} · {{SIZE(usage-pinnedPlan.size)}}</button>
      </div>
      <p>{{t('收藏和当前音色会保留。缓存上限只适用于可重新下载的主题、背景与音色。')}}</p>
    </div>
    <div class="rh-row cm-tabs">
      <div class="rh-seg" v-slide-tabs>
        <button :aria-pressed="library==='browse'" data-market-browse @click="library='browse'">{{t('浏览作品')}}</button>
        <button :aria-pressed="library==='installed'" data-market-local @click="library='installed'">{{t('已安装')}} · {{r.packs.length+saved.length}}</button>
        <button :aria-pressed="library==='receipts'" data-market-receipts data-mcp-sensitive @click="library='receipts'">{{t('我的投稿')}} · {{receipts.length}}</button>
      </div>
      <button class="rh-btn rh-push" :disabled="!!busy||!valid" v-if="!preferences&&library==='browse'" @click="operate('index',catalog)"><Icon name="refresh"/>{{t('刷新社区目录')}}</button>
    </div>
    <div v-if="library!=='receipts'" class="rh-row rh-hall-controls cm-find">
      <input type="search" v-model="q" :placeholder="t('搜索作品或作者')" :aria-label="t('搜索作品或作者')">
      <select v-model="kind" :aria-label="t('关卡类型')">
        <option value="">{{t('全部类型')}}</option><option v-for="v in KINDS" :key="v" :value="v">{{kindName(v)}}</option>
      </select>
      <template v-if="!kind||isLevel(kind)">
        <select v-model="mode" :aria-label="t('玩法')"><option value="">{{t('全部玩法')}}</option><option v-for="m in MODES" :key="m" :value="m">{{label(m)}}</option></select>
        <select v-model.number="keys" :aria-label="t('键数')"><option :value="0">{{t('全部键数')}}</option><option :value="4">4K</option><option :value="6">6K</option></select>
        <select v-model="level" :aria-label="t('难度')"><option value="">{{t('全部难度')}}</option><option v-for="v in LEVELS" :key="v" :value="v">{{label(v)}}</option><option value="custom">{{t('自定义')}}</option></select>
      </template>
      <select v-if="!kind||isLevel(kind)||kind==='midi'" v-model="length" :aria-label="t('时长')">
        <option value="">{{t('全部时长')}}</option><option value="short">&lt; 2 min</option><option value="medium">2–5 min</option><option value="long">≥ 5 min</option>
      </select>
      <label class="rh-check"><input v-model="favorites" type="checkbox">{{t('只看收藏')}}</label>
      <button v-if="anyFilter" class="rh-btn text" @click="reset">{{t('清空筛选')}}</button>
    </div>
    <div v-if="library!=='receipts'" class="rh-row cm-tags">
      <span>{{r.communityMusic?t('当前曲目'):t('全部作品')}} · {{filtered.length}}</span>
      <label v-if="library==='browse'&&(!kind||isLevel(kind))" class="rh-check rh-push"><input type="checkbox" v-model="withMedia">{{t('同时获取可选演出素材')}}</label>
    </div>
    <div v-if="busy" class="rh-row" role="status">
      <span>{{busy==='index'?t('正在刷新'):t('处理中')}} {{total?SIZE(amount)+' / '+SIZE(total):''}}</span>
      <progress v-if="total" :value="amount" :max="total"></progress><progress v-else></progress>
      <button class="rh-btn text rh-push" @click="abort">{{t('取消')}}</button>
    </div>
    <div v-if="note" role="status" :class="warn?'rh-feedback':'rh-hint'">{{note}}</div>
    <template v-if="library==='receipts'">
      <div v-if="!receipts.length" class="rh-slate cm-empty">
        <h3>{{t('还没有投稿')}}</h3>
        <p>{{t('在谱面工坊提交关卡，或从这里发布自己的 MIDI、背景和音效。')}}</p>
        <button class="rh-btn" @click="r.setTab('studio')">{{t('谱面工坊')}}</button>
      </div>
      <article v-for="row in receipts" :key="row.key" class="rh-slate rh-row cm-ticket">
        <div><b>{{row.title||kindName(row.kind)}}</b><p>{{kindName(row.kind)}} · v{{row.version}} · {{new Date(row.at).toLocaleDateString()}}　{{row.repo}}</p></div>
        <span class="rh-push">{{shelfState(stateOf(row))}}</span>
        <button v-if="row.issue&&stateOf(row)!=='listed'" class="rh-btn" :disabled="!!busy" @click="check(row)">{{t('检查状态')}}</button>
        <button v-if="['draft','manual','changes','hosted'].includes(stateOf(row))" class="rh-btn" :disabled="!!busy" @click="resumeSubmission(row)">{{t('继续编辑')}}</button>
      </article>
    </template>
    <div v-else-if="!filtered.length&&!busy" class="rh-slate cm-empty">
      <h3>{{anyFilter?t('没有匹配的作品'):library==='installed'?t('暂未安装作品'):t('目录尚未加载')}}</h3>
      <button v-if="anyFilter" class="rh-btn" @click="reset">{{t('清空筛选')}}</button>
      <button v-else-if="library==='installed'" class="rh-btn" @click="library='browse'">{{t('浏览作品')}}</button>
      <button v-else class="rh-btn" :disabled="!valid" @click="operate('index',catalog)">{{t('刷新社区目录')}}</button>
    </div>
    <div v-else class="cm-grid">
      <article v-for="row in visible" :key="signature(row)" class="rh-slate cm-card">
        <div class="cm-banner">
          <LibraryCover :item="entryArt(row)" wide small/>
          <span>{{row===starter?.row?t('内置示例'):kindName(row.kind)}}</span>
          <button :aria-label="pinnedByUser(row)?t('取消收藏'):t('收藏')" :disabled="!!busy" :aria-pressed="pinnedByUser(row)" @click="pin(row)">{{pinnedByUser(row)?'★':'☆'}}</button>
        </div>
        <div class="cm-card-body">
          <h3 :title="(row.chart||row).title">{{(row.chart||row).title}}</h3>
          <p class="cm-artist">{{(row.chart||row).author}}　·　v{{row.version}} <span v-if="row.license"> · {{row.license}}</span></p>
          <div class="cm-kind">
            <span v-if="isLevel(row.kind)">{{label((row.chart||row).mode)}} · {{(row.chart||row).lanes||4}}K · {{statusTitle(row)}}</span>
            <span v-if="row.duration">{{clock(row.duration)}}</span>
            <span v-if="row.kind==='light'">{{t('需匹配 MIDI')}}</span>
            <span v-else-if="isLevel(row.kind)">{{t('包含 MIDI')}}</span>
            <span v-if="!isLevel(row.kind)">{{SIZE(row.size)}}</span>
          </div>
          <p v-if="(row.chart||row).description||row.credit" class="cm-desc">{{(row.chart||row).description}} {{row.credit}}</p>
          <template v-if="isLevel(row.kind)&&library==='installed'">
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
          </template>
          <template v-else-if="isLevel(row.kind)">
            <p v-if="row!==starter?.row">
              {{t('本次下载')}} {{SIZE(stats(row).required)}} · {{t('可复用')}} {{SIZE(stats(row).reused)}}
              <template v-if="row.parts?.length"> · {{row.parts.length}} {{t('个可选分卷')}}</template>
            </p>
            <div class="rh-row cm-actions">
              <button v-if="!installed(row)||incomplete(row)" class="rh-btn soft" :disabled="!!busy" @click="download(row,withMedia)">
                <Icon name="download" :size="16"/>{{installed(row)?t('补充演出素材'):update(row)?t('安装新版'):t('安装关卡')}}
              </button>
              <button v-if="installed(row)" class="rh-btn" :disabled="!!busy" @click="reset();library='installed'">{{t('已安装')}}</button>
            </div>
          </template>
          <div v-else class="rh-row cm-actions">
            <button v-if="!owns(row)" class="rh-btn" :disabled="!!busy" @click="install(row)"><Icon name="download" :size="16"/>{{t('下载')}}</button>
            <button class="rh-btn soft" :disabled="!!busy||row.kind==='background'&&!r.music" @click="install(row,true)">{{useLabel(row)}}</button>
          </div>
        </div>
      </article>
    </div>
    <button v-if="library!=='receipts'&&filtered.length>visible.length" class="rh-btn cm-more" @click="show+=36">{{t('显示更多')}} · {{filtered.length-visible.length}}</button>
    <RhythmDialog v-if="trimAll&&r.active" :title="t('清理未收藏素材')" @close="trimAll=false">
      <p>{{t('收藏和当前音色会保留。缓存上限只适用于可重新下载的主题、背景与音色。')}}</p>
      <b>{{SIZE(usage-pinnedPlan.size)}}</b>
      <div class="rh-row"><button class="rh-btn" @click="trimAll=false">{{t('取消')}}</button><button class="rh-btn primary rh-push" @click="trimAll=false;trim(true)">{{t('清理')}}</button></div>
    </RhythmDialog>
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

<style scoped>
.rc-market{gap:var(--sp-4);padding-bottom:var(--sp-3);}
.cm-options,.cm-empty,.cm-ticket{padding:var(--sp-4) var(--sp-5);}
.cm-options input[type=text]{max-width:100%;min-width:9em;}
.cm-empty{display:grid;min-height:175px;gap:var(--sp-3);align-content:center;justify-items:center;text-align:center;}
.cm-find>input[type=search]{flex:auto;}
.cm-tags,.cm-ticket>span{color:var(--hall-muted);font-weight:640;}
.cm-tags label{font-size:var(--fs-sm);}
.cm-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,clamp(315px,26cqw,500px)),1fr));gap:var(--sp-4);}
.cm-card{overflow:hidden;display:flex;flex-direction:column;min-width:0;}
.cm-banner{position:relative;min-height:108px;aspect-ratio:3.4;isolation:isolate;overflow:hidden;}
.cm-banner:after{content:'';position:absolute;inset:0;z-index:1;pointer-events:none;background:linear-gradient(transparent 65%,var(--glass-dark));}
.cm-banner>span,.cm-banner>button{position:absolute;top:12px;z-index:2;background:color-mix(in srgb,var(--lib-ink) 76%,transparent);
  color:var(--lib-cream);border:1px solid var(--hall-edge);border-radius:var(--r-pill);}
.cm-banner>span{left:14px;font-size:var(--fs-sm);padding:5px 12px;line-height:1.28;font-weight:630;}
.cm-banner>button{right:14px;width:36px;aspect-ratio:1;display:grid;place-items:center;font:600 21px/1 var(--font-ui);}
.cm-banner>button:is([aria-pressed=true],:hover){color:var(--lib-lemon);border-color:currentColor;}
.cm-card-body{display:flex;flex:1;flex-direction:column;gap:var(--sp-2);padding:var(--sp-4);overflow-wrap:anywhere;}
.cm-card-body>h3{font:650 clamp(18px,1.7cqw,28px)/1.28 var(--font-ui);color:var(--ink);margin:0;}
.cm-kind{display:flex;align-items:center;gap:var(--sp-2);flex-wrap:wrap;color:var(--hall-muted);font-size:var(--fs-sm);}
.cm-kind span{border:1px solid var(--hall-edge);border-radius:var(--r-pill);padding:2px 9px;}
.cm-desc{white-space:pre-line;}
.cm-card-body>.rh-row:last-child,.cm-actions{margin-top:auto;padding-top:var(--sp-2);}
.cm-more{align-self:center;}
.cm-ticket{overflow-wrap:anywhere;}
.cm-tabs .rh-seg{max-width:100%;overflow-x:auto;white-space:nowrap;}
@container (max-width:740px){
  .cm-tabs{gap:var(--sp-2);}
  .cm-grid{grid-template-columns:1fr;}
}
</style>
