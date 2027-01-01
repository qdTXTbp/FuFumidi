import test from 'node:test';
import assert from 'node:assert/strict';
import { shiftMeasures, meterPulse, measureMap } from '../src/core/measure_map.js';
import {Player} from '../src/core/player.js';
import {buildSong} from '../src/core/midi.js';
import { rollIndex, zoomScroll, barSelection, tempoAtSec } from '../src/core/roll_preview.js';

function fixture(){
  const clicks=[], hits=[];
  const ctx={
    currentTime:10,createOscillator(){
      return {frequency:{value:0},start(t){clicks.push([+(t-10).toFixed(6),this.frequency.value]);},connect(){},stop(){}};
    },
    createGain(){return {connect(){},gain:{setValueAtTime(){},exponentialRampToValueAtTime(){}}};}
  };
  const song=buildSong({format:1,ticksPerBeat:480,tracks:[{name:'Arco',ch:0,program:0,events:[
    {tick:0,type:'sig',num:4,den:4},
    {tick:1920,type:'sig',num:3,den:4},
    {tick:1920,type:'tempo',us:400000},
    {tick:3360,type:'sig',num:6,den:8},
  ],notes:[{start:0,end:11000,midi:48,vel:80},{start:1920,end:3360,midi:60,vel:85}]}]});
  const p=new Player({ctx,allStop(){},applyRouting(){},noteOn(t,n,e){hits.push([n.midi,t,e]);},midiEvent(){}});
  p.load(song);
  p.setSkipSilence(false);
  p.aheadSec=4.25;
  p.playing=true;
  p.startTick=0;p.startSec=10;
  return {p,ctx,clicks,hits,song};
}

test('bar steps preserve relative position through 4/4, 3/4, 6/8 and tempo changes',()=>{
  const {song}=fixture();
  const jump=(tick,n)=>Math.round(song.secToTick(shiftMeasures(song,song.baseSec(tick),n)));
  assert.equal(jump(960,1),2640);
  assert.equal(jump(2640,-1),960);
  assert.equal(jump(1920,1),3360);
  assert.equal(jump(3360,.5),4080);
  assert.equal(jump(0,-1),0);
  assert.equal(jump(1920,1e4),song.totalTicks);
});

test('click track honors denominator, tempo and each new downbeat',()=>{
  const {p,clicks}=fixture();
  p.setMetronome(true);
  p._sched();
  assert.deepEqual(clicks,[[0,1760],[.5,1175],[1,1175],[1.5,1175],
    [2,1760],[2.4,1175],[2.8,1175],[3.2,1760],[3.4,1175],[3.6,1175],[3.8,1175],[4,1175],[4.2,1175]]);
});

test('a partial measure resets the pulse, fractional ticks cannot accumulate drift',()=>{
  const map=measureMap({tpb:101,sigMap:[{tick:165,num:3,den:8}]});
  const ticks=[];
  for (let from=0;from<480;) {
    const p=meterPulse(map,101,from);
    ticks.push([p.tick,p.accent]);
    assert.ok(p.tick>=from);
    from=p.tick+1;
  }
  assert.deepEqual(ticks.slice(0,9),[[0,true],[101,false],[165,true],[216,false],[266,false],
    [317,true],[368,false],[418,false],[469,true]]);
});

test('a speed override during seek lead cannot move the head before the target',()=>{
  const {p,ctx}=fixture();
  p.seekTick(1920);
  assert.equal(p.currentTick(),1920);
  p.setScale(2);
  assert.equal(p.currentTick(),1920);
  ctx.currentTime+=.25;
  assert.ok(Math.abs(p.currentTick()-2400)<1e-6);
});

test('practice loops keep the audio clock, downbeat and clipped sustains for many passes',()=>{
  const {p,ctx,clicks,hits}=fixture();
  p.setLoop(true,1920,3360);
  p.setMetronome(true);
  p.seekTick(1920);
  for(let i=1;i<=24;i++){
    ctx.currentTime=10.05+1.2*i+.01;
    p._sched();
    assert.ok(Math.abs(p.startSec-(10.05+1.2*i))<1e-7);
    assert.ok(p.currentTick()>=1920 && p.currentTick()<3360);
  }
  assert.equal(clicks.filter(c=>c[1]===1760).length,25);
  assert.equal(hits.filter(n=>n[0]===48).length,25);
  for(const [,t,e] of hits)assert.ok(e>t && e-t<=1.20000001);
});

test('score, pause and playhead remain inside the loop before the scheduler wakes',()=>{
  const {p,ctx}=fixture();
  p.setLoop(true,1920,3360);
  p.setScale(2);
  p.seekTick(1920);
  for(const pass of [1,2,77]) {
    ctx.currentTime=10.05+pass*.6;
    assert.ok(Math.abs(p.currentTick()-1920)<1e-6);
    ctx.currentTime+=.2;
    assert.ok(Math.abs(p.currentTick()-2400)<1e-6);
  }
  p.pause();
  assert.ok(Math.abs(p.currentTick()-2400)<1e-6);
});

test('fast practice resumes at the correct phase after missing multiple entire passes',()=>{
  const {p,ctx}=fixture();
  p.setLoop(true,1920,3360);
  p.setScale(2);
  p.seekTick(1920);
  ctx.currentTime=10.05+4*.6+.2;
  p._sched();
  assert.ok(Math.abs(p.currentTick()-2400)<1e-7);
  assert.ok(Math.abs(p.noteTime({start:3360})-(10.05+5*.6))<1e-7);
});

test('snap includes touched measures but excludes a release on the next downbeat',()=>{
  const {song}=fixture(),map=measureMap(song);
  const snap=(a,b)=>barSelection(song,map,a,b);
  assert.deepEqual(snap(2500,3360),{start:1920,end:3360});
  assert.deepEqual(snap(3360,1920),{start:1920,end:3360});
  assert.deepEqual(snap(3361,1919),{start:0,end:4800});
  assert.equal(snap(0,0),null);
  assert.equal(snap(0,NaN),null);
});

test('tempo readout changes on the downbeat and survives seeking back',()=>{
  const {song}=fixture();
  assert.equal(tempoAtSec(song,1.9999),120);
  assert.equal(tempoAtSec(song,2),150);
  assert.equal(tempoAtSec(song,9),150);
  assert.equal(tempoAtSec(song,0),120);
  assert.equal(tempoAtSec({initialBpm:94},2),94);
});

test('a long roll keeps the pointer time on zoom and clamps at zero',()=>{
  const offset=959580.375, anchor=200;
  const next=zoomScroll(offset,anchor,300,260);
  assert.ok(Math.abs((next+anchor)/260-(offset+anchor)/300)<1e-9);
  assert.equal(zoomScroll(next,anchor,260,300),offset);
  assert.equal(zoomScroll(2,anchor,300,20),0);
});

test('track visibility reuses tick conversion and pitch windows, including long sustains',()=>{
  let calls=0;
  const index=rollIndex({totalSec:8,baseSec(tick){calls++;return tick/100;},tracks:[
    {notes:[{start:0,end:650,midi:60,vel:60},{start:60,end:70,midi:60,vel:40}]},
    {notes:[{start:420,end:470,midi:84,vel:50}]},
    {notes:[]}
  ]},4);
  assert.equal(calls,6);
  const all=index.select(new Set([0,1,2]));
  assert.equal(all.count,3);
  assert.equal(index.duration,8);
  assert.deepEqual(all.bounds,[{midi:60},{midi:84}]);
  assert.equal(all.density[0],1);
  assert.ok(all.density[2]>0 && all.density[2]<1);
  assert.deepEqual([...index.select([1]).density],[0,0,1,0]);
  assert.deepEqual(index.select([]).bounds,[]);
  const visible=[];
  index.windows[60](4,5,n=>visible.push(n));
  assert.deepEqual(visible.map(n=>n.end),[6.5]);
  assert.equal(calls,6);
});
