<script setup>
import { onMounted, onBeforeUnmount, ref, computed } from 'vue';
import Icon from '../Icon.vue';
import RhythmVista from './RhythmVista.vue';
import { rhythm } from './useRhythm.js';
import { t } from '../../core/i18n.js';
import { label } from '../../core/rhythm/labels.js';
import { clock, MODES, barAt } from '../../core/rhythm/score.js';
const r=rhythm();
const view=ref(null);
const {game,summary:s,replay,passes}=r.result;
const {options:o,music}=game;
const earned=computed(()=>r.map.endings.filter(x=>!r.result.before.endings.includes(x)));
const old=computed(()=>r.result.old);
const stamp=computed(()=>game.replay?t('回放结束'):s.category==='practice'?t('练习记录'):s.cleared?t('演奏完成'):t('再试一次'));
function next(tab){r.leave();r.setTab(tab);}
function switchStyle(){
  next('library');
  if(!r.fixed||r.customAuto)r.setMode(MODES[(MODES.indexOf(o.mode)+1)%4]);
}
function onKey(e){
  if(e.code==='Escape'){e.preventDefault();next(r.tab);}
}
onMounted(()=>{view.value.focus();window.addEventListener('keydown',onKey,true);});
onBeforeUnmount(()=>window.removeEventListener('keydown',onKey,true));
</script>
<template>
  <div class="rh-finish rh-scope" data-rhythm-stage ref="view" tabindex="-1" role="dialog" aria-modal="true" :aria-label="stamp">
    <RhythmVista :scene="game.chart.scene"/>
    <section class="rh-result">
      <div class="rh-row">
        <span class="rh-eyebrow">{{game.replay?t('回放'):label(s.category)}} · {{label(o.mode)}} / {{label(o.level)}}</span>
        <button class="rh-btn icon text rh-push" :aria-label="t('关闭')" @click="next(r.tab)"><Icon name="close"/></button>
      </div>
      <h2>{{game.official?t(game.chart.title):game.chart.title}}</h2>
      <div class="rh-row rh-points">
        <b>{{s.score.toLocaleString()}}</b>
        <div><strong>{{stamp}}</strong><small v-if="r.result.personal&&s.category!=='practice'">{{t('个人最佳')}}</small>
          <small v-if="old">{{t('上次最佳')}} {{old.score.toLocaleString()}}</small></div>
      </div>
      <div class="rh-tallies">
        <div><small>{{label('accuracy')}}</small><strong>{{s.accuracy}}%</strong></div>
        <div><small>{{label('combo')}}</small><strong>{{s.best}}</strong></div>
        <div><small>{{t('节奏')}}</small><strong>{{s.beatAccuracy}}%</strong></div>
        <div v-if="s.pitchAccuracy!=null"><small>{{t('音高')}}</small><strong>{{s.pitchAccuracy}}%</strong></div>
        <div v-else><small>{{t('平均偏差')}}</small><strong>{{s.offset>0?'+':''}}{{s.offset}} ms</strong></div>
      </div>
      <div class="rh-strip">
        <span v-for="grade in ['perfect','good','ok','miss']" :key="grade">{{grade.toUpperCase()}} <b>{{s[grade]}}</b></span>
        <span class="rh-push">{{t('偏早')}} {{s.early}} · {{t('偏晚')}} {{s.late}}</span>
      </div>
      <p v-if="s.firstMiss>=0">{{t('首次失误')}} · {{t('小节')}} {{barAt(music,s.firstMiss).i+1}} · {{clock(s.firstMiss)}}</p>
      <p v-if="o.loop">{{t('循环轮次')}} {{passes}} · {{t('显示最后一轮')}}</p>
      <p v-if="s.choices.length||s.ending">{{t('演出路线')}}　{{s.choices.map(x=>label(x.route)).join(' → ')}} <span v-if="s.choices.at(-1)?.route!==s.ending">· {{label(s.ending)}}</span></p>
      <div v-if="s.segments.length>1" class="rh-flow">
        <p v-for="(part,i) in s.segments" :key="i">{{clock(part.start)}} · {{label(part.rule)}} / {{label(part.sound)}} · {{part.accuracy}}%</p>
      </div>
      <div class="rh-row" v-if="game.official&&s.category==='voyage'">
        <b>{{t('主线')}} {{r.map.main}} / 12</b><b>{{t('探索')}} {{r.map.all}} / 48</b>
        <span v-if="earned.length">{{t('新结局')}} · {{earned.map(label).join(' / ')}}</span>
        <span v-if="s.cleared&&o.hidden">{{t('隐藏挑战已完成')}}</span>
        <span v-if="!s.cleared">{{t('本关目标')}} ≥ {{game.chart.goal}}%</span>
      </div>
      <div class="rh-feedback" role="alert" v-if="r.result.error||r.error">{{r.result.error||r.error}}</div>
      <div class="rh-row">
        <button class="rh-btn primary" @click="r.retry()" :disabled="r.result.pending"><Icon name="refresh"/>{{game.replay?t('再看一次'):t('再来一局')}}</button>
        <button class="rh-btn" v-if="s.firstMiss>=0" @click="r.rehearse()">{{t('练习失误小节')}}</button>
        <button class="rh-btn" v-if="s.choices.length" @click="r.rehearse(true)">{{t('重试分支')}}</button>
        <button class="rh-btn" v-if="old" @click="r.watchPlay(old,true)">{{t('挑战最佳回放')}}</button>
        <button class="rh-btn" v-if="s.category==='voyage'" @click="next('world')">{{t('返回海图')}}</button>
        <button class="rh-btn text" v-if="!r.fixed&&!game.replay&&r.music.key===music.key" @click="switchStyle">{{t('换个玩法')}}</button>
        <button class="rh-btn text" v-if="!game.replay" @click="r.exportReplay(replay)">{{t('导出回放')}}</button>
        <button class="rh-btn text rh-push" @click="next(r.tab)">{{r.tab==='history'?t('返回记录'):t('返回选曲')}}</button>
      </div>
    </section>
  </div>
</template>
