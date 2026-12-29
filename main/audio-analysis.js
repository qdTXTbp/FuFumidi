'use strict';
// Local-only analysis. Do not return PCM, paths or FFmpeg diagnostics to the UI.
const {setImmediate:yieldTask}=require('node:timers/promises');
const {createAudioProbe,inspect,unchanged,validPath}=require('./audio-probe');
const RATE=48000, FFT=4096, HOP=120; // exact 2.5 ms analysis blocks
const MAX_PEAKS=4096, MAX_ONSETS=30000;
const samples=sec=>Math.round(sec*RATE);

function decoder(ffmpeg) {
  if(typeof ffmpeg==='function')return ffmpeg;
  if(typeof ffmpeg?.processAudio==='function')return ffmpeg.processAudio.bind(ffmpeg);
  if(validPath(ffmpeg))return createAudioProbe({ffmpeg}).processAudio;
  throw Error('AUDIO_FFMPEG');
}

function clipOf(row) {
  const start=row?.startSec??0,end=row?.endSec;
  const valid=n=>Number.isFinite(n)&&n>=0&&Number.isSafeInteger(samples(n));
  if(!valid(start) || (end!=null && (!valid(end)||end<=start)) ||
    (row?.dur!=null && (!valid(row.dur)||start>=row.dur||end>row.dur+0.03)) ||
    (row?.duration!=null && (!valid(row.duration)||!row.duration)))throw Error('AUDIO_CUE');
  const first=samples(start),last=end==null?Infinity:samples(end);
  if(first>=last)throw Error('AUDIO_CUE');
  // Header duration is only an estimate for some VBR files. Truncate at a CUE
  // boundary, never at the rounded duration of a whole media file.
  const estimate=end==null ? (row?.duration??(row?.dur-start)) : end-start;
  return {first,length:last-first,estimate:estimate>0?samples(estimate):0};
}

function progress(onProgress,signal) {
  let last=-1;
  return value=>{
    signal?.throwIfAborted();
    const percent=Math.floor(value*100);
    if(percent<=last)return;
    last=percent;
    onProgress?.(percent/100);
    signal?.throwIfAborted();
  };
}

// The file identity is checked on both sides of decoding. Neither API accepts
// a renderer-supplied FFmpeg option, URL, playlist, output path or executable.
async function stream(row,{ffmpeg,signal},first,length,consume) {
  signal?.throwIfAborted();
  const file=await inspect(row?.path);
  for(const field of ['size','mtimeMs','ino','dev']){
    if(row[field]!=null && row[field]!==file[field])throw Error('AUDIO_CHANGED');
  }
  const processAudio=decoder(ffmpeg);
  // Coarse whole-second seeking is restricted to exact sample containers.
  // Keep one second for the resampler to settle. For MP3, raw AAC and other
  // compressed inputs count actual decoded samples, including gapless trimming.
  const exact=(/^pcm_/.test(row.codec) && ['wav','aiff','caf'].includes(row.container)) ||
    (row.codec==='flac' && row.container==='flac');
  const seekSec=exact?Math.max(0,Math.floor(first/RATE)-1):0;
  const skip=first-seekSec*RATE;
  const filter='aresample='+RATE+',atrim=start_sample='+skip+
    (Number.isFinite(length)?':end_sample='+(skip+length):'')+',asetpts=N/SR/TB';
  const args=['-nostats','-map','0:a:0','-vn','-sn','-dn','-af',filter,
    '-ac','2','-ar',String(RATE),'-c:a','pcm_f32le','-f','f32le','pipe:1'];
  let count=0,tail=Buffer.alloc(0);
  function onData(chunk) {
    signal?.throwIfAborted();
    if(tail.length)chunk=Buffer.concat([tail,chunk]);
    const end=chunk.length-chunk.length%8;
    if(count+end/8>length)throw Error('AUDIO_LIMIT');
    for(let i=0;i<end;i+=8){
      const left=chunk.readFloatLE(i),right=chunk.readFloatLE(i+4);
      if(!Number.isFinite(left)||!Number.isFinite(right))throw Error('AUDIO_INVALID');
      consume(count++,Math.max(-1,Math.min(1,left)),Math.max(-1,Math.min(1,right)));
    }
    tail=chunk.subarray(end);
  }
  await processAudio(file.path,args,{signal,seekSec,onData,timeout:1800000});
  signal?.throwIfAborted();
  if(tail.length||!count)throw Error('AUDIO_INCOMPLETE');
  if(!unchanged(file,await inspect(file.path)))throw Error('AUDIO_CHANGED');
  return count;
}

// Bound memory independently of track duration. A longer-than-advertised
// stream doubles bucket width, reducing adjacent pairs without losing extrema.
function envelope(estimate) {
  const peaks=[];
  let width=Math.max(1,Math.ceil((estimate||RATE*10)/MAX_PEAKS)),used=0,min=1,max=-1;
  function emit() {
    if(!used)return;
    peaks.push([min,max]);
    used=0;min=1;max=-1;
    if(peaks.length===MAX_PEAKS){
      for(let i=0;i<MAX_PEAKS;i+=2){
        const a=peaks[i],b=peaks[i+1];
        peaks[i/2]=[Math.min(a[0],b[0]),Math.max(a[1],b[1])];
      }
      width*=2;
      peaks.length=MAX_PEAKS/2;
    }
  }
  return {
    add(l,r){min=Math.min(min,l,r);max=Math.max(max,l,r);if(++used===width)emit();},
    finish(){emit();return peaks;},
  };
}

// A broadband energy rise OR a rise in the pre-emphasized high band can mark
// an attack. The release envelope ignores periodic zero crossings. Stereo
// powers are combined without summing the waveforms (opposite phase is valid).
function attacks() {
  const events=[];
  let power=0,treble=0,prevL=0,prevR=0,env=0,highEnv=0,used=0;
  let first=-1,last=-Infinity,stride=1,candidates=0,pick=null;
  function keep(at,weight) {
    // If a very long performance overflows, retain the strongest onset of
    // each adjacent pair. Do not drop the entire end of the recording.
    if(!pick || weight>pick.weight)pick={at,weight};
    if(++candidates<stride)return;
    events.push(pick);pick=null;candidates=0;
    if(events.length===MAX_ONSETS){
      for(let i=0;i<events.length;i+=2){
        events[i/2]=events[i].weight>=events[i+1].weight?events[i]:events[i+1];
      }
      events.length=MAX_ONSETS/2;
      stride*=2;
    }
  }
  function endBlock() {
    if(!used)return;
    const level=Math.sqrt(power/(2*used)),high=Math.sqrt(treble/(2*used));
    if(first>=0 && level>0.003 && (level>env*1.85 || (high>0.002 && high>highEnv*2.25)) &&
        first-last>RATE*0.04){
      keep(first,Math.max(level-env,high-highEnv));
      last=first;
    }
    env=Math.max(level,env*0.944);
    highEnv=Math.max(high,highEnv*0.944);
    power=treble=used=0;first=-1;
  }
  return {
    add(i,l,r) {
      const dl=l-prevL,dr=r-prevR;
      power+=l*l+r*r;treble+=dl*dl+dr*dr;
      prevL=l;prevR=r;
      if(first<0 && Math.max(Math.abs(l),Math.abs(r))>0.004)first=i;
      if(++used===HOP)endBlock();
    },
    finish(){
      endBlock();
      if(pick)events.push(pick);
      return events.map(e=>e.at);
    },
  };
}

async function analyzeAudio(row,{ffmpeg,signal,onProgress}={}) {
  const report=progress(onProgress,signal);
  report(0);
  const clip=clipOf(row),wave=envelope(clip.estimate),detector=attacks();
  const length=await stream(row,{ffmpeg,signal},clip.first,clip.length,(i,l,r)=>{
    wave.add(l,r);detector.add(i,l,r);
    if((i&16383)===0 && clip.estimate)report(Math.min(0.99,i/clip.estimate));
  });
  const result={duration:length/RATE,peaks:wave.finish(),onsets:detector.finish().map(i=>i/RATE)};
  report(1);
  return result;
}

// One radix-2 transform packs left and right into the real and imaginary
// inputs. Combining powers of conjugate bins recovers mean stereo energy.
function spectrum() {
  const re=new Float64Array(FFT),im=new Float64Array(FFT),rev=new Uint16Array(FFT);
  const cos=new Float64Array(FFT/2),sin=new Float64Array(FFT/2);
  const hann=new Float64Array(FFT),mag=new Float64Array(FFT/2+1);
  const edges=Float64Array.from({length:65},(_,i)=>40*400**(i/64)*FFT/RATE);
  for(let i=0;i<FFT;i++){
    const theta=2*Math.PI*i/FFT;
    rev[i]=(rev[i>>1]>>1) | ((i&1)*(FFT/2));
    hann[i]=0.5-0.5*Math.cos(theta);
    if(i<FFT/2){cos[i]=Math.cos(theta);sin[i]=Math.sin(theta);}
  }
  function at(x) {
    const k=Math.floor(x);
    return mag[k]+(mag[k+1]-mag[k])*(x-k);
  }
  return function bands(pcm,center) {
    for(let i=0;i<FFT;i++){
      const o=(center+i-FFT/2)*2;
      re[rev[i]]=(pcm[o]||0)*hann[i];
      im[rev[i]]=(pcm[o+1]||0)*hann[i];
    }
    for(let size=2;size<=FFT;size*=2){
      const half=size/2,step=FFT/size;
      for(let base=0;base<FFT;base+=size){
        for(let j=0;j<half;j++){
          const a=base+j,b=a+half,twiddle=j*step;
          const x=re[b]*cos[twiddle]+im[b]*sin[twiddle];
          const y=im[b]*cos[twiddle]-re[b]*sin[twiddle];
          re[b]=re[a]-x;im[b]=im[a]-y;
          re[a]+=x;im[a]+=y;
        }
      }
    }
    for(let i=1;i<=FFT/2;i++){
      const k=FFT-i;
      mag[i]=Math.sqrt(re[i]**2+im[i]**2+re[k]**2+im[k]**2)*2/FFT;
    }
    const out=new Float32Array(64);
    for(let i=0;i<64;i++){
      // Interpolate narrow bass bands rather than leaving empty FFT bins.
      const lo=edges[i],hi=edges[i+1];
      let peak=Math.max(at(lo),at(hi));
      for(let j=Math.ceil(lo);j<hi;j++)peak=Math.max(peak,mag[j]);
      out[i]=Math.max(0,Math.min(1,1+Math.log10(Math.max(peak,1e-4))/4));
    }
    return out;
  };
}

// Evidence only. No BPM fallback, phase extrapolation or pulse on silence.
// Require four measured intervals in agreement before reacting to a beat.
function beatStrength(events) {
  let index=-1,last=-Infinity;
  return position=>{
    while(index+1<events.length && events[index+1]<=position){
      index++;
      if(index<4)continue;
      const interval=(events[index]-events[index-4])/4;
      if(interval<RATE*0.24 || interval>RATE)continue;
      let stable=true;
      for(let j=index;j>index-4;j--){
        if(Math.abs(events[j]-events[j-1]-interval)>interval*0.04)stable=false;
      }
      if(stable)last=events[index];
    }
    const elapsed=(position-last)/RATE;
    return elapsed<0.2?Math.exp(-elapsed*20):0;
  };
}

async function analyzeFrames(row,{ffmpeg,signal,onProgress,startSec=0,duration=5,fps=60}={}) {
  if(!Number.isFinite(fps) || fps<1 || fps>120 || !Number.isFinite(duration) || duration<=0 ||
      duration>10 || !Number.isFinite(startSec) || startSec<0 ||
      !Number.isSafeInteger(samples(startSec+duration)))throw Error('AUDIO_RANGE');
  const report=progress(onProgress,signal);
  report(0);
  const clip=clipOf(row),start=samples(startSec);
  if(start>=clip.length || !Number.isSafeInteger(clip.first+samples(startSec+duration)))throw Error('AUDIO_RANGE');
  // Keep up to four seconds of attack history and half a Hann window past
  // the last frame. Align the detector to the same sample grid on every seek.
  const first=Math.max(0,(Math.floor(start/HOP)-Math.ceil((RATE*4+FFT)/HOP))*HOP);
  const last=Math.min(clip.length,samples(startSec+duration)+FFT/2);
  const pcm=new Float32Array((last-first)*2),detector=attacks();
  const length=await stream(row,{ffmpeg,signal},clip.first+first,last-first,(i,l,r)=>{
    pcm[2*i]=l;pcm[2*i+1]=r;detector.add(i,l,r);
    if((i&16383)===0)report(0.25*i/(last-first));
  });
  const available=Math.min(duration,(first+length-start)/RATE);
  if(available<=0)throw Error('AUDIO_RANGE');
  const beat=beatStrength(detector.finish()),bands=spectrum();
  const frames=[],count=Math.ceil(available*fps-1e-9);
  for(let i=0;i<count;i++){
    if((i&7)===0){
      await yieldTask();
      report(0.25+0.75*i/count);
    }
    const time=startSec+i/fps,center=samples(time)-first;
    const left=new Float32Array(256),right=new Float32Array(256);
    let energy=0;
    for(let k=0;k<256;k++){
      const o=(center+k-128)*2;
      left[k]=pcm[o]||0;right[k]=pcm[o+1]||0;
      energy+=left[k]*left[k]+right[k]*right[k];
    }
    frames.push({time,bands:bands(pcm,center),left,right,rms:Math.sqrt(energy/512),beat:beat(center)});
  }
  report(1);
  return frames;
}

module.exports={analyzeAudio,analyzeFrames};
