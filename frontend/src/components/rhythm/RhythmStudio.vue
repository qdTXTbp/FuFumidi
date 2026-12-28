<script setup>
import { computed, ref } from 'vue';
import { t } from '../../core/i18n.js';
import { label, difficultyLabel } from '../../core/rhythm/labels.js';
import { clock } from '../../core/rhythm/score.js';
import { laneCount } from '../../core/rhythm/six.js';
import { rhythm } from './useRhythm.js';
import { useTrackShelf } from './useTrackShelf.js';
import Icon from '../Icon.vue';
import RhythmEditor from './RhythmEditor.vue';
import LibraryCover from './LibraryCover.vue';
import RhythmDialog from './RhythmDialog.vue';
import LevelPicker from './LevelPicker.vue';
const r=rhythm();
const {shelves,selected:playlist,includes,sleeve}=useTrackShelf(r);
const asking=ref(null),busy=ref(false),query=ref(''),hover=ref(null);
const selected=computed(()=>r.music?.key===r.selectedDraft?.chart.musicKey?r.selectedDraft:null);
const current=computed(()=>sleeve(r.music?.key,r.chart?.scene));
const drafts=computed(()=>r.drafts.filter(row=>includes(row.chart.musicKey)&&row.chart.title.toLowerCase().includes(query.value.trim().toLowerCase())));
const steps=[
  ['blank','plus','空白谱面','保留原曲，在时间线上手写或敲击录入。'],
  ['auto','spark','自动起稿','按当前玩法智能制谱，再细调每一个动作。'],
  ['copy','copy','复制当前谱','从选曲页的谱面和演出开始，原版不变。']
];
const templates=[['first','初见'],['dialogue','双手对白'],['finale','星雨终章']];
const locked=computed(()=>!r.music||busy.value||r.loading||r.preparing);
const bins=computed(()=>{
  const values=new Uint32Array(120);
  const duration=Math.max(1,r.music?.length||0);
  for(const note of r.chart?.targets||[]){
    if(note.route&&note.route!=='encore')continue;
    values[Math.min(119,Math.floor(note.at*values.length/duration))]++;
  }
  const max=Math.max(1,...values);
  return Array.from(values,x=>x?Math.max(5,Math.round(100*Math.sqrt(x/max))):2);
});
const at=computed(()=>hover.value??r.auditionAt);
function progress(e){
  if(e.detail===0&&e.type==='click')return null;
  const rect=e.currentTarget.getBoundingClientRect();
  return Math.min(1,Math.max(0,(e.clientX-rect.left)/rect.width))*r.music.length;
}
async function write(kind){
  if(locked.value)return;
  busy.value=true;
  try{await r.draft(kind);}finally{busy.value=false;}
}
function importLevels(files){
  r.pendingLevels=files;
  r.setTab('community');
}
function close(){
  r.selectedDraft=null;
}
</script>
<template>
  <div class="rh-flow rws-studio">
    <header class="rh-hall-intro">
      <template v-if="selected">
        <button class="rh-btn text" @click="close"><Icon name="back"/>{{t('草稿箱')}}</button>
        <span class="rh-hint">{{t('原曲')}} · {{r.music?.title}}</span>
      </template>
      <h2 v-else>{{t('谱面工坊')}}</h2>
      <button class="rh-btn text rh-push" @click="r.setTab('library')"><Icon name="music"/>{{t('换曲')}}</button>
      <LevelPicker class="soft" :disabled="busy" @pick="importLevels"/>
    </header>
    <RhythmEditor :key="selected.id" v-if="selected" :draft="selected"/>
    <template v-else>
      <section v-if="r.music" class="rws-score">
        <div class="rws-art"><LibraryCover :item="current" wide/></div>
        <div class="rws-about">
          <div class="rh-row rh-eyebrow">{{current.shelves[0]||t('原曲')}}　/　{{label(r.o.mode)}} · {{laneCount(r.chart||r.o)}}K · {{difficultyLabel(r.o)}}</div>
          <strong :title="r.music.title">{{r.music.title}}</strong>
          <div class="rh-row rws-info">
            <button :disabled="locked||!r.chart" class="rh-btn soft icon" :aria-label="r.listening?t('停止试听'):t('试听')" @click="r.audition('mix')">
              <Icon :name="r.listening?'stop':'play'" :size="17"/>
            </button>
            <button class="rws-density" @pointermove="hover=progress($event)" @pointerleave="hover=null"
              :title="t('点击密度图，从这里试听')" :aria-label="t('点击密度图，从这里试听')" :disabled="locked||!r.chart"
              @click="r.audition('mix',-1,progress($event))">
              <i v-for="(h,i) in bins" :key="i" :style="{height:h+'%'}" :class="{on:i* r.music.length/bins.length<at}"/>
            </button>
            <span class="rh-mono">{{clock(at)}} / {{clock(r.music.length)}}</span>
          </div>
          <span class="rh-hint">{{Math.round(r.music.bpm)}} BPM　·　{{r.music.bars.length}} {{t('小节')}}　·　{{r.chart?.targets.length||0}} {{t('个动作')}}</span>
        </div>
      </section>
      <div v-else-if="r.ready&&!r.loading" class="rh-empty">
        <button class="rh-btn primary" @click="r.setTab('library')"><Icon name="music"/>{{t('去选曲')}}</button>
      </div>
      <section class="rws-actions">
        <button v-for="[id,icon,name,desc] in steps" :key="id" class="rws-create" :disabled="locked||id==='copy'&&!r.base" @click="write(id)">
          <span class="rws-medal"><Icon :name="icon" :size="22"/></span>
          <span><b>{{t(name)}}</b><small>{{t(desc)}}</small></span>
        </button>
      </section>
      <div class="rh-row rws-templates">
        <span class="rh-hint">{{t('六键模板')}}</span>
        <button v-for="[k,name] in templates" :key="k" class="rh-btn" :disabled="locked" @click="write(k)">{{t(name)}}</button>
        <button class="rh-btn text rh-push" @click="r.settingsPage='editor'"><Icon name="gear" :size="16"/>{{r.performance.autoSave?t('自动保存已开启'):t('自动保存已关闭')}}</button>
      </div>
      <div class="rh-hall-controls">
        <h3 class="rh-hall-group">{{t('草稿箱')}} <small>{{drafts.length}}</small></h3>
        <template v-if="r.drafts.length">
          <input class="rh-push" type="search" v-model="query" :placeholder="t('搜索曲名')" :aria-label="t('搜索曲名')">
          <select v-model="playlist" :aria-label="t('歌单')">
            <option value="">{{t('全部歌单')}}</option>
            <option v-for="s in shelves" :key="s.id" :value="s.id">{{s.name}}</option>
          </select>
        </template>
      </div>
      <div v-if="!r.drafts.length" class="rws-empty">
        <Icon name="edit" :size="21"/>
        <span>{{r.performance.autoSave?t('选择原曲后在此起稿，修改会自动保存在本机。'):t('自动保存已关闭。编辑时请按 Ctrl+S 保存。')}}</span>
        <button v-if="r.music" class="rh-btn text" :disabled="locked" @click="write('auto')">{{t('用这首歌起稿')}}　›</button>
      </div>
      <div v-else-if="!drafts.length" class="rh-empty">
        {{t('还没有匹配的记录。')}}<button class="rh-btn" @click="query=playlist=''">{{t('清空筛选')}}</button>
      </div>
      <div v-else class="rh-table">
        <article v-for="row in drafts" :key="row.id" class="rh-record">
          <div class="rh-track-stamp"><LibraryCover :item="sleeve(row.chart.musicKey,row.chart.scene)" small/></div>
          <div class="rh-name rh-trunc"><strong>{{row.chart.title}} · v{{row.chart.version}}</strong>
            <small><b v-if="r.unsaved.has(row.id)">{{t('尚未保存')}} · </b>{{laneCount(row.chart)}}K · {{label(row.chart.mode)}} · {{row.chart.targets.length}} {{t('个动作')}} · {{new Date(row.at).toLocaleString()}}</small>
          </div>
          <div class="rh-row">
            <button class="rh-btn soft" @click="r.editDraft(row)"><Icon name="pencil" :size="15"/>{{t('编辑')}}</button>
            <button class="rh-btn" :disabled="!row.chart.targets.length" @click="r.openItem(row)">{{t('去演奏')}}</button>
            <button class="rh-btn icon text" :aria-label="t('删除草稿')" :title="t('删除草稿')" @click="asking=row"><Icon name="trash"/></button>
          </div>
        </article>
      </div>
      <RhythmDialog v-if="asking&&r.active" :title="t('删除草稿')" @close="asking=null">
        <p>{{asking.chart.title}} · {{t('将同时删除此草稿的版本历史，原曲会保留。')}}</p>
        <div class="rh-row"><button class="rh-btn" @click="asking=null">{{t('取消')}}</button>
          <button class="rh-btn primary rh-push" @click="r.deleteDraft(asking.id);asking=null">{{t('删除')}}</button>
        </div>
      </RhythmDialog>
    </template>
  </div>
</template>
<style scoped>
.rws-score{position:relative;isolation:isolate;overflow:hidden;border-radius:var(--r-lg);box-shadow:var(--hall-depth);border:1px solid var(--hall-edge);background:var(--lib-ink);}
.rws-art,.rws-score::before{position:absolute;inset:0 0 0 25%;z-index:-2;}
.rws-score::before{content:'';inset:0;z-index:-1;background:linear-gradient(103deg,var(--lib-mid),var(--lib-ink) 32%,transparent 85%);}
.rws-about{display:grid;width:min(65%,780px);padding:clamp(17px,2cqw,38px);gap:var(--sp-2);grid-template-columns:minmax(0,1fr);}
.rws-about strong{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:clamp(24px,2.55cqw,45px);line-height:1.28;}
.rws-about .rh-hint,.rws-about .rh-mono{color:var(--lib-cream);text-shadow:0 1px 6px var(--lib-ink);}
.rws-info{flex-wrap:nowrap;gap:var(--sp-3);margin:3px 0;}
.rws-info button.rh-btn{min-width:36px;aspect-ratio:1;}
.rws-density{border:0;flex:1;min-width:65px;height:38px;display:flex;align-items:center;gap:1px;padding:0;background:none;}
.rws-density i{flex:1;min-width:0;background:var(--lib-lilac);border-radius:var(--r-sm);}
.rws-density i.on,.rws-density:hover i.on{background:var(--lib-lemon);}
.rws-actions{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:var(--rh-gap);}
.rws-create{color:var(--ink);background:var(--hall-glass);border:1px solid var(--hall-edge);border-radius:var(--r-lg);display:flex;align-items:center;
  padding:clamp(14px,1.45cqw,28px);gap:var(--sp-3);text-align:left;white-space:normal;transition:background .15s,border-color .15s;}
.rws-create:hover,.rws-create:focus-visible{background:var(--hall-wash);border-color:var(--accent);}
.rws-create b{font-size:clamp(16px,1.32cqw,22px);}
.rws-create small{display:block;margin-top:5px;}
.rws-medal{width:clamp(37px,3.72cqw,58px);aspect-ratio:1;display:grid;place-items:center;flex:none;border-radius:50%;background:var(--hall-wash);color:var(--hall-link);}
.rws-create:nth-child(2) .rws-medal{background:var(--hall-action);color:var(--on-accent);}
.rws-templates{margin-bottom:var(--sp-2);}
.rws-empty{display:flex;align-items:center;flex-wrap:wrap;gap:var(--sp-3);color:var(--hall-muted);padding:var(--sp-3) 0;border-top:1px solid var(--hall-edge);}
.rws-empty button{color:var(--hall-link)!important;}
@container rhythm (max-width:900px){
 .rws-about{width:82%;}
 .rws-create{display:grid;gap:var(--sp-2);align-content:start;}
 .rws-create small{line-height:1.4;}
 .rws-density{gap:0;}
 .rws-art{left:0;}
 .rws-score::before{background:linear-gradient(105deg,var(--lib-ink),transparent 126%);}
}
@container rhythm (max-width:610px){
 .rws-actions{grid-template-columns:1fr;}
 .rws-create{display:flex;}
 .rws-about{width:100%;}
}
.rws-score .rws-about {color:var(--rh-white);}
.rws-score .rh-eyebrow{color:var(--lib-cream);}
</style>
