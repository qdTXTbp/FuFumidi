'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const models=new Map([
  ['basic','universal'],['miros','universal'],['muscriptor','universal'],['yourmt3','universal'],
  ['piano_pt','piano'],['aria','piano'],['transkun','piano'],['hft','piano'],
]);
function validWav(data){
  if(!(data instanceof Uint8Array)||data.byteLength<=44||data.byteLength>96*1024**2)return false;
  const buf=Buffer.from(data.buffer,data.byteOffset,data.byteLength);
  const ch=buf.readUInt16LE(22),rate=buf.readUInt32LE(24),bits=buf.readUInt16LE(34);
  const size=buf.length-44,frame=ch*bits/8;
  return buf.toString('ascii',0,4)==='RIFF'&&buf.readUInt32LE(4)===buf.length-8&&
    buf.toString('ascii',8,16)==='WAVEfmt '&&buf.readUInt32LE(16)===16&&
    (bits===16||bits===24||bits===32)&&buf.readUInt16LE(20)===(bits===32?3:1)&&
    (ch===1||ch===2)&&rate>=8000&&rate<=192000&&buf.readUInt32LE(28)===rate*frame&&
    buf.readUInt16LE(32)===frame&&buf.toString('ascii',36,40)==='data'&&
    buf.readUInt32LE(40)===size&&size%frame===0&&size<=frame*rate*180;
}
async function reviewClip(input,root,run){
  if(!input||typeof input.id!=='string'||!/^review-[\w-]{1,64}$/.test(input.id)||
    !models.has(input.model)||!validWav(input.wav))return {ok:false,issue:'INVALID_INPUT',error:'invalidClip'};
  // Only a well-formed, bounded PCM/float clip crosses IPC. The caller has no
  // control over the engine input or output path. No plugin sees temporary files.
  let dir;
  try{
    await fs.mkdir(root,{recursive:true});
    dir=await fs.mkdtemp(path.join(path.resolve(root),'review-'));
    const audio=path.join(dir,'clip.wav'),out=path.join(dir,'take.mid');
    await fs.writeFile(audio,input.wav,{flag:'wx'});
    const result=await run({id:input.id,mode:models.get(input.model),model:input.model,model_size:'small',
      perf:'balanced',auto_bpm:false,name:'Review',audio,out});
    if(!result?.ok)return {ok:false,error:result?.error,issue:result?.issue,canceled:!!result?.canceled};
    if(!result.out||path.dirname(path.resolve(result.out))!==dir||!/^take(?:_\d+)?\.mid$/.test(path.basename(result.out)))
      throw Error('invalidClip');
    const stat=await fs.lstat(result.out);
    if(!stat.isFile()||stat.size>16*1024**2||stat.size<14)throw Error('invalidClip');
    const bytes=await fs.readFile(result.out);
    if(bytes.toString('ascii',0,4)!=='MThd')throw Error('invalidClip');
    return {ok:true,bytes,note_count:result.note_count,execution:result.execution,note_evidence:result.note_evidence};
  }catch(err){return {ok:false,error:err.code||err.message};}
  finally{
    if(dir&&path.dirname(dir)===path.resolve(root)&&/^review-[a-zA-Z0-9_-]+$/.test(path.basename(dir)))
      await fs.rm(dir,{recursive:true,force:true,maxRetries:3}).catch(err=>require('./log').write('WARN','review temp',err.code));
  }
}
module.exports={validWav,reviewClip};
