import {catalog,catalogId} from '../transcribe-models.js';
import {fromMidi,clock,keyId,measures,reviewTimeline} from './document.js';
import {noteIssues} from './review.js';
import {wavePeaks,gapIssues,reviewAudio,decodeAsset} from './listening.js';
import {limitsFor,allowedPart,groupFor} from './instruments.js';
import {cacheInspection,readSource} from './repository.js';

export const inspectionModels=[...catalog.universal,...catalog.piano].flatMap(([id,name])=>
  id==='muscriptor'?['small','medium','large'].map(size=>({id,size,key:id+'_'+size,name:name+' '+size})):
    [{id,key:id,name}]);
export function auxiliary(cfg,installed){
  const manual=cfg.review_model||'auto';
  const usable=m=>m&&installed[catalogId(m.id,m.size)]===true;
  if(manual!=='auto'){
    const m=inspectionModels.find(x=>x.key===manual);
    return usable(m)?m:null;
  }
  const piano=cfg.mode==='piano'||cfg.muscriptor_instruments==='acoustic_piano';
  const order=piano?['transkun_v2_aug','piano_pt','transkun','aria','piano_onnx','hft','dettato']:
    ['muscriptor_small','dettato','miros','yourmt3','muscriptor_medium','muscriptor_large'];
  return order.map(k=>inspectionModels.find(m=>m.key===k)).find(m=>m.id!==cfg.model&&usable(m))||null;
}

// Split on source seconds, with extra context available to the model but outside the writable interval.
export function inspectionWindows(doc,audio,mode='smart',instruments=''){
  const duration=audio.duration,time=clock(doc),bars=measures(reviewTimeline(doc,duration));
  const plan=[],allowed=limitsFor(instruments);
  const tracks=doc.tracks.filter(t=>!t.locked&&allowedPart(t,allowed)&&t.notes.length);
  if(!tracks.length||!duration)return [];
  const add=(from,to,reason,trackId='')=>{
    const start=time.tick(from),end=time.tick(to);
    if(end<=start)return;
    plan.push({reason,trackId,region:{start,end,from:time.sec(start),to:time.sec(end),first:bars.indexAt(start)+1,last:bars.indexAt(end-1)+1}});
  };
  if(mode==='full'){
    for(let at=0;at<duration;at+=45)add(at,Math.min(duration,at+45),'full');
    return plan;
  }
  if(mode!=='smart')return [];
  const items=noteIssues({...doc,tracks});
  const risks=[];
  for(const i of items){
    if(i.locked)continue;
    const reason=i.reasons.find(k=>k!=='offGrid');
    if(reason)risks.push({at:i.sec,track:i.track,reason,weight:reason==='low'?4:2});
  }
  const peaks=wavePeaks(audio,Math.min(256000,Math.max(64,Math.ceil(duration*80))));
  for(const at of gapIssues(peaks,duration,items))risks.push({at,reason:'gap',weight:3});
  for(const tr of tracks){
    // Piano and guitar often have matching attacks despite incompatible labels.
    // Probe a single representative excerpt, retaining the original program.
    if (doc.source?.model==='muscriptor' && !allowed && !tr.implicitProgram &&
        ['acoustic_guitar','clean_electric_guitar','acoustic_piano'].includes(groupFor(tr)) &&
        tr.notes.length>=3 && !tr.notes.some(n=>n.locked)) {
      const j=Math.min(tr.notes.length-2,Math.max(1,Math.floor(tr.notes.length/2)));
      risks.push({at:time.sec(tr.notes[j].start),track:tr.id,reason:'timbre',weight:1});
    }
    // A small part amid other instruments can be a brief timbre swap. It is only a cue for review.
    if(tracks.length>1 && tr.notes.length<=4 && !tr.isDrum && groupFor(tr)){
      risks.push({at:time.sec(tr.notes[0].start),track:tr.id,reason:'timbre',weight:2});
    }
  }
  risks.sort((a,b)=>b.weight-a.weight||a.at-b.at);
  for(const r of risks){
    if(r.at>=duration||plan.some(p=>p.region.from<=r.at&&r.at<p.region.to))continue;
    const span=r.reason==='timbre'?4:2;
    add(Math.max(0,r.at-span),Math.min(duration,r.at+span+1),r.reason,r.track);
    if(plan.length===3)break;
  }
  return plan.sort((a,b)=>a.region.from-b.region.from);
}

let serial=Promise.resolve();
export function inspectTake(options){
  const job=serial.then(()=>inspect(options));
  serial=job.catch(()=>{});
  return job;
}
async function inspect({cfg,item,bytes,evidence,installed,bridge,canceled,update,read=readSource,save=cacheInspection}){
  const mode=cfg.review_mode||'smart';
  if(mode==='manual')return {mode,state:'manual'};
  if(canceled())return {mode,state:'canceled'};
  const aux=auxiliary(cfg,installed);
  if(!aux)return {mode,state:'unavailable'};
  // Bound the secondary pass separately so a very long recording still has a usable primary take.
  if((item.duration||0)*Math.max(8000,item.sampleRate||48000)*Math.min(2,item.channels||2)*4>384*1024**2)
    return {mode,state:'tooLarge'};
  const doc=fromMidi(bytes,{model:cfg.model,engine:cfg.mode,evidenceData:evidence});
  const audio=await decodeAsset(item,()=>read(item.path,'audio'),item.sampleRate);
  const instruments=cfg.muscriptor_instruments||'';
  const windows=inspectionWindows(doc,audio,mode,instruments);
  if(!windows.length)return {mode,state:'clear'};
  const key='review-'+keyId(),results=[],stats={mode,key,aux:aux.key,total:windows.length,count:0,elapsed:0,conflicts:0,voices:0};
  let used=0;
  for(const [index,part] of windows.entries()){
    if(canceled())break;
    const id='review-'+keyId();
    update({id,index:index+1,total:windows.length,aux:aux.name});
    try{
      const result=await reviewAudio(audio,doc,{...part,model:aux.id,modelSize:aux.size,context:1.25,instruments,bridge,id});
      if(canceled())break;
      const {report,bytes,evidence}=result;
      used+=bytes.byteLength+JSON.stringify(evidence||{}).length*2;
      if(used>8*1024**2){stats.error='tooLarge';break;}
      results.push({reason:part.reason,report,bytes,evidence});
      stats.count++;stats.elapsed+=report.elapsed;stats.conflicts+=report.conflicts;
      if(report.voiceDifference)stats.voices++;
    stats.device=report.device;
    }catch(e){
      stats.error=String(e.message||e).slice(0,180);
      if(!['fewNotes','incompatible'].includes(e.message))break;
    }
  }
  if(results.length)await save(key,results);
  stats.state=canceled()?'canceled':stats.error?'partial':'ready';
  return stats;
}
