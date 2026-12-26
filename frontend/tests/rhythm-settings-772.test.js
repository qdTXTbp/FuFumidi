import test from 'node:test';
import assert from 'node:assert/strict';
import { boardKey, settings } from '../src/core/rhythm/chart.js';
import { Session, Playback, replayFrom, validateReplay } from '../src/core/rhythm/session.js';
import { MusicClock } from '../src/core/rhythm/audio.js';
import { feel } from '../src/core/rhythm/feel.js';
import { KEY_PRESETS, validKeys, remapKeys, keyName, keyboardEvent, deviceOffsetKey } from '../src/core/rhythm/input.js';
import { performanceOptions, modifiers, modifierFlags, applyModifiers, playerInstrument } from '../src/core/rhythm/performance-options.js';

const hash='a'.repeat(64),key=hash+'.0';
const target=(at,end=at,lane=0,i=0)=>({at,end,kind:end===at?'tap':'hold',lane,pitch:60,refs:[i]});
function simulation(opts={},targets=[target(500)],lanes=6){
  const music={key,notes:targets.map(t=>({at:t.at,end:t.at+500,pitch:t.pitch,program:25,vel:90})),length:2300,bars:[]};
  const chart={mode:'fall',title:'Timing',source:'custom',version:1,targets,musicKey:key,events:[],extras:[],
    ...(lanes===6?{lanes,algorithm:2,strategy:'smart'}:{})};
  return new Session(music,chart,{level:'6',...opts},{countIn:0});
}
const press=(s,at,lane=0)=>s.input({kind:'down',token:'k:'+lane,lane,at});
const lift=(s,at,lane=0)=>s.input({kind:'up',token:'k:'+lane,at});
function replay(s){
  const saved=validateReplay(JSON.parse(JSON.stringify(replayFrom(s,hash))));
  for(const step of [7,17,2799]){
    const p=new Playback(s.music,s.chart,saved);
    for(let at=0;at<p.sim.timeLimit;at+=step)p.advance(at);
    assert.deepEqual(p.result(),s.summary());
  }
  return saved;
}

test('Changing a modifier isolates the score without altering the stock board or replay shape',()=>{
  const normal=settings({level:'6',lanes:6});
  assert.deepEqual(modifiers(normal),{});
  assert.deepEqual(modifiers({noteMode:'extreme',noMiss:'true',veil:'false'}),{});
  const originalBoard=boardKey(hash,normal);
  const variants=new Set();
  for(const noteMode of ['', 'easy','hard'])for(const noMiss of [true,false])for(const veil of [true,false]){
    applyModifiers(normal,{noteMode,noMiss,veil});
    variants.add(boardKey(hash,normal));
  }
  assert.equal(variants.size,12);
  applyModifiers(normal,{});
  assert.deepEqual(modifierFlags(normal),[]);
  assert.equal(boardKey(hash,normal),originalBoard);
  for(const lanes of [4,6]){
    const sim=simulation({},undefined,lanes);
    press(sim,500);sim.advance(sim.timeLimit);
    const result=replay(sim);
    assert.equal('failed' in sim.summary(),false);
    for(const k of ['noteMode','noMiss','veil']){
      assert.equal(k in result.options,false);
      assert.throws(()=>validateReplay({...result,options:{...result.options,[k]:'arbitrary'}}),/badReplay/);
    }
  }
});
test('4K and 6K use wall-clock timing windows at half, normal and double speed',()=>{
  for(const lanes of [4,6])for(const speed of [.5,1,2]){
    for(const [noteMode,delay,grade] of [
      ['easy',64,'perfect'],['easy',120,'good'],['easy',178,'ok'],['easy',204,'miss'],
      [null,44,'perfect'],[null,90,'good'],[null,150,'ok'],[null,152,'miss'],
      ['hard',30,'perfect'],['hard',60,'good'],['hard',100,'ok'],['hard',102,'miss']
    ]){
      const s=simulation({speed,noteMode},undefined,lanes);
      press(s,500+delay*speed);
      s.advance(s.timeLimit);
      assert.equal(s.last.grade,grade);
    }
  }
});
test('Hard notes require a timely release, including early, late, missing and corrected releases',()=>{
  for(const lanes of [4,6])for(const speed of [.5,1,2]){
    for(const [head,delta,grade] of [[0,0,'perfect'],[52,0,'good'],[0,-52,'good'],[0,100,'ok'],[0,-102,'miss'],[0,104,'miss'],[0,null,'miss']]){
      const s=simulation({noteMode:'hard',speed},[target(500,1100)],lanes);
      press(s,500+head*speed);
      assert.equal(s.stats.total,0);
      if(delta!=null)lift(s,1100+delta*speed);
      s.advance(s.timeLimit);
      assert.equal(s.last.grade,grade);
      assert.equal(s.stats.total,1);
      replay(s);
    }
  }
  const corrected=simulation({noteMode:'hard'},[target(500,1100)]);
  press(corrected,500);corrected.advance(1150);lift(corrected,1100);corrected.advance(corrected.timeLimit);
  assert.equal(corrected.last.release,0);
  assert.equal(replay(corrected).events[1].playedAt,1100);
  const normal=simulation({},[target(500,1100)]);
  press(normal,500);normal.advance(1100);
  assert.equal(normal.stats.perfect,1);
});
test('A first miss interrupts a delayed frame and cannot clear a song or grant a ranked score',()=>{
  const targets=Array.from({length:8},(_,i)=>target(300+i*250));
  const s=simulation({entry:'ranked',veil:true,noMiss:true},targets);
  for(const t of targets.slice(0,4)){press(s,t.at);lift(s,t.at+100);}
  s.advance(s.timeLimit);
  assert.equal(s.complete,true);assert.equal(s.failed,true);
  assert.equal(s.now,targets[4].at+s.window+1);
  const summary=s.summary();
  assert.equal(summary.total,5);assert.equal(summary.miss,1);
  assert.equal(summary.score,500000);
  assert.equal(summary.cleared,false);assert.equal(summary.category,'practice');
  assert.equal(press(s,targets[6].at),false);
  replay(s);
  const hold=simulation({noMiss:true,noteMode:'hard'},[target(200,850),target(1200)]);
  press(hold,200);lift(hold,290);hold.advance(2000);
  assert.equal(hold.now,290);assert.equal(hold.stats.miss,1);assert.equal(hold.failed,true);
  replay(hold);
});
test('Keyboard presets, swaps and calibration are independent per device and mode',()=>{
  assert.equal(KEY_PRESETS[6][0].map(keyName).join(''),'ASDJKL');
  assert.equal(KEY_PRESETS[6][1].map(keyName).join(''),'SDFJKL');
  assert.equal(KEY_PRESETS[6][2].map(keyName).join(''),'ZXCNM,');
  for(const n of [4,6])for(const before of KEY_PRESETS[n]){
    assert.equal(validKeys(before,n),true);
    const after=remapKeys(before,0,before[1]);
    assert.equal(validKeys(after,n),true);
    assert.equal(after[1],before[0]);assert.equal(after[0],before[1]);
    assert.equal(keyboardEvent(before[1],true,{keys:after}).lane,0);
    assert.equal(remapKeys(before,0,'Escape'),null);
    assert.equal(remapKeys(before,n,'KeyG'),null);
  }
  assert.equal(validKeys(Array(6).fill('KeyA'),6),false);
  assert.equal(keyName('ArrowUp'),'↑');
  assert.equal(deviceOffsetKey('keyboard','','',true),'keyboard|default|default');
  assert.notEqual(deviceOffsetKey('keyboard','','',true),deviceOffsetKey('keyboard','','',false));
  assert.equal(feel().speed,1.5);
  assert.equal(feel().key,.15);
  assert.equal(feel().backing,1);
  assert.equal(feel().lowLatency,true);
  assert.equal(feel({lowLatency:false}).lowLatency,false);
  assert.equal(feel({speed:.9,key:0}).speed,.9);
  assert.equal(feel({instrument:'__proto__'}).instrument,'song');
  assert.deepEqual(performanceOptions({autoSave:false}),{autoSave:false,editorSound:true,recommend:true});
});

test('Player timbre reaches owned and live notes without altering accompaniment or source notes',async()=>{
  const s=simulation({sound:'follow'},[target(0)]);
  const {music,chart}=s;
  music.notes.push({...music.notes[0],pitch:41,program:33});
  const ports=()=>({connect(){},disconnect(){}});
  const ctx={state:'running',destination:ports(),currentTime:0,createGain(){return {...ports(),gain:{}};},
    createDynamicsCompressor(){return {...ports(),threshold:{},ratio:{}};}};
  const played=[];
  const bank={async load(){return true;},close(){},flush(){},play(n,p,v,at,end,manual){played.push({n,p,manual});return {stop(){}};}};
  const clock=new MusicClock(music,chart,s.options,{context:ctx,source:async()=>true,bankFactory:()=>bank,feedback:{instrument:'flute'}});
  await clock.prepare();clock.seek(0);clock.tick(s);
  assert.deepEqual(played.map(v=>v.n.program),[73,33]);
  assert.equal(music.notes[0].program,25);
  s.change('sound','live');
  clock.hit(chart.targets[0],true,60,s,'k:KeyA');
  assert.equal(played.at(-1).n.program,73);
  assert.equal(played.at(-1).manual,true);
  const drum={drum:true,program:24};
  assert.equal(playerInstrument(drum,'strings'),drum);
  assert.equal(playerInstrument(music.notes[0],'song'),music.notes[0]);
  clock.close();
});
