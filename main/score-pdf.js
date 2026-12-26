'use strict';
const fs=require('node:fs/promises');

// PDF.js only reads the xref, page tree and the chosen page streams. Opening a
// large score must not increase the general-purpose binary IPC size limit.
async function pdfRange({path,start=0,end=65536,stamp}={}){
  if(typeof path!=='string'||!/\.pdf$/i.test(path)||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||
      start<0||end<=start||end-start>4*1024*1024)return {error:'range'};
  let file;
  try{
    file=await fs.open(path,'r');
    const st=await file.stat();
    const version=st.size+'-'+st.mtimeMs;
    if(!st.isFile()||start>=st.size||st.size>2147483647)return {error:'range'};
    if(stamp&&version!==stamp)return {error:'changed'};
    const head=Buffer.alloc(1024);
    await file.read(head,0,head.length,0);
    if(!head.includes('%PDF-'))return {error:'pdf'};
    const bytes=Buffer.alloc(Math.min(end,st.size)-start);
    const result=await file.read(bytes,0,bytes.length,start);
    if(result.bytesRead!==bytes.length)return {error:'changed'};
    return {bytes,stamp:version,size:st.size};
  }catch{return {error:'read'};}
  finally{if(file)await file.close().catch(()=>{});}
}
module.exports={pdfRange};
