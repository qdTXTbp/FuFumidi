import test from 'node:test';
import assert from 'node:assert/strict';
import {mapRecording,alignmentKey} from '../src/core/rhythm/recording-map.js';
import {beatNumber,beatTime} from '../src/core/rhythm/score.js';
import {MusicClock} from '../src/core/rhythm/audio.js';
import {autoChart} from '../src/core/rhythm/chart.js';
import {visualTime} from '../src/core/rhythm/stage-art.js';
import {Recording} from '../src/core/rhythm/recording.js';
import {errorText} from '../src/core/rhythm/labels.js';

const record=(options={})=>({
  status:'confirmed',audioId:'a',midiId:'m',audioVersion:'a-fp',midiVersion:'m-fp',
  audioDuration:6,midiDuration:4,purposes:['rhythm'],offsetSec:.25,anchors:[],...options
});
function source(){
  return {key:'m.0',sequence:0,fingerprint:'m',length:4000,bpm:120,
    bars:[{i:0,at:0,end:3000,num:4,den:4,beat:500,ramp:[{unit:0,at:0},{unit:2,at:1000},{unit:4,at:3000}]},
      {i:1,at:3000,end:4000,num:2,den:4,beat:500}],
    timing:{division:480},controls:[{ch:0,kind:'cc',cc:64,val:127,at:100},{ch:0,kind:'cc',cc:64,val:0,at:2000}],
    notes:[0,500,1000,1500,2000,2500,3000,3500].map((at,i)=>({at,end:at+500,track:i<3?0:1,vel:80,pitch:66})),
    stems:[{track:0,weight:5,size:3},{track:1,weight:2,size:5}],lead:0};
}

test('confirmed recording and track version define the local key without changing source MIDI',async()=>{
  const sourceScore=source(), snapshot=structuredClone(sourceScore);
  const mapped=await mapRecording(sourceScore,record());
  assert.deepEqual(sourceScore,snapshot);
  assert.equal(mapped.length,6000);
  assert.equal(mapped.notes[0].at,250);
  assert.equal(mapped.controls[1].at,2250);
  assert.equal(mapped.bars[0].at,250);
  assert.match(mapped.key,/^[0-9a-f]{64}\.0$/);
  assert.equal(mapped.key,(await mapRecording(sourceScore,record({version:2,purposes:['viz','rhythm']}))).key);
  assert.notEqual(mapped.key,(await mapRecording(sourceScore,record({audioVersion:'other'}))).key);
  assert.notEqual(mapped.key,(await mapRecording(sourceScore,record({offsetSec:.5}))).key);
  assert.equal(await mapRecording(sourceScore,null),sourceScore);
  assert.throws(()=>alignmentKey(record({purposes:['viz']})),/linkChanged/);
  for(const patch of [{purposes:'rhythm'},{anchors:null},{anchors:[null]},{offsetSec:NaN}])
    assert.throws(()=>alignmentKey(record(patch)),/linkChanged/);
  await assert.rejects(mapRecording(sourceScore,record({anchors:[{midiSec:1,audioSec:2},{midiSec:0,audioSec:3}]})),/linkChanged/);
});

test('tempo breakpoints and alignment anchors within one bar compose exactly, even on a long recording',async()=>{
  const anchors=[{midiSec:0,audioSec:0},{midiSec:.5,audioSec:1},{midiSec:2,audioSec:2},{midiSec:3,audioSec:4}];
  const m=await mapRecording(source(),record({anchors,offsetSec:.125}));
  const b=m.bars[0];
  assert.deepEqual(m.notes.map(n=>n.at),[125,1125,1458,1792,2125,3125,4125,4625]);
  assert.deepEqual([0,1,2,3,4].map(u=>beatTime(b,u)),[125,1125,1458,2125,4125]);
  assert.ok(Math.abs(beatNumber(b,3125)-3.5)<1e-6);
  const veryLong=source();
  veryLong.notes.push({at:7200000,end:7201000,track:1});
  const end=await mapRecording(veryLong,record({audioDuration:7250,midiDuration:7202,offsetSec:0,
    anchors:[{midiSec:0,audioSec:.4},{midiSec:7200,audioSec:7214.8}]}));
  assert.equal(end.notes.at(-1).at,7214800);
});

test('negative shift skips cropped attacks, preserves pedal state and reindexes bars and stems',async()=>{
  const m=await mapRecording(source(),record({offsetSec:-1.5,audioDuration:1.21}));
  assert.deepEqual(m.notes.map(n=>n.at),[0,500,1000]);
  assert.equal(m.notes.at(-1).end,1210);
  assert.deepEqual(m.controls.map(c=>[c.at,c.val]),[[0,127],[500,0]]);
  assert.equal(m.lead,1);assert.equal(m.stems.length,1);assert.equal(m.stems[0].size,3);
  const tail=await mapRecording(source(),record({offsetSec:-3.1}));
  assert.equal(tail.bars[0].i,0);assert.ok(Math.abs(tail.bars[0].at+100)<1e-8);
  await assert.rejects(mapRecording(source(),record({offsetSec:10})),/linkChanged/);
});
function setup({fallback=false, duration=6}={}) {
  const calls=[],port=()=>({connect(){},disconnect(){}});
  const el={duration,currentTime:0,paused:true,seeking:false,
    async play(){this.paused=false;calls.push('play');},pause(){this.paused=true;},
    set src(url){queueMicrotask(()=>{if(fallback&&url==='first')this.onerror();else this.oncanplay();});},
    removeAttribute(){},load(){}};
  const context={currentTime:0,destination:port(),state:'running',
    createMediaElementSource:()=>port(),createGain:()=>({...port(),gain:{}}),
    createDynamicsCompressor:()=>({...port(),threshold:{},ratio:{}})};
  const bridge={async open(id,force,slot){calls.push([id,force,slot]);return {url:force?'second':'first',decoded:force};},
    async close(url){calls.push('close '+url);},async cancel(){calls.push('cancel');}};
  return {context,el,calls,recordingOptions:{bridge,media:()=>el}};
}
test('the game clock follows media during stalls and seek, with independent pre-roll and a finite judgement tail',async()=>{
  const {context,el,calls,recordingOptions}=setup({fallback:true});
  const clock=new MusicClock({...source(),recording:record()},{targets:[],extras:[]},{volume:.5,speed:1.25},
    {context,recordingOptions,source:()=>{calls.push('synth');}});
  await clock.prepare();
  assert.deepEqual(calls,[['a',false,'rhythm'],'close first',['a',true,'rhythm']]);
  assert.equal(clock.bank,null);
  clock.seek(-1000,0);context.currentTime=.4;
  assert.equal(clock.position,-500);assert.ok(el.paused);
  context.currentTime=.8;assert.equal(clock.position,0);assert.equal(el.paused,false);
  el.currentTime=2.2;context.currentTime=5;
  assert.equal(clock.position,2200);context.currentTime=9;assert.equal(clock.position,2200);
  assert.equal(el.playbackRate,1.25);
  clock.freeze();assert.equal(el.paused,true);el.currentTime=2.3;assert.equal(clock.position,2200);
  clock.resume();assert.equal(el.currentTime,2.2);assert.equal(el.paused,false);
  clock.seek(3400);el.seeking=true;el.currentTime=1;assert.equal(clock.position,3400);
  el.seeking=false;el.currentTime=3.4;assert.equal(clock.audibleAt(),3400);
  clock.voice({pitch:70},3400);assert.equal(clock.live.length,0);
  el.ended=true;assert.equal(clock.position,6000);context.currentTime+=.5;assert.equal(clock.position,6625);
  clock.close();assert.equal(calls.at(-1),'close second');assert.ok(el.paused);
});
test('linked backing obeys independent gain including mute without preparing a MIDI synth',async()=>{
  for(const backing of [0,.25,1]){
    const {context,calls,recordingOptions}=setup();
    const player=new MusicClock({...source(),recording:record()},{targets:[],extras:[]},{volume:.67,speed:1},
      {context,recordingOptions,feedback:{backing,key:.11,hit:.32},source:()=>{calls.push('synth');}});
    await player.prepare();
    assert.equal(player.master.gain.value,.67);assert.equal(player.backing.gain.gain.value,.85*backing);
    assert.equal(player.feel.key,.11);assert.equal(player.feel.hit,.32);
    player.voice({pitch:64},0);assert.equal(player.live.length,0);
    assert.ok(!calls.includes('synth'));
    player.close();assert.equal(calls.at(-1),'close first');
  }
});

test('resume and seek in the judgement tail never restart a finished recording, including at a fractional speed',async()=>{
  const {context,el,calls,recordingOptions}=setup();
  const clock=new MusicClock({...source(),recording:record()},{targets:[],extras:[]},{volume:.5,speed:1.25},
    {context,recordingOptions});
  try{
    await clock.prepare();clock.seek(5900);
    el.ended=true;el.currentTime=el.duration;
    assert.equal(clock.position,6000);context.currentTime+=.25;
    clock.freeze();assert.equal(clock.position,6312.5);assert.ok(el.paused);
    context.currentTime+=4;clock.resume();context.currentTime+=.125;
    assert.equal(clock.position,6468.75);assert.ok(el.paused);
    clock.seek(6000);context.currentTime+=.25;
    assert.equal(clock.position,6312.5);assert.ok(el.paused);
    assert.equal(calls.filter(call=>call==='play').length,1);
    clock.seek(2400);el.seeking=true;
    assert.equal(clock.position,2400);
    el.ended=false;el.seeking=false;
    assert.equal(clock.position,2400);assert.equal(calls.filter(call=>call==='play').length,2);
  }finally{clock.close();}
});

test('linked playback stops on true output loss without reusing calibration; stale probes and disposal cannot stop a new device',async()=>{
  for(const reason of ['removed','reset','closed']){
    const {context,el,recordingOptions,calls}=setup();
    const devices=new EventTarget(),ctx=Object.assign(new EventTarget(),context,{sinkId:'',async setSinkId(id){this.sinkId=id;}});
    const clock=new MusicClock({...source(),recording:record()},{targets:[],extras:[]},{volume:.5,speed:1,offset:32},
      {context:ctx,devices,output:'headset',recordingOptions});
    try{
      await clock.prepare();clock.seek(1500);
      const stale=Promise.withResolvers();
      devices.enumerateDevices=()=>stale.promise;
      devices.dispatchEvent(new Event('devicechange'));
      devices.enumerateDevices=async()=>[{kind:'audiooutput',deviceId:'headset'}];
      devices.dispatchEvent(new Event('devicechange'));
      stale.resolve([]);await new Promise(setImmediate);
      assert.equal(clock.outputIssue,null);assert.equal(el.paused,false);
      if(reason==='removed'){
        devices.enumerateDevices=async()=>[];
        devices.dispatchEvent(new Event('devicechange'));
      }else if(reason==='reset'){
        ctx.sinkId='';ctx.dispatchEvent(new Event('sinkchange'));
      }else {
        const late=Promise.withResolvers();devices.enumerateDevices=()=>late.promise;
        devices.dispatchEvent(new Event('devicechange'));
        clock.close();late.resolve([]);
        await new Promise(setImmediate);
        assert.equal(clock.outputIssue,null);
        continue;
      }
      await new Promise(setImmediate);
      assert.equal(clock.outputIssue?.message,'noDevice');assert.ok(el.paused);
      clock.resume();clock.seek(0);ctx.currentTime+=1;
      assert.equal(clock.position,1500);
      assert.equal(calls.filter(x=>x==='play').length,1);
    }finally{clock.close();}
    assert.equal(calls.filter(x=>x==='close first').length,1);
  }
});
test('a changed file cannot silently play another take, including during cancellation',async()=>{
  const {context,calls,recordingOptions}=setup({duration:16});
  const changed=new Recording(record(),context,null,recordingOptions);
  await assert.rejects(changed.prepare(),/linkChanged/);
  assert.equal(calls.at(-1),'close first');
  let finish;
  recordingOptions.bridge.open=()=>new Promise(resolve=>{finish=resolve;});
  const canceled=new Recording(record(),context,null,recordingOptions);
  const running=canceled.prepare();canceled.close();finish({url:'late'});
  await assert.rejects(running,/canceled/);
  assert.deepEqual(calls.slice(-2),['cancel','close late']);
});
test('the rhythm preview distinguishes long seeks and cache pressure from missing files',async()=>{
  for(const [error,pattern] of [['AUDIO_LONG',/FLAC.*分段/],['AUDIO_CACHE',/缓存.*磁盘/],
    ['AUDIO_SPACE',/缓存.*磁盘/],['ENOSPC',/缓存.*磁盘/],['ENOENT',/重新定位/]]){
    const {context,calls,recordingOptions}=setup({fallback:true});
    const original=recordingOptions.bridge.open;
    recordingOptions.bridge.open=async(id,force,slot)=>force?{error}:original(id,force,slot);
    const backing=new Recording(record(),context,null,recordingOptions);
    await assert.rejects(backing.prepare(),err=>{assert.match(errorText(err),pattern);return true;});
    backing.close();
    assert.deepEqual(calls,[['a',false,'rhythm'],'close first']);
  }
});

test('linked track filtering retains each selected source onset after piecewise alignment',async()=>{
  const music=await mapRecording(source(),record({anchors:[{midiSec:0,audioSec:0},{midiSec:2,audioSec:2.25}]}));
  for(const track of [0,1,-1]){
    const chart=await autoChart(music,{track,mode:'fall',lanes:6,rawNotes:true});
    const expected=music.notes.filter(n=>track===-1||track===n.track);
    assert.deepEqual(chart.targets.map(t=>t.at),expected.map(n=>n.at));
    for(const t of chart.targets)for(const id of t.refs){
      assert.equal(music.notes[id].at,t.at);
      if(track!==-1)assert.equal(music.notes[id].track,track);
    }
  }
});

test('linked judgement compensates input once and never moves with the display calibration',async()=>{
  const {context,el,calls,recordingOptions}=setup();
  const options={volume:.5,speed:1.25,offset:80};
  const clock=new MusicClock({...source(),recording:record()},{targets:[],extras:[]},options,
    {context,recordingOptions,source:()=>{calls.push('synth');}});
  try{
    await clock.prepare();clock.seek(2200);el.currentTime=2.2;
    for(const visual of [-60,0,90]){
      const sim={now:clock.stamp(),options};
      assert.equal(sim.now,2100);
      assert.equal(visualTime(sim,{inputOffset:options.offset,feel:{visual}}),2200+visual*1.25);
      assert.equal(clock.stamp(),2100);
    }
    assert.equal(calls.includes('synth'),false);
    assert.equal(el.currentTime,2.2);
  }finally{clock.close();}
});
