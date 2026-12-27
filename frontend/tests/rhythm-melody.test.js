import test from 'node:test';
import assert from 'node:assert/strict';
import { autoChart, adapt, chartHash, chartIssues, settings } from '../src/core/rhythm/chart.js';
import { decodeScore } from '../src/core/rhythm/score.js';
import { melodyPlan } from '../src/core/rhythm/melody.js';
import { Session, replayFrom, validateReplay } from '../src/core/rhythm/session.js';
import { matchReplay } from '../src/core/rhythm/match.js';
import { readSelection, registerSelection } from '../src/core/rhythm/repertoire.js';
import source from '../src/core/rhythm/albums.js';

registerSelection(source,n=>import('../src/core/rhythm/album-parts/batch-'+n+'.js').then(m=>m.default));

// Synthetic, deliberately non-musical probes. No resynthesis or playback.
function pulse(track,at,pitch,length,vel=80,ch=track){
  return {track,at,end:at+length,pitch,vel,ch,drum:ch===9,program:0};
}
function score(notes,names=[],controls=[]){
  notes.sort((a,b)=>a.at-b.at);
  const length=Math.max(...notes.map(n=>n.end));
  const bars=Array.from({length:Math.ceil(length/2000)},(_,i)=>({i,at:i*2000,end:(i+1)*2000,beat:500,num:4,den:4}));
  const stems=[...new Set(notes.map(n=>n.track))].map(track=>({
    track,name:names[track]||'',drum:notes.every(n=>n.track!==track||n.drum)
  }));
  return {key:'probe',title:'probe',notes,stems,bars,length,controls,lead:stems[0].track};
}
const line=m=>Array.from(melodyPlan(m).values(),x=>m.notes[x.id]).sort((a,b)=>a.at-b.at);
test('off-beat lead survives louder bass ostinato, simultaneous drum hits and a six-second boundary',async()=>{
  const notes=[],expected=[];
  for(let i=0;i<96;i++){
    if(i%4===0){
      const n=pulse(1,87+i*125,69+(i%8)/4,390,67);
      expected.push(n);notes.push(n,pulse(2,n.at,38,65,119,9));
    }
    notes.push(pulse(0,i*125,39+i%4,91,121));
  }
  const m=score(notes),before=structuredClone(m.notes);
  assert.deepEqual(line(m),expected);
  for(const lanes of [4,6])for(const mode of ['fall','perform','story']){
    const c=await autoChart(m,{lanes,level:6,mode});
    const ids=new Set(c.targets.flatMap(t=>t.refs));
    for(const n of expected)assert.ok(ids.has(m.notes.indexOf(n)));
    assert.deepEqual(chartIssues(c,m),[]);
    for(const t of c.targets)for(const id of t.refs)assert.equal(m.notes[id].at,t.at);
    if(mode==='perform')assert.ok([...ids].every(id=>notes[id].track===1));
  }
  assert.deepEqual(m.notes,before);
});
test('the same piano track can hold an upper voice through rapid left-hand attacks',async()=>{
  const upper=[0,2000,4000,6000].map(at=>pulse(0,at,72,1950,73));
  const m=score([...upper,...Array.from({length:64},(_,i)=>pulse(0,125*i,40+i%4,100,103))]);
  assert.deepEqual(line(m),upper);
  const c=await autoChart(m,{lanes:6,level:4});
  assert.ok(c.targets.some(t=>t.kind==='hold'));
  for(const t of c.targets)assert.ok(upper.includes(m.notes[t.refs[0]]));
  // An identically timed, longer bass must not take the only hold slot.
  const twin=score([pulse(0,0,32,3000,95),pulse(0,0,74,2500,90)]);
  const result=await autoChart(twin,{lanes:6,level:15});
  assert.deepEqual(result.targets.filter(t=>t.kind==='hold').map(t=>t.pitch),[74]);
});
test('a rapid bass hand enters after the melody tiers and a muted backing cannot move its lanes',async()=>{
  const solo=Array.from({length:8},(_,i)=>pulse(1,i*500,70+(i%2)*7,470,73));
  const backing=Array.from({length:32},(_,i)=>pulse(0,i*125,38+i%3,100,114));
  const m=score([...solo,...backing],['Bass','Solo']);
  const play=(music,level)=>autoChart(music,{lanes:6,level});
  const medium=await play(m,6),hard=await play(m,12);
  assert.ok(medium.targets.every(t=>t.at%500===0));
  assert.ok(hard.targets.some(t=>t.at%500!==0));
  const muted=score([...solo,...backing],['Bass','Solo']);
  muted.stems.find(s=>s.track===0).muted=true;
  const positions=c=>c.targets.map(t=>[t.at,t.lane,t.pitch,t.kind]);
  assert.deepEqual(positions(await play(muted,6)),positions(await play(score(solo,['','Solo']),6)));
});
test('a low sustained solo keeps its role under brief high accents in one track',async()=>{
  const solo=Array.from({length:10},(_,i)=>pulse(0,i*600,48+i%2,565,94));
  const ornaments=solo.map(n=>pulse(0,n.at,83,45,48));
  const m=score([...ornaments,...solo],['Solo']);
  assert.deepEqual(line(m),solo);
  assert.deepEqual(line(score([...ornaments],['Solo'])),ornaments);
  for(const lanes of [4,6])for(const mode of ['fall','perform']){
    const chart=await autoChart(m,{level:6,lanes,mode});
    const main=chart.targets.filter(t=>!t.optional);
    assert.ok(main.length>=6);
    assert.ok(main.every(t=>solo.includes(m.notes[t.refs[0]])));
  }
});
test('monophonic legato keeps genuine lower attacks under a short overlap',()=>{
  const m=score(Array.from({length:12},(_,i)=>pulse(0,i*250,i%2?55:72,i%2?180:340,73)),['Solo']);
  assert.deepEqual(line(m),m.notes);
});
test('half-bar continuation holds over drum-only gaps and changes soloist after two measures',async()=>{
  const a=pulse(0,0,69,3750),b=pulse(1,4000,66,3650);
  const m=score([a,b,...Array.from({length:32},(_,i)=>pulse(2,250*i,36,70,110,9)),
    ...Array.from({length:16},(_,i)=>pulse(3,i*500,38,350,114))],['Solo A','Solo B','','Bass']);
  assert.deepEqual(line(m),[a,b]);
  const c=await autoChart(m,{level:15,mode:'perform',lanes:6});
  assert.deepEqual(c.targets.map(t=>t.at),[0,4000]);
  const mixed=score([a,b,pulse(2,1250,38,65,95,9),pulse(2,3100,36,60,84,9)]);
  assert.deepEqual(line(mixed),[a,b]);
});
test('channel separation works in a single type-0 track and preserves selected same-pitch drum ownership',async()=>{
  const notes=[];
  for(let i=0;i<16;i++){
    notes.push(pulse(0,i*250,40+i%2,117,108,0));
    if(i%2===0)notes.push(pulse(0,i*250,64,425,95,1),pulse(0,i*250,64,97,92,9));
  }
  const m=score(notes);
  const c=await autoChart(m,{mode:'perform',lanes:6,level:15});
  assert.equal(c.targets.length,8);
  assert.ok(c.targets.every(t=>t.refs.length===1&&m.notes[t.refs[0]].ch===1));
});
test('drums may supply the rhythm alone or by explicit selection, never while muted by either channel control',async()=>{
  const controls=[[7,0,500],[11,0,750],[7,99,1000],[11,89,1500]].map(([cc,val,at])=>({kind:'cc',ch:9,at,cc,val}));
  const drums=Array.from({length:10},(_,i)=>pulse(9,i*250,i%2?38:36,64,106,9));
  const m=score([...drums],[],controls);
  const expected=[0,250,1500,1750,2000,2250];
  assert.deepEqual(line(m).map(n=>n.at),expected);
  const mixed=score([...drums,pulse(1,0,73,1840)],[],controls);
  for(const music of [m,mixed]){
    const c=await autoChart(music,{mode:'perform',level:15,track:music===m?-1:9});
    assert.deepEqual(c.targets.map(t=>t.at),expected);
    assert.ok(c.targets.every(t=>t.kind!=='hold'&&t.refs.every(id=>music.notes[id].drum)));
  }
  const arranged=await autoChart(m,{level:12,arrange:'full'});
  assert.deepEqual(arranged.extras.map(t=>t.at),[0,1500,2000]);
  const muted=score(drums.map(n=>({...n,muted:true})));
  await assert.rejects(autoChart(muted,{level:15}),/noNotes/);
});

function perfect(music,chart,options){
  const sim=new Session(music,chart,options),events=[];
  for(const t of chart.targets){
    if(t.route&&t.route!=='encore')continue;
    const token='k:'+t.lane;
    events.push({kind:'down',token,lane:t.lane,pitch:t.pitch,at:t.at},
      {kind:'up',token,at:t.kind==='hold'?t.end:t.at+1});
  }
  events.sort((a,b)=>a.at-b.at||Number(a.kind==='down')-Number(b.kind==='down'));
  for(const event of events)sim.input(event);
  sim.advance(sim.timeLimit);
  assert.equal(sim.summary().accuracy,100);
  return sim;
}
test('7.7.2 hashes and hold releases remain reproducible independently of the new generation',async()=>{
  const m=await decodeScore(await readSelection('selection-01'));
  // Captured using the tagged v7.7.2 generator, not the implementation under test.
  for(const [mode,lanes,level,hash] of [
    ['fall',4,6,'76acbad43c1180220efc23d198dbe243fac55ab975e99f06bb7bd63107f8d737'],
    ['fall',6,8,'6c58872deb9e6fb9598d75a04846e86f931629fa43f4a5d3a4cfad23c07bb3f8'],
    ['perform',6,8,'4e943a25d21c8e644c87cf0fc1898100c3d24abb593cd5474529c524c2d9dafb'],
    ['story',6,12,'57df9124e71e18879929acfa0a126ec979ef44fda826d5063c293da78d9fe968']
  ]){
    const o=settings({mode,lanes,level,entry:'ranked',noteMode:'hard'});
    const legacy=adapt(await autoChart(m,o,undefined,1),o);
    assert.equal(await chartHash(legacy),hash);
    const v2=adapt(await autoChart(m,o),o);
    assert.equal(v2.version,2);
    assert.notEqual(await chartHash(v2),hash);
    for(const chart of [legacy,v2]){
      const sim=perfect(m,chart,o);
      const replay=validateReplay(replayFrom(sim,await chartHash(chart)));
      const matched=await matchReplay(replay);
      assert.equal(matched.hash,replay.hash);
      assert.equal(matched.summary.accuracy,100);
      assert.deepEqual(matched.summary.tails,sim.summary().tails);
      await assert.rejects(matchReplay({...replay,version:3}),/badReplay/);
    }
  }
});
