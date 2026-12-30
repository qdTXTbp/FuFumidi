import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {stageSong} from '../../scripts/qa783/stage-music.mjs';
import {stageTimeline} from '../src/core/viz/scenes/timeline.js';
import {trailGraph,linkX,trailCamera,visible} from '../src/core/viz/scenes/trail-geometry.js';
import {createTrail} from '../src/core/viz/scenes/trail.js';
import {createSky} from '../src/core/viz/scenes/trail-light.js';

const song=stageSong();
const scene=stageTimeline(song,'trail',{stageColor:'pitch'});
const close=(a,b,epsilon=1e-7)=>assert.ok(Number.isFinite(a) && Math.abs(a-b)<=epsilon,a+' vs '+b);
const note=(midi,start,end=start+70)=>({midi,start,end,vel:92});
const make=(tracks,settings={})=>stageTimeline({tpb:480,totalTicks:12000,tracks},'trail',settings);

test('real tempo and meter changes drive a reversible projection; all three modes land on their exact nodes',()=>{
  const source=JSON.stringify(scene.events);
  for(const link of ['single','double','forward']){
    const g=trailGraph(scene,{link});
    assert.equal(g.nodes.length,scene.events.length);
    assert.ok(g.links.length>150);
    for(const edge of g.links){
      const {a,b}=edge;
      assert.equal(a.next,b);assert.equal(b.prev,a);
      assert.ok(!a.e.drum && !b.e.drum && b.start>a.start);
      assert.equal(a.e.part,b.e.part);
      close(scene.secondsAtBeat(a.e.beat),a.start);
      close(scene.secondsAtBeat(b.e.beat),b.start);
      let last=a.x;
      for(let i=0;i<=32;i++){
        const x=linkX(edge,i/32);
        assert.ok(Number.isFinite(x) && (x-last)*edge.dx>=-1e-8);last=x;
      }
      if(edge.second){
        const u=edge.split,h=1e-6;
        close((linkX(edge,u+h)-linkX(edge,u))/h,(linkX(edge,u)-linkX(edge,u-h))/h,1e-4);
      }
      for(const [w,h] of [[960,540],[1080,1920],[1920,1080]]){
        const cam=trailCamera(scene,b.start,w,h);
        for(const [n,u] of [[a,0],[b,1]]){
          const x=cam.project(linkX(edge,u),edge.start+u*edge.dt);
          const block=cam.project(n.x,n.start);
          close(x.x,block.x);close(x.y,block.y);
          if(u===1)close(x.y,h*0.59);
        }
      }
    }
  }
  assert.equal(JSON.stringify(scene.events),source);
});

test('voice matching isolates same-channel tracks, splits exact unisons, retains all reattacks and ignores drums',()=>{
  const s=make([
    {ch:0,notes:[note(60,0),note(60,5),note(65,480),note(64,960)]},
    {ch:0,notes:[note(60,0),note(62,240),note(61,720)]},
    {ch:9,notes:[note(36,0),note(38,480)]},
  ]);
  const g=trailGraph(s);
  assert.equal(g.nodes.length,9);assert.equal(g.links.length,5);
  const unison=g.nodes.filter(n=>n.e.pitch===60 && n.start===0);
  assert.equal(unison.length,2);assert.notEqual(unison[0].x,unison[1].x);
  assert.ok(g.links.every(l=>l.a.e.track===l.b.e.track && !l.a.e.drum));
  assert.ok(g.links.some(l=>l.b.e.tick===5));
  const mixed=make([{ch:0,notes:[note(60,0)]},{ch:0,notes:[note(62,240)]}]);
  assert.equal(trailGraph(mixed).links.length,0);
  assert.equal(trailGraph(mixed,{byVoice:false}).links.length,1);
});

test('chord pairings retain pitch order through both arc halves; no connections cross a long rest',()=>{
  const notes=[
    ...[62,64,70,77].map(k=>note(k,0)),...[57,59,69,78].map(k=>note(k,480)),
    ...[60,61,63].map(k=>note(k,960)),note(60,7000),
  ];
  const s=make([{ch:0,notes}]);
  for(const mode of ['single','double','forward']){
    const {links}=trailGraph(s,{link:mode});
    const chord=links.filter(l=>l.start===0);
    assert.equal(chord.length,4);assert.ok(links.every(l=>l.b.e.tick<7000));
    for(let i=0;i<=60;i++){
      const x=chord.map(l=>linkX(l,i/60));
      assert.ok(x.every((v,k)=>!k || v>x[k-1]));
    }
  }
});

test('CC64 extends a hold until its own retrigger; independent attacks do not truncate a different track',()=>{
  const notes=[note(60,0),note(60,480),note(64,960)];
  const tracks=[
    {ch:0,notes,ccs:[{cc:64,tick:30,cv:127},{cc:64,tick:2000,cv:0}]},
    {ch:0,notes:[note(60,200)]},
  ];
  const s=make(tracks),g=trailGraph(s);
  close(s.events[0].release,0.5);
  close(s.events[1].release,2000/960);
  assert.equal(g.sustained(1.5,100).length,3);
  assert.equal(g.sustained(2.5,100).length,0);
  assert.equal(g.sustained(1.5,2).length,2);
  const noPedal=make(tracks,{bSustain:false});
  close(noPedal.events[0].release,noPedal.events[0].end);
  const bass=trailGraph(scene,{link:'forward'}).links.find(l=>l.a.e.pitch===38 && l.start===0.25);
  assert.ok(bass && bass.b.e.pitch===45);
});

// Trace drawing commands without requiring a desktop. Pixel/MP4 QA is separate.
function recorder(){
  const commands=[],stack=[],gradients=[];
  const target={globalAlpha:0.7,globalCompositeOperation:'xor'};
  const push=(name,...args)=>{
    for(const x of args)if(typeof x==='number')assert.ok(Number.isFinite(x),name);
    commands.push([name,...args]);
  };
  const ctx=new Proxy(target,{
    get(obj,k){
      if(k in obj)return obj[k];
      if(k==='save')return ()=>{stack.push({...obj});};
      if(k==='restore')return ()=>{assert.ok(stack.length);for(const key of Object.keys(obj))delete obj[key];Object.assign(obj,stack.pop());};
      if(k==='createLinearGradient'||k==='createRadialGradient')return (...args)=>{
        push(k,...args);
        const id=gradients.length;gradients.push(id);
        return {id,addColorStop:(p,v)=>push('stop',id,p,v)};
      };
      return (...args)=>push(k,...args);
    },
    set(obj,k,v){push(k,v);obj[k]=v;return true;},
  });
  return {ctx,commands,digest(){
    assert.equal(stack.length,0);assert.equal(ctx.globalAlpha,0.7);
    assert.equal(ctx.globalCompositeOperation,'xor');
    return createHash('sha256').update(JSON.stringify(commands)).digest('hex');
  }};
}

test('a lost trail background is rebuilt even at the same size and disposed buffers stay released',t=>{
  const old=globalThis.OffscreenCanvas,seen=[];
  t.after(()=>{
    if(old===undefined)delete globalThis.OffscreenCanvas;
    else globalThis.OffscreenCanvas=old;
  });
  globalThis.OffscreenCanvas=class {
    constructor(w,h){
      this.width=w;this.height=h;this.lost=false;
      this.ctx=recorder().ctx;
      this.ctx.isContextLost=()=>this.lost;
    }
    getContext(){return this.ctx;}
  };
  const sky=createSky();
  const draw=()=>sky.draw({drawImage:cv=>seen.push(cv)},800,480,'aurora','low',true);
  draw();draw();
  assert.equal(seen[0],seen[1]);
  seen[0].lost=true;
  draw();
  assert.notEqual(seen[0],seen[2]);
  assert.deepEqual([seen[0].width,seen[0].height],[1,1]);
  assert.deepEqual([seen[2].width,seen[2].height],[800,480]);
  sky.dispose();sky.dispose();
  assert.deepEqual([seen[2].width,seen[2].height],[1,1]);
});

test('random access, pause, reduced motion, quality changes, styles, host background and disposal',()=>{
  const r=createTrail();
  function sample(t,opts={}){
    const out=recorder();
    r.draw(out.ctx,scene,t,1080,1920,{background:true,...opts});
    assert.ok(out.commands.length);
    assert.ok(!out.commands.some(c=>c[0]==='fillRect' && c[3]===1080 && c[4]===1920));
    return out.digest();
  }
  const first=sample(9.2);
  assert.equal(sample(9.2),first);
  const variants=['galaxy','crystal'].map(style=>sample(9.2,{style}));
  assert.equal(new Set([first,...variants]).size,3);
  assert.notEqual(sample(9.2,{link:'single'}),first);
  assert.notEqual(sample(9.2,{reducedMotion:true,quality:'low',particles:0,glow:0}),first);
  for(const t of [1.25,5.25,13.5,0.05])sample(t,{link:'forward'});
  assert.equal(sample(9.2),first);
  const out=recorder();
  r.dispose();r.dispose();r.draw(out.ctx,scene,9.2,1080,1920);
  assert.equal(out.commands.length,0);
});

test('sparse intro and final silence are stable, high-density LOD stays bounded and supports blank timelines',()=>{
  const blank=make([]);
  const out=recorder(),r=createTrail();
  r.draw(out.ctx,blank,0,100,100,{background:true});
  out.digest();
  const nodes=Array.from({length:20000},(_,i)=>({e:{v:(i%120)/127,accent:i%100===0},start:i/2000}));
  assert.equal(visible(nodes,0,10,240).length,240);
  const large=stageTimeline(stageSong(8),'trail');
  const edges=trailGraph(large,{link:'forward'});
  assert.equal(edges.nodes.length,scene.events.length*8);
  assert.ok(edges.sustained(65,5).length<=5);
  r.dispose();
});
