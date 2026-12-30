import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSamplePattern, sampleOutputFrames, splitSample } from '../src/core/sample_pattern.js';
import { midiSamplePlan, midiSourceTime, midiVoiceRate } from '../src/core/sample_midi.js';
import { videoTimeline, videoAt } from '../src/core/sample_video.js';
import { exportSampleMovie } from '../src/core/sample_video.js';
import { renderSamplePattern, sampleWav } from '../src/core/sample_render.js';
import { parseChannelMessage, listMidiInputs, selectMidiInput } from '../src/core/midiin.js';
import { applyMidiTake, createMidiCapture, midiTakeSize } from '../src/core/midi_take750.js';
import { encodeMidi, parseMidi } from '../src/core/midi.js';

const song = {
  tpb:480,
  baseSec:t=>t <= 480 ? t/960 : .5+(t-480)/480,
  secToTick:s=>s <= .5 ? s*960 : 480+(s-.5)*480,
  tracks:[{uid:'other',notes:[]},{uid:'solo',notes:[
    {midi:35,start:0,end:10,vel:10},
    {midi:60,start:240,end:720,vel:127},
    {midi:65,start:320,end:410,muted:true},
    {midi:72,start:720,end:960,vel:64},
  ]}],
};
function pattern(midi = {},extra = {}) {
  return normalizeSamplePattern({fromMs:100,toMs:500,cuts:[200,300],
    midi:{enabled:true,uid:'solo',index:0,threshold:20,sensitivity:100,release:0,...midi},...extra},1000);
}
function near(a,b,epsilon=1e-7) { assert.ok(Math.abs(a-b)<epsilon,a+' vs '+b); }

test('MIDI sampler follows UID, threshold, mute, tempo map and note gates',()=>{
  const p = pattern({gate:50,loop:true});
  const plan = midiSamplePlan(p,song);
  assert.deepEqual(plan.ticks,[.25,1]);
  assert.deepEqual(plan.events.map(e=>[e.start,e.hold,e.speed]),[[.25,.375,1],[1,.25,2]]);
  near(plan.events[1].level,64/127);
  assert.equal(midiSamplePlan(p,{...song,tracks:[song.tracks[0]]}).reason,'missing');
  const keys = midiSamplePlan(pattern({trigger:'keys'}),song);
  assert.deepEqual(keys.events.map(e=>e.pad),[0]);
  const cycle = midiSamplePlan(pattern({trigger:'cycle'}),song);
  assert.deepEqual(cycle.events.map(e=>e.pad),[0,1]);
});

test('project sample rate preserves onset, duration and header at all four rates',()=>{
  const plan = midiSamplePlan(pattern({loop:true}),song);
  for (const sampleRate of [44100,48000,96000,192000]) {
    const length = sampleOutputFrames(plan,sampleRate);
    const preview = sampleOutputFrames(plan,sampleRate,true);
    assert.equal(length-preview,sampleRate/4);
    assert.equal(length,1.5*sampleRate);
    const mono = new Float32Array(length);
    mono[length-preview] = .75;
    const bytes = sampleWav({sampleRate,length,numberOfChannels:1,getChannelData:()=>mono});
    const header = new DataView(bytes.buffer);
    assert.equal(header.getUint32(24,true),sampleRate);
    assert.equal(header.getUint32(40,true),length*2);
    assert.equal(header.getInt16(44+2*(length-preview),true),24575);
  }
});

test('legato glide integrates source distance and stops video at the natural boundary',()=>{
  const p = pattern({glide:80});
  const second = midiSamplePlan(p,song).events[1];
  near(midiVoiceRate(second,0),1);
  near(midiVoiceRate(second,.04),Math.SQRT2);
  near(midiSourceTime(second,second.length),second.source);
  near(videoAt(second,.04,p,1),second.offset + .08*(Math.SQRT2-1)/Math.LN2);
  assert.equal(videoAt(second,second.length,p,1),null);
});

test('video returns to the first frame exactly at loop boundaries, even at 30 fps',()=>{
  for (const granular of [true,false]) {
    const p = pattern({loop:true,granular});
    const e = midiSamplePlan(p,song).events[0];
    for (const frame of [3,6,9,12,15,18,21]) near(videoAt(e,frame/30,p,1),e.offset);
    near(videoAt(e,.299,p,1),.199);
  }
});

test('overlapping voices restore an earlier held video frame and respect reverse freeze',()=>{
  const p = pattern({loop:true},{reverse:true,video:{offsetMs:200,pads:[{startMs:300,speed:2,freeze:true}]}});
  const e = midiSamplePlan(p,song).events[0];
  const f = {...e,start:.3,length:.1};
  const find = videoTimeline({events:[e,f]});
  assert.equal(find(.35),f);
  assert.equal(find(.41),e);
  assert.equal(find(.2),undefined);
  near(videoAt(e,0,p,2),videoAt(e,.32,p,2));
  assert.equal(videoAt(e,.32,p,.4),null);
  const split = splitSample(pattern({pad:2}),150);
  assert.equal(split.midi.pad,3);
});

function capture(extra = {}) {
  const rec = createMidiCapture({song,startTick:0,speed:1,offsetMs:0,mode:'overdub',quantize:'off',...extra});
  rec.begin(1000);
  return {send:(bytes,ms)=>rec.input(parseChannelMessage(bytes),1000+ms),stop:ms=>rec.stop(1000+ms)};
}

test('channel events and overlapping unisons round-trip through a real MIDI file',()=>{
  const {send,stop} = capture({offsetMs:10});
  send([0x90,60,80],-30);
  send([0x91,60,100],110);
  send([0xc1,8],115);
  send([0xd1,73],120);
  send([0xa1,60,70],130);
  send([0xe1,127,127],210);
  send([0xb1,64,127],215);
  send([0x90,60,0],260);
  send([0x81,60,0],760);
  const take = stop(800);
  assert.deepEqual(take.notes.map(n=>[n.ch,n.start,n.end]),[[0,0,240],[1,96,600]]);
  assert.equal(midiTakeSize(take),8);
  const patch = applyMidiTake({ch:1,program:3},take);
  const out = parseMidi(encodeMidi([patch]),{strict:true}).tracks[0];
  assert.deepEqual(out.ccs.map(c=>c.cv),[127,0]);
  assert.deepEqual(out.events.map(e=>[e.type,e.val ?? e.program]),
    [['program',3],['program',8],['chaintouch',73],['polytouch',70],['bend',16383]]);
});

test('CC-only replacement retains notes, non-target channels, metadata and next pedal onset',()=>{
  const {send,stop} = capture({mode:'replace',loopEnd:480});
  send([0xb1,64,127],100);
  const take = stop(200);
  const track = {ch:1,notes:[{start:0,end:500,midi:60}],events:[{type:'lyric',tick:45,text:'a'}],
    ccs:[{tick:0,ch:1,cc:64,cv:0},{tick:10,ch:2,cc:64,cv:75},{tick:480,ch:1,cc:64,cv:127}]};
  const patch = applyMidiTake(track,take);
  assert.ok(!patch.notes && !patch.events);
  assert.equal(patch.ccs[0].ch,2);
  assert.equal(patch.ccs.at(-1).cv,127);
});

test('split loop passes isolate channels and keep only the most recent replacement',()=>{
  const {send,stop} = capture({mode:'replace',loopEnd:480});
  send([0x90,64,80],100);
  send([0x92,65,80],625);
  send([0xb2,123,0],750);
  const take = stop(800);
  assert.equal(take.passes,2);
  assert.deepEqual(take.notes.map(n=>[n.ch,n.start,n.end]),[[2,120,240]]);
  assert.equal(parseChannelMessage([0xf0,1,2]),null);
  assert.equal(parseChannelMessage([0x90,1]),null);
});

function audioBuffer(numberOfChannels,length,sampleRate) {
  const data = Array.from({length:numberOfChannels},()=>new Float32Array(length));
  return {numberOfChannels,length,sampleRate,duration:length/sampleRate,getChannelData:i=>data[i]};
}

class ScheduledContext {
  constructor(channels,length,sr) {
    this.output = audioBuffer(channels,length,sr);
    this.output.sources = [];
    this.output.gains = [];
    this.destination = {};
  }
  createGain() {
    const points = [];
    this.output.gains.push(points);
    return {connect(){},gain:{
      setValueAtTime:(v,t)=>points.push([v,t]),
      linearRampToValueAtTime:(v,t)=>points.push([v,t]),
    }};
  }
  createBufferSource() {
    const source = {connect(){},playbackRate:{
      setValueAtTime:v=>{source.rate=v;},
      exponentialRampToValueAtTime:(v,t)=>{source.glide=[v,t];},
    },start:(...args)=>{source.args=args;},stop:t=>{source.end=t;}};
    this.output.sources.push(source);
    return source;
  }
  startRendering() { return Promise.resolve(this.output); }
}

test('offline scheduler uses the selected sample rate, ADSR, slice loop and glide clock',async()=>{
  const plan = midiSamplePlan(pattern({loop:true,glide:80,attack:10,decay:20,sustain:50,release:40}),song);
  for (const sr of [44100,48000,96000,192000]) {
    const result = await renderSamplePattern(audioBuffer(2,sr,sr),plan,{Offline:ScheduledContext});
    assert.equal(result.sampleRate,sr);
    near(result.duration,1.54);
    const [first,second] = result.sources;
    assert.equal(first.loop,true);
    near(first.loopStart,.1);
    near(first.loopEnd,.2);
    near(first.args[0],.25);
    near(first.end,1.04);
    assert.deepEqual(second.glide,[2,1.08]);
    assert.deepEqual(result.gains[0].map(([v])=>v),[0,1,.5,.5,0]);
    near(result.gains[0].at(-1)[1],1.04);
    const grains = await renderSamplePattern(audioBuffer(2,sr,sr),
      midiSamplePlan(pattern({granular:true}),song),{Offline:ScheduledContext});
    assert.ok(grains.sources.length>2);
    for (const grain of grains.sources) {
      const [,offset,len] = grain.args;
      assert.ok(offset>=.1 && offset+len<=.200000001);
    }
  }
});

function mockGlobal(t,name,value) {
  const old = Object.getOwnPropertyDescriptor(globalThis,name);
  Object.defineProperty(globalThis,name,{value,configurable:true});
  t.after(()=>{
    if (old) Object.defineProperty(globalThis,name,old);
    else delete globalThis[name];
  });
}

test('video fallback keeps black lead-in, writes one frame per interval, includes PCM at project rate and aborts a failed stream',async t=>{
  const controller = new AbortController();
  let painted = -1, aborted = 0, output;
  const frames = [];
  const video = new EventTarget();
  let position = 0;
  Object.assign(video,{readyState:2,duration:5,videoWidth:320,videoHeight:180});
  Object.defineProperty(video,'currentTime',{get:()=>position,set:v=>{
    position = v;
    queueMicrotask(()=>video.dispatchEvent(new Event('seeked')));
  }});
  mockGlobal(t,'VideoEncoder',undefined);
  mockGlobal(t,'OfflineAudioContext',ScheduledContext);
  mockGlobal(t,'document',{createElement:()=>({
    getContext:()=>({fillRect:()=>{painted=-1;},drawImage:v=>{painted=v.currentTime;}}),
    toBlob:done=>{frames.push(painted);done(new Blob(['f']));},
  })});
  const bridge = {
    videoExportBegin:async opts=>({ok:opts.container==='mjpeg' && opts.width===1280 && opts.height===720,id:'synthetic'}),
    videoExportWrite:async (id,bytes)=>({ok:id==='synthetic' && bytes.length===45}),
    videoExportEnd:async payload=>{output=payload;return {ok:true};},
    videoExportAbort:async ()=>{aborted++;},
  };
  const plan = midiSamplePlan(pattern({loop:true}),song);
  const job = {signal:controller.signal,bridge,video,plan,buffer:audioBuffer(2,96000,96000),
    fps:30,height:720,name:'test',progress(){}};
  await assert.rejects(exportSampleMovie({...job,height:2160}),/1080P/);
  assert.equal(frames.length,0);
  await exportSampleMovie(job);
  assert.equal(frames.length,45);
  assert.equal(frames[7],-1);
  near(frames[8],.1 + (8/30 - .25));
  near(frames[30],.1);
  assert.equal(output.duration,1.5);
  assert.equal(output.saveCopy,true);
  assert.equal(new DataView(output.audio.buffer).getUint32(24,true),96000);
  assert.equal(aborted,0);
  bridge.videoExportWrite = async ()=>({ok:false,error:'test-write-failure'});
  await assert.rejects(exportSampleMovie(job), /test-write-failure/);
  assert.equal(aborted,1);
});

test('mock MIDI access filters hardware channels, disconnected inputs and late callbacks',async t=>{
  const device = {id:'sim',name:'synthetic',state:'connected',open:async()=>{},close:async()=>{}};
  const inputs = new Map([['sim',device],['gone',{id:'gone',state:'disconnected'}]]);
  const events = [];
  mockGlobal(t,'navigator',{requestMIDIAccess:async opts=>{
    assert.equal(opts.sysex,false);
    return {inputs};
  }});
  assert.deepEqual(await listMidiInputs(),[{id:'sim',name:'synthetic'}]);
  assert.ok(await selectMidiInput('sim',{channel:2,onEvent:e=>events.push(e)}));
  const send = device.onmidimessage;
  send({data:[0x91,60,100]});
  send({data:[0xe2,0,64]});
  await selectMidiInput('');
  send({data:[0xe2,0,70]});
  assert.deepEqual(events,[{type:'bend',ch:2,val:8192}]);
});
