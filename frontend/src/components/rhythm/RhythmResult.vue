<script setup>
import { difficultyLabel } from '../../core/rhythm/labels.js';
import { onMounted, onBeforeUnmount, ref, computed, nextTick } from 'vue';
import RhythmFinale from './RhythmFinale.vue';
import { goodHits } from '../../core/rhythm/evaluation.js';
import Icon from '../Icon.vue';
import RecitalDisc from './RecitalDisc.vue';
import { preset } from '../../core/rhythm/theme.js';
import { performanceReview, performanceMidi, challengeResult } from '../../core/rhythm/performance.js';
import { saveFile } from '../../core/rhythm/package.js';
import { rhythm } from './useRhythm.js';
import { t } from '../../core/i18n.js';
import { label } from '../../core/rhythm/labels.js';
import { clock, MODES, barAt } from '../../core/rhythm/score.js';
import { signed } from '../../core/rhythm/calibration.js';
const r=rhythm();
const view=ref(null);
const {game,summary:s,replay,passes}=r.result;
const {options:o,music}=game;
const detail=ref(false),tone=game.look?.theme||preset();
const gradeNames=computed(()=>({perfect:t('完美'),good:t('良好'),miss:t('错失')}));
const gradeCount=(data,key)=>key==='good'?goodHits(data):data[key];
async function setDetail(open){
  detail.value=open;
  if(!open)reviewing.value=false;
  await nextTick();
  view.value?.querySelector(open?'.rh-result .icon':'[data-review]')?.focus({preventScroll:true});
}
function chooseSong(){
  r.libraryReset++;
  next('library');
}
const reviewing=ref(false),page=ref(0),perPage=64;
const report=computed(()=>performanceReview(music,game.chart,replay,{summaryOnly:true}));
const pages=computed(()=>Math.ceil(report.value.phrases.length/perPage));
const phrases=computed(()=>report.value.phrases.slice(page.value*perPage,(page.value+1)*perPage));
const selectedPhrase=ref(-1);
const highlighted=computed(()=>phrases.value.find(p=>p.id===selectedPhrase.value)||phrases.value[0]);
function phraseLabel(p){
  const last=Math.min(music.bars.length,p.bar+4);
  const parts=[t('小节')+' '+(p.bar+1)+'–'+last,clock(Math.round(music.bars[p.bar].at))+'–'+clock(Math.min(music.length,Math.round(music.bars[last-1].end))),
    t('演奏准确率')+' '+p.accuracy+'%'];
  if(p.count>p.miss)parts.push(t('平均偏差')+' '+signed(p.offset),t('偏早')+' '+p.early,t('偏晚')+' '+p.late);
  if(p.holds)parts.push(t('松键平均偏差')+' '+signed(p.endOffset));
  if(p.miss)parts.push(t('错失')+' '+p.miss);
  return parts.join(' · ');
}
const comparison=computed(()=>game.ghost?performanceReview(music,game.chart,game.ghost,{summaryOnly:true}).phrases:null);
const phraseMap=computed(()=>new Map((comparison.value||[]).map(v=>[v.id,v.accuracy])));
const target=computed(()=>o.challenge?challengeResult(report.value,o.challenge,o.grade):null);
const player=ref(0),quantized=ref(false),issue=ref(''),pending=ref(false);
async function record(open=false){
  if(pending.value)return;
  pending.value=true;issue.value='';
  try{
    const bytes=performanceMidi(music,game.chart,replay,{quantize:quantized.value,player:player.value});
    const name=game.chart.title+' - '+(quantized.value?t('量化副本'):t('实奏'))+(player.value?' P'+player.value:'')+'.mid';
    if(!open)await saveFile(name,bytes);
    else{await r.app.importFiles([{name,bytes}]);r.leave();r.app.setView('edit');}
  }catch(e){if(e.message!=='canceled')issue.value=e.message;}
  finally{pending.value=false;}
}
async function editBar(bar){
  if(!await r.choose(game.bytes,{chart:game.original,official:game.official,assets:game.assets,title:music.title,
    sequence:music.sequence,manualBpm:music.manualBpm,recording:music.recording,tab:false}))return;
  r.o.from=Math.max(0,Math.round(music.bars[bar].at));r.leave();await r.draft('copy');
}
const old=computed(()=>r.result.old);
const stamp=computed(()=>game.replay?t('回放结束'):s.failed?t('演奏中断'):s.category==='practice'?t('练习记录'):s.cleared?t('演奏完成'):t('再试一次'));
function next(tab){r.leave();r.setTab(tab);}
function switchStyle(){
  next('library');
  if(!r.fixed||r.customAuto)r.setMode(MODES[(MODES.indexOf(o.mode)+1)%4]);
}
function onKey(e){
  if(e.code==='Escape'){e.preventDefault();e.stopPropagation();if(detail.value)setDetail(false);else next(r.tab);}
  if(e.code==='Tab'){
    const items=[...view.value.querySelectorAll('button:enabled,summary,input:enabled,select:enabled')].filter(x=>!x.closest("[inert]")&&x.getClientRects().length);
    const i=items.indexOf(document.activeElement);
    if(items.length&&(i===-1||i===0&&e.shiftKey||i===items.length-1&&!e.shiftKey)){
      e.preventDefault();items[e.shiftKey?items.length-1:0].focus();
    }
  }
}
onMounted(()=>{view.value.focus();window.addEventListener('keydown',onKey,true);});
onBeforeUnmount(()=>{window.removeEventListener('keydown',onKey,true);});
</script>
<template>
  <div class="rh-finish rh-scope" :class="{quiet:o.reduceMotion||game.feedback?.flash===false}" data-rhythm-stage ref="view" tabindex="-1" role="dialog" aria-modal="true" :aria-label="stamp">
    <RhythmFinale :inert="detail" @stop="next(r.tab)" @select="chooseSong" @retry="r.retry()" @more="setDetail(true)"/>
    <div v-if="detail" class="rr-shade" @click="setDetail(false)"/>
    <section v-if="detail" class="rh-result" :style="{'--rr-light':tone.keys[0].color,'--rr-gold':tone.holdColor||tone.keys[5].color}">
      <header class="rr-marquee">
        <RecitalDisc :index="tone.source" />
      <div class="rh-row">
        <span class="rh-eyebrow">{{game.replay?t('回放'):label(s.category)}} · {{label(o.mode)}} / {{difficultyLabel(o)}}</span>
        <button class="rh-btn icon text rh-push" :aria-label="t('关闭')" @click="setDetail(false)"><Icon name="close"/></button>
      </div>
      <h2>{{game.official?t(game.chart.title):game.chart.title}}</h2>
      <div class="rh-row rh-points">
        <b>{{s.score.toLocaleString()}}</b>
        <div><strong>{{stamp}}</strong><small v-if="s.score>0&&!s.failed&&r.result.personal&&s.category!=='practice'">{{t('个人最佳')}}</small>
          <small v-if="old">{{t('上次最佳')}} {{old.score.toLocaleString()}}</small></div>
      </div>
      </header>
      <div v-if="s.failed" class="rh-row rr-failure" role="status">
        <Icon name="target" :size="18"/>{{t('不容差错已触发')}}<span v-if="s.firstMiss>=0">{{t('小节')}} {{barAt(music,s.firstMiss).i+1}} · {{clock(s.firstMiss)}}</span>
        <button v-if="s.firstMiss>=0" class="rh-btn soft rh-push" @click="r.rehearse(false,barAt(music,s.firstMiss).i,'',.75)">{{t('慢练')}} 0.75×</button>
      </div>
      <div class="rh-tallies">
        <div><small>{{label('accuracy')}}</small><strong>{{s.accuracy}}%</strong></div>
        <div><small>{{label('combo')}}</small><strong>{{s.best}}</strong></div>
        <div><small>{{t('节奏')}}</small><strong>{{s.beatAccuracy}}%</strong></div>
        <div v-if="s.pitchAccuracy!=null"><small>{{t('音高')}}</small><strong>{{s.pitchAccuracy}}%</strong></div>
        <div v-else><small>{{t('平均偏差')}}</small><strong>{{s.offset>0?'+':''}}{{s.offset}} ms</strong></div>
      </div>
      <div class="rh-strip">
        <span v-for="grade in ['perfect','good','miss']" :key="grade">{{gradeNames[grade]}} <b>{{gradeCount(s,grade)}}</b></span>
        <span class="rh-push">{{t('偏早')}} {{s.early}} · {{t('偏晚')}} {{s.late}}</span>
      </div>
      <div v-if="s.tails" class="rh-strip">
        <b>{{t('长按尾判')}}</b>
        <span v-for="grade in ['perfect','good','miss']" :key="grade">{{gradeNames[grade]}} <b>{{gradeCount(s.tails,grade)}}</b></span>
        <span class="rh-push" v-if="s.tails.total>s.tails.miss">{{t('松键平均偏差')}} {{s.tails.offset>0?'+':''}}{{s.tails.offset}} ms</span>
      </div>
      <div v-if="s.players" class="rh-row">
        <span v-for="(v,i) in s.players" :key="i">P{{i+1}} · {{v.accuracy}}% · {{v.best}} {{t('连击')}} · {{v.miss}} MISS</span>
      </div>
      <p v-if="s.expression!=null">{{t('指挥表现力')}} {{s.expression}}%</p>
      <div v-if="target" class="rh-row">
        {{t('乐句挑战')}} · {{target.count?(target.percent+'% / '+target.threshold+'%'):t('当前片段没有适用动作')}}
        <button class="rh-btn" v-if="target.passed&&o.grade<3" @click="r.rehearse(false,barAt(music,o.from).i,'',o.speed,o.grade+1)">{{t('下一级')}}</button>
      </div>
      <details v-if="!o.auto" class="rh-write rh-review" @toggle="reviewing=$event.target.open">
        <summary>{{t('乐句复盘与回录')}}</summary>
        <template v-if="reviewing">
        <div v-if="pages>1" class="rh-row">
          <button class="rh-btn text" :disabled="page===0" @click="page--">{{t('上一页')}}</button>
          <span aria-live="polite">{{page+1}} / {{pages}}</span>
          <button class="rh-btn text" :disabled="page+1>=pages" @click="page++">{{t('下一页')}}</button>
        </div>
        <div class="rh-phrases">
          <button v-for="p in phrases" :key="p.id" @click="r.rehearse(false,p.bar,'',null,null,4)"
            :class="{highlight:p===highlighted}" @focus="selectedPhrase=p.id" @pointerenter="selectedPhrase=p.id"
            :title="phraseLabel(p)" :aria-label="t('练习')+' · '+phraseLabel(p)">
            <i :style="{height:Math.max(4,p.accuracy)+'%'}"></i>
            <em v-if="phraseMap.has(p.id)" :style="{bottom:phraseMap.get(p.id)+'%'}"></em>
          </button>
        </div>
        <p class="rr-phrase" v-if="highlighted" data-phrase-timing>{{phraseLabel(highlighted)}}</p>
        <p v-if="comparison">{{t('金线表示幽灵回放的乐句准确率')}}</p>
        <div class="rh-row rh-lanes">
          <div v-for="(x,i) in report.lanes" :key="i"><b>{{game.keys[i]?.replace('Key','')}}</b> {{x.accuracy}}%
            <small>{{t('偏早')}} {{x.early}} · {{t('偏晚')}} {{x.late}}</small>
            <small v-if="x.holds">{{t('松开')}} {{x.endOffset}} ms</small>
          </div>
        </div>
        <div class="rh-row" v-for="x in report.worst.filter(v=>v.accuracy<100).slice(0,4)" :key="x.bar">
          <span>{{t('小节')}} {{x.bar+1}} · {{x.accuracy}}%</span>
          <button class="rh-btn text" @click="r.rehearse(false,x.bar,'',.75)">{{t('慢练')}}</button>
          <template v-if="game.keys.length===6">
            <button class="rh-btn text" @click="r.rehearse(false,x.bar,'left')">{{t('左手')}}</button>
            <button class="rh-btn text" @click="r.rehearse(false,x.bar,'right')">{{t('右手')}}</button>
          </template>
          <button class="rh-btn text" @click="editBar(x.bar)">{{t('编辑副本')}}</button>
        </div>
        <div class="rh-row" v-if="report.hasNotes">
          <select v-if="s.players" v-model.number="player" :aria-label="t('导出声部')"><option value="0">{{t('全部声部')}}</option><option value="1">P1</option><option value="2">P2</option></select>
          <label><input v-model="quantized" type="checkbox">{{t('量化副本')}}</label>
          <button class="rh-btn" :disabled="pending" @click="record()">{{t('导出演奏 MIDI')}}</button>
          <button class="rh-btn" :disabled="pending" @click="record(true)">{{t('送入工作台')}}</button>
        </div>
        <p role="alert" v-if="issue">{{issue}}</p>
        </template>
      </details>
      <p v-if="s.firstMiss>=0&&!s.failed">{{t('首次失误')}} · {{t('小节')}} {{barAt(music,s.firstMiss).i+1}} · {{clock(s.firstMiss)}}</p>
      <p v-if="o.loop">{{t('循环轮次')}} {{passes}} · {{t('显示最后一轮')}}</p>
      <p v-if="s.choices.length||s.ending">{{t('演出路线')}}　{{s.choices.map(x=>label(x.route)).join(' → ')}} <span v-if="s.choices.at(-1)?.route!==s.ending">· {{label(s.ending)}}</span></p>
      <div v-if="s.segments.length>1" class="rh-flow">
        <p v-for="(part,i) in s.segments" :key="i">{{clock(part.start)}} · {{label(part.rule)}} / {{label(part.sound)}} · {{part.accuracy}}%</p>
      </div>
      <div class="rh-feedback" role="alert" v-if="r.result.error||r.error">{{r.result.error||r.error}}</div>
      <div class="rh-row rr-actions">
        <button class="rh-btn primary" @click="r.retry()" :disabled="r.result.pending"><Icon name="refresh"/>{{game.replay?t('再看一次'):t('再来一局')}}</button>
        <button class="rh-btn" v-if="s.firstMiss>=0" @click="r.rehearse()">{{t('练习失误小节')}}</button>
        <button class="rh-btn" v-if="s.choices.length" @click="r.rehearse(true)">{{t('重试分支')}}</button>
        <button class="rh-btn" v-if="old" @click="r.watchPlay(old,true)">{{t('挑战最佳回放')}}</button>
        <button class="rh-btn text" v-if="!r.fixed&&!game.replay&&r.music.key===music.key" @click="switchStyle">{{t('换个玩法')}}</button>
        <button class="rh-btn text" v-if="!game.replay" @click="r.exportReplay(replay)">{{t('导出回放')}}</button>
        <button class="rh-btn text rh-push" @click="next(r.tab)">{{r.tab==='history'?t('返回记录'):r.tab==='library'?t('返回选曲'):t('返回')}}</button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.rh-finish:before{display:none;}
.rr-shade{position:absolute;inset:0;z-index:2;background:color-mix(in srgb,var(--rh-deep) 68%,transparent);}
.rh-finish .rh-result{position:relative;z-index:3;}
.rh-finish .rh-result{
  --pad:clamp(16px,2.7vw,28px);max-height:94vh;overscroll-behavior:contain;
  width:min(96vw,805px);padding:0 var(--pad);gap:var(--sp-3);
  border:1px solid color-mix(in srgb,var(--rr-light) 45%,var(--hairline));
}
.rh-result>*{flex:none;}
.rh-phrases button.highlight{outline:2px solid var(--rh-gold);outline-offset:-2px;}
.rh-phrases button.highlight i{background:var(--rh-main);}
.rr-phrase{line-height:1.5;font-variant-numeric:tabular-nums;overflow-wrap:anywhere;}
.rr-marquee{
  position:relative;isolation:isolate;overflow:hidden;display:grid;grid-template-columns:minmax(0,1fr);gap:var(--sp-2);
  color:var(--rh-white);margin:0 calc(-1 * var(--pad));padding:15px var(--pad) 19px;
  background:radial-gradient(ellipse at 85% 30%,color-mix(in srgb,var(--rr-gold) 18%,transparent),transparent 70%),linear-gradient(100deg,var(--rh-deep),var(--rh-pad));
}
.rr-marquee::before{content:'';position:absolute;inset:0;z-index:-1;background:url('../../assets/recital/Paper001.jpg') center/cover;mix-blend-mode:soft-light;opacity:.48;}
.rr-marquee .rc-disc{position:absolute;z-index:-1;right:10%;top:50%;transform:translateY(-50%);width:clamp(170px,32%,268px);outline:1px solid var(--rr-gold);outline-offset:7px;}
.rr-marquee h2{color:var(--rh-white);font:660 clamp(21px,3.2vw,33px)/1.3 var(--font-ui);letter-spacing:.02em;max-width:58%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.rr-marquee :is(.rh-eyebrow,small,.rh-btn.text){color:var(--rh-ice);}
.rr-marquee .rh-eyebrow{max-width:60%;}
.rr-marquee .rh-points{max-width:62%;color:var(--rr-light);gap:var(--sp-1) calc(var(--sp-4) + var(--sp-1));}
.rr-marquee .rh-points b{font:650 clamp(39px,5.4vw,56px)/1.16 "Segoe UI",Arial,sans-serif;letter-spacing:.01em;font-variant-numeric:tabular-nums;}
.rr-marquee .rh-points strong{font-size:var(--fs-lg);color:var(--rr-gold);}
.rh-result .rh-tallies{gap:0;padding:5px 0;}
.rh-tallies>div{text-align:center;}
.rh-tallies>div+div{border-left:1px solid var(--hairline);}
.rh-tallies strong{font:600 clamp(19px,2.6vw,28px)/1.2 "Segoe UI",Arial,sans-serif;letter-spacing:.03em;color:var(--rh-main);font-variant-numeric:tabular-nums;}
.rh-result .rh-strip{padding:10px 16px;gap:var(--sp-2) var(--sp-5);}
.rh-strip b{font-size:var(--fs-md);margin-left:3px;color:var(--ink);}
.rr-actions{position:sticky;bottom:0;background:var(--canvas);padding:13px 0 16px;border-top:1px solid var(--hairline);z-index:2;}
.rr-actions button{min-height:36px;}
@keyframes rr-open{from{translate:0 10px;opacity:.18;scale:.987;}to{translate:0;opacity:1;scale:1;}}
@keyframes rr-veil{from{opacity:0;}to{opacity:1;}}
@keyframes rr-turn{from{transform:translateY(-50%) rotate(-23deg);}to{transform:translateY(-50%) rotate(0deg);}}
@media(prefers-reduced-motion:no-preference){
  .rh-finish:not(.quiet) .rr-shade{animation:rr-veil .18s ease-out;}
  .rh-finish:not(.quiet) .rh-result{animation:rr-open .24s cubic-bezier(.18,.78,.24,1);}
  .rh-finish:not(.quiet) .rr-marquee .rc-disc{animation:rr-turn .52s cubic-bezier(.18,.78,.24,1);}
}
@media(max-width:580px){
  .rr-marquee .rc-disc{right:-10%;opacity:.57;}
  .rr-marquee :is(.rh-eyebrow,h2,.rh-points){max-width:78%;}
  .rh-tallies{grid-template-columns:repeat(2,minmax(0,1fr));row-gap:calc((var(--sp-2) + var(--sp-3)) / 2)!important;}
  .rr-actions{position:static;}
}
</style>
