import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { stageSong } from '../../scripts/qa783/stage-music.mjs';
import { stageTimeline } from '../src/core/viz/scenes/timeline.js';
import { createSculpture, sculptureFrame } from '../src/core/viz/scenes/sculpture.js';
import { prepareSculpture, sculpturePose, sculptureCamera, visibleSteps } from '../src/core/viz/scenes/sculpture-motion.js';

const s=stageSong(),tl=stageTimeline(s,'classic'),rows=prepareSculpture(tl);
const note=(midi,start,end=start+95,vel=84)=>({midi,start,end,vel});
const track=(notes,ch=0,program=0)=>({ch,notes,program,name:'part'+ch});
const fixture=tracks=>stageTimeline({tpb:480,tracks},'classic');
const close=(a,b)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<1e-7,a+' vs '+b);

test('exact ground contact on every attack, chords, track order and meter changes',()=>{
  const before=JSON.stringify(s.tracks);
  for(const mode of ['track','original','pitch','vel']) {
    const score=stageTimeline(s,'classic',{stageColor:mode});
    const parts=prepareSculpture(score);
    assert.equal(parts.length,7);
    assert.deepEqual(parts.flatMap(r=>r.steps.flatMap(s=>s.notes.map(n=>n.id))).sort(),score.events.map(n=>n.id).sort());
    for(const row of parts)for(const [i,tread] of row.steps.entries()){
      const a=sculpturePose(row.steps,tread.start,false,tread.beat);
      close(a.bottom,tread.height);close(a.y-a.dy,tread.height);close(a.x,tread.x);close(a.angle,0);
      assert.ok(a.x-a.dx>=tread.left&&a.x+a.dx<=tread.right);
      assert.ok(a.squash>0);
      assert.equal(a.index,i);assert.equal(a.lead,tread.lead);
      assert.ok(tread.notes.some(e=>e.color===a.lead.color&&e.start===a.lead.start));
      if(i)assert.ok(row.steps[i-1].right<tread.left);
    }
  }
  assert.equal(JSON.stringify(s.tracks),before);
});

test('swept footprint clears all intersecting steps, including high risers and rapid turns',()=>{
  const dense=fixture(Array.from({length:10},(_,n)=>track(Array.from({length:40},(_,i)=>
    note((i%3?48:85)+n,i*90+(i%5)*11+n*12,i*90+108+n*12,90+n)),n,n)));
  const states=new Set();
  for(const score of [tl,dense]) {
    const parts=prepareSculpture(score);
    for(const reduced of [false,true])for(let frame=0;frame<score.duration*480;frame++){
      const t=frame/480;
      for(const row of parts){
        const p=sculpturePose(row.steps,t,reduced,score.beatAt(t));
        if(!p)continue;
        states.add(p.mode);
        const {angle,dx,hx,hy,radius:r}=p;
        const support=(hx-r)*Math.abs(Math.sin(angle))+(hy-r)*Math.abs(Math.cos(angle))+r;
        close(p.y-support,p.bottom);
        if(p.mode==='rolling')close(p.bottom,row.steps[p.index].height);
        if(reduced){close(angle,0);close(p.squash,0);assert.notEqual(p.mode,'rebound');}
        for(const step of row.steps)if(p.x+dx>step.left&&p.x-dx<step.right)
          assert.ok(p.bottom>=step.height-1e-8,'intersecting riser at '+t);
      }
    }
  }
  assert.deepEqual([...states].sort(),['contact','flight','rebound','rolling']);
});

test('250-beat sustained tone, portrait, wide and arbitrary seeks stay framed',()=>{
  const long=fixture([track([note(40,0,480*250),note(82,480*250,480*251)])]);
  for(const score of [tl,long]){
    const parts=prepareSculpture(score);
    for(const [w,h] of [[1920,1080],[1080,1920],[800,600]]){
      for(let i=0;i<score.duration*60;i++){
        const t=i/60,cam=sculptureCamera(score,parts,t,w,h);
        for(const r of parts){
          const a=sculpturePose(r.steps,t,false,cam.beat);
          if(!a)continue;
          const [x,y]=cam.project(a.x-cam.offset,a.y,r.z);
          assert.ok(x>0&&x<w&&y>0&&y<h,'centre outside at '+t);
        }
      }
    }
  }
  const project=time=>sculptureCamera(tl,rows,time,1920,1080,{aFocus:false,aPulse:true}).project(.2,.35,.1);
  assert.deepEqual(project(1.5),project(5.4));
});

test('bounded distant LOD keeps the current landing and accents, without mutating MIDI',()=>{
  const score=fixture([track(Array.from({length:16000},(_,i)=>note(50+i%5,i,i+1,25+i%90)))]);
  const [row]=prepareSculpture(score),source=JSON.stringify(score.events);
  const t=4.25,cam=sculptureCamera(score,[row],t,1920,1080);
  const p=sculpturePose(row.steps,t,false,cam.beat);
  for(const lod of [1,2,3]){
    const visible=visibleSteps(row,cam,p,lod);
    assert.ok(visible.length<=115);
    for(const offset of [-1,0,1])assert.ok(visible.includes(row.steps[p.index+offset]));
    for(const s of row.steps)if(s.lead.accent&&Math.abs(s.x-cam.offset)<3)assert.ok(visible.includes(s));
  }
  assert.equal(JSON.stringify(score.events),source);
});

test('split vs merged seats, overlapping drums, pedal tail independent of motion and silence',()=>{
  const n=[note(54,0,475),note(58,0,476,120),note(61,0,540),note(55,1900)];
  const score=fixture([{...track(n),ccs:[{cc:64,tick:2,cv:127},{cc:64,tick:1200,cv:0}]},track(n),track(n,9)]);
  assert.equal(prepareSculpture(score,false).length,2);
  const parts=prepareSculpture(score,true);
  assert.equal(parts.length,3);
  const [chord]=parts[0].steps;
  assert.equal(chord.lead.vel,120);assert.equal(chord.notes.length,3);
  assert.ok(chord.release>chord.end);
  assert.equal(sculpturePose(parts[0].steps,1),null);
  const view=sculptureFrame(score,parts,1,900,506);
  assert.ok(view.blocks.some(b=>b.energy>.1));
  const empty=fixture([]);
  const frame=sculptureFrame(empty,[],0,400,300);
  assert.equal(frame.plinths,0);assert.equal(frame.actors.length,0);
});

test('no GL handoff leaves the original canvas untouched, reports once and releases safely',()=>{
  const renderer=createSculpture(),log=[],reasons=[];
  const host={save(){log.push('save');},restore(){log.push('restore');}};
  const paint=quality=>renderer.draw(host,tl,1.25,1000,610,{quality,fallback:'original',onFallback:e=>reasons.push(e.message)});
  for(const q of ['high','medium','medium','low']){
    const result=paint(q);assert.equal(result.backend,'original');
    assert.equal(result.reason,q==='low'?'SCULPTURE_LOW_QUALITY':'SCULPTURE_NO_WEBGL2');
  }
  assert.deepEqual(reasons,['SCULPTURE_NO_WEBGL2']);
  assert.deepEqual(log,Array(4).fill(['save','restore']).flat());
  renderer.destroy();renderer.destroy();
  assert.equal(paint('high'),undefined);
});

test('canvas fallback: three distinct finishes, transparent background, deterministic seek and resizing',async t=>{
  let napi;
  try{napi=await import('@napi-rs/canvas');}
  catch{t.skip('Optional local Canvas backend unavailable');return;}
  const renderer=createSculpture();
  function paint(sec,w,h,opts={},score=tl) {
    const cv=napi.createCanvas(w,h),ctx=cv.getContext('2d');
    ctx.fillStyle='#14376c';ctx.fillRect(0,0,w,h);
    const state=ctx.getTransform();
    const info=renderer.draw(ctx,score,sec,w,h,opts);
    assert.equal(info.backend,'canvas');assert.deepEqual(ctx.getTransform(),state);assert.equal(ctx.globalAlpha,1);
    const pixel=Array.from(ctx.getImageData(0,0,1,1).data);
    const hash=createHash('sha256').update(ctx.getImageData(0,0,w,h).data).digest('hex');
    cv.width=cv.height=1;
    return {pixel,hash};
  }
  const a=paint(5.25,720,405);
  assert.equal(new Set(['ivory','opera','obsidian'].map(style=>paint(5.25,720,405,{style}).hash)).size,3);
  assert.deepEqual(paint(1.25,405,720,{background:true}).pixel,[20,55,108,255]);
  assert.notDeepEqual(a,paint(5.25,720,405,{reducedMotion:true}));
  paint(9.2,1920,1080,{aLabels:'all',quality:'low'});
  paint(0,405,720,{background:true},fixture([]));
  assert.deepEqual(a,paint(5.25,720,405));renderer.destroy();
});
