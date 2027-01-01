'use strict';
const {directMediaPath}=require('./direct-media-path');
const fs=require('node:fs'), fsp=fs.promises, path=require('node:path');
const {spawn}=require('node:child_process');
const {createHash,randomUUID}=require('node:crypto');
const {pipeline}=require('node:stream/promises');
const {probeWave}=require('./audio-wave-info');
const {mediaSpaceBudget}=require('./runtime-budget');
const {CACHE_BYTES,permits,fallbackPlan,createRangeDecoder}=require('./audio-ranges');
const EXT='mp3 wav wave flac m4a m4b aac ogg oga opus alac aif aiff aifc ape wma wv wavpack caf dsf dff dts ac3 mka weba'.split(' ');
const TYPES='mp3,wav,flac,mov,mp4,m4a,3gp,3g2,mj2,aac,ogg,aiff,ape,asf,wv,caf,dsf,iff,dts,ac3,matroska,webm';
const options=['-hide_banner','-nostdin','-threads','2','-max_alloc','134217728','-protocol_whitelist','file,pipe','-format_whitelist',TYPES];
const MiB=1024**2;
function audioFile(file){
  return EXT.includes(path.extname(file).slice(1).toLowerCase());
}
function validPath(file){
  return typeof file==='string' && path.isAbsolute(file) && !/^(?:\\\\|\/\/)/.test(file)
    && !/[\0\r\n]/.test(file) && !(process.platform==='win32' && /:/.test(file.slice(2)));
}
async function inspect(file) {
  if (!validPath(file) || !audioFile(file)) throw Error('AUDIO_PATH');
  const p=path.resolve(file);
  const st=await fsp.lstat(p);
  if (!st.isFile() || st.size < 12 || !Number.isSafeInteger(st.size) || st.isSymbolicLink()) throw Error('AUDIO_INVALID');
  const actual=await fsp.realpath(p);
  if (!validPath(actual) || !directMediaPath(p,actual)) throw Error('AUDIO_PATH');
  return {path:actual,size:st.size,mtimeMs:st.mtimeMs,ino:st.ino,dev:st.dev};
}
function keyOf(file){return process.platform==='win32'?path.resolve(file).toLowerCase():path.resolve(file);}
function unchanged(a,b){return a?.size===b.size && a.mtimeMs===b.mtimeMs && a.ino===b.ino && a.dev===b.dev;}
async function fingerprint(file,signal) {
  const hash=createHash('sha256');
  await pipeline(fs.createReadStream(file,{highWaterMark:256*1024}),hash,{signal});
  return hash.digest('hex');
}
function run(exe,args,{signal,timeout=15000,max=256*1024,onData}={}) {
  signal?.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const env={...process.env};
    delete env.IMAGEIO_FFMPEG_EXE;
    const child=spawn(exe,args,{stdio:['ignore','pipe','pipe'],windowsHide:true,env,signal});
    let size=0,stderr='',failure;
    const stdout=[], timer=setTimeout(()=>{failure=Error('AUDIO_TIMEOUT');child.kill();},timeout);
    child.stderr.setEncoding('utf8');
    child.stderr.on('data',b=>{if(stderr.length<128*1024)stderr+=b;});
    child.stdout.on('data',b=>{
      if(failure||signal?.aborted)return;
      try {
        if(onData){onData(b);return;}
        size+=b.length;
        if(size>max)throw Error('AUDIO_LIMIT');
        stdout.push(b);
      }catch(e){failure=e;child.kill();}
    });
    child.on('error',err=>{failure=err;});
    child.once('close',code=>{
      clearTimeout(timer);
      // The process may have exited before its last pipe buffer is read.
      // In that case spawn cannot signal the child or emit an AbortError.
      if(signal?.aborted)return reject(signal.reason);
      if(failure) return reject(failure);
      if(code!==0){
        // 解码失败必须留痕：stderr 尾部是定位 flac/容器兼容性的唯一线索。
        try{console.error('[audio-probe] ffmpeg exit '+code+' :: '+String(stderr).slice(-600));}catch(_){/* 日志失败不影响结果 */}
        return reject(Error('AUDIO_DECODE'));
      }
      resolve({bytes:Buffer.concat(stdout),stderr});
    });
  });
}

function readProbe(report) {
  const lines=String(report).split(/\r?\n/);
  const container=report.match(/^Input #0, ([\w,]+), from /m)?.[1]?.split(',')[0];
  const line=lines.find(s=>/^  Stream #0:\d+.*?: Audio: /.test(s)) || '';
  const audio=line.match(/: Audio: ([\w]+).*?, (\d+) Hz, ([^,]+),\s*([^,]+)/);
  if(!container || !audio) throw Error('AUDIO_STREAM');
  const [,codec,hz,layout,sampleFmt]=audio, sampleRate=Number(hz);
  const channels=layout==='mono'?1:layout==='stereo'?2:Number(layout.match(/^(\d+) channels/)?.[1])||
    (layout.match(/^\d+\.\d+/)?.[0].split('.').reduce((x,n)=>x+Number(n),0)||0);
  const bits=codec.startsWith('dsd')?1:Number(sampleFmt.match(/\((\d+) bit\)/)?.[1] ||
    (/^(?:pcm_|alac|flac|wavpack|ape)/.test(codec)?(sampleFmt.match(/(\d+)/)?.[1] || (sampleFmt.startsWith('flt')?32:0)):0));
  const duration=lines.find(s=>/^  Duration: /.test(s))||'';
  const match=duration.match(/(\d+):(\d+):(\d+\.\d+)/);
  const dur=match ? Number(match[1])*3600+Number(match[2])*60+Number(match[3]) : 0;
  const bitrate=Number(duration.match(/bitrate: (\d+) kb\/s/)?.[1])||0;
  const codecStart=Number(duration.match(/start: ([-\d.]+)/)?.[1])||0;
  const tags=Object.create(null);
  let lyrics=false;
  for(const text of lines){
    if(/^Output|^Stream mapping/.test(text))break;
    const tag=text.match(/^\s{4,}([\w-]+)\s*:\s?(.*)$/);
    if(tag){
      const key=tag[1].toLowerCase();
      lyrics=/^(?:lyrics(?:-.*)?|unsyncedlyrics|uslt|sylt)$/.test(key);
      if(lyrics)tags.lyrics=tag[2].slice(0,40000);
      else if(!tags[key])tags[key]=tag[2].trim().slice(0,600);
    }else if(lyrics && /^\s+:\s?/.test(text) && tags.lyrics.length<40000)tags.lyrics+='\n'+text.replace(/^\s+:\s?/,'');
    else lyrics=false;
  }
  const embedded=lines.some(s=>/^  Stream .*Video: .*\(attached pic\)/.test(s));
  if(!sampleRate || sampleRate>1536000 || !dur || !Number.isFinite(dur))throw Error('AUDIO_DURATION');
  const native=({mp3:'audio/mpeg',wav:'audio/wav',flac:'audio/flac',ogg:'audio/ogg',mov:'audio/mp4',matroska:'audio/webm'})[container];
  const mime=native && /^(?:mp3(?:float)?|aac|flac|pcm_(?:s16le|s24le|s32le|u8|f32le)|vorbis|opus)$/.test(codec)?native:'';
  return {container,codec,channels,layout,sampleRate,bits,dur,bitrate,codecStart,mime,embedded,
    title:tags.title||'',artist:tags.artist||tags.album_artist||'',album:tags.album||'',genre:tags.genre||'',
    year:(tags.date||tags.year||'').slice(0,4),trackNumber:parseInt(tags.track,10)||0,
    gain:parseFloat(tags.replaygain_track_gain)||0,peak:parseFloat(tags.replaygain_track_peak)||0,
    lyrics:tags.lyrics||''};
}

async function localLyrics(file) {
  const base=file.slice(0,-path.extname(file).length);
  for(const ext of ['.lrc','.LRC']){
    let handle;
    try{
      const p=base+ext;
      const st=await fsp.lstat(p);
      if(!st.isFile() || st.isSymbolicLink() || st.size>512*1024 || !directMediaPath(p,await fsp.realpath(p)))continue;
      handle=await fsp.open(p,'r');
      const buf=Buffer.alloc(st.size);await handle.read(buf,0,st.size,0);
      try{return new TextDecoder('utf8',{fatal:true}).decode(buf);}
      catch{return new TextDecoder(buf[0]===255?'utf-16le':'gb18030').decode(buf);}
    }catch{}finally{await handle?.close().catch(()=>{});}
  }
  return '';
}
function createAudioProbe({resolvePython,ffmpeg,cacheDir}) {
  let pending;
  async function getExe(){
    if(ffmpeg)return ffmpeg;
    if(!pending)pending=(async()=>{
      const py=resolvePython();
      const {bytes}=await run(py,['-I','-B','-X','utf8','-c','import imageio_ffmpeg;print(imageio_ffmpeg.get_ffmpeg_exe())']);
      const f=bytes.toString().trim();
      if(!path.isAbsolute(f) || !(await fsp.stat(f)).isFile())throw Error('AUDIO_FFMPEG');
      return f;
    })().catch(e=>{pending=null;throw e;});
    return pending;
  }
  const processAudio=async(file,args,config={})=>{
    // Optional demuxer seek. Keep FFmpeg's decoded preroll trimming enabled.
    // Callers handling unindexed or VBR inputs can still trim after decoding.
    const {seekSec=0}=config;
    if(!Number.isFinite(seekSec) || seekSec<0 || !Number.isSafeInteger(Math.round(seekSec*1e6))){
      throw Error('AUDIO_SEEK');
    }
    const seek=seekSec?['-ss',seekSec.toFixed(6),'-accurate_seek']:[];
    return run(await getExe(),[...options,...seek,'-i',file,...args],config);
  };
  async function probe(file,signal){
    const pcm=await probeWave(file,signal);
    if(pcm)return pcm;
    const {stderr}=await processAudio(file,['-map','0:a:0','-t','0.035','-ar','8000','-ac','1','-f','null','-'],{signal});
    const info=readProbe(stderr);
    // A bitrate estimate is unreliable on raw variable-rate AAC. Walk packet
    // timestamps, without decoding or producing another audio file.
    if(info.container==='aac' || (info.container==='mp3' && stderr.includes('Estimating duration from bitrate'))){
      const {bytes}=await processAudio(file,['-map','0:a:0','-c:a','copy','-nostats','-progress','pipe:1','-f','null','-'],{signal,timeout:60000});
      const us=Number([...bytes.toString().matchAll(/^out_time_us=(\d+)/gm)].at(-1)?.[1]);
      if(!(us>0))throw Error('AUDIO_DURATION');
      info.dur=us/1e6;
    }
    return info;
  }
  async function art(file,signal){
    const {bytes}=await processAudio(file,['-map','0:v:0','-frames:v','1','-vf','scale=480:480:force_original_aspect_ratio=decrease',
      '-threads','1','-f','image2pipe','-c:v','mjpeg','-'],{signal,max:2*MiB});
    return bytes.length?'data:image/jpeg;base64,'+bytes.toString('base64'):'';
  }
  const inUse=new Map(), cacheLimit=CACHE_BYTES;
  const openRange=createRangeDecoder(processAudio,async row=>{
    if(!unchanged(row,await inspect(row.path)))throw Error('AUDIO_CHANGED');
  });
  // Playback, preloading, rhythm and rendering share this cache. Only one
  // miss may reserve free space and write a lossless file at a time. Hits
  // bypass the queue and replaced requests release their place immediately.
  const acquireWriter=permits(1);
  async function trim(target=cacheLimit) {
    const dir=cacheDir();
    if(!validPath(dir)||keyOf(dir)===keyOf(path.parse(dir).root))throw Error('AUDIO_CACHE');
    const root=await fsp.lstat(dir,{bigint:true});
    if(!root.isDirectory()||root.isSymbolicLink()||!directMediaPath(dir,await fsp.realpath(dir)))throw Error('AUDIO_CACHE');
    const list=[];
    for(const n of await fsp.readdir(dir)){
      const scratch=/^fufu-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.work$/.test(n);
      const published=/^[a-f0-9]{64}\.flac$/.test(n);
      // Older, unprefixed work files count towards the budget but do not
      // identify their owner reliably enough for automatic removal.
      if(!scratch&&!published&&!/^[\da-f-]{36}\.work$/.test(n))continue;
      const file=path.join(dir,n),st=await fsp.lstat(file,{bigint:true}).catch(()=>null);
      if(st?.isFile()&&!st.isSymbolicLink())list.push({file,st,scratch,published,size:Number(st.size),mtime:Number(st.mtimeMs)});
    }
    let total=list.reduce((n,x)=>n+x.size,0);
    let visited=0;
    for(const {file,st,scratch,published,size,mtime} of list.sort((a,b)=>a.mtime-b.mtime)){
      if(scratch?Date.now()-mtime<86400000:!published||total<=target)continue;
      if(++visited%32===0)await new Promise(resolve=>setImmediate(resolve));
      if(inUse.has(file)||st.nlink!==1n)continue;
      // Recheck the directory and the exact scanned file after every yield.
      // Keep the final lease check and unlink in the same event-loop turn.
      const folder=fs.lstatSync(dir,{bigint:true,throwIfNoEntry:false});
      if(!folder?.isDirectory()||folder.isSymbolicLink()||folder.dev!==root.dev||folder.ino!==root.ino||
          !directMediaPath(dir,fs.realpathSync.native(dir)))throw Error('AUDIO_CACHE');
      try{
        const current=fs.lstatSync(file,{bigint:true});
        if(!current.isFile()||current.isSymbolicLink()||current.nlink!==1n||current.dev!==st.dev||
            current.ino!==st.ino||current.size!==st.size||current.mtimeNs!==st.mtimeNs||current.ctimeNs!==st.ctimeNs){
          total+=Math.max(0,Number(current.size)-size);
          continue;
        }
        if(inUse.has(file))continue;
        fs.unlinkSync(file);
        total-=size;
      }catch{} // A locked, removed or replaced file gives us no reclaimable space.
    }
    return total;
  }
  async function fallback(row,signal) {
    signal?.throwIfAborted();
    const plan=fallbackPlan(row);
    if(plan.wave){
      try{
        const wave=await openRange(row,plan,signal);
        return {...row,mime:'audio/wav',wave,done:wave.done};
      }catch(err){
        if(['AUDIO_TIMEOUT','AUDIO_DECODE','AUDIO_INCOMPLETE','AUDIO_LIMIT'].includes(err.message))
          throw Error('AUDIO_LONG');
        throw err;
      }
    }
    const {hz,start,span,upper}=plan;
    const file=path.join(cacheDir(),createHash('sha256').update(row.fp+':24b-v1').digest('hex')+'.flac');
    inUse.set(file,(inUse.get(file)||0)+1);
    let released=false;
    function done(){
      if(released)return;
      released=true;
      const count=inUse.get(file)||0;
      if(count>1)inUse.set(file,count-1);
      else inUse.delete(file);
    }
    let releaseWriter,tmp,reservation;
    try {
      signal?.throwIfAborted();
      if(!(await fsp.lstat(file).catch(()=>null))?.isFile()){
        releaseWriter=await acquireWriter(signal);
        signal?.throwIfAborted();
        // Another slot might have finished this very recording while we waited.
        if((await fsp.lstat(file).catch(()=>null))?.isFile())
          return {...await inspect(file),mime:'audio/flac',done};
        if(!unchanged(row,await inspect(row.path)))throw Error('AUDIO_CHANGED');
        tmp=path.join(cacheDir(),'fufu-'+randomUUID()+'.work');
        if(await trim(cacheLimit-upper)>cacheLimit-upper)throw Error('AUDIO_CACHE');
        const space=await fsp.statfs(cacheDir());
        if(space.bsize*space.bavail<upper+512*MiB)throw Error('AUDIO_SPACE');
        try{
          reservation=mediaSpaceBudget()(path.dirname(tmp),upper,()=>{
            try{return fs.lstatSync(tmp,{throwIfNoEntry:false})?.size||0;}catch{return 0;}
          },512*MiB);
        }catch(e){if(e.code==='NO_SPACE')throw Error('AUDIO_SPACE');throw e;}
        const args=[...(start?['-ss',String(start)]:[]),...(row.endSec!=null?['-t',String(span)]:[]),'-map','0:a:0','-map_metadata','-1','-ar',String(hz),'-c:a','flac','-compression_level','1',
          '-sample_fmt','s32','-threads','2','-fs',String(upper),'-f','flac','-n',tmp];
        await processAudio(row.path,args,{signal,timeout:Math.min(1800000,30000+(start+span)*1500)});
        if((await fsp.lstat(tmp)).size>upper)throw Error('AUDIO_LIMIT');
        const info=await probe(tmp,signal);
        if(Math.abs(info.dur-span)>0.3)throw Error('AUDIO_INCOMPLETE');
        if(!unchanged(row,await inspect(row.path)))throw Error('AUDIO_CHANGED');
        signal?.throwIfAborted();
        await fsp.link(tmp,file).catch(e=>{if(e.code!=='EEXIST')throw e;});
      }
      return {...await inspect(file),mime:'audio/flac',done};
    }catch(e){done();throw e;}
    finally{
      if(tmp)await fsp.unlink(tmp).catch(()=>{});
      reservation?.release();
      releaseWriter?.();
    }
  }
  return {probe,art,fallback,trim,processAudio,getExe};
}
module.exports={EXT,validPath,audioFile,inspect,keyOf,unchanged,fingerprint,readProbe,createAudioProbe,localLyrics};
