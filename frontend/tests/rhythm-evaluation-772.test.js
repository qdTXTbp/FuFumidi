import test from 'node:test';
import assert from 'node:assert/strict';
import { ratingOf, recordEvaluation, completionText, bandOf, goodHits } from '../src/core/rhythm/evaluation.js';
import { Session, Playback, validateReplay, replayFrom } from '../src/core/rhythm/session.js';
import { creditSong, buyTheme, ownsTheme, readWallet, rewardFor, THEME_PRICE } from '../src/core/rhythm/rewards.js';
import { THEMES } from '../src/core/rhythm/theme.js';

const key=i=>i.toString(16).padStart(64,'0')+'.0';
const perf=(perfect,good=0,total=1000)=>({perfect,good,miss:total-perfect-good,ok:0,total,expected:total,category:'free'});
const run=(level=8,i=1)=>({musicKey:key(i),summary:perf(500),origin:'auto',options:{lanes:6,level:String(level)}});
test('four performance thresholds use the exact full route, not a rounded score, current streak or difficulty',()=>{
  assert.deepEqual(Array.from({length:15},(_,i)=>bandOf(i+1)),[0,0,0,1,1,1,1,2,2,2,2,3,3,3,3]);
  for(const [p,title] of [[0,'暂无评级'],[499,'暂无评级'],[500,'余音绕梁'],[699,'余音绕梁'],[700,'声动梁尘'],
    [899,'声动梁尘'],[900,'高遏行云'],[986,'高遏行云'],[999,'高遏行云'],[1000,'大师天籁']]){
    const s=perf(p);
    assert.equal(ratingOf(s),title);assert.equal(ratingOf(recordEvaluation(s)),title);
    assert.equal(completionText(s),(p/10).toFixed(1)+'%');
  }
  for(const [p,display,title] of [[4999,'49.9%','暂无评级'],[6999,'69.9%','余音绕梁'],
    [8999,'89.9%','声动梁尘'],[9999,'99.9%','高遏行云']]){
    const s=perf(p,0,10000);assert.equal(completionText(s),display);assert.equal(ratingOf(s),title);
  }
  assert.equal(ratingOf({accuracy:100,score:999995}),'高遏行云');
  assert.equal(ratingOf({...perf(1000),category:'preview'}),'暂无评级');
  assert.equal(ratingOf({...perf(999),failed:true}),'暂无评级');
  assert.equal(completionText({...perf(5,0,5),expected:1000}),'0.5%');
});
test('both legacy timing subgrades count as good, without changing the precision score',()=>{
  const s={...perf(0,1000),good:680,ok:320,score:580244};
  assert.equal(goodHits(s),1000);assert.equal(ratingOf(s),'声动梁尘');
  const header=recordEvaluation(s);
  assert.equal(completionText(header),'70.0%');assert.equal(header.good,1000);
  assert.equal(completionText({...s,ok:undefined,good:undefined}),'70.0%');
  assert.equal(completionText({perfect:100,good:1,total:101}),'99.7%');
});
test('hard key-up settles the entire note only once and replays to the same completion',()=>{
  const chart={mode:'fall',title:'Tail',source:'auto',version:1,musicKey:key(2),events:[],lanes:6,algorithm:2,strategy:'smart',
    targets:[{at:400,end:1200,kind:'hold',lane:0,pitch:60,refs:[0]}]};
  const music={key:key(2),length:1600,bars:[],notes:[{at:400,end:1200,pitch:60,vel:90}]};
  for(const [delay,expected,title] of [[-101,0,'暂无评级'],[-100,70,'声动梁尘'],[-31,70,'声动梁尘'],[-30,100,'大师天籁'],
    [0,100,'大师天籁'],[30,100,'大师天籁'],[60,70,'声动梁尘'],[100,70,'声动梁尘'],[101,0,'暂无评级']]){
    const s=new Session(music,chart,{level:'12',noteMode:'hard'});
    s.input({kind:'down',token:'k:0',lane:0,at:400});assert.equal(s.completion,0);
    s.input({kind:'up',token:'k:0',at:1200+delay});s.advance(s.timeLimit);
    const out=s.summary();
    assert.equal(out.total,1);assert.equal(out.tails.total,1);
    assert.equal(out.completion,expected);assert.equal(out.rating,title);
    const replay=validateReplay(JSON.parse(JSON.stringify(replayFrom(s,'c'.repeat(64)))));
    assert.deepEqual(new Playback(music,chart,replay).result(),out);
  }
});
test('one award per band and track across modes, layouts and playlists, including direct master or legend',()=>{
  let w=readWallet();
  for(const [level,bonus,total] of [[1,20,20],[3,0,20],[5,40,60],[4,0,60],[9,60,120],[13,0,120],[1,0,120]]){
    const attempt=run(level);attempt.options.lanes=level%2===0?6:4;
    const res=creditSong(w,attempt);assert.equal(res.bonus,bonus);assert.equal(res.wallet.balance,total);
    assert.equal(rewardFor(res.wallet,attempt.musicKey),total);w=res.wallet;
  }
  assert.equal(creditSong(null,run(4)).bonus,60);
  assert.equal(creditSong(null,run(8)).bonus,120);assert.equal(creditSong(null,run(15)).bonus,120);
  assert.equal(creditSong(w,{...run(),musicKey:key(1).replace('.0','.1')}).wallet.balance,240);
  assert.equal(creditSong(w,{...run(8,2),summary:perf(499)}).bonus,0);
});
test('previews, partial, failed and externally supplied runs cannot mint coins',()=>{
  for(const category of ['practice','assisted','preview','external']){
    assert.equal(creditSong(null,{...run(),summary:{...perf(999),category}}).bonus,0);
  }
  for(const options of [{auto:true},{guide:true},{from:1},{to:1},{hand:'left'},{loop:true},{sound:'assist'},{sound:'wait'}])
    assert.equal(creditSong(null,{...run(),options}).bonus,0);
  for(const extra of [{failed:true},{expected:1001},{changes:[{kind:'sound',value:'assist'}]}])
    assert.equal(creditSong(null,{...run(),summary:{...perf(900),...extra}}).bonus,0);
  assert.equal(creditSong(null,{...run(),origin:'custom'}).bonus,0);
});
test('coin budget is recomputed from receipts; no double debit, stale balance or charge for migrated looks',()=>{
  let w=readWallet({balance:5000,owned:[26]});assert.equal(w.balance,0);assert.equal(ownsTheme(w,26),false);
  const premium=THEMES.map(t=>t.source).filter(id=>!ownsTheme(w,id));
  assert.equal(premium.length,25);assert.equal(THEME_PRICE,600);
  for(let i=0;i<125;i++){
    w=creditSong(w,run(10,i)).wallet;
    if(i===3)assert.deepEqual(buyTheme(w,25),w);
    if(i===18)assert.equal(w.balance,2280);
  }
  assert.equal(w.balance,15000);
  for(const id of [0,34,24,-1,null,1.5,999,'25'])assert.deepEqual(buyTheme(w,id),w);
  for(const id of premium){
    w=buyTheme(w,id);assert.ok(ownsTheme(w,id));assert.deepEqual(buyTheme(w,id),w);
  }
  assert.equal(w.owned.length,25);assert.equal(w.balance,0);assert.deepEqual(readWallet(w),w);
  const old=readWallet({earned:w.earned,retained:[35,35,1000]});
  assert.ok(ownsTheme(old,35));assert.deepEqual(buyTheme(old,35),old);assert.equal(old.owned.length,0);
});
