import test from 'node:test';
import assert from 'node:assert/strict';
import { MODES, DEVICES, decodeScore } from '../src/core/rhythm/score.js';
import { LIBRARY, officialMidi } from './fixtures/legacy-rhythm/repertoire.js';
import { officialChart } from './fixtures/legacy-rhythm/official.js';
import { autoChart, adapt, chartHash, chartIssues, settings } from '../src/core/rhythm/chart.js';
import { analyzeChart, templateChart, TEMPLATES } from '../src/core/rhythm/six.js';
import { Session, Playback, validateReplay, replayFrom } from '../src/core/rhythm/session.js';
import { SIX_KEYS, SIX_PAD, keyboardEvent, midiEvent, padEvents } from '../src/core/rhythm/input.js';
import { moveItems, laneFor } from '../src/core/rhythm/edit.js';
import { cleanChart } from '../src/core/rhythm/package.js';
import { encodeMidi } from '../src/core/midi.js';
import { feel, tapStats } from '../src/core/rhythm/feel.js';
import { rhythmSoundfont } from '../src/core/rhythm/soundfont.js';

function exercise(times){
  const notes=times.flatMap(([at,count,len=120])=>Array.from({length:count},(_,i)=>({
    midi:42+i*4+at/480,start:at,end:at+len,vel:60+i*4,ch:2
  })));
  return decodeScore(encodeMidi([{name:'QA',ch:2,program:4,notes,
    ccs:[{tick:0,ch:2,cc:0,cv:7},{tick:0,ch:2,cc:64,cv:127},{tick:600,ch:2,cc:64,cv:0}],
    events:[{tick:230,ch:2,type:'bend',val:8200},{tick:480,ch:2,type:'program',program:32,val:32}]}],
    {division:480,tempoMap:[{tick:0,us:500000},{tick:1920,us:560000}],sigMap:[{tick:0,num:4,den:4}]}));
}
test('6K: velocity, retained backing, 2/6/1 actions and held fingers',async()=>{
  const music=await exercise([[0,8],[960,2,1440],[1440,8,1200],[1920,5,240]]);
  assert.equal(music.notes[0].ch,2);assert.equal(music.notes[0].bank,7);
  assert.deepEqual(music.controls.map(c=>c.val),[127,8200,0]);
  for(const [strategy,expected] of [['smart',2],['exact',6],['simple',1]]){
    const o={lanes:6,strategy,level:'hard',expand:false};
    const c=await autoChart(music,o);
    assert.equal(c.targets.filter(t=>!t.at).length,expected);
    const qa=analyzeChart(c,music);
    assert.ok(qa.chord<=expected);
    assert.ok(!qa.issues.some(x=>x.code!=='crossing'));
    assert.equal(await chartHash(c),await chartHash(await autoChart(music,o)));
    assert.equal(await chartHash(c),await chartHash(cleanChart(c)));
    if(strategy==='simple')assert.deepEqual(c.targets[0].refs,[0,1,2,3,4,5,6,7]);
    if(strategy==='exact'){
      assert.equal(c.targets.filter(x=>x.at===1500).length,4);
      assert.equal(c.targets.filter(x=>x.at===2000).length,0);
    }
  }
});
test('6K: physical key mapping, independent pedal, shaping and timeline rows',()=>{
  assert.deepEqual(SIX_KEYS.map(k=>keyboardEvent(k,true,{keys:SIX_KEYS}).lane),[0,1,2,3,4,5]);
  assert.equal(keyboardEvent('ShiftLeft',true,{keys:SIX_KEYS}).lane,6);
  assert.equal(midiEvent({type:'cc',cc:64,cv:127,ch:0},6).lane,6);
  assert.equal(midiEvent({type:'on',midi:68,ch:0,vel:77},6).lane,4);
  const pads=Array.from({length:16},(_,i)=>({pressed:SIX_PAD.includes(i)}));
  assert.deepEqual(padEvents(pads,[],[],false,0,6).actions.map(x=>x.lane),[0,1,2,3,4,5,6]);
  assert.equal(laneFor({type:'branch'},6),7);
  assert.equal(moveItems([{at:10,end:20,lane:4}],{length:50},0,4,-1,6)[0].lane,5);
  assert.equal(feel({width:99,key:NaN}).width,1);
  assert.deepEqual(tapStats([18,22,19,24,21]),{median:21,jitter:4});
});
test('6K: every official chart retains cues, actions, stable digest and exact replay across devices',async()=>{
  const hashes=new Set();
  for(const song of LIBRARY){
    const music=await decodeScore(officialMidi(song.id));
    for(const mode of MODES){
      const standard=officialChart(music,song.id,mode);
      const o=settings({mode,lanes:6,level:'hard'});
      const next=officialChart(music,song.id,mode,o);
      assert.deepEqual(next.events,standard.events);
      assert.deepEqual(next.targets,standard.targets);
      assert.equal(await chartHash(next),await chartHash(standard));
      await assert.rejects(chartHash({...standard,lanes:4}),/invalidChart/);
      hashes.add(await chartHash(next));
      for(const device of DEVICES){
        const opts={...o,device},chart=adapt(next,opts);
        assert.deepEqual(chartIssues(chart,music),[]);
        const sim=new Session(music,chart,opts);
        const inputs=[];
        for(const [i,t] of chart.targets.entries()){
          const token='k:'+i,lane=t.kind==='pedal'?6:t.lane;
          inputs.push({kind:'down',at:t.at,lane,pitch:t.pitch,token,i,velocity:86},
            {kind:'up',at:Math.max(t.at+1,t.end),token,i});
        }
        inputs.sort((a,b)=>a.at-b.at);
        for(const e of inputs){
          sim.advance(e.at);
          if(e.kind==='up'||sim.active(e.i))sim.input(e);
        }
        sim.advance(sim.timeLimit);
        assert.equal(sim.summary().accuracy,100,song.id+'/'+mode+'/'+device);
        const replay=validateReplay(JSON.parse(JSON.stringify(replayFrom(sim,await chartHash(chart)))));
        assert.deepEqual(new Playback(music,chart,replay).result(),sim.summary());
        assert.throws(()=>validateReplay({...replay,options:{...opts,algorithm:3}}));
      }
    }
    for(const id of TEMPLATES)assert.deepEqual(chartIssues(templateChart(music,id),music),[]);
  }
  assert.equal(hashes.size,48);
});
test('SF2 source follows explicit, lazily applied and disabled selections without changing storage',async()=>{
  assert.equal(await rhythmSoundfont({__fufumidi_activeSoundfont:'chosen.sf2'}),'chosen.sf2');
  const host={fuBridge:{soundfonts:{list:async()=>[{name:'GeneralUser',path:'gm.sf2'}]}}};
  assert.equal(await rhythmSoundfont(host),'gm.sf2');
  assert.equal(await rhythmSoundfont({...host,localStorage:{getItem:k=>k==='fufumidi_default_gm'?'0':null}}),null);
});

import { performanceReview, performanceMidi, companionTrack, challengeResult } from '../src/core/rhythm/performance.js';
import { roleOf, partnerEvent } from '../src/core/rhythm/ensemble.js';
import { parseMidi } from '../src/core/midi.js';
test('6K: isolated duet, independent release offsets, CC64 and playback-only partner',async()=>{
  const music=await exercise([[0,2,600],[960,2,240],[1920,2,360]]);
  const options=settings({lanes:6,duet:'hands',strategy:'smart',level:'hard',entry:'ranked',sound:'live',expand:false});
  const chart=await autoChart(music,options);
  const sim=new Session(music,chart,options),events=[];
  for(const item of chart.targets){
    const player=roleOf(item,music,'hands');
    const token='k:'+item.lane;
    const down={kind:'down',at:item.at+7,velocity:72,lane:item.lane,token};
    const up={kind:'up',at:Math.max(item.end,item.at+120)+23,token};
    events.push(...(player===2?[partnerEvent(down),partnerEvent(up)]:[down,up]));
  }
  events.push({kind:'down',at:1,lane:6,token:'p:2'},{kind:'up',at:100,token:'p:2'});
  for(const e of events.sort((a,b)=>a.at-b.at))sim.input(e);
  sim.advance(sim.timeLimit);
  const replay=validateReplay(replayFrom(sim,await chartHash(chart)));
  const report=performanceReview(music,chart,replay);
  assert.equal(report.summary.category,'duet');
  assert.deepEqual(report.summary.players.map(p=>p.total),[3,3]);
  assert.equal(report.summary.accuracy,100);
  assert.equal(report.notes.length,6);
  assert.ok(report.lanes.some(x=>x.endOffset===23));
  assert.equal(challengeResult(report,'chords').passed,true);
  assert.equal(companionTrack(music,chart,replay,'hands').length,6);
  const take=parseMidi(performanceMidi(music,chart,replay));
  assert.equal(take.tracks.length,2);
  assert.equal(take.tracks[0].notes[0].vel,72);
  assert.ok(take.tracks[0].notes[0].start>0);
  assert.deepEqual(take.tracks[0].ccs.filter(x=>x.cc===64).map(x=>x.cv),[127,0]);
  const quant=parseMidi(performanceMidi(music,chart,replay,{player:2,quantize:true}));
  assert.equal(quant.tracks.length,1);assert.equal(quant.tracks[0].notes[0].start,0);
  assert.ok(quant.tracks[0].notes.every(n=>n.end>n.start));
});
test('Dynamic phrases and conducting replay deterministically at varied frame cadence',async()=>{
  const music=await decodeScore(officialMidi(LIBRARY[0].id));
  const options=settings({lanes:6,mode:'conduct',level:'hard',dynamic:true});
  const chart=officialChart(music,LIBRARY[0].id,'conduct',options);
  const sim=new Session(music,chart,options);
  for(const [i,t] of chart.targets.entries()){
    sim.input({kind:'down',at:t.at,lane:t.lane,token:'k:'+i,velocity:84});
  }
  sim.advance(sim.timeLimit);
  const summary=sim.summary();
  assert.ok(summary.phrases.length);assert.ok(summary.expression>0);
  const replay=validateReplay(replayFrom(sim,await chartHash(chart)));
  for(const rate of [60,120,144]){
    const player=new Playback(music,chart,replay);
    for(let at=0;at<music.length;at+=at%17<1?120:1000/rate)player.advance(at);
    assert.deepEqual(player.result(),summary);
  }
});
