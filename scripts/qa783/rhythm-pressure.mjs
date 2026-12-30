// node --expose-gc scripts/qa783/rhythm-pressure.mjs
// Logic only. Runs a synthetic time stream without a window, score file,
// audio or display. Timings include simulation, checks and frame selection.
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {blankChart,chartHash,chartIssues} from '../../frontend/src/core/rhythm/chart.js';
import {Session,Playback,replayFrom,validateReplay} from '../../frontend/src/core/rhythm/session.js';
import {stageTargets,visualTime} from '../../frontend/src/core/rhythm/stage-art.js';
import {lowerBound} from '../../frontend/src/core/rhythm/score.js';
import {showBudget,performanceAt} from '../../frontend/src/core/rhythm/show-clock.js';
import {feel} from '../../frontend/src/core/rhythm/feel.js';

const groups=16800;
const music={key:'e'.repeat(64)+'.0',title:'pressure',sequence:0,notes:[],bars:[],stems:[{track:0},{track:1}]};
const chart=blankChart(music,'fall'),lanes=[0,1,2,3,4,5];
let at=500;
for(let group=0;group<groups;group++){
  const sustain=group%12===0;
  for(const lane of lanes){
    const end=at+(sustain?155:0);
    const t={at,end,lane,kind:sustain?'hold':'tap',pitch:60,refs:[],extra:true};
    chart.targets.push(t);
    music.notes.push({at,end:sustain?end:at+18,track:lane%2,vel:40+group%88,pitch:60});
  }
  at+=sustain?200:group%480<360?90:250;
}
music.length=at+1000;
for(let start=0;start<music.length;){
  const i=music.bars.length,beat=i%16<8?500:375,num=i%16<8?4:3;
  music.bars.push({i,at:start,end:start+beat*num,num,den:4,beat});
  start+=beat*num;
}
assert.deepEqual(chartIssues(chart,music),[]);
const hash=await chartHash(chart);
function baseline(){
  const source=new Session(music,chart,{noteMode:'hard'});
  for(let i=0;i<chart.targets.length;i+=6){
    const t=chart.targets[i];
    for(const lane of lanes)source.input({kind:'down',at:t.at,token:'k:'+lane,lane});
    for(const lane of lanes)source.input({kind:'up',at:t.kind==='hold'?t.end:t.at+21,token:'k:'+lane});
  }
  source.advance(source.timeLimit);
  const result=source.summary();
  assert.equal(result.perfect,groups*6);
  assert.equal(result.tails.perfect,groups/12*6);
  return {result,replay:validateReplay(replayFrom(source,hash))};
}
const {result,replay}=baseline();
assert.equal(replay.events.length,groups*12);
const mb=n=>Math.round(n/1048576*10)/10;
const report={logicOnly:true,seconds:music.length/1000,notes:chart.targets.length,events:replay.events.length,
  holds:result.tails.perfect,score:result.score,completion:result.completion,cases:[]};
for(const [quality,hz,visualOffset] of [['fast',30,-150],['balanced',60,120],['fine',120,0]]){
  globalThis.gc?.();
  const start=performance.now(),cpu=process.cpuUsage(),samples=[],tiers=[0,0,0];
  let matched=0,frames=0,stalls=0,clock=0,maxVisible=0,maxHeld=0,quietFrames=0;
  const play=new Playback(music,chart,replay,{judge(hit,target){
    assert.equal(hit.index,matched++);
    assert.equal(hit.at,target.end);
    assert.equal(hit.grade,'perfect');
  }});
  const view=feel({quality,production:'theatre',speed:1,visual:visualOffset});
  while(!play.sim.complete&&clock<play.sim.timeLimit){
    const before=performance.now(),stall=frames%691===690;
    const elapsed=stall?613:1000/hz;
    if(stall)stalls++;
    const stamp=Math.min(play.sim.timeLimit,frames===0?0:clock+elapsed);
    clock=stamp;
    play.advance(stamp);
    const sim=play.sim,now=visualTime(sim,{feel:view});
    const first=lowerBound(chart.targets,now-350),end=lowerBound(chart.targets,now+1780);
    const {shown,active}=stageTargets(sim,first,end,now);
    const visual=performanceAt(sim,sim.now,frames%600<30);
    const budget=showBudget(view,end-lowerBound(chart.targets,now),stall?15:0,visual.quiet);
    tiers[budget.tier]++;
    maxVisible=Math.max(maxVisible,shown.length);
    maxHeld=Math.max(maxHeld,active.size);
    if(visual.quiet){
      quietFrames++;
      assert.equal(budget.sky+budget.fragments+budget.ripples+budget.beams+visual.pulse,0);
    }
    assert.ok(stall?budget.tier===0:budget.tier<=2);
    assert.ok(sim.hits.length<=24&&sim.recent.length<=8&&sim.sustainHits.size<=6);
    assert.equal(sim.inputs.length,0);
    assert.ok(active.size<=6&&shown.length<=156);
    frames++;
    samples.push(performance.now()-before);
  }
  assert.deepEqual(play.result(),result);
  assert.equal(matched,chart.targets.length);
  assert.equal(play.index,replay.events.length);
  assert.ok(maxVisible>80&&maxHeld===6&&quietFrames>0&&stalls>0);
  if(quality==='fine')assert.ok(tiers.every(n=>n>0));
  const cpuDelta=process.cpuUsage(cpu),wallMs=performance.now()-start;
  samples.sort((a,b)=>a-b);
  globalThis.gc?.();
  const mem=process.memoryUsage();
  report.cases.push({quality,hz,frames,stalls,matched,maxVisible,maxHeld,tiers,quietFrames,
    cpuMs:Math.round((cpuDelta.user+cpuDelta.system)/1000),wallMs:Math.round(wallMs),
    logicP95us:Math.round(1000*samples[Math.floor(.95*samples.length)]),
    rssMiB:mb(mem.rss),heapMiB:mb(mem.heapUsed)});
}
assert.equal(await chartHash(chart),hash);
console.log('PASS simulated six-key pressure',JSON.stringify(report,null,2));
