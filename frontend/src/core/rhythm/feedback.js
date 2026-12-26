// Original percussive gestures. One compact transient per cue, independent
// of the score pitch. Bake once, before the count-in, so the input callback
// never waits for an oscillator bank, file decoder or asynchronous work.
const TIMBRES={
  //                   ms   onset    end   grit  partial   decay
  clear:              [30,   1620,   560,  .21,    2.73,   6],
  beat:               [58,    470,   115,  .14,    2.39,   5],
  piano:              [38,   1280,   700,  .28,    2.61,   6],
  musicbox:           [68,   2140,  2030,  .06,    2.45,   5],
  guitar:             [42,    920,   340,  .48,    2.32,   6],
  strings:            [66,    760,   540,  .51,    3.24,   5],
  flute:              [54,   1410,  1600,  .62,    1.67,   5],
  hit:                [55,   1280,  1010,  .09,    2.25,   5],
  good:               [42,   1120,   670,  .22,    2.28,   6],
  hold:               [74,    640,   420,  .14,    2.18,   5],
  tail:               [85,    970,  1690,  .09,    2.62,   4],
  combo:              [104,  2330,  2480,  .12,    1.71,   5],
  wrong:              [80,    280,    91,  .35,    2.38,   6]
};
const CUES={
  //        mix      gain  minimum spacing (seconds)
  key:     ['key',   .51,  .012],
  hit:     ['hit',   .24,  .014],
  good:    ['hit',   .20,  .014],
  hold:    ['hit',   .28,  .014],
  tail:    ['hit',   .24,  .014],
  combo:   ['hit',   .15,  .3],
  wrong:   ['wrong', .61,  .074]
};

export function transient(kind,rate){
  const [ms,f0,f1,noise,partial,decay]=TIMBRES[kind];
  const data=new Float32Array(Math.round(ms*.001*rate));
  let phase=0,seed=4771,last=0,peak=0;
  for(let i=0;i<data.length;i++){
    const u=i/data.length;
    const envelope=Math.min(1,i/(.0008*rate),(data.length-1-i)/(.004*rate))*Math.exp(-decay*u);
    const click=Math.sin(phase)+.38*Math.sin(phase*partial)*Math.exp(-7*u);
    phase+=Math.PI*2*(f1+(f0-f1)*Math.exp(-5*u))/rate;
    // Band-limited noise puts texture in the attack without a harsh hiss.
    seed=Math.imul(1664525,seed)+1013904223|0;
    const filtered=last+.38*(seed/2147483648-last);
    const grit=(filtered-last)*2.7;
    last=filtered;
    data[i]=envelope*(click*(1-noise)+grit*noise);
    peak=Math.max(peak,Math.abs(data[i]));
  }
  for(let i=0;i<data.length;i++)data[i]*=.78/peak;
  return data;
}

const cache=new WeakMap();
function bank(ctx){
  if(cache.has(ctx))return cache.get(ctx);
  const buffers={};
  for(const kind of Object.keys(TIMBRES)){
    const data=transient(kind,ctx.sampleRate);
    const buffer=ctx.createBuffer(1,data.length,ctx.sampleRate);
    buffer.getChannelData(0).set(data);
    buffers[kind]=buffer;
  }
  cache.set(ctx,buffers);
  return buffers;
}

export function feedback(ctx,destination,settings){
  let custom=null;
  const active=new Set(),last=new Map();
  function prepare(sample=null){
    custom=sample;
    if(ctx.createBuffer)bank(ctx);
  }
  function release(voice,at,length){
    if(at<voice.start){voice.node.stop();return;}
    if(voice.until<=at)return;
    const p=voice.gain.gain;
    p.cancelAndHoldAtTime(at);
    p.linearRampToValueAtTime(0,at+length);
    voice.until=Math.min(voice.until,at+(length+.001));
    voice.node.stop(voice.until);
  }
  function trigger(kind,lane=0,at=ctx.currentTime){
    if(ctx.state==='closed'||!Object.hasOwn(CUES,kind)||!Number.isFinite(at))return;
    const [channel,base,gap]=CUES[kind],s=settings();
    const level=s[channel];
    if(!level)return;
    const group=kind==='good'?'hit':kind;
    at=Math.max(ctx.currentTime,at);
    const prior=last.get(group)??-Infinity;
    // Merge a chord's feedback, never its instrument voices or judgements.
    if(at>=prior&&at-prior<gap)return;
    const sample=kind==='key'&&custom;
    const timbre=kind!=='key'?kind:s.instrument!=='song'?s.instrument:s.preset==='beat'?'beat':'clear';
    const buffer=sample||bank(ctx)[timbre];
    let overlap=0;
    for(const voice of active){
      if(voice.start>at||voice.until<=at)continue;
      overlap++;
      if(sample&&voice.custom){
        // A second strike releases the previous local clip in 12 ms. Avoid
        // abrupt sample cuts and stacks of long tails in dense passages.
        release(voice,at,.012);
      }
    }
    if(overlap>=12)return;
    last.set(group,at);
    const node=ctx.createBufferSource(),gain=ctx.createGain();
    node.buffer=buffer;
    const start=at,until=at+buffer.duration;
    const dense=at-prior<.065?.78:1;
    const voice={node,gain,start,until,custom:!!sample};
    gain.gain.value=level*base*dense/Math.sqrt(1+.28*overlap);
    if(sample&&buffer.duration>.13){
      gain.gain.setTargetAtTime(gain.gain.value*.1,at+.105,.085);
    }
    node.connect(gain);gain.connect(destination);
    active.add(voice);
    node.onended=()=>{active.delete(voice);node.disconnect();gain.disconnect();};
    node.start(at);
  }
  function judge(detail,target,combo){
    const miss=!detail.points||detail.pitchCorrect===false;
    // Replays still distinguish good/ok scores. The stage reports one
    // shared judgement for these two, and the listener hears one cue.
    const hit=detail.grade==='good'||detail.grade==='ok'?'good':'hit';
    const tail=(target?.kind||detail.kind)==='hold';
    trigger(miss?'wrong':tail?'tail':hit,detail.lane);
    if(!miss&&combo>0&&combo%25===0&&settings().preset!=='minimal')trigger('combo',detail.lane);
  }
  function stop(){
    for(const voice of active){
      try{release(voice,ctx.currentTime,.004);}catch{/* already ended */}
    }
    active.clear();last.clear();
  }
  return {prepare,trigger,judge,stop};
}
