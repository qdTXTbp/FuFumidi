<script setup>
import { ratingOf, completionText, goodHits } from '../../core/rhythm/evaluation.js';
import { computed, ref,watch } from 'vue';
import { t } from '../../core/i18n.js';
import Icon from '../Icon.vue';
import LibraryCover from './LibraryCover.vue';
import RhythmDialog from './RhythmDialog.vue';
import { rhythm } from './useRhythm.js';
import { useTrackShelf } from './useTrackShelf.js';
import { label,difficultyLabel } from '../../core/rhythm/labels.js';
import { MODES, DEVICES, LEVELS } from '../../core/rhythm/score.js';
import { get, dropReplay, leaderboard } from '../../core/rhythm/archive.js';
const r=rhythm();
const {shelves,selected:playlist,includes,sleeve}=useTrackShelf(r);
const display=ref('records'),ask=ref(null),category=ref(''),device=ref(''),mode=ref(''),file=ref(null),q=ref(''),limit=ref(30),key=ref(''),chosen=ref(''),level=ref('');
const categories=['ranked','free','practice','assisted','duet','external'];
const filtered=computed(()=>r.records.filter(x=>includes(x.musicKey)&&(!mode.value||mode.value===x.mode)&&(!device.value||device.value===x.device)
  &&(!level.value||level.value===String(x.level))&&(!q.value||x.title.toLowerCase().includes(q.value.trim().toLowerCase()))));
const boards=computed(()=>Array.from(new Map(filtered.value.filter(x=>x.category==='ranked').map(x=>[x.board,x])).values()));
const current=computed(()=>boards.value.find(x=>x.board===key.value)||boards.value[0]);
const leaders=computed(()=>leaderboard(filtered.value,current.value?.board));
const shown=computed(()=>display.value==='ranks'?leaders.value:filtered.value.filter(x=>!category.value||x.category===category.value));
const active=computed(()=>shown.value.slice(0,limit.value).find(row=>row.id===chosen.value)||shown.value[0]);
const cover=computed(()=>sleeve(active.value?.musicKey||r.music?.key,r.chart?.scene));
const history=computed(()=>active.value?.category==='external'?[]:r.records.filter(x=>x.category===active.value?.category&&
  x.board===active.value?.board&&Number.isFinite(x.accuracy)).slice(0,10).reverse());
const points=computed(()=>{
  const items=history.value;
  const low=Math.max(0,Math.min(...items.map(row=>row.accuracy))-1);
  return items.map((row,i)=>({x:6+288*i/Math.max(1,items.length-1),y:6+(100-row.accuracy)*48/(100-low),row}));
});
const curve=computed(()=>points.value.map(p=>p.x+','+p.y).join(' '));
watch([playlist,mode,level,device,q,category,display,key],()=>{limit.value=30;});
function ranking(row){
  key.value=row.board;category.value='';display.value='ranks';
}
function clear(){
  q.value=mode.value=device.value=category.value=playlist.value=level.value='';
}
function load(e){
  const f=e.target.files?.[0];e.target.value='';
  if(f){clear();display.value='records';category.value='external';r.addReplay(f);}
}
const erase=r.safe(async()=>{
  const item=ask.value;ask.value=null;
  await dropReplay(item.id);r.records=r.records.filter(x=>x.id!==item.id);
});
const save=r.safe(async row=>r.exportReplay(await get('replays',row.id)));
const group=row=>label(row.category==='voyage'?'free':row.category);
</script>
<template>
  <section class="rh-flow">
    <header class="rh-hall-intro">
      <h2>{{t('成绩与回放')}}</h2>
      <div class="rh-seg" v-slide-tabs>
        <button :aria-pressed="display==='records'" @click="display='records'">{{t('演奏记录')}}</button>
        <button :aria-pressed="display==='ranks'" @click="display='ranks'">{{t('本机排行榜')}}</button>
      </div>
      <input hidden type="file" ref="file" accept=".fureplay,.json" @change="load">
      <button class="rh-btn soft rh-push" @click="file.click()"><Icon name="import"/>{{t('导入回放')}}</button>
    </header>
    <div class="rh-hall-controls">
      <input type="search" v-model="q" :placeholder="t('搜索曲名')" :aria-label="t('搜索曲名')">
      <select v-model="playlist" :aria-label="t('歌单')">
        <option value="">{{t('全部歌单')}}</option>
        <option v-for="s in shelves" :key="s.id" :value="s.id">{{s.name}}</option>
      </select>
      <select v-model="category" v-if="display==='records'" :aria-label="t('记录类型')">
        <option value="">{{t('全部记录')}}</option><option v-for="v in categories" :key="v" :value="v">{{label(v)}}</option>
      </select>
      <select v-model="mode" :aria-label="t('玩法')">
        <option value="">{{t('全部玩法')}}</option><option v-for="v in MODES" :key="v" :value="v">{{label(v)}}</option>
      </select>
      <select v-model="level" :aria-label="t('难度')">
        <option value="">{{t('全部难度')}}</option><option v-for="v in LEVELS" :key="v" :value="v">{{label(v)}}</option>
      </select>
      <select v-model="device" :aria-label="t('输入设备')">
        <option value="">{{t('全部设备')}}</option><option v-for="v in DEVICES" :key="v" :value="v">{{label(v)}}</option>
      </select>
    </div>
    <div class="rh-row" v-if="display==='ranks'&&current">
      <select class="rh-board-select" :value="current.board" @change="key=$event.target.value" :aria-label="t('选择榜单')">
        <option v-for="b in boards" :key="b.board" :value="b.board">{{b.title}} · {{b.lanes||4}}K · {{label(b.mode)}} · {{difficultyLabel(b)}} · {{label(b.rule)}} · {{b.board.split('/')[3]}}× · {{b.board.slice(0,6)}}</option>
      </select>
      <b class="rh-push">{{t('个人最佳')}} {{leaders[0]?.score.toLocaleString()}}</b>
    </div>
    <div class="rr-nothing" v-if="!active">
      <div class="rr-sunset"><LibraryCover :item="cover" wide/></div>
      <div>
        <Icon name="chart" :size="32"/>
        <h3>{{display==='ranks'?t('完成一次竞技挑战，这里就会出现你的榜单。'):t('还没有匹配的记录。')}}</h3>
        <p>{{display==='records'?t('回放只分享演奏操作，需要匹配的原曲和谱面。朋友的成绩不计入个人最佳。'):t('仅比较操作、难度、速度和判定相同的本机竞技成绩。')}}</p>
        <div class="rh-row">
          <button v-if="playlist||q||mode||level||category||device" class="rh-btn soft" @click="clear">{{t('清空筛选')}}</button>
          <button class="rh-btn primary" @click="r.setTab('library');r.setEntry(display==='ranks'?'ranked':'free')"><Icon name="music"/>{{t('去选曲')}}</button>
        </div>
      </div>
    </div>
    <div v-else class="rr-grid">
      <section class="rh-flow">
        <div class="rh-row">
          <h3 class="rh-hall-group">{{display==='ranks'?t('本机排行榜'):t('演奏记录')}} <small>{{shown.length}}</small></h3>
          <span class="rh-hint rh-push">{{display==='records'?t('回放只分享演奏操作，需要匹配的原曲和谱面。朋友的成绩不计入个人最佳。'):t('仅比较操作、难度、速度和判定相同的本机竞技成绩。')}}</span>
        </div>
        <div class="rr-list">
          <article class="rr-row" v-for="(row,i) in shown.slice(0,limit)" :key="row.id" :class="{current:active===row}">
            <button class="rr-select" :aria-pressed="active===row" @click="chosen=row.id">
              <span v-if="display==='ranks'" class="rh-mono">{{String(i+1).padStart(2,'0')}}</span>
              <span class="rh-track-stamp"><LibraryCover :item="sleeve(row.musicKey)" small/></span>
              <span class="rh-trunc">
                <strong :title="row.title">{{row.title}}</strong>
                <small>{{group(row)}} · {{row.lanes||4}}K · {{difficultyLabel(row)}} · {{label(row.mode)}}</small>
                <small>{{new Date(row.at).toLocaleString()}}</small>
              </span>
              <span class="rr-score" v-if="row.score!=null">
                <strong>{{row.score.toLocaleString()}}</strong><small>{{t(ratingOf(row))}} · {{completionText(row)}}</small>
              </span>
              <span class="rh-hint" v-else>{{t('待匹配')}}</span>
            </button>
            <button class="rh-btn text icon" @click="r.watchPlay(row)" :aria-label="t('回放')+' '+row.title" :title="t('回放')"><Icon name="play2" :size="23"/></button>
          </article>
        </div>
        <button class="rh-btn" v-if="limit<shown.length" @click="limit+=50">{{t('显示更多')}}</button>
      </section>
      <aside class="rh-slate rr-detail">
        <div class="rr-jacket">
          <LibraryCover :item="cover" wide/>
          <div>
            <span>{{cover.shelves[0]||group(active)}}　/　{{active.lanes||4}}K　·　{{difficultyLabel(active)}}</span>
            <strong :title="active.title">{{active.title}}</strong>
          </div>
        </div>
        <div class="rr-data">
          <div v-if="active.score!=null" class="rr-numbers">
            <b>{{active.score.toLocaleString()}}</b>
            <span>{{active.accuracy}}% <small>{{label('accuracy')}}</small></span>
            <span>{{active.best}} <small>{{t('连击')}}</small></span>
          </div>
          <p v-else>{{t('待匹配')}} · {{active.musicKey.slice(0,8)}}</p>
          <div v-if="active.score!=null" class="rr-rating">
            <b>{{t(ratingOf(active))}}</b>
            <span>{{t('演奏完成率')}} {{completionText(active)}}</span>
            <strong v-if="active.bonus">+{{active.bonus}} {{t('千音币')}}</strong>
          </div>
          <p v-if="active.perfect!=null">{{t('完美')}} {{active.perfect}}　{{t('良好')}} {{goodHits(active)}}　{{t('错失')}} {{active.miss}}</p>
          <p>{{label(active.mode)}} · {{label(active.device)}} · {{label(active.rule)}} · {{active.board.split('/')[3]}}× · v{{active.version}}</p>
          <div v-if="active.tails" class="rh-row">
            <span class="rh-eyebrow">{{t('长按尾判')}}</span><span>{{t('完美')}} {{active.tails.perfect}} · {{t('良好')}} {{goodHits(active.tails)}} · {{t('错失')}} {{active.tails.miss}}</span>
          </div>
          <div v-if="points.length>1" class="rr-trend">
            <small>{{t('近期准确率')}} · {{history.length}}</small>
            <svg viewBox="0 0 300 60" role="img" :aria-label="history.map(row=>row.accuracy+'%').join(', ')">
              <path d="M0 18H300 M0 42H300" stroke="var(--hall-edge)" fill="none" stroke-dasharray="3 4"/>
              <polyline :points="curve" fill="none" stroke="var(--lib-lemon)" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"/>
              <circle v-for="p in points" :key="p.row.id" :cx="p.x" :cy="p.y" :r="p.row===active?5:3.1" :fill="p.row===active?'var(--lib-coral)':'var(--lib-cream)'">
                <title>{{new Date(p.row.at).toLocaleString()}} · {{p.row.accuracy}}%</title>
              </circle>
            </svg>
          </div>
          <div class="rh-row rr-tools">
            <button class="rh-btn primary" @click="r.watchPlay(active)"><Icon name="play" :size="15"/>{{t('回放')}}</button>
            <button class="rh-btn soft" @click="r.watchPlay(active,true)">{{t('幽灵挑战')}}</button>
            <button v-if="active.lanes===6&&active.category!=='duet'" class="rh-btn" @click="r.watchPlay(active,true,true)">{{t('与回放合奏')}}</button>
          </div>
          <div class="rh-row">
            <button class="rh-btn text" v-if="display==='records'&&active.category==='ranked'" @click="ranking(active)">{{t('同榜')}}</button>
            <button class="rh-btn text" @click="save(active)"><Icon name="export"/>{{t('导出回放')}}</button>
            <button class="rh-btn icon text rh-push" :title="t('删除记录')" :aria-label="t('删除记录')" @click="ask=active"><Icon name="trash"/></button>
          </div>
        </div>
      </aside>
    </div>
    <RhythmDialog v-if="ask&&r.active" :title="t('删除记录')" @close="ask=null">
      <b>{{ask.title}}</b><p>{{t('将同时移除这次成绩与回放，原曲和谱面会保留。')}}</p>
      <div class="rh-row"><button class="rh-btn" @click="ask=null">{{t('取消')}}</button><button class="rh-btn primary rh-push" @click="erase">{{t('删除')}}</button></div>
    </RhythmDialog>
  </section>
</template>
<style scoped>
.rr-grid{display:grid;grid-template-columns:minmax(0,1.65fr) minmax(310px,1fr);gap:clamp(16px,1.9cqw,34px);align-items:start;}
.rr-list{display:grid;gap:var(--sp-1);}
.rr-row,.rr-select{display:flex;align-items:center;min-width:0;gap:var(--sp-3);}
.rr-row{padding:0 var(--sp-3) 0 0;border:1px solid transparent;border-radius:var(--r-lg);background:var(--hall-glass);}
.rr-row.current{border-color:var(--accent);background:linear-gradient(97deg,var(--hall-wash),var(--surface-soft));}
.rr-row:hover{border-color:var(--hall-muted);}
.rr-select{padding:10px 0 10px var(--sp-3);flex:1;border:none;text-align:left;background:none;color:var(--ink);}
.rr-select .rh-trunc{flex:1;}
.rr-select .rh-trunc strong{font-size:var(--hall-font);}
.rr-rating{display:flex;align-items:center;flex-wrap:wrap;gap:var(--sp-2) var(--sp-3);}
.rr-rating b{color:var(--hall-link);background:var(--hall-wash);border-radius:var(--r-pill);padding:2px 10px;font-size:var(--fs-sm);}
.rr-rating strong{color:var(--hall-link);}
.rr-score{text-align:right;display:grid;line-height:1.35;font-variant-numeric:tabular-nums;}
.rr-score strong{font-size:clamp(17px,1.42cqw,24px);letter-spacing:.03em;color:var(--hall-muted);}
.rh-slate.rr-detail{position:sticky;top:0;overflow:hidden;padding:0;}
.rr-jacket{position:relative;isolation:isolate;min-height:clamp(118px,11cqw,218px);display:flex;align-items:end;}
.rr-jacket div{padding:var(--sp-4);display:grid;gap:var(--sp-1);position:relative;min-width:0;color:var(--lib-cream);width:100%;
  background:linear-gradient(to top,var(--lib-ink),transparent);text-shadow:0 2px 5px var(--lib-ink);}
.rr-jacket strong{font-size:clamp(20px,1.85cqw,38px);text-overflow:ellipsis;overflow:hidden;white-space:nowrap;line-height:1.25;}
.rr-data{padding:clamp(12px,1.3cqw,22px);display:grid;gap:var(--sp-2);}
.rr-numbers{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:var(--sp-2);font-variant-numeric:tabular-nums;}
.rr-numbers b{font-size:clamp(22px,2.2cqw,43px);color:var(--hall-link);}
.rr-numbers span{font-weight:600;}
.rr-numbers small{display:block;}
.rr-trend svg{width:100%;display:block;height:clamp(36px,4.4cqw,86px);}
.rr-tools{border-top:1px solid var(--hall-edge);padding-top:var(--sp-3);}
.rr-tools button{flex:1;white-space:nowrap;}
.rr-nothing{position:relative;isolation:isolate;display:flex;align-items:center;overflow:hidden;background:var(--lib-ink);
 min-height:clamp(245px,25cqw,450px);border:1px solid var(--hall-edge);border-radius:var(--r-lg);}
.rr-sunset{position:absolute;inset:0 0 0 18%;z-index:-2;}
.rr-nothing::before{position:absolute;inset:0;background:linear-gradient(96deg,var(--lib-ink) 15%,var(--lib-mid) 36%,transparent 80%);content:'';z-index:-1;}
.rr-nothing>div:last-child{display:grid;gap:var(--sp-3);width:min(78%,540px);padding:clamp(22px,3cqw,58px);color:var(--rh-white);text-shadow:0 1px 4px var(--lib-ink);}
.rr-nothing h3{font-size:clamp(18px,1.65cqw,30px);}
.rr-nothing svg{color:var(--lib-lemon);}
.rr-nothing p{color:var(--lib-cream);}
@container rhythm (max-width:880px){
 .rr-grid{grid-template-columns:minmax(0,1fr);}
 .rh-slate.rr-detail{position:static;grid-row:1;display:grid;grid-template-columns:35% minmax(0,1fr);}
 .rr-jacket strong{white-space:normal;overflow-wrap:anywhere;}
 .rr-jacket div{padding:var(--sp-2);}
}
@container rhythm (max-width:590px){
 .rh-slate.rr-detail{display:block;}
 .rr-select .rh-track-stamp{display:none;}
 .rr-nothing>div:last-child{width:100%;}
}
</style>
