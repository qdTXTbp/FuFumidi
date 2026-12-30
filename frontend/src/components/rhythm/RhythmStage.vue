<script setup>
import { difficultyLabel } from '../../core/rhythm/labels.js';
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, nextTick } from 'vue';
import { layout } from '../../core/rhythm/recital-paint.js';
import { beatDuration, enhanced, scoreDynamics, stageCues, stageFinished, stageTime } from '../../core/rhythm/show-clock.js';
import { stageVideo } from '../../core/rhythm/stage-media.js';
import { showInk } from '../../core/rhythm/show-field.js';
import { bandOf, BANDS } from '../../core/rhythm/evaluation.js';
import { ownsTheme } from '../../core/rhythm/rewards.js';
import { levelOf } from '../../core/rhythm/difficulty.js';
import { libraryInk } from '../../core/rhythm/library-art.js';
import StageBackground from './StageBackground.vue';
import RecitalSwatch from './RecitalSwatch.vue';
import { preset, THEME_CATALOG, isRecitalSkin, publicBackground, keyStyle } from '../../core/rhythm/theme.js';
import Icon from '../Icon.vue';
import { t } from '../../core/i18n.js';
import { MusicClock } from '../../core/rhythm/audio.js';
import { openControls } from '../../core/rhythm/controls.js';
import { partnerEvent, roleOf } from '../../core/rhythm/ensemble.js';
import { Session, Playback, replayFrom } from '../../core/rhythm/session.js';
import { barAt, lowerBound, beatNumber, clock, noteName, SOUNDS, RULES, clamp } from '../../core/rhythm/score.js';
import { keyLights } from '../../core/rhythm/key-feedback.js';
import { renderer } from '../../core/rhythm/draw.js';
import { createFrameMeter, frameReading } from '../../core/rhythm/frame-meter.js';
import { keyName, keyForTarget, SIX_PAD_TEXT, padHint, pianoKeys } from '../../core/rhythm/input.js';
import { label, errorText } from '../../core/rhythm/labels.js';

const props=defineProps({run:{type:Object,required:true}});
const emit=defineEmits(['leave','finish','restart']);
const game=props.run;
const {chart,music,options:o,keys,media=[]}=game;
const lanes=keys.length;
let beatIn;
const look=ref(game.look?{...game.look,background:{...game.look.background}}:{theme:preset(),background:publicBackground()});
const motionQuery=matchMedia('(prefers-reduced-motion: reduce)');
const systemQuiet=ref(motionQuery.matches);
function motionChanged(){
  systemQuiet.value=motionQuery.matches;
  if(ready.value&&halted.value)nextTick(paint);
}
const noFlash=computed(()=>game.feedback?.flash===false||o.reduceMotion||focus.value||systemQuiet.value);
const paintFeel=computed(()=>noFlash.value?{...game.feedback,flash:false}:game.feedback);
const staged=computed(()=>enhanced(game.feedback)&&!onScreen.value);
const materials=computed(()=>staged.value?showInk(look.value.theme,game.feedback):null);
const personal=computed(()=>look.value.background.type!=='author'&&(!staged.value||look.value.background.type!=='sleeve'));
const flat=computed(()=>look.value.background.type==='sleeve'||look.value.background.type==='color');
const background=ref(null),focus=ref(game.focus||false),slowStage=ref(false);
const bgFailure=ref(false),mediaInput=ref(null),mediaWarning=ref(''),ghostVisible=ref(true);
let lastDraw=0,lag=0;
const meter=game.feedback?.diagnostics?createFrameMeter():null;
const frameStats=shallowRef(null);
function resetMeter(){
  meter?.reset();
  frameStats.value=null;
}
const availableThemes=THEME_CATALOG.filter(p=>ownsTheme(game.wallet,p.source));
function presetChange(event){
  const id=Number(event.target.value);
  if(id>=0&&!ownsTheme(game.wallet,id))return;
  look.value.theme=id<0&&game.look?game.look.theme:preset(id);
  paint();
}
function sceneChange(event){
  look.value.background.type=event.target.value;bgFailure.value=false;mediaWarning.value='';
  nextTick(paint);
}
function chooseMedia(e){
  const file=e.target.files?.[0];e.target.value='';
  if(!file)return;
  if(file.size>256*1024*1024||!['image/png','image/jpeg','image/webp','video/mp4','video/webm'].includes(file.type)){
    mediaWarning.value=t('请选择 256 MB 以内的图片或视频');return;
  }
  look.value.blob=file;look.value.background.type=file.type.startsWith('video')?'video':'image';
  mediaWarning.value='';bgFailure.value=false;nextTick(paint);
}
const canvas=ref(null),screen=ref(null),movie=ref(null),poster=ref(null);
const halted=ref(false),ready=ref(false),issue=ref(''),busy=ref(false);
const octave=ref(o.octave),volume=ref(o.volume),pass=ref(1),finishPass=ref(false),help=ref(false);
const hud=shallowRef({mode:chart.mode,rule:o.rule,sound:o.sound,now:0,score:0,completion:0,combo:0,progress:0,
  bar:1,count:0,keys:[],pressed:[],lights:0,route:'',waiting:false,caption:'',ranked:false,targets:[]});
const grades=computed(()=>({perfect:t('完美'),good:t('良好'),ok:t('良好'),miss:t('错失'),
  early:t('偏早'),late:t('偏晚'),tail:t('松开')}));
const size=shallowRef([window.innerWidth,window.innerHeight]);
let observe;
// Use the renderer geometry after transforms and resizing. A tap should land
// on the same pearl whether the current skin is vertical, arced or fanned.
const geometry=computed(()=>layout(...size.value,look.value.theme,game.feedback));
const padStyle=computed(()=>{
  const h=size.value[1],{width,floor,radius}=geometry.value;
  const span=Math.max(30,Math.min(h-floor,Math.max(52,radius*1.58+38)));
  const offset=staged.value?Math.min(42,Math.max(23,h*.041)):isRecitalSkin(look.value.theme.source)?h*.048:radius*1.51+21;
  return {width:width+'px',bottom:(h-floor-span)+'px',height:span*2+'px',
    '--rs-cap-offset':Math.min(h-floor-15,offset)+'px'};
});
const pads=computed(()=>{
  const g=geometry.value;
  return keys.map((_,i)=>({
    ...keyStyle(look.value.theme,i,game.feedback?.contrast),
    ...(materials.value?{'--key-color':materials.value.lanes[i],'--key-opacity':1}:{}),
    '--arc':(g.y(i,1)-g.floor)+'px',
    '--cap-x':(g.x(i,1)-(size.value[0]-g.width)/2-(i+.5)*g.width/6)+'px'
  }));
});
// The pause elapsed time spans the entire recording. Keep the selected
// rehearsal's audible interval visible as well, including the final short bar.
const loopLabel=computed(()=>{
  if(!o.loop||!music.bars.length)return '';
  const from=o.from||0,to=Math.min(o.to||music.length,music.length);
  // Authored bar boundaries are rounded to the nearest millisecond in options.
  // Count rounded starts <= from, then starts < to for the exclusive end.
  const first=Math.max(1,lowerBound(music.bars,from+0.5));
  const last=lowerBound(music.bars,to-0.5);
  return t('练习')+' · '+t('小节')+' '+first+'–'+Math.max(first,last)+' · '+clock(from)+'–'+clock(to);
});
const mods=computed(()=>[
  o.noteMode==='hard'?t('困难音符'):o.noteMode==='easy'?t('简易音符'):'',
  o.noMiss?t('不容差错'):'',o.veil?t('谱面干扰'):''
].filter(Boolean).join(' · '));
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
  midi:pitched.value?t('按提示弹奏对应音高'):'C · D · E · F♯ · G♯ · A♯',
  pad:pitched.value?t('按住 LT 或 RT 换音组，↑ 降八度，→ 升八度'):SIX_PAD_TEXT.slice(0,6).join(' · '),
  pointer:t('点击判定线下方对应的琴键'),touch:t('轻触或长按对应的琴键，支持多指')
})[o.device]);
const pedal=chart.targets.some(n=>n.kind==='pedal');
const visuals=media.filter(x=>x.info.role!=='sample').map(({info,data})=>({
  id:info.hash,video:info.role==='video',src:URL.createObjectURL(new Blob([data],{type:info.mime}))
}));
const bankError=ref(''),bankStatus=ref('');
const visual=shallowRef(visuals[0]||null),videoError=ref(false),sampleError=ref(false);
const backdrops=new Map(visuals.map(item=>[item.id,item]));
const movieClock=stageVideo(mediaError);
let cuesAt,songTime=0,pausedAt=0,frozenAt=null;
let partner,partnerCursor=0,rounds=0;
let sim,playback,other,audio,draw,controller,request,ended=false,destroyed=false,updated=-Infinity;
let wrong='',wrongAt=0;
const held=new Set();
function setup(deferClock=false){
  if(enhanced(game.feedback))scoreDynamics(music);
  beatIn=clamp(beatDuration(barAt(music,o.from),o.from)/o.speed,200,1200);
  lastDraw=0;lag=0;slowStage.value=false;resetMeter();
  partnerCursor=0;
  const hooks={countIn:beatIn*2,
    sound:(...args)=>audio.hit(...args),release:token=>audio.lift(token),
    pedal:(token,down)=>audio.pedal(token,down),
    wrong:(target,pitch)=>{audio.fx.trigger('wrong',target.lane);wrong=noteName(pitch)+' → '+noteName(target.pitch);wrongAt=performance.now()+1100;},
    attack:(target,{grade})=>{
      if(!onlyWatch&&grade>0&&target.kind==='hold')audio.fx.trigger('hold',target.lane);
    },
    judge:(detail,target,s)=>{
      if(!onlyWatch)audio.fx.judge(detail,target,s.stats.combo);
      if(detail.points===0&&detail.playedPitch==null)audio.missed(target,s);
      if(detail.pitchCorrect===false&&detail.playedPitch!=null){
        wrong=noteName(detail.playedPitch)+' → '+noteName(target.pitch);wrongAt=performance.now()+950;
      }
    },preview:!!game.preview,override:game.override
  };
  playback=game.replay?new Playback(music,chart,game.replay,hooks):null;
  sim=playback?.sim||new Session(music,chart,o,hooks);
  cuesAt=stageCues(sim);
  movieClock.stop();frozenAt=null;
  other=game.ghost?new Playback(music,chart,game.ghost):null;
  if(!onlyWatch&&sim.begin===sim.limit)throw Error('noTargets');
  if(!deferClock)audio.seek(sim.now,sim.start);
  updated=-Infinity;
}
// Let the renderer submit the opening scenery before the audio count-in.
// No chart advance, input, audio tick or diagnostic sample belongs to this pass.
let cancelOpening=null,pauseOnStart=false;
function prepareOpening(){
  return new Promise((resolve,reject)=>{
    let handle,previous,stable=0;
    const finish=error=>{
      if(cancelOpening!==finish)return;
      cancelOpening=null;
      cancelAnimationFrame(handle);
      clearTimeout(limit);
      if(error)reject(error);else resolve();
    };
    const step=stamp=>{
      if(cancelOpening!==finish)return;
      if(destroyed||ended||document.hidden||pauseOnStart){finish();return;}
      stable=previous!=null&&stamp>previous&&stamp-previous<35?stable+1:0;
      if(stable>=2){finish();return;}
      previous=stamp;
      try{
        paint(sim.now);
        handle=requestAnimationFrame(step);
      }catch(error){finish(error);}
    };
    cancelOpening=finish;
    const limit=setTimeout(finish,500);
    step();
  });
}
function mediaError(event){
  const node=event.currentTarget||event;
  if(destroyed||!visual.value||node!==(visual.value.video?movie.value:poster.value)||
    node.getAttribute('src')!==visual.value.src)return;
  movieClock.stop();videoError.value=true;
}
function syncMovie(){
  const v=movie.value;
  if(!v||!sim||destroyed||ended||personal.value||focus.value||videoError.value||
    v.getAttribute('src')!==visual.value?.src){movieClock.stop();return;}
  const time=Math.max(sim.start,songTime);
  if(noFlash.value||look.value.background.frozen)frozenAt??=time;
  else frozenAt=null;
  movieClock.sync(v,frozenAt??time,frozenAt!=null||halted.value||sim.waiting||songTime<sim.start,o.speed);
}
function advancePartner(at){
  while(game.companion&&partnerCursor<game.companion.length&&game.companion[partnerCursor].at<=at){
    sim.input(game.companion[partnerCursor++]);
  }
}
function apply(input,stamp){
  if(ended||!sim||sim.complete||onlyWatch||!ready.value)return;
  if(halted.value&&input.kind==='down')return;
  const at=halted.value?sim.now:audio.stamp(stamp)+(input.player===2?(o.offset-game.partnerLag)*o.speed:0);
  advancePartner(at);
  if(input.kind==='down')audio.fx.trigger('key',input.lane);
  sim.input({...input,at});
  if(!halted.value)audio.tick(sim);
  updated=-Infinity;
}
function applyChoice(kind,value){
  if(onlyWatch)return;
  apply({kind,value});paint();
}
function paint(audible){
  if(!sim||ended||destroyed)return;
  songTime=stageTime(sim,audible??(halted.value?pausedAt:audio.audibleAt()));
  const cues=cuesAt(songTime);
  const scene=cues.backdrop==null?visuals[0]||null:backdrops.get(cues.backdrop)||null;
  if(scene!==visual.value){
    movieClock.stop();frozenAt=null;videoError.value=false;visual.value=scene;
  }
  syncMovie();
  const bar=barAt(music,Math.max(0,songTime));
  const beat=beatNumber(bar,songTime),phase=(beat-Math.floor(beat))*1000;
  held.clear();
  for(const lane of controller?.pressed.values()||[])held.add(lane);
  for(const lane of partner?.pressed.values()||[])held.add(lane);
  const inputPitch=sim.mode==='perform'&&sim.rule!=='rhythm';
  const activeNotes=Array.from(controller?.pitches.values()||[]);
  const pressed=inputPitch&&activeNotes.length?new Set([...sim.holds.values()].map(h=>chart.targets[h.i].lane)):held;
  if(inputPitch&&sim.last&&activeNotes.includes(sim.last.playedPitch))pressed.add(sim.last.lane);
  if(held.has(lanes))pressed.add(lanes);
  const wall=performance.now();
  if(!halted.value){
    lag=clamp(lag+(lastDraw&&wall-lastDraw>34?2:-.25),0,24);lastDraw=wall;
    slowStage.value=lag>6;
  }
  if(personal.value&&!focus.value)background.value?.render(Math.max(sim.start,songTime),halted.value||sim.waiting||songTime<sim.start,o.speed);
  draw(sim,{
    songTime,cues,phase,beat:bar.beat,grades:grades.value,theme:look.value.theme,flat:flat.value,
    focus:focus.value,quiet:noFlash.value,slow:slowStage.value,lag,feel:paintFeel.value,
    motion:noFlash.value||look.value.background.frozen?0:look.value.background.motion,
    media:!focus.value&&(personal.value||!!visual.value&&!videoError.value),
    partnerKeys:game.partnerKeys,piano:inputPitch&&playableKeys.value,pressed,keys,octave:octave.value,
    ghost:ghostVisible.value?other?.sim:null,domCaption:true
  });
  const ms=performance.now();
  const lights=noFlash.value||lag>6?0:keyLights(sim);
  const milestone=sim.now-sim.reaction.milestone<420*sim.options.speed?Math.floor(sim.stats.combo/25)*25:0;
  const caption=t(cues.caption);
  if(ms-updated<42&&hud.value.milestone===milestone&&hud.value.waiting===sim.waiting&&hud.value.caption===caption&&lights===hud.value.lights&&hud.value.combo===sim.stats.combo&&hud.value.pressed.length===pressed.size&&hud.value.pressed.every(k=>pressed.has(k))
    &&hud.value.activeNotes?.length===activeNotes.length&&hud.value.activeNotes.every(k=>activeNotes.includes(k)))return;
  updated=ms;
  const targets=sim.upcoming(18);
  const laneTargets=keys.map((_,l)=>targets.find(x=>x.lane===l));
  const score=sim.score;
  const ghost=other?.sim.stats;
  const future=sim.chart.events.slice(sim.eventIndex,sim.eventIndex+12).find(e=>e.type==='mode'&&e.at<=sim.now+2000&&(!e.route||e.route===sim.route));
  hud.value={
    mode:sim.mode,rule:sim.rule,sound:sim.sound,now:songTime,score,completion:sim.completion,
    accuracy:sim.stats.total?sim.stats.credit*100/sim.stats.total:null,bar:bar.i+1,combo:sim.stats.combo,milestone,
    count:clamp(Math.ceil((sim.start-songTime)/(beatIn*o.speed)),0,2),waiting:sim.waiting,ranked:sim.ranked,
    reduced:sim.reduced,progress:clamp((songTime-sim.start)/Math.max(1,sim.end-sim.start),0,1),
    route:label(sim.route),caption,pressed:Array.from(pressed),lights,activeNotes,targets:laneTargets,
    wrong:wrongAt>ms?wrong:'',incoming:future?.value,next:sim.next,other:ghost?.best??0,
    delta:score-(other?.sim.score||0),
    keys:laneTargets.map((n,l)=>{
      if(o.duet&&o.device==='keyboard'&&n&&roleOf(n,music,o.duet)===2)return game.companion?'P2':keyName(game.partnerKeys[l]);
      if(o.device==='pad')return inputPitch&&n&&!n.extra?padHint(n.pitch,octave.value,lanes):SIX_PAD_TEXT[l];
      if(inputPitch&&n&&!n.extra)return o.device==='keyboard'?keyForTarget(n,true,octave.value,keys):noteName(n.pitch);
      if(o.device==='midi')return ['C','D','E','F♯','G♯','A♯'][l];
      return o.device==='keyboard'?keyName(keys[l]):String(l+1);
    })
  };
}
function frame(timestamp){
  if(ended||destroyed)return;
  controller?.poll();
  if(ready.value&&!halted.value){
    const problem=audio.outputIssue||audio.backing?.issue;
    if(problem){
      issue.value=errorText(problem);pause();return;
    }
    if(audio.backing && audio.ctx.state!=='running')pause();
    if(halted.value){request=requestAnimationFrame(frame);return;}
    const audible=audio.audibleAt();
    const at=audible-o.offset*o.speed;
    advancePartner(at);
    if(playback)playback.advance(at);else sim.advance(at);
    other?.advance(sim.now);
    audio.tick(sim);
    // Exclude incidental repaints caused by input, pause or a resize.
    const reading=meter?.sample(timestamp);
    if(reading)frameStats.value=reading;
    paint(audible);
    if(stageFinished(sim,audible)){
      if(o.loop&&!sim.failed&&!finishPass.value){
        controller?.releaseAll();partner?.releaseAll();
        if(game.ramp){
          rounds=sim.summary().accuracy>=90?rounds+1:0;
          if(rounds===2&&o.speed<1){o.speed=Math.min(1,Math.round((o.speed+.05)*100)/100);rounds=0;}
        }
        pass.value++;setup();paint(sim.now);
      }else{
        ended=true;
        audio.freeze();movieClock.stop();background.value?.suspend();
        const replay=game.replay||replayFrom(sim,game.hash);
        emit('finish',{replay,summary:sim.summary(),passes:pass.value,volume:volume.value});
        return;
      }
    }
  }
  request=requestAnimationFrame(frame);
}
function pause(){
  if(cancelOpening){pauseOnStart=true;cancelOpening();return;}
  if(halted.value||ended||!ready.value)return;
  pausedAt=audio.audibleAt();
  halted.value=true;
  resetMeter();
  audio.freeze();updated=-Infinity;paint();
  nextTick(()=>screen.value?.querySelector('[data-resume]')?.focus());
}
async function resume(){
  if(!ready.value||!halted.value||ended||issue.value)return;
  if(audio.ctx.state!=='running'){
    try{await audio.ctx.resume();}
    catch{issue.value=label('soundUnavailable');return;}
    if(destroyed||ended||document.hidden)return;
  }
  const problem=audio.outputIssue||audio.backing?.issue;
  if(problem || audio.ctx.state!=='running'){issue.value=errorText(problem||Error('soundUnavailable'));return;}
  audio.resume();
  if(sim.waiting)audio.freeze(sim.now,true);
  lastDraw=0;
  halted.value=false;screen.value?.focus();paint();
}
function toggle(){if(halted.value)resume();else pause();}
function lost(){pause();issue.value=label('noDevice');}
function blur(){pause();controller?.releaseAll();partner?.releaseAll();}
function hidden(){if(document.hidden)blur();}
function pointer(e,lane,pitch=null){
  if(!playableKeys.value||halted.value)return;
  controller?.pointerDown(e,lane,pitch);
}
function trapTab(e){
  const region=halted.value?screen.value.querySelector('.rs-panel'):screen.value;
  if(!region)return;
  const buttons=[...region.querySelectorAll('button:not([disabled]),input:not([disabled]),select:not([disabled]),summary')]
    .filter(el=>el.getClientRects().length&&!el.closest('[inert]'));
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
    audio=new MusicClock(music,chart,o,{output:game.output,feedback:game.feedback,tapSfx:game.tapSfx?.bytes,samples:sample?.buffer.slice(sample.byteOffset,sample.byteOffset+sample.byteLength)});
    draw=renderer(canvas.value);
    controller=openControls({device:onlyWatch?'watch':o.device,midiId:game.midiId,keys,octave:o.octave,
      action:apply,pause:toggle,shift:value=>{octave.value=value;},lost,
      targets:()=>sim?.upcoming()||[],pitched:()=>sim?.mode==='perform'&&sim.rule!=='rhythm',
      enabled:()=>ready.value&&!halted.value&&!ended});
    if(!onlyWatch&&o.duet&&!game.companion){
      partner=openControls({device:o.device,midiId:game.partnerId,keys:game.partnerKeys,octave:o.octave,
        action:(e,stamp)=>apply(partnerEvent(e),stamp),lost,
        targets:()=>sim?.upcoming()||[],pitched:()=>o.device==='midi'&&sim?.mode==='perform'&&sim.rule!=='rhythm',
        enabled:()=>ready.value&&!halted.value&&!ended});
    }
    await Promise.all([audio.prepare(),controller.connect(),partner?.connect()]);
    if(destroyed)return;
    sampleError.value=audio.sampleUnavailable||audio.tapUnavailable;
    bankStatus.value=audio.backing?t('音频联动'):audio.bank?'SF2':t('内置音色');
    bankError.value=audio.bankUnavailable?(audio.bankMessage||t('音色包加载失败，正在使用内置音色')):'';
    const prepare=staged.value&&game.feedback.production==='theatre'&&!focus.value&&!personal.value&&
      !visuals.length&&!document.hidden&&!bankError.value;
    setup(prepare);
    if(prepare){
      await prepareOpening();
      if(destroyed||ended)return;
      lastDraw=lag=0;slowStage.value=false;updated=-Infinity;
      audio.seek(sim.now,sim.start);
    }
    ready.value=true;screen.value?.focus();
    if(bankError.value||document.hidden||pauseOnStart)pause();
    else if(!onlyWatch)audio.fx.trigger('enter');
    frame();
  }catch(e){if(!destroyed){issue.value=errorText(e);halted.value=true;}}
  finally{busy.value=false;}
}
onMounted(()=>{
  motionQuery.addEventListener('change',motionChanged);
  observe=new ResizeObserver(()=>{
    if(!canvas.value)return;
    size.value=[canvas.value.clientWidth,canvas.value.clientHeight];
    if(ready.value&&halted.value)paint();
  });
  observe.observe(canvas.value);
  window.addEventListener('blur',blur);document.addEventListener('visibilitychange',hidden);
  start();
});
onBeforeUnmount(()=>{
  motionQuery.removeEventListener('change',motionChanged);
  observe?.disconnect();destroyed=ended=true;cancelOpening?.();
  movieClock.stop();
  cancelAnimationFrame(request);controller?.close();partner?.close();audio?.close();
  window.removeEventListener('blur',blur);document.removeEventListener('visibilitychange',hidden);
  visuals.forEach(v=>URL.revokeObjectURL(v.src));
});
</script>
<template>
  <section class="rh-stage rs-recital" :data-show="staged?game.feedback.production:'theme'" :class="{'rs-quiet':noFlash||hud.reduced}" :style="{...libraryInk,'--rs-first':look.theme.keys[0].color,'--rs-last':look.theme.holdColor||look.theme.keys[5].color,'--rs-ink':look.theme.ink}"   data-rhythm-stage ref="screen" role="dialog" aria-modal="true" :aria-label="title" tabindex="-1" @contextmenu.prevent @keydown.tab="trapTab">
    <div class="rs-performance" :inert="halted">
    <StageBackground v-if="personal&&!focus" :slow="slowStage||hud.reduced||game.feedback?.quality==='fast'" :quiet="noFlash" ref="background" :look="look" :bytes="game.bytes" :music="music" @fallback="bgFailure=true"/>
    <template v-else-if="!focus&&visual&&!videoError">
      <video v-if="visual.video" :key="visual.src" class="rs-media" :src="visual.src" muted playsinline loop ref="movie" @loadedmetadata="syncMovie" @error="mediaError" />
      <img v-else :key="'image-'+visual.src" class="rs-media" :src="visual.src" ref="poster" alt="" @error="mediaError">
    </template>
    <canvas ref="canvas" class="rs-display" aria-hidden="true"></canvas>
    <header class="rs-hud">
      <div class="rs-piece">
        <strong class="rs-title" :title="title"><span>{{title}}</span><span>{{t(BANDS[bandOf(o.level)].title)}} · Lv.{{levelOf(o.level)}}</span></strong>
        <strong class="rs-score" :aria-label="t('评分')+' '+hud.score+' · '+t('演奏完成率')+' '+hud.completion.toFixed(1)+'%'">{{hud.score.toLocaleString()}} <small>{{hud.completion.toFixed(1)}}%</small></strong>
        <small v-if="o.duet">P1 · {{o.device==='keyboard'?keys.map(keyName).join(' '):'MIDI'}}　 P2 · {{game.companion?t('回放'):o.device==='keyboard'?game.partnerKeys.map(keyName).join(' '):'MIDI'}}</small>
        <small v-if="staged&&hud.accuracy!=null" class="rs-acc">{{t('演奏准确率')}} {{hud.accuracy.toFixed(2)}}%</small>
      </div>
      <div class="rs-streak" :class="{'is-running':hud.combo>0,'is-milestone':!!hud.milestone}">
        <b :key="hud.combo">{{hud.combo}}</b><small>{{t('连击')}}<template v-if="hud.milestone&&hud.milestone!==hud.combo"> · {{hud.milestone}}×</template></small>
      </div>
      <div class="rs-center">
        <span v-if="frameStats" class="rs-diag" :data-window="frameStats.sequence" :data-frames="frameStats.count"
              :data-elapsed="frameStats.elapsed" :data-max-frame="frameStats.worst">{{frameReading(frameStats)}}</span>
        <span v-if="onlyWatch||game.preview||hud.ranked">{{game.replay?t('回放'):o.auto?t('自动演示'):game.preview?t('试玩'):label('ranked')}}</span>
        <span v-if="o.loop" :title="loopLabel" :aria-label="loopLabel+' · '+pass">{{finishPass?t('最后一轮'):'↻'}} {{pass}}</span><span v-if="hud.route">{{hud.route}}</span>
        <span v-if="hud.reduced">{{t('精简动作')}}</span>
        <time class="rs-time">{{clock(Math.max(0,hud.now))}} <i>/</i> {{clock(music.length)}}</time>
      </div>
      <button class="rs-hold" @click="pause" :aria-label="t('暂停')"><svg viewBox="0 0 24 24" aria-hidden="true">
        <rect x="6" y="5" width="4.5" height="14" rx="1"/><rect x="13.5" y="5" width="4.5" height="14" rx="1"/>
      </svg></button>
    </header>
    <div class="rs-line" role="progressbar" :aria-label="t('演奏进度')" :aria-valuenow="Math.round(hud.progress*100)"><i :style="{transform:'scaleX('+hud.progress+')'}"></i></div>
    <div class="rs-message">
      <span v-if="game.ghost">{{t('幽灵')}} {{hud.other}} × &nbsp; {{hud.delta>=0?'+':''}}{{hud.delta}}</span>
      <span v-if="hud.incoming">→ {{label(hud.incoming)}}</span>
      <strong v-if="hud.wrong">{{hud.wrong}}</strong>
      <span v-else-if="hud.waiting">{{t('等你弹奏')}} · {{hud.next?.kind==='pedal'?label('pedal'):pitched&&!hud.next?.extra?noteName(hud.next?.pitch):hud.keys[hud.next?.lane]}}</span>
      <span v-else-if="hud.caption">{{hud.caption}}</span>
      <span v-else-if="sampleError&&hud.count">{{t('采样不可用，已切换到内置音色')}}</span>
    </div>
    <div v-if="ready&&hud.count&&!halted" class="rs-count"><b :key="hud.count">{{hud.count}}</b><span>{{game.replay?t('回放'):onlyWatch?t('自动演示'):controlsText}}</span>
      <span v-if="o.noteMode==='hard'&&!onlyWatch">{{t('在长音尾端松开按键')}}</span>
    </div>
    <div v-if="onScreen" class="rs-pads rs-keyboard" aria-hidden="true">
      <div class="rs-pad" :class="{hint:stepHint===-1}" @pointerdown.prevent="changeOctave(-1)">−<small>8va</small></div>
      <div class="rs-keys">
        <div v-for="key in keyboard" :key="key.pitch" class="rs-key" :data-rhythm-key="key.pitch"
          :class="{black:key.black,live:hud.activeNotes?.includes(key.pitch),hint:key.pitch===awaitedPitch}"
          :style="{left:key.left+'%',width:key.width+'%'}" @pointerdown="pointer($event,key.pitch%lanes,key.pitch)" @mousedown="pointer($event,key.pitch%lanes,key.pitch)">
          {{noteName(key.pitch)}}
        </div>
      </div>
      <div class="rs-pad" :class="{hint:stepHint===1}" @pointerdown.prevent="changeOctave(1)">+<small>8va</small></div>
      <div v-if="hud.next?.extra" class="rs-beats">
        <div v-for="i in lanes" :key="i" data-rhythm-key class="rs-pad" :class="{hint:hud.next.lane===i-1}" @pointerdown="pointer($event,i-1)" @mousedown="pointer($event,i-1)">{{i}}</div>
      </div>
      <div v-if="pedal" data-rhythm-key class="rs-pedal" :class="{live:hud.pressed.includes(lanes)}" @pointerdown="pointer($event,lanes)" @mousedown="pointer($event,lanes)">♩</div>
    </div>
    <div v-else class="rs-pads six" :style="padStyle" aria-hidden="true">
      <div v-for="(key,i) in hud.keys" :key="i" :style="pads[i]" class="rs-pad" :class="{live:hud.pressed.includes(i),struck:hud.lights&(1<<i)}" data-rhythm-key @pointerdown="pointer($event,i)" @mousedown="pointer($event,i)">
        <small v-if="pitched&&hud.targets[i]&&!hud.targets[i].extra&&['keyboard','pad'].includes(o.device)">{{noteName(hud.targets[i].pitch)}}</small><kbd>{{key}}</kbd>
      </div>
      <div v-if="pedal" class="rs-pedal" :class="{live:hud.pressed.includes(lanes)}" data-rhythm-key @pointerdown="pointer($event,lanes)" @mousedown="pointer($event,lanes)">{{o.device==='keyboard'?'⇧':o.device==='pad'?'RB':'♩'}}</div>
    </div>
    </div>
    <div v-if="halted" class="rs-veil" @pointerdown.stop @mousedown.stop @click.stop>
      <section class="rs-panel rh-scope" role="dialog" aria-modal="true" :aria-label="issue||t('已暂停')">
        <header class="rs-bill">
          <div class="rh-row">
            <span class="rh-eyebrow">{{label(hud.mode)}} · {{difficultyLabel(o)}}</span><kbd v-if="!issue" class="rh-push">Esc</kbd>
          </div>
          <h2>{{issue||t('已暂停')}}</h2>
          <p v-if="mods" class="rs-mod-list">{{mods}}</p>
          <p v-if="loopLabel" class="rs-mod-list" data-rehearsal-range>{{loopLabel}}</p>
          <p>{{title}} · {{clock(hud.now)}} / {{clock(music.length)}} · {{o.speed}}× · {{bankStatus}}</p>
          <div class="rs-elapsed"><i :style="{width:hud.progress*100+'%'}"></i></div>
          <div class="rh-row"><strong>{{hud.score.toLocaleString()}} <small>{{t('得分')}}</small></strong>
            <strong>{{hud.completion.toFixed(1)}}% <small>{{t('演奏完成率')}}</small></strong>
            <strong>{{hud.combo}} <small>{{t('连击')}}</small></strong>
            <span class="rh-push">{{t('小节')}} {{hud.bar}} / {{music.bars.length}}</span>
          </div>
        </header>
        <p v-if="bankError" role="alert">{{bankError}} · {{t('继续使用内置音色，或重新开始以重试')}}</p>
        <details v-if="ready" class="rh-write">
          <summary>{{t('本局外观')}} · {{t(look.theme.name)}}</summary>
          <RecitalSwatch :theme="look.theme"/>
          <label class="rh-field">{{t('谱面外观')}}<select :value="look.theme.id===game.look?.theme?.id?-1:look.theme.source" @change="presetChange">
            <option v-if="game.look" value="-1">{{t('开局外观')}}</option>
            <option v-for="p in availableThemes" :key="p.source" :value="p.source">{{t(p.name)}}</option></select></label>
          <label class="rh-field">{{t('背景')}}<select data-stage-background :value="look.background.type" @change="sceneChange">
            <option value="sleeve">{{t('封面配色')}}</option><option value="author">{{t('谱师背景')}}</option><option value="color">{{t('纯色')}}</option>
            <option value="gradient">{{t('动态渐变')}}</option><option value="stone">{{t('镜头石阶')}}</option><option value="light">{{t('光尾')}}</option>
            <option v-if="look.blob" :value="look.blob.type.startsWith('video')?'video':'image'">{{t('本地媒体')}}</option>
          </select></label>
          <button class="rh-btn" @click="mediaInput.click()"><Icon name="wallpaper" :size="15"/>{{t('自选背景')}}</button>
          <input ref="mediaInput" hidden type="file" accept="image/png,image/jpeg,image/webp,video/mp4,video/webm" :aria-label="t('自选背景')" @change="chooseMedia">
          <label class="rh-check"><input type="checkbox" v-model="focus" @change="nextTick(paint)">{{t('专注视图')}}</label>
          <label class="rh-check" v-if="game.ghost"><input v-model="ghostVisible" type="checkbox">{{t('显示幽灵')}}</label>
          <p v-if="mediaWarning" role="alert">{{mediaWarning}}</p>
          <p v-if="bgFailure">{{t('背景不可用，已回退到纯色')}}</p>
        </details>
        <p v-if="sampleError">{{t('采样不可用，已切换到内置音色')}}</p>
        <p v-if="videoError">{{t('缺少可选素材，将使用内置舞台。')}}</p>
        <p v-if="o.noteMode==='hard'&&!onlyWatch">{{t('在长音尾端松开按键')}}</p>
        <p class="rs-controls">{{controlsText}}</p>
        <template v-if="!issue">
          <label class="rh-field"><span>{{t('音量')}}</span><input type="range" min="0" max="1" step=".01" v-model.number="volume" @input="audio.volume(+$event.target.value)"></label>
          <template v-if="!onlyWatch">
            <label class="rh-field">{{t('声音反馈')}}<select :value="hud.sound" @change="applyChoice('sound',$event.target.value)"><option v-for="v in SOUNDS" :value="v" :key="v">{{label(v)}}</option></select></label>
            <label v-if="hud.mode==='perform'" class="rh-field">{{t('演奏判定')}}<select :value="hud.rule" @change="applyChoice('rule',$event.target.value)"><option v-for="v in RULES" :key="v" :value="v">{{label(v)}}</option></select></label>
            <p v-if="o.entry==='ranked'">{{hud.ranked?t('开启等待、辅助或更改判定后，本局会单独记录。'):t('本局已转为练习或辅助记录。')}}</p>
          </template>
          <button class="rh-btn text rs-help" @click="help=!help" :aria-expanded="help">{{t('操作说明')}} <Icon name="chevron"/></button>
          <p v-if="help">{{t('音符落到判定线时按下。金线相连的音符同时按，长音按住至尾端。')}} {{pitched?label(hud.rule):''}}</p>
        </template>
        <div class="rh-row rs-actions">
          <button v-if="!issue" class="rh-btn primary" @click="resume" data-resume><Icon name="play"/>{{t('继续')}}</button>
          <button class="rh-btn" @click="emit('restart')" :disabled="busy"><Icon name="refresh"/>{{issue?t('重试'):t('重新开始')}}</button>
          <button v-if="o.loop&&!issue" class="rh-btn" @click="finishPass=!finishPass;resume()">{{finishPass?t('继续循环'):t('本轮结束后结算')}}</button>
          <button class="rh-btn text" @click="leave">{{t('退出演奏')}}</button>
        </div>
      </section>
    </div>
  </section>
</template>

<style scoped>
.rh-stage .rs-piece .rs-acc,.rh-stage .rs-center .rs-diag{
  font-variant-numeric:tabular-nums;
  font-size:clamp(11px,1.34vh,17px);
  color:var(--rh-ice);
}
.rh-stage .rs-center .rs-diag {position:absolute;right:0;top:100%;white-space:nowrap;}
@media(max-width:720px){
  .rh-stage .rs-center .rs-diag{
    top:max(58px,8vh);right:2.58vw;padding:0 .35em;font-size:var(--fs-xs);letter-spacing:0;pointer-events:none;
  }
  .rh-stage .rs-center .rs-diag::before{display:none;}
}
.rh-stage:not([data-show="theme"]) .rs-pads.six .rs-pad kbd{
  min-width:2.05em;border-radius:var(--r-sm);color:var(--key-color);
  background:transparent;box-shadow:none;border-color:transparent;
}
.rh-stage:not([data-show="theme"]) .rs-pads.six .rs-pad:is(.live,.struck) kbd{
  background:var(--key-color);color:var(--rh-deep);
}
</style>
