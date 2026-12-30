import assert from 'node:assert/strict';
import test from 'node:test';
import {DOT_FRAME,dotFrame} from '../src/core/dot-motion.js';
import {dotSeat,makeDotActor} from '../src/core/rhythm/dot-actor.js';
import {performanceAt,showLayout} from '../src/core/rhythm/show-clock.js';
import {showInk} from '../src/core/rhythm/show-field.js';
import {preset} from '../src/core/rhythm/theme.js';

const eps=1e-6;
test('the entire theatre actor and light cone stay outside the first lane across window sizes',()=>{
  let visible=0;
  for(const [w,h] of [[715,525],[920,720],[1030,710],[1280,720],[1440,900],[1920,1080]]){
    for(const projection of ['flat','arc','depth'])for(const width of [.62,.75,.8,.95,1]){
      const field=showLayout(w,h,{production:'theatre',projection,width});
      const seat=dotSeat(w,h,field.width),margin=(w-field.width)/2;
      if(!seat){assert.ok(margin<54);continue;}
      visible++;
      const size=Math.round(seat.height*DOT_FRAME.width/DOT_FRAME.height);
      const left=Math.round(seat.x-size/2);
      const right=Math.max(left+size,seat.x+seat.height*.308*1.47);
      assert.ok(left>=0&&seat.x-seat.height*.308*1.46>=-eps);
      assert.ok(right<=margin+eps,w+' x '+h+' '+projection+' '+width+': '+right+' > '+margin);
    }
  }
  assert.ok(visible>=45);
});

// Record only drawing commands. No pixels, atlas data or live audio are captured.
test('theatre pedestal and sprite use the same clock for emphasis, rests, reduced motion and bows',()=>{
  const previous=Object.getOwnPropertyDescriptor(globalThis,'Image');
  const {width:sw,height:sh,rows,cols}=DOT_FRAME;
  globalThis.Image=class {complete=true;naturalWidth=cols*sw;naturalHeight=rows*sh;};
  let paint;
  try{paint=makeDotActor();}finally{
    if(previous)Object.defineProperty(globalThis,'Image',previous);
    else delete globalThis.Image;
  }
  const notes=[0,1,2,3].map(track=>({track,at:2000,end:2700,vel:127}));
  notes.push({track:0,at:7200,end:7500,vel:90});
  const bars=Array.from({length:4},(_,i)=>({i,at:i*2000,end:(i+1)*2000,beat:500,num:4,den:4}));
  const show={actor:'idle'},sim={now:2000,start:0,end:8000,options:{speed:1},
    next:{at:2100},music:{notes,bars,length:8000},stats:{combo:0},show};
  const theme=preset(),stage=showInk(theme,{production:'theatre'});
  function frame(at,quiet=false){
    const visual=performanceAt(sim,at,quiet);
    const sprites=[],lights=[],gradient=()=>({addColorStop(){}});
    const c={
      save(){},restore(){},translate(){},scale(){},beginPath(){},closePath(){},
      ellipse(){},arc(){},moveTo(){},lineTo(){},stroke(){},fillRect(){},
      createLinearGradient:gradient,createRadialGradient:gradient,
      fill(){lights.push(this.globalAlpha);},
      drawImage(_image,col,row,_sw,_sh,x,y,w,h){sprites.push({col:col/sw,row:row/sh,x,y,w,h});}
    };
    paint(c,sim,1440,900,1144,quiet,theme,{...stage,visual},at,show);
    assert.equal(sprites.length,1);
    const [{row,col,x,y,w,h}]=sprites;
    return {row,col,x,y,w,h,cone:lights[0],section:visual.section};
  }
  const strike=frame(2000),weak=frame(2250),rest=frame(4600),last=frame(8000);
  assert.equal(strike.row,dotFrame('conduct').row);
  assert.equal(weak.row,strike.row);assert.notEqual(weak.col,strike.col);
  assert.ok(strike.cone>weak.cone&&weak.cone===rest.cone);
  assert.equal(rest.section,'rest');assert.equal(rest.row,dotFrame('waiting').row);
  assert.equal(last.section,'coda');assert.equal(last.row,dotFrame('bow').row);
  assert.equal(last.col,dotFrame('bow',885).col);
  assert.deepEqual(frame(2000),strike);
  for(const pose of [weak,rest,last])for(const k of ['x','y','w','h'])assert.equal(pose[k],strike[k]);
  const still=frame(2000,true);
  assert.equal(still.row,dotFrame('idle').row);assert.equal(still.cone,rest.cone);
  assert.equal(sim.now,2000);assert.equal(sim.stats.combo,0);
});
