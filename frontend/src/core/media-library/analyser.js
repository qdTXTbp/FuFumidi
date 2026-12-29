import { fft } from '../spectrogram.js';
import { parseAudioLyrics } from './metadata.js';

const size=4096, count=64, historySize=60;
const hann=Float64Array.from({length:size},(_,i)=>.5-.5*Math.cos(i*Math.PI*2/size));

// Match main/audio-analysis.js for a given PCM window. Live windows end at
// the newest Web Audio sample; offline rendering can also look ahead.
export function spectrumMeter(rate) {
  const re=new Float64Array(size), im=new Float64Array(size), mag=new Float64Array(size/2+1);
  const edges=Float64Array.from({length:count+1},(_,i)=>40*400**(i/count)*size/rate);
  function at(x) {
    if (x>=size/2) return mag[size/2];
    const i=Math.floor(x);
    return mag[i]+(mag[i+1]-mag[i])*(x-i);
  }
  return (left,right,bands) => {
    let power=0;
    for (let i=0;i<size;i++) {
      const l=left[i]||0, r=right ? right[i]||0 : l;
      if (i>=size-256) power+=l*l+r*r;
      re[i]=l*hann[i]; im[i]=r*hann[i];
    }
    // Recover the mean stereo power from conjugate bins in one transform.
    // Summing the time-domain channels first would erase opposing signals.
    fft(re,im,size);
    for (let i=1;i<=size/2;i++) {
      const k=size-i;
      mag[i]=Math.sqrt(re[i]**2+im[i]**2+re[k]**2+im[k]**2)*2/size;
    }
    for (let k=0;k<count;k++) {
      const a=edges[k],b=Math.min(size/2,edges[k+1]);
      let peak=a>=b ? 0 : Math.max(at(a),at(b));
      for (let j=Math.ceil(a);j<b;j++) peak=Math.max(peak,mag[j]);
      bands[k]=Math.min(1,1+Math.log10(Math.max(peak,1e-4))/4);
    }
    return Math.min(1,Math.sqrt(power/512));
  };
}

// Analyse only fresh samples from overlapping analyser windows. AudioContext
// time tells us how many samples arrived, never where the player or lyrics are.
function attackMeter(rate) {
  const hop=Math.round(rate*.0025),events=[];
  let cursor=0,first=-1,previous=-Infinity,confirmed=-Infinity;
  let used=0,power=0,treble=0,env=0,highEnv=0,prevL=0,prevR=0;
  function accept(at) {
    previous=at;
    events.push(at);
    if (events.length>5) events.shift();
    if (events.length!==5) return;
    const interval=(events[4]-events[0])/4;
    if (interval<rate*.24 || interval>rate) return;
    for (let i=1;i<5;i++) if (Math.abs(events[i]-events[i-1]-interval)>interval*.04) return;
    confirmed=at;
  }
  return (left,right,fresh)=>{
    for (let i=size-fresh;i<size;i++,cursor++) {
      const l=left[i],r=right?right[i]:l;
      power+=l*l+r*r;
      treble+=(l-prevL)**2+(r-prevR)**2;
      prevL=l;prevR=r;
      if (first<0 && Math.max(Math.abs(l),Math.abs(r))>.004) first=cursor;
      if (++used<hop) continue;
      const level=Math.sqrt(power/(2*used)),high=Math.sqrt(treble/(2*used));
      if (first>=0 && level>.003 && first-previous>rate*.04 &&
        (level>env*1.85 || (high>.002 && high>highEnv*2.25))) accept(first);
      env=Math.max(level,env*.944);
      highEnv=Math.max(high,highEnv*.944);
      first=-1;used=power=treble=0;
    }
    const elapsed=(cursor-confirmed)/rate;
    return elapsed<.2 ? Math.exp(-20*elapsed) : 0;
  };
}

export function createPlaybackAnalyser(source) {
  const context=source.context;
  const split=context.createChannelSplitter(2);
  const left=new Float32Array(size), right=new Float32Array(size);
  const meter=spectrumMeter(context.sampleRate);
  const L=left.subarray(size-256), R=right.subarray(size-256);
  const history=[], buffers=Array.from({length:historySize},()=>new Float32Array(count));
  let last=-1, output=-1, frame=null, disposed=false, detect=attackMeter(context.sampleRate);
  let a,b;
  function channel(index) {
    const node=context.createAnalyser();
    node.fftSize=size;
    node.smoothingTimeConstant=0;
    split.connect(node,index);
    return node;
  }
  function reset() {
    last=-1; output=-1; frame=null;
    history.length=0;
    detect=attackMeter(context.sampleRate);
  }
  function dispose() {
    if (disposed) return;
    disposed=true;
    // Disconnect only our parallel tap. The playback EQ and gain must stay put.
    try { source.disconnect(split); } catch {}
    try { split.disconnect(); } catch {}
    reset();
  }
  try {
    a=channel(0); b=channel(1);
    source.connect(split);
  } catch(error) {
    dispose(); throw error;
  }
  function read(time,mono=false) {
    if (disposed || !Number.isFinite(time) || time<0) return null;
    const tick=Math.floor(time*30+1e-6);
    if (tick===last) return frame;
    if (last>=0 && (tick<last || tick-last>6)) reset();
    const delta=last<0 ? 1 : tick-last;
    // Missing audio instants are unknown. Never fill them with copies of
    // another spectrum or replay wall-clock data after a loop or seek.
    for (let i=1;i<delta;i++) history.unshift(null);
    const bands=buffers[tick%historySize];
    a.getFloatTimeDomainData(left);
    if (!mono) b.getFloatTimeDomainData(right);
    const rms=meter(left,mono?null:right,bands);
    const sample=Math.round(context.currentTime*context.sampleRate);
    const fresh=sample-output;
    if (output<0 || fresh<0 || fresh>size) detect=attackMeter(context.sampleRate);
    const beat=detect(left,mono?null:right,output<0 || fresh<0 || fresh>size ? size : fresh);
    output=sample;
    history.unshift(bands);
    if (history.length>historySize) history.length=historySize;
    last=tick;
    frame={bands,history,left:L,right:mono?null:R,rms,beat};
    return frame;
  }
  return {read,reset,dispose};
}

export async function readLibraryLyrics(row) {
  if (!row?.id || row.legacy) return null;
  const result=await window.fuBridge?.localAudio?.detail(row.id,'lyrics');
  if (result?.error) throw Error(result.error);
  const lyrics=parseAudioLyrics(result?.data,row);
  return lyrics.lines.some(line=>line.text) ? lyrics : null;
}
