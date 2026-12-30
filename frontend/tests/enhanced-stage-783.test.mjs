import test from 'node:test';
import assert from 'node:assert/strict';
import { stageSong } from '../../scripts/qa783/stage-music.mjs';
// JMBox constructs static glow sprites at module load, even when only the
// enhanced renderer is selected. This suite exercises its boundary, not DOM.
globalThis.document={createElement:()=>({getContext:()=>({
  createRadialGradient:()=>({addColorStop(){}}),fillRect(){},
})})};
const {prepareStoneStage,prepareLightStage,stagePrefs,trailEvents}=await import('../src/core/viz/stage.js');
delete globalThis.document;
import { stageTimeline } from '../src/core/viz/scenes/timeline.js';
import { sceneSnapshot,sceneQuality } from '../src/core/viz/scenes/settings.js';
import { enhancedStage, targetSize } from '../src/core/viz/scenes/adapter.js';

test('upstream scenes are the default, switches are independent immutable snapshots',()=>{
  assert.equal(stagePrefs({}).scenes,undefined);
  const old=sceneSnapshot({classic:{style:'opera'},court:{style:'dawn'},trail:{style:'galaxy'}});
  const snap=stagePrefs({scenes:old});
  old.trail.style='original';
  assert.equal(snap.scenes.trail.style,'galaxy');
  assert.equal(snap.scenes.classic.style,'opera');
  assert.equal(snap.scenes.court.style,'dawn');
  assert.deepEqual(sceneSnapshot({trail:{style:'opera',quality:'experimental',glow:NaN}}),sceneSnapshot(null));
});
test('all three enhancements retain timing, stable identifiers and colors across host paths',()=>{
  const s=stageSong(), original=JSON.stringify(s.tracks);
  const identities=tl=>tl.events.map(n=>[n.id,n.start,n.end,n.vel,n.color]);
  for(const stageColor of ['track','vel','pitch']){
    const base=identities(stageTimeline(s,'classic',{stageColor}));
    for(const name of ['court','trail'])assert.deepEqual(identities(stageTimeline(s,name,{stageColor:'follow',fx:{colorMode:stageColor}})),base);
  }
  for(const name of ['classic','court','trail']){
    const unique=new Set(['track','pitch','vel','original'].map(stageColor=>stageTimeline(s,name,{stageColor}).events.map(n=>n.color).join(',')));
    assert.equal(unique.size,4);
  }
  assert.equal(JSON.stringify(s.tracks),original);
});
test('camera and particles use absolute time, releasing the scene also releases fallback resources',()=>{
  const s=stageSong();
  for(const [name,style] of Object.entries({classic:'ivory',court:'sunset',trail:'crystal'})){
    const cfg=stagePrefs({aScene:name,scenes:{[name]:{style,quality:'low'}}});
    const stage=name==='trail'?prepareLightStage(s,cfg,60):prepareStoneStage(s,cfg);
    assert.equal(stage.getStats().style,style);
    assert.ok(stage.getStats().notes>0);
    stage.seek(2);stage.dispose();stage.dispose();
    assert.equal(stage.getStats().notes,0);
    stage.draw({},1,720,1280);
  }
});
test('rebuilding a scene never imports the other scene’s pedal or lane preferences',()=>{
  const song=stageSong();
  const identity=tl=>tl.events.map(n=>[n.id,n.lane,n.release]);
  for(const scene of ['classic','court']){
    assert.deepEqual(identity(stageTimeline(song,scene,{bSustain:false})),identity(stageTimeline(song,scene,{bSustain:true})));
  }
  assert.deepEqual(identity(stageTimeline(song,'trail',{aVoices:false})),identity(stageTimeline(song,'trail',{aVoices:true})));
});
test('an explicit original fallback draws the failing frame once and releases the replacement',()=>{
  let depth=0,created=0,closed=0;
  const ctx={save(){depth++;},restore(){depth--;},scale(){}};
  const frames=[],reports=[];
  const scenes=sceneSnapshot({classic:{style:'ivory',quality:'low'}});
  const stage=enhancedStage(stageSong(),'classic',{scenes,fallback:'original',
    onFallback:(_error,kind)=>reports.push(kind)},()=>{
    created++;
    return {draw(_ctx,t){assert.equal(depth,0);frames.push(t);},dispose(){closed++;}};
  });
  stage.draw(ctx,1.2,800,600);stage.draw(ctx,.9,800,600,false);
  assert.equal(stage.getStats().style,'original');
  assert.equal(scenes.classic.style,'ivory');
  stage.dispose();stage.dispose();stage.draw(ctx,2,800,600);
  assert.equal(created,1);assert.equal(closed,1);
  assert.deepEqual(frames,[1.2,.9]);assert.deepEqual(reports,['original']);
});
test('a failed export restores its transform and never falls back to a different style',()=>{
  const failure=Error('no drawing surface');
  let depth=0;
  const ctx={save(){depth++;},restore(){depth--;},scale(){throw failure;}};
  for(const [name,style] of Object.entries({classic:'ivory',court:'sunset',trail:'galaxy'})){
    const stage=enhancedStage(stageSong(),name,{scenes:{[name]:{style}},offline:true},
      ()=>assert.fail('original must not be opened during export'));
    assert.throws(()=>stage.draw(ctx,1,800,600),e=>e===failure);
    assert.equal(depth,0);assert.equal(stage.getStats().notes,0);
    stage.dispose();
  }
});
test('realtime cost windows cannot reduce export quality, repeated times do not count',()=>{
  const rt=sceneQuality('auto'), render=sceneQuality('auto',true),fixed=sceneQuality('medium');
  for(const c of [rt,render,fixed])for(let i=0;i<300;i++)c.record(0,30);
  assert.equal(rt.value,'high');
  for(const c of [rt,render,fixed])for(let i=1;i<=24;i++)c.record(i/60,30);
  assert.equal(rt.value,'low');
  assert.equal(render.value,'high');
  assert.equal(fixed.value,'medium');
  for(let i=25;i<=504;i++)rt.record(i/60,3);
  assert.equal(rt.value,'high');
  for(let i=1;i<35;i++)rt.record(128-i,80);
  assert.equal(rt.value,'high');
});
test('logical video transforms and portrait pixel budgets are honored without stretching hit geometry',()=>{
  const ctx=scale=>({getTransform:()=>({a:scale,b:0,c:0,d:scale})});
  assert.deepEqual(targetSize(ctx(1.5),1280,720),[1920,1080]);
  assert.deepEqual(targetSize(ctx(2),1080,1920),[1080,1920]);
  assert.deepEqual(targetSize(ctx(2),1400,1000),[1512,1080]);
  assert.deepEqual(targetSize(ctx(.5),1280,720),[640,360]);
});
test('balancing only changes the display copy, never note-on velocities',()=>{
  const s=stageSong(),a=trailEvents(s,{bBalance:true}).events,b=trailEvents(s,{bBalance:false}).events;
  assert.ok(a.length>0);
  assert.deepEqual(a.map(n=>[n.midiVelocity,n.velocity]),b.map(n=>[n.midiVelocity,n.velocity]));
  assert.ok(a.every(n=>n.displayVelocity>0));
});
