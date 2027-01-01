import {parseMidi,buildSong} from './midi.js';
import {decodePacket} from './midi-buffers.js';

export const WORKER_BYTES=192*1024;
export async function loadMidi(bytes,name,{signal,strict=false,createWorker}={}) {
  if(signal?.aborted)throw new DOMException('Cancelled','AbortError');
  const local=()=>({song:buildSong(parseMidi(bytes,{strict}),{name})});
  if(bytes.byteLength<WORKER_BYTES || (!createWorker&&typeof Worker==='undefined'))return local();
  let worker;
  try{
    worker = createWorker ? createWorker() : new Worker(new URL('./midi-loader.worker.js',import.meta.url),{type:'module'});
  }catch{return local();}
  let data;
  try{
    data=await new Promise((resolve,reject)=>{
      function finish(result) {
        signal?.removeEventListener('abort',abort);
        worker.terminate();
        result();
      }
      const abort=()=>finish(()=>reject(new DOMException('Cancelled','AbortError')));
      signal?.addEventListener('abort',abort,{once:true});
      worker.onmessage=({data:packet})=>finish(()=>packet.error?reject(new Error(packet.error)):resolve(packet.data));
      worker.onerror=worker.onmessageerror=e=>{
        e.preventDefault?.();
        finish(()=>resolve(null));
      };
      // Do not detach the original library bytes. Buffer.slice() can alias.
      try{
        const copy=new Uint8Array(bytes);
        worker.postMessage({bytes:copy,name,strict},[copy.buffer]);
      }catch{finish(()=>resolve(null));}
    });
  }finally{worker=null;}
  if(signal?.aborted)throw new DOMException('Cancelled','AbortError');
  return data?decodePacket(data,signal):local();
}
