'use strict';
// A pinned, local 7.8.2 portable archive supplies ONLY the CPython runtime.
// The old application's files never become extraction targets. Do not fall
// back to a live installation, a mutable win-unpacked or a network download.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {Readable}=require('node:stream');
const {promisify}=require('node:util');
const yauzl=require('yauzl');

// release/publish-7.8.2/SHA256SUMS.txt, FuFumidi-7.8.2-win-x64-unpacked.zip.
const portableSha256='543e671201124bf52d273820005a1e5a09c18c3c8637a6e83aa41a47d37a1c4f';
const prefix='resources/python/';

function pythonEntry(entry) {
  const name=entry.fileName;
  if(!name.startsWith(prefix)||name.endsWith('/'))return null;
  const type=(entry.versionMadeBy>>>8)===3?(entry.externalFileAttributes>>>16)&0xf000:0;
  if((type&&type!==0x8000)||name.split('/').some(part=>!part||/[\\:\0]|[. ]$/.test(part)||
    /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)||
    /^(?:FuFumidiData|renderer|app\.asar(?:\.unpacked)?|FuFumidi(?:\.update)?\.exe)$/i.test(part))||
    /\.(?:asar|fufu|mid|midi)$/i.test(name))throw Error('Invalid bundled Python entry: '+name);
  return name;
}

async function* range(file,start,end) {
  while(start<end) {
    const data=Buffer.allocUnsafe(Math.min(end-start,256*1024));
    const {bytesRead}=await file.read(data,0,data.length,start);
    if(!bytesRead)throw Error('Truncated portable runtime');
    start+=bytesRead;
    yield data.subarray(0,bytesRead);
  }
}

async function readPython(root,inventory,output) {
  const archive=path.join(root,'release/publish-7.8.2/FuFumidi-7.8.2-win-x64-unpacked.zip');
  if(!fs.lstatSync(archive).isFile()||path.relative(archive,fs.realpathSync.native(archive)))
    throw Error('Expected the local 7.8.2 portable archive without links');
  const file=await fs.promises.open(archive,'r');
  let zip;
  try {
    const initial=await file.stat();
    const digest=crypto.createHash('sha256');
    for await(const bytes of range(file,0,initial.size))digest.update(bytes);
    if(digest.digest('hex')!==portableSha256)throw Error('Unexpected 7.8.2 portable SHA-256');
    // Same positional reader as release-updates.checkPortable. In yauzl 2,
    // fd-slicer marks stored streams destroyed before their last bytes on Node 24.
    const reader=new yauzl.RandomAccessReader();
    reader.read=(buf,offset,length,pos,cb)=>fs.read(file.fd,buf,offset,length,pos,cb);
    reader.createReadStream=({start,end})=>Readable.from(range(file,start,end),{objectMode:false});
    zip=await promisify(yauzl.fromRandomAccessReader)(reader,initial.size,
      {lazyEntries:true,autoClose:false,strictFileNames:true});
    await new Promise((resolve,reject)=>{
      zip.on('error',reject);
      zip.once('end',resolve);
      const visit=async entry=>{
        const name=pythonEntry(entry);
        if(!name)return;
        inventory.reserve(name);
        const stream=await promisify(zip.openReadStream.bind(zip))(entry);
        const hash=crypto.createHash('sha256');
        let fd,bytes=0;
        try {
          if(output)fd=fs.openSync(output(name),'wx');
          for await(const chunk of stream) {
            hash.update(chunk);
            bytes+=chunk.length;
            if(fd!==undefined)fs.writeFileSync(fd,chunk);
          }
        } finally {if(fd!==undefined)fs.closeSync(fd);}
        if(bytes!==entry.uncompressedSize)throw Error('Wrong runtime size: '+name);
        inventory.files.set(name,[bytes,hash.digest('hex')]);
      };
      zip.on('entry',entry=>visit(entry).then(()=>zip.readEntry()).catch(reject));
      zip.readEntry();
    });
    const final=await file.stat();
    if(final.size!==initial.size||final.mtimeMs!==initial.mtimeMs)throw Error('Portable archive changed during assembly');
  } finally {zip?.close();await file.close();}
}

module.exports={readPython,pythonEntry,portableSha256};
