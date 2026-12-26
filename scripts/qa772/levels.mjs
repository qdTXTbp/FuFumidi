import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {autoChart,adapt,chartHash,settings,chartIssues,density} from '../../frontend/src/core/rhythm/chart.js';
import {decodeScore,MODES,LEVELS,digest} from '../../frontend/src/core/rhythm/score.js';
import {LIBRARY,registerSelection,readSelection} from '../../frontend/src/core/rhythm/repertoire.js';
import {levelProfile} from '../../frontend/src/core/rhythm/difficulty.js';
import {Session,replayFrom,validateReplay,Playback} from '../../frontend/src/core/rhythm/session.js';
import {matchReplay} from '../../frontend/src/core/rhythm/match.js';
import source from '../../frontend/src/core/rhythm/albums.js';
registerSelection(source,n=>import('../../frontend/src/core/rhythm/album-parts/batch-'+n+'.js').then(m=>m.default));
assert.ok(LIBRARY.length>=19);
assert.equal(new Set(LIBRARY.map(x=>x.sha256)).size,LIBRARY.length);
const all=process.argv.includes('--all');
const staged=process.env.FUFUMIDI_QA_MIDI;
const matrix=[],issues=[],start=Date.now();
const fast=process.argv.includes('--quick');
let attempted=0,full=0,same=0,tails=0,actions=0;
function play(music,chart,options){
  const events=[];
  const sim=new Session(music,chart,options);
  for(const t of chart.targets){
    if(t.route&&t.route!=='encore')continue;
    const token='k:'+t.lane;
    events.push({kind:'down',lane:t.lane,token,at:t.at,pitch:t.pitch},
      {kind:'up',token,at:t.kind==='hold'?t.end:t.at+1});
    if(t.kind==='hold')tails++;
  }
  events.sort((a,b)=>a.at-b.at||Number(a.kind==='down')-Number(b.kind==='down'));
  for(const event of events)sim.input(event);
  sim.advance(sim.timeLimit);
  assert.equal(sim.stats.total,events.length/2);
  assert.equal(sim.summary().accuracy,100);
  return sim;
}
for(const row of (all?LIBRARY:LIBRARY.slice(0,19))){
  const bytes=await readSelection(row.id);
  assert.equal(await digest(bytes),row.sha256);
  if(staged)assert.deepEqual(new Uint8Array(readFileSync(staged+'/'+row.id+'.mid')),bytes);
  const m=await decodeScore(bytes,{title:row.title});
  assert.equal(m.key,row.key);
  const mhash=await digest(JSON.stringify(m.notes));
  for(const mode of fast?['fall']:MODES)for(const lanes of [4,6])
  for(const strategy of fast||lanes===4?['smart']:['smart','simple','exact']){
    let prev=new Set(),prior='',counts=[];
    for(const level of LEVELS){
      attempted++;
      const spec={mode,lanes,strategy,level,noteMode:'hard',entry:'ranked',speed:1};
      try{
        const o=settings(spec),profile=levelProfile(level,o);
        const c=adapt(await autoChart(m,o),o);
        assert.deepEqual(chartIssues(c,m),[]);
        const t=c.targets.filter(v=>!v.route||v.route==='encore');
        const {peak,chord}=density(t);
        assert.ok(peak<=profile.peak&&chord<=profile.chord);
        const recent=Array(lanes).fill(-Infinity);
        const end=Array(lanes).fill(-Infinity);
        let priorTime=-Infinity;
        const current=new Set();
        for(const x of t){
          assert.ok(recent[x.lane]+profile.repeat<=x.at);
          assert.ok(end[x.lane]+profile.release<=x.at);
          if(x.at!==priorTime)assert.ok(x.at-priorTime>=profile.gap);
          recent[x.lane]=priorTime=x.at;
          if(x.kind==='hold')end[x.lane]=x.end;
          for(const k of x.refs)assert.equal(m.notes[k].at,x.at);
          current.add(x.at+'/'+x.pitch);
        }
        for(const k of prev)assert.ok(current.has(k),'dropped prior attack');
        prev=current;
        const hash=await chartHash(c);
        if(hash===prior)same++;
        prior=hash;
        const sim=play(m,c,o);
        actions+=sim.stats.total;
        if((strategy==='smart'&&mode==='fall'&&[1,6,15].includes(Number(level)))||
          (mode==='story'&&level==='15'&&lanes===6)){
          const replay=validateReplay(replayFrom(sim,hash));
          const result=new Playback(m,c,replay).result();
          assert.equal(result.accuracy,100);
          const matched=await matchReplay(replay);
          assert.equal(matched.hash,hash);assert.equal(matched.summary.accuracy,100);
          full++;
        }
        counts.push({level,count:t.length,peak,chord,holds:t.filter(v=>v.kind==='hold').length});
      }catch(e){
        issues.push({song:row.id,mode,lanes,strategy,level,e:e.stack?.slice(0,450)||String(e)});
        if(issues.length<3)console.error(issues.at(-1));
      }
    }
    matrix.push({song:row.id,mode,lanes,strategy,counts});
  }
  assert.equal(await digest(JSON.stringify(m.notes)),mhash);
  console.log(row.id,attempted,issues.length,'errors',same,'unchanged',Math.round((Date.now()-start)/1000),'s');
}
const result={attempted,actions,tails,full,same,issues:issues.length,seconds:(Date.now()-start)/1000};
console.log(result);
mkdirSync(new URL('../e2e/artifacts/',import.meta.url),{recursive:true});
writeFileSync(fileURLToPath(new URL('../e2e/artifacts/album-'+(all?'all-':'')+(fast?'quick':'full')+'-levels.json',import.meta.url)),JSON.stringify({result,matrix,issues},null,all?0:1));
assert.equal(issues.length,0);
