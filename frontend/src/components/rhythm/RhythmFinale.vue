<script setup>
import { computed } from 'vue';
import { isEn, t } from '../../core/i18n.js';
import { bandOf, BANDS, completionText, completionUnits, goodHits, ratingIndex, ratingOf, streakBadge } from '../../core/rhythm/evaluation.js';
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
const completion=completionUnits(s)/10;
const judged=Math.max(1,s.perfect+goodHits(s)+s.miss);
const rows=computed(()=>[
  [t('完美'),s.perfect,'perfect'],[t('良好'),goodHits(s),'good'],[t('错失'),s.miss,'miss']
]);
// Never flash a placeholder number, even when the first paint is throttled.
const digits=String(s.score).split('');
const rate=completionText(s);
const rank=ratingIndex(s),streak=streakBadge(s);
const modifiers=computed(()=>[
  o.noteMode==='hard'&&['hard',t('困难音符')],o.noteMode==='easy'&&['easy',t('简易音符')],
  o.noMiss&&['noMiss',t('不容差错')],o.veil&&['veil',t('谱面干扰')]
].filter(Boolean));
const secondary=computed(()=>game.replay?t('回放结束'):s.failed?t('不容差错已触发'):
  s.category==='practice'?t('练习记录'):s.category==='assisted'?t('辅助演奏'):
    r.result.personal&&s.score?t('个人最佳'):'');
</script>
<template>
  <section class="finale" :class="{quiet:o.reduceMotion||game.feedback?.flash===false}" :style="libraryInk" :data-rank="rank" data-stage-summary>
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
    <div class="fn-layout">
    <div class="fn-press" aria-hidden="true">
      <span v-if="rank>=0" class="fn-sparks">
        <i v-for="n in 12" :key="n" :style="{'--n':n}"></i>
      </span>
      <svg class="fn-ring" viewBox="0 0 200 200" fill="none">
        <circle cx="100" cy="100" r="98" pathLength="100" stroke="var(--hairline)" stroke-width=".85"/>
        <circle v-if="completion" class="fn-progress" cx="100" cy="100" r="98" pathLength="100"
                transform="rotate(-90 100 100)" stroke-dasharray="100" :stroke-dashoffset="100-completion" stroke-linecap="round"/>
      </svg>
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
      <div class="fn-level">
        <span>{{t(band.title)}} · {{level}}</span><LibraryStars :count="level"/>
        <span class="fn-duration">{{t('乐曲时长')}} {{duration}}</span>
      </div>
      <dl class="fn-rows">
        <div v-for="([name,value,kind],index) in rows" :key="kind" class="fn-hit" :class="kind" :style="{'--row':index}">
          <dt>{{name}}<span aria-hidden="true" class="fn-track"><i :style="{width:(value/judged*100)+'%'}"></i></span></dt>
          <dd>{{value}}</dd>
        </div>
        <div class="fn-combo" style="--row:3"><dt>{{t('最高连击')}} <b v-if="streak" class="fn-streak" :title="streak==='AP'?t('全完美'):t('全连击')">{{streak}}</b></dt><dd>{{s.best}}</dd></div>
        <div class="fn-score">
          <dt>{{t('评分')}}</dt>
          <dd :aria-label="String(s.score)"><span v-for="(digit,index) in digits" :key="index" aria-hidden="true"
              class="fn-digit" :style="{'--order':index}"><span>{{digit}}</span></span></dd>
        </div>
        <div class="fn-rate">
          <dt>{{t('演奏完成率')}}</dt>
          <dd :aria-label="rate"><span v-for="(digit,index) in rate" :key="index" aria-hidden="true"
              class="fn-digit" :style="{'--order':index}"><span>{{digit}}</span></span></dd>
        </div>
      </dl>
      <div v-if="secondary || r.result.bonus" class="fn-outcome">
        <span v-if="secondary">{{secondary}}</span>
        <strong v-if="r.result.bonus"><RecitalCoin/> +{{r.result.bonus}} {{t('千音币')}}</strong>
      </div>
      <div class="fn-award">
      <div class="fn-mark" :data-grade="rank">
        <span v-if="rank>=0" aria-hidden="true">
          <svg viewBox="0 0 48 48"><path d="M17 32Q4 31 5 38C7 47 22 44 22 34V11L38 7V25C25 23 19 38 32 37Q43 36 43 26V1L17 8Z"/>
          <path d="M-4 27Q9 22 30 15T46 19Q43 23 24 30T-4 27Z" stroke-width="2" fill="none"/>
          <path d="M32 6 34 12 40 14 34 16 32 22 30 16 24 14 30 12Z"/></svg>
        </span>
        <b>{{t(ratingOf(s))}}</b>
      </div>
      <button class="fn-more" data-review @click="$emit('more')">{{t('详细复盘')}} <span aria-hidden="true">›</span></button>
      </div>
      <div class="fn-mods" v-if="modifiers.length">
        <span>{{t('本局使用特化')}}</span>
        <span v-for="[kind,name] of modifiers" :key="kind" :title="name" :aria-label="name" role="img"><RhythmMedal :kind="kind"/></span>
      </div>
      <p v-if="r.result.error||r.error" class="fn-error" role="alert">{{r.result.error||r.error}}</p>
    </div>
    </div>
    <footer class="fn-buttons">
      <button @click="$emit('stop')" data-stop><span aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M8 5V3h10v18H8v-2M13 12H3l3-3m-3 3 3 3"/></svg></span>{{t('停止演奏')}}</button>
      <button @click="$emit('retry')" data-retry :disabled="r.result.pending"><span aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M15 5a8 8 0 1 1-7 0M6 4l4-1-1 4Z"/></svg></span>{{game.replay?t('再看一次'):t('再次演奏')}}</button>
      <button @click="$emit('select')" data-select><span aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M6 6h12M6 12h12M6 18h12"/></svg></span>{{t('选择乐曲')}}</button>
    </footer>
  </section>
</template>

<style scoped>
.finale {
  --corner-shape:round;
  --ease-record:cubic-bezier(.19,.79,.19,1);
  --rank:var(--hall-muted);
  --foil:color-mix(in srgb,var(--rank) 57%,var(--accent));
  position:absolute;inset:0;overflow:hidden;z-index:1;isolation:isolate;
  display:grid;grid-template-rows:minmax(0,1fr) auto;gap:clamp(8px,2vh,40px);
  padding:clamp(12px,4vh,64px) 0;
  color:var(--ink);background:var(--canvas);
  font:600 clamp(13px,min(1.4vw,2.06vh),38px)/1.3 var(--font-ui);
  font-variant-numeric:tabular-nums;
}
.finale[data-rank="0"]{--rank:var(--t-ok);}
.finale[data-rank="1"]{--rank:var(--accent);}
.finale[data-rank="2"]{--rank:var(--lib-brass);}
.finale[data-rank="3"]{--rank:var(--lib-rose);}
.fn-back,.fn-haze,.fn-music{position:absolute;inset:0;z-index:-1;pointer-events:none;}
.fn-back{inset:-8%;filter:blur(6vh) saturate(.96);opacity:.34;}
.fn-haze{background:
  radial-gradient(ellipse at 27% 47%,color-mix(in srgb,var(--foil) 24%,transparent),transparent 49%),
  linear-gradient(174deg,transparent 57%,color-mix(in srgb,var(--foil) 11%,transparent)),
  linear-gradient(104deg,color-mix(in srgb,var(--canvas) 39%,transparent),var(--canvas) 71%);}
.fn-haze::after{
  content:'';position:absolute;inset:68% 0 0;opacity:.15;
  background:radial-gradient(var(--foil) .9px,transparent 1px) center/6px 6px;
  mask-image:linear-gradient(transparent,currentColor);
}
.fn-music{width:100%;height:100%;opacity:.22;color:var(--hall-link);}
.fn-layout {
  width:min(88vw,138vh);justify-self:center;min-height:0;
  display:grid;align-items:center;grid-template-columns:minmax(0,.96fr) minmax(0,1fr);
  gap:min(7vw,11vh);
}
.fn-press {position:relative;width:97%;aspect-ratio:1;justify-self:center;isolation:isolate;}
.fn-press:before {
  content:"";position:absolute;inset:1%;border-radius:50%;opacity:.6;
  background:repeating-conic-gradient(var(--hall-link) 0 .35deg,transparent .35deg 3deg);
  mask-image:radial-gradient(closest-side,transparent 96%,currentColor 96.1%,currentColor 98.1%,transparent 98.3%);
}
.fn-ring{position:absolute;inset:0;width:100%;height:100%;}
.fn-progress{stroke:var(--foil);stroke-width:1.08;}
.fn-press::after{
  content:'';position:absolute;inset:5%;border-radius:50%;z-index:-1;
  box-shadow:0 0 6vh color-mix(in srgb,var(--foil) 39%,transparent);
}
.fn-sparks,.fn-sparks i{position:absolute;inset:0;pointer-events:none;}
.fn-sparks i{transform:rotate(calc(30deg * var(--n) + 10deg));}
.fn-sparks i::before{
  content:'';position:absolute;left:49%;top:2%;width:2%;aspect-ratio:1;background:var(--foil);opacity:0;
  clip-path:polygon(50% 0,62% 37%,100% 50%,62% 63%,50% 100%,38% 63%,0 50%,38% 37%);
}
.fn-sparks i:nth-child(3n){--foil:var(--lib-honey);}
.fn-sparks i:nth-child(even){--travel:-190%;}
.fn-vinyl {
  position:absolute;inset:4%;border-radius:50%;isolation:isolate;
  background:
    repeating-radial-gradient(circle closest-side,transparent 0 1.1px,color-mix(in srgb,var(--lib-cream) 10%,transparent) 2px,transparent 3px),
    conic-gradient(from 5deg,var(--lib-grain),var(--lib-groove) 39deg,var(--lib-grain) 66deg,var(--lib-record) 131deg,var(--lib-grain) 175deg,var(--lib-charcoal) 221deg,var(--lib-grain) 250deg,var(--lib-record) 324deg,var(--lib-grain));
  box-shadow:inset 0 0 0 .18vh var(--lib-record),inset 0 0 0 .34vh var(--lib-groove),
    0 1.7vh 4vh color-mix(in srgb,var(--lib-grain) 32%,transparent);
}
.fn-vinyl:before,.fn-vinyl:after{content:"";position:absolute;inset:0;border-radius:inherit;pointer-events:none;}
.fn-vinyl:before{background:
    repeating-conic-gradient(from -52deg,transparent 0deg 60deg,color-mix(in srgb,var(--lib-cream) 20%,transparent) 82deg,transparent 108deg 180deg);
  mask-image:radial-gradient(closest-side,transparent 72%,currentColor 72.3%);}
.fn-vinyl:after{background:url('../../assets/recital/Metal048A.jpg') center / cover;mix-blend-mode:soft-light;
  opacity:.22;mask-image:radial-gradient(circle closest-side,transparent 72%,currentColor 73%);}
.fn-label{position:absolute;inset:14%;border-radius:50%;overflow:hidden;isolation:isolate;
  box-shadow:0 0 0 .18vh var(--lib-grain),0 0 0 .33vh var(--lib-brass),0 0 0 .9vh var(--lib-record),0 0 0 .97vh var(--lib-groove);}
.fn-label:after{content:"";position:absolute;inset:1.4%;border-radius:50%;border:.12vh solid color-mix(in srgb,var(--lib-sand) 45%,transparent);
  box-shadow:0 0 0 1vh color-mix(in srgb,var(--lib-grain) 34%,transparent);}
.fn-arm{position:absolute;width:117.76%;height:110.4%;left:-16.24%;top:-3.36%;
  pointer-events:none;transform-origin:7% 11%;filter:drop-shadow(0 .35vh .4vh var(--lib-grain));}
.fn-panel {min-width:0;max-height:100%;overflow:auto;scrollbar-width:thin;padding:.25em .45em;}
.fn-panel h2 {font:730 2.12em/1.24 var(--font-ui);letter-spacing:-.024em;margin:0 0 .32em;
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.fn-level{display:flex;align-items:center;gap:.75em;font-size:.87em;white-space:nowrap;}
.fn-level>span:first-child{border-radius:var(--r-sm);padding:.24em .75em;color:var(--hall-link);background:var(--hall-wash);font-weight:700;}
.fn-level .lv-stars{flex:0 1 15em;width:auto;min-width:0;}
.fn-level :deep(.lv-dim){fill:var(--ink);opacity:.33;}
.fn-duration{margin-left:auto;color:var(--hall-muted);}
.fn-rows {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));margin:1.2em 0 0;
  border-top:1px solid var(--hairline);padding-top:.56em;}
.fn-rows>div {min-width:0;}
.fn-rows dt {color:var(--hall-muted);}
.fn-rows dd {font-weight:700;margin:0;}
.fn-hit,.fn-combo {display:flex;align-items:center;gap:1.2em;grid-column:1/-1;line-height:2.05;}
.fn-hit.perfect{--tint:var(--accent);}
.fn-streak{
  margin-left:.45em;padding:.15em .7em;border:1px solid currentColor;border-radius:var(--r-pill);
  letter-spacing:.08em;font-size:.8em;font-weight:780;color:var(--hall-link);
  background:var(--hall-glass);
}
.fn-hit.good{--tint:var(--t-ok);}
.fn-hit.miss{--tint:var(--t-warn);}
.fn-hit dt{display:grid;grid-template-columns:5em minmax(0,1fr);align-items:center;flex:1;min-width:0;}
.fn-hit dd,.fn-combo dd{min-width:3ch;text-align:right;font-size:1.06em;}
.fn-track {height:.28em;border-radius:var(--r-pill);overflow:hidden;background:var(--hairline);}
.fn-track i {display:block;height:100%;border-radius:inherit;transform-origin:left center;
  background:linear-gradient(90deg,color-mix(in srgb,var(--tint) 68%,var(--surface)),var(--tint));}
.fn-combo {justify-content:space-between;}
.fn-score,.fn-rate {padding:.9em 0;margin-top:.6em;border-top:1px solid var(--hairline);}
.fn-score dt,.fn-rate dt{font-size:.88em;}
.fn-score dd,.fn-rate dd{font-size:2.2em;line-height:1.15;letter-spacing:-.025em;font-weight:750;margin-top:.12em;}
.fn-rate{text-align:right;}
.fn-rate dd{color:var(--hall-link);}
.fn-score dd,.fn-rate dd {display:flex;align-items:center;white-space:nowrap;max-width:100%;}
.fn-rate dd{justify-content:flex-end;--start:.36s;}
.fn-score dd{--start:.22s;}
.fn-digit {overflow:clip;height:1.15em;min-width:0;}
.fn-digit>span{display:block;position:relative;}
.fn-score .fn-digit:nth-last-child(3n):not(:first-child){margin-left:.075em;}
.fn-outcome{display:flex;gap:.8em;justify-content:space-between;align-items:center;font-size:.9em;margin:0 0 .8em;color:var(--hall-link);}
.fn-outcome strong{display:flex;align-items:center;gap:.32em;margin-left:auto;}
.fn-award {display:flex;align-items:stretch;gap:.7em;}
.fn-mark {
  position:relative;flex:1;min-width:0;display:flex;align-items:center;justify-content:center;min-height:2.72em;gap:.6em;
  border:1px solid color-mix(in srgb,var(--rank) 33%,var(--hairline));border-radius:var(--r-md);
  background:linear-gradient(104deg,color-mix(in srgb,var(--rank) 20%,var(--surface)),color-mix(in srgb,var(--rank) 8%,var(--surface)));
  color:color-mix(in srgb,var(--rank) 42%,var(--ink));overflow:hidden;
}
.fn-mark:not([data-grade="-1"])::before,.fn-mark:not([data-grade="-1"])::after{
  content:'';position:absolute;inset:0;pointer-events:none;border-radius:inherit;
}
.fn-mark::before{
  opacity:.4;background:repeating-linear-gradient(0deg,transparent 0 4px,color-mix(in srgb,var(--rank) 56%,transparent) 4px 5px);
  mask-image:linear-gradient(90deg,currentColor,transparent 23% 77%,currentColor);
}
.fn-mark:not([data-grade="-1"])::after{width:45%;opacity:0;background:linear-gradient(112deg,transparent 30%,color-mix(in srgb,var(--rh-white) 47%,transparent),transparent 70%);}
.fn-mark b{font-size:1.18em;font-weight:750;line-height:1.24;text-align:center;overflow-wrap:anywhere;}
.fn-mark span{width:1.52em;aspect-ratio:1;transform:rotate(-12deg);}
.fn-mark svg{width:100%;height:100%;fill:currentColor;stroke:currentColor;stroke-width:1.25;overflow:visible;}
.fn-mods{display:flex;align-items:center;gap:.6em;margin-top:1em;font-size:.82em;color:var(--hall-muted);}
.fn-mods span{display:flex;align-items:center;}
.fn-error{color:var(--error);font-weight:600;font-size:.9em;margin:.7em 0;overflow-wrap:anywhere;}
.fn-more{display:flex;align-items:center;justify-content:center;gap:.52em;padding:.42em 1.2em;
  color:var(--ink);font-size:.94em;font-weight:650;
  background:var(--surface);border:1px solid var(--hairline);border-radius:var(--r-md);}
.fn-more span{font:700 1.36em/1 Georgia,serif;margin-top:-.12em;}
.fn-buttons{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));justify-self:center;
  width:min(88vw,110vh);gap:clamp(8px,1.3vw,46px);}
.fn-buttons button{--mark:var(--t-warn);display:flex;align-items:center;justify-content:center;gap:.72em;
  min-width:0;padding:.52em .5em;min-height:38px;border:1px solid var(--hall-edge);border-radius:var(--r-md);
  font:670 1.06em/1.2 var(--font-ui);color:var(--ink);
  background:var(--surface);box-shadow:var(--hall-depth);}
.fn-buttons [data-retry]{--mark:var(--on-accent);background:var(--hall-action);color:var(--on-accent);border-color:var(--accent);}
.fn-buttons [data-select]{--mark:var(--hall-link);}
.fn-buttons button span{width:1.5em;aspect-ratio:1;display:grid;place-items:center;
  border-radius:50%;background:var(--hall-wash);color:var(--mark);}
.fn-buttons [data-retry] span{background:color-mix(in srgb,var(--on-accent) 14%,transparent);}
.fn-buttons button:disabled{opacity:.65;}
.fn-buttons button svg{width:78%;height:78%;fill:none;stroke:currentColor;stroke-width:2.5;stroke-linecap:round;stroke-linejoin:round;}
.finale button:focus-visible{outline:2px solid var(--accent);outline-offset:2px;}
.finale button:enabled:hover{border-color:var(--accent);filter:brightness(1.065);}
@media(max-width:880px),(max-aspect-ratio:6/5){
  .fn-layout{width:94vw;grid-template-columns:minmax(0,.81fr) minmax(0,1fr);gap:3vw;}
  .fn-buttons{width:94vw;}
  .fn-score dd,.fn-rate dd{font-size:clamp(19px,3.4vw,2.2em);}
  .fn-more{padding-inline:.7em;}
}
@media(max-height:610px){
  .finale{padding:12px 0;font-size:clamp(12px,2.36vh,14px);}
  .fn-layout{width:min(95vw,155vh);}
  .fn-panel h2{font-size:1.75em;}
  .fn-rows{margin-top:.8em;padding-top:.4em;}
  .fn-score,.fn-rate{padding:.6em 0;margin-top:.3em;}
  .fn-hit,.fn-combo{line-height:1.8;}
  .fn-mods{margin-top:.55em;}
}
@media(max-width:650px),(max-height:420px){
  .fn-layout{display:grid;grid-template-columns:1fr;position:relative;width:min(92vw,460px);gap:0;}
  .fn-press{position:absolute;inset:0;margin:auto;max-width:72vw;max-height:100%;opacity:.075;z-index:-1;}
  .fn-buttons button{font-size:clamp(11px,2.7vw,14px);padding:.5em .25em;}
  .fn-buttons button span{display:none;}
}
@media(prefers-reduced-motion:no-preference){
  .finale:not(.quiet) .fn-vinyl{animation:fn-arrive .84s var(--ease-record) backwards;}
  .finale:not(.quiet) .fn-label{animation:fn-settle .79s var(--ease-record) backwards;}
  .finale:not(.quiet) .fn-sparks i::before{animation:fn-spark .49s calc(.45s + var(--n)*.015s) ease-out backwards;}
  .finale:not(.quiet) .fn-panel :is(h2,.fn-level,.fn-hit,.fn-combo){animation:fn-line .42s calc(.04s + var(--row,0)*.052s) var(--ease-record) backwards;}
  .finale:not(.quiet) :is(.fn-hit,.fn-combo) dd{animation:fn-tally .4s calc(.12s + var(--row)*.052s) var(--ease-record) backwards;}
  .finale:not(.quiet) .fn-buttons{animation:fn-line .37s .25s var(--ease-record) backwards;}
  .finale:not(.quiet) .fn-outcome{animation:fn-badge .42s .45s var(--ease-record) backwards;}
  .finale:not(.quiet) .fn-mark::after{animation:fn-sweep .57s .66s ease-out backwards;}
  .finale:not(.quiet) .fn-mark span{animation:fn-seal .39s .55s var(--ease-record) backwards;}
  .finale:not(.quiet) .fn-vinyl:before{animation:fn-sheen 1.16s var(--ease-record) both;}
  .finale:not(.quiet) .fn-arm{animation:fn-drop .72s .14s var(--ease-record) both;}
  .finale:not(.quiet) .fn-progress{animation:fn-trace .98s .08s var(--ease-record) both;}
  .finale:not(.quiet) .fn-track i{animation:fn-strike .54s calc(.08s + var(--row)*.055s) var(--ease-record) both;}
  .finale:not(.quiet) .fn-digit>span{animation:fn-count .36s calc(var(--start) + var(--order)*.036s) var(--ease-record) backwards;}
  .finale:not(.quiet) .fn-mark{animation:fn-badge .41s .53s var(--ease-record) backwards;}
  .finale:not(.quiet) button{transition:transform .16s ease,box-shadow .16s ease,border-color .16s ease;}
  .finale:not(.quiet) button:enabled:hover{transform:translateY(-2px);box-shadow:var(--hall-depth);}
  .finale:not(.quiet) button:enabled:active{transform:scale(.978);}
}
@keyframes fn-arrive{
  from{transform:translateX(-6%) rotate(-35deg) scale(.87);opacity:.22;}
  72%{transform:translateX(0) rotate(1deg) scale(1.012);}
  to{transform:none;opacity:1;}
}
@keyframes fn-settle{from{rotate:12deg;}to{rotate:0deg;}}
@keyframes fn-line{from{transform:translateY(.7em);opacity:.1;}}
@keyframes fn-tally{from{translate:0 18%;scale:.82;opacity:.15;}70%{scale:1.04;}to{translate:0;scale:1;opacity:1;}}
@keyframes fn-spark{
  from{opacity:0;transform:translateY(0) scale(.1);}
  35%{opacity:1;}
  to{opacity:0;transform:translateY(var(--travel,-340%)) scale(1.45);}
}
@keyframes fn-sweep{from{transform:translateX(0);opacity:0;}35%{opacity:1;}to{transform:translateX(120%);opacity:0;}}
@keyframes fn-seal{from{scale:1.44;rotate:-24deg;opacity:0;}65%{scale:.9;}to{scale:1;rotate:0deg;opacity:1;}}
@keyframes fn-sheen{from{transform:rotate(-80deg);opacity:.4;}}
@keyframes fn-drop{from{transform:rotate(-14deg);opacity:0;}}
@keyframes fn-trace{from{stroke-dashoffset:100;}}
@keyframes fn-strike{from{transform:scaleX(0);}}
@keyframes fn-count{
  from{transform:translateY(.92em) rotateX(-42deg);opacity:.12;}
  68%{transform:translateY(-.04em);opacity:1;}
  to{transform:none;opacity:1;}
}
@keyframes fn-badge{from{transform:translateY(.4em);opacity:.18;}}
</style>
