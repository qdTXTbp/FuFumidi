import test from 'node:test';
import assert from 'node:assert/strict';
import { feedback, feedbackLevel, transient } from '../src/core/rhythm/feedback.js';
import { feel, feedbackPreset } from '../src/core/rhythm/feel.js';
import { keyPreview } from '../src/core/rhythm/key-preview.js';

// Render the actual scheduled one-shots into a silent bus. No speaker, driver,
// game loop, global playback engine, limiter or network required.
function graph(rate=48000){
  const port=()=>({connect(out){this.out=out;},disconnect(){this.out=null;}});
  const param=()=>({value:1,cancelAndHoldAtTime(){},setTargetAtTime(){},linearRampToValueAtTime(){}});
  return {
    state:'running',currentTime:0,sampleRate:rate,nodes:[],baked:0,destination:port(),
    createBuffer(numberOfChannels,length,sampleRate){
      this.baked++;
      const pcm=Array.from({length:numberOfChannels},()=>new Float32Array(length));
      return {length,duration:length/sampleRate,numberOfChannels,sampleRate,getChannelData:i=>pcm[i]};
    },
    createBufferSource(){
      const source={...port(),start(t){this.startAt=t;},stop(t){this.stopAt=t;}};
      this.nodes.push(source);return source;
    },
    createGain:()=>({...port(),gain:param()}),
    createDynamicsCompressor:()=>({...port(),threshold:param(),ratio:param()}),
    async close(){this.state='closed';},
  };
}
function mix(ctx,end){
  const pcm=new Float32Array(Math.ceil(end*ctx.sampleRate));
  for(const node of ctx.nodes){
    const samples=node.buffer.getChannelData(0);
    const begin=Math.round(node.startAt*ctx.sampleRate);
    for(let i=0;i<samples.length&&i+begin<pcm.length;i++)pcm[begin+i]+=samples[i]*node.out.gain.value;
  }
  return pcm;
}

test('transients are repeatable at device rates and have a sub-millisecond attack with a gated end',()=>{
  for(const rate of [32000,44100,48000,96000])for(const cue of ['clear','beat','hit','hold','tail','break','combo','wrong']){
    const pcm=transient(cue,rate);
    assert.deepEqual(pcm,transient(cue,rate));
    const onset=pcm.findIndex(x=>Math.abs(x)>.01);
    assert.ok(onset>=0&&onset<rate*.001,cue);
    assert.ok(pcm.every(x=>Number.isFinite(x)&&Math.abs(x)<=.771));
    assert.equal(Math.abs(pcm.at(-1)),0);
    assert.ok(pcm.length<=rate*.105);
  }
});

test('six-lane simultaneous cues keep each layer and stay below digital full scale in dense passages',()=>{
  for(const rate of [44100,48000,96000]){
    const ctx=graph(rate),prefs=feel({key:1,hit:1,wrong:1});
    const fx=feedback(ctx,ctx.destination,()=>prefs);
    fx.prepare();
    const baked=ctx.baked;
    for(let i=0;i<75;i++){
      ctx.currentTime=i*.016;
      const before=ctx.nodes.length;
      for(let lane=0;lane<6;lane++){
        for(const cue of ['key','hit','hold','tail','wrong','combo'])fx.trigger(cue,lane);
      }
      assert.ok(ctx.nodes.length-before>=4);
      assert.ok(ctx.nodes.length-before<=6);
      if(!i)assert.equal(ctx.nodes.length,6);
    }
    assert.equal(ctx.baked,baked,'all synthesis must finish before input');
    const pcm=mix(ctx,1.5);
    const peak=pcm.reduce((p,x)=>Math.max(p,Math.abs(x)),0);
    assert.ok(peak>.2&&peak<.92,rate+' Hz peak '+peak);
    assert.ok(pcm.subarray(Math.ceil(rate*1.35)).every(x=>x===0));
    fx.stop();
  }
});

test('same-stamp chord keeps a single tail and milestone, actual score resets alone cause a break',()=>{
  const ctx=graph(),prefs=feel(),fx=feedback(ctx,ctx.destination,()=>prefs);
  const hit=(combo,details={})=>fx.judge({points:1,grade:'perfect',...details},null,combo);
  hit(24);hit(25,{kind:'hold'});hit(26,{kind:'hold'});
  assert.deepEqual(ctx.nodes.map(n=>n.buffer.duration),[.055,.085,.104]);
  ctx.currentTime=.2;hit(27,{pitchCorrect:false});
  assert.equal(ctx.nodes.at(-1).buffer.duration,.064,'wrong pitch without a score reset');
  ctx.currentTime=.4;hit(0,{points:0});
  assert.equal(ctx.nodes.at(-1).buffer.duration,.102,'broken combo');
  ctx.currentTime=.6;hit(0,{points:0});
  assert.equal(ctx.nodes.at(-1).buffer.duration,.064,'no streak to lose');
  ctx.currentTime=.8;hit(12);fx.stop();ctx.currentTime=1;hit(0,{points:0});
  assert.equal(ctx.nodes.at(-1).buffer.duration,.064,'a new session cannot inherit the old streak');
});

test('a late stereo peak on a local clip reserves headroom, while its replacement releases the original',()=>{
  const ctx=graph(),prefs=feel({key:1,hit:1,wrong:1});
  const clip=ctx.createBuffer(2,48000,48000);clip.getChannelData(1)[2880]=.8;
  const fx=feedback(ctx,ctx.destination,()=>prefs);fx.prepare(clip);
  fx.trigger('key');ctx.currentTime=.054;
  for(const cue of ['key','hit','tail','combo','break'])fx.trigger(cue);
  const bound=ctx.nodes.reduce((sum,n)=>sum+n.out.gain.value*(n.buffer===clip?.8:.77),0);
  assert.ok(bound<=.921);
  assert.equal(ctx.nodes[0].buffer,clip);assert.equal(ctx.nodes[1].buffer,clip);
  assert.equal(ctx.nodes[0].stopAt,.054+.013);
});

test('per-cue levels are bounded, persisted through feel(), and respect parent mutes',()=>{
  const prefs=feel({hit:.6,wrong:.5,tail:.3,hold:2,combo:0,break:.8});
  assert.deepEqual(feel(prefs),prefs);
  assert.equal(feedbackLevel(prefs,'tail'),.18);
  assert.equal(feedbackLevel(prefs,'hold'),.6);
  assert.equal(feedbackLevel(prefs,'combo'),0);
  assert.equal(feedbackLevel(prefs,'break'),.4);
  assert.equal(feedbackLevel({...prefs,hit:0},'tail'),0);
  assert.equal(feedbackLevel({...prefs,wrong:0},'break'),0);
  const minimal=feel(feedbackPreset('minimal'));
  assert.equal(feedbackLevel(minimal,'combo'),0);
  assert.ok(feedbackLevel(minimal,'hit')>0);
  const off=feel({...prefs,fxEnabled:false});
  for(const cue of ['key','hit','good','hold','tail','combo','wrong','break'])assert.equal(feedbackLevel(off,cue),0);
  assert.equal(off.backing,1);assert.equal(off.player,1);
});

test('settings preview uses the selected cue and stops on master or cue mute',async t=>{
  const old=globalThis.AudioContext,ctx=graph();
  globalThis.AudioContext=class{constructor(){return ctx;}};
  t.after(()=>{if(old)globalThis.AudioContext=old;else delete globalThis.AudioContext;});
  const r={o:{volume:1},feel:feel(),output:'default'};
  const preview=keyPreview(r,e=>assert.fail(e.message));t.after(preview.stop);
  await preview.play(1,'tail');
  assert.equal(ctx.nodes.at(-1).buffer.duration,.085);
  r.feel.fxEnabled=false;await preview.play(2);
  assert.equal(ctx.nodes.length,1);assert.equal(ctx.state,'closed');
  r.feel.fxEnabled=true;r.o.volume=0;await preview.play(2,'hit');
  assert.equal(ctx.nodes.length,1);
});
