import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeMidi } from '../src/core/midi.js';
import { decodeScore, LEVELS } from '../src/core/rhythm/score.js';
import { autoChart, adapt, boardKey, chartHash, settings, chartIssues, blankChart } from '../src/core/rhythm/chart.js';
import { levelOf, levelProfile, normalPreferences } from '../src/core/rhythm/difficulty.js';
import { Session, Playback, replayFrom, validateReplay } from '../src/core/rhythm/session.js';
import { performanceReview } from '../src/core/rhythm/performance.js';

async function pulses(){
  const notes=[];
  // Exercise syncopation, 6/8, overlapping pedal tails and an isolated phrase.
  for(let i=0;i<270;i++){
    const start=i*80+(i>199?3840:0);
    for(let j=0;j<(i%6===0?7:1);j++){
      notes.push({start,end:start+(j===1||i%14===0?1700:48),midi:40+j*8+i%7,vel:i%6===0?115:50,ch:0});
    }
  }
  return decodeScore(encodeMidi([{name:'Probe',notes,ch:0,program:0}],{
    division:480,tempoMap:[{tick:0,us:510000},{tick:7200,us:720000},{tick:8640,us:400000}],
    sigMap:[{tick:0,num:4,den:4},{tick:9600,num:6,den:8}]}));
}

test('15 graded charts retain learned attacks, respect sliding limits and never move source notes',async()=>{
  const m=await pulses(),before=structuredClone(m.notes);
  assert.deepEqual(LEVELS,Array.from({length:15},(_,i)=>String(i+1)));
  for(const lanes of [4,6])for(const speed of [.5,1,1.5]){
    let previous=new Set();
    const hashes=new Set();
    for(const level of LEVELS){
      const o=settings({level,lanes,speed,expand:false});
      const c=adapt(await autoChart(m,o),o),p=levelProfile(level,o);
      assert.deepEqual(chartIssues(c,m),[]);
      const last=Array(lanes).fill(-Infinity),release=last.slice(),keys=new Set();
      let left=0,prev=-Infinity,chord=0;
      for(const [i,t] of c.targets.entries()){
        keys.add([t.at,t.pitch].join('/'));
        for(const index of t.refs)assert.equal(m.notes[index].at,t.at);
        if(prev!==t.at){assert.ok(t.at-prev>=p.gap);chord=0;}
        assert.ok(++chord<=p.chord);
        assert.ok(t.at-last[t.lane]>=p.repeat&&t.at-release[t.lane]>=p.release);
        while(t.at-c.targets[left].at>=1000*speed)left++;
        assert.ok(i-left+1<=p.peak);
        prev=last[t.lane]=t.at;
        if(t.kind==='hold'){assert.ok(t.end-t.at>=p.hold);release[t.lane]=t.end;}
        if(level==='1')assert.notEqual(t.kind,'hold');
      }
      for(const key of previous)assert.ok(keys.has(key));
      previous=keys;
      hashes.add(await chartHash(c));
    }
    assert.ok(hashes.size>=13);
  }
  assert.deepEqual(m.notes,before);
});

test('one-pointer charts never require overlapping attacks, raw mode retains all voices as refs',async()=>{
  const m=await pulses();
  for(const rawNotes of [false,true]){
    const o=settings({lanes:6,level:'15',rawNotes,device:'pointer',speed:1.5});
    const c=adapt(await autoChart(m,o),o);
    for(let i=1;i<c.targets.length;i++){
      assert.ok(c.targets[i].at>c.targets[i-1].at);
      assert.ok(c.targets[i].at>=c.targets[i-1].end);
    }
    if(rawNotes)assert.equal(new Set(c.targets.flatMap(t=>t.refs)).size,m.notes.length);
  }
});

test('preference migration does not reinterpret boards or silently enable rank assistance',()=>{
  assert.equal(levelOf('16'),6);assert.equal(levelOf(0),6);
  for(const [level,n] of Object.entries({easy:3,hard:9,adaptive:6,original:15})){
    const saved=Object.freeze({level});
    const pref=normalPreferences(saved);
    assert.equal(pref.level,String(n));assert.equal(pref.rawNotes,level==='original');
    assert.equal(pref.adaptive,level==='adaptive');
    assert.equal(settings(saved).level,level);
  }
  assert.equal(normalPreferences({entry:'ranked',adaptive:true}).adaptive,false);
  assert.equal(settings({rawNotes:true,adaptive:true}).adaptive,undefined);
  const keys=[{},{rawNotes:true},{adaptive:true},{noteMode:'hard'},{noMiss:true},{veil:true}]
    .map(flags=>boardKey('hash',settings({level:9,...flags})));
  assert.equal(new Set(keys).size,keys.length);
});

test('release windows use wall-clock time and replay retains corrected timestamps and separate tail stats',async()=>{
  const m=await pulses(),c=blankChart(m,'fall');c.lanes=6;
  c.targets=[{kind:'hold',at:1000,end:2600,lane:2,pitch:60,refs:[0]}];
  const hash=await chartHash(c);
  for(const speed of [.5,1,1.5,2]){
    const o=settings({lanes:6,noteMode:'hard',speed,level:12});
    for(const [offset,grade] of [[-102,'miss'],[-100,'ok'],[-60,'good'],[-30,'perfect'],[0,'perfect'],[60,'good'],[100,'ok'],[102,'miss']]){
      const s=new Session(m,c,o);
      s.input({kind:'down',token:'k:D',lane:2,at:1000});
      const at=2600+offset*speed;
      if(offset<=0)s.advance(at+12);
      s.input({kind:'up',token:'k:D',at});
      s.advance(s.timeLimit);
      const out=s.summary();
      assert.equal(out[grade],1);assert.equal(out.tails[grade],1);
      assert.equal(out.tails.offset,grade==='miss'?0:offset);
      const replay=validateReplay(replayFrom(s,hash));
      assert.deepEqual(new Playback(m,c,replay).result(),out);
      if(offset===-30)assert.equal(performanceReview(m,c,replay).lanes[2].endOffset,-30);
    }
    const stuck=new Session(m,c,o);
    stuck.input({kind:'down',token:'k:D',lane:2,at:1000});
    stuck.advance(stuck.timeLimit);
    assert.equal(stuck.summary().tails.miss,1);
    const lateHead=new Session(m,c,o);
    lateHead.input({kind:'down',token:'k:D',lane:2,at:1000+90*speed});
    lateHead.input({kind:'up',token:'k:D',at:2600});
    assert.equal(lateHead.summary().tails.perfect,1);assert.equal(lateHead.summary().ok,1);
  }
});

test('adaptive release and recovery are stable and cannot remove protected attacks',async()=>{
  const music=await pulses(),chart=blankChart(music,'fall');
  chart.targets=Array.from({length:8},(_,i)=>({at:500*i,end:500*i,lane:1,pitch:60,kind:'tap',refs:[],optional:i!==6,lock:i===7}));
  const s=new Session(music,chart,settings({adaptive:true,level:'8'}));
  for(const [i,scores] of [[0,[]],[1,[1,1,1,1]],[2,[.78,.78,.78,.78]],[3,[1,1,1,1,1,1,0,0]],[4,[.78,.78,.78,.78]],[5,[1,1,1,1]],[6,[]],[7,[]]]){
    s.recent=scores;s.decide(i);
  }
  assert.deepEqual([...s.difficulty],[2,1,1,2,2,1,0,0]);
});
