import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { stageSong, cues } from '../../scripts/qa783/stage-music.mjs';
import { stageTimeline } from '../src/core/viz/scenes/timeline.js';
import { createCourt, courtLayout } from '../src/core/viz/scenes/court.js';
import { placement, performers, pose, visibility } from '../src/core/viz/scenes/court-gems.js';
import { daylight, palette } from '../src/core/viz/scenes/court-palette.js';

const song=stageSong(), timeline=stageTimeline(song,'court',{stageColor:'original'});
const close=(a,b,eps=1e-6)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<eps,a+' vs '+b);
const note=(midi,start,end=start+80,vel=85)=>({midi,start,end,vel});
function make(notes,opts={}) {
  return stageTimeline({tpb:480,totalTicks:12000,tracks:[{ch:0,notes,...opts}]},'court');
}

test('all attacks land on their own tread, including simultaneous notes and meter changes',()=>{
  const before=JSON.stringify(timeline.events);
  const rows=performers(timeline);
  assert.equal(rows.length,6);
  assert.equal(rows.flatMap(r=>r.steps).reduce((n,s)=>n+s.count,0),timeline.events.length);
  for(const W of [506.25,1600,2100])for(const e of timeline.events) {
    const {lanes,unit,project,beat}=courtLayout(timeline,rows,e.start,W);
    const {gem,z,amp,shift}=lanes.find(a=>a.row.index===e.lane);
    close(beat,e.beat);close(amp,1);
    close(gem.s.start,e.start);close(gem.alpha,1);close(gem.lift,0);close(gem.angle,0);
    const {left,right,top}=placement(gem.s,beat,unit*2.82,unit);
    assert.ok(gem.x-shift>=left&&gem.x-shift<=right);
    close(gem.y,top);
    const [x,y]=project(gem.x,gem.y,z);
    assert.ok(x>0&&x<W&&y>0&&y<900);
    close(project.intersect(project(gem.x,0,z)[0],z),gem.x);
  }
  assert.equal(JSON.stringify(timeline.events),before);
});

test('adjacent foreground leaps keep the back-row gem visible across a 960-frame cycle',()=>{
  const rows=performers(timeline);
  for(const W of [506.25,1600])for(let i=0;i<960;i++){
    const {project,unit,lanes}=courtLayout(timeline,rows,i/60,W);
    let previous=null;
    for(const {gem,z} of lanes){
      if(!gem||gem.alpha<.48)continue;
      const r=unit*(.87+.24*gem.power)*.5;
      const [x,y]=project(gem.x,gem.y+gem.lift+r*(1-.18*gem.contact),z+r);
      if(previous)assert.ok(Math.hypot(x-previous.x,y-previous.y)>previous.r+r,
        'overlap at frame '+i+' and width '+W);
      previous={x,y,r};
    }
  }
});

test('dense reattacks, chord strength, independent CC64 decay, rests and reduced motion',()=>{
  const t=make([note(61,0),note(64,0,130,116),note(61,5),note(62,485),note(62,1920)],
    {ccs:[{cc:64,tick:2,cv:127},{cc:64,tick:920,cv:0}]});
  const [{steps}]=performers(t);
  assert.equal(steps.length,4);assert.equal(steps[0].count,2);
  close(steps[0].v,116/127);close(steps[0].release,920/960);
  const key=(tick,reduced=false)=>pose(steps,tick/960,tick/480,110,40,reduced);
  close(key(5).s.start,5/960);close(key(5).contact,85/127);
  assert.ok(key(429).lift>0);
  assert.equal(key(1300),null);
  assert.ok(key(1860).lift>0);close(key(1920).lift,0);
  assert.equal(key(1860,true),null);close(key(1920,true).angle,0);
  assert.equal(visibility(steps,12),0);
  assert.equal(visibility(steps,0),1);
});

test('daylight moves continuously through four distinct looks, with a fixed override and no camera drift on reduced motion',()=>{
  const keys=['dawn','day','sunset','night'];
  const rows=performers(timeline);
  for(const [i,t] of cues.entries()){
    close(daylight(timeline,t,keys[i]),i);
    assert.equal(Math.round(daylight(timeline,t,'auto')),i);
    assert.equal(daylight(timeline,t,'auto',true),1);
  }
  assert.equal(new Set(keys.map((_,i)=>palette(i).blue)).size,4);
  let prior=0;
  for(let j=0;j<=960;j++){
    const a=daylight(timeline,j/60,'auto');
    assert.ok(a>=prior&&a-prior<.02);
    prior=a;
  }
  const frame=t=>courtLayout(timeline,rows,t,1600,true);
  assert.deepEqual(frame(1).project(50,20,60),frame(9).project(50,20,60));
});

test('colour modes, long sustains, reverse seeks and source replacement are non-destructive',()=>{
  const first=JSON.stringify(song.tracks);
  for(const mode of ['track','pitch','vel','original']){
    const tl=stageTimeline(song,'court',{stageColor:mode});
    for(const {steps,index} of performers(tl)){
      const lane=tl.lanes[index];
      for(const s of steps){
        const group=lane.events.filter(e=>e.beat===s.beat);
        assert.ok(group.some(e=>s.color===e.color&&e.v===s.v));
        assert.ok(s.colors.every(c=>group.some(e=>e.color===c)));
      }
    }
  }
  assert.equal(JSON.stringify(song.tracks),first);
  const tl=make([note(60,0,12000)]);
  const rows=performers(tl);
  for(const sec of [9,4,.01,11,4]){
    const a=courtLayout(tl,rows,sec,1600).lanes[0].gem;
    close(a.x,0);close(a.lift,0);
  }
});

test('native raster: high DPI, portrait, custom background, identical seek/resize frames and disposal',async t=>{
  let napi;
  try{napi=await import('@napi-rs/canvas');}
  catch{t.skip('Optional local Canvas backend unavailable');return;}
  const scene=createCourt();
  function frame(sec,w,h,opts={},tl=timeline){
    const cv=napi.createCanvas(w,h),ctx=cv.getContext('2d');
    ctx.fillStyle='#4e0129';ctx.fillRect(0,0,w,h);
    const state=ctx.getTransform();
    scene.draw(ctx,tl,sec,w,h,opts);
    assert.equal(ctx.globalAlpha,1);assert.deepEqual(ctx.getTransform(),state);
    const pixel=ctx.getImageData(1,1,1,1).data;
    const hash=createHash('sha256').update(ctx.getImageData(0,0,w,h).data).digest('hex');
    cv.width=cv.height=1;
    return {hash,pixel:[...pixel]};
  }
  const a=frame(9.2,848,477);
  assert.notEqual(a.hash,frame(9.2,848,477,{quality:'low'}).hash);
  assert.notEqual(a.hash,frame(9.2,848,477,{reducedMotion:true}).hash);
  assert.deepEqual(frame(1.25,270,480,{background:true}).pixel,[78,1,41,255]);
  assert.notDeepEqual(frame(1.25,270,480).pixel,[78,1,41,255]);
  frame(13.5,1920,1080,{timeOfDay:'night'});
  frame(4,640,360,{},make([]));
  frame(4300,640,360,{},make([note(60,0,8700000)]));
  assert.deepEqual(a,frame(9.2,848,477));
  scene.dispose();scene.dispose();
  assert.deepEqual(a,frame(9.2,848,477));
  scene.dispose();
});
