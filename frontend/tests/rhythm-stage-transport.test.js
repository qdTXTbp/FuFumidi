import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {compileFunction} from 'node:vm';
import {computed,nextTick,ref,shallowReactive,shallowRef} from 'vue';
import {compileScript,parse} from 'vue/compiler-sfc';
import {createTimeMap} from '../src/core/media-library/alignment.js';
import {preset,publicBackground} from '../src/core/rhythm/theme.js';
import {surfaceSize} from '../src/core/rhythm/surface-scale.js';
import {stageVideo} from '../src/core/rhythm/stage-media.js';
import {beatDuration,enhanced,performanceAt,scoreDynamics,stageCues,stageFinished,stageTime} from '../src/core/rhythm/show-clock.js';
import {visualTime} from '../src/core/rhythm/stage-art.js';
import {createDotClock} from '../src/core/rhythm/dot-actor.js';
import {blankChart,settings} from '../src/core/rhythm/chart.js';
import {SIX_KEYS,keyName} from '../src/core/rhythm/input.js';
import {keyLights} from '../src/core/rhythm/key-feedback.js';
import {feel} from '../src/core/rhythm/feel.js';
import {replayFrom,Session} from '../src/core/rhythm/session.js';
import {performanceReview,challengeResult} from '../src/core/rhythm/performance.js';
import {barAt,beatNumber,clamp,decodeScore,scoreSong} from '../src/core/rhythm/score.js';
import {encodeMidi} from '../src/core/midi.js';

const bars=n=>Array.from({length:n},(_,i)=>({i,at:i*2000,end:(i+1)*2000,num:4,den:4,beat:500}));
const music={length:8000,bars:bars(4),notes:[],title:'timing',sequence:0,key:'0'.repeat(64)+'.0'};
const close=(actual,expected)=>assert.ok(Math.abs(actual-expected)<1e-6,actual+' != '+expected);

function controller(filename,hooks,props){
  const {descriptor,errors}=parse(readFileSync(new URL('../src/components/rhythm/'+filename,import.meta.url),'utf8'),{filename});
  assert.deepEqual(errors,[]);
  const code=compileScript(descriptor,{id:filename}).content.replace(/^import .+$/gm,'')
    .replace("import('../../core/viz/stage.js')",'loadStage()').replace('export default','return');
  const emitted=[];
  const api=compileFunction(code,Object.keys(hooks))(...Object.values(hooks))
    .setup(props,{expose(){},emit:name=>emitted.push(name)});
  return {api,emitted};
}

function openingFixture(production='theatre',background='sleeve'){
  const chart=blankChart(music,'fall');
  chart.targets=[{at:4000,end:4000,lane:2,kind:'tap',pitch:60,extra:true,refs:[]}];
  const run={music,chart,options:settings({}),keys:SIX_KEYS,feedback:feel({production}),
    look:{theme:preset(),background:publicBackground({type:background})}};
  const seeks=[],draws=[],calls=[],queue=new Map();
  let unmount,limit,id=0;
  const hooks={computed,nextTick,ref,shallowRef,onMounted(){},onBeforeUnmount(fn){unmount=fn;},
    document:{hidden:false,removeEventListener(){}},window:{innerWidth:1200,innerHeight:720,removeEventListener(){}},
    requestAnimationFrame(fn){queue.set(++id,fn);return id;},cancelAnimationFrame(n){queue.delete(n);},
    setTimeout(fn,ms){assert.equal(ms,500);limit=fn;return 1;},clearTimeout(){limit=null;},
    matchMedia:()=>({matches:false,removeEventListener(){}}),THEME_CATALOG:[],
    StageBackground:{},RecitalSwatch:{},Icon:{},label:x=>x,t:x=>x,errorText:e=>String(e),Session,
    stageVideo,stageTime,stageCues,stageFinished,beatDuration,beatNumber,barAt,clamp,keyName,keyLights,enhanced,scoreDynamics,
    openControls:()=>({pressed:new Map(),pitches:new Map(),connect(){},poll(){},close(){},releaseAll(){}}),
    renderer:()=>sim=>draws.push(sim.now),
    MusicClock:class{
      ctx={state:'running'};fx={trigger:key=>calls.push(key)};
      prepare(){} seek(at,start){seeks.push([at,start]);} audibleAt(){return seeks.at(-1)[0];}
      tick(){calls.push('tick');} freeze(){calls.push('pause');} close(){calls.push('close');}
    }};
  const {api}=controller('RhythmStage.vue',hooks,{run});
  return {api,calls,seeks,draws,queue,unmount,get limit(){return limit;},
    frame(at){
      assert.equal(queue.size,1);
      const [[n,fn]]=queue;
      queue.delete(n);fn(at);
    }};
}

test('theatre warm-up holds the clock and judgement until two stable intervals',async()=>{
  const f=openingFixture();
  const start=f.api.start();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.api.issue.value,'');
  const at=f.api.sim.now;
  assert.equal(f.api.ready.value,false);
  f.api.apply({kind:'down',lane:2},0);
  f.api.apply({kind:'up',lane:2},10);
  for(const t of [100,116,251,267])f.frame(t);
  assert.deepEqual(f.draws,Array(5).fill(at));
  assert.deepEqual(f.seeks,[]);
  assert.deepEqual(f.calls,[]);
  f.frame(284);await start;
  assert.equal(f.api.issue.value,'');
  assert.equal(f.api.ready.value,true);
  assert.deepEqual(f.seeks,[[at,f.api.sim.start]]);
  assert.deepEqual(f.calls,['enter','tick']);
  assert.equal(f.limit,null);
  f.unmount();
  assert.equal(f.queue.size,0);
});

test('theatre opening respects pause, exit and its deadline without a late second start',async()=>{
  for(const action of ['unmount','pause','deadline']){
    const f=openingFixture();
    const start=f.api.start();
    await new Promise(resolve=>setImmediate(resolve));
    const [stale]=f.queue.values();
    const deadline=f.limit;
    if(action==='unmount')f.unmount();
    else if(action==='pause')f.api.pause();
    else deadline();
    await start;
    stale(450);deadline();
    assert.equal(f.api.issue.value,'');
    assert.equal(f.limit,null);
    assert.equal(f.seeks.length,action==='unmount'?0:1);
    assert.deepEqual(f.calls,action==='unmount'?['close']:action==='pause'?['pause']:['enter','tick']);
    if(action!=='unmount')f.unmount();
    assert.equal(f.queue.size,0);
  }
});

test('classic and personal backgrounds keep their original start path',async()=>{
  for(const [show,bg] of [['classic','sleeve'],['theatre','gradient']]){
    const f=openingFixture(show,bg);
    await f.api.start();
    assert.equal(f.api.issue.value,'');
    assert.equal(f.limit,undefined);
    assert.equal(f.seeks.length,1);
    assert.deepEqual(f.calls,['enter','tick']);
    f.unmount();
  }
});

test('a single audible sample reaches the real HUD, scenery and board while judgement retains the input offset',async()=>{
  const chart=blankChart(music,'fall');
  chart.events=[{type:'caption',at:1800,value:'next'}];
  chart.targets=[{at:4000,end:4000,lane:2,kind:'tap',pitch:60,extra:true,refs:[]}];
  const hooks={computed,nextTick,ref,shallowRef,onMounted(){},onBeforeUnmount(){},requestAnimationFrame(){},
    matchMedia:()=>({matches:false}),window:{innerWidth:1200,innerHeight:720},THEME_CATALOG:[],
    StageBackground:{},RecitalSwatch:{},Icon:{},label:x=>x,t:x=>x,Session,stageVideo,stageTime,
    stageCues,stageFinished,beatDuration,beatNumber,barAt,clamp,keyName,keyLights,enhanced};
  for(const offset of [-300,280]){
    let time=1700.25,reads=0;
    const options=settings({speed:1.25,offset}),draws=[],backgrounds=[];
    const run={music,chart,options,keys:SIX_KEYS,feedback:feel({visual:90}),
      look:{theme:preset(),background:publicBackground({type:'gradient'})}};
    const {api}=controller('RhythmStage.vue',hooks,{run});
    api.audio={ctx:{state:'running'},seek(){},tick(){},audibleAt(){reads++;return time;},
      freeze(){time=7800;},resume(){time=2250;}};
    api.background.value={render:(...args)=>backgrounds.push(args)};
    api.draw=(sim,opts)=>draws.push(opts);
    api.setup();api.ready.value=true;api.frame(100);
    assert.equal(reads,1);assert.equal(api.sim.now,Math.round(time-offset*1.25));
    assert.equal(api.hud.value.now,time);assert.equal(api.hud.value.caption,'');
    assert.equal(draws[0].songTime,time);
    assert.equal(visualTime(api.sim,draws[0]),time+90*1.25);
    assert.deepEqual(backgrounds[0],[time,false,1.25]);
    time=2090;
    api.pause();api.paint();
    assert.equal(api.hud.value.caption,'next');
    assert.deepEqual(backgrounds.at(-1),[2090,true,1.25]);
    assert.equal(draws.at(-1).songTime,2090);
    await api.resume();
    assert.deepEqual(backgrounds.at(-1),[2250,false,1.25]);
  }
});

test('the audible frame drives cues independently of key and display calibration, wait and final judgement',()=>{
  const chart=blankChart(music,'fall');
  chart.events=[
    {at:500,type:'camera',value:'left'},{at:700,type:'actor',value:'wave'},
    {at:710,type:'backdrop',value:'clip'},{at:800,type:'caption',value:'A'},
    {at:900,type:'branch',yes:'east',no:'west'},
    {at:910,type:'caption',value:'B',route:'east'},{at:910,type:'caption',value:'C',route:'west'},
    {at:1200,type:'effect',value:'wind'}
  ];
  for(const speed of [.25,1.25,2])for(const offset of [-500,0,280]){
    const sim=new Session(music,chart,{speed,offset});
    const cues=stageCues(sim);
    const at=800.375;
    sim.now=Math.round(at-offset*speed);
    const songTime=stageTime(sim,at);
    assert.equal(songTime,at);
    for(const visual of [-300,0,150]){
      assert.equal(visualTime(sim,{songTime,inputOffset:offset,feel:{visual}}),at+visual*speed);
      const show=cues(songTime);
      assert.equal(show.camera,'left');assert.equal(show.actorAt,700);
      assert.equal(show.backdrop,'clip');assert.equal(show.caption,'A');
      assert.equal(createDotClock()(sim,false,songTime,show).row,3);
    }
    assert.equal(cues(950).caption,'A');
    assert.deepEqual(sim.choices,[]);
    sim.choices.push({at:900,route:'west'});
    sim.phrases.push({at:1000,voice:'bloom'},{at:1200,voice:'calm'});
    assert.equal(cues(950).caption,'C');
    assert.equal(cues(1000).effect,'stars');
    const forward=cues(1250);
    assert.equal(forward.effect,'wind');
    assert.equal(cues(300).backdrop,null);
    assert.deepEqual(cues(1250),forward);
    assert.equal(sim.show.camera,'wide');assert.equal(sim.eventIndex,0);
    sim.waiting=true;assert.equal(stageTime(sim,at),sim.now);
    sim.complete=true;
    assert.equal(stageFinished(sim,sim.end-1),false);
    assert.equal(stageFinished(sim,sim.end),true);
    sim.failed=true;assert.equal(stageFinished(sim,sim.end-1),true);
  }
});

test('late conductor cues and cuts use audible time and never replace a later authored ensemble',()=>{
  const sim={
    chart:{
      scene:'day',
      events:[{at:400,type:'ensemble',value:'strings'},{at:1200,type:'ensemble',value:'winds'}],
      targets:[{kind:'cue',refs:[0]},{kind:'cut',refs:[]},{kind:'cue',refs:[1]}],
    },
    music:{notes:[{track:0},{track:5}]},
    gestures:[],phrases:[],choices:[],show:{ensemble:'untouched'}
  };
  const at=stageCues(sim);
  assert.equal(at(500).ensemble,'strings');
  sim.gestures.push({at:900,index:1},{at:600,index:0});
  assert.equal(at(599).ensemble,'strings');
  assert.equal(at(600).ensemble,'0');
  assert.equal(at(900).ensemble,'all');
  assert.equal(at(1200).ensemble,'winds');
  sim.gestures.push({at:875,index:2});
  assert.equal(at(1200).ensemble,'winds');
  assert.equal(at(899).ensemble,'5');
  assert.equal(at(350).ensemble,'all');
  assert.equal(at(1201).ensemble,'winds');
  sim.gestures.push({at:1200,index:0},{at:1200,index:2});
  assert.equal(at(1201).ensemble,'5');
  sim.gestures.length=0;
  assert.equal(at(1201).ensemble,'winds');
  assert.equal(at(601).ensemble,'strings');
  assert.deepEqual(sim.show,{ensemble:'untouched'});
});

test('dense sustains, changing beat durations, rehearsal opening and curtain call use absolute song time',()=>{
  const ramp={at:0,end:6000,beat:500,num:4,ramp:[{at:0,unit:0},{at:500,unit:1},{at:3500,unit:3},{at:6000,unit:4}]};
  assert.equal(beatDuration(ramp,400),500);
  assert.equal(beatDuration(ramp,501),1500);
  assert.equal(beatDuration(ramp,4900),2500);
  const notes=Array.from({length:4097},(_,i)=>({at:i*.05,end:i===0?3100:i*.05+10,vel:85,track:i%6}));
  const long={...music,bars:[ramp,...bars(1).map(b=>({...b,at:6000,end:8000}))],notes};
  const sim={music:long,start:0,end:6000,options:{speed:1}};
  assert.equal(scoreDynamics(long).sustainedUntil.length,65);
  assert.equal(performanceAt(sim,2700).empty,false);
  assert.equal(performanceAt(sim,3300).empty,true);
  assert.equal(performanceAt(sim,6000).close,1);
  assert.equal(performanceAt(sim,6000,true).close,0);
  assert.ok(performanceAt({...sim,start:2000},1950).opening>0);
});

test('the same 12-hit milestone survives stalls and the subsequent hit does not restart it',()=>{
  const chart=blankChart(music,'fall');
  chart.targets=Array.from({length:13},(_,i)=>({at:100*i,end:100*i,lane:i%6,kind:'tap',pitch:60,refs:[],extra:true}));
  const live=new Session(music,chart,{auto:true}),late=new Session(music,chart,{auto:true});
  const pose=createDotClock(),latePose=createDotClock();
  for(let ms=0;ms<1300;ms+=10){live.advance(ms);pose(live);}
  late.advance(1290);
  assert.equal(late.reaction.jump,1100);
  assert.deepEqual(latePose(late),pose(live));
  assert.equal(latePose(late).row,4);
  late.advance(1760);
  assert.notEqual(latePose(late).row,4);
});

test('video follows a long run, a slow seek and a loop, and stale play failures cannot blank the new source',async()=>{
  const errors=[],clock=stageVideo(v=>errors.push(v));
  let reject,attempts=0;
  const media=()=>({duration:7,paused:true,currentTime:0,playbackRate:1,
    pause(){this.paused=true;},async play(){this.paused=false;}});
  const first=media(),second=media();
  first.play=()=>{attempts++;return new Promise((resolve,fail)=>{reject=fail;});};
  clock.sync(first,900,false,.25);clock.sync(first,904,false,.25);
  assert.equal(attempts,1);
  clock.sync(second,7214800,false,1.25);
  reject(Error('old source'));await nextTick();
  assert.deepEqual(errors,[]);assert.ok(first.paused);
  close(second.currentTime,7214.8%7);assert.equal(second.playbackRate,1.25);
  second.seeking=true;
  clock.sync(second,6200,true,.25);assert.ok(second.paused);close(second.currentTime,6.2);
  clock.sync(second,6210,true,.25);close(second.currentTime,6.21);
  clock.sync(second,6210,false,.25);assert.equal(second.playbackRate,.25);
  clock.sync(second,220,false,.25);close(second.currentTime,.22);
  clock.sync(second,-80,false);assert.ok(second.paused);assert.equal(second.currentTime,0);
  second.play=async()=>{throw Error('bad format');};
  clock.sync(second,2600,false);await nextTick();
  assert.deepEqual(errors,[second]);
  clock.stop();
});

// Run the real component controller with a numeric surface and injected
// scene renderer. No display, media device, file picker or texture is opened.
function background(recording,loadStage){
  const hooks={computed,ref,watch(){},onMounted(){},onBeforeUnmount(){},nextTick,loadStage,stageVideo,LibrarySleeve:{},
    stoneScene:{},stageStyles:{},publicBackground,createTimeMap,surfaceSize,useVizBgStore:()=>({fxOpts:()=>({})}),
    scoreSong:async()=>({model:{}}),sharedSceneOptions:()=>({}),useTrackShelf:()=>({}),rhythm:()=>({})};
  const props=shallowReactive({look:{background:{type:'stone',motion:1}},music:{recording},quiet:false,slow:true});
  const {api,emitted}=controller('StageBackground.vue',hooks,props),clears=[];
  api.canvas.value={width:300,height:150,clientWidth:1200,clientHeight:700,
    getContext:()=>({clearRect:(...args)=>clears.push(args)})};
  return {api,props,emitted,clears};
}
test('personal stage maps the latest paused audio sample once, across anchors, reduced motion, resize and late import',async()=>{
  const recording={midiDuration:7200,audioDuration:7250,offsetSec:.125,
    anchors:[{midiSec:0,audioSec:0},{midiSec:1,audioSec:2},{midiSec:2,audioSec:2.5},{midiSec:7200,audioSec:7214.8}]};
  let fail;
  const frames=[],old=new Promise((resolve,reject)=>{fail=reject;});
  const library={stagePrefs:x=>x,prepareStoneStage:()=>({draw:(ctx,sec,w,h)=>frames.push([sec,w,h])})};
  let n=0;
  const {api,props,emitted,clears}=background(recording,()=>n++?Promise.resolve(library):old);
  const stale=api.load();
  api.render(900,false,1);
  const pending=api.load();
  api.render(2125,true,.25);
  await pending;
  assert.deepEqual(frames,[[1,1200,700]]);
  fail(Error('obsolete import'));await stale;
  assert.deepEqual(emitted,[]);assert.ok(!api.failed.value);
  api.render(2130,true,.25);close(frames.at(-1)[0],1.01);
  api.render(2135,false,.25);assert.equal(frames.length,2);
  api.render(2625,false,.25);assert.equal(frames.at(-1)[0],2);
  props.quiet=true;
  api.render(2625,false,1);
  api.render(4000,false,1);
  api.canvas.value.clientWidth=820;
  api.render(6000,false,1);
  assert.deepEqual(frames.at(-1),[2,820,700]);
  props.quiet=false;
  api.render(7214925,true,1);
  close(frames.at(-1)[0],7200);
  api.render(100,true);assert.deepEqual(clears,[[0,0,820,700]]);
  props.look={background:{type:'stone',frozen:true}};
  api.render(2125,true);api.canvas.value.clientHeight=540;api.render(2625,false);
  assert.deepEqual(frames.at(-1),[1,820,540]);
});

test('personal stage and chart select the same RMID sequence and manual tempo',async()=>{
  const track=at=>({ch:0,notes:[{midi:60,vel:80,start:at,end:at+240}],events:[],ccs:[]});
  const smf=new Uint8Array(encodeMidi([track(0),track(960)],{division:480,format:1}));
  // The two timing probes are independent sequences in a type-2 container.
  smf[9]=2;
  const bytes=new Uint8Array(smf.length+20),view=new DataView(bytes.buffer);
  bytes.set([82,73,70,70]);view.setUint32(4,bytes.length-8,true);
  bytes.set([82,77,73,68,100,97,116,97],8);view.setUint32(16,smf.length,true);bytes.set(smf,20);
  const options={sequence:1,manualBpm:60};
  const decoded=await decodeScore(bytes,options),{model}=await scoreSong(bytes,decoded);
  assert.equal(decoded.notes.length,1);assert.equal(decoded.notes[0].at,2000);
  assert.equal(model.tracks.length,1);
  assert.equal(model.baseSec(model.tracks[0].notes[0].start)*1000,decoded.notes[0].at);
});

test('long review has the same phrase, lane, release and challenge metrics without duplicating the played notes',()=>{
  const large={...music,bars:bars(1200),length:2400000};
  large.notes=large.bars.map(({at,i})=>({at:at+100,end:at+720,pitch:60,track:0,vel:80}));
  const chart=blankChart(large,'fall');
  chart.targets=large.notes.map(({at,end,pitch},i)=>({at,end,pitch,lane:i%6,kind:'hold',refs:[i]}));
  for(const noteMode of ['normal','hard']){
    const sim=new Session(large,chart,{noteMode});
    for(const [i,t] of chart.targets.entries()){
      if(i%17===0)continue;
      const token='k:'+t.lane;
      sim.input({at:t.at,token,lane:t.lane,kind:'down',velocity:70});
      sim.input({at:t.end+32,token,kind:'up'});
    }
    sim.advance(sim.timeLimit);
    const replay=replayFrom(sim,'0'.repeat(64));
    const full=performanceReview(large,chart,replay),light=performanceReview(large,chart,replay,{summaryOnly:true});
    assert.ok(light.hasNotes&&!light.actions&&!light.notes&&!light.errors);
    assert.equal(light.phrases.length,300);assert.equal(light.lanes.length,6);
    assert.equal(light.lanes[0].endOffset,32);
    assert.equal(full.actions[0].end,chart.targets[1].end+32);
    for(const key of ['summary','phrases','lanes','bars','worst'])assert.deepEqual(light[key],full[key]);
    for(const goal of ['dynamics','syncopation','combo','bass','rhythm'])assert.deepEqual(challengeResult(light,goal),challengeResult(full,goal));
  }
});
