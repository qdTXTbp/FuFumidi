import test from 'node:test';
import assert from 'node:assert/strict';
import { createAudioSpectrum } from '../src/core/viz/audio-spectrum.js';

const modes=['bars','ring','waterfall','wave','pulse','sleeve','lyrics'];
const zeros=()=>new Float32Array(64);
function impulse(){
  // A two-channel impulse, no song or remote media. A unit impulse has
  // equal magnitude in every band. The right channel has opposite polarity.
  const left=new Float32Array(2048), right=new Float32Array(2048);
  left[113]=1; right[387]=-.75;
  const bands=zeros().fill(.75);
  return {time:2.81,left,right,bands,rms:Math.sqrt((1+.75**2)/4096),
    history:[bands,zeros(),zeros()],title:'Calibration',artist:'Test',accent:'#579aff',
    lyrics:{timed:true,lines:[{sec:1,text:'Start'},{sec:2,text:'Peak\n峰值'},{sec:3,text:''},{sec:5,text:'End'}]}};
}

// Record the actual primitives and their order, so a seek that leaves a color,
// transform or emission queue behind is observable even without a browser.
function record(renderer,frame,width=1920,height=1080){
  const calls=[], stack=[];
  const c={};
  for (const name of ['scale','rect','roundRect','clip','fillRect','moveTo','lineTo','arc','rotate','translate',
    'stroke','fill','fillText','beginPath','drawImage','createConicGradient','createLinearGradient','createRadialGradient']) {
    c[name]=(...args)=>{
      assert.ok(args.every(v=>typeof v!=='number'||Number.isFinite(v)),name+' arguments');
      if(name==='arc') assert.ok(args[2]>0);
      if(name==='drawImage' && args[0].closed) throw Error('released');
      calls.push([name,...args]);
      if (name.endsWith('Gradient')) return {addColorStop:(pos,color)=>calls.push(['stop',pos,color])};
    };
  }
  for (const p of ['font','fillStyle','strokeStyle','lineWidth','globalAlpha']) {
    let v;
    Object.defineProperty(c,p,{get:()=>v,set:x=>{
      if (p==='globalAlpha')assert.ok(x>=0&&x<=1);
      if (p==='lineWidth')assert.ok(Number.isFinite(x)&&x>0);
      v=x; calls.push([p,typeof x==='object'?'gradient':x]);
    }});
  }
  c.save=()=>stack.push(1);
  c.restore=()=>assert.equal(stack.pop(),1);
  c.measureText=str=>({width:Array.from(str).length*14});
  renderer.draw(c,frame,width,height);
  assert.equal(stack.length,0);
  return calls;
}
const draw=(mode,frame,still=false)=>record(createAudioSpectrum({mode,reducedMotion:still}),frame);
const names=(ops,kind)=>ops.filter(([op])=>op===kind);
const labels=ops=>names(ops,'fillText').map(item=>item[1]);

test('All seven native-size painters replay the same frame after seeking, resizing and resetting',()=>{
  const frame=impulse(),before=structuredClone(frame),shapes=new Set();
  for (const mode of modes) {
    const render=createAudioSpectrum({mode});
    const first=record(render,frame);
    shapes.add(JSON.stringify(first));
    for (const [w,h] of [[1080,1920],[3840,2160],[500,500],[32,18]]) {
      const other=record(render,{...frame,time:46.2},w,h);
      assert.deepEqual(other[0],['scale',Math.min(w,h)/540,Math.min(w,h)/540]);
      assert.ok(labels(other).includes(frame.title)||w<=32);
    }
    assert.deepEqual(record(render,frame),first,mode);
    render.reset();
    assert.deepEqual(record(render,frame),first,mode);
    render.dispose();
  }
  assert.equal(shapes.size,modes.length);
  assert.deepEqual(frame,before);
});

test('Silence emits no pulse, no beat ring, invented words or synthetic history',()=>{
  const quiet={time:0,bands:zeros(),rms:0,beat:0,history:[zeros().fill(.5)]};
  const pulse=draw('pulse',quiet);
  assert.equal(names(pulse,'arc').length,0);
  assert.equal(names(pulse,'stroke').length,0);
  assert.deepEqual(labels(draw('lyrics',quiet)),[]);
  const missing={time:0,bands:zeros()};
  assert.equal(names(draw('waterfall',missing),'stroke').length,1);
  assert.equal(names(draw('waterfall',{...missing,history:[zeros(),zeros(),zeros()]}),'stroke').length,3);
  assert.equal(names(draw('bars',missing),'fillRect').length,names(draw('bars',{}),'fillRect').length);
  assert.equal(names(draw('wave',missing),'lineTo').length,0);
});

test('Particles follow absolute time, explicit beat strength and the reduced motion flag',()=>{
  const frame=impulse();
  const beat={...frame,beat:.6}, later={...beat,time:frame.time+.04};
  assert.equal(names(draw('pulse',beat),'arc').length,names(draw('pulse',frame),'arc').length+1);
  assert.notDeepEqual(draw('pulse',beat),draw('pulse',later));
  for(const mode of ['pulse','ring','sleeve'])assert.deepEqual(draw(mode,frame,true),draw(mode,later,true));
});

test('The stereo scope keeps opposite-polarity one-sample peaks, including when downscaled',()=>{
  const frame=impulse();
  const render=createAudioSpectrum({mode:'wave'});
  const points=names(record(render,frame,96,54),'lineTo').slice(-2049);
  // Both events are far from the guide lines. Each one must reach its true height.
  const lane=(540-110-32)/2;
  for (const y of [110+lane*.1,110+lane*(1.5+.75*.4)]) {
    assert.ok(points.some(p=>Math.abs(p[2]-y)<.001),String(y));
  }
  assert.deepEqual(labels(draw('wave',{left:frame.left,right:frame.left})).slice(-2),['L','R']);
  assert.equal(labels(draw('wave',{right:frame.right})).at(-1),'R');
});
test('Lyrics use the given time, translate together, can wrap, and clear during a rest',()=>{
  const frame=impulse();
  const ops=draw('lyrics',frame);
  assert.ok(labels(ops).includes('峰值'));
  assert.ok(ops.some(op=>op[0]==='font'&&op[1].startsWith('600 30px')));
  assert.ok(!draw('lyrics',{...frame,time:4}).some(op=>op[0]==='font'&&op[1].startsWith('600 30px')));
  const long={...frame,lyrics:{timed:true,lines:[{sec:0,text:'A'.repeat(48)}]}};
  const rows=labels(draw('lyrics',long)).slice(-2);
  assert.equal(rows.join(''),'A'.repeat(48));
  const plain={...frame,lyrics:{timed:false,lines:[{sec:null,text:'Untimed'}]}};
  assert.deepEqual(draw('lyrics',plain),draw('lyrics',{...plain,time:938.4}));
});
test('Non-square art is center-cropped. Released bitmaps, empty viewports and invalid samples are safe',()=>{
  const frame=impulse();
  frame.cover={width:700,height:400};
  const calls=names(draw('sleeve',frame),'drawImage');
  assert.deepEqual(calls[0].slice(2,6),[150,0,400,400]);
  frame.cover.closed=true;
  frame.bands[0]=NaN;frame.right[1]=Infinity;
  for (const mode of modes) assert.ok(draw(mode,frame).length);
  assert.deepEqual(record(createAudioSpectrum(),frame,0,300),[]);
  assert.deepEqual(record(createAudioSpectrum(),null),[]);
  assert.deepEqual(draw('unknown',frame),draw('bars',frame));
});
