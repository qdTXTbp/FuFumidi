<script setup>
import { computed, ref, watch } from 'vue';
import { t } from '../../core/i18n.js';
import { GUITAR_TUNINGS, guitarTab, inClip, clipShift } from '../../core/arrange_detail.js';
import { noteName } from '../../core/util.js';

const p=defineProps({tracks:Array,clip:Object,clips:Array,note:Object,tick:Number,tpb:Number,revision:Number,locked:Boolean});
const emit=defineEmits(['string','seek']);
const tuning=ref(['standard','dropD']),secondary=ref('');
const get=clip=>p.tracks[Number((clip?.sourceTrackId||clip?.trackId||'t-1').slice(1))];
const others=computed(()=>p.clips.filter(c=>c.id!==p.clip.id&&get(c)&&!get(c).isDrum));
watch(others,list=>{
  if(!list.some(c=>c.id===secondary.value))secondary.value=(list.find(c=>get(c).program>=24&&get(c).program<32)||list[0])?.id||'';
},{immediate:true});
const boards=computed(()=>[p.clip,others.value.find(c=>c.id===secondary.value)].map((clip,i)=>{
  void p.revision;
  const pitches=GUITAR_TUNINGS[tuning.value[i]];
  if(!clip||!get(clip))return {pitches,rows:[]};
  const shift=clipShift(clip);
  const notes=get(clip).notes.filter(n=>inClip(clip,n)&&!n.muted);
  const rows=guitarTab(notes,pitches).map(r=>({...r,start:r.note.start+shift,end:r.note.end+shift}));
  return {clip,pitches,rows};
}));
// Keep tablature stationary for four beats. Only the cursor moves per frame.
const start=computed(()=>Math.floor(p.tick/(p.tpb*4))*p.tpb*4);
const px=tick=>12+322*(tick-start.value)/(p.tpb*4);
const stripe=i=>16+i*14;
const windowed=computed(()=>boards.value.map(b=>b.rows.filter(r=>r.end>start.value&&r.start<start.value+4*p.tpb)));
function active(r){return r.start<=p.tick&&r.end>p.tick;}
</script>

<template>
  <div class="pair">
    <section v-for="(b,i) in boards" :key="i" :class="{rhythm:i}">
      <div class="choices">
        <b>{{i?t('节奏吉他'):t('主音吉他')}}</b>
        <select v-if="i" v-model="secondary" :aria-label="t('节奏吉他')">
          <option v-if="!others.length" value="">—</option>
          <option v-for="c in others" :key="c.id" :value="c.id">{{c.name||c.trackId}} · {{c.startTick}}</option>
        </select>
        <select v-model="tuning[i]" :aria-label="t('调弦')">
          <option value="standard">E A D G B E</option>
          <option value="dropD">Drop D</option>
          <option value="dropC">Drop C</option>
        </select>
        <select v-if="!i && note && !locked" :value="note.guitarString||0" :aria-label="t('弦位')" @change="emit('string',Number($event.target.value))">
          <option :value="0">{{t('自动弦位')}}</option>
          <option v-for="(m,j) in b.pitches" :key="m" :value="j+1" :disabled="note.midi<m||note.midi>m+24">{{j+1}} · {{note.midi-m}}</option>
        </select>
      </div>
      <svg viewBox="0 0 800 106" :aria-label="t('指板与六线谱')" role="img">
        <g v-for="(m,j) in b.pitches" :key="m">
          <text :x="12" :y="stripe(j)+3">{{noteName(m)}}</text>
          <path :d="'M30 '+stripe(j)+'h408 M464 '+stripe(j)+'h326'"/>
        </g>
        <g v-for="k in 25" :key="k">
          <path :d="'M'+(38+(k-1)*16.2)+' 10v82'"/>
          <text v-if="[0,3,5,7,9,12,15,17,19,21,24].includes(k-1)" :x="31+(k-1)*16.2" y="103">{{k-1}}</text>
        </g>
        <g v-for="beat in 4" :key="beat"><path :d="'M'+(458+px(start+(beat-1)*tpb))+' 10v82'"/></g>
        <g v-for="(r,k) in windowed[i]" :key="k" class="tab" :class="{active:active(r),chosen:note===r.note}" @click="emit('seek',r.start)">
          <circle v-if="active(r)||note===r.note" :cx="31+r.fret*16.2" :cy="stripe(r.string-1)" r="6.4"/>
          <text v-if="r.start>=start" :x="458+px(r.start)" :y="stripe(r.string-1)+4">{{r.fret}}</text>
        </g>
        <path class="head" :d="'M'+(458+px(tick))+' 7v88'"/>
      </svg>
    </section>
  </div>
</template>

<style scoped>
.pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--sp-2);flex:none;padding:7px 10px;border-top:1px solid var(--hairline);background:var(--canvas)}
section{--tone:var(--accent-sky);min-width:0}
section.rhythm{--tone:var(--accent-gold,#ffbc64)}
.choices{display:flex;align-items:center;gap:var(--sp-1);color:var(--tone);font-size:var(--fs-sm)}
.choices b{white-space:nowrap}
select{min-width:0;max-width:38%;color:var(--text);font:inherit;background:var(--surface);border:1px solid var(--hairline);border-radius:var(--r-sm);padding:3px 4px}
svg{display:block;width:100%;max-height:128px}
svg path{stroke:var(--muted);opacity:.5;stroke-width:.9}
svg text{text-anchor:middle;font:11px monospace;fill:var(--muted)}
svg path.head{stroke:var(--tone);opacity:1;stroke-width:1.6}
.tab{cursor:pointer}
.tab text{font-size:var(--fs-md);font-weight:700;fill:var(--text);stroke:var(--canvas);stroke-width:4px;paint-order:stroke}
.active text,.active circle,.chosen circle,.tab:hover text{fill:var(--tone)}
.chosen circle{stroke:var(--text);stroke-width:1.5}
@media(max-width:1000px){.pair{grid-template-columns:1fr}}
</style>
