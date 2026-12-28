import test from 'node:test';
import assert from 'node:assert/strict';
import { impacts } from '../src/core/rhythm/impact-synthesis.js';
import { feedback, feedbackLevel } from '../src/core/rhythm/feedback.js';
import { feel } from '../src/core/rhythm/feel.js';
import { keyPreview } from '../src/core/rhythm/key-preview.js';

// Silent Web Audio test double. Inspect the two channels independently so a
// hot right-hand grain or a hard pan on the attack cannot go unnoticed.
function graph(sampleRate=48000){
  const port=()=>({connect(out){this.out=out;},disconnect(){}});
  const param=()=>({value:1,cancelAndHoldAtTime(){},linearRampToValueAtTime(){}});
  return {
    currentTime:0,sampleRate,state:'running',destination:port(),nodes:[],decodes:0,
    createGain:()=>({...port(),gain:param()}),
    createDynamicsCompressor:()=>({...port(),threshold:param(),ratio:param()}),
    createBuffer(numberOfChannels,length,rate){
      const channels=Array.from({length:numberOfChannels},()=>new Float32Array(length));
      return {sampleRate:rate,numberOfChannels,length,duration:length/rate,getChannelData:i=>channels[i]};
    },
    createBufferSource(){
      const source={...port(),start(at){this.at=at;},stop(){}};
      this.nodes.push(source);
      return source;
    },
    async decodeAudioData(){this.decodes++;throw Error('unavailable');},
    async close(){this.state='closed';}
  };
}

test('centred drop and short stereo spray work at low and high device rates',()=>{
  for(const rate of [8000,44100,48000,96000]){
    const bank=impacts(graph(rate));
    for(const kind of ['select','enter','tail','combo','result','failed']){
      const cue=bank[kind];
      assert.ok(cue.duration<.2);
      for(let i=0;i<cue.numberOfChannels;i++){
        const pcm=cue.getChannelData(i);
        assert.ok(pcm.every(x=>Number.isFinite(x)&&Math.abs(x)<.771));
        assert.equal(Math.abs(pcm[0])+Math.abs(pcm.at(-1)),0);
        assert.ok(pcm.subarray(0,Math.ceil(.001*rate)).some(x=>Math.abs(x)>.01));
      }
    }
    const left=bank.result.getChannelData(0),right=bank.result.getChannelData(1);
    const start=Math.floor(rate*.008);
    assert.deepEqual(left.subarray(0,start),right.subarray(0,start));
    let power=0,late=0,side=0;
    for(let i=0;i<left.length;i++){
      const energy=left[i]**2+right[i]**2;
      power+=energy;
      if(i>rate*.065)late+=energy;
      side+=(left[i]-right[i])**2;
    }
    assert.ok(side>0&&side<power*.08);
    assert.ok(late>0&&late<power*.04);
  }
});

test('staggered fingers share one attack while a re-strike and a release remain distinct',()=>{
  const ctx=graph(),fx=feedback(ctx,ctx.destination,()=>feel());
  fx.prepare();
  fx.trigger('key',0);fx.trigger('hit',0);
  ctx.currentTime=.011;
  for(let lane=1;lane<6;lane++){fx.trigger('key',lane);fx.trigger('hit',lane);}
  assert.equal(ctx.nodes.length,2);
  fx.trigger('hold',2);fx.trigger('tail',4);
  ctx.currentTime=.012;
  fx.trigger('key',0);fx.trigger('hit',0);
  const bank=impacts(ctx);
  assert.deepEqual(ctx.nodes.map(n=>n.buffer),[bank.clear,bank.hit,bank.hold,bank.tail,bank.clear,bank.hit]);
  assert.deepEqual(ctx.nodes.map(n=>n.at),[0,0,.011,.011,.012,.012]);
});

test('interface accents respect their mixer, the minimal preset and effects bypass',()=>{
  for(const [kind,bus] of [['select','key'],['enter','hit'],['result','hit'],['failed','wrong']]){
    assert.ok(feedbackLevel(feel(),kind)>0);
    assert.equal(feedbackLevel(feel({[bus]:0}),kind),0);
    assert.equal(feedbackLevel(feel({fxEnabled:false}),kind),0);
    assert.equal(feedbackLevel(feel({preset:'minimal'}),kind),0);
  }
});

test('a delayed device plays only the latest gesture, skips custom clip decoding and honours a muted stage',async t=>{
  const ctx=graph(),original=globalThis.AudioContext;
  let start;
  ctx.state='suspended';
  ctx.resume=()=>new Promise(resolve=>{start=()=>{ctx.state='running';resolve();};});
  globalThis.AudioContext=class{constructor(){return ctx;}};
  t.after(()=>{if(original)globalThis.AudioContext=original;else delete globalThis.AudioContext;});
  const r={o:{volume:1},output:'default',feel:feel(),tapSfx:{bytes:new TextEncoder().encode('RIFF1234WAVE')}};
  const cues=keyPreview(r,e=>assert.fail(e.message));
  t.after(cues.stop);
  const first=cues.play(0,'select'),last=cues.play(0,'result',.4);
  start();
  await Promise.all([first,last]);
  assert.equal(ctx.decodes,0);
  assert.equal(ctx.nodes.length,1);
  assert.equal(ctx.nodes[0].buffer,impacts(ctx).result);
  ctx.currentTime=1;
  await cues.play(0,'failed',0);
  assert.equal(ctx.nodes.length,1);
  assert.equal(ctx.state,'closed');
});
