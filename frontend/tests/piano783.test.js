import test from 'node:test';
import assert from 'node:assert/strict';
import { WHITE_MIDI } from '../src/core/viz.js';
import { noteColorOf } from '../src/core/viz/state/colors.js';
import { applyStyle, styles } from '../src/core/viz/state/waterfall-style.js';
import { indexPerformance, firstVisible } from '../src/core/viz/waterfall-fx.js';
import { keyMotion, keyCentre, crossedKeys, pickKey, pianoLayout, pianoInput, autoQuality } from '../src/core/viz/piano.js';

const board=pianoLayout(1920,1080,875,0,52,{persp:.4});
test('all 88 projected centres map to their physical key at any angle',()=>{
  for (const persp of [0,.4,1]) {
    const view={...board,...pianoLayout(1920,1080,875,0,52,{persp})};
    for(let midi=21; midi<=108; midi++){
      const x=keyCentre(midi,view);
      assert.equal(pickKey(view,x,890),midi);
      if(WHITE_MIDI.includes(midi))assert.equal(pickKey(view,x,1060),midi);
    }
  }
  for(const [x,y] of [[2,800],[-1,900],[1920,1000],[25,1080],[NaN,980]])
    assert.equal(pickKey(board,x,y),null);
});
test('fast front-edge glissando stays on naturals, upper edge traverses all sharps',()=>{
  const p=(m,y)=>({x:keyCentre(m,board),y});
  const front=[60,62,64,65,67,69,71,72];
  assert.deepEqual(crossedKeys(board,p(60,1040),p(72,1040)),front);
  assert.deepEqual(crossedKeys(board,p(72,1040),p(60,1040)),front.reverse());
  assert.deepEqual(crossedKeys(board,p(60,925),p(72,925)),Array.from({length:13},(_,i)=>60+i));
  assert.deepEqual(crossedKeys(board,p(60,925),p(60,825)),[60,null]);
});
test('one contact owns one live voice, cancellation and capture loss cannot double release',()=>{
  const events=[];
  const keyboard=pianoInput(()=>board,m=>{events.push(m);return {handle:m,velocity:86}},h=>events.push(-h));
  const target={getBoundingClientRect:()=>({width:960,height:540,left:82,top:100})};
  const e={currentTarget:target,pointerId:3,button:0,buttons:1,clientX:82+keyCentre(60,board)/2,clientY:616,preventDefault(){}};
  keyboard.move(e);
  keyboard.down({...e,button:2});
  assert.equal(events.length,0);
  for(let i=0;i<5;i++){
    keyboard.down(e);keyboard.move(e);keyboard.stop({...e,pointerId:2});keyboard.stop(e);keyboard.stop(e);
  }
  assert.deepEqual(events,Array(5).fill([60,-60]).flat());
  keyboard.down(e);
  keyboard.move({...e,clientY:140});
  keyboard.move(e);
  keyboard.reset();
  assert.deepEqual(events.slice(10),[60,-60,60,-60]);
  assert.equal(keyboard.snapshot().gestures.length,0);
});
test('repeated events, track identity, pedal release and seek are preserved',()=>{
  const note=(start,end)=>({start,end,midi:60,vel:100});
  const song={baseSec:t=>t/1000,tracks:[
    {ch:0,notes:[note(0,4000)]},
    {ch:0,notes:[note(1000,1500),note(2000,2500)]},
    {ch:0,ccs:[{cc:64,cv:127,tick:1300},{cc:64,cv:0,tick:3200}]}
  ]};
  const a=indexPerformance(song,true).get(60);
  assert.deepEqual(a.map(n=>[n.up,n.end,n.trackIndex]),[[4,4,0],[1.5,2,1],[2.5,3.2,1]]);
  assert.equal(firstVisible(a,3.5),0);
  assert.equal(firstVisible(a,4.2),3);
  assert.equal(keyMotion(.38,.21,80,.16,.55).press,0);
  assert.ok(keyMotion(.38,.21,80,.16,.55).light>0);
  assert.ok(keyMotion(.02,.21,120).press > keyMotion(.02,.21,32).press);
  assert.deepEqual(keyMotion(3,1,70,.2),{press:0,light:0});
});
test('the five styles produce different palettes, single track splits at middle C',()=>{
  assert.equal(new Set(styles.map(s=>noteColorOf(applyStyle(s.id),{pitch:59}))).size,5);
  for(const style of styles){
    const fx=applyStyle(style.id);
    assert.equal(noteColorOf(fx,{trackIndex:0,pitch:72}),style.colors[0]);
    assert.equal(noteColorOf(fx,{trackIndex:1,pitch:50}),style.colors[1]);
    assert.equal(noteColorOf(fx,{pitch:60}),style.colors[1]);
    assert.equal(applyStyle(style.id,false).particles,false);
  }
});
test('automatic tier changes require two slow seconds or ten good seconds',()=>{
  const q=autoQuality();
  assert.equal(q(10,16,'auto'),2);
  assert.equal(q(1940,36,'auto'),2);
  assert.equal(q(2040,36,'auto'),1);
  assert.equal(q(11999,16,'auto'),1);
  assert.equal(q(12051,16,'auto'),2);
  assert.equal(q(13000,150,'low'),0);
  assert.equal(q(13040,35,'high'),2);
});

test('automatic quality responds to sustained stalls but ignores resume gaps',()=>{
  const q=autoQuality();
  assert.equal(q(100,16,'auto'),2);
  for(let t=500;t<2100;t+=400)assert.equal(q(t,400,'auto'),2);
  assert.equal(q(2100,400,'auto'),1);
  assert.equal(q(4520,2420,'auto'),1);
  assert.equal(q(6150,400,'auto'),1);
  assert.equal(q(6550,400,'auto'),0);
});

import { fixtureTrack, scenes } from '../../scripts/qa783/piano-scenes.mjs';
import { performanceFrame } from '../src/core/viz/waterfall-fx.js';
const fixture={baseSec:t=>t/1000,secToTick:s=>s*1000,tpb:500,tracks:[fixtureTrack()]};
const timeline=indexPerformance(fixture,true);
const gradient={addColorStop(){}};
const dummy=new Proxy({}, {get:(_,k)=>String(k).includes('Gradient')?()=>gradient:()=>{}});
function frame(ms,opts={}){
  return performanceFrame(dummy,board,timeline,fixture,ms,ms/1000,190,{...applyStyle('crystal'),...opts},{tier:2});
}
for (const {name,notes,start,length} of scenes) test('cinematic study / '+name,()=>{
  const current=frame(start+50);
  assert.deepEqual([...current.keys()].sort((a,b)=>a-b),notes);
  const k=current.get(notes[0]);
  assert.equal(k.press,1);
  assert.ok(k.light>0);
  if(name==='black') assert.deepEqual([current.has(60),current.has(62)],[false,false]);
  if(name==='pedal'){
    const tail=frame(start+length+200).get(62);
    assert.equal(tail.press,0);
    assert.ok(tail.light>0 && tail.light<k.light);
    assert.equal(frame(9700).size,0);
  }
  if(name==='dynamics'){
    assert.ok(k.light<frame(6250).get(62).light && frame(6250).get(62).light<frame(6950).get(62).light);
  }
  if(name==='repeat'){
    assert.equal(timeline.get(62).filter(e=>e.start>=10).length,9);
    assert.ok(frame(start+101).get(62).light>frame(start+99).get(62).light);
  }
  assert.equal(frame(12000).size,0);
  assert.deepEqual(frame(start+50,{bloom:0}),current);
});
