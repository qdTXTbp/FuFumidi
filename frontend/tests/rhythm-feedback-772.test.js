import test from 'node:test';
import assert from 'node:assert/strict';
import { MusicClock } from '../src/core/rhythm/audio.js';
import { feedback, transient } from '../src/core/rhythm/feedback.js';
import { feel } from '../src/core/rhythm/feel.js';
import { decodeTap, readTapFile, TAP_MAX_BYTES } from '../src/core/rhythm/tap-sfx.js';

function buffer(channels,length,sampleRate){
  const data=Array.from({length:channels},()=>new Float32Array(length));
  return {length,numberOfChannels:channels,sampleRate,duration:length/sampleRate,getChannelData:i=>data[i]};
}
function graph(){
  const param=()=>({value:1,setTargetAtTime(value,at){this.target=[value,at];},
    cancelAndHoldAtTime(at){this.hold=at;},linearRampToValueAtTime(value,at){this.ramp=[value,at];}});
  const port=()=>({connect(node){this.output=node;},disconnect(){this.output=null;}});
  return {state:'running',sampleRate:48000,currentTime:0,destination:port(),nodes:[],createBuffer:buffer,
    createBufferSource(){
      const node={...port(),start(t){this.startAt=t;},stop(t){this.stopAt=t;}};
      this.nodes.push(node);return node;
    },
    createGain(){return {...port(),gain:param()};},
    createDynamicsCompressor(){return {...port(),threshold:param(),ratio:param()};},
    createWaveShaper:port
  };
}
test('Short built-in transients have finite, bounded, windowed and distinguishable waveforms',()=>{
  for(const rate of [44100,48000,96000]){
    const seen=new Set();
    for(const kind of ['clear','beat','piano','guitar','musicbox','strings','flute','hit','good','hold','tail','combo','wrong']){
      const pcm=transient(kind,rate);
      assert.equal(Math.abs(pcm[0]),0);
      assert.equal(Math.abs(pcm.at(-1)),0);
      assert.ok(pcm.every(Number.isFinite));
      assert.ok(Math.max(...pcm.map(Math.abs))<.8);
      assert.ok(pcm.length<=rate*.11);
      assert.ok(pcm.findIndex(x=>Math.abs(x)>.001)<=rate*.001);
      const signature=[...pcm.slice(0,100)].join();
      assert.equal(seen.has(signature),false,kind);
      seen.add(signature);
    }
  }
});
test('Chord feedback coalesces independently of the judgement and combo channels',()=>{
  const ctx=graph(),pref=feel(),fx=feedback(ctx,ctx.destination,()=>pref);
  fx.prepare();
  const result=(combo,kind='tap')=>fx.judge({grade:'perfect',points:1,lane:1,kind},{kind},combo);
  for(let i=0;i<6;i++){fx.trigger('key',i);result(22+i);}
  assert.equal(ctx.nodes.length,3);
  assert.equal(ctx.nodes[2].buffer.duration,.104);
  ctx.currentTime=.11;fx.trigger('hold');ctx.currentTime=.6;result(28,'hold');
  assert.notEqual(ctx.nodes[3].buffer,ctx.nodes[4].buffer);
  ctx.currentTime=.7;fx.trigger('wrong');fx.judge({points:0},null,0);
  assert.equal(ctx.nodes.length,6);
  ctx.currentTime=1;pref.preset='minimal';result(50);
  assert.equal(ctx.nodes.length,7);
  Object.assign(pref,{key:0,hit:0,wrong:0});
  ctx.currentTime=2;fx.trigger('key');fx.trigger('wrong');result(75);
  assert.equal(ctx.nodes.length,7);
  fx.stop();
});
test('pausing preserves the separate combo-break trim while a new pass resets the streak',()=>{
  const context=graph();
  const clock=new MusicClock({notes:[]},{targets:[],extras:[]},{speed:1,volume:.7},
    {context,feedback:{key:0,hit:0,wrong:1,break:0}});
  clock.seek(0);
  const earned=()=>clock.fx.judge({grade:'perfect',points:1,lane:5},{kind:'tap'},12);
  const missed=()=>clock.fx.judge({grade:'miss',points:0,lane:5},{kind:'hold'},0);
  earned();clock.freeze();clock.resume();missed();
  assert.equal(context.nodes.length,0);
  earned();clock.seek(0);missed();
  assert.equal(context.nodes.length,1);
  clock.close();
});
const header=()=>new Uint8Array(Buffer.from('RIFF1234WAVEhello'));
test('Feedback follows the three displayed grades and keeps a simultaneous hold tail audible',()=>{
  const ctx=graph(),fx=feedback(ctx,ctx.destination,()=>feel());
  fx.judge({grade:'good',lane:1,points:.78},{kind:'tap'},1);
  ctx.currentTime=.5;
  fx.judge({grade:'ok',lane:2,points:.42},{kind:'tap'},2);
  fx.judge({grade:'perfect',lane:3,points:1},{kind:'hold'},3);
  assert.equal(ctx.nodes.length,3);
  assert.equal(ctx.nodes[0].buffer,ctx.nodes[1].buffer);
  assert.notEqual(ctx.nodes[1].buffer,ctx.nodes[2].buffer);
  fx.stop();
  assert.deepEqual(ctx.nodes[2].output.gain.ramp,[0,.504]);
  fx.judge({grade:'perfect',lane:3,points:1},{kind:'tap'},1);
  assert.equal(ctx.nodes.length,4);
});
test('Local one-shots are bounded before decoding and validated after decoding',async()=>{
  let read=false;
  await assert.rejects(readTapFile({name:'bad.wav',size:TAP_MAX_BYTES+1,arrayBuffer(){read=true;}}),/tapSize/);
  assert.equal(read,false);
  await assert.rejects(readTapFile({name:'not-a-clip.midi',size:1}),/tapFormat/);
  const ctx=graph();
  await assert.rejects(decodeTap(ctx,new Uint8Array([1,2,3])),/tapFormat/);
  ctx.decodeAudioData=async()=>buffer(1,144001,48000);
  await assert.rejects(decodeTap(ctx,header()),/tapDuration/);
  ctx.decodeAudioData=async()=>buffer(1,48000,48000);
  await assert.rejects(decodeTap(ctx,header()),/tapSilent/);
  ctx.decodeAudioData=async()=>buffer(4,2400,48000);
  await assert.rejects(decodeTap(ctx,header()),/tapFormat/);
  const bytes=header(),copy=bytes.slice();
  ctx.decodeAudioData=async array=>{
    new Uint8Array(array).fill(0);
    const sound=buffer(2,9600,48000);
    sound.getChannelData(0).fill(1.3,2000);
    sound.getChannelData(1).fill(-.65,2000);
    return sound;
  };
  const cue=await decodeTap(ctx,bytes);
  assert.deepEqual(bytes,copy);
  assert.equal(cue.numberOfChannels,2);
  assert.ok(cue.length<=7650);
  assert.ok(Math.abs(cue.getChannelData(0)[100]-.8)<1e-5);
  assert.ok(Math.abs(cue.getChannelData(1)[100]+.4)<1e-5);
  assert.equal(Math.abs(cue.getChannelData(0).at(-1)),0);
});
test('Repeating a local clip releases its predecessor while leaving hit timbres independent',()=>{
  const ctx=graph(),sample=buffer(1,48000,48000);
  const fx=feedback(ctx,ctx.destination,()=>feel());
  fx.prepare(sample);
  fx.trigger('key');fx.trigger('hit');
  ctx.currentTime=.06;fx.trigger('key');
  assert.equal(ctx.nodes[0].buffer,sample);
  assert.notEqual(ctx.nodes[1].buffer,sample);
  assert.equal(ctx.nodes[2].buffer,sample);
  assert.deepEqual(ctx.nodes[0].output.gain.ramp,[0,.06+.012]);
  assert.equal(ctx.nodes[0].stopAt,.06+.013);
  assert.equal(ctx.nodes[1].stopAt,undefined);
});
test('Invalid stored clips fall back without muting the music, and master gain covers both paths',async()=>{
  for(const lowLatency of [true,false]){
    const context=graph(),clock=new MusicClock({notes:[]},{targets:[],extras:[]},{volume:1},
      {context,feedback:{lowLatency},tapSfx:new Uint8Array([0])});
    await clock.prepare();
    assert.equal(clock.tapUnavailable,true);
    assert.equal(clock.sampleUnavailable,false);
    assert.equal(clock.fxMix.output,lowLatency?clock.master:clock.limiter);
    assert.equal(clock.mix.output,clock.limiter);
    assert.equal(clock.limiter.output,clock.master);
    assert.equal(clock.guard.output,context.destination);
    assert.ok(Math.max(...clock.guard.curve)<.97);
    clock.fx.trigger('key');
    assert.equal(context.nodes[0].buffer.duration,.03);
    clock.volume(0);
    assert.deepEqual(clock.master.gain.ramp,[0,.005]);
    clock.close();
    assert.equal(clock.guard.output,null);
  }
});
