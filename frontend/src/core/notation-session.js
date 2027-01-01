import { packNotation } from './notation-data.js';

function cancelled(){return new DOMException('Cancelled','AbortError');}
const createWorker=()=>new Worker(new URL('./notation.worker.js',import.meta.url),{type:'module'});

// One worker request in flight. The caller replaces its desired window when
// scrolling. Preview and print never share an active Verovio instance.
export function createNotationSession(makeWorker=createWorker){
  let worker,source,revision,preparing,reply,queue=Promise.resolve(),epoch=0;
  function stop(cause=cancelled()){
    epoch++;
    preparing?.abort();
    preparing=null;
    worker?.terminate();worker=source=undefined;
    if(reply)reply(null,cause);
    queue=Promise.resolve();
  }
  function rpc(data,transfer=[],valid=()=>true){
    const version=epoch;
    const result=queue.then(()=>new Promise((resolve,reject)=>{
      if(version!==epoch||!valid()){reject(cancelled());return;}
      const host=worker??=makeWorker();
      const timeout=setTimeout(()=>stop(Error('Notation worker timeout')),120000);
      reply=(value,error)=>{
        clearTimeout(timeout);
        host.onmessage=host.onmessageerror=host.onerror=null;
        reply=null;
        if(error)reject(error);
        else if(value.error)reject(Error(value.error));
        else resolve(value);
      };
      host.onerror=e=>{e.preventDefault();stop(Error(e.message||'Notation worker unavailable'));};
      host.onmessageerror=()=>stop(Error('Notation worker data'));
      host.onmessage=e=>reply(e.data);
      try{host.postMessage(data,transfer);}catch(error){stop(error);}
    }));
    queue=result.catch(()=>{});
    return result;
  }
  async function configure(song,settings,options,print=false) {
    if(preparing||source&&source!==song)stop();
    const abort=preparing=new AbortController();
    try{
      const start=performance.now();
      const version=song.studioRev||0;
      const packet=source!==song||revision!==version?await packNotation(song,abort.signal):null;
      abort.signal.throwIfAborted();
      const packMs=performance.now()-start;
      const key=JSON.stringify(settings);
      const url=options?new URL('./vendor/verovio-toolkit-wasm.js',document.baseURI).href:null;
      const result=await rpc({op:'configure',data:packet?.data,settings,key,url,options,print},packet?.transfer);
      abort.signal.throwIfAborted();
      source=song;revision=version;
      return {...result,packMs,transferBytes:packet?.bytes||0};
    } finally {if(preparing===abort)preparing=null;}
  }
  async function page(index,valid){
    const {bytes,...page}=await rpc({op:'view',index},[],valid);
    return {...page,svg:new TextDecoder().decode(bytes)};
  }
  return {configure,page,rpc,stop};
}

// Print reflows the whole document in bounded sections, counting real
// physical pages, not preview placeholders. Each sheet is pulled only after
// the previous page has been acknowledged by the transactional writer.
export async function printDocument(session,song,settings,options,signal,report){
  const {breaks}=await session.configure(song,settings,options,true);
  const sections=[];
  for(let index=0;index<breaks.length-1;index++){
    signal.throwIfAborted();
    const {count}=await session.rpc({op:'count',index});
    report(index+1,breaks.length-1);
    for(let n=1;n<=count;n++)sections.push([index,n]);
    if(sections.length>10000)throw new RangeError('PDF / PNG · 10000');
  }
  return {length:sections.length,async get(i){
    signal.throwIfAborted();
    const [index,sheet]=sections[i];
    const {bytes}=await session.rpc({op:'sheet',index,sheet});
    return new TextDecoder().decode(bytes);
  }};
}
