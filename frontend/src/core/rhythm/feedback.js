import { impacts, transient } from './impact-synthesis.js';
export { transient };

const CUES={
  //        mixer     gain  merge window (seconds)  group
  key:     ['key',   .49,  .009, 'key'],
  hit:     ['hit',   .30,  .010, 'press'],
  good:    ['hit',   .24,  .010, 'press'],
  hold:    ['hit',   .32,  .010, 'hold'],
  tail:    ['hit',   .29,  .010, 'tail'],
  combo:   ['hit',   .20,  .300, 'combo'],
  wrong:   ['wrong', .53,  .074, 'error'],
  break:   ['wrong', .67,  .074, 'error'],
  select:  ['key',   .91,  .050, 'selection'],
  enter:   ['hit',   .41,  .120, 'enter'],
  result:  ['hit',   .72,  .300, 'outcome'],
  failed:  ['wrong', .76,  .300, 'outcome']
};
const accents=new Set(['combo','select','enter','result','failed']);
const level=v=>Number.isFinite(v)?Math.max(0,Math.min(1,v)):0;
export function feedbackLevel(s,kind){
  if(s.fxEnabled===false||!Object.hasOwn(CUES,kind))return 0;
  if(s.preset==='minimal'&&accents.has(kind))return 0;
  const [channel]=CUES[kind];
  // Preserve the older three master controls. A zero on a parent bus also
  // silences the cues nested in that bus, including their preview buttons.
  const trim=kind==='hold'||kind==='tail'||kind==='combo'||kind==='break'?level(s[kind]??1):1;
  return level(s[channel])*trim;
}

// A per-buffer suffix maximum gives the remaining amplitude bound at any
// sample. Include both channels of a local clip and avoid rescanning it on
// every key press. This adds no lookahead latency to the direct monitor.
const STRIDE=32,HEADROOM=.92,peaks=new WeakMap();
function envelope(buffer){
  if(peaks.has(buffer))return peaks.get(buffer);
  const out=new Float32Array(Math.ceil(buffer.length/STRIDE));
  for(let channel=0;channel<buffer.numberOfChannels;channel++){
    const pcm=buffer.getChannelData(channel);
    for(let i=0;i<pcm.length;i++){
      const block=Math.floor(i/STRIDE);
      out[block]=Math.max(out[block],Math.abs(pcm[i]));
    }
  }
  for(let i=out.length-2;i>=0;i--)out[i]=Math.max(out[i],out[i+1]);
  peaks.set(buffer,out);
  return out;
}

export function feedback(ctx,destination,settings){
  let custom=null,streak=0;
  const active=new Set(),last=new Map();
  function prepare(sample=null){
    custom=sample;
    if(ctx.createBuffer)for(const buffer of Object.values(impacts(ctx)))envelope(buffer);
    if(custom)envelope(custom);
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
    const [,base,gap,group]=CUES[kind],s=settings();
    const amount=feedbackLevel(s,kind);
    if(!amount)return;
    at=Math.max(ctx.currentTime,at);
    const previous=last.get(group),prior=previous?.at??-Infinity;
    // Fingers on the same chord can arrive in adjacent audio blocks. Give
    // separate lanes a little more tolerance without delaying the first one
    // or swallowing a rapid re-strike on an already heard lane.
    const finger=Number.isInteger(lane)&&lane>=0&&lane<8?1<<lane:0;
    const window=previous&&finger&&!(previous.fingers&finger)?Math.max(.014,gap):gap;
    if(previous&&at>=prior&&at-prior<window){previous.fingers|=finger;return;}
    const sample=kind==='key'&&custom;
    const timbre=kind!=='key'?kind:s.instrument!=='song'?s.instrument:s.preset==='beat'?'beat':'clear';
    const bank=impacts(ctx);
    const buffer=sample||(Object.hasOwn(bank,timbre)?bank[timbre]:bank.clear);
    const bound=envelope(buffer),until=at+buffer.duration;
    let overlap=0,used=0,pressure=0;
    for(const voice of active){
      if(voice.until<=ctx.currentTime){active.delete(voice);continue;}
      if(voice.start>=until||voice.until<=at)continue;
      overlap++;
      const block=Math.floor(Math.max(0,at-voice.start)*voice.rate/STRIDE);
      const remaining=voice.bound[block]||0;
      used+=voice.level*remaining;
      pressure+=remaining/Math.max(.001,voice.bound[0]);
      if(sample&&voice.custom&&voice.start<=at)release(voice,at,.012);
    }
    // The estimate is conservative even for a user clip with a loud late
    // transient. Long tails shrink naturally instead of blocking new attacks.
    const room=(HEADROOM-used)/Math.max(.001,bound[0]);
    // At the shortest legal merge intervals a 6-lane burst can have 28
    // decaying layers. Keep room for release judgements at the end of it.
    if(overlap>=32||room<.001)return;
    // A nearly silent tail should not duck the next hit. Leave space even at
    // maximum slider settings for a simultaneous release, error or milestone.
    const dense=.70+.30*Math.min(1,Math.abs(at-prior)/.074);
    const volume=Math.min(room*.62,amount*base*dense/Math.sqrt(1+.22*pressure));
    last.set(group,{at,fingers:finger});
    const node=ctx.createBufferSource(),gain=ctx.createGain();
    node.buffer=buffer;
    const voice={node,gain,start:at,until,custom:!!sample,level:volume,bound,rate:buffer.sampleRate};
    gain.gain.value=volume;
    if(sample&&buffer.duration>.13)gain.gain.setTargetAtTime(volume*.1,at+.105,.085);
    node.connect(gain);gain.connect(destination);
    active.add(voice);
    node.onended=()=>{active.delete(voice);node.disconnect();gain.disconnect();};
    node.start(at);
  }
  function judge(detail,target,combo){
    const miss=!detail.points||detail.pitchCorrect===false;
    const hit=detail.grade==='good'||detail.grade==='ok'?'good':'hit';
    const tail=(target?.kind||detail.kind)==='hold';
    // A wrong pitch can still earn timing credit in dual mode. Only play a
    // break when the scoring engine actually resets the running combo.
    const broken=combo===0&&streak>=10;
    trigger(miss?(broken?'break':'wrong'):tail?'tail':hit,detail.lane);
    if(!miss&&combo>0&&combo%25===0)trigger('combo',detail.lane);
    streak=combo||0;
  }
  function stop({preserveStreak=false}={}){
    for(const voice of active){
      try{release(voice,ctx.currentTime,.004);}catch{/* already ended */}
    }
    active.clear();last.clear();
    // Pause releases voices but the next miss can still break the same
    // combo. Only a fresh pass, seek or teardown clears that history.
    if(!preserveStreak)streak=0;
  }
  return {prepare,trigger,judge,stop};
}
