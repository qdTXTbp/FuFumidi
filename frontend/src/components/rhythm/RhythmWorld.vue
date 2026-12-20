<script setup>
import { computed, ref, onBeforeUnmount, watch } from 'vue';
import RhythmVista from './RhythmVista.vue';
import RhythmDialog from './RhythmDialog.vue';
import Icon from '../Icon.vue';
import { t } from '../../core/i18n.js';
import { label, MODE_ICONS, errorText } from '../../core/rhythm/labels.js';
import { LIBRARY, AREAS, officialMidi } from '../../core/rhythm/repertoire.js';
import { MODES, decodeScore } from '../../core/rhythm/score.js';
import { MusicClock } from '../../core/rhythm/audio.js';
import { rhythm } from './useRhythm.js';
const r=rhythm();
const region=computed(()=>r.map.regions[r.region]);
const works=computed(()=>LIBRARY.filter(s=>s.area===r.region));
const ending=ref(''),part=ref(0),playing=ref(false),problem=ref('');
const medley={
  homecoming:[0,3,6,9,11],moonlight:[4,5,7,5],curtain:LIBRARY.map(s=>s.i)
};
const captions={
  homecoming:['第一颗音符，跟着纸船离开港口。','原来，远处的汽笛也在合奏。','经过群岛，风替你保留了每一次呼吸。','灯塔接住最后一拍。','十二首歌，带你回到出发的地方。'],
  moonlight:['舞会散场后，还有一扇亮着的窗。','三步，换成两步。','海面上的倒影追上了节拍。','这一次，镜中的舞伴先向你伸出手。']
};
const hints={homecoming:'每首曲目至少完成一种玩法',moonlight:'完成主线，并在圆舞曲中进入镜厅双人舞',curtain:'完成全部 48 关，解锁纪念舞台'};
const feature=computed(()=>LIBRARY[medley[ending.value]?.[part.value]??0]);
let player,timer,epoch=0;
function stop(){
  epoch++;clearTimeout(timer);player?.close();player=null;r.restoreMain();playing.value=false;
}
async function viewEnding(name){
  stop();problem.value='';ending.value=name;part.value=0;playing.value=true;
  const id=epoch;
  r.silenceMain();
  try {
    player=new MusicClock({notes:[]},{targets:[],extras:[]},{volume:r.o.volume,speed:1,offset:0},{output:r.output});
    await player.prepare();
    if(epoch!==id)return;
    const scores=await Promise.all(medley[name].map(i=>decodeScore(officialMidi(LIBRARY[i].id))));
    if(epoch!==id)return;
    let start=0;
    const queue=[];
    const marks=[];
    for(const [i,music] of scores.entries()){
      const last=i===scores.length-1;
      const base=i===0?0:last?Math.max(0,music.bars.length-2):Math.floor(music.bars.length/2);
      const from=music.bars[base].at;
      const to=last?music.length:music.bars[base].end;
      for(const n of music.notes){
        if(n.at<from||n.at>=to)continue;
        const at=n.at-from+start,end=Math.min(to,n.end)-from+start;
        queue.push({...n,at,end});
      }
      start+=to-from;marks.push(start);
    }
    // Feed a short lookahead, just as in gameplay. Scheduling every voice up
    // front would hit the polyphony budget halfway through the 12-song medley.
    player.streams[0]=queue;
    player.seek(0);
    const show={start:0,end:start,chart:{events:[]},eventIndex:0,options:{auto:true},show:{ensemble:'all'}};
    const sync=()=>{
      if(epoch!==id)return;
      const i=marks.findIndex(x=>x>player.position);
      if(i===-1){stop();return;}
      player.tick(show);part.value=i;timer=setTimeout(sync,32);
    };sync();
  }catch(e){if(id===epoch){stop();problem.value=errorText(e);}}
}
function play(song,mode,hidden=false){
  r.song(song,{mode,entry:'voyage',hidden});
}
watch(()=>r.active,v=>{if(!v){stop();ending.value='';}});
onBeforeUnmount(stop);
</script>
<template>
  <section class="rh-world">
    <div class="rh-row rh-entry">
      <h2>{{t('音乐海图')}}</h2>
      <span class="rh-hint">{{t('每首任选一种玩法通关，可从任意海域出发。')}}</span>
      <span class="rh-push">{{t('主线')}} <b>{{r.map.main}} / 12</b></span>
      <span>{{t('探索')}} <b>{{r.map.all}} / 48</b></span>
    </div>
    <div class="rh-atlas">
      <RhythmVista :scene="['sky','citrus','reed','tide'][r.region]" map/>
      <svg viewBox="0 0 1000 260" preserveAspectRatio="none" aria-hidden="true">
        <path d="M135 184 Q267 215 379 153 T623 184 T867 153" fill="none" stroke="white" stroke-width="1.5" stroke-dasharray="3 6" opacity=".75"/>
      </svg>
      <button v-for="(area,i) in AREAS" :key="area[0]" class="rh-port" :style="{'--x':(13.5+i*24.4)+'%','--y':(i%2?59:71)+'%'}"
        :aria-pressed="i===r.region" @click="r.region=i">
        <i></i><strong>{{t(area[0])}}</strong><span>{{r.map.regions[i].count}} / 3</span>
      </button>
      <span class="rh-atlas-north" aria-hidden="true">✧ N</span>
    </div>
    <div class="rh-area">
      <article v-for="song in works" class="rh-box rh-flow" :key="song.id">
        <button class="rh-world-song" @click="play(song,r.o.mode)">
          <RhythmVista :scene="song.scene"/>
          <span>{{String(song.i+1).padStart(2,'0')}}　{{t(song.title)}}</span>
          <small>{{t(song.style)}} · {{song.meter}}</small>
        </button>
        <div class="rh-four">
          <button v-for="mode in MODES" :key="mode" class="rh-btn"
            :class="{soft:r.map.ways[song.i].includes(mode)}" @click="play(song,mode)">
            <Icon :name="r.map.ways[song.i].includes(mode)?'check':MODE_ICONS[mode]" :size="14"/>{{label(mode)}}
          </button>
        </div>
      </article>
    </div>
    <div class="rh-box rh-row rh-bonus">
      <Icon :name="region.complete?'check':region.opened?'unlock':'lock'"/>
      <b>{{t(AREAS[r.region][1])}}</b>
      <span class="rh-hint">{{region.complete?t('隐藏挑战已完成'):region.opened?t('挑战后半段的新指法，准确率达到 78% 即通关。'):t('在本海域任选一首，通关它的四种玩法。')}}</span>
      <button class="rh-btn soft rh-push" :disabled="!region.opened" @click="play(works[2],MODES[r.region],true)">{{t('隐藏挑战')}}</button>
    </div>
    <div class="rh-row">
      <h3>{{t('结局与纪念')}}</h3><span class="rh-hint">{{r.map.endings.length}} / 3</span>
      <label class="rh-check rh-push" v-if="r.map.all===48"><input type="checkbox" v-model="r.useFinale">{{t('使用纪念舞台')}}</label>
    </div>
    <div class="rh-area">
      <button class="rh-box rh-epilogue" v-for="(hint,id) in hints" :key="id" :disabled="!r.map.endings.includes(id)" @click="viewEnding(id)">
        <div class="rh-row"><Icon :name="r.map.endings.includes(id)?'play2':'lock'" :size="16"/><b>{{label(id)}}</b></div>
        <span class="rh-hint">{{t(hint)}}</span>
      </button>
    </div>
    <RhythmDialog v-if="ending" wide :title="label(ending)" @close="stop();ending=''">
      <div class="rh-banner rh-coda">
        <RhythmVista :scene="feature.scene"/>
        <div class="rh-banner-shade"></div>
        <div class="rh-banner-front"><small>FuFumidi · {{part+1}} / {{medley[ending].length}}</small>
          <h1>{{t(feature.title)}}</h1>
          <span>{{ending==='curtain'?t('四种玩法，四段回忆。谢谢你的演奏。'):t(captions[ending][part])}}</span>
        </div>
      </div>
      <div v-if="problem" role="alert">{{problem}}</div>
      <button class="rh-btn" @click="playing?stop():viewEnding(ending)">{{playing?t('停止'):t('再看一次')}}</button>
    </RhythmDialog>
  </section>
</template>
