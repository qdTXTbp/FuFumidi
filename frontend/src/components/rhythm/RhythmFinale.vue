<script setup>
import { computed } from 'vue';
import { isEn, t } from '../../core/i18n.js';
import { bandOf, BANDS, completionText, goodHits, ratingIndex, ratingOf } from '../../core/rhythm/evaluation.js';
import { levelOf } from '../../core/rhythm/difficulty.js';
import { libraryInk } from '../../core/rhythm/library-art.js';
import { useTrackShelf } from './useTrackShelf.js';
import { rhythm } from './useRhythm.js';
import LibraryCover from './LibraryCover.vue';
import LibraryStars from './LibraryStars.vue';
import RhythmMedal from './RhythmMedal.vue';
import RecitalCoin from './RecitalCoin.vue';

defineEmits(['more','stop','select','retry']);
const r=rhythm();
const {game,summary:s}=r.result;
const {music,options:o}=game;
const {sleeve}=useTrackShelf(r);
const jacket=computed(()=>sleeve(music.key,game.chart.scene));
const level=levelOf(o.level);
const band=BANDS[bandOf(level)];
const title=game.official?t(game.chart.title):game.chart.title;
const seconds=Math.round(music.length/1000);
const duration=computed(()=>isEn()?Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0'):
  Math.floor(seconds/60)+t('分')+seconds%60+t('秒'));
const rows=computed(()=>[
  [t('完美'),s.perfect],[t('良好'),goodHits(s)],[t('错失'),s.miss],
  [t('最高连击'),s.best],[t('评分'),s.score],[t('演奏完成率'),completionText(s)]
]);
const modifiers=computed(()=>[
  o.noteMode==='hard'&&['hard',t('困难音符')],o.noteMode==='easy'&&['easy',t('简易音符')],
  o.noMiss&&['noMiss',t('不容差错')],o.veil&&['veil',t('谱面干扰')]
].filter(Boolean));
const secondary=computed(()=>game.replay?t('回放结束'):s.failed?t('不容差错已触发'):
  s.category==='practice'?t('练习记录'):s.category==='assisted'?t('辅助演奏'):
    r.result.personal&&s.score?t('个人最佳'):'');
</script>
<template>
  <section class="finale" :class="{quiet:o.reduceMotion}" :style="libraryInk" data-stage-summary>
    <div class="fn-back" aria-hidden="true"><LibraryCover :item="jacket" wide small/></div>
    <div class="fn-haze" aria-hidden="true"></div>
    <svg class="fn-music" viewBox="0 0 1600 1000" preserveAspectRatio="none" aria-hidden="true">
      <defs><g id="fn-motif">
        <path v-for="n in 5" :key="n" :transform="'translate(0 '+n*21+')'" d="M-60-10Q120-100 244-93T514-153" fill="none" stroke="currentColor" stroke-width="1.1"/>
        <g fill="currentColor">
          <path d="M48 31q-11-4-16 4t9 6q11-1 11-12V4l23-6v21q-11-4-16 4t9 6q11-1 11-12v-28L48-3Z"/>
          <path d="M131-18q-4 14-13 14t1-11l9-1 7-28 22 6q-14 1-19 0Z"/>
        </g>
      </g></defs>
      <use href="#fn-motif" opacity=".22"/><use href="#fn-motif" transform="translate(1600 1000) rotate(180)" opacity=".64"/>
      <path v-for="(v,i) in [[112,70],[481,151],[916,180],[1345,77],[1180,259],[131,837],[1513,722],[1452,698],[1288,909],[236,876],[59,947]]"
        :key="i" :transform="'translate('+v[0]+' '+v[1]+') scale('+(.38+i%4*.22)+')'"
        d="M0-8Q1-1 8 0Q1 1 0 8Q-1 1-8 0Q-1-1 0-8Z" fill="currentColor"/>
    </svg>
    <div class="fn-press" aria-hidden="true">
      <div class="fn-vinyl"><div class="fn-label"><LibraryCover :item="jacket"/></div></div>
      <svg viewBox="-22 -8 128 120" class="fn-arm">
        <g stroke="var(--lib-brass)" stroke-width=".79" fill="none">
          <path d="M-14 7Q13 16 31 8M-14 8Q13 17 31 9"/>
          <path d="M-14 7Q13 16 31 8M-14 8Q13 17 31 9" stroke="var(--lib-sand)" stroke-width=".3"/>
          <g transform="translate(32 7) rotate(-24)">
            <rect x="-4" y="-3" width="10" height="7" rx=".62" fill="var(--lib-charcoal)" stroke="var(--lib-honey)" stroke-width=".42"/>
            <path d="M-5-2.5v6M-6-2.25v5.4" stroke-width=".55" stroke="var(--lib-sand)"/>
            <path d="M1-1.55 1.7-.1 3.2.6 1.7 1.2 1 2.8.3 1.2-1.2.6.3-.1Z" fill="var(--lib-groove)" stroke="none"/>
          </g>
        </g>
      </svg>
    </div>
    <div class="fn-panel">
      <h2 :title="title">{{title}}</h2>
      <div class="fn-duration">{{t('乐曲时长')}}　{{duration}}</div>
      <div class="fn-level"><span>{{t(band.title)}} · {{level}}</span><LibraryStars :count="level"/></div>
      <dl class="fn-rows">
        <div v-for="[name,value] in rows" :key="name"><dt>{{name}}</dt><dd>{{value}}</dd></div>
      </dl>
      <div class="fn-outcome">
        <span v-if="secondary">{{secondary}}</span>
        <strong v-if="r.result.bonus"><RecitalCoin/> +{{r.result.bonus}} {{t('千音币')}}</strong>
      </div>
      <div class="fn-mark" :data-grade="ratingIndex(s)">
        <span v-if="ratingIndex(s)>=0" aria-hidden="true">
          <svg viewBox="0 0 48 48"><path d="M17 32Q4 31 5 38C7 47 22 44 22 34V11L38 7V25C25 23 19 38 32 37Q43 36 43 26V1L17 8Z"/>
          <path d="M-4 27Q9 22 30 15T46 19Q43 23 24 30T-4 27Z" stroke-width="2" fill="none"/>
          <path d="M32 6 34 12 40 14 34 16 32 22 30 16 24 14 30 12Z"/></svg>
        </span>
        <b>{{t(ratingOf(s))}}</b>
      </div>
      <div class="fn-mods" v-if="modifiers.length">
        <span>{{t('本局使用特化')}}</span>
        <span v-for="[kind,name] of modifiers" :key="kind" :title="name" :aria-label="name" role="img"><RhythmMedal :kind="kind"/></span>
      </div>
      <p v-if="r.result.error||r.error" class="fn-error" role="alert">{{r.result.error||r.error}}</p>
      <button class="fn-more" data-review @click="$emit('more')">{{t('详细复盘')}} <span aria-hidden="true">›</span></button>
    </div>
    <footer class="fn-buttons">
      <button @click="$emit('stop')" data-stop><span aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M8 5V3h10v18H8v-2M13 12H3l3-3m-3 3 3 3"/></svg></span>{{t('停止演奏')}}</button>
      <button @click="$emit('retry')" data-retry :disabled="r.result.pending"><span aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M15 5a8 8 0 1 1-7 0M6 4l4-1-1 4Z"/></svg></span>{{game.replay?t('再看一次'):t('再次演奏')}}</button>
      <button @click="$emit('select')" data-select><span aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M6 6h12M6 12h12M6 18h12"/></svg></span>{{t('选择乐曲')}}</button>
    </footer>
  </section>
</template>

<style scoped>
.finale{
  --u:min(1vh,.625vw);
  --corner-shape:round;
  position:absolute;inset:0;isolation:isolate;overflow:hidden;z-index:1;
  color:var(--lib-cream);background:var(--lib-ink);
  font:640 clamp(14px,1.85vh,48px)/1.3 var(--font-ui);text-shadow:0 1px 3px color-mix(in srgb,var(--lib-ink) 50%,transparent);
}
.fn-back,.fn-haze,.fn-music{position:absolute;inset:0;z-index:-1;pointer-events:none;}
.fn-back{inset:-6%;filter:blur(6vh) saturate(.79);opacity:.78;transform:translateZ(0);}
.fn-haze{
  background:
    linear-gradient(to bottom,var(--lib-ink),color-mix(in srgb,var(--lib-ink) 82%,transparent) 16%,transparent 52%),
    linear-gradient(to top,var(--lib-sand),color-mix(in srgb,var(--lib-honey) 47%,transparent) 15%,transparent 44%),
    radial-gradient(ellipse 33% 33% at 35% 71%,color-mix(in srgb,var(--lib-rose) 67%,transparent),transparent),
    radial-gradient(ellipse 31% 44% at 90% 55%,color-mix(in srgb,var(--lib-brass) 72%,transparent),transparent),
    linear-gradient(185deg,transparent 14%,color-mix(in srgb,var(--lib-plum) 47%,transparent) 38% 61%,color-mix(in srgb,var(--lib-peach) 40%,transparent));
}
.fn-haze:before{
  content:"";position:absolute;inset:0;
  background:radial-gradient(circle at 30% 7%,currentColor 0 4.6vh,transparent 4.9vh),
    radial-gradient(circle at 38% 24%,currentColor 0 9vh,transparent 9.4vh),
    radial-gradient(circle at 54% 89%,currentColor 0 6.2vh,transparent 6.6vh);
  opacity:.033;
}
.fn-haze:after{
  content:"";position:absolute;inset:0;opacity:.21;
  background:radial-gradient(circle, var(--lib-cream) 18%,transparent 50%) 0 0/max(3px,.46vh) max(3px,.46vh);
  mask-image:linear-gradient(to top,currentColor,transparent 20%);
}
.fn-music{width:100%;height:100%;opacity:.46;color:var(--lib-parchment);}
.fn-press{position:absolute;top:47.6%;left:calc(50% - var(--u)*33);width:calc(var(--u)*45.7);aspect-ratio:1;transform:translate(-50%,-50%);}
.fn-press:before{content:"";position:absolute;inset:-1.9%;border-radius:50%;
  background:radial-gradient(circle,var(--lib-honey) 22%,transparent 53%) 0 0/.45vh .45vh;
  mask-image:linear-gradient(120deg,transparent 31%,currentColor 100%);opacity:.85;
}
.fn-vinyl{
  position:absolute;inset:0;border-radius:50%;
  background:
    repeating-radial-gradient(circle closest-side,transparent 0 1.1%,color-mix(in srgb,var(--lib-cream) 8%,transparent) 1.22%,transparent 1.45%),
    conic-gradient(from 3deg,var(--lib-grain),var(--lib-groove) 48deg,var(--lib-grain) 81deg,var(--lib-record) 127deg,var(--lib-grain) 173deg,var(--lib-charcoal) 228deg,var(--lib-grain) 280deg,var(--lib-record) 320deg,var(--lib-grain));
  box-shadow:inset 0 0 0 .16vh var(--lib-record),0 1.2vh 2.4vh color-mix(in srgb,var(--lib-grain) 28%,transparent);
}
.fn-vinyl:before,.fn-vinyl:after{content:"";position:absolute;border-radius:50%;pointer-events:none;}
.fn-vinyl:before{inset:-1.55%;background:conic-gradient(from 55deg,transparent 15%,var(--lib-lemon) 21%,transparent 34%,transparent 55%,var(--lib-honey) 74%,transparent 93%);
  mask-image:radial-gradient(circle closest-side,transparent 99.2%,currentColor 99.7%);}
.fn-vinyl:after{inset:0;background:url('../../assets/recital/Metal048A.jpg') center / cover;mix-blend-mode:soft-light;opacity:.43;mask-image:radial-gradient(circle closest-side,transparent 78%,currentColor 79%);}
.fn-label{
  position:absolute;inset:11%;border-radius:50%;overflow:hidden;isolation:isolate;
  box-shadow:0 0 0 .12vh var(--lib-grain),0 0 0 .72vh color-mix(in srgb,var(--lib-grain) 59%,transparent),0 0 0 .83vh var(--lib-brass),0 0 0 1.2vh var(--lib-record),0 0 0 1.27vh var(--lib-brass);
}
.fn-label:after{content:"";position:absolute;inset:1.9%;border-radius:50%;border:.12vh solid var(--lib-sand);box-shadow:0 0 0 1vh color-mix(in srgb,var(--lib-brass) 78%,transparent),inset 0 0 0 .4vh color-mix(in srgb,var(--lib-brass) 51%,transparent);}
.fn-arm{position:absolute;width:128%;height:120%;left:-22%;top:-8%;pointer-events:none;filter:drop-shadow(0 .1vh .27vh var(--lib-brass));}
.fn-panel{
  position:absolute;left:calc(50% + var(--u)*5.6);top:24.85%;width:calc(var(--u)*42.8);min-width:min(40vw,340px);
  font-size:clamp(13px,calc(var(--u)*1.87),60px);color:var(--lib-cream);
}
.fn-panel h2{font:700 1.92em/1.26 var(--font-ui);margin:0 0 1.4vh .55vw;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--lib-cream);}
.fn-duration{margin:0 0 .68vh .5vw;font-size:.96em;color:var(--lib-sand);}
.fn-level{display:flex;align-items:center;gap:.7em;margin:0 .46vw 1.34vh;}
.fn-level>span:first-child{border-radius:var(--r-pill);padding:0 1.22em;line-height:1.34;background:color-mix(in srgb,var(--lib-cream) 16%,transparent);font-weight:720;white-space:nowrap;}
.fn-level .lv-stars{flex:1;width:auto;min-width:0;margin-right:1.2em;}
.fn-level :deep(.lv-dim){fill:var(--lib-cream);opacity:.43;}
.fn-rows{display:grid;gap:.43vh;margin:0;line-height:1.12;}
.fn-rows>div{display:flex;align-items:center;justify-content:space-between;padding:.25vh .39em;min-height:2.73vh;
  border-radius:calc(var(--r-sm) / 3);background:color-mix(in srgb,var(--lib-grain) 20%,transparent);}
.fn-rows dt{font-weight:640;}
.fn-rows dd{font:720 1.11em/1 "Segoe UI",Arial,sans-serif;font-variant-numeric:tabular-nums;color:var(--lib-lemon);margin:0;}
.fn-outcome{display:flex;gap:var(--sp-2);height:4.67vh;align-items:center;padding-inline:.55em;font-size:.96em;}
.fn-outcome strong{display:flex;align-items:center;gap:.32em;margin-left:auto;color:var(--lib-lemon);}
.fn-mark{position:relative;margin:0 1%;height:max(3.5vh,1.7em);border-radius:var(--r-pill);text-align:center;
  display:flex;gap:.56em;align-items:center;justify-content:center;background:color-mix(in srgb,var(--lib-groove) 76%,transparent);}
.fn-mark b{font-size:1.42em;letter-spacing:.04em;}
.fn-mark span{height:132%;aspect-ratio:1;transform:rotate(-15deg);}
.fn-mark svg{width:100%;height:100%;fill:var(--lib-sand);stroke:var(--lib-cream);stroke-width:1.5;overflow:visible;filter:drop-shadow(0 1px 2px var(--lib-brass));}
.fn-mark[data-grade="0"]{background:linear-gradient(100deg,var(--lib-steel),var(--lib-sage));}
.fn-mark[data-grade="1"]{background:linear-gradient(100deg,var(--lib-purple),var(--lib-evening));}
.fn-mark[data-grade="2"]{background:linear-gradient(100deg,var(--lib-brass),color-mix(in srgb,var(--lib-honey) 76%,var(--lib-brass)));}
.fn-mark[data-grade="3"]{background:linear-gradient(110deg,var(--lib-rose),var(--lib-ember),var(--lib-purple));box-shadow:0 0 1vh var(--lib-sand),inset 0 0 0 .1vh var(--lib-lemon);}
.fn-mods{position:relative;display:flex;align-items:center;justify-content:center;gap:.4em;margin-top:2.1vh;
  min-height:2.4em;border-inline:.25em double color-mix(in srgb,var(--lib-sand) 51%,transparent);}
.fn-mods:before{content:"";position:absolute;inset:0;z-index:-1;
  background:repeating-linear-gradient(to bottom,currentColor 0 4%,transparent 4% 24%);opacity:.34;
  mask-image:linear-gradient(90deg,currentColor,transparent 41% 59%,currentColor);}
.fn-mods span{display:flex;align-items:center;justify-content:center;}
.fn-error{color:var(--lib-cream);font-weight:700;text-align:center;background:var(--lib-tobacco);margin-top:.8vh;}
.fn-panel .fn-more{display:flex;align-items:center;justify-content:center;gap:.46em;min-height:30px;margin:1.36vh auto 0;padding:.2em 1.1em;
  background:color-mix(in srgb,var(--lib-ink) 43%,transparent);color:var(--lib-cream);font-size:.86em;line-height:1.3;
  font-weight:640;border:1px solid color-mix(in srgb,currentColor 44%,transparent);border-radius:var(--r-pill);}
.fn-more span{font:700 1.45em/1 Georgia,serif;margin-top:-.15em;}
.fn-buttons{display:flex;position:absolute;bottom:2.61vh;left:50%;transform:translateX(-50%);justify-content:space-between;
  width:min(max(72vw,670px),94vw,96.7vh);gap:clamp(8px,1.4vw,70px);align-items:center;}
.fn-buttons button{--mark:var(--lib-coral);display:flex;align-items:center;justify-content:center;position:relative;flex:1 1 0;max-width:26vh;
  padding:.25em .6em .25em 1.8em;min-height:max(4.74vh,36px);border:.11em solid color-mix(in srgb,var(--lib-peach) 40%,var(--lib-parchment));
  font:700 clamp(14px,min(2vw,2.28vh),56px)/1.24 var(--font-ui);color:var(--lib-charcoal);border-radius:var(--r-pill);
  background:linear-gradient(175deg,var(--lib-cream) 34%,color-mix(in srgb,var(--lib-parchment) 49%,var(--lib-cream)) 56%,var(--lib-cream) 74%);
  box-shadow:0 .26vh 1.2vh color-mix(in srgb,var(--lib-ink) 24%,transparent);}
.fn-buttons button:nth-child(2){--mark:var(--lib-mint);}
.fn-buttons button:last-child{--mark:var(--lib-lemon);}
.fn-buttons button:after{content:'';position:absolute;right:.4em;width:.82em;aspect-ratio:1;background:var(--lib-parchment);clip-path:polygon(50% 0,65% 35%,100% 50%,65% 65%,50% 100%,35% 65%,0 50%,35% 35%);}
.fn-buttons button span{position:absolute;left:.32em;width:1.55em;aspect-ratio:1;display:grid;place-items:center;
  border-radius:50%;background:var(--lib-record);color:var(--mark);}
.fn-buttons button svg{width:82%;height:82%;fill:none;stroke:currentColor;stroke-width:2.5;stroke-linecap:round;stroke-linejoin:round;}
.finale button:is(:hover,:focus-visible){outline:.18em solid var(--lib-cream);outline-offset:.12em;filter:brightness(1.085);}
.finale button:active{filter:brightness(.95);}
@media(min-aspect-ratio:2/1){.fn-press{left:29%;}.fn-panel{left:54%;width:29%;}}
@media(max-width:850px),(max-aspect-ratio:6/5){
  .fn-panel{left:47%;width:49%;top:17%;font-size:clamp(13px,1.83vw,22px);}
  .fn-press{left:24%;width:min(42vw,43vh);}
  .fn-buttons{width:94vw;}
  .fn-buttons button{max-width:none;}
}
@media(max-height:635px){
  .fn-panel{top:12%;width:max(38vw,302px);left:54%;}
  .fn-panel h2{font-size:1.6em;margin-bottom:.8vh;}
  .fn-level{margin-bottom:1vh;}
  .fn-rows>div{padding:.15em .5em;}
  .fn-mods{margin-top:1vh;}
  .fn-outcome{height:4vh;}
}
@media(max-width:660px){
  .fn-panel{left:7%;width:86%;top:17%;font-size:clamp(13px,2.16vh,20px);}
  .fn-press{left:50%;top:24%;width:73vw;opacity:.34;}
  .fn-buttons{gap:calc(var(--sp-3) / 2);}
  .fn-buttons button{font-size:clamp(11px,2.7vw,14px);padding:.2em .5em;}
  .fn-buttons button span,.fn-buttons button:after{display:none;}
}
@media(prefers-reduced-motion:no-preference){
  .finale:not(.quiet) .fn-vinyl{animation:fn-arrive .72s cubic-bezier(.16,.8,.25,1) both;}
  .finale:not(.quiet) .fn-mark{animation:fn-badge .4s .26s ease-out both;}
}
@keyframes fn-arrive{from{transform:rotate(-16deg) scale(.94);opacity:0;}}
@keyframes fn-badge{from{transform:scale(1.065);opacity:0;}}
</style>
