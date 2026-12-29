import { mapRecording } from './recording-map.js';
import { decodeScore } from './score.js';
import { autoChart } from './chart.js';

let paused=false, resume;
let source;
async function progress(value){
  self.postMessage({progress:value});
  await new Promise(resolve=>setTimeout(resolve,0));
  if(paused)await new Promise(resolve=>{resume=resolve;});
}
self.onmessage=async ({data})=>{
  if(data.pause!=null){
    paused=data.pause;
    if(!paused){ resume?.();resume=null; }
    return;
  }
  try {
    if(data.bytes){
      source=await decodeScore(data.bytes,data.options,progress);
      if (data.options?.recording) source=await mapRecording(source,data.options.recording);
      self.postMessage({music:source});
    }else if(source){
      const chart=await autoChart(source,data.options,progress);
      self.postMessage({chart});
    }else throw Error('invalid');
  }catch(e){self.postMessage({error:e?.message||'invalid'});}
};
