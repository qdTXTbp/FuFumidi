// Only source-relative seconds enter this module. A cue offset belongs to
// the database/decoder. Neither the renderer nor a MIDI time map adds it.
export const audioVisuals = Object.freeze([
  ['bars','柱状频谱'],['ring','环形频谱'],['waterfall','频谱瀑布'],['wave','双声道波形'],
  ['pulse','节奏粒子'],['sleeve','动态封面'],['lyrics','歌词'],
]);
export const visualId = mode => audioVisuals.some(([key])=>key===mode) ? mode : 'bars';
export const videoRoute = (row,linked=false) => ({
  path:'/transcode',query:{tab:'convert',audio:row.id,...(linked?{linked:'1'}:{})},
});

const hz=48000;
export function audioVideoWindow(row,start,end,rate=1,clock=null) {
  if (!row?.id || row.legacy || ![row.duration,start,end,rate].every(Number.isFinite) ||
      start<0 || start>=end || end>row.duration+1e-6 || rate<.25 || rate>4 ||
      (clock && clock.record?.audioId!==row.id)) throw RangeError('AUDIO_RANGE');
  const length=Math.round((end-start)*hz/rate);
  if (!Number.isSafeInteger(length) || length<1) throw RangeError('AUDIO_RANGE');
  const audioTime = seconds => Math.min(end, start+Math.max(0,Math.min(seconds,(length-1)/hz))*rate);
  return Object.freeze({
    length,sampleRate:hz,audioTime,seconds:length/hz,
    mux:Object.freeze({localAudio:Object.freeze({id:row.id,startSec:start,rate})}),
    at:seconds=>mediaPosition(clock,audioTime(seconds)),
  });
}

export function mediaPosition(clock, time) {
  if(!clock)return {time,sec:time,tick:0,outside:false};
  const pos=clock.position(time);
  return pos ? {time,sec:pos.sec,tick:pos.tick,outside:false} : {time,sec:null,tick:null,outside:true};
}

// At most two four-second pages, with two seconds of history in each.
// Requests are sequential even when a user scrubs back and forth. The latest
// seek replaces older waiting seeks. No per-frame IPC or full-track buffer.
const span=4, historySec=2;
export function signalPages(bridge, row, frequency=60) {
  if(!row?.id || !Number.isFinite(row.duration) || row.duration<=0 || !Number.isInteger(frequency) ||
      frequency<1 || frequency>120) throw RangeError('AUDIO_RANGE');
  const cache=new Map();
  let pending=null, latest=0, closed=false;
  const pageFor=t=>Math.floor(Math.min(Math.max(0,t),Math.max(0,row.duration-1/hz))/span);
  const stop=()=>new DOMException('Signal analysis canceled','AbortError');
  const fetch=async page=>{
    const start=Math.max(0,page*span-historySec);
    const end=Math.min(row.duration,(page+1)*span);
    const frames=await bridge.frames(row.id,start,end-start,frequency);
    if(closed)throw stop();
    if(!Array.isArray(frames)||!frames.length)throw Error(frames?.error||'AUDIO_RANGE');
    cache.set(page,{start,frames});
    while(cache.size>2)cache.delete(cache.keys().next().value);
  };
  function read(time) {
    const data=cache.get(pageFor(time));
    if(!data)return null;
    const index=Math.min(data.frames.length-1,Math.max(0,Math.floor((time-data.start)*frequency+1e-6)));
    const point=data.frames[index];
    // Never stretch the last audible transient across a truncated source.
    if(time-point.time>1/frequency+1/hz)throw Error('AUDIO_RANGE');
    const history=[];
    for(let i=0;i<historySec*30;i++) {
      const at=index-Math.round(i*frequency/30);
      if(at<0)break;
      history.push(data.frames[at].bands);
    }
    return {...point,time,history};
  }
  async function ensure(time) {
    if(closed)throw stop();
    if(!Number.isFinite(time) || time<0 || time>row.duration+1e-6)throw RangeError('AUDIO_RANGE');
    const id=++latest, page=pageFor(time);
    while(!cache.has(page)) {
      if(pending) {
        const same=page===pending.page;
        try{await pending.task;}catch(e){if(same || closed)throw e;}
        if((id!==latest && !cache.has(page)) || closed)throw stop();
      }else{
        const task=fetch(page).finally(()=>{pending=null;});
        pending={task,page};
        await task;
      }
    }
    return read(time);
  }
  return {read,ensure,dispose(){
    if(closed)return;
    closed=true;latest++;cache.clear();
    if(pending)void bridge.cancel('frames').catch(()=>{});
  }};
}

// Own a short-lived media lease only for the render page. Opening a video
// preview must never abort a library preload, rhythm playback or another tab.
export function videoPreview(bridge,media=()=>new Audio()) {
  let closed=false, cancel, element, token, opening=false;
  function release(){
    if(element){
      element.onended=element.onerror=element.onloadedmetadata=null;
      element.pause();element.removeAttribute('src');element.load();element=null;
    }
    if(token){void bridge.close(token).catch(()=>{});token='';}
  }
  const abort=()=>new DOMException('Preview stopped','AbortError');
  async function prepare(id,start,rate) {
    for(const force of [false,true]){
      if(closed)throw abort();
      opening=true;
      const lease=await bridge.open(id,force,'video').finally(()=>{opening=false});
      if(!lease?.url)throw Error(lease?.error||'AUDIO_MISSING');
      token=lease.url;
      if(closed){release();throw abort();}
      try{
        const el=element=media();
        el.crossOrigin='anonymous';el.preload='auto';el.preservesPitch=true;
        await new Promise((resolve,reject)=>{
          function complete(err){
            clearTimeout(timer);el.onloadedmetadata=el.onerror=el.oncanplay=null;cancel=null;
            if(err)reject(err);else resolve();
          }
          const timer=setTimeout(()=>complete(Error('AUDIO_TIMEOUT')),18000);
          cancel=()=>complete(abort());
          el.onloadedmetadata=()=>{
            try{el.currentTime=start;el.playbackRate=rate;}catch(e){complete(e);}
          };
          el.oncanplay=()=>{if(!el.seeking)complete();};
          el.onerror=()=>complete(Error('AUDIO_DECODE'));
          el.src=lease.url;
        });
        if(closed)throw abort();
        return el;
      }catch(e){
        release();if(closed || force || lease.decoded)throw e;
      }
    }
  }
  return {prepare,close(){
    if(closed)return;
    closed=true;cancel?.();release();
    if(opening)void bridge.cancel('video').catch(()=>{});
  }};
}
