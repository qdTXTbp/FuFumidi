<script setup>
import { computed, ref, watch, nextTick } from 'vue';
import Icon from '../Icon.vue';
import LibraryScene from './LibraryScene.vue';
import { libraryInk } from '../../core/rhythm/library-art.js';
import { recentSongs } from '../../core/rhythm/library.js';
import LibraryCover from './LibraryCover.vue';
import RecitalGallery from './RecitalGallery.vue';
import RecitalSwatch from './RecitalSwatch.vue';
import { THEMES, preset } from '../../core/rhythm/theme.js';
import RhythmDialog from './RhythmDialog.vue';
import RhythmEar from './RhythmEar.vue';
import RhythmDevices from './RhythmDevices.vue';
import { rhythm } from './useRhythm.js';
import { t } from '../../core/i18n.js';
import { usePlaylistStore } from '../../stores/playlist';
import { MODES, DEVICES, LEVELS, RULES, SOUNDS, clock, barAt, noteName } from '../../core/rhythm/score.js';
import { LIBRARY } from '../../core/rhythm/repertoire.js';
import { label, MODE_ICONS } from '../../core/rhythm/labels.js';
import { saveFile } from '../../core/rhythm/package.js';
import { keyName, SIX_PAD_TEXT, PAD_TEXT } from '../../core/rhythm/input.js';
import { forgetSong } from '../../core/rhythm/archive.js';
const r=rhythm(),o=r.o,playlists=usePlaylistStore();
const advanced=ref(false), drawer=ref(null), uploads=ref(0);
async function openDrawer(){
  if(r.official)section.value='built';
  else if(r.local.some(row=>row.key===r.music?.key&&row.libraryId))section.value='player';
  else if(!r.fixed)section.value='local';
  advanced.value=true;
  await nextTick();
  if(drawer.value&&!drawer.value.open)drawer.value.showModal();
}
function closeDrawer(){
  if(drawer.value?.open)drawer.value.close();
  advanced.value=false;
}
watch(()=>[r.run,r.result,r.active],()=>{if(r.run||r.result||!r.active)closeDrawer();});
function launch(){
  if(o.device==='midi'&&!r.midiId)deviceDialog.value=true;
  else r.launch();
}
const file=ref(null),deviceDialog=ref(false),query=ref(''),section=ref(r.official||r.fixed?'built':'local');
const removing=ref(null),hands=ref(false),favs=ref(false),tempo=ref(0);
const origin=computed(()=>r.isAuto()?t('智能制谱'):t('作者谱面'));
const choosing=ref(false),candidate=ref(null),scope=ref('song'),applying=ref(false);
const cover=computed(()=>THEMES[r.official?.i]||preset());
const jacket=computed(()=>({
  '--sleeve':cover.value.base,'--foil':cover.value.keys[0].color,
  '--stripe':cover.value.fade,'--thread':cover.value.keys[5].color
}));
function showGallery(){
  candidate.value=r.look?.theme||preset();
  choosing.value=true;
}
async function applyTheme(){
  if(applying.value||!candidate.value||!r.music||!r.hasTheme(candidate.value.source))return;
  applying.value=true;
  try{
    await r.applyLook(candidate.value,r.look?.background,r.look?.blob,scope.value);
    choosing.value=false;
  }finally{applying.value=false;}
}
const headline=computed(()=>r.fixed?.title||r.official?.title||r.music?.title);
const matches=computed(()=>new Set([...r.packs.filter(x=>x.chart.musicKey===r.music?.key),...r.communityRows.filter(x=>x.musicKey===r.music?.key&&x.lanes)].map(x=>x.hash)).size);
const act=computed(()=>r.chart?.targets.find(x=>x.at>=o.from&&!x.route));
const measures=computed(()=>r.music?.bars.length||1);
const first=computed(()=>r.music?barAt(r.music,o.from).i+1:1);
const last=computed(()=>o.to?barAt(r.music,o.to-1).i+1:measures.value);
const canPractice=computed(()=>o.entry==='free');
const ear=ref(false),recent=ref(false),importing=ref(''),batchErrors=ref([]),sort=ref('order');
const idOf=row=>row.id||row.key;
const marked=row=>r.favorites.includes(idOf(row))||(section.value==='player'&&playlists.favoriteIds.has(row.id));
function favorite(row){
  if(section.value==='player'){
    playlists.setFavorites([row.id],!marked(row));
    r.favorites=r.favorites.filter(id=>id!==row.id);
  }else r.favorites=marked(row)?r.favorites.filter(id=>id!==idOf(row)):[...r.favorites,idOf(row)];
}
const lastPlayed=computed(()=>{
  const times=recentSongs(r.records);
  for(const item of r.local){
    if(times.has(item.key))for(const id of item.libraryIds||[])times.set(id,times.get(item.key));
  }
  return times;
});
const heat=computed(()=>{
  if(!r.chart||!r.music)return [];
  const bins=Array.from({length:Math.min(144,r.music.bars.length*4)},()=>[0,0]);
  for(const n of r.chart.targets){
    const j=Math.min(bins.length-1,Math.floor(n.at*bins.length/r.music.length));
    bins[j][Number(n.lane>=r.keys.length/2)]++;
  }
  const max=Math.max(1,...bins.flat());
  return bins.map(row=>row.map(x=>Math.round(100*Math.sqrt(x/max))));
});
function seekBar(e){
  const rect=e.currentTarget.getBoundingClientRect();
  const at=Math.max(0,(e.clientX-rect.left)/rect.width*r.music.length);
  const i=barAt(r.music,at).i;
  r.speedSection(i,Math.min(i+3,r.music.bars.length-1));
}
function recommend(){
  Object.assign(o,{strategy:'smart',level:'6',rawNotes:false,adaptive:false,track:-1,speed:1,arrange:'off',hand:'',duet:'',challenge:'',expand:true,dynamic:false});
  r.speedSection(0,r.music.bars.length-1);
}
const drawerLimit=ref(60);
watch([section,query,favs,sort,recent],()=>{drawerLimit.value=60;});
const songList=computed(()=>{
  const term=query.value.trim().toLowerCase();
  const source=section.value==='built'?LIBRARY:section.value==='local'?r.local:
    r.app.songs.filter(x=>x.kind!=='audio');
  const times=lastPlayed.value;
  return source.filter(x=>(!recent.value||times.has(idOf(x)))&&(!favs.value||marked(x)||section.value==='player'&&playlists.favoriteIds.has(x.id))&&
    [x.name,x.title,x.style,x.artist,x.style&&t(x.style)].some(s=>s&&s.toLowerCase().includes(term))).sort((a,b)=>sort.value==='name'?
      (a.title||a.name||'').localeCompare(b.title||b.name||''):sort.value==='size'?(b.count||b.bpm||0)-(a.count||a.bpm||0):
        sort.value==='recent'?(times.get(idOf(b))||0)-(times.get(idOf(a))||0):0);
});
const modeTips={
  fall:'在音符抵达亮线时按下对应键，长音保持到尾端。',
  perform:'接手旋律，跟着音名弹奏。可只看节奏，也能单独考查音高。',
  conduct:'跟随指挥棒给出起拍、重音与收拍，让不同声部依次进入。',
  story:'先听节奏，再回应乐句。上一段的表现会改变接下来的路线。'
};
const soundTips={
  follow:'乐曲完整播放，按键只决定成绩。',live:'目标音交给你，漏弹时伴奏继续。',
  wait:'音乐会停在目标音，等你按对再继续。',assist:'漏音时轻声补奏，补奏不算命中。'
};
const ruleTips={rhythm:'按轨道跟拍，音高自动校正。',dual:'分别评估节奏和音高，错音保留节奏分。',strict:'音高和时机都正确才算命中。'};
const entryTips={free:'可选段、变速或循环练习',ranked:'固定路线 · 按相同规则排名'};
const hotkey=computed(()=>{
  if(o.device==='midi')return o.mode==='perform'&&o.rule!=='rhythm'?t('实际音高'):r.keys.length===6?'C D E F♯ G♯ A♯':'C D E F';
  if(o.device==='pad')return (r.keys.length===6?SIX_PAD_TEXT:PAD_TEXT).slice(0,r.keys.length).join(' ');
  if(o.device==='keyboard')return o.mode==='perform'&&o.rule!=='rhythm'?'Z … M / Q … I':r.keys.map(keyName).join(' ');
  return t('点击对应轨道');
});
watch(()=>r.music,()=>{tempo.value=r.music?.manualBpm||0;if(r.official)section.value='built';else if(section.value==='built')section.value='local';},{immediate:true});
function itemClick(row){
  if(section.value==='built')r.song(row);
  else if(section.value==='local')r.localSong(row);
  else r.fromPlayer(row);
}
async function chooseFile(e){
  const files=Array.from(e.target.files||[]);e.target.value='';
  if(!files.length||importing.value)return;
  section.value='local';query.value='';favs.value=recent.value=false;
  batchErrors.value=[];
  let imported=false;
  try{
    for(const [i,item] of files.entries()){
      if(!r.active)break;
      importing.value=(i+1)+' / '+files.length;
      if(await r.uploaded(item))imported=true;
      if(r.error)batchErrors.value.push(item.name+' · '+r.error);
      if(r.pending)break;
    }
  }finally{
    importing.value='';
    if(imported)uploads.value++;
  }
}
async function erase(){
  const item=removing.value;removing.value=null;
  await forgetSong(item.key);
  r.local=r.local.filter(x=>x.key!==item.key);
  if(r.music?.key===item.key&&!r.fixed&&LIBRARY.length)await r.song(LIBRARY[0]);
}
function segment(key,val){
  const i=key==='a'?Math.max(1,Math.min(+val||1,measures.value)):first.value;
  const j=key==='b'?Math.min(measures.value,Math.max(1,+val||1)):last.value;
  r.speedSection(Math.min(i,j)-1,Math.max(i,j)-1);
}
</script>
<template>
  <section class="rh-library">
    <LibraryScene :advanced="advanced" :importing="importing" :failures="batchErrors.length" :upload-epoch="uploads"
      @advanced="openDrawer" @import="file.click()" @gallery="showGallery" @play="launch" @devices="deviceDialog=true" @remove="v=>removing=v"/>
    <dialog ref="drawer" class="lv-drawer" :style="libraryInk" :aria-label="t('演奏与练习')" @cancel.prevent="closeDrawer" @close="!drawer?.open&&(advanced=false)" @click.self="closeDrawer">
      <div class="lv-drawer-content">
        <div class="rh-row lv-drawer-title">
          <h2>{{t('演奏与练习')}}</h2>
          <button class="rh-btn text rh-push" :aria-label="t('关闭')" @click="closeDrawer"><Icon name="close" :size="18"/></button>
        </div>
        <div v-if="advanced&&r.error" class="rh-feedback" role="alert">
          <span>{{r.error}}</span>
          <button class="rh-btn text icon rh-push" :aria-label="t('关闭')" @click="r.error=''"><Icon name="close"/></button>
        </div>
        <div v-if="advanced&&(r.loading||r.preparing)" class="rh-feedback" role="status">
          <span>{{r.loading?t('分析 MIDI'):t('生成谱面')}} · {{r.progress}}%</span>
          <button class="rh-btn text rh-push" @click="r.pauseAnalysis">{{r.paused?t('继续'):t('暂停')}}</button>
          <button class="rh-btn text" @click="r.cancel">{{t('取消')}}</button>
        </div>
    <div class="rh-row rh-entry">
      <div class="rh-seg" v-slide-tabs>
        <button v-for="x in ['free','ranked']" :key="x" :aria-pressed="o.entry===x" @click="r.setEntry(x)">
          <Icon :name="x==='free'?'music':x==='ranked'?'target':'spark'" :size="15"/>{{label(x)}}
        </button>
      </div>
      <span class="rh-hint">{{t(entryTips[o.entry])}}</span>
    </div>
    <div class="rh-song-grid">
      <aside class="rh-browser rh-box">
        <div class="rh-row">
          <h3>{{t('曲库')}}</h3>
          <input type="file" hidden multiple ref="file" accept=".mid,.midi,.kar,.rmi" @change="chooseFile">
          <button class="rh-btn primary rh-push" :disabled="!!importing" @click="file.click()"><Icon name="import" :size="15"/>{{importing||t('添加我的曲子')}}</button>
        </div>
        <div class="rh-seg compact" v-slide-tabs>
          <button v-for="[id,name] in [['built','内置曲目'],['local','我的曲子'],['player','资料库']]" :key="id"
            :aria-pressed="section===id" @click="section=id;query=''">{{t(name)}}</button>
        </div>
        <div class="rh-row rh-search">
          <Icon name="search" :size="14"/><input type="search" :placeholder="t('搜索曲名或作者')" v-model="query" :aria-label="t('搜索')">
          <button class="rh-btn text icon" :title="t('仅收藏')" :aria-pressed="favs" @click="favs=!favs"><Icon name="heart" :size="15"/></button>
        </div>
        <div class="rh-row">
          <button class="rh-btn text" :aria-pressed="recent" @click="recent=!recent">{{t('最近演奏')}}</button>
          <select v-model="sort" :aria-label="t('排序')"><option value="order">{{t('歌单顺序')}}</option><option value="recent">{{t('最近')}}</option><option value="name">{{t('曲名')}}</option><option value="size">{{section==='built'?'BPM':t('音符数')}}</option></select>
          <button class="rh-btn text rh-push" :aria-pressed="r.tiles" @click="r.tiles=!r.tiles">{{r.tiles?t('列表'):t('网格')}}</button>
        </div>
        <details class="rh-write" v-if="batchErrors.length"><summary>{{t('导入失败')}} · {{batchErrors.length}}</summary><p v-for="(line,i) in batchErrors" :key="i">{{line}}</p></details>
        <div class="rh-song-list" :class="{tiles:r.tiles}">
          <div v-for="row in advanced?songList.slice(0,drawerLimit):[]" :key="row.id||row.key" class="rh-song-line">
            <button class="rh-song" :aria-pressed="section==='built'?r.official?.id===row.id:section==='local'?r.music?.key===row.key:r.local.some(x=>x.key===r.music?.key&&x.libraryId===row.id)" @click="itemClick(row)">
              <div v-if="row.style" class="rh-cover"><LibraryCover v-if="advanced" :item="row" small/><b>{{String(row.i+1).padStart(2,'0')}}</b></div>
              <div v-else class="rh-cover simple"><LibraryCover v-if="advanced" :item="row" small/></div>
              <div class="rh-trunc"><strong>{{row.title||row.name}}</strong>
                <small v-if="row.style">{{row.artist||t(row.style)}} · {{row.bpm}} BPM</small>
                <small v-else-if="section==='local'">{{clock(row.length)}} · {{row.count.toLocaleString()}} {{t('个音符')}}</small>
                <small v-else>{{row.id===r.app.currentId?t('当前曲目'):'MIDI'}}</small>
              </div>

            </button>
            <button class="rh-btn text icon" :aria-label="(marked(row)?t('取消收藏'):t('收藏'))+' · '+(row.title||row.name)" :aria-pressed="marked(row)" @click="favorite(row)"><Icon :name="marked(row)?'heart':'heart-o'" :size="14"/></button>
            <button v-if="section==='local'" class="rh-btn text icon" :title="t('移除曲目')" @click="removing=row"><Icon name="trash" :size="14"/></button>
          </div>
          <button class="rh-btn text" v-if="advanced&&songList.length>drawerLimit" @click="drawerLimit+=60">{{t('显示更多')}} · {{songList.length-drawerLimit}}</button>
          <div class="rh-empty" v-if="advanced&&!songList.length">{{query?t('没有匹配的曲目'):t('导入一个 MIDI 开始演奏')}}</div>
        </div>
      </aside>
      <main class="rh-setup" v-if="r.music" :aria-busy="r.loading||r.preparing">
        <div class="rh-banner" :style="jacket">
          <div class="rh-banner-shade"></div>
          <svg class="rc-ribbons" viewBox="0 0 860 200" preserveAspectRatio="none" aria-hidden="true">
            <path v-for="i in 13" :key="i" :d="'M-20 '+(135+i*3)+'Q140 '+(256-i*3)+' 388 '+(134-i*3)+'T886 '+(86+i*7)" :opacity=".11+i*.016"/>
            <path d="M12 13H848V187H12Z" opacity=".32"/>
          </svg>
          <span class="rc-jacket" v-if="advanced">
            <LibraryCover :item="r.official||r.music"/>
          </span>
          <div class="rh-banner-front">
            <small><i></i> {{r.official?(r.official.albumId==='album-0'?t('精选歌单'):r.official.album)+'  /  '+String(r.official.track).padStart(2,'0'):r.fixed?.author||'MIDI'}}　·　{{origin}}</small>
            <h1 :title="headline">{{headline}}</h1>
            <span class="rh-facts">{{r.official?.artist?r.official.artist+'　·　':''}}{{Math.round(r.music.bpm)}} BPM　·　{{r.official?.meter||(r.music.bars[0].num+'/'+r.music.bars[0].den)}}　·　{{clock(r.music.length)}}</span>
          </div>
          <button class="rh-round" @click="r.audition()" :disabled="!r.chart" :title="r.listening?t('停止试听'):t('试听')" :aria-label="r.listening?t('停止试听'):t('试听')">
            <Icon :name="r.listening?'stop':'play'" :size="18"/><span>{{r.listening?t('停止试听'):t('试听')}}</span>
          </button>
          <div class="rh-cover-progress" :style="{width:100*r.auditionAt/r.music.length+'%'}"></div>
        </div>

        <button class="rh-energy" v-if="heat.length" :disabled="!canPractice" :title="t('点击选择四小节练习')" :aria-label="t('谱面密度')" @click="seekBar">
          <i v-for="(pair,i) in heat" :key="i" :class="{selected:i/heat.length>=o.from/r.music.length&&i/heat.length<(o.to||r.music.length)/r.music.length}">
            <b :style="{height:pair[0]/2+'%'}"></b><em :style="{height:pair[1]/2+'%'}"></em>
          </i>
        </button>
        <div v-if="!r.official" class="rh-row rh-own">
          <button class="rh-btn" @click="r.communityMusic=r.music.key;r.setTab('community')">{{t('找社区谱')}} · {{matches}}</button>
          <button class="rh-btn" @click="r.draft()">{{t('自己写谱')}}</button>
          <button class="rh-btn soft" @click="r.publishForm={kind:'midi'}"><Icon name="cloud" :size="15"/>{{t('上传到社区')}}</button>
        </div>
        <div class="rh-quad">
          <button v-for="x in MODES" :key="x" :disabled="!!r.fixed&&!r.customAuto&&x!==r.fixed.mode"
            :aria-pressed="o.mode===x" @click="r.setMode(x)" :title="t(modeTips[x])">
            <Icon :name="MODE_ICONS[x]" :size="18"/>{{label(x)}}

          </button>
        </div>
        <div class="rh-objective">
          <div><b>{{t('本关目标')}}</b> {{r.base?.description?(r.official?t(r.base.description):r.base.description):t(modeTips[o.mode])}}</div>
          <span v-if="r.chart">{{label('accuracy')}} ≥ {{r.chart.goal}}%</span>
        </div>
        <div class="rh-row rh-six" v-if="r.isAuto()&&r.keys.length===6">
          <strong>6K</strong>
          <button class="rh-btn" v-for="(name,k) in {smart:t('智能分配'),exact:t('极限还原'),simple:t('简化演奏')}"
            :key="k" :aria-pressed="o.strategy===k" @click="o.strategy=k">{{name}}</button>
          <span class="rh-hint">{{o.strategy==='simple'?t('一键奏响同拍和弦'):o.strategy==='exact'?t('优先独立分配，超出按键的音交给伴奏'):t('突出旋律与低音，其余声部自动伴奏')}}</span>
        </div>
        <div v-else-if="r.chart&&!r.isAuto()" class="rh-row rh-existing">
          <strong>{{r.keys.length}}K</strong><span>{{origin}}</span>
          <button v-if="r.keys.length===4" class="rh-btn" @click="r.draft('six')">{{t('另存为六键谱')}}</button>
          <button class="rh-btn text" @click="r.autoVersion(true)">{{t('智能制谱')}}</button>
        </div>
        <div class="rh-settings">
          <label>{{t('难度')}}<select v-model="o.level" :disabled="o.rawNotes">
            <option v-for="x in LEVELS" :key="x" :value="x">{{label(x)}}</option>
          </select></label>
          <label>{{t('输入设备')}}<select v-model="o.device"><option v-for="x in DEVICES" :key="x" :value="x">{{label(x)}}</option></select></label>
          <label>{{t('声音反馈')}}<select v-model="o.sound" :title="t(soundTips[o.sound])">
            <option v-for="x in SOUNDS" :key="x" :value="x" :disabled="o.entry==='ranked'&&['wait','assist'].includes(x)">{{label(x)}}</option>
          </select></label>
          <label v-if="o.mode==='perform'">{{t('演奏判定')}}<select v-model="o.rule" :title="t(ruleTips[o.rule])">
            <option v-for="x in RULES" :key="x" :value="x">{{label(x)}}</option></select>
          </label>
          <label v-else>{{t('速度')}}<select v-model.number="o.speed" :disabled="o.entry==='ranked'">
            <option v-for="x in [.25,.5,.75,.9,1,1.1,1.25,1.5,2]" :key="x" :value="x">{{x}}×</option>
          </select></label>
        </div>
        <div class="rh-row rh-practice">
          <div v-if="r.isAuto()" class="rh-seg compact">
            <button v-for="n in [4,6]" :key="n" :aria-pressed="r.keys.length===n" @click="o.lanes=n;if(n===6&&!o.strategy)o.strategy='smart'">{{n}}K</button>
          </div>
          <label class="rh-check"><input type="checkbox" v-model="o.rawNotes" @change="o.rawNotes && (o.adaptive=false)">{{t('原样演奏')}}</label>
          <label class="rh-check"><input type="checkbox" v-model="o.adaptive" :disabled="o.entry==='ranked'" @change="o.adaptive && (o.rawNotes=false)">{{t('动态难度')}}</label>
          <span v-if="r.fixed&&!r.customAuto" class="rh-hint">{{t('手工谱跟随作者变体，原样演奏保留全部动作。')}}</span>
        </div>
        <div class="rh-row rh-practice">
          <button class="rh-btn text" @click="r.setTab('themes')"><Icon name="palette" :size="16"/>{{t('编辑外观')}}</button>
          <label class="rh-check"><input v-model="r.focus" type="checkbox">{{t('专注视图')}}</label>
          <button class="rh-btn text" @click="ear=true">{{t('听音练习')}}</button>
          <button class="rh-btn text" @click="r.setTab('studio')">{{t('谱面工坊')}}</button>
          <button class="rh-btn text rh-push" @click="recommend">{{t('恢复推荐')}}</button>
        </div>
        <div class="rh-launch">
          <button class="rc-current" v-if="r.keys.length===6" @click="showGallery" aria-haspopup="dialog"
                  :aria-label="t('切换谱面主题')+' · '+t(r.look?.theme.name||preset().name)" :title="t('切换谱面主题')">
            <RecitalSwatch :theme="r.look?.theme||preset()"/>
            <span><small>{{t('谱面主题')}}</small><b>{{t(r.look?.theme.name||preset().name)}}</b></span>
            <Icon name="chevron" :size="14"/>
          </button>
          <button class="rh-btn text rh-input" @click="deviceDialog=true">
            <Icon name="kbd" :size="17"/><strong>{{hotkey}}</strong><span>{{t('按键与校准')}}</span>
          </button>
          <button v-if="!r.chart&&!r.preparing&&!r.loading" class="rh-btn rh-push" @click="r.build()"><Icon name="refresh" :size="15"/>{{t('重新生成谱面')}}</button>
          <button v-else class="rh-btn rh-push" :disabled="!r.chart" @click="r.launch({preview:true,options:{auto:true,loop:false}})">
            <Icon name="eye" :size="16"/>{{t('演示')}}
          </button>
          <button class="rh-btn primary play" :disabled="!r.chart||r.loading||r.preparing" @click="launch">
            <Icon name="play" :size="17"/>{{o.loop?t('循环练习'):o.entry==='ranked'?t('开始挑战'):lastPlayed.has(r.official?.id||r.music.key)?t('继续演奏'):t('开始演奏')}}
          </button>
        </div>
        <div class="rh-hint">{{t(soundTips[o.sound])}} {{o.mode==='perform'?t(ruleTips[o.rule]):''}}</div>
        <details class="rh-write" v-if="canPractice&&r.keys.length===6">
          <summary>{{t('合奏与乐句练习')}}</summary>
          <div class="rh-settings">
            <label>{{t('双人合奏')}}<select :value="o.duet||''" @change="o.duet=$event.target.value;o.hand='';if(o.duet&&!['midi','keyboard'].includes(o.device))o.device='keyboard'">
              <option value="">{{t('关闭')}}</option>
              <option value="hands">{{t('左右手分工')}}</option><option value="melody">{{t('主奏与伴奏')}}</option>
              <option value="bass">{{t('旋律与低音')}}</option>
            </select></label>
            <label v-if="!o.duet">{{t('分手练习')}}<select :value="o.hand||''" @change="o.hand=$event.target.value">
              <option value="">{{t('双手')}}</option><option value="left">{{t('左手')}}</option><option value="right">{{t('右手')}}</option>
            </select></label>
            <label>{{t('乐句挑战')}}<select :value="o.challenge||''" @change="o.challenge=$event.target.value">
              <option value="">{{t('关闭')}}</option>
              <option v-for="(v,k) in {rhythm:t('节奏'),syncopation:t('切分'),combo:t('连击'),bass:t('左手低音'),dynamics:t('力度'),chords:t('和弦')}" :key="k" :value="k">{{v}}</option>
            </select></label>
            <label v-if="o.challenge">{{t('目标')}}<select :value="o.grade||1" @change="o.grade=+$event.target.value">
              <option v-for="(n,i) in [65,82,94]" :key="n" :value="i+1">{{n}}%</option></select></label>
          </div>
          <p v-if="o.duet" class="rh-hint">{{t('在按键与校准中设置第二组键位或第二台 MIDI 设备。合奏单独计分。')}}</p>
          <p v-if="o.challenge==='dynamics'" class="rh-hint">{{t('力度挑战需要带力度输入的设备')}}</p>
          <div class="rh-row">
            <label class="rh-check"><input type="checkbox" v-model="o.dynamic">{{t('乐句联动')}}</label>
            <label class="rh-check"><input type="checkbox" v-model="r.ramp">{{t('循环连续两次达 90% 后提速')}}</label>
          </div>
        </details>
        <details class="rh-write">
          <summary>{{t('自己写谱')}}</summary>
          <div class="rh-row">
            <button v-for="(name,k) in {blank:t('空白六轨'),auto:t('智能制谱'),copy:t('复制到工坊'),first:t('初见'),dialogue:t('双手对白'),finale:t('星雨终章')}" :key="k"
              class="rh-btn" :disabled="r.loading||r.preparing||k==='copy'&&!r.base" @click="r.draft(k)">{{name}}</button>
          </div>
          <p class="rh-hint">{{t('模板跟随本曲拍号和速度，保存为独立草稿。')}}</p>
        </details>
        <div class="rh-feedback" v-if="o.rawNotes&&r.isAuto()">{{t('保留每个原音。密集和弦可能超过设备或双手的操作能力。')}}</div>
        <div class="rh-feedback" v-if="r.stats.peak*o.speed>12||r.stats.chord>4">{{t('这段很密，可改用入门难度、选择单个声部或放慢速度。')}}</div>
        <div class="rh-strip" v-if="r.chart">
          <span>{{(r.stats.total||0).toLocaleString()}} {{t('个动作')}}</span>
          <span>{{t('最密一秒')}} {{r.stats.peak}}</span><span>{{t('同时按键')}} {{r.stats.chord}}</span>
          <span v-if="r.stats.backing!=null">{{t('自动伴奏')}} {{r.stats.backing}}%</span>
          <span v-if="r.bankStatus">{{r.bankStatus}}</span>
          <span v-if="r.stats.extra">{{t('纯动作')}} {{r.stats.extra}}</span>
          <span v-if="r.chart.variant">{{t('专属谱')}}</span><span v-else-if="r.chart.adapted">{{t('已适配')}}</span>
          <span class="rh-push" v-if="act&&o.mode==='perform'&&!act.extra">{{t('首音')}} {{noteName(act.pitch)}}</span>
        </div>
        <details class="rh-fold" :open="r.isAuto()">
          <summary>{{t('声部与制谱')}} <span>{{r.music.stems.length}} {{t('个声部')}} · {{r.music.notes.length.toLocaleString()}} {{t('个音符')}}</span></summary>
          <div class="rh-flow">
            <label v-if="r.fixed" class="rh-check"><input type="checkbox" :checked="r.customAuto" @change="r.autoVersion($event.target.checked)">{{t('使用同曲自动谱')}}</label>
            <div class="rh-row" v-if="r.music.sequences>1&&!r.fixed">
              <label>{{t('独立乐段')}} <select :value="r.music.sequence" @change="r.reparse({sequence:+$event.target.value})">
                <option v-for="i in r.music.sequences" :key="i" :value="i-1">{{i}}</option></select></label>
            </div>
            <div class="rh-row" v-if="r.isAuto()">
              <select v-model="o.track" :aria-label="t('声部')">
                <option :value="-1">{{o.mode==='perform'&&!o.rawNotes?t('自动选择主奏'):t('全部声部')}}</option>
                <option v-for="s in r.music.stems" :key="s.track" :value="s.track">{{s.track===r.music.lead?'★ ':''}}{{s.name||s.track+1}} · {{s.size}}</option>
              </select>
              <button class="rh-btn" :disabled="!r.chart" @click="r.audition('track',o.track<0?r.music.lead:o.track)">{{r.listening.startsWith('track')?t('停止试听'):t('独奏试听')}}</button>
              <template v-if="!o.rawNotes">
                <label class="rh-check" v-if="o.mode!=='perform'"><input type="checkbox" v-model="o.expand">{{t('智能扩展')}}</label>
                <label>{{t('自动编曲')}} <select v-model="o.arrange"><option v-for="x in ['off','rhythm','bass','full']" :key="x" :value="x">{{label(x==='rhythm'?'drums':x)}}</option></select></label>
              </template>
            </div>
            <div class="rh-row" v-else>
              <button v-for="s in r.music.stems.slice(0,16)" :key="s.track" class="rh-btn" :aria-pressed="r.listening==='track'+s.track" @click="r.audition('track',s.track)">
                <Icon :name="r.listening==='track'+s.track?'stop':'play'" :size="12"/>{{s.name||s.track+1}} · {{s.size}}
              </button>
            </div>
            <div v-if="r.isAuto()&&o.arrange!=='off'&&!o.rawNotes" class="rh-row">
              <button v-for="[id,name] in [['raw','原曲'],['mix','编曲试听']]" :key="id" class="rh-btn" @click="r.audition(id)"><Icon :name="r.listening===id+'-1'?'stop':'play'" :size="14"/>{{t(name)}}</button>
              <span class="rh-hint">{{t('新增伴奏')}} +{{r.chart?.extras.length||0}} · {{t('只用于本关，原曲保持不变')}}</span>
            </div>

            <div class="rh-row rh-hint">
              <span>{{t('原曲')}} · {{t('最密一秒')}} {{r.music.peak}} · {{t('最大和弦')}} {{r.music.chord}}</span>
              <span>{{t('变速')}} {{r.music.tempoChanges}} · {{t('变拍')}} {{r.music.sigChanges}}</span>
              <span v-if="r.music.timed">SMPTE</span>

            </div>
            <div class="rh-row" v-if="!r.official&&!r.fixed">
              <label>{{t('手动标拍')}} <input class="rh-num" type="number" min="0" max="400" v-model.number="tempo"> BPM</label>
              <button class="rh-btn" :disabled="tempo!==0&&(tempo<20||tempo>400)" @click="r.reparse({manualBpm:tempo})">{{t('应用')}}</button>
              <span class="rh-hint">{{t('填 0 恢复原速度图')}}</span>
            </div>
            <p v-if="r.base?.staging" class="rh-hint">{{t(r.base.staging)}}</p>
          </div>
        </details>
        <details class="rh-fold" v-if="canPractice">
          <summary>{{t('练习范围')}}<span>{{first}}–{{last}} / {{measures}} · {{o.speed}}×</span></summary>
          <div class="rh-flow">
            <div class="rh-row">
              <label>{{t('起始小节')}} <input type="number" class="rh-num" :value="first" min="1" :max="measures" @change="segment('a',$event.target.value)"></label>
              <label>{{t('结束小节')}} <input type="number" class="rh-num" :value="last" min="1" :max="measures" @change="segment('b',$event.target.value)"></label>
              <label class="rh-check"><input type="checkbox" v-model="o.loop">{{t('循环')}}</label>
              <button class="rh-btn text" @click="o.from=o.to=0;o.loop=false">{{t('恢复全曲')}}</button>
            </div>
            <div class="rh-row">
              <label>{{t('速度')}} <input type="range" min="0.25" max="2" step=".05" v-model.number="o.speed"> {{o.speed}}×</label>
              <label v-if="o.mode==='perform'&&o.rule!=='rhythm'" class="rh-check"><input type="checkbox" v-model="o.sameOctave">{{t('允许同名音跨八度')}}</label>
            </div>
          </div>
        </details>
        <div class="rh-row">

          <button v-if="r.official" class="rh-btn text" @click="r.safe(()=>saveFile(r.official.title+'.mid',r.bytes))()"><Icon name="download" :size="15"/>{{t('保存 MIDI')}}</button>
          <button class="rh-btn text rh-push" @click="hands=!hands"><Icon name="help" :size="15"/>{{t('怎么玩')}}</button>
        </div>
      </main>
      <div v-else class="rh-empty"><button v-if="LIBRARY.length" class="rh-btn" @click="r.song(LIBRARY[0])">{{t('重新载入曲库')}}</button><button v-else class="rh-btn" @click="file.click()">{{t('添加我的曲子')}}</button></div>
    </div>
      </div>
    </dialog>
    <RhythmDialog v-if="choosing&&r.active" :title="t('切换谱面主题')" :locked="applying" wide @close="choosing=false">
      <RecitalGallery :has-theme="r.hasTheme" :selected="candidate" :personal="r.themes" :applied="r.look?.theme?.id" @choose="v=>candidate=v"/>
      <div class="rh-row rc-selected">
        <RecitalSwatch :theme="candidate"/>
        <div>
          <h3>{{t(candidate.name)}}</h3>
          <p>{{t('只改变谱面外观，保留当前背景')}}</p>
          <button class="rh-btn text" @click="choosing=false;r.setTab('themes')"><Icon name="palette" :size="15"/>{{t('编辑外观')}}</button>
        </div>
      </div>
      <div class="rh-row">
        <select v-model="scope" :aria-label="t('应用范围')"><option value="song">{{t('本曲')}}</option><option value="once">{{t('仅本局')}}</option></select>
        <button class="rh-btn text rh-push" @click="choosing=false" :disabled="applying">{{t('取消')}}</button>
        <button v-if="!r.hasTheme(candidate.source)" class="rh-btn primary" @click="choosing=false;r.setTab('themes')">{{t('前往兑换')}}</button>
        <button v-else class="rh-btn primary rc-use" @click="r.safe(applyTheme)()" :disabled="applying">{{t('应用外观')}}</button>
      </div>
    </RhythmDialog>
    <RhythmEar v-if="ear&&r.active&&r.music" @close="ear=false"/>
    <RhythmDevices v-if="deviceDialog&&r.active" @close="deviceDialog=false"/>
    <RhythmDialog v-if="removing&&r.active" :title="t('移除曲目')" @close="removing=null">
      <p>{{removing.title}}</p><p>{{t('只移除音游中的副本。关联的谱面与回放会保留，再导入原曲后可继续使用。')}}</p>
      <div class="rh-row"><button class="rh-btn" @click="removing=null">{{t('取消')}}</button><button class="rh-btn primary rh-push" @click="r.safe(erase)()">{{t('移除')}}</button></div>
    </RhythmDialog>
    <RhythmDialog v-if="hands&&r.active" :title="t('怎么玩')" @close="hands=false">
      <p><b>{{t('操作')}}</b>　{{t('音符碰到亮线时按下，带尾音符按住至尾端。金色标记重音或关键动作。')}}</p>
      <p v-for="m in MODES" :key="m"><b>{{label(m)}}</b>　{{t(modeTips[m])}}</p>
      <p>{{t('按空格或 Esc 暂停。暂停时可以调整音量和反馈，自动演示不计成绩。')}}</p>
      <button class="rh-btn primary" @click="hands=false;deviceDialog=true">{{t('按键与校准')}}</button>
    </RhythmDialog>
  </section>
</template>

<style scoped>
.rh-library{height:100%;min-height:375px;}
.lv-drawer{
  --ink:var(--lib-cream);--text2:var(--lib-parchment);--rh-quiet:color-mix(in srgb,var(--lib-cream) 84%,transparent);
  --surface-soft:var(--rh-bg);--accent:var(--lib-lemon);--on-accent:var(--lib-ink);--rh-main:var(--lib-lemon);--canvas:var(--lib-mid);
  --hairline:color-mix(in srgb,var(--lib-iris) 25%,transparent);--rh-edge:var(--hairline);--surface:var(--lib-mid);
  --rh-wash:color-mix(in srgb,var(--lib-violet) 66%,var(--lib-ink));--rh-bg:color-mix(in srgb,var(--lib-mid) 61%,var(--lib-ink));
  width:min(1190px,96vw);height:100dvh;max-width:none;max-height:none;margin:0;position:fixed;
  inset:0 0 0 auto;background:linear-gradient(154deg,var(--lib-ink),var(--lib-mid) 69%,var(--lib-plum));
  color:var(--lib-cream);border:0;padding:0;overscroll-behavior:contain;scrollbar-width:thin;
  box-shadow:-9px 0 48px color-mix(in srgb,var(--lib-grain) 45%,transparent);color-scheme:dark;
}
.lv-drawer::backdrop{background:color-mix(in srgb,var(--lib-grain) 56%,transparent);}
.lv-drawer-content{display:grid;gap:var(--sp-3);padding:0 var(--sp-5) var(--sp-5);min-height:100%;grid-template-columns:minmax(0,1fr);align-content:start;}
.lv-drawer-title{position:sticky;top:0;z-index:5;height:50px;color:var(--lib-cream);background:linear-gradient(120deg,var(--lib-ink),var(--lib-mid));margin-inline:calc(-1 * var(--sp-5));padding-inline:var(--sp-5);}
.lv-drawer .rh-settings select,.lv-drawer .rh-song-line strong,.lv-drawer .rh-btn.text{color:var(--lib-cream);}
.lv-drawer .rh-btn.primary:not(:disabled):hover{background:var(--lib-parchment);color:var(--lib-ink);}
.lv-drawer .rh-seg [aria-pressed=true],.lv-drawer .rh-seg.fu-slide-tabs button[aria-pressed=true]{background:var(--lib-cream)!important;color:var(--lib-charcoal)!important;}
.lv-drawer .rh-seg .fu-tab-ind{background:transparent;box-shadow:none;}
.lv-drawer .rh-browser{max-height:calc(100dvh - 154px);top:56px;}
.lv-drawer .rh-launch>.play{background:var(--lib-lemon);color:var(--lib-charcoal);}

.lv-drawer .rh-song-line .rh-song[aria-pressed=true]{background:var(--rh-wash);}
.lv-drawer .rh-setup .rh-quad button[aria-pressed=true]{background:var(--lib-cream);color:var(--lib-charcoal);}
.lv-drawer input[type=search]::placeholder{color:var(--rh-quiet);}
.lv-drawer .rh-btn.text:hover{background:var(--rh-wash);}
.lv-drawer-content>.rh-row button{text-shadow:none;}
@container rhythm (max-width:800px){.lv-drawer-content{padding-inline:var(--sp-3);}.lv-drawer-title{margin-inline:calc(-1 * var(--sp-3));}}

.rh-library .rh-entry{gap:var(--sp-3);}
.rh-library .rh-song-grid{gap:clamp(12px,1.5cqw,24px);}
.rh-library .rh-browser{padding:12px;border-color:color-mix(in srgb,var(--rh-edge) 53%,var(--hairline));}
.rh-browser .rh-song{padding:6px;gap:var(--sp-3);}
.rh-browser .rh-song[aria-pressed=true]{background:linear-gradient(102deg,var(--rh-wash),color-mix(in srgb,var(--rh-wash) 60%,transparent));}
.rh-browser .rh-song-line>.rh-btn[aria-pressed=true]{background:none;border-color:transparent;color:var(--rh-main);}
.rh-browser .rh-cover:not(.simple){display:grid;place-items:center;background:linear-gradient(140deg,var(--rh-deep),var(--rh-pad));border-radius:var(--r-sm);}
.rh-browser .rh-cover b{font-family:var(--font-ui);padding:0 3px;font-weight:600;}
.rh-setup .rh-banner{
  --record:clamp(170px,23cqw,305px);--sleeve-inset:clamp(18px,2.5cqw,44px);
  isolation:isolate;display:flex;justify-content:flex-start;gap:clamp(14px,2.3vw,34px);
  background:radial-gradient(ellipse at 82% 74%,var(--stripe),transparent 48%),
    linear-gradient(133deg,var(--sleeve),var(--stripe) 66%,var(--sleeve));
  min-height:clamp(126px,18vh,215px);padding:20px var(--sleeve-inset);
}
.rh-banner .rh-banner-shade{background:url('../../assets/recital/Paper001.jpg') center/cover;mix-blend-mode:soft-light;opacity:.52;}
.rh-banner .rh-banner-front{flex:0 1 auto;max-width:calc(100% - var(--record)*.83 - 96px);gap:calc(var(--sp-1) * 1.5);}
.rh-banner .rh-banner-front small{color:color-mix(in srgb,var(--foil) 67%,var(--rh-white));}
.rh-banner h1{font:650 clamp(26px,2.9cqw,47px)/1.25 var(--font-ui);letter-spacing:.04em;margin:0;}
.rh-banner .rh-facts{font-family:var(--font-ui);font-variant-numeric:tabular-nums;font-size:var(--fs-md);}
.rc-ribbons{position:absolute;width:100%;height:100%;inset:0;stroke:var(--foil);fill:none;stroke-width:1;pointer-events:none;}
.rc-jacket{position:absolute;display:grid;width:var(--record);aspect-ratio:1;right:6.5%;top:50%;transform:translateY(-50%);pointer-events:none;
  border-radius:50%;outline:1px solid color-mix(in srgb,var(--foil) 60%,transparent);outline-offset:9px;
  box-shadow:0 0 0 9px var(--lib-grain);background:repeating-radial-gradient(var(--lib-grain),var(--lib-midnight) 3px,var(--lib-grain) 5px);}
.rc-jacket :deep(canvas),.rc-jacket :deep(img){inset:20%;width:60%;height:60%;border-radius:50%;outline:2px solid var(--foil);}
.rh-setup .rh-round{width:auto;height:auto;padding:9px 16px;gap:var(--sp-2);display:flex;align-items:center;border-radius:var(--r-pill);font-size:var(--fs-sm);background:color-mix(in srgb,var(--sleeve) 53%,transparent);color:var(--rh-white);border-color:var(--foil);backdrop-filter:none;}
.rh-setup .rh-round:hover{background:var(--foil);color:var(--sleeve);}
.rh-setup>.rh-energy{height:29px;gap:2px;background:var(--surface);border-radius:var(--r-sm);padding:3px 0;}
.rh-setup>.rh-energy i{display:grid;justify-items:center;flex:1;min-width:0;}
.rh-setup>.rh-energy :is(b,em){width:100%;border-radius:calc(var(--r-sm) / 3);}
.rh-setup>.rh-energy em{background:color-mix(in srgb,var(--rh-main) 15%,var(--rh-mint));}
.rh-library .rh-setup{gap:calc((var(--sp-2) + var(--sp-3)) / 2);}
.rh-library .rh-setup>.rh-launch{position:sticky;top:50px;gap:calc((var(--sp-2) + var(--sp-3)) / 2);align-items:center;padding:5px 7px 5px 5px;border-radius:var(--r-md);background:var(--rh-bg);border:1px solid var(--hairline);}
.rh-setup .rh-launch .rh-input{padding:4px 9px;gap:3px var(--sp-2);}
.rh-input strong{font:600 var(--fs-md) var(--font-ui);letter-spacing:.08em;}
.rh-setup .rh-quad button{min-height:40px;}
.rh-setup .rh-quad button[aria-pressed=true]{border-color:var(--accent);box-shadow:inset 0 -2px 0 var(--accent);}
.rh-existing,.rh-practice{gap:var(--sp-2);align-items:center;}
.rh-existing strong{color:var(--rh-main);font-weight:700;letter-spacing:.04em;}
.rh-launch .rc-current{background:transparent;border:0;color:var(--ink);display:flex;align-items:center;gap:calc((var(--sp-2) + var(--sp-3)) / 2);font-size:var(--fs-sm);padding:0 10px 0 0;border-right:1px solid var(--hairline);min-width:0;}
.rc-current .rc-swatch{width:87px;border-radius:var(--r-sm);}
.rc-current span{max-width:clamp(90px,12vw,200px);min-width:0;display:grid;line-height:1.35;gap:1px;text-align:left;}
.rc-current b{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:var(--fs-md);}
.rc-current:hover b{color:var(--rh-main);}
.rc-selected{gap:var(--sp-5);align-items:center;padding:12px;background:var(--surface);border-radius:var(--r-md);}
.rc-selected .rc-swatch{width:46%;border-radius:var(--r-md);}
.rc-selected>div{flex:1 1 155px;display:grid;gap:var(--sp-2);justify-items:start;min-width:0;}
@container rhythm (min-width:1140px){
  .rh-library .rh-song-grid{grid-template-columns:clamp(316px,28%,390px) minmax(0,1fr);}
}
@container rhythm (max-width:1030px){
  .rh-library .rh-browser{padding:8px;gap:var(--sp-2);}
  .rh-browser .rh-song{gap:var(--sp-2);}
  .rh-library .rh-setup{gap:var(--sp-2);}
  .rh-setup .rh-banner{--record:clamp(145px,21cqw,200px);min-height:110px;}
  .rh-setup .rh-round{padding:10px;}
  .rh-setup .rh-round span{display:none;}
  .rh-launch .rh-input span{display:none;}
  .rc-current .rc-swatch{width:73px;}
  .rh-library .rh-setup>.rh-launch{gap:var(--sp-1);}
  .rh-setup .rh-btn.play{padding:8px 14px;min-width:104px;}
  .rh-launch .rc-current{gap:var(--sp-2);}
  .rh-setup .rh-launch .rh-input{padding:4px;}
  .rh-setup .rh-quad button{min-height:36px;}
}
@container rhythm (max-width:810px){
  .rh-setup .rh-banner .rh-banner-front{max-width:calc(100% - 219px);}
  .rh-launch .rc-current .rc-swatch{width:58px;}
  .rh-setup .rh-launch .rh-input strong{font-size:var(--fs-sm);}
}
@container rhythm (max-width:560px){
  .rc-jacket{opacity:.47;right:-10%;}
  .rh-setup .rh-banner .rh-banner-front{max-width:calc(100% - 60px);}
  .rh-setup .rh-banner{gap:var(--sp-3);}
  .rh-library .rh-setup>.rh-launch{position:static;}
  .rh-launch .rc-current .rc-swatch{display:none;}
}
</style>
