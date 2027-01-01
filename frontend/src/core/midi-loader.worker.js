import {parsePacket} from './midi-buffers.js';

self.onmessage=({data:{bytes,name,strict}})=>{
  try {
    const {data,transfer}=parsePacket(bytes,{name},strict);
    self.postMessage({data},transfer);
  } catch(error) {
    self.postMessage({error:String(error.message||error)});
  }
};
