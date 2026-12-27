import {ensureAudio} from '../../audio.js';
import {encodeWav} from '../export_audio.js';
import {renderAudioBuffer} from '../midi_offline.js';
import {clock,ensure,asSong,fromMidi,keyId,lastTick} from './document.js';
import {selectRegion} from './selection.js';
import {readAsset} from './repository.js';
import {metrics,reconcile} from './review.js';

export async function decodeAsset(asset,read=readAsset) {
  const bytes=await read(asset);
  const {ctx}=ensureAudio();
  ensure(bytes.byteLength<=256*1024**2,'tooLarge');
  return ctx.decodeAudioData(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
}
export function wavePeaks(audio,size=4096){
  const count=Math.min(size,audio.length),out=new Float32Array(count);
  for(let c=0;c<audio.numberOfChannels;c++){
    const values=audio.getChannelData(c);
    for(let i=0;i<count;i++){
      const end=Math.floor((i+1)*values.length/count);
      let peak=out[i];
      for(let j=Math.floor(i*values.length/count);j<end;j++)peak=Math.max(peak,Math.abs(values[j]));
      out[i]=peak;
    }
  }
  return out;
}
export function gapIssues(peaks,duration,items){
  if(!peaks?.length||!(duration>0))return [];
  const segments=items.map(i=>[i.sec,i.endSec??i.sec]).sort((a,b)=>a[0]-b[0]);
  const hot=Array.from(peaks).sort((a,b)=>b-a)[Math.floor(peaks.length*.07)]||0;
  const floor=Math.max(.035,hot*.55);
  const step=duration/peaks.length,output=[];
  let next=0,end=-1,prev=-1;
  for(let i=1;i<peaks.length;i++){
    const at=i*step;
    while(next<segments.length&&segments[next][0]<=at+.09)end=Math.max(end,segments[next++][1]);
    if(end<at-.09&&at>prev+.25&&peaks[i]>floor&&peaks[i]>2*peaks[i-1]){
      output.push(at);
      prev=at;
    }
  }
  return output;
}
export function pcmRange(buffer,from,to){
  const rate=buffer.sampleRate;
  const start=Math.max(0,Math.round(from*rate)),end=Math.min(buffer.length,Math.round(to*rate));
  ensure(end>start&&end-start<=rate*180,'clipRange');
  const channels=Math.min(buffer.numberOfChannels,2);
  ensure(channels>0&&(end-start)*channels*3+44<=96*1024**2,'clipRange');
  return encodeWav(Array.from({length:channels},(_,c)=>buffer.getChannelData(c).subarray(start,end)),rate,{bitDepth:24});
}
export async function reviewAudio(buffer,doc,{region,trackId,model='basic',id='review-'+keyId(),bridge=window.fuBridge}){
  const start=performance.now();
  const wav=pcmRange(buffer,region.from,region.to);
  const result=await bridge.reviewClip({id,model,wav});
  if(result?.canceled)throw Error('canceled');
  ensure(result?.ok&&result.bytes?.length,result?.error||'model');
  const proposal=fromMidi(result.bytes,{name:doc.name,engine:'review',model,region,evidenceData:result.note_evidence});
  ensure(proposal.tracks.some(t=>t.notes.length),'fewNotes');
  const align={region,trackId,offset:region.from,pass:id};
  const estimate=reconcile(doc,proposal,{...align,policy:'replace'});
  const scope=d=>trackId?{...d,tracks:d.tracks.filter(t=>t.id===trackId)}:d;
  const report={model,region,trackId,elapsed:Math.round(performance.now()-start),
    agreement:metrics(scope(doc),scope(estimate.doc),region),conflicts:estimate.conflicts.length,device:result.execution?.device||''};
  return {proposal,align,report,bytes:result.bytes};
}

// Both preview sources use the same Web Audio clock. Keeping them running
// during the A/B switch avoids resynchronizing a media element on every click.
export class Listening {
  constructor(tick,end){
    this.tick=tick;this.end=end;this.sources=[];this.gains=[];this.ticket=0;
  }
  stop(){
    this.ticket++;
    cancelAnimationFrame(this.frame);
    for(const src of this.sources){try{src.stop();src.disconnect();}catch{}}
    for(const gain of this.gains)gain?.disconnect();
    this.sources=[];this.gains=[];
  }
  mix(mode,blend=.5){
    this.blend=Math.max(0,Math.min(1,blend));
    this.mode=mode;
    if(!this.ctx)return;
    for(const [i,gain] of this.gains.entries()){
      const level=mode==='both'?Math.sin((i===0?1-this.blend:this.blend)*Math.PI/2):i===0?Number(mode==='source'):Number(mode==='midi');
      if(gain)gain.gain.setTargetAtTime(level,this.ctx.currentTime,.009);
    }
  }
  async play(doc,{region,muted=[],audio=null,mode='midi',from=region.from,loop=false,voice='auto',blend=.5}){
    this.stop();
    const epoch=this.ticket,ctx=ensureAudio().ctx;
    this.ctx=ctx;this.mode=mode;this.blend=blend;
    await ctx.resume();
    const time=clock(doc),full=time.sec(lastTick(doc));
    const stop=Math.min(full,region.to,loop?region.from+180:from+180);
    if(from>=stop||from<region.from)from=region.from;
    const begin=loop?region.from:from;
    ensure(stop>begin,'range');
    const length=stop-begin;
    const start=time.tick(begin),end=time.tick(stop);
    const clip=selectRegion(doc,{start,end},{muted,keepLength:true});
    const check=()=>{if(epoch!==this.ticket)throw Error('canceled');};
    check();
    const midi=await renderAudioBuffer(asSong(clip),{rate:ctx.sampleRate,endSec:length,mode:voice,checkCancelled:check});
    check();
    const when=ctx.currentTime+.032;
    const startAt=(buf,index,offset)=>{
      if(!buf||offset+from-begin>=buf.duration)return;
      const src=ctx.createBufferSource(),gain=ctx.createGain();
      src.buffer=buf;src.connect(gain);gain.connect(ctx.destination);
      this.sources.push(src);this.gains[index]=gain;
      gain.gain.value=0;
      if(loop&&offset+length<=buf.duration+.00001){
        src.loop=true;src.loopStart=offset;src.loopEnd=offset+length;
        src.start(when,offset+from-begin);
      }else src.start(when,offset+from-begin,stop-from);
    };
    startAt(audio,0,begin);startAt(midi,1,0);
    this.mix(this.mode,this.blend);
    const update=()=>{
      if(epoch!==this.ticket)return;
      const elapsed=Math.max(0,ctx.currentTime-when)+from-begin;
      if(!loop&&elapsed>=length){this.stop();this.end(stop,stop<Math.min(full,region.to)-.002);return;}
      this.tick(begin+elapsed%length);
      this.frame=requestAnimationFrame(update);
    };
    update();
  }
}
