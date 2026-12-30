import { test } from 'node:test';
import assert from 'node:assert/strict';
import { courtRows, courtPose, createCourt } from '../src/core/viz/stone-court.js';
import { fitsVideoFrame, videoFrameSize, videoResolution, videoSceneHeight } from '../src/core/viz/video-frame.js';
import { pickVideoCodec } from '../src/core/video_codec.js';
import { measureMap } from '../src/core/measure_map.js';

function note(start,pitch=64,track=0) {
  return {start,end:start+.25,pitch,track,channel:track%16,program:0,velocity:.6};
}
const beats=t=>2*t;

test('a chord retains its longest note, count and strongest attack, without editing its source',()=>{
  const notes=[note(0),{...note(0,67),end:3,velocity:1},note(.25)];
  const copy=structuredClone(notes);
  const [{steps}]=courtRows(notes,beats,false);
  assert.equal(steps.length,2);
  assert.deepEqual([steps[0].end,steps[0].velocity,steps[0].count],[6,1,2]);
  assert.deepEqual(notes,copy);
});

test('the stage preserves all voices while fitting an ensemble into six rows',()=>{
  const notes=Array.from({length:32},(_,i)=>note(i,32+i,i));
  const rows=courtRows(notes,beats,true);
  assert.equal(rows.length,6);
  assert.equal(rows.flatMap(r=>r.steps).length,32);
  assert.equal(rows[0].steps.at(-1).pitch,63);
  assert.equal(courtRows(notes,beats,false).length,1);
});

test('only sub-frame bursts are packed, at most a quarter beat per tread',()=>{
  const input=Array.from({length:12000},(_,i)=>note(i/1200));
  const [{steps}]=courtRows(input,beats,true);
  assert.ok(steps.length>=80 && steps.length<90);
  assert.equal(steps.reduce((n,s)=>n+s.count,0),12000);
  assert.equal(courtRows([note(0),note(.03),note(.07)],beats,true)[0].steps.length,3);
});

test('markers land on the attack after tempo changes, hold and then vanish in a rest',()=>{
  const beatAt=t=>t<=1?2*t:2+(t-1)*4;
  const [{steps}]=courtRows([{...note(0),end:.9},note(1),note(4)],beatAt,true);
  const at=t=>courtPose(steps,beatAt(t),80,30);
  assert.equal(at(.6).lift,0);
  assert.ok(at(.92).lift>0);
  for(const t of [0,1,4]) {
    const p=at(t);
    assert.equal(p.lift,0);
    assert.equal(Math.abs(p.dx),0);
    assert.equal(p.alpha,1);
    assert.equal(p.note.beat,beatAt(t));
  }
  assert.equal(at(2),null);
  assert.deepEqual(at(.92),at(.92));
});

test('one stage returns the same draw commands after seeking and rotating',()=>{
  const song={tpb:480,secToTick:t=>t*960,sigMap:[{tick:1920,num:3,den:4}]};
  const court=createCourt({notes:[note(0),note(1),note(2)],title:'Study.mid',tempoMap:[{time:0,bpm:120}]},
    song,measureMap(song),{aFocus:true,aLabels:'all'});
  function draw(t,w,h) {
    const result=[];
    const ctx=new Proxy({globalAlpha:1,measureText:s=>({width:s.length*12})},{
      get(target,k) {
        if(k in target) return target[k];
        return (...args)=>{
          for (const v of args) if (typeof v==='number') assert.ok(Number.isFinite(v));
          result.push([k,...args.filter(v=>typeof v!=='object')]);
          return {addColorStop(){}};
        };
      },
    });
    court.draw(ctx,t,w,h,1,false);
    return result;
  }
  const before=draw(2,1280,720);
  assert.ok(before.some(a=>a[0]==='fillText' && a[1].includes('3⁄4')));
  draw(.2,720,1280);
  assert.deepEqual(draw(2,1280,720),before);
});

test('720p and 1080p retain even dimensions and full 16:9 picture above the subtitle strip',()=>{
  for(const w of [1280,1920]) {
    const h=w*9/16;
    const res=w+'x'+h;
    assert.deepEqual(videoFrameSize(res,'landscape'),{w,h});
    assert.deepEqual(videoFrameSize(res,'portrait'),{w:h,h:w});
    const sub=videoFrameSize(res,'subtitle');
    assert.deepEqual(sub,w===1920?{w:1728,h:1080}:{w:1280,h:800});
    assert.equal(fitsVideoFrame(sub.w,sub.h),true);
    assert.equal(videoSceneHeight(sub.w,sub.h,'subtitle'),sub.w*9/16);
    assert.equal(videoSceneHeight(h,w,'portrait'),w);
  }
  assert.deepEqual(videoFrameSize('bad','portrait'),{w:720,h:1280});
});

test('legacy oversized presets cannot allocate high-resolution output or start the codec',async()=>{
  for(const res of ['2560x1440','3840x2160','2160×3840','4K','1440p','2160p']) {
    assert.equal(videoResolution(res),'1920x1080');
    assert.deepEqual(videoFrameSize(res,'landscape'),{w:1920,h:1080});
    assert.deepEqual(videoFrameSize(res,'portrait'),{w:1080,h:1920});
    assert.deepEqual(videoFrameSize(res,'subtitle'),{w:1728,h:1080});
  }
  for (const [w,h] of [[1920,1200],[3840,2160],[2160,3840],[1922,800],[0,0],[1081,1081]]) {
    assert.equal(fitsVideoFrame(w,h),false);
    await assert.rejects(pickVideoCodec(w,h,60,8e6), /1080P/);
  }
});
