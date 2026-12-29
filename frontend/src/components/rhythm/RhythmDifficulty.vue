<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {useLevelSwipe} from './useLevelSwipe.js';
import { t } from '../../core/i18n.js';
import { LEVELS, clock } from '../../core/rhythm/score.js';
import { levelOf } from '../../core/rhythm/difficulty.js';
import { BANDS, bandOf, completionText } from '../../core/rhythm/evaluation.js';
import { previewBands } from '../../core/rhythm/library.js';
import LibraryNote from './LibraryNote.vue';
import RecitalCoin from './RecitalCoin.vue';
import RhythmMedal from './RhythmMedal.vue';
import { label } from '../../core/rhythm/labels.js';
import { rhythm } from './useRhythm.js';
import LibraryStars from './LibraryStars.vue';
import LibraryCover from './LibraryCover.vue';
import RhythmDialog from './RhythmDialog.vue';
import Icon from '../Icon.vue';

const props=defineProps({track:{type:Object,required:true},grades:{type:Map,required:true},advanced:Boolean});
const emit=defineEmits(['back','play','advanced','devices','lanes']);
const r=rhythm(),o=r.o;
const panel=ref(null),preferences=ref({}),pairing=ref(false),duet=ref('');
const claimed=computed(()=>r.rewardFor(r.music?.key));
const rewardTip=computed(()=>t('完成率达到 50% 可领取该档及未领的低档奖励，四键与六键共享。'));
const {drag:swipe,preview:aim}=useLevelSwipe(r);
const current=computed(()=>levelOf(o.level));
const band=computed(()=>bandOf(current.value));
const ready=computed(()=>r.chart&&!r.loading&&!r.preparing&&!r.run&&!r.result);
const multiplayer=computed(()=>o.entry==='free'&&r.keys.length===6&&!!o.duet);
const canPair=computed(()=>!!r.isAuto()||r.keys.length===6);
const options=computed(()=>({hands:t('左右手分工'),melody:t('主奏与伴奏'),bass:t('旋律与低音')}));
const modes=computed(()=>[
  o.noteMode==='easy'&&{id:'easy',title:t('简易音符')},
  o.noteMode==='hard'&&{id:'hard',title:t('困难音符')},
  o.noMiss&&{id:'noMiss',title:t('不容差错')},
  o.veil&&{id:'veil',title:t('谱面干扰')}
].filter(Boolean));
const cards=computed(()=>previewBands(props.grades,current.value,o.rawNotes,
  r.fixed?Infinity:claimed.value,preferences.value));
watch(()=>r.active&&r.tab==='library',active=>{if(!active)pairing.value=false;});
watch([current,()=>r.music?.key,()=>r.keys.length,()=>o.mode],([level,key,lanes,mode],previous)=>{
  if(previous&&(previous[1]!==key||previous[2]!==lanes||previous[3]!==mode))preferences.value={};
  preferences.value[bandOf(level)]=level;
},{immediate:true});
function choose(level){
  if(r.loading||o.rawNotes)return;
  o.level=String(levelOf(level));
}
function focusCard(){
  panel.value?.querySelector('.ld-card.current')?.focus({preventScroll:true});
}
function start(){
  if(ready.value)emit('play');
}
function partners(){
  if(r.loading||r.preparing||!canPair.value)return;
  r.stopListening();
  duet.value=o.duet||'hands';
  pairing.value=true;
}
async function savePair(devices=false){
  if(duet.value){
    r.setEntry('free');
    o.hand='';
    if(r.keys.length!==6)emit('lanes',6);
    if(!['keyboard','midi'].includes(o.device))o.device='keyboard';
  }
  o.duet=duet.value;
  pairing.value=false;
  if(devices){await nextTick();emit('devices');}
}
function settings(page){
  r.stopListening();r.settingsPage=page;
}
function key(e){
  if(swipe.active)return;
  if(!r.active||r.tab!=='library'||r.run||r.result||r.settingsPage||props.advanced||r.pending||pairing.value||
     e.defaultPrevented||e.ctrlKey||e.metaKey||e.altKey||e.shiftKey||e.isComposing||
     document.querySelector('dialog[open],[aria-modal=true]')||
     e.target.closest?.('input,textarea,select,[contenteditable=true]'))return;
  if(e.target!==document.body&&!panel.value?.contains(e.target))return;
  const step=({ArrowLeft:-1,KeyW:-1,ArrowRight:1,KeyS:1})[e.code];
  let action;
  if(step)action=()=>{
    const next=(band.value+step+BANDS.length)%BANDS.length;
    choose(cards.value[next].level);
    nextTick(focusCard);
  };
  else if(e.code==='ArrowUp'||e.code==='ArrowDown')action=()=>choose(Math.min(15,Math.max(1,current.value+(e.code==='ArrowUp'?1:-1))));
  else if(e.code==='Escape')action=()=>emit('back');
  else if(e.code==='KeyF')action=start;
  else if(e.code==='KeyR')action=partners;
  if(!action)return;
  e.preventDefault();e.stopImmediatePropagation();
  if(!e.repeat||e.code.startsWith('Arrow'))action();
}
onMounted(()=>{
  panel.value?.focus({preventScroll:true});
  window.addEventListener('keydown',key,true);
});
onBeforeUnmount(()=>window.removeEventListener('keydown',key,true));
</script>
<template>
  <section ref="panel" class="ld-page" :class="{still:o.reduceMotion}" :aria-label="t('选择难度')" tabindex="-1">
    <div class="ld-record" aria-hidden="true"></div>
    <div class="ld-plate" aria-hidden="true"><LibraryCover :item="track"/></div>
    <svg class="ld-lines" aria-hidden="true" viewBox="0 0 1440 160" preserveAspectRatio="none">
      <g stroke="currentColor" stroke-width=".75" fill="none">
        <path v-for="i in 5" :key="i" :d="'M-30 '+(46+i*4)+' C390 '+(-146+i*12)+' 996 '+(290-i*8)+' 1490 '+(24+i*5)"/>
      </g>
      <circle v-for="i in 75" :key="i" :cx="(719*i*i+39*i)%1440" :cy="(1273*i+5)%146" :r="i%4===0?1.4:.64"/>
      <path d="M174 101Q180 100 181 89Q182 100 191 101Q182 102 181 113Q180 102 174 101 M1121 68Q1129 67 1130 56Q1131 67 1141 68Q1131 69 1130 80Q1129 69 1121 68"/>
    </svg>
    <header class="ld-heading">
      <h2 :title="track.title">{{track.title}}</h2>
      <span>{{clock(r.music.length)}}</span>
    </header>
    <div class="ld-switches">
      <div class="ld-lanes" role="group" :aria-label="t('键数')">
        <button v-for="n in [4,6]" :key="n" :aria-pressed="r.keys.length===n" :disabled="!r.isAuto()||r.loading||r.preparing" @click="emit('lanes',n)">{{n}}K</button>
      </div>
      <button class="ld-round" :title="r.listening?t('停止试听'):t('试听')" :aria-label="r.listening?t('停止试听'):t('试听')" :aria-pressed="!!r.listening" :disabled="!ready" @click="r.audition()"><Icon :name="r.listening?'stop':'play'" :size="14"/></button>
      <button class="ld-round" :title="t('演奏与练习')" :aria-label="t('演奏与练习')" @click="emit('advanced')"><Icon name="sliders" :size="16"/></button>
    </div>
    <div class="ld-tools">
      <button class="ld-round" :title="t('设置')" :aria-label="t('设置')" @click="settings('basic')"><Icon name="gear" :size="19"/></button>
      <button class="ld-round" :title="t('演奏指南')" :aria-label="t('演奏指南')" @click="r.showGuide()"><b>i</b></button>
      <button class="ld-round ld-back" :title="t('返回')+' · Esc'" :aria-label="t('返回')" aria-keyshortcuts="Escape" @click="emit('back')"><Icon name="undo" :size="19"/></button>
    </div>
    <div class="ld-deck" @pointerdown="swipe.down" :style="{'--active':band}" role="group" :aria-label="t('选择难度')">
      <button v-for="(entry,index) in cards" :key="entry.title" class="ld-card" :data-rank="entry.level" :class="{aimed:aim===+entry.level,current:band===index,raw:entry.raw}"
              :aria-pressed="index===band" :data-band="index" :style="{'--order':index}" :title="t(entry.title)+' · Lv.'+entry.min+'–'+entry.max"
              :disabled="o.rawNotes||r.loading" @click="choose(entry.level)">
        <div class="ld-paper">
          <svg class="ld-trim" viewBox="0 0 215 323" preserveAspectRatio="none" aria-hidden="true">
            <g fill="none" stroke="currentColor" stroke-width="1.6">
              <rect x="5" y="5" width="205" height="313" rx="9"/>
              <path v-for="n in 5" :key="n" :d="'M-3 '+(215+4*n)+' Q41 '+(239+4*n)+' 111 '+(207+4*n)+' T224 '+(204+n*5)"/>
              <path d="M1 292Q52 279 77 299T164 301T215 274M2 271Q37 314 66 291Q75 279 95 296T162 311T215 298" stroke-width="2.3"/>
            </g>
            <g v-for="side in [0,1]" :key="side" :transform="side?'translate(215,0) scale(-1,1)':''">
              <path d="M5 65V12Q10-5 23 8L31 24L20 18Q17 5 9 13Q4 21 18 30L13 34Q4 28 5 21ZM5 35L12 42L5 54L0 42Z"/>
              <path d="M6 318V300Q24 287 39 305Q24 299 19 308L53 318H41L19 314Q10 313 6 318Z"/>
            </g>
          </svg>
          <strong class="ld-title">{{t(entry.title)}} <small v-if="!entry.raw">{{label(String(entry.level))}}</small></strong>
          <span class="ld-sign" aria-hidden="true"><LibraryNote class="ld-mark" :index="index"/></span>
          <span v-if="entry.reward" class="ld-reward" :class="{corner:entry.record}" :title="rewardTip" :aria-label="entry.reward+' '+t('千音币')+' · '+rewardTip"><RecitalCoin/>+{{entry.reward}}</span>
          <span class="ld-result" v-if="entry.record">
            <b>{{entry.record.score}}</b> ({{completionText(entry.record)}})
          </span>
          <span class="ld-rating" :data-rank="entry.rating">
            <i v-if="entry.rating>=0">♪</i>{{t(entry.caption)}}
          </span>
          <span class="ld-stars">
            <em v-if="entry.raw">{{t('原样演奏')}}</em>
            <LibraryStars v-if="!entry.raw" :key="entry.level" :count="entry.level"/>
          </span>
        </div>
      </button>
    </div>
    <div class="ld-levels" @pointerdown="swipe.down" role="group" :aria-label="t('调整难度')">
      <button v-if="o.rawNotes" class="ld-original" @click="o.rawNotes=false">{{t('原样演奏')}} · {{t('调整难度')}}</button>
      <template v-else>
        <em v-if="o.adaptive">{{t('动态难度')}}</em>
        <button v-for="level in LEVELS" :key="level" :data-level="level" :class="{aimed:aim===+level}" :aria-pressed="+level===current"
                :aria-label="label(level)" :title="t(BANDS[bandOf(level)].title)+' · '+label(level)"
                :disabled="r.loading" @click="choose(level)">{{level}}</button>
      </template>
    </div>
    <button class="ld-mods" :title="t('特化')" @click="settings('mods')">
      <span>{{t('本局使用特化')}}</span>
      <span v-if="!modes.length">{{t('未启用')}}</span>
      <i v-for="mode in modes" :key="mode.id" :title="mode.title" :aria-label="mode.title" :class="mode.id">
        <RhythmMedal :kind="mode.id"/>
      </i>
    </button>
    <p class="ld-tip">{{r.isAuto()?t('特化应用于所有曲谱的演奏，可在设置中调整'):t('手工谱跟随作者变体，原样演奏保留全部动作。')}}</p>
    <footer class="ld-cta" :class="{'rh-launch':!advanced}">
      <button :disabled="!canPair||r.loading||r.preparing" :aria-pressed="multiplayer" :title="canPair?t('多人演奏')+' · R':t('双人合奏使用六键自由演奏。')" @click="partners">
        <i>
          <svg viewBox="0 0 30 30" aria-hidden="true"><circle cx="10" cy="9" r="4"/><circle cx="21" cy="11" r="3"/>
            <path d="M2 18Q10 9 18 18L13 27H7ZM17 16Q23 12 28 17L24 25H18L20 18Z"/>
          </svg>
          <kbd>R</kbd>
        </i>
        {{multiplayer&&options[o.duet]||t('多人演奏')}}
      </button>
      <button class="play" :disabled="!ready" :title="t('开始演奏')+' · F'" @click="start">
        <i><b></b><kbd>F</kbd></i>
        {{o.loop?t('循环练习'):o.entry==='ranked'?t('开始挑战'):t('开始演奏')}}
      </button>
    </footer>
    <RhythmDialog v-if="pairing" :title="t('多人演奏')" @close="pairing=false">
      <p>{{t('双人合奏使用六键自由演奏。')}}</p>
      <label class="rh-field">{{t('双人合奏')}}
        <select v-model="duet" data-pair>
          <option value="">{{t('关闭')}}</option>
          <option v-for="(title,id) in options" :key="id" :value="id">{{title}}</option>
        </select>
      </label>
      <p>{{t('在按键与校准中设置第二组键位或第二台 MIDI 设备。合奏单独计分。')}}</p>
      <div class="rh-row">
        <button class="rh-btn" :disabled="!duet" @click="savePair(true)">{{t('按键与校准')}}</button>
        <button class="rh-btn primary rh-push" @click="savePair()">{{t('保存')}}</button>
      </div>
    </RhythmDialog>
  </section>
</template>

<style scoped>
:global(.rh-page:has(.lv-host[data-screen=difficulty])>.rh-toolbar){display:none;}
.ld-page{
  --ink-note:var(--ink);
  --lit:var(--hall-action);
  --hair:var(--hall-edge);
  --glass:color-mix(in srgb,var(--lib-grain) 48%,transparent);
  --shadow:var(--hall-depth);
  --dot:clamp(29px,min(2.85cqw,4.7cqh),78px);
  --tiny:clamp(11px,min(1cqw,1.82cqh),21px);
  --small:clamp(12px,min(1.2cqw,2.1cqh),25px);
  --large:clamp(14px,min(1.5cqw,2.5cqh),33px);
  --card-w:min(17.3cqw,25.4cqh);
  --card-h:min(25.8cqw,37.8cqh);
  position:relative;isolation:isolate;width:100%;height:100%;overflow:hidden;
  background:var(--hall-background);
  color:var(--ink);font-size:var(--small);line-height:1.26;outline:none;
}
.ld-page::before,.ld-page::after{content:'';position:absolute;pointer-events:none;inset:0;z-index:-4;}
.ld-page::before{
  background:radial-gradient(ellipse at 50% 10%,color-mix(in srgb,var(--accent) 22%,transparent),transparent 68%),
    linear-gradient(160deg,color-mix(in srgb,var(--accent2) 8%,transparent),transparent 61%);
}
.ld-page::after{
  background:radial-gradient(color-mix(in srgb,var(--accent) 22%,transparent) .8px,transparent 1px) center / 6px 6px;
  mask-image:linear-gradient(transparent 79%,currentColor);
}
.ld-record,.ld-plate,.ld-heading,.ld-deck,.ld-levels,.ld-mods,.ld-tip,.ld-cta{
  position:absolute;left:50%;transform:translateX(-50%);
}
.ld-record{opacity:.19;
  width:max(94cqw,125cqh);height:155%;top:14.5%;border-radius:50%;transform:translate(-50%,-50%);z-index:-3;
  border:1px solid var(--hair);box-shadow:0 0 13px var(--hair);overflow:hidden;
  background:
    repeating-radial-gradient(ellipse closest-side,transparent 0 2px,var(--glass) 3px,transparent 4.3px),
    radial-gradient(ellipse closest-side,var(--lib-grain) 24%,transparent 48%,var(--glass) 71%,transparent),
    conic-gradient(from -9deg,var(--lib-grain),var(--lib-groove) 14%,var(--lib-record) 25%,var(--lib-grain) 44%,var(--lib-record) 52%,var(--lib-groove) 67%,var(--lib-grain) 79%,var(--lib-grain));
}
.ld-record::before,.ld-record::after{content:'';position:absolute;inset:0;pointer-events:none;}
.ld-record::before{opacity:.62;background:url('../../assets/recital/Metal048A.jpg') center/cover;mix-blend-mode:soft-light;}
.ld-record::after{
  inset:27.5%;border:1px solid var(--hair);border-radius:50%;opacity:.55;
  box-shadow:0 0 0 24cqh var(--glass),0 0 0 calc(24cqh + 1px) var(--hair);
}
.ld-plate{
  top:14.5%;transform:translate(-50%,-50%);width:min(33cqw,51.5cqh);aspect-ratio:1;
  z-index:-2;overflow:hidden;isolation:isolate;border-radius:50%;border:clamp(3px,.4cqw,12px) solid var(--hall-edge);
  box-shadow:0 0 0 .5cqh var(--hall-rim),0 0 0 1.6cqh var(--hall-glass),0 0 0 calc(1.6cqh + 1px) var(--hall-rim);
  filter:saturate(.9);
}
.ld-plate::after{position:absolute;content:'';inset:0;background:radial-gradient(ellipse at 50% 50%,var(--glass),color-mix(in srgb,var(--lib-grain) 16%,transparent)),var(--glass);}
.ld-lines{position:absolute;bottom:0;left:0;z-index:-1;width:100%;height:18%;color:var(--accent);fill:currentColor;opacity:.08;}
.ld-heading{color:var(--rh-white);width:51%;top:8%;text-align:center;text-shadow:0 2px 7px var(--lib-grain);}
.ld-heading::before{
  content:'';position:absolute;inset:-.9em -1.2em;pointer-events:none;z-index:-1;
  background:radial-gradient(ellipse closest-side,color-mix(in srgb,var(--lib-grain) 74%,transparent),transparent);
}
.ld-heading h2{
  margin:auto;max-width:100%;font-size:clamp(20px,min(2.22cqw,3.8cqh),45px);
  text-overflow:ellipsis;white-space:nowrap;overflow:hidden;font-weight:710;line-height:1.2;
}
.ld-heading span{
  display:block;font-size:var(--large);font-weight:700;color:var(--lib-cream);margin-top:.6cqh;
  font-variant-numeric:tabular-nums;
}
.ld-heading span::before{
  content:'';display:block;width:min(90%,39cqh);margin:0 auto .5cqh;height:1px;
  background:linear-gradient(90deg,transparent,var(--hair),var(--lib-parchment),var(--hair),transparent);
}
.ld-page button{
  display:inline-flex;align-items:center;justify-content:center;gap:var(--sp-2);color:inherit;
  padding:0;margin:0;border:none;background:none;font-weight:650;line-height:1.2;
  transition:filter var(--dur-2),transform var(--dur-2),box-shadow var(--dur-2),background var(--dur-2);
}
.ld-page button:focus-visible{outline:2px solid var(--lib-lemon);outline-offset:4px;}
.ld-page button:not(:disabled):hover{filter:brightness(1.13);}
.ld-switches,.ld-tools{position:absolute;top:2.4%;display:flex;align-items:center;gap:clamp(var(--sp-2),1cqw,var(--sp-5));}
.ld-switches{left:2.7%;}
.ld-tools{right:2.7%;gap:clamp(var(--sp-3),1.55cqw,var(--sp-6));}
.ld-page .ld-round{
  width:var(--dot);height:var(--dot);background:var(--surface);border-radius:50%;color:var(--ink);
  box-shadow:var(--shadow);font-size:var(--large);
}
.ld-round svg{width:55%;height:55%;stroke-width:2.4;}
.ld-round b{font-family:Georgia,serif;font-size:1.3em;font-weight:700;}
.ld-page .ld-back{outline:4px solid var(--hair);}
.ld-page .ld-round[aria-pressed=true]{color:var(--on-accent);background:var(--hall-action);}
.ld-lanes{
  display:flex;gap:1px;padding:2px;height:var(--dot);
  background:var(--surface);border:1px solid var(--hair);border-radius:var(--r-pill);
}
.ld-lanes button{font-size:var(--tiny);min-width:var(--dot);padding-inline:5px;border-radius:var(--r-pill);}
.ld-lanes button[aria-pressed=true]{color:var(--on-accent);background:var(--hall-action);}
.ld-deck{
  --slot-gap:calc(var(--sp-1) + var(--card-w) * .108);
  width:max-content;height:var(--card-h);top:46.4%;transform:translate(-50%,-50%);display:flex;
  align-items:center;justify-content:center;gap:var(--slot-gap);padding-inline:1.1cqw;
}
.ld-deck::before{
  content:'';position:absolute;pointer-events:none;left:1.1cqw;top:-4%;width:var(--card-w);height:106%;
  transform:translateX(calc(var(--active) * (100% + var(--slot-gap))));border-radius:var(--r-md);
  box-shadow:0 .8cqh 5.2cqh color-mix(in srgb,var(--accent) 29%,transparent);
  background:linear-gradient(176deg,var(--hall-rim),transparent 64%);
}
.ld-deck .ld-card{
  --tone:var(--accent);
  --detail:color-mix(in srgb,var(--tone) 52%,var(--ink));
  --tint:color-mix(in srgb,var(--tone) 11%,var(--surface));
  --accent-line:color-mix(in srgb,var(--tone) 21%,var(--hall-edge));
  position:relative;isolation:isolate;width:var(--card-w);height:100%;border-radius:var(--r-md);padding:1px;
  text-align:center;color:var(--ink-note);background:var(--accent-line);
  box-shadow:0 1.1cqh 3cqh -1.65cqh color-mix(in srgb,var(--lib-grain) 27%,transparent),var(--shadow);
}
.ld-card[data-band="0"]{--tone:var(--lib-sage);}
.ld-card[data-band="1"]{--tone:var(--lib-bay);}
.ld-card[data-band="2"]{--tone:var(--lib-evening);}
.ld-card[data-band="3"]{--tone:var(--lib-rose);}
.ld-deck .ld-card:enabled:hover{transform:translateY(-.55cqh);filter:none;background:var(--detail);}
.ld-deck .ld-card:disabled{opacity:.63;}
.ld-deck .ld-card.current,.ld-deck .ld-card.current:enabled:hover{
  --accent-line:color-mix(in srgb,var(--accent) 32%,var(--hall-edge));
  opacity:1;transform:translateY(-.55cqh) scale(1.05);background:linear-gradient(145deg,var(--accent),var(--accent2) 43%,var(--accent) 76%);padding:2px;
  box-shadow:0 0 0 3px var(--hall-rim),0 1.4cqh 3.3cqh -1.5cqh color-mix(in srgb,var(--accent) 43%,transparent);
}
.ld-deck .ld-card:enabled:active{transform:scale(.99);}
.ld-card.current::after{
  content:'';position:absolute;pointer-events:none;bottom:-1px;left:9%;width:82%;height:2px;
  border-radius:var(--r-pill);background:linear-gradient(90deg,transparent,var(--accent2),var(--rh-white),var(--accent2),transparent);
  box-shadow:0 1px 9px var(--accent2);
}
.ld-card.current::before{
  content:'';position:absolute;pointer-events:none;border-radius:var(--r-pill);z-index:1;
  top:0;width:24%;height:clamp(3px,.4cqh,6px);background:var(--accent);
}
.ld-card .ld-paper{
  position:relative;flex:1;height:100%;min-width:0;isolation:isolate;overflow:hidden;border-radius:calc(var(--r-md) - 1px);
  background:radial-gradient(ellipse 85% 58% at 50% 27%,var(--tint),transparent),var(--surface);
}
.ld-card.current .ld-paper{
  background:radial-gradient(ellipse at 50% 32%,color-mix(in srgb,var(--tone) 21%,transparent),transparent 59%),
    linear-gradient(165deg,var(--hall-wash),var(--surface) 68%,var(--tint));
}
.ld-paper::before,.ld-paper::after{content:'';position:absolute;inset:0;pointer-events:none;z-index:-1;}
.ld-paper::before{background:url('../../assets/recital/Paper001.jpg') center/cover;opacity:.22;mix-blend-mode:soft-light;}
.ld-paper::after{
  background:linear-gradient(110deg,transparent 34%,color-mix(in srgb,var(--rh-white) 32%,transparent) 48%,transparent 59%);opacity:0;
}
.ld-card.current .ld-trim{opacity:.17;}
.ld-card.current .ld-title small{color:var(--hall-link);}
.ld-card.current .ld-sign{
  background:radial-gradient(closest-side,var(--surface) 34%,var(--tint) 72%,transparent 76%),
    conic-gradient(from 17deg,var(--accent2),var(--surface),var(--tone),var(--surface),var(--accent2));
}
.ld-card.current .ld-rating{background:color-mix(in srgb,var(--grade) 11%,var(--surface));}
.ld-card .ld-title,.ld-card .ld-rating,.ld-card .ld-result{overflow:hidden;text-overflow:ellipsis;max-width:96%;}
.ld-card .ld-result{width:96%;}
.ld-trim{pointer-events:none;position:absolute;inset:0;height:100%;width:100%;color:var(--detail);fill:currentColor;opacity:.085;}
.ld-title,.ld-sign,.ld-result,.ld-rating,.ld-stars{position:absolute;left:50%;transform:translateX(-50%);}
.ld-title{top:7.4%;max-width:96%;font-size:var(--large);font-weight:720;white-space:nowrap;}
.ld-title small{font-size:var(--tiny);font-weight:640;color:var(--detail);margin-left:.1em;}
.ld-sign{
  position:absolute;isolation:isolate;top:19.3%;width:49%;aspect-ratio:1;border-radius:50%;pointer-events:none;
  background:radial-gradient(closest-side,var(--surface) 35%,var(--tint) 78%,transparent 79%),
             conic-gradient(from 40deg,var(--surface),var(--tint),var(--surface),var(--tint),var(--surface));
  border:1px solid var(--accent-line);color:var(--detail);
  box-shadow:0 .28em .55em -.32em var(--accent-line),inset 0 0 0 .14em var(--surface);
}
.ld-sign::before,.ld-sign::after{
  content:'';position:absolute;inset:0;border-radius:50%;pointer-events:none;
}
.ld-sign::before{
  opacity:.62;background:repeating-conic-gradient(currentColor 0 1deg,transparent 1.6deg 7.5deg);
  mask-image:radial-gradient(closest-side,transparent 86%,var(--ink) 87% 94%,transparent 95%);
}
.ld-sign::after{
  opacity:.5;background:conic-gradient(from 10deg,transparent 0 9%,var(--tone) 14%,transparent 22% 57%,var(--tone) 64%,transparent 72%);
  mask-image:radial-gradient(closest-side,transparent 77%,var(--ink) 78% 82%,transparent 83%);
}
.ld-mark{
  --note-ink:var(--detail);--note-outline:var(--surface);
  position:absolute;inset:7%;width:86%;height:86%;color:var(--detail);
  filter:drop-shadow(0 1px 1px var(--accent-line));
}
.ld-card.current .ld-sign{box-shadow:0 0 0 .16em var(--accent-line),0 .4em 1em -.5em var(--accent-line);}
.ld-reward{
  position:absolute;left:50%;top:56.2%;transform:translateX(-50%);display:inline-flex;align-items:center;
  gap:var(--sp-1);min-height:9%;padding:.08em .56em .08em .21em;border-radius:var(--r-pill);
  font-size:var(--small);font-variant-numeric:tabular-nums;color:var(--ink);background:var(--tint);
}
.ld-reward.corner{left:auto;right:4%;top:43%;transform:none;font-size:var(--tiny);box-shadow:0 0 0 1px var(--accent-line);}
.ld-result{top:57.2%;width:100%;font-size:var(--small);font-variant-numeric:tabular-nums;white-space:nowrap;}
.ld-result b{font-size:1.2em;font-weight:720;}
.ld-rating{
  --grade:var(--hall-muted);width:80%;height:9.6%;top:69.6%;display:flex;align-items:center;justify-content:center;gap:.36em;
  color:var(--grade);font-weight:650;font-size:var(--tiny);white-space:nowrap;border-radius:var(--r-pill);
  background:color-mix(in srgb,var(--grade) 6%,var(--surface));border:1px solid color-mix(in srgb,var(--grade) 14%,transparent);
}
.ld-rating i{font-size:1.1em;font-style:normal;transform:rotate(12deg);}
.ld-rating[data-rank="0"]{--grade:color-mix(in srgb,var(--lib-sage) 55%,var(--ink));}
.ld-rating[data-rank="1"]{--grade:var(--hall-link);}
.ld-rating[data-rank="2"]{--grade:color-mix(in srgb,var(--lib-mauve) 55%,var(--ink));}
.ld-rating[data-rank="3"]{--grade:color-mix(in srgb,var(--lib-rose) 55%,var(--ink));}
.ld-stars{top:84%;display:flex;align-items:center;justify-content:center;gap:var(--sp-1);width:88%;min-height:7.3%;}
.ld-stars em{flex:none;font-size:var(--tiny);font-weight:700;font-style:normal;}
.ld-stars .lv-stars{flex:1;min-width:0;width:auto;}
.ld-levels{
  top:70.9%;display:flex;align-items:center;justify-content:center;gap:calc(var(--sp-1) + .09cqw);
  white-space:nowrap;border:1px solid var(--hair);border-radius:var(--r-pill);background:var(--surface);padding:3px;
}
.ld-levels button{
  width:clamp(21px,min(2.18cqw,3.75cqh),60px);aspect-ratio:1;border-radius:50%;color:var(--hall-muted);
  font-size:var(--tiny);font-variant-numeric:tabular-nums;
}
.ld-levels :is(button[data-level="4"],button[data-level="8"],button[data-level="12"]){margin-inline-start:.55cqw;}
.ld-levels button:enabled:hover{background:var(--hall-wash);color:var(--hall-link);}
.ld-levels button[aria-pressed=true],.ld-levels button[aria-pressed=true]:enabled:hover{
  color:var(--on-accent);background:var(--hall-action);box-shadow:0 0 0 2px var(--hall-rim);
}
.ld-levels .ld-original{aspect-ratio:auto;padding:.7cqh 1.3cqw;width:auto;border-radius:var(--r-pill);}
.ld-levels em{font-size:var(--tiny);font-style:normal;padding-inline:var(--sp-2);color:var(--hall-link);}
.ld-page .ld-mods{
  top:81.3%;width:max-content;max-width:96cqw;gap:var(--sp-1);min-height:4.8cqh;
  color:var(--ink);font-size:var(--small);
}
.ld-mods::before,.ld-mods::after{
  content:'';width:min(8cqw,14cqh);height:3.5cqh;opacity:.38;
  background:repeating-linear-gradient(transparent 0 18%,var(--hall-muted) 19% 21%);
  border-inline-start:3px double var(--hall-muted);
  mask-image:linear-gradient(to right,var(--lib-ink),transparent 91%);
}
.ld-mods::after{transform:rotate(180deg);}
.ld-mods span+span{color:var(--hall-muted);font-size:var(--tiny);margin-left:6px;}
.ld-mods i{display:grid;place-items:center;width:clamp(21px,4.2cqh,68px);color:var(--hall-link);}
.ld-mods i.easy{color:var(--lib-sky);}
.ld-mods i svg{width:100%;height:auto;}
.ld-page .ld-tip{top:86.8%;margin:0;color:var(--hall-muted);white-space:nowrap;font-size:var(--tiny);font-weight:500;}
.ld-page .ld-cta{bottom:2.5%;display:flex;justify-content:center;gap:calc(var(--sp-2) + 1.2cqw);align-items:center;white-space:nowrap;}
.ld-cta button{
  min-width:clamp(134px,min(16.5cqw,26.7cqh),442px);height:clamp(31px,5.2cqh,84px);padding:0 2cqw 0 .45cqw;
  background:var(--surface);color:var(--ink);box-shadow:var(--shadow);font-size:var(--large);
  border:1px solid var(--hall-edge);border-radius:var(--r-md);justify-content:flex-start;gap:calc(var(--sp-2) + 1.24cqw);
}
.ld-cta button[aria-pressed=true]{background:var(--hall-wash);border-color:var(--accent);color:var(--hall-link);}
.ld-cta button:hover{box-shadow:0 0 0 2px var(--hair),var(--shadow);}
.ld-cta button i{position:relative;display:grid;place-items:center;height:79%;aspect-ratio:1;background:var(--hall-wash);border-radius:50%;color:var(--hall-link);}
.ld-cta svg{width:76%;height:76%;fill:var(--hall-link);}
.ld-cta button i b{display:block;width:52%;aspect-ratio:1;border-radius:50%;border:clamp(2px,.18cqw,4px) solid currentColor;}
.ld-cta kbd{position:absolute;left:-17%;bottom:-21%;background:var(--surface);color:var(--ink);font:700 var(--tiny)/1 var(--font-ui);
  border:1px solid var(--hall-edge);border-radius:calc(var(--r-sm)/2);padding:1px 2px;}
@keyframes ld-reveal{
  from{opacity:.24;translate:0 2.6cqh;scale:.93;rotate:calc((var(--order) - 1.5)*2deg);}
  to{opacity:1;translate:0;scale:1;rotate:0deg;}
}
@keyframes ld-etch{from{opacity:0;transform:translateX(-80%);}42%{opacity:1;}to{opacity:0;transform:translateX(80%);}}
@keyframes ld-spark{from{scale:.15 1;opacity:0;}45%{opacity:1;}to{scale:1;}}
@keyframes ld-drop{from{opacity:.35;translate:0 -2cqh;}to{opacity:1;translate:0;}}
@keyframes ld-slide{from{opacity:.22;translate:0 .9em;}to{opacity:1;translate:0;}}
@keyframes ld-insert{from{scale:1.09;rotate:-16deg;}to{scale:1;rotate:0deg;}}
@keyframes ld-turn{from{transform:rotate(-79deg);}to{transform:none;}}
@keyframes ld-hit{from{transform:scale(.88);}54%{transform:scale(1.055);}to{transform:none;}}
@media (prefers-reduced-motion:no-preference){
  .ld-page:not(.still){--flow:cubic-bezier(.16,.76,.22,1);}
  .ld-page:not(.still) .ld-plate :deep(:is(canvas,img)){animation:ld-insert .73s var(--flow);}
  .ld-page:not(.still) .ld-heading{animation:ld-drop .42s var(--flow);}
  .ld-page:not(.still) .ld-deck::before{transition:transform .32s var(--flow);}
  .ld-page:not(.still) .ld-card{
    animation:ld-reveal .39s calc(var(--order)*.045s) var(--flow) backwards;
    transition:transform .26s var(--flow),box-shadow .26s var(--flow);
  }
  .ld-page:not(.still) .current .ld-paper::after{animation:ld-etch .61s .07s var(--flow);}
  .ld-page:not(.still) .current::after{animation:ld-spark .42s .09s var(--flow) backwards;}
  .ld-page:not(.still) .current .ld-stars .lv-stars{animation:ld-slide .31s var(--flow);}
  .ld-page:not(.still) .ld-levels{animation:ld-slide .31s .13s var(--flow) backwards;}
  .ld-page:not(.still) .ld-cta{animation:ld-slide .36s .18s var(--flow) backwards;}
  .ld-page:not(.still) .ld-cta button:enabled:is(:hover,:focus-visible){transform:translateY(-2px);}
  .ld-page:not(.still) .current .ld-sign::before{animation:ld-turn .74s cubic-bezier(.2,.72,.28,1);}
  .ld-page:not(.still) .current .ld-mark,.ld-page:not(.still) .ld-levels button[aria-pressed=true]{animation:ld-hit .34s ease-out;}
  .ld-page:not(.still) .ld-mods:hover svg{animation:ld-hit .32s ease-out;}
  .ld-page:not(.still) .ld-cta button:enabled:is(:active,:hover:active){transform:scale(.98);}
}
.ld-page.still *,.ld-page.still *::before,.ld-page.still *::after{transition:none!important;animation:none!important;}
@media (prefers-reduced-motion:reduce){
  .ld-page *,.ld-page *::before,.ld-page *::after{transition:none!important;animation:none!important;}
}
@container vinyl (max-height:600px){
  .ld-page{--card-w:min(17cqw,25.7cqh);--card-h:min(26cqw,37cqh);--tiny:clamp(10px,1.76cqh,12px);}
  .ld-page .ld-cta{bottom:1.8%;}
  .ld-page .ld-tip{top:87%;font-size:var(--tiny);}
  .ld-page .ld-mods{top:81%;}
  .ld-rating{width:87%;height:9%;}
  .ld-rating i{display:none;}
  .ld-levels{top:70.8%;}
}
@container vinyl (max-height:512px){
  .ld-page .ld-tip{display:none;}
  .ld-page .ld-mods{top:81.4%;}
  .ld-page .ld-cta{bottom:2.8%;}
  .ld-result b{font-size:1em;}
  .ld-reward{font-size:var(--tiny);}
}
@container vinyl (max-width:820px){
  .ld-page{--card-w:min(19.5cqw,25.7cqh);--card-h:min(29.25cqw,37cqh);}
  .ld-heading{color:var(--rh-white);top:11.5%;width:76%;}
  .ld-switches,.ld-tools{top:2.5%;gap:var(--sp-2);}
  .ld-deck{--slot-gap:calc(var(--sp-1) + 1.2cqw);}
  .ld-levels{gap:3px;}
}
.ld-cta button.play{background:var(--hall-action);border-color:var(--accent);color:var(--on-accent);}
.ld-cta button.play i{color:inherit;background:color-mix(in srgb,currentColor 14%,transparent);}
.ld-page button:focus-visible{outline-color:var(--accent);}
.ld-deck,.ld-levels{touch-action:pan-y pinch-zoom;user-select:none;}
.ld-page button.aimed{outline:2px solid var(--accent);outline-offset:2px;}
</style>
