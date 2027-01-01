import test from 'node:test';
import assert from 'node:assert/strict';
import { effectsLayer, releasePiano } from '../src/core/viz/piano-gl.js';
import { drawWaterfall2 } from '../src/core/viz/waterfall2.js';
import { indexPerformance, performanceFrame } from '../src/core/viz/waterfall-fx.js';
import { pianoLayout, keyCentre, pickKey } from '../src/core/viz/piano.js';
import { noteColorOf } from '../src/core/viz/state/colors.js';

const song={tpb:500,baseSec:t=>t/1000,secToTick:s=>s*1000,tracks:[
  {ch:0,notes:[{midi:61,vel:112,start:1000,end:1600},{midi:61,vel:14,start:2010,end:2350}]},
  {ch:1,notes:[{midi:61,vel:95,start:1650,end:2000}]},
]};

function context(canvas={}) {
  const gradients=[];
  const calls=[];
  return new Proxy({canvas,calls,gradients,
    getTransform:()=>({a:1}),
    createLinearGradient(){const g=[];gradients.push(g);return {addColorStop:(p,c)=>g.push(c)};},
    createRadialGradient:()=>({addColorStop(){}}),
    isContextLost:()=>false,
  },{get:(target,k)=>target[k]??(()=>calls.push(k))});
}

// Only inject faults that are unsafe to trigger on a user's graphics driver.
// An inactive or lost context must never be used by the frame being composited.
function setup(t) {
  const old=globalThis.document;
  let clock=0;
  t.mock.method(performance,'now',()=>clock);
  t.after(()=>{
    releasePiano();
    if(old===undefined)delete globalThis.document;
    else globalThis.document=old;
  });
  const alive=new Set(),allocations=[],errors=[];
  const f={oom:0,compile:true,lost:false,disabled:false,broken2d:false,attempts:0,errorReads:0};
  const gl=new Proxy({
    NO_ERROR:0,FRAMEBUFFER_COMPLETE:1,RGBA16F:2,RGBA8:3,ACTIVE_UNIFORMS:4,
    get drawingBufferWidth(){return f.surface.width;},
    get drawingBufferHeight(){return f.surface.height;},
    getParameter:()=>4096,getExtension:()=>true,
    getProgramParameter:(_,key)=>key===4?0:true,
    getShaderParameter:()=>f.compile,
    isContextLost:()=>f.lost,
    texStorage2D:(_,level,format)=>allocations.push(format),
    checkFramebufferStatus(){
      if(f.oom>0){ f.oom--; errors.push(0x505,0x506); return -1; }
      return 1;
    },
    getError:()=>{f.errorReads++;return errors.shift()||0;},
  },{
    get(o,k){
      if(k in o)return o[k];
      if(k.startsWith('create'))return ()=>{const value={};alive.add(value);return value;};
      if(k.startsWith('delete'))return value=>assert.ok(alive.delete(value),k);
      return ()=>{};
    }
  });
  globalThis.document={createElement:()=>Object.assign(new EventTarget(),{
    getContext(name){
      if(name==='2d'){
        if(f.broken2d)throw Error('No backing store');
        return context(this);
      }
      f.surface=this;f.attempts++;
      return f.disabled?null:gl;
    },
  })};
  const state={},output=context();
  f.draw=(tick=1120)=>{
    output.calls.length=0;
    drawWaterfall2(output,960,540,song,tick,{state,fx:{keys3d:true,fullRange:true,grid:false}});
    return state.keyboardRenderer;
  };
  f.lose=()=>{
    f.lost=true;
    alive.clear();
    const ev=new Event('webglcontextlost',{cancelable:true});
    f.surface.dispatchEvent(ev);
    assert.ok(ev.defaultPrevented);
  };
  f.restore=()=>{f.lost=false;f.surface.dispatchEvent(new Event('webglcontextrestored'));};
  return Object.assign(f,{alive,errors,allocations,state,output,advance:ms=>{clock+=ms;}});
}

test('Incomplete HDR buffers drain driver errors and retry compact targets in the same frame',t=>{
  const f=setup(t);
  f.oom=1;
  assert.equal(f.draw(),'3d');
  assert.deepEqual(f.allocations,[2,3,3,3,3]);
  assert.equal(f.errors.length,0);
  const count=f.alive.size;
  assert.equal(f.draw(),'3d');
  assert.equal(f.alive.size,count);
  assert.equal(f.allocations.length,5);
  releasePiano();
  assert.equal(f.alive.size,0);
});

test('steady frames avoid a GPU error fence, then recheck after device recovery',t=>{
  const f=setup(t);
  assert.equal(f.draw(),'3d');
  const reads=f.errorReads;
  assert.ok(reads>0);
  for(let i=0;i<12;i++)assert.equal(f.draw(1200+i*32),'3d');
  assert.equal(f.errorReads,reads);
  f.lose(); f.restore();
  assert.equal(f.draw(2000),'3d');
  assert.ok(f.errorReads>reads);
});

test('Repeated allocation failure frees partial targets and backs off without losing key layout',t=>{
  const f=setup(t);
  f.oom=2;
  assert.equal(f.draw(),'2d');
  assert.ok(f.output.calls.includes('drawImage'));
  assert.equal(f.alive.size,0);
  const {pianoLayout:before}=f.state;
  f.advance(2900);
  assert.equal(f.draw(2080),'2d');
  assert.equal(f.attempts,1);
  f.advance(150);
  assert.equal(f.draw(1730),'3d');
  assert.deepEqual(f.state.pianoLayout,before);
  assert.equal(f.attempts,2);
});

test('Context loss, a failed restore shader and a second restore never reuse stale objects',t=>{
  const f=setup(t);
  const warning=t.mock.method(console,'warn',()=>{});
  assert.equal(f.draw(),'3d');
  const count=f.alive.size;
  f.lose();
  assert.equal(f.draw(1830),'2d');
  assert.equal(f.attempts,1);
  assert.ok(f.output.calls.includes('stroke'));
  f.compile=false;
  f.restore();
  assert.equal(f.attempts,1);
  assert.equal(f.draw(300),'2d');
  assert.equal(warning.mock.callCount(),1);
  assert.equal(f.alive.size,0);
  f.compile=true;
  f.advance(3001);
  assert.equal(f.draw(2200),'3d');
  assert.equal(f.alive.size,count);
  f.lose();f.restore();
  assert.equal(f.draw(1250),'3d');
  assert.equal(f.alive.size,count);
  releasePiano();
  assert.equal(f.alive.size,0);
  assert.equal(f.surface.width,1);
});

test('Unavailable scratch canvas or WebGL at first use can recover while playing',t=>{
  const f=setup(t);
  f.broken2d=true;
  assert.equal(f.draw(),'2d');
  assert.ok(f.output.calls.includes('stroke'));
  f.advance(3010);
  f.broken2d=false;
  f.disabled=true;
  assert.equal(f.draw(),'2d');
  f.advance(3010);
  f.disabled=false;
  assert.equal(f.draw(),'3d');
});

test('Black keys on the tilted fallback retain the same tap and slide boundaries',t=>{
  const f=setup(t);
  f.disabled=true;
  const rects=[];
  f.output.fillRect=(...a)=>rects.push(a);
  const state={};
  drawWaterfall2(f.output,960,540,null,0,{state,fx:{keys3d:true,persp:1,grid:false}});
  const {pianoLayout:layout}=state;
  const blacks=rects.filter(([,y,,h])=>y===layout.top && h===layout.blackEnd-layout.top);
  assert.equal(blacks.length,36);
  for(const [x,y,w,h] of blacks){
    const m=pickKey(layout,x+w*.5,y+h*.5);
    assert.ok([1,3,6,8,10].includes(m%12));
    assert.ok(Math.abs(keyCentre(m,layout)-x-w*.5)<1e-6);
    assert.equal(pickKey(layout,x+.001,y+h-.001),m);
    assert.equal(pickKey(layout,x+w-.001,y+h-.001),m);
    assert.notEqual(pickKey(layout,x+w*.5,y+h+.001),m);
  }
});

test('Idle cleanup drops GPU resources and only rebuilds on the next frame',t=>{
  const f=setup(t);
  let next;
  t.mock.method(globalThis,'setTimeout',(fn,ms)=>next={fn,ms});
  t.mock.method(globalThis,'clearTimeout',()=>{});
  assert.equal(f.draw(),'3d');
  f.advance(14000);
  assert.equal(f.draw(2110),'3d');
  f.advance(1000);next.fn();
  assert.ok(f.alive.size);
  assert.equal(next.ms,14000);
  f.advance(14000);next.fn();
  assert.equal(f.alive.size,0);
  assert.equal(f.attempts,1);
  assert.equal(f.draw(1100),'3d');
  assert.equal(f.attempts,2);
});

test('High DPI passes respect landscape/portrait limits, including low and medium tier',t=>{
  setup(t);
  const out={getTransform:()=>({a:3})};
  for(const [width,height,tier,w,h] of [[1280,720,2,1920,1080],[720,1280,2,1080,1920],
    [1200,1200,2,1080,1080],[1920,1080,1,1632,918],[1080,1920,0,756,1344]]){
    const {canvas}=effectsLayer(out,{width,height},tier);
    assert.deepEqual([canvas.width,canvas.height],[w,h]);
  }
});

test('A repeated column keeps velocity and track colours, without caching diagonal gradients',()=>{
  const index=indexPerformance(song,false);
  const layout=pianoLayout(960,540,418,0,52,{});
  for(const colorMode of ['duet','vel','pitch','track']){
    const ctx=context(),fx={colorMode,waterfallStyle:'ribbon'};
    performanceFrame(ctx,layout,index,song,10,.01,100,fx,{tier:2});
    const colors=index.get(61).map(n=>noteColorOf(fx,n));
    assert.deepEqual(ctx.gradients.filter(g=>g.length===5).map(g=>g[2]),colors);
  }
  const many={...song,tracks:[song.tracks[0]]};
  for(const [style,n] of [['aurora',2],['crystal',1]]){
    const ctx=context();
    performanceFrame(ctx,layout,indexPerformance(many,false),many,10,.01,100,
      {colorMode:'pitch',waterfallStyle:style},{tier:2});
    assert.equal(ctx.gradients.filter(g=>g.length===5).length,n);
  }
});
