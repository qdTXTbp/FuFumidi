import test from 'node:test';
import assert from 'node:assert/strict';
import * as F from '../src/core/rhythm/score.js';
import * as R from './fixtures/legacy-rhythm/repertoire.js';
import { officialChart } from './fixtures/legacy-rhythm/official.js';
import * as C from '../src/core/rhythm/chart.js';
import * as S from '../src/core/rhythm/session.js';
import { award, voyage } from './fixtures/legacy-rhythm/progress.js';
import { leaderboard } from '../src/core/rhythm/archive.js';
import { estimateOffset, pianoKeys, padHint, padEvents, keyboardEvent, midiEvent } from '../src/core/rhythm/input.js';

// Play only the selected route, with a distinct token per authored gesture.
// Input mappings are exercised separately, not a substitute for physical devices.
function playIdeal(music,chart,options) {
  const sim=new S.Session(music,chart,options);
  const inputs=[];
  for(const [i,t] of chart.targets.entries()){
    const token='k:'+i,lane=t.kind==='pedal'?6:t.lane;
    inputs.push({at:t.at,kind:'down',token,lane,pitch:t.pitch,i},
      {at:t.end>t.at?t.end:t.at+18,kind:'up',token,i});
  }
  inputs.sort((a,b)=>a.at-b.at);
  for(const input of inputs){
    sim.advance(input.at);
    if(input.kind==='down'&&!sim.active(input.i))continue;
    sim.input(input);
  }
  sim.advance(sim.timeLimit);
  return sim;
}

test('12 compositions × 4 authored modes × 5 device profiles × 3 difficulties resolve and replay identically', async()=>{
  const songs=new Set(),charts=new Set();
  let total=0,progress={};
  for(const song of R.LIBRARY){
    const music=await F.decodeScore(R.officialMidi(song.id),{title:song.title});
    songs.add(music.key);
    for(const mode of F.MODES){
      const src=officialChart(music,song.id,mode);
      assert.equal(src.source,'official');
      assert.ok(src.description&&src.staging&&src.events.length&&src.targets.length,song.title+' '+mode);
      assert.deepEqual(C.chartIssues(src,music),[],song.id+'/'+mode);
      charts.add(await C.chartHash(src));
      for(const device of F.DEVICES)for(const level of ['easy','hard','adaptive']){
        const msg=[song.id,mode,device,level].join('/');
        const options=C.settings({mode,device,level,entry:'voyage'});
        const chart=C.adapt(src,options);
        const sim=playIdeal(music,chart,options),result=sim.summary();
        assert.ok(sim.complete&&result.cleared,msg);
        assert.equal(result.accuracy,100,msg);
        assert.equal(sim.score,1e6,msg);
        if(mode==='story')assert.ok(result.choices[0]?.pass&&result.ending,msg);
        const replay=S.validateReplay(JSON.parse(JSON.stringify(S.replayFrom(sim,await C.chartHash(chart)))));
        assert.deepEqual(new S.Playback(music,chart,replay).result(),result,msg);
        progress=award(progress,{id:song.id,mode},result);
        total++;
      }
    }
  }
  assert.deepEqual([songs.size,charts.size,total],[12,48,720]);
  const map=voyage(progress);
  assert.deepEqual([map.main,map.all],[12,48]);
  assert.deepEqual(map.endings,['homecoming','moonlight','curtain']);
  assert.ok(map.regions.every(x=>x.opened&&!x.complete));
});

test('Changing meter, rubato, repeated pitches and fixed versus dynamic routes',async()=>{
  const get=id=>F.decodeScore(R.officialMidi(id));
  const m=await get('glass');
  const chart=officialChart(m,'glass','conduct');
  assert.deepEqual(m.bars.slice(5,7).map(b=>[b.num,b.den]),[[3,4],[6,8]]);
  for(const b of m.bars.slice(5,7)){
    const hits=chart.targets.filter(t=>t.at>=b.at&&t.at<b.end);
    const steps=hits.map(t=>Math.round((t.at-b.at)/(b.beat*b.den/8)));
    assert.deepEqual(steps,b.num===3?[0,2,4]:[0,3]);
  }
  const express=await get('express');
  assert.ok(express.tempoChanges>=2);
  assert.ok(express.bars.at(-1).beat>express.bars[0].beat);
  const pixel=await get('pixel');
  const taps=officialChart(pixel,'pixel','fall').targets;
  assert.ok(taps.some((t,i)=>i>0&&t.pitch===taps[i-1].pitch&&t.at>taps[i-1].at));
  const story=officialChart(m,'glass','story');
  const fail=new S.Session(m,story,{mode:'story'});
  fail.advance(fail.timeLimit);
  assert.equal(fail.summary().ending,'return');
  assert.equal(fail.summary().cleared,false);
  const fixed=playIdeal(m,story,{mode:'story',entry:'ranked'});
  assert.equal(fixed.summary().category,'ranked');
  assert.equal(fixed.summary().ending,'return');
  const branch=playIdeal(m,story,{mode:'story',entry:'voyage'});
  assert.equal(branch.summary().ending,'mirror');
});

test('Voyage counts unique pairs, ignores previews and only unlocks a regional coda once earned',()=>{
  const clear={category:'voyage',cleared:true},src={id:'dawn',mode:'fall'};
  assert.deepEqual(award({},src,{...clear,category:'preview'}),{});
  assert.deepEqual(award({},{...src,hidden:true},clear),{});
  let data={};
  for(const x of R.LIBRARY)data=award(data,{...src,id:x.id},clear);
  assert.equal(voyage(data).main,12);
  assert.equal(voyage(data).all,12);
  for(const mode of F.MODES)data=award(data,{...src,mode},clear);
  const next=award(data,{...src,hidden:true},clear);
  assert.deepEqual(next.bonus,[0]);
  assert.equal(voyage(next).all,15);
  assert.deepEqual(award(next,src,clear),next);
});

const fixture=async()=>{
  const music=await F.decodeScore(R.officialMidi('dawn'));
  const chart=officialChart(music,'dawn','perform');
  const init=(extra={},hooks)=>new S.Session(music,chart,{mode:'perform',...extra},hooks);
  const press=(sim,pitch,at=0)=>sim.input({at,kind:'down',pitch,token:'t'+pitch,lane:0});
  return {music,chart,init,press};
};

test('Strict, dual, rhythm and same-note practice score the pitch actually supplied',async()=>{
  const {init,press}=await fixture();
  for(const [rule,pitch,sameOctave,credit] of [
    ['strict',60,false,1],['strict',72,false,0],['strict',72,true,1],
    ['dual',62,false,.6],['rhythm',62,false,1]
  ]){
    const sim=init({rule,sameOctave});
    press(sim,pitch);
    assert.equal(sim.stats.credit,credit);
    assert.equal(sim.last.playedPitch,pitch);
    assert.ok(sim.score<1e6);
  }
  const wait=init({rule:'strict',sound:'wait'});
  wait.advance(1200);
  assert.equal(wait.now,0);
  assert.equal(press(wait,62),false);
  assert.equal(wait.stats.total,0);
  assert.equal(press(wait,60),true);
  assert.equal(wait.stats.total,1);
  assert.equal(wait.next.pitch,64);
  assert.equal(wait.advance(NaN),0);
});

test('Hold, pause, mid-run rule changes, partial scopes and assisted scores',async()=>{
  const {music,chart,init,press}=await fixture();
  for(const speed of [.25,1,2]){
    const sim=init({speed,from:1000,to:3100});
    assert.equal((sim.start-sim.now)/speed,2000);
    sim.advance(sim.timeLimit);
    assert.equal(sim.summary().category,'practice');
  }
  const note={...chart.targets[0],kind:'hold',end:500};
  const hold=new S.Session(music,{...chart,targets:[note,chart.targets[1]]},{mode:'perform',entry:'ranked',rule:'dual'});
  press(hold,62);
  hold.input({kind:'rule',value:'strict',at:120});
  hold.advance(500);
  assert.equal(hold.stats.credit,.6);
  press(hold,64,600);
  assert.equal(hold.summary().segments.length,2);
  assert.equal(hold.summary().category,'practice');
  const early=new S.Session(music,{...chart,targets:[note]},{mode:'perform'});
  press(early,60);early.input({kind:'up',token:'t60',at:60});
  assert.equal(early.stats.miss,1);
  for(const sound of ['wait','assist'])assert.equal(init({sound,entry:'ranked'}).ranked,false);
  assert.equal(init({entry:'ranked',auto:true}).summary().category,'preview');
  const rows=['ranked','free','external','ranked'].map((category,i)=>({category,lanes:6,board:'A',score:i+1}));
  assert.deepEqual(leaderboard(rows,'A').map(r=>r.score),[4,1]);
});

test('Replay validator rejects broken options, event timing and mismatched board, discards embedded claims',async()=>{
  const {music,chart}=await fixture();
  const sim=playIdeal(music,chart,{mode:'perform'});
  const replay=S.replayFrom(sim,await C.chartHash(chart));
  for(const patch of [{hash:[replay.hash]},{musicKey:[replay.musicKey]},{manualBpm:'120'},{version:0},{options:{...replay.options,speed:'1'}},{mode:'story'},{origin:'../o'},{board:'another'},
    {events:[{...replay.events[0],playedAt:'NaN'}]},{events:[replay.events[1],replay.events[0]]}]){
    assert.throws(()=>S.validateReplay({...replay,...patch}),/badReplay/);
  }
  const cleaned=S.validateReplay({...replay,summary:{score:1}});
  assert.ok(!('summary' in cleaned));
  assert.equal(new S.Playback(music,chart,cleaned).result().score,1e6);
});

test('Physical mapping is independent from expected pitches and the offset estimate rejects outliers',()=>{
  assert.equal(keyboardEvent('KeyQ',true,{pitched:true}).pitch,60);
  assert.equal(keyboardEvent('KeyD',false,{pitched:true,octave:2}).kind,'up');
  assert.equal(midiEvent({type:'cc',ch:0,cc:64,cv:127}).lane,6);
  assert.deepEqual(pianoKeys().map(x=>x.pitch),Array.from({length:25},(_,i)=>48+i));
  const pad=(...keys)=>Array.from({length:16},(_,i)=>({pressed:keys.includes(i)}));
  const first=padEvents(pad(0),[],[{lane:2,pitch:79}],true);
  assert.equal(first.actions[0].pitch,64);
  assert.equal(padEvents(pad(0,6),[],[],true).actions[0].pitch,70);
  assert.equal(padEvents(pad(0,7,15),[],[],true).actions[0].pitch,82);
  assert.equal(padHint(70),'LT+A');
  assert.deepEqual(padEvents(pad(0),first.down).actions,[]);
  assert.equal(padEvents(pad(),first.down).actions[0].kind,'up');
  assert.equal(estimateOffset([40,42,38,39,400]),40);
  assert.throws(()=>estimateOffset([0,110,220]),/tapMore/);
});
