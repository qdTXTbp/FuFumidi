<script setup>
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, nextTick } from 'vue';
import Icon from '../Icon.vue';
import { t } from '../../core/i18n.js';
import { MusicClock } from '../../core/rhythm/audio.js';
import { openControls } from '../../core/rhythm/controls.js';
import { Session, Playback, replayFrom } from '../../core/rhythm/session.js';
import { barAt, clock, noteName, SOUNDS, RULES, clamp } from '../../core/rhythm/score.js';
import { renderer } from '../../core/rhythm/draw.js';
import { keyName, keyForTarget, PAD_TEXT, padHint, pianoKeys } from '../../core/rhythm/input.js';
import { label, errorText } from '../../core/rhythm/labels.js';

const props=defineProps({run:{type:Object,required:true}});
const emit=defineEmits(['leave','finish','restart']);
const game=props.run;
const {chart,music,options:o,keys,media=[]}=game;
const canvas=ref(null),screen=ref(null),movie=ref(null);
const halted=ref(false),ready=ref(false),issue=ref(''),busy=ref(false);
const octave=ref(o.octave),volume=ref(o.volume),pass=ref(1),finishPass=ref(false),help=ref(false);
const hud=shallowRef({mode:chart.mode,rule:o.rule,sound:o.sound,now:0,score:0,combo:0,progress:0,
  bar:1,count:0,keys:[],pressed:[],route:'',waiting:false,caption:'',ranked:false,targets:[]});
const onlyWatch=!!(game.replay||o.auto);
const title=game.official?t(chart.title):chart.title;
const playableKeys=computed(()=>!onlyWatch&&['touch','pointer'].includes(o.device));
const pitched=computed(()=>hud.value.mode==='perform'&&hud.value.rule!=='rhythm');
const onScreen=computed(()=>pitched.value&&playableKeys.value);
const keyboard=computed(()=>pianoKeys(octave.value));
const awaitedPitch=computed(()=>hud.value.next?.extra||hud.value.next?.kind==='pedal'?null:hud.value.next?.pitch);
const stepHint=computed(()=>awaitedPitch.value==null?0:awaitedPitch.value<keyboard.value[0].pitch?-1:awaitedPitch.value>keyboard.value.at(-1).pitch?1:0);
function changeOctave(step){octave.value=clamp(octave.value+step,-4,5);}
const controlsText=computed(()=>({
  keyboard:pitched.value?t('下排 Z 起，上排 Q 起，用 [ 和 ] 切换八度'):keys.map(keyName).join('  ·  '),
  midi:pitched.value?t('按提示弹奏对应音高'):t('任意八度的 C、D、E、F'),
  pad:pitched.value?t('按住 LT 或 RT 换音组，↑ 降八度，→ 升八度'):t('方向左、方向下、A、B，开始键暂停'),
  pointer:t('点击判定线下方对应的琴键'),touch:t('轻触或长按对应的琴键，支持多指')
})[o.device]);
const pedal=chart.targets.some(n=>n.kind==='pedal');
const visuals=media.filter(x=>x.info.role!=='sample').map(({info,data})=>({
  id:info.hash,video:info.role==='video',src:URL.createObjectURL(new Blob([data],{type:info.mime}))
}));
const visual=shallowRef(visuals[0]||null),videoError=ref(false),sampleError=ref(false);
let sim,playback,other,audio,draw,controller,request,ended=false,destroyed=false,updated=-Infinity;
let wrong='',wrongAt=0;
const held=new Set();
function setup(){
  const hooks={
    sound:(...args)=>audio.hit(...args),release:token=>audio.lift(token),
    pedal:(token,down)=>audio.pedal(token,down),
    wrong:(target,pitch)=>{wrong=noteName(pitch)+' → '+noteName(target.pitch);wrongAt=performance.now()+1100;},
    judge:(detail,target,s)=>{
      if(detail.points===0&&detail.playedPitch==null)audio.missed(target,s);
      if(detail.pitchCorrect===false&&detail.playedPitch!=null){
        wrong=noteName(detail.playedPitch)+' → '+noteName(target.pitch);wrongAt=performance.now()+950;
      }
    },cue:e=>{
      if(e.type==='backdrop'){
        videoError.value=false;
        visual.value=visuals.find(x=>x.id===e.value)||null;
      }
    },preview:!!game.preview||!!game.replay,override:game.override
  };
  playback=game.replay?new Playback(music,chart,game.replay,hooks):null;
  sim=playback?.sim||new Session(music,chart,o,hooks);
  other=game.ghost?new Playback(music,chart,game.ghost):null;
  if(!onlyWatch&&sim.begin===sim.limit)throw Error('noTargets');
  audio.seek(sim.now,sim.start);
  syncMovie();
  updated=-Infinity;
}
function syncMovie(){
  const v=movie.value;if(!v||!sim)return;
  if(halted.value||sim.waiting||sim.now<sim.start){v.pause();return;}
  v.playbackRate=o.speed;
  if(v.duration>0){
    const time=(sim.now/1000)%v.duration;
    if(Math.abs(v.currentTime-time)>.25)v.currentTime=time;
  }
  if(v.paused)v.play().catch(()=>{videoError.value=true;});
}
function apply(input,stamp){
  if(ended||!sim||onlyWatch||(!ready.value&&input.kind!=='up'))return;
  if(halted.value&&input.kind==='down')return;
  const at=halted.value?sim.now:audio.stamp(stamp);
  sim.input({...input,at});
  if(!halted.value)audio.tick(sim);
  updated=-Infinity;
}
function applyChoice(kind,value){
  if(onlyWatch)return;
  apply({kind,value});paint();
}
function paint(){
  const bar=barAt(music,Math.max(0,sim.now));
  held.clear();
  for(const lane of controller?.pressed.values()||[])held.add(lane);
  const inputPitch=sim.mode==='perform'&&sim.rule!=='rhythm';
  const activeNotes=Array.from(controller?.pitches.values()||[]);
  const pressed=inputPitch&&activeNotes.length?new Set([...sim.holds.values()].map(h=>chart.targets[h.i].lane)):held;
  if(inputPitch&&sim.last&&activeNotes.includes(sim.last.playedPitch))pressed.add(sim.last.lane);
  if(held.has(4))pressed.add(4);
  draw(sim,{piano:inputPitch&&playableKeys.value,media:!!visual.value&&!videoError.value,beat:bar.beat,pressed,keys,octave:octave.value,ghost:other?.sim,domCaption:true});
  const ms=performance.now();
  if(ms-updated<42)return;
  updated=ms;
  const targets=sim.upcoming(18);
  const laneTargets=[0,1,2,3].map(l=>targets.find(x=>x.lane===l));
  const score=sim.score;
  const ghost=other?.sim.stats;
  const future=sim.chart.events.slice(sim.eventIndex,sim.eventIndex+12).find(e=>e.type==='mode'&&e.at<=sim.now+2000&&(!e.route||e.route===sim.route));
  hud.value={
    mode:sim.mode,rule:sim.rule,sound:sim.sound,now:sim.now,score,bar:bar.i+1,combo:sim.stats.combo,
    count:clamp(Math.ceil((sim.start-sim.now)/(500*o.speed)),0,4),waiting:sim.waiting,ranked:sim.ranked,
    reduced:sim.reduced,progress:clamp((sim.now-sim.start)/Math.max(1,sim.end-sim.start),0,1),
    route:label(sim.route),caption:t(sim.show.caption),pressed:Array.from(pressed),activeNotes,targets:laneTargets,
    wrong:wrongAt>ms?wrong:'',incoming:future?.value,next:sim.next,other:ghost?.best??0,
    delta:score-(other?.sim.score||0),
    keys:laneTargets.map((n,l)=>{
      if(o.device==='pad')return inputPitch&&n&&!n.extra?padHint(n.pitch,octave.value):PAD_TEXT[l];
      if(inputPitch&&n&&!n.extra)return o.device==='keyboard'?keyForTarget(n,true,octave.value,keys):noteName(n.pitch);
      if(o.device==='midi')return ['C','D','E','F'][l];
      return o.device==='keyboard'?keyName(keys[l]):String(l+1);
    })
  };
  syncMovie();
}
function frame(){
  if(ended||destroyed)return;
  controller?.poll();
  if(ready.value&&!halted.value){
    const at=audio.position-o.offset*o.speed;
    if(playback)playback.advance(at);else sim.advance(at);
    other?.advance(sim.now);
    audio.tick(sim);
    paint();
    if(sim.complete){
      if(o.loop&&!finishPass.value){
        controller?.releaseAll();pass.value++;setup();
      }else{
        ended=true;
        const replay=game.replay||replayFrom(sim,game.hash);
        emit('finish',{replay,summary:sim.summary(),passes:pass.value});
        return;
      }
    }
  }
  request=requestAnimationFrame(frame);
}
function pause(){
  if(halted.value||ended||!ready.value)return;
  halted.value=true;
  audio.freeze();movie.value?.pause();updated=-Infinity;paint();
  nextTick(()=>screen.value?.querySelector('[data-resume]')?.focus());
}
async function resume(){
  if(!ready.value||ended||issue.value)return;
  if(audio.ctx.state!=='running')await audio.ctx.resume();
  audio.resume();
  if(sim.waiting)audio.freeze(sim.now,true);
  halted.value=false;screen.value?.focus();syncMovie();
}
function toggle(){if(halted.value)resume();else pause();}
function lost(){pause();issue.value=label('noDevice');}
function blur(){pause();controller?.releaseAll();}
function hidden(){if(document.hidden)blur();}
function pointer(e,lane,pitch=null){
  if(!playableKeys.value||halted.value)return;
  controller?.pointerDown(e,lane,pitch);
}
function trapTab(e){
  const region=halted.value?screen.value.querySelector('.rs-panel'):screen.value;
  const buttons=[...region.querySelectorAll('button:not([disabled]),input:not([disabled]),select:not([disabled])')];
  if(!buttons.length)return;
  e.preventDefault();
  const index=buttons.indexOf(document.activeElement);
  buttons[(index<0?0:(index+(e.shiftKey?-1:1)+buttons.length)%buttons.length)].focus();
}
function leave(){ended=true;emit('leave');}
async function start(){
  busy.value=true;issue.value='';
  try{
    const sample=media.find(x=>x.info.role==='sample')?.data;
    audio=new MusicClock(music,chart,o,{output:game.output,samples:sample?.buffer.slice(sample.byteOffset,sample.byteOffset+sample.byteLength)});
    draw=renderer(canvas.value);
    controller=openControls({device:onlyWatch?'watch':o.device,midiId:game.midiId,keys,octave:o.octave,
      action:apply,pause:toggle,shift:value=>{octave.value=value;},lost,
      targets:()=>sim?.upcoming()||[],pitched:()=>sim?.mode==='perform'&&sim.rule!=='rhythm',
      enabled:()=>ready.value&&!halted.value&&!ended});
    await Promise.all([audio.prepare(),controller.connect()]);
    if(destroyed)return;
    sampleError.value=audio.sampleUnavailable;
    setup();ready.value=true;screen.value?.focus();frame();
  }catch(e){if(!destroyed){issue.value=errorText(e);halted.value=true;}}
  finally{busy.value=false;}
}
onMounted(()=>{
  window.addEventListener('blur',blur);document.addEventListener('visibilitychange',hidden);
  start();
});
onBeforeUnmount(()=>{
  destroyed=ended=true;
  cancelAnimationFrame(request);controller?.close();audio?.close();
  window.removeEventListener('blur',blur);document.removeEventListener('visibilitychange',hidden);
  visuals.forEach(v=>URL.revokeObjectURL(v.src));
});
</script>
<template>
  <section class="rh-stage" data-rhythm-stage ref="screen" role="dialog" aria-modal="true" :aria-label="title" tabindex="-1" @contextmenu.prevent @keydown.tab="trapTab">
    <template v-if="visual&&!videoError">
      <video v-if="visual.video" class="rs-media" :src="visual.src" muted playsinline loop ref="movie" @error="videoError=true" />
      <img v-else class="rs-media" :src="visual.src" alt="" @error="videoError=true">
    </template>
    <canvas ref="canvas" class="rs-display" aria-hidden="true"></canvas>
    <header class="rs-hud">
      <button class="rs-hold" @click="pause" :aria-label="t('暂停')"><Icon name="pause" :size="20"/></button>
      <div class="rs-piece"><strong>{{title}}</strong>
        <small>{{label(hud.mode)}} · {{t('小节')}} {{hud.bar}}/{{music.bars.length}} · {{clock(hud.now)}}</small>
      </div>
      <div class="rs-center">
        <span>{{game.replay?t('回放'):o.auto?t('自动演示'):game.preview?t('试玩'):hud.ranked?label('ranked'):label(o.level)}}</span>
        <span v-if="o.loop">{{finishPass?t('最后一轮'):'↻'}} {{pass}}</span><span v-if="hud.route">{{hud.route}}</span>
        <span v-if="hud.reduced">{{t('精简动作')}}</span>
      </div>
      <div class="rs-score">{{hud.score.toLocaleString()}}<small>{{hud.combo}} COMBO</small></div>
    </header>
    <div class="rs-line"><i :style="{transform:'scaleX('+hud.progress+')'}"></i></div>
    <div class="rs-message">
      <span v-if="game.ghost">{{t('幽灵')}} {{hud.other}} × &nbsp; {{hud.delta>=0?'+':''}}{{hud.delta}}</span>
      <span v-if="hud.incoming">→ {{label(hud.incoming)}}</span>
      <strong v-if="hud.wrong">{{hud.wrong}}</strong>
      <span v-else-if="hud.waiting">{{t('等你弹奏')}} · {{hud.next?.kind==='pedal'?label('pedal'):pitched&&!hud.next?.extra?noteName(hud.next?.pitch):hud.keys[hud.next?.lane]}}</span>
      <span v-else-if="hud.caption">{{hud.caption}}</span>
      <span v-else-if="sampleError&&hud.count">{{t('采样不可用，已切换到内置音色')}}</span>
    </div>
    <div v-if="hud.count&&!halted" class="rs-count"><b>{{hud.count}}</b><span>{{onlyWatch?t('自动演示'):controlsText}}</span></div>
    <div v-if="onScreen" class="rs-pads rs-keyboard" aria-hidden="true">
      <div class="rs-pad" :class="{hint:stepHint===-1}" @pointerdown.prevent="changeOctave(-1)">−<small>8va</small></div>
      <div class="rs-keys">
        <div v-for="key in keyboard" :key="key.pitch" class="rs-key" :data-rhythm-key="key.pitch"
          :class="{black:key.black,live:hud.activeNotes?.includes(key.pitch),hint:key.pitch===awaitedPitch}"
          :style="{left:key.left+'%',width:key.width+'%'}" @pointerdown="pointer($event,key.pitch%4,key.pitch)" @mousedown="pointer($event,key.pitch%4,key.pitch)">
          {{noteName(key.pitch)}}
        </div>
      </div>
      <div class="rs-pad" :class="{hint:stepHint===1}" @pointerdown.prevent="changeOctave(1)">+<small>8va</small></div>
      <div v-if="hud.next?.extra" class="rs-beats">
        <div v-for="i in 4" :key="i" data-rhythm-key class="rs-pad" :class="{hint:hud.next.lane===i-1}" @pointerdown="pointer($event,i-1)" @mousedown="pointer($event,i-1)">{{i}}</div>
      </div>
      <div v-if="pedal" data-rhythm-key class="rs-pedal" :class="{live:hud.pressed.includes(4)}" @pointerdown="pointer($event,4)" @mousedown="pointer($event,4)">♩</div>
    </div>
    <div v-else class="rs-pads" aria-hidden="true">
      <div v-for="(key,i) in hud.keys" :key="i" class="rs-pad" :class="{live:hud.pressed.includes(i)}" data-rhythm-key @pointerdown="pointer($event,i)" @mousedown="pointer($event,i)">
        <small v-if="pitched&&hud.targets[i]&&!hud.targets[i].extra&&['keyboard','pad'].includes(o.device)">{{noteName(hud.targets[i].pitch)}}</small>{{key}}
      </div>
      <div v-if="pedal" class="rs-pedal" :class="{live:hud.pressed.includes(4)}" data-rhythm-key @pointerdown="pointer($event,4)" @mousedown="pointer($event,4)">{{o.device==='keyboard'?'⇧':o.device==='pad'?'RB':'♩'}}</div>
    </div>
    <div v-if="halted" class="rs-veil">
      <section class="rs-panel rh-scope">
        <div class="rh-row"><span class="rh-eyebrow">{{label(hud.mode)}} · {{clock(hud.now)}}</span><span class="rh-push">Esc</span></div>
        <h2>{{issue||t('已暂停')}}</h2>
        <p v-if="sampleError">{{t('采样不可用，已切换到内置音色')}}</p>
        <p v-if="videoError">{{t('缺少可选素材，将使用内置舞台。')}}</p>
        <p>{{title}} · {{controlsText}}</p>
        <template v-if="!issue">
          <div class="rh-field"><span>{{t('音量')}}</span><input type="range" min="0" max="1" step=".01" v-model.number="volume" @input="audio.volume(+$event.target.value)"></div>
          <template v-if="!onlyWatch">
            <label class="rh-field">{{t('声音反馈')}}<select :value="hud.sound" @change="applyChoice('sound',$event.target.value)"><option v-for="v in SOUNDS" :value="v" :key="v">{{label(v)}}</option></select></label>
            <label v-if="hud.mode==='perform'" class="rh-field">{{t('演奏判定')}}<select :value="hud.rule" @change="applyChoice('rule',$event.target.value)"><option v-for="v in RULES" :key="v" :value="v">{{label(v)}}</option></select></label>
            <p v-if="o.entry==='ranked'">{{hud.ranked?t('开启等待、辅助或更改判定后，本局会单独记录。'):t('本局已转为练习或辅助记录。')}}</p>
          </template>
          <button class="rh-btn text" @click="help=!help">{{t('操作说明')}} <Icon name="chevron"/></button>
          <p v-if="help">{{t('音符碰到亮线时按下，带尾音符按住至尾端。金色标记重音或关键动作。')}} {{pitched?label(hud.rule):''}}</p>
        </template>
        <div class="rh-row rs-actions">
          <button v-if="!issue" class="rh-btn primary" @click="resume" data-resume><Icon name="play"/>{{t('继续')}}</button>
          <button class="rh-btn" @click="emit('restart')" :disabled="busy"><Icon name="refresh"/>{{issue?t('重试'):t('重新开始')}}</button>
          <button v-if="o.loop" class="rh-btn" @click="finishPass=!finishPass;resume()">{{finishPass?t('继续循环'):t('本轮结束后结算')}}</button>
          <button class="rh-btn text" @click="leave">{{t('退出演奏')}}</button>
        </div>
      </section>
    </div>
  </section>
</template>
