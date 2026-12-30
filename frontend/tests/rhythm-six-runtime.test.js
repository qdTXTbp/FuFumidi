import test from 'node:test';
import assert from 'node:assert/strict';
import {blankChart,chartHash,chartIssues} from '../src/core/rhythm/chart.js';
import {Session,Playback,replayFrom,validateReplay} from '../src/core/rhythm/session.js';
import {drawSix,stageTargets,visualTime} from '../src/core/rhythm/stage-art.js';
import {keyLights} from '../src/core/rhythm/key-feedback.js';
import {SHOWS,QUALITIES,showLayout,performanceAt,showBudget} from '../src/core/rhythm/show-clock.js';
import {showInk} from '../src/core/rhythm/show-field.js';
import {feel} from '../src/core/rhythm/feel.js';
import {preset} from '../src/core/rhythm/theme.js';

const music={key:'b'.repeat(64)+'.0',title:'Six lanes',sequence:0,length:3400,notes:[],
  bars:[0,2000].map((at,i)=>({i,at,end:at+2000,num:4,den:4,beat:500}))};
const lanes=[0,1,2,3,4,5];
const target=(lane,at,end=at)=>({lane,at,end,kind:end>at?'hold':'tap',pitch:60,refs:[],extra:true});
const down=(lane,at)=>({kind:'down',lane,token:'k:'+lane,at});
const up=(lane,at)=>({kind:'up',token:'k:'+lane,at});
function dense(){
  const chart=blankChart(music,'fall'),inputs=[];
  // A sustain on the rightmost lane outlasts the 24-entry judgement history.
  chart.targets.push(target(5,100,1800));
  inputs.push(down(5,100),up(5,320));
  for(let at=400;at<=1400;at+=200)for(let k=0;k<5;k++){
    chart.targets.push(target(k,at));
    inputs.push(down(k,at),up(k,at+32));
  }
  for(const k of lanes){
    chart.targets.push(target(k,1900,2600));
    inputs.push(down(k,1900));
    if(k!==4)inputs.push(up(k,2600+[0,-30,31,61,0,0][k]));
  }
  return {chart,inputs:inputs.sort((a,b)=>a.at-b.at)};
}

test('broken and automatic holds survive a stalled frame, then expire without lighting the next hold',()=>{
  const {chart,inputs}=dense();
  assert.deepEqual(chartIssues(chart,music),[]);
  for(const auto of [false,true]){
    const sim=new Session(music,chart,{noteMode:'hard',auto});
    if(!auto)for(const input of inputs)if(input.at<1500)sim.input(input);
    sim.advance(1550);
    assert.equal(sim.hits.length,24);
    assert.ok(sim.hits.every(hit=>hit.kind!=='hold'));
    const first=chart.targets[0],next=chart.targets.at(-1);
    const frame=at=>stageTargets(sim,sim.first,sim.limit,at);
    const view=frame(1550);
    assert.ok(view.shown.includes(first)&&view.shown.includes(next));
    assert.equal(view.faded.has(first),!auto);
    assert.equal(view.active.get(5),auto?first:undefined);
    assert.equal(keyLights(sim)&32,auto?32:0);
    assert.ok(!view.active.has(0));
    assert.ok(!frame(1800).shown.includes(first));
    assert.deepEqual(frame(1550),view);
    assert.equal(sim.now,1550);
    assert.equal(sim.stats.miss,auto?0:1);
  }
});

test('six held heads stay centred and their release markers are drawn last at the rail',()=>{
  const chart=blankChart(music,'fall');
  chart.targets=lanes.map(k=>target(k,400,1800));
  const sim=new Session(music,chart,{noteMode:'hard'});
  for(const lane of lanes)sim.input(down(lane,400));
  assert.equal(keyLights(sim),63);
  const theme=preset(),view=feel({production:'classic'}),geo=showLayout(1200,800,view);
  theme.layers=theme.layers.filter(layer=>layer.key==='heads');
  // Record geometry only. No canvas, DOM, audio or image data is involved.
  const heads=[];
  const pen={
    save(){},restore(){},beginPath(){},lineTo(){},fill(){},stroke(){},
    createLinearGradient(){return {addColorStop(){}};},
    translate(x,y){heads.push({x,y});},
    roundRect(x,y,width){heads.at(-1).width=width;}
  };
  const paint=()=>{
    heads.length=0;
    const production={...showInk(theme,view),visual:performanceAt(sim,sim.now,true)};
    drawSix(pen,1200,800,sim,{theme,feel:view,production},()=>{});
  };
  paint();
  assert.equal(heads.length,6); // the tails are outside the approach interval
  sim.advance(1800);
  paint();
  assert.equal(heads.length,12);
  for(const k of lanes){
    const face=heads[2*k],tail=heads[2*k+1];
    assert.equal(face.x,geo.x(k));assert.equal(face.y,geo.y(k));
    assert.equal(tail.x,face.x);assert.equal(tail.y,face.y);
    assert.ok(tail.width<face.width);
  }
  assert.equal(sim.stats.total,0);
  for(const lane of lanes)sim.input(up(lane,1800));
  paint();
  assert.equal(heads.length,0);
  assert.equal(sim.stats.perfect,6);
  assert.equal(sim.tails.perfect,6);
});

test('one broken sustain is visible in the chord verdict even when five perfect releases follow',()=>{
  const chart=blankChart(music,'fall'),theme=preset(),labels=[];
  chart.targets=lanes.map(k=>target(k,400,k===0?1800:1200));
  const sim=new Session(music,chart,{noteMode:'hard'});
  for(const lane of lanes)sim.input(down(lane,400));
  for(const lane of lanes)sim.input(up(lane,1200));
  assert.equal(sim.last.grade,'perfect');
  assert.equal(sim.stats.miss,1);
  theme.layers=theme.layers.filter(layer=>layer.key==='grade');
  const pen={save(){},restore(){},translate(){},strokeText(){},
    measureText:()=>({width:1000}),fillText:text=>labels.push(text)};
  drawSix(pen,1200,800,sim,{theme,focus:true,feel:{delta:false}},()=>{});
  assert.deepEqual(labels,['MISS']);
});

test('mixed six-key releases keep every judgement, score and completion across frame rates and effect settings',async()=>{
  const {chart,inputs}=dense(),hash=await chartHash(chart);
  const trace=[],source=new Session(music,chart,{noteMode:'hard'},{judge:hit=>trace.push(hit)});
  for(const input of inputs)source.input(input);
  source.advance(source.timeLimit);
  const result=source.summary(),replay=validateReplay(JSON.parse(JSON.stringify(replayFrom(source,hash))));
  assert.equal(result.expected,37);
  assert.deepEqual([result.tails.perfect,result.tails.good,result.tails.ok,result.tails.miss],[3,1,1,2]);
  assert.equal(result.miss,2);
  assert.equal(result.completion,92.9);
  for(const hz of [30,60,90,120,144,240])for(const production of SHOWS)for(const quality of QUALITIES){
    const hits=[],play=new Playback(music,chart,replay,{judge:hit=>hits.push(hit)});
    const view=feel({production,quality,visual:quality==='fast'?-180:150});
    for(let at=0;at<play.sim.timeLimit;at+=1000/hz){
      if(at>250&&at<1550)continue;
      play.advance(at);
      const sim=play.sim,now=visualTime(sim,{feel:view});
      const frame=stageTargets(sim,sim.first,sim.limit,now);
      const visual=performanceAt(sim,now,quality==='fast');
      const budget=showBudget(view,frame.shown.length,at<1800?15:0,visual.quiet);
      assert.ok(budget.tier>=0&&budget.tier<=2);
      assert.ok(keyLights(sim)<=63);
    }
    assert.deepEqual(play.result(),result);
    assert.deepEqual(hits,trace);
  }
  assert.equal(await chartHash(chart),hash);
});
