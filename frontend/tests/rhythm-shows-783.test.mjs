import {test} from 'node:test';
import assert from 'node:assert/strict';
import {stageMusic} from '../../scripts/qa783/stage-music.mjs';
import {decodeScore} from '../src/core/rhythm/score.js';
import {Session,Playback,replayFrom,validateReplay} from '../src/core/rhythm/session.js';
import {settings,autoChart,chartHash,LANES} from '../src/core/rhythm/chart.js';
import {layout} from '../src/core/rhythm/recital-paint.js';
import {feel} from '../src/core/rhythm/feel.js';
import {showLayout,projection,enhanced,performanceAt,scoreDynamics,showBudget,SHOWS,QUALITIES,PROJECTIONS} from '../src/core/rhythm/show-clock.js';
import {showInk} from '../src/core/rhythm/show-field.js';
import {streakBadge} from '../src/core/rhythm/evaluation.js';
import {laneFor,moveItems} from '../src/core/rhythm/edit.js';
import {preset} from '../src/core/rhythm/theme.js';

test('editor and stage agree when the caller omits its lane count',()=>{
  assert.equal(LANES,6);
  assert.equal(laneFor({type:'camera'}),6);
  assert.equal(laneFor({type:'mode'}),7);
  assert.equal(moveItems([{at:10,end:20,lane:5}],{length:50},0,1)[0].lane,5);
  assert.equal(moveItems([{at:10,end:20,lane:3}],{length:50},0,2)[0].lane,5);
});

test('invalid and pre-show display preferences preserve unmodified theme path',()=>{
  const old=feel({lowLatency:false,backing:0});
  const bad=feel({gap:Infinity,production:'__proto__',quality:'missing',projection:'bad'});
  assert.equal(enhanced(old),false);assert.equal(enhanced(bad),false);
  assert.equal(bad.gap,.1);assert.equal(bad.quality,'balanced');
  assert.equal(old.backing,0);
  for(const [id,expected] of [['classic','flat'],['theatre','arc'],['prism','depth']]){
    const f=feel({production:id});assert.equal(projection(f),expected);
    const ink=showInk(preset(),f);assert.equal(ink.lanes.length,6);
    assert.notEqual(ink.lanes[0],ink.lanes[4]);
  }
});

test('all display geometries keep six unambiguous hit positions at both ends of the range',()=>{
  for(const production of SHOWS.slice(1)) for(const projection of PROJECTIONS)
    for(const [w,h] of [[480,360],[1080,1920],[1440,900],[1920,1080]])
      for(const [width,gap,line] of [[1,.02,100],[.62,.32,0],[.8,.18,15]]){
        const f=feel({production,projection,width,gap,line});
        const g=showLayout(w,h,f),dom=layout(w,h,preset(),f);
        for(let k=0;k<6;k++){
          assert.equal(g.x(k),dom.x(k,1));
          assert.equal(g.y(k),dom.y(k,1));
          assert.ok(g.y(k)<h&&g.y(k)>g.top);
          assert.ok(Math.abs(g.x(k,1)-(w/2+g.width*(k-2.5)/6))<1e-7);
          for(let j=1;j<=20;j++){
            const q=j/20;
            assert.ok(g.y(k,q)>g.y(k,q-.05));
            assert.ok(g.x(k,q)>g.breadth(q)/2&&g.x(k,q)+g.breadth(q)/2<w);
            if(k)assert.ok(g.x(k,q)-g.x(k-1,q)>g.breadth(q));
          }
        }
      }
});

test('musical cues follow the actual time map in both directions, not render count',async()=>{
  const music=await decodeScore(stageMusic());
  const s={music,show:{camera:'left',effect:'stars'},options:{speed:1}};
  const refs=scoreDynamics(music);
  const times=[0,350,4000,8000,8320,10000,12000,14631,music.length];
  const first=times.map(v=>performanceAt(s,v));
  assert.deepEqual(times.toReversed().map(v=>performanceAt(s,v)).toReversed(),first);
  assert.strictEqual(scoreDynamics(music),refs);
  assert.equal(first[0].section,'opening');
  assert.ok(first[2].emphasis>.1);
  assert.equal(first.at(-1).section,'coda');
  assert.ok(first.some(x=>x.section==='peak'));
  assert.equal(first[4].fx,'stars');assert.equal(first[4].camera,'left');
  const quiet=performanceAt(s,4000,true);
  assert.equal(quiet.pulse,0);assert.equal(quiet.time,0);assert.equal(quiet.pan,0);
  const sparse={music:{bars:[{at:0,beat:500,end:2000},{at:2000,beat:500,end:4000}],notes:[{at:90,end:800}],length:4000},options:{speed:1}};
  const rest=performanceAt(sparse,2360);
  assert.ok(rest.empty);assert.equal(rest.pulse,0);assert.equal(rest.beatGlow,0);
  const sustain={...sparse,music:{...sparse.music,notes:[{at:100,end:3110}]}};
  assert.equal(performanceAt(sustain,2360).empty,false);
  assert.equal(showBudget({quality:'fine'},2,1,false).tier,2);
  assert.equal(showBudget({quality:'fine'},2,7,false).tier,1);
  assert.equal(showBudget({quality:'fine'},100,17,false).tier,0);
  assert.equal(showBudget({quality:'fine'},0,0,true).fragments,0);
});

test('replay, score, completion and all event times survive four presentations and simulated frame stalls',async()=>{
  const music=await decodeScore(stageMusic()),options=settings({mode:'fall',level:8,lanes:6,strategy:'exact',sound:'live'});
  const chart=await autoChart(music,options),hash=await chartHash(chart);
  const source=new Session(music,chart,options);
  const commands=[];
  for(const [i,t] of chart.targets.entries()){
    if(i%13===12)continue;
    const delta=i%9===5?50:i%3-1;
    const token='k:'+i;
    commands.push({kind:'down',at:t.at+delta,lane:t.lane,token,velocity:82});
    commands.push({kind:'up',at:Math.max(t.end+delta,t.at+35),token});
  }
  for(const e of commands.sort((a,b)=>a.at-b.at))source.input(e);
  source.advance(source.timeLimit);
  const expected=source.summary(),replay=validateReplay(replayFrom(source,hash));
  assert.ok(expected.total>20&&expected.miss>0);
  for(const rate of [60,120])for(const production of SHOWS)for(const quality of QUALITIES){
    const play=new Playback(music,chart,replay),view=feel({production,quality});
    for(let at=0;at<music.length;at+=at%131<12?104:1000/rate){
      play.advance(at);
      if(enhanced(view)){
        const visual=performanceAt(play.sim,at,quality==='fast');
        const {tier}=showBudget(view,play.sim.upcoming(120).length,visual.index%16,visual.quiet);
        assert.ok(tier>=0&&tier<=2);
      }
    }
    assert.deepEqual(play.result(),expected);
  }
  assert.equal(await chartHash(chart),hash);
});

test('full combo requires a complete run, perfects use integer counts and include releases',()=>{
  const base={cleared:true,total:100,best:100,perfect:100,miss:0,expected:100,category:'ranked'};
  assert.equal(streakBadge(base),'AP');
  assert.equal(streakBadge({...base,perfect:99}),'FC');
  assert.equal(streakBadge({...base,tails:{perfect:1,total:2}}),'FC');
  for(const bad of [{expected:101},{category:'preview'},{category:'assisted'},{failed:true},{miss:1},{pitchTotal:4,pitchCorrect:3},{tails:{miss:1}}])assert.equal(streakBadge({...base,...bad}),'');
});
