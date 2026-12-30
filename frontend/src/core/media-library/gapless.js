import {inspectFlac} from './flac-frames.js';

// Bounded PCM playback for compatible WAV and FLAC tracks. Sample placement always uses
// the audio graph clock. The main thread can refill early without scheduling
// a transition with a JavaScript timer. Unsupported inputs use HTMLMediaElement.
const HEADER=65536, MAX_RANGE=1024*1024;
const id=(view,at)=>String.fromCharCode(...new Uint8Array(view.buffer,view.byteOffset+at,4));

export function waveInfo(bytes,total) {
  if(!Number.isSafeInteger(total) || total<44 || bytes.byteLength<44)return null;
  const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  if(id(v,0)!=='RIFF'||id(v,8)!=='WAVE')return null;
  let fmt;
  for(let at=12;at+8<=v.byteLength;) {
    const kind=id(v,at), size=v.getUint32(at+4,true), begin=at+8;
    if(begin+size>total)return null;
    if(kind==='fmt ') {
      if(size<16 || begin+size>v.byteLength)return null;
      let tag=v.getUint16(begin,true);
      const channels=v.getUint16(begin+2,true),hz=v.getUint32(begin+4,true);
      const step=v.getUint16(begin+12,true),bits=v.getUint16(begin+14,true);
      if(tag===65534) {
        // WAVE_FORMAT_EXTENSIBLE: reject unknown format GUIDs.
        if(size<40 || v.getUint16(begin+16,true)<22 ||
           v.getUint32(begin+28,true)!==0x00100000 || v.getUint32(begin+32,true)!==0xaa000080 ||
           v.getUint32(begin+36,true)!==0x719b3800)return null;
        tag=v.getUint32(begin+24,true);
      }
      if(channels<1 || channels>2 || hz<8000 || hz>192000 || step!==channels*bits/8 ||
         !(tag===1 && [16,24,32].includes(bits) || tag===3 && bits===32))return null;
      fmt={hz,bits,step,channels,float:tag===3};
    }
    if(kind==='data' && fmt && size>0 && size%fmt.step===0) {
      return {...fmt,begin,frames:size/fmt.step};
    }
    at=begin+size+(size&1);
  }
  return null;
}

export function pcmBuffer(ctx,fmt,bytes) {
  if(!bytes.length || bytes.length%fmt.step || bytes.length>MAX_RANGE)throw Error('PCM_FRAME');
  const frames=bytes.length/fmt.step, v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const buffer=ctx.createBuffer(fmt.channels,frames,fmt.hz);
  for(let channel=0;channel<fmt.channels;channel++) {
    const data=buffer.getChannelData(channel);
    for(let n=0,p=channel*fmt.bits/8;n<frames;n++,p+=fmt.step) {
      if(fmt.bits===16)data[n]=v.getInt16(p,true)/32768;
      else if(fmt.bits===24)data[n]=(v.getUint16(p,true)+(v.getInt8(p+2)<<16))/8388608;
      else if(!fmt.float)data[n]=v.getInt32(p,true)/2147483648;
      else {
        const sample=v.getFloat32(p,true);
        data[n]=Number.isFinite(sample)?sample:0;
      }
    }
  }
  return buffer;
}

export async function readRange(url,offset,length,signal) {
  if(!/^fufu-media:\/\/library\/[0-9a-f]{48}$/.test(url) || !Number.isSafeInteger(offset) ||
    offset<0 || !Number.isSafeInteger(length) || length<=0 || length>MAX_RANGE)throw Error('PCM_RANGE');
  const response=await fetch(url,{headers:{Range:'bytes='+offset+'-'+(offset+length-1)},
    credentials:'omit',cache:'no-store',signal});
  // Never fall back to reading a complete file when a range is ignored.
  if(response.status!==206 || Number(response.headers.get('content-length'))!==length) {
    await response.body?.cancel().catch(()=>{});
    throw Error('PCM_RANGE');
  }
  const bytes=new Uint8Array(await response.arrayBuffer());
  if(bytes.length!==length)throw Error('PCM_INCOMPLETE');
  return bytes;
}

export function pcmEligible(row,prefs,tempo,rate) {
  const format=row?.mime==='audio/wav' && /^pcm_(?:s16|s24|s32|f32)le$/.test(row.codec) ||
    row?.mime==='audio/flac' && row.codec==='flac';
  return format && !!prefs?.gapless && !Number(prefs.fade) && tempo===1 && row.sampleRate===rate &&
    row.startSec==null && row.endSec==null && (row.channels===1 || row.channels===2) && row.size>=44;
}

export async function inspectPcm(url,row,rate,signal,read=readRange) {
  if(row.codec==='flac')return inspectFlac(url,row,rate,signal,read);
  const bytes=await read(url,0,Math.min(HEADER,row.size),signal);
  const fmt=waveInfo(bytes,row.size);
  if(!fmt || fmt.hz!==rate || fmt.channels!==row.channels || fmt.frames<fmt.hz/4)return null;
  return {url,row,fmt};
}

// Only the current and immediately following track may own scheduled nodes.
// A caller owns the current capability; this queue owns and revokes its one
// pending capability until a successful transfer at an audible boundary.
export function createPcmDeck({ctx,input,initial,read=readRange,gain,nextId,prepare,release,
  onAdvance,onEnd,onStatus,onFail}) {
  const hz=ctx.sampleRate;
  const half=Math.floor(hz/2),lead=2.5;
  const events=new EventTarget();
  let active=make(initial,0),next=null,controller=null,failed='',dead=false;
  let pumping=null,ended=false;
  function make(desc,start,at=NaN) {
    const output=ctx.createGain();
    output.gain.value=gain(desc.row);
    output.connect(input);
    return {desc,start,at,output,cursor:start,live:new Set()};
  }
  const duration=t=>t.desc.fmt.frames/hz;
  const atFrame=(t,n)=>t.at+(n-t.start)/hz;
  const until=t=>atFrame(t,t.desc.fmt.frames);
  function time() {
    if(ended)return duration(active);
    const elapsed=Number.isFinite(active.at)?Math.max(0,ctx.currentTime-active.at):0;
    return Math.min(duration(active),active.start/hz+elapsed);
  }
  function disconnect(track) {
    for(const source of track.live) {
      source.onended=null;
      try { source.stop(); } catch {}
      source.disconnect();
    }
    track.live.clear();
    track.output.disconnect();
  }
  function dropNext() {
    if(!next)return;
    disconnect(next);
    release(next.desc.url);
    next=null;
  }
  function reset() {
    controller?.abort();
    controller=null;
    pumping=null;
    failed='';
    dropNext();
    disconnect(active);
  }
  function stopAt(seconds) {
    const desc=active.desc;
    reset();
    active=make(desc,Math.max(0,Math.min(desc.fmt.frames-1,Math.round(seconds*hz))));
    ended=false;
    onStatus('pcm');
  }
  function checkNext() {
    if(!next)return;
    if(nextId()!==next.desc.row.id) {
      dropNext();
      onStatus('pcm');
    }
  }
  function boundary() {
    if(!controller || dead || !Number.isFinite(active.at) || ctx.currentTime+0.5/hz<until(active))return;
    checkNext();
    if(!next || next.cursor===0) {
      reset();
      ended=true;
      onEnd();
      return;
    }
    const prev=active;
    active=next;
    next=null;
    failed='';
    disconnect(prev);
    onAdvance(active.desc,prev.desc);
    onStatus('pcm');
  }
  async function schedule(track,signal) {
    const {fmt,url}=track.desc;
    const n=track.cursor, length=Math.min(half,fmt.frames-n);
    let buffer;
    if(track.desc.decodeBlock) {
      buffer=await track.desc.decodeBlock(ctx,n,length,signal);
      if(signal.aborted || track!==active && track!==next)return;
    } else {
      const bytes=await read(url,fmt.begin+n*fmt.step,length*fmt.step,signal);
      if(signal.aborted || track!==active && track!==next)return;
      buffer=pcmBuffer(ctx,fmt,bytes);
    }
    if(!Number.isFinite(track.at))track.at=Math.ceil((ctx.currentTime+.03)*hz)/hz;
    // Derive all start times from an integer sample index. Never accumulate
    // floating point block lengths or postpone late data past the true clock.
    const when=atFrame(track,n);
    if(when<ctx.currentTime)throw Error('PCM_UNDERRUN');
    const source=ctx.createBufferSource();
    source.buffer=buffer;
    source.connect(track.output);
    track.live.add(source);
    source.onended=()=>{
      source.disconnect();
      track.live.delete(source);
      if(signal.aborted)return;
      boundary();
      if(!signal.aborted)void pump(signal);
    };
    source.start(when);
    track.cursor+=length;
  }
  async function fill(signal) {
    while(!signal.aborted) {
      boundary();
      if(signal.aborted)return;
      checkNext();
      if(Number.isFinite(active.at) && atFrame(active,active.cursor)>ctx.currentTime+lead)return;
      if(active.cursor<active.desc.fmt.frames) {
        await schedule(active,signal);
        continue;
      }
      if(!next) {
        const id=nextId();
        if(!id || id===failed)return;
        const previous=active;
        const candidate=await prepare(id,signal).catch(()=>null);
        if(signal.aborted || active!==previous || id!==nextId()) {
          if(candidate)release(candidate.url);
          return;
        }
        if(!candidate || candidate.fmt.hz!==hz) {
          if(candidate)release(candidate.url);
          failed=id;
          onStatus('fallback');
          return;
        }
        next=make(candidate,0,until(active));
      }
      if(next.cursor>=next.desc.fmt.frames || atFrame(next,next.cursor)>ctx.currentTime+lead)return;
      try { await schedule(next,signal); }
      catch (e) {
        if(signal.aborted)return;
        if(!next)throw e;
        failed=next.desc.row.id;
        dropNext();
        onStatus('fallback');
        return;
      }
      if(next?.cursor)onStatus('armed');
    }
  }
  function pump(signal) {
    if(pumping)return pumping;
    const run=fill(signal).catch(e=>{
      if(!signal.aborted) {
        const position=time();
        reset();
        onFail(position,e);
      }
    }).finally(()=>{if(pumping===run)pumping=null;});
    pumping=run;
    return run;
  }
  async function play() {
    if(dead || controller)return;
    if(ended)stopAt(0);
    controller=new AbortController();
    await pump(controller.signal);
  }
  function pause() {
    if(controller && !dead)stopAt(time());
  }
  function seek(seconds) {
    if(dead)return;
    const resume=!!controller;
    events.dispatchEvent(new Event('seeking'));
    stopAt(Number(seconds)||0);
    events.dispatchEvent(new Event('seeked'));
    if(resume)void play();
  }
  function update() {
    if(dead)return;
    checkNext();
    for(const track of [active,next])if(track)track.output.gain.setTargetAtTime(gain(track.desc.row),ctx.currentTime,.01);
    if(controller)void pump(controller.signal);
  }
  return {
    play,pause,update,seek,
    dispose(){dead=true;reset();},
    get currentTime(){return time();},set currentTime(sec){seek(sec);},
    get duration(){return duration(active);},get paused(){return !controller;},
    get src(){return active.desc.url;},get currentSrc(){return active.desc.url;},
    get ended(){return ended;},get seeking(){return false;},
    addEventListener:events.addEventListener.bind(events),
    removeEventListener:events.removeEventListener.bind(events),
  };
}
