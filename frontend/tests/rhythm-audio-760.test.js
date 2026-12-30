import test from 'node:test';
import assert from 'node:assert/strict';
import { MusicClock } from '../src/core/rhythm/audio.js';
import { settings } from '../src/core/rhythm/chart.js';
import { Session, choice } from '../src/core/rhythm/session.js';
import { traceBranch } from '../src/core/rhythm/edit.js';
import { midiEvent } from '../src/core/rhythm/input.js';

// A deterministic audio clock for transport, not a physical latency test.
function graph(){
  const port=()=>({connect(){},disconnect(){}});
  const param=()=>({value:1,setTargetAtTime(value){this.value=value;}});
  return {currentTime:0,state:'running',destination:port(),sources:[],
    createGain(){return {...port(),gain:param()};},
    createDynamicsCompressor(){return {...port(),threshold:param(),ratio:param()};},
    createBufferSource(){
      const node={...port(),playbackRate:param(),start(t){this.started=t;},stop(t){this.stopped=t;}};
      this.sources.push(node);
      return node;
    },
    async decodeAudioData(){return {};}
  };
}
const note=(at,pitch,until=at+500)=>({at,end:until,pitch,vel:100,track:0,program:0});
const target=(n,id,lane=0)=>({at:n.at,end:n.at,pitch:n.pitch,lane,refs:[id],kind:'tap'});
function example(notes,targets,options={}){
  const music={notes,length:4000};
  const chart={lanes:6,strategy:'smart',algorithm:2,mode:'perform',targets,events:[],extras:[]};
  const context=graph(),o=settings({mode:'perform',sound:'live',...options});
  const player=new MusicClock(music,chart,o,{context,samples:new ArrayBuffer(20)});
  const sim=new Session(music,chart,o,{countIn:0,sound:(...args)=>player.hit(...args),
    pedal:(...args)=>player.pedal(...args),release:token=>player.lift(token)});
  const at=ms=>{context.currentTime=ms/1000;sim.advance(ms);player.tick(sim);};
  return {music,chart,context,player,sim,at};
}
test('A chord wait freezes time but leaves the first finger audible and never doubles its attack',async()=>{
  const notes=[note(50,60),note(50,64)];
  const {context,player,sim,at}=example(notes,notes.map((n,i)=>target(n,i,i)),{sound:'wait'});
  await player.prepare();player.seek(0);
  at(50);
  assert.equal(sim.waiting,true);
  sim.input({at:50,kind:'down',token:'k:KeyZ',pitch:60,lane:0});
  player.tick(sim);context.currentTime=.55;
  assert.equal(player.position,50);
  assert.equal(context.sources.length,1);
  sim.input({at:50,kind:'down',token:'k:KeyX',pitch:64,lane:1});
  player.tick(sim);
  assert.equal(sim.waiting,false);
  assert.equal(context.sources.length,2);
  context.currentTime=.65;
  assert.ok(Math.abs(player.position-150)<.001);
  player.close();
});
test('Pause restores a scheduled attack exactly once and respects a key lift during pause',async()=>{
  const {player,context}=example([],[]);
  await player.prepare();player.seek(0);
  player.voice(note(0,60),0,1,60,'m:0:60');
  player.voice(note(60,64),60,1,64,'m:0:64');
  player.live.push({...player.live[1]});
  context.currentTime=.03;player.freeze();player.lift('m:0:60');
  context.currentTime=1.03;player.resume();player.resume();
  assert.equal(context.sources.length,3);
  assert.equal(player.live.length,1);
  assert.equal(player.live[0].token,'m:0:64');
  assert.ok(Math.abs(player.live[0].o.started-1.06)<.001);
  assert.ok(Math.abs(player.position-30)<.001);
  player.close();
});
test('Section count-in and solo ownership leave unselected notes on the same track audible',()=>{
  const notes=[note(0,50,600),note(450,58,1100),note(750,60),note(750,72)];
  const {player,context,sim}=example(notes,[target(notes[2],2)],{from:750,to:1800,offset:24});
  const sounded=[];
  player.voice=(n,at,factor)=>sounded.push([n.pitch,at,factor]);
  player.click=()=>{};
  player.seek(-1250,750);
  assert.deepEqual(sounded,[[58,750,.7]]);
  context.currentTime=2;sim.advance(750);player.tick(sim);
  assert.deepEqual(sounded.map(x=>x[0]),[58,72]);
  assert.ok(Math.abs(player.stamp(performance.now())-726)<=1);
  player.missed(sim.next,sim);
  assert.equal(sounded.length,2);
  sim.change('sound','assist');player.missed(sim.next,sim);
  assert.deepEqual(sounded.at(-1),[60,750,.4]);
  assert.equal(sim.stats.total,0);
  player.close();
});
test('CC64 is channel-specific, supports repeated pitches and never awards or extends a hold',async()=>{
  const notes=[note(0,60),note(100,60),note(200,62),note(300,65,1200)];
  const targets=notes.map((n,i)=>target(n,i));
  Object.assign(targets[3],{kind:'hold',end:1200});
  const {context,sim,player}=example(notes,targets,{device:'midi',rule:'strict'});
  await player.prepare();player.seek(0);
  const midi=(at,ch,type,midi,cv)=>{
    context.currentTime=at/1000;
    sim.input({at,...midiEvent({type,ch,midi,cc:64,cv})});
  };
  midi(0,2,'cc',0,127);
  assert.equal(sim.stats.total,0);
  midi(0,2,'on',60);midi(50,2,'off',60);
  midi(100,2,'on',60);
  midi(130,2,'cc',0,0);
  assert.ok(context.sources[0].stopped<.16);
  assert.ok(context.sources[1].stopped>1);
  midi(150,2,'cc',0,127);midi(160,2,'off',60);
  midi(200,3,'on',62);midi(250,3,'off',62);
  assert.ok(context.sources[2].stopped<.28);
  assert.ok(context.sources[1].stopped>1);
  midi(300,2,'on',65);midi(360,2,'off',65);
  assert.equal(sim.stats.miss,1);
  assert.equal(sim.stats.total,4);
  player.freeze();context.currentTime=2;player.resume();
  assert.deepEqual(player.live.map(x=>x.attack.sustain),['p:2','p:2']);
  midi(2050,2,'cc',0,0);
  assert.ok(player.live.every(node=>node.tStop<=2.07));
  assert.equal(sim.stats.total,4);
  player.close();
});
test('A nested fork preview forces only its ancestors and cannot override a competition route',()=>{
  const fork=(at,route,yes,no)=>({type:'branch',at,route,yes,no,condition:'miss',threshold:0});
  const first=fork(20,'','a','b'),other=fork(40,'a','c','d'),selected=fork(80,'b','e','f');
  const last=fork(90,'e','g','h');
  const map=traceBranch([first,other,selected,last],selected,'yes');
  assert.deepEqual([...map],[[80,'yes'],[20,'no']]);
  const opts={entry:'free',guide:true};
  assert.equal(choice(first,{miss:0},null,opts,map),'b');
  assert.equal(choice(selected,{miss:2},null,opts,map),'e');
  assert.equal(choice(last,{miss:2},null,opts,map),'h');
  assert.equal(choice(selected,{miss:0},null,{...opts,entry:'ranked'},map),'f');
  assert.throws(()=>traceBranch([other,selected],selected,'no'),/unreachable/);
});
