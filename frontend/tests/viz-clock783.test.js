import test from 'node:test';
import assert from 'node:assert/strict';
import { videoClockFor,drainVideoQueue } from '../src/core/viz/video-clock.js';
import { liveHarmony,frequencyRatio,liveRow,levelDb,lightPaper } from '../src/core/viz/meters.js';
import { keyAngle,pianoGroups,dimensions as dims } from '../src/core/viz/piano-mesh.js';
import { parseMidi, buildSong } from '../src/core/midi.js';
import { midiFixture } from '../../scripts/qa783/piano-scenes.mjs';
import { activeNotesAt } from '../src/core/viz.js';
import { indexPerformance } from '../src/core/viz/waterfall-fx.js';

test('ordinary MIDI test clip ends one beat after the last release',()=>{
  const s=buildSong(parseMidi(midiFixture()));
  assert.equal(s.totalSec,12);
  assert.equal(s.tracks[0].notes.length,25);
  assert.equal(s.baseSec(s.playbackTailStart),11.5);
});
for (const sampleRate of [44100,48000]) test('absolute PCM boundaries, '+sampleRate,()=>{
  for (const [p,q] of [[24,1],[30,1],[60,1],[30000,1001]]) for(const n of [1,12*sampleRate,12*sampleRate+1,600*sampleRate]){
    const c=videoClockFor({length:n,sampleRate},p,q);
    assert.equal(c.frames,Math.ceil(n*p/(q*sampleRate)));
    if(p===60&&n===12*sampleRate+1) assert.equal(c.frames,721);
    let time=0;
    for(let i=0;i<c.frames;i++){
      const f=c.frame(i);
      assert.equal(f.timestamp,time);
      assert.ok(f.duration>0);
      time+=f.duration;
    }
    assert.equal(time,Math.round(n*1e6/sampleRate));
    assert.throws(()=>c.frame(c.frames));
  }
});
test('queue yields at 4, resumes at 2, handles cancellation and stalled devices',async()=>{
  const enc={encodeQueueSize:4};
  let checks=0;
  await drainVideoQueue(enc,async e=>e.encodeQueueSize--,()=>checks++);
  assert.equal(enc.encodeQueueSize,2);
  assert.equal(checks,3);
  enc.encodeQueueSize=4;
  await assert.rejects(drainVideoQueue(enc,()=>{},()=>{throw Error('cancelled');}),/cancelled/);
  let t=0;
  await assert.rejects(drainVideoQueue(enc,()=>{},()=>{},()=>t+=5001),/timeout/);
});
test('88 physical key instances, positive shoulder clearance and distinct hinge travel',()=>{
  let whites=0,blacks=0;
  const keys=[];
  for(const {vertices,instances} of pianoGroups()){
    assert.equal(vertices.length%18,0);
    assert.ok(vertices.every(Number.isFinite));
    for(let i=0;i<instances.length;i+=4){
      keys.push(instances[i]);
      if(instances[i+2])blacks++;else whites++;
    }
  }
  assert.equal(whites,52);
  assert.equal(blacks,36);
  assert.deepEqual(keys.sort((a,b)=>a-b),Array.from({length:88},(_,i)=>21+i));
  assert.ok(dims.shoulder+dims.blackHalfWidth<.5);
  assert.ok(dims.blackHeight>dims.blackTravel);
  for(const [black,len,travel] of [[true,dims.blackLength,8.5],[false,dims.whiteLength,9.5]]){
    assert.ok(Math.abs(Math.sin(keyAngle(black))*len-travel)<.01);
  }
});
test('sustain is scoped to channel across tracks, excludes zero velocity and ends before another attack',()=>{
  const note=(ch,start,vel=115)=>({start,end:start+250,midi:61,vel,ch});
  const s={tracks:[{ch:0,ccs:[{cc:64,cv:127,tick:40},{cc:64,cv:0,tick:952}]},
    {ch:1,notes:[note(0,100),note(1,375),note(0,570,0),note(0,900)]}],baseSec:n=>n/1000};
  const notes=indexPerformance(s,true).get(61);
  assert.deepEqual(notes.map(x=>x.end),[.9,.625,1.15]);
});
test('instrumental harmony excludes drums, recognizes inversion, respects exact release',()=>{
  const notes=[52,55,60,60].map(midi=>({midi,start:0,end:80}));
  const song={tracks:[{ch:1,notes},{ch:9,notes:[{midi:61,start:0,end:150}]}]};
  const on=activeNotesAt(song,79,{pitchedOnly:true});
  assert.equal(liveHarmony(on).name,'C/E');
  assert.equal(liveHarmony([...on,{midi:71}]).name,'Cmaj7/E');
  assert.equal(liveHarmony([...on,{midi:61}]).name,'');
  assert.deepEqual(activeNotesAt(song,80,{pitchedOnly:true}),[]);
});
test('calibrated display scales, quiet floor, log pitch axis',()=>{
  assert.equal(lightPaper('#fafbff'),true);
  assert.equal(lightPaper('rgb(10, 11, 13)'),false);
  assert.equal(levelDb(0),'−∞ dBFS');
  assert.equal(levelDb(.5),'-6.0 dBFS');
  assert.equal(frequencyRatio(18000,18000),1);
  const bytes=new Uint8Array(1024);
  bytes[64]=255;
  const row=liveRow({fftSize:2048,context:{sampleRate:48000},minDecibels:-100,maxDecibels:-20},bytes);
  assert.equal(row[Math.floor(64*frequencyRatio(1500,18000))],.75);
});
