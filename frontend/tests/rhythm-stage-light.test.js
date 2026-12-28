import test from 'node:test';
import assert from 'node:assert/strict';
import { RHYTHM_INK as ink } from '../src/core/palette.js';
import { ribbonFill, holdBloom, impactCore, edgeLight } from '../src/core/rhythm/stage-light.js';
import { chord, centerGuide } from '../src/core/rhythm/concert-field.js';

// Exercise only paint primitives. No DOM, transport, song or game session.
function pencil(){
  const ops=[],stack=[];
  const brush={globalAlpha:.72,ops,
    save(){stack.push(this.globalAlpha);},
    restore(){this.globalAlpha=stack.pop();},
    createLinearGradient(){
      const stops=[];
      return {stops,addColorStop(t,color){
        assert.ok(t>=0&&t<=1);
        assert.match(color,/^#[0-9a-f]{6}([0-9a-f]{2})?$/i);
        stops.push([t,color]);
      }};
    },
    createRadialGradient(){return this.createLinearGradient();},
    check(){assert.equal(stack.length,0);assert.equal(this.globalAlpha,.72);}
  };
  for(const method of ['translate','rotate','scale','beginPath','moveTo','lineTo','quadraticCurveTo',
    'arc','ellipse','fill','stroke','fillRect','setLineDash']){
    brush[method]=(...args)=>ops.push([method,...args]);
  }
  return brush;
}
const alpha=entry=>parseInt(entry[1].slice(-2),16);

test('sustain gradient keeps its reflection with a HUD fade and never leaks through the veil',()=>{
  const c=pencil();
  const stops=ribbonFill(c,90,860,1000,ink.gold,false,true,.09).stops;
  const at=y=>stops.find(([t])=>Math.abs(90+770*t-y)<1e-6);
  assert.equal(alpha(at(90)),0);
  assert.ok(alpha(at(295))>0);
  assert.ok(alpha(at(685))>0);
  const hidden=stops.filter(([t])=>90+770*t>=380&&90+770*t<=600);
  assert.ok(hidden.length>=3);
  for(const entry of hidden)assert.equal(alpha(entry),0);
  const a=ribbonFill(c,550,820,1000,ink.gold,false,false).stops;
  const b=ribbonFill(c,550,820,1000,ink.gold,true,false).stops;
  assert.ok(alpha(a[0])<alpha(a[2]));
  assert.ok(alpha(a[2])<alpha(b[2]));
  assert.equal(ribbonFill(c,810,810,1000,ink.gold,true,false),ink.gold);
});

test('quiet hold uses a static ring with no sparks, animation or glow',()=>{
  const still=t=>{
    const c=pencil();holdBloom(c,10,20,15,ink.gold,t,true,1,8);c.check();return c.ops;
  };
  assert.deepEqual(still(.1),still(.9));
  assert.deepEqual(still(.5).map(v=>v[0]),['translate','beginPath','ellipse','stroke']);
  const c=pencil();holdBloom(c,10,20,15,ink.gold,.25,false,0,0);c.check();
  const arc=c.ops.find(v=>v[0]==='arc');
  assert.ok(Math.abs(arc[5]-arc[4]-Math.PI/2)<1e-6);
  assert.ok(!c.ops.some(v=>v[0]==='fillRect'));
});

test('impact core expires first and side lighting only follows a recent successful hit',()=>{
  const c=pencil(),lit={points:1};
  impactCore(c,0,0,16,ink.cyan,.8,1,8);
  edgeLight(c,1200,750,lit,-1,ink.cyan,ink.gold,1);
  edgeLight(c,1200,750,{points:0},81,ink.cyan,ink.gold,1);
  edgeLight(c,1200,750,lit,280,ink.cyan,ink.gold,1);
  edgeLight(c,1200,750,lit,81,ink.cyan,ink.gold,0);
  assert.equal(c.ops.length,0);
  edgeLight(c,1200,750,lit,81,ink.cyan,ink.gold,1);
  assert.equal(c.ops.filter(v=>v[0]==='fillRect').length,2);c.check();
});

test('the chord wire follows the judgement arc and the guide bisects the centre lanes',()=>{
  const c=pencil();
  chord(c,40,150,240,150,12,false,ink.ice,60,ink.laneA,ink.laneD);
  assert.deepEqual(c.ops.find(v=>v[0]==='quadraticCurveTo'),['quadraticCurveTo',140,210,240,150]);
  c.ops.length=0;
  centerGuide(c,{x:(i,t)=>100+(i-2.5)*40*t,y:(i,t=1)=>25+125*t,top:25,h:200},ink.ice,1);
  assert.ok(c.ops.filter(v=>v[0]==='lineTo').every(v=>v[1]===100));c.check();
});
