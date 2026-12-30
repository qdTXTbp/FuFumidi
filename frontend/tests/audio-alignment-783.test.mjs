import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSong } from '../src/core/midi.js';
import {
  createTimeMap, midiOnsets, matchCandidates, selectAssociation, suggestAlignment,
} from '../src/core/media-library/alignment.js';

// Deterministic test impulses shared with scripts/qa783/audio-fixtures.mjs.
// No audio assets, local file paths, application state or network required.
const sec = ms => ms / 1000;
const audio = [440,1080,1840,2160,3040,3760,4200,4840,5400,6000,7080,7800,8200,8440,9000,9960,10640,11560].map(sec);
const fixed = audio.map(x => x - 0.2);
const drift = [240,880,1640,1960,2840,3560,4000,4672,5260,5890,7024,7780,8200,8434,8980,9916,10579,11476].map(sec);
const anchors = [[200,0],[4200,4000],[8200,8200],[11600,11515]].map(([a,m])=>({audioSec:sec(a),midiSec:sec(m)}));
const near = (x,y,eps=1e-9) => assert.ok(Number.isFinite(x) && Math.abs(x-y) <= eps, x+' ≠ '+y);

test('a positive offset delays the visuals; outside both sources time is blank',()=>{
  const align=createTimeMap({offsetSec:0.2,audioDuration:12,midiDuration:11.4});
  assert.equal(align.audioToMidi(0),null);
  near(align.audioToMidi(0.2),0);
  near(align.midiToAudio(0),0.2);
  near(align.audioToMidi(11.6),11.4);
  near(align.audioEnd,11.6);
  assert.equal(align.audioToMidi(11.60001),null);
  assert.equal(align.midiToAudio(11.401),null);
  for (const v of [null,undefined,Infinity,-1,NaN,'0.2']) {
    assert.equal(align.audioToMidi(v),null);
    assert.equal(align.midiToAudio(v),null);
  }
  const early=createTimeMap({offsetSec:-1.2,audioDuration:10,midiDuration:20});
  assert.equal(early.midiToAudio(1),null);
  near(early.audioToMidi(0),1.2);
  near(early.midiStart,1.2);
  near(early.midiEnd,11.2);
  assert.equal(early.audioToMidi(10.001),null);
  assert.equal(early.midiToAudio(11.201),null);
});

test('one absolute anchor uses 1:1 speed on both sides; global fine adjustment is applied once',()=>{
  const mutable=[{audioSec:6,midiSec:4}];
  const align=createTimeMap({anchors:mutable,offsetSec:-0.125});
  mutable[0].audioSec=20;
  near(align.audioToMidi(5.875),4);
  near(align.midiToAudio(0),1.875);
  near(align.midiToAudio(1200),1201.875);
  assert.ok(Object.isFrozen(align.anchors[0]));
});

test('variable tempo mapping interpolates all 18 events exactly irrespective of seek order or repetition',()=>{
  const align=createTimeMap({anchors,audioDuration:12,midiDuration:12});
  const order=[...audio.keys(),2,16,0,3,2,4,1,1,0];
  for (const i of order) {
    near(align.audioToMidi(audio[i]),drift[i]);
    near(align.midiToAudio(drift[i]),audio[i]);
  }
  for (const {audioSec,midiSec} of anchors) {
    near(align.audioToMidi(audioSec),midiSec);
    near(align.midiToAudio(midiSec),audioSec);
  }
  near(align.audioToMidi(11.9),11.815);
});

test('reject invalid calibration instead of silently sorting, clamping or duplicating anchors',()=>{
  const pair={audioSec:1,midiSec:2};
  for (const bad of [
    {audioDuration:NaN},{midiDuration:0},{midiDuration:-3},{offsetSec:Infinity},{offsetSec:'1'},
    {anchors:[null]},{anchors:null},{anchors:[{audioSec:1}]},{anchors:[{audioSec:-1,midiSec:0}]},
    {anchors:[pair,pair]},{anchors:[pair,{audioSec:2,midiSec:2}]},
    {anchors:[pair,{audioSec:0.2,midiSec:3}]},{anchors:[pair,{audioSec:2,midiSec:0.1}]},
    {anchors:[pair],audioDuration:0.1},{anchors:[pair],midiDuration:1.5},
    {anchors:[{audioSec:0,midiSec:0},{audioSec:1,midiSec:Number.MIN_VALUE}]},
    {audioDuration:2,midiDuration:3,offsetSec:2},{audioDuration:2,midiDuration:3,offsetSec:-3},
  ]) assert.throws(()=>createTimeMap(bad),RangeError);
});

test('long recording round-trips on every tempo segment, including nonzero start and 1.5× playback',()=>{
  const pairs=Array.from({length:901},(_,i)=>({audioSec:0.218+i*12.023,midiSec:i*12+Math.sin(i/3)*0.2}));
  const map=createTimeMap({anchors:pairs});
  let prev=-1;
  for (let frame=0;frame<430000;frame+=23) {
    // The output presentation time already carries speed, exactly once.
    const mediaSec=7.812+frame*1.5/60;
    const m=map.audioToMidi(mediaSec);
    assert.ok(m>prev);prev=m;
    near(map.midiToAudio(m),mediaSec);
  }
});

test('existing tempo and time signature changes, chord deduplication, track filters, rapid repeats and SMPTE',()=>{
  const events=[
    {type:'tempo',tick:0,us:500000},{type:'tempo',tick:8000,us:1000000},{type:'tempo',tick:12200,us:500000},
    {type:'sig',tick:0,num:4,den:4},{type:'sig',tick:8000,num:5,den:4},{type:'sig',tick:12200,num:3,den:8},
  ];
  const notes=drift.map(t=>{
    const start=Math.round(t<4?t*2000:t<8.2?8000+(t-4)*1000:12200+(t-8.2)*2000);
    return {start,end:start+50,midi:60,vel:90};
  });
  const song=buildSong({ticksPerBeat:1000,format:1,tracks:[
    {events,notes},{events:[],notes:[{...notes[0],midi:48},{start:145,end:150,vel:0}]},
  ]});
  const before=JSON.stringify(song);
  for (const data of [song,JSON.parse(before)]) {
    const times=midiOnsets(data);
    assert.equal(times.length,18);
    times.forEach((t,i)=>near(t,drift[i]));
    assert.deepEqual(midiOnsets(data,{tracks:new Set([1])}),[0.24]);
    assert.deepEqual(midiOnsets(data,{tracks:[]}),[]);
  }
  assert.equal(JSON.stringify(song),before);
  const smpte={smpte:{fps:25,ticksPerFrame:40},tracks:[{notes:[{start:5001},{start:5000}]}]};
  assert.deepEqual(midiOnsets(smpte),[5,5.001]);
});

test('folder and basename match Windows separators and case, reject pathless, network or different directories',()=>{
  const inputs=[
    {id:'a',path:'X:\\校对\\A.one.FLAC'},{id:'a',path:'X:\\校对\\A.one.FLAC'},
    {id:'b',name:'A.one'},{id:'net',path:'https://host/dir/1.wav'},
    {id:'wrong',kind:'midi',path:'X:/校对/A.one.mid'},
  ];
  const candidates=matchCandidates(inputs,[
    {id:'c',meta:{path:'x:/校对/a.ONE.mid'}},{id:'d',path:'X:/校对/a.one.midi'},
    {id:'e',path:'X:/别处/A.one.mid'},{id:'net',path:'https://host/dir/1.mid'},
  ]);
  assert.deepEqual(candidates,['c','d'].map(midiId=>({audioId:'a',midiId,status:'candidate',ambiguous:true})));
  assert.equal(selectAssociation(candidates,'a','viz'),null);
  assert.deepEqual(matchCandidates([{id:'a',path:'/tmp/a.wav'}],[{id:'m',path:'/tmp/a.mid'}]),
    [{audioId:'a',midiId:'m',status:'candidate',ambiguous:false}]);
});

test('only explicitly confirmed links with matching purpose and requested identities are selected',()=>{
  const v1={audioId:'a',midiId:'m',audioVersion:'f1',midiVersion:'m1',version:1,purposes:['viz','practice'],status:'confirmed'};
  const v2={...v1,version:2,midiId:'m2',midiVersion:'m2',purposes:['viz']};
  const v3={...v2,version:3,purposes:['rhythm']};
  const links=[v2,v1,v3,{...v3,version:4,status:'candidate'},{...v2,version:4,status:'stale'}];
  assert.equal(selectAssociation(links,'a','viz'),v2);
  assert.equal(selectAssociation(links,'a','practice'),v1);
  assert.equal(selectAssociation(links,'a','rhythm'),v3);
  assert.equal(selectAssociation(links,'a','viz',{version:1}),v1);
  assert.equal(selectAssociation(links,'a','viz',{midiId:'m'}),v1);
  assert.equal(selectAssociation(links,'a','viz',{audioVersion:'changed'}),null);
  assert.equal(selectAssociation(links,'a','rhythm',{midiVersion:'m1'}),null);
  assert.equal(selectAssociation(links,'b','viz'),null);
});

test('measured onsets recover signed offsets, missing notes, extra transients, timing noise and near-simultaneous attacks',()=>{
  for(const offset of [-0.19,0,0.2,1.7]){
    const measured=fixed.flatMap((m,i)=>i===5?[]:[m+offset+0.005*Math.sin(i),m+offset+0.006]);
    measured.push(14,18);
    const result=suggestAlignment(Float64Array.from(measured.reverse()),fixed);
    assert.equal(result.reliable,true);
    assert.equal(result.matched,17);
    near(result.offsetSec,offset,0.006);
    assert.equal(result.anchors.length,0);
  }
});

test('variable-speed suggestion follows local drift without adding a second global shift',()=>{
  const result=suggestAlignment(audio,drift);
  assert.equal(result.reliable,true);
  assert.equal(result.offsetSec,0);
  assert.equal(result.matched,18);
  assert.ok(result.anchors.length>=3);
  const map=createTimeMap(result);
  drift.forEach((t,i)=>near(map.midiToAudio(t),audio[i],1/60));
});

test('long recording drift with onset jitter stays below one 60 fps frame on synthetic input',()=>{
  // A seeded irregular pulse train, independent of the periodic case below.
  let seed=17, t=0;
  const times=Array.from({length:15000},()=>{
    seed=seed*48271%2147483647;
    return t+=0.15+(seed/2147483647)*0.5;
  });
  const recorded=times.map((t,i)=>0.52+t*1.00041+0.003*Math.sin(i));
  const result=suggestAlignment(recorded,times);
  assert.equal(result.reliable,true);
  const map=createTimeMap(result);
  for (let i=0;i<times.length;i++) near(map.midiToAudio(times[i]),recorded[i],1/60);
});

test('insufficient, periodic, unrelated and out-of-range content never earns high-confidence alignment',()=>{
  for (const [a,m] of [[[],[]],[[1,2],[1,2,3]],[[1,2,3],[0.2,0.7,2.9]],[[1,2,3],[100,101,102]]]) {
    assert.equal(suggestAlignment(a,m).reliable,false);
  }
  const clicks=Array.from({length:40},(_,i)=>i*0.5);
  const regular=suggestAlignment(clicks.map(t=>t+0.7),clicks);
  assert.equal(regular.ambiguous,true);
  assert.equal(regular.reliable,false);
  assert.ok(regular.confidence<0.5);
  // Near-periodic three-beat motif. Drift can fit it, downbeat is ambiguous.
  const motif=Array.from({length:1500},(_,i)=>0.38*i+(i*83%131)*0.002);
  const fitted=suggestAlignment(motif.map((t,i)=>0.52+t*1.00041+0.003*Math.sin(i)),motif);
  assert.equal(fitted.ambiguous,true);
  assert.equal(fitted.reliable,false);
  // 8/10 nearest attacks align by chance despite unrelated rhythms.
  const unrelated=suggestAlignment(
    [234,379,595,834,1078,1288,1409,1600,1821,1915].map(sec),
    [239,430,664,812,912,1090,1248,1429,1558,1750].map(sec),
  );
  assert.equal(unrelated.reliable,false);
  assert.equal(unrelated.reason,'unstable');
  assert.equal(suggestAlignment(audio,fixed,{maxOffsetSec:0.02}).reliable,false);
  assert.throws(()=>suggestAlignment([],[],{maxOffsetSec:-1}),RangeError);
  assert.throws(()=>suggestAlignment([],[],{toleranceSec:0}),RangeError);
});
