import {checkDoc,ensure,fromMidi,keyId,quantize,toMidi} from './document.js';
import {groupStems} from './selection.js';
import {cutSong} from './render.js';
import {sha256} from './repository.js';
import {arrange} from './arrangement.js';
import {decodeAsset,pcmRange} from './listening.js';
import {captureBank,chartBytes,estimateWork,masterWav} from './production.js';
import {executeRecipe,recipePlan} from './recipes.js';

export async function prepareRecipe(rendered,options,cfg,{asset,signal,notify,progress,pause,rerun,bridge=window.fuBridge}){
  const {source}=rendered,prepared={},bank=captureBank(options.mode);
  const plan=recipePlan(cfg,options,estimateWork(rendered,options).needs,bank,asset);
  const limit=cfg.budget*1024**2;
  const scope={id:source.id,version:source.version,sha:source.sha256,name:source.name,
    region:source.region,muted:source.muted,clip:await sha256(toMidi(rendered.cut,{format:1}))};
  const encode=doc=>new TextEncoder().encode(JSON.stringify(doc));
  let cut=rendered.cut,clip;
  function current(){
    const song=cutSong(cut,rendered.song.name);
    return {source,cut,song,stems:groupStems(cut),seconds:song.totalSec};
  }
  const run=async({type,preset})=>{
    if(type==='extract'){
      const {from,to}=source.region;
      ensure(to-from<=180&&asset.size<=limit,'clipRange');
      const buffer=await decodeAsset(asset);
      ensure(buffer.duration+.05>=to,'clipRange');
      return pcmRange(buffer,from,to);
    }
    if(type==='transcribe'){
      const id='review-'+keyId();
      const cancel=()=>{void bridge.cancel(id).catch(()=>{});};
      signal.addEventListener('abort',cancel,{once:true});
      try{
        const res=await bridge.reviewClip({id,model:preset,wav:clip});
        signal.throwIfAborted();
        ensure(res.ok&&res.bytes?.length,res.error||'model');
        return new Uint8Array(res.bytes);
      }finally{signal.removeEventListener('abort',cancel);}
    }
    if(type==='correct')return encode(quantize(cut,{step:4,strength:preset==='strict'?1:.65,region:{start:0,end:cut.length}}));
    if(type==='arrange')return encode(arrange(cut,{style:preset,region:{start:0,end:cut.length}}));
    if(type==='chart')return chartBytes(toMidi(cut,{format:1}),{...options,name:source.name||'MIDI'},signal,progress);
    if(type==='render'){
      const work=current(),estimate=estimateWork(work,options);
      ensure(!estimate.error,estimate.error);
      ensure(estimate.wav<=limit,'tooLarge');
      return masterWav(work.song,options,bank,signal,progress);
    }
    throw Error('selectFormat');
  };
  function apply({type,preset},bytes){
    if(type==='extract')clip=bytes;
    else if(type==='transcribe'){
      const doc=fromMidi(bytes,{name:cut.name,model:preset,engine:'review',sourceId:asset.id});
      ensure(doc.tracks.some(t=>t.notes.length),'fewNotes');
      cut=doc;clip=null;
    }else if(type==='chart')prepared.level=bytes;
    else if(type==='render')prepared.wav=bytes;
    else cut=checkDoc(JSON.parse(new TextDecoder().decode(bytes)));
  }
  const {paused}=await executeRecipe({plan,scope,signal,run,apply,notify,pause,rerun,budget:cfg.budget});
  const next=current();
  if(asset&&!(source.inputs||[]).some(a=>a.id===asset.id)){
    const {id,kind,sha256}=asset;
    next.source={...source,inputs:[...(source.inputs||[]),{id,kind,sha256}]};
  }
  return {rendered:next,prepared,bank,paused};
}
