'use strict';
// All paths and codec arguments here are picked by the host. Frame writes are
// backpressured by the encoder, so a long movie never accumulates in memory.
const {spawn}=require('node:child_process');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const TYPES=['flac','mp3','m4a','aac','ogg','opus'];
const VIDEOS=['mp4','webm'];
const requireOk=(v,m)=>{if(!v)throw Error(m);};

function processJob(control,executable,args,cwd,stream=false) {
  control.check();
  const env={...process.env};
  delete env.IMAGEIO_FFMPEG_EXE;
  const proc=spawn(executable,args,{cwd,windowsHide:true,env,detached:process.platform!=='win32',
    stdio:[stream?'pipe':'ignore','pipe','pipe']});
  control.child=proc;
  let out='',err='';
  if(proc.pid)try{os.setPriority(proc.pid,os.constants.priority.PRIORITY_BELOW_NORMAL);}catch{}
  proc.on('error',e=>{err=e.message;});
  if(proc.stdin)proc.stdin.on('error',e=>{err||=e.message;});
  proc.stdout.setEncoding('utf8').on('data',s=>{out=(out+s).slice(-4096);});
  proc.stderr.setEncoding('utf8').on('data',s=>{err=(err+s).slice(-480);});
  const done=new Promise(resolve=>{
    const timer=setTimeout(()=>control.stop(),6*3600000);
    timer.unref();
    proc.once('close',code=>{
      clearTimeout(timer);
      if(control.child===proc)control.child=null;
      resolve({code,out:out.trim(),err:err.trim()});
    });
  });
  async function finish() {
    const r=await done;
    control.check();
    if(r.code!==0)throw Object.assign(Error('codec'),{detail:r.err});
    return r.out;
  }
  return {proc,done,finish};
}

const python=['-I','-B','-X','utf8','-c'];
const standard=['-hide_banner','-loglevel','error','-nostdin','-xerror','-n','-threads','2'];
const metadata=['-map_metadata','-1','-threads','2'];
const input=['-protocol_whitelist','file,pipe'];
function audioArgs(type,bitrate,bits) {
  const b=String(bitrate)+'k';
  switch(type) {
    case 'flac':return ['-c:a','flac','-sample_fmt',bits===16?'s16':'s32','-compression_level','5'];
    case 'mp3':return ['-c:a','libmp3lame','-b:a',b];
    case 'm4a':return ['-c:a','aac','-b:a',b,'-movflags','+faststart'];
    case 'aac':return ['-c:a','aac','-b:a',b,'-f','adts'];
    case 'ogg':return ['-c:a','libvorbis','-q:a',bitrate>=256?'8':bitrate>=192?'6':'4'];
    case 'opus':return ['-c:a','libopus','-b:a',b];
    default:throw Error('unsupported');
  }
}

class Codecs {
  constructor(job,resolvePython) {
    this.job=job;
    this.resolvePython=resolvePython;
  }
  start(executable,args,stream=false) {
    const work=processJob(this.job.control,executable,args,this.job.stage,stream);
    this.pending=work.done;
    return work;
  }
  async executable(){
    if(!this.ff){
      const ff=await this.start(this.resolvePython(),[...python,
        'import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())']).finish();
      requireOk(path.isAbsolute(ff)&&(await fs.stat(ff)).isFile(),'noEncoder');
      this.ff=ff;
    }
    return this.ff;
  }
  async convert(types) {
    if(!types.length)return;
    const {spec,jobs}=this.job;
    const args=[...standard,...input,'-f','wav','-i',jobs.wav];
    for(const type of types){
      requireOk(TYPES.includes(type),'unsupported');
      args.push('-map','0:a:0',...metadata,...audioArgs(type,spec.kbps,spec.bits),jobs[type]);
    }
    await this.start(await this.executable(),args).finish();
  }
  async beginVideo(types,frames) {
    const {spec,jobs}=this.job;
    requireOk(types.length&&types.every(k=>VIDEOS.includes(k)),'unsupported');
    const {fps,height}=spec;
    requireOk(!this.video&&Number.isSafeInteger(frames)&&frames>0&&frames<=180000,'frames');
    const args=[...standard,'-f','image2pipe','-framerate',String(fps),'-vcodec','png',
      '-protocol_whitelist','pipe','-i','pipe:0',...input,'-f','wav','-i',jobs.wav];
    for(const type of types) {
      args.push('-map','0:v:0','-map','1:a:0',...metadata,'-pix_fmt','yuv420p',
        '-r',String(fps),'-fps_mode','cfr');
      if(type==='mp4')args.push('-c:v','libx264','-preset','veryfast','-crf',String(spec.crf),
        '-c:a','aac','-b:a',spec.kbps+'k','-movflags','+faststart');
      else args.push('-c:v','libvpx-vp9','-deadline','good','-cpu-used','5','-crf',String(spec.crf+9),
        '-b:v','0','-c:a','libopus','-b:a',spec.kbps+'k');
      args.push(jobs[type]);
    }
    this.video={...this.start(await this.executable(),args,true),count:0,frames,height,width:height/9*16};
  }
  async frame(index,bytes) {
    const v=this.video;
    requireOk(v&&index===v.count&&index<v.frames&&bytes.length>=33&&bytes.length<=12*1024**2&&
      bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a'&&
      bytes.readUInt32BE(16)===v.width&&bytes.readUInt32BE(20)===v.height,'frames');
    await new Promise((resolve,reject)=>{
      v.proc.stdin.write(bytes,e=>e?reject(Error('codec')):resolve());
    });
    v.count++;
  }
  async endVideo(){
    const v=this.video;
    requireOk(v&&v.count===v.frames,'frames');
    v.proc.stdin.end();
    await v.finish();
    this.video=null;
  }
  async verify(type,frames) {
    const {jobs}=this.job;
    const args=[...standard,...input,'-i',jobs[type],'-progress','pipe:1','-nostats',
      '-map','0:a:0',...(VIDEOS.includes(type)?['-map','0:v:0']:[]),'-f','null','-'];
    const progress=await this.start(await this.executable(),args).finish();
    requireOk(progress.includes('progress=end'),'codec');
    if(VIDEOS.includes(type)){
      const last=[...progress.matchAll(/^frame=(\d+)/gm)].at(-1);
      requireOk(last&&Number(last[1])===frames,'frames');
    }
  }
  async stems(names) {
    // ZIP_STORED permits streaming stems larger than the JS heap.
    const code=[
      'import os,sys,zipfile',
      'with zipfile.ZipFile("stems.zip","x",allowZip64=True) as z:',
      ' for arg in sys.argv[1:]: z.write(arg,os.path.basename(arg))',
      'with zipfile.ZipFile("stems.zip") as z:',
      ' if len(z.infolist())!=len(sys.argv)-1 or z.testzip() is not None: raise ValueError("invalid stems")',
    ].join('\n');
    await this.start(this.resolvePython(),[...python,code,...names]).finish();
  }
}
module.exports={Codecs,TYPES,VIDEOS,audioArgs};
