'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const models=new Map([
  ['miros','universal'],['muscriptor','universal'],['yourmt3','universal'],['dettato','universal'],
  ['piano_pt','piano'],['aria','piano'],['transkun','piano'],['transkun_v2_aug','piano'],['hft','piano'],['piano_onnx','piano'],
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
    !models.has(input.model)||!validWav(input.wav)||
    (input.modelSize!=null&&!['small','medium','large'].includes(input.modelSize))||
    (input.instruments!=null&&(typeof input.instruments!=='string'||input.instruments.length>1024||!/^[a-z_, ]*$/.test(input.instruments)))||
    (input.sampleRate!=null&&input.sampleRate!==Buffer.from(input.wav.buffer,input.wav.byteOffset,input.wav.byteLength).readUInt32LE(24)))return {ok:false,issue:'INVALID_INPUT',error:'invalidClip'};
  // Only a well-formed, bounded PCM/float clip crosses IPC. The caller has no
  // control over the engine input or output path. No plugin sees temporary files.
  let dir;
  try{
    await fs.mkdir(root,{recursive:true});
    dir=await fs.mkdtemp(path.join(path.resolve(root),'review-'));
    const audio=path.join(dir,'clip.wav'),out=path.join(dir,'take.mid');
    await fs.writeFile(audio,input.wav,{flag:'wx'});
    const result=await run({id:input.id,mode:models.get(input.model),model:input.model,model_size:input.modelSize||'small',
      ...(input.model==='muscriptor'&&input.instruments?{muscriptor_instruments:input.instruments}:{}),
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

// Only the main process chooses the destination. At most 15 s of 48 kHz stereo
// PCM are returned; the original recording is never sent over the bridge.
function validPreview(data) {
  if (data.length < 48 || data.toString('ascii',0,4) !== 'RIFF' ||
      data.readUInt32LE(4) !== data.length-8 || data.toString('ascii',8,12) !== 'WAVE') return false;
  let fmt = false;
  // FFmpeg can add a LIST chunk. Skip ancillary chunks with RIFF padding.
  for (let pos=12; pos+8<=data.length;) {
    const id=data.toString('ascii',pos,pos+4), n=data.readUInt32LE(pos+4);
    pos+=8;
    if (pos+n > data.length) return false;
    if (id==='fmt ') {
      if (n!==16 || data.readUInt16LE(pos)!==1 || data.readUInt16LE(pos+2)!==2 ||
          data.readUInt32LE(pos+4)!==48000 || data.readUInt32LE(pos+8)!==192000 ||
          data.readUInt16LE(pos+12)!==4 || data.readUInt16LE(pos+14)!==16) return false;
      fmt=true;
    }
    if (id==='data') return fmt && n>0 && n%4===0 && n<=48000*4*15 && pos+n===data.length;
    pos+=n+(n%2);
  }
  return false;
}
async function previewAudio(source, start, root, spawnEngine) {
  if (typeof source !== 'string' || !path.isAbsolute(source) ||
      !/\.(wav|mp3|flac|m4a|aac|ogg|oga|opus|wma|mp4|mkv|avi|mov|webm|aiff?|caf)$/i.test(source) ||
      !Number.isFinite(start) || start < 0 || start > 86400) return null;
  let dir, target;
  try {
    if (!(await fs.stat(source)).isFile()) return null;
    await fs.mkdir(root, {recursive:true});
    dir=await fs.mkdtemp(path.join(path.resolve(root),'audition-'));
    target=path.join(dir,'sample.wav');
    const ok=await new Promise((resolve,reject) => {
      spawnEngine(['--preview',source,target,String(start)],{
        script:'audio_probe.py',timeoutMs:25000,
        onDone:(code,res)=>resolve(code===0 && res?.result?.ok),
        onError:reject
      });
    });
    if (!ok) return null;
    const st=await fs.lstat(target);
    if (!st.isFile() || st.size<45 || st.size>48000*4*15+4096) return null;
    const data=await fs.readFile(target);
    return validPreview(data) ? data : null;
  } catch { return null; }
  finally {
    if (target) await fs.unlink(target).catch(err=>{ if(err.code!=='ENOENT') require('./log').write('WARN','preview clip',err.code); });
    if (dir) await fs.rmdir(dir).catch(err=>require('./log').write('WARN','preview cleanup',err.code));
  }
}
module.exports={validWav,reviewClip,previewAudio};
