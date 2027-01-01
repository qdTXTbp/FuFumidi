'use strict';
// Regenerate from a user-selected, locally verified MuScriptor installation.
// No network access and no model binary included in the generated catalog.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const known = {
  small:[411888600,'bbd482c786b895cf7d8f44185073d951adae2ebb8a66f82ca84cd1f84569549c'],
  medium:[1228144472,'ac80adbdf85d87231735fd948af7013441c0afced316c4e9067fd5d8a7fb97ec'],
  large:[5465642136,'ac4eb6ea87dfc26b6ca6b954c6b967ab87ad4c7d08e078b25214f13ed051f397'],
};
const chunk=25*1024*1024;
function catalog(root) {
  const out={};
  const buffer=Buffer.alloc(chunk);
  for(const [key,[size,sha256]] of Object.entries(known)){
    const file=path.join(root,key,'model.safetensors');
    const whole=crypto.createHash('sha256'),digests=[];
    const fd=fs.openSync(file,'r');
    try{
      if(fs.fstatSync(fd).size!==size)throw Error('unexpected length: '+key);
      for (let offset=0;offset<size;offset+=chunk) {
        const length=Math.min(chunk,size-offset);
        let read=0;
        while(read<length){
          const n=fs.readSync(fd,buffer,read,length-read,offset+read);
          if(!n)throw Error('truncated volume');
          read+=n;
        }
        const slice=buffer.subarray(0,length);
        whole.update(slice);
        digests.push(crypto.createHash('sha256').update(slice).digest('hex'));
      }
    }finally{fs.closeSync(fd);}
    if(whole.digest('hex')!==sha256)throw Error('digest mismatch: '+key);
    out[key]={model:'model.safetensors',size,sha256,parts:digests.length,chunk,digests};
  }
  return out;
}
if(require.main===module){
  if(!process.argv[2])throw Error('Expected MuScriptor model folder');
  process.stdout.write(JSON.stringify(catalog(process.argv[2]),null,2)+'\n');
}
module.exports={known,catalog};
