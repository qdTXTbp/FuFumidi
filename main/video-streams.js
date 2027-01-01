'use strict';
const {directMediaPath}=require('./direct-media-path');
const {spawn}=require('node:child_process');
const {mediaSpaceBudget}=require('./runtime-budget');
const {assertVideoSize}=require('./video-timing');
const Paths=require('./paths');
const MiB=1024**2;

function videoFailure(e) {
  if(e?.code==='VIDEO_RESOLUTION')return {ok:false,code:e.code,error:e.message};
  if(['ENOSPC','EDQUOT','NO_SPACE'].includes(e?.code) || /no space left on device|disk full|not enough space on the disk/i.test(e?.message||'')) {
    return {ok:false,code:'NO_SPACE',error:'磁盘可用空间不足'};
  }
  return {ok:false,error:String(e?.message || e)};
}

// Running FFmpeg directly lets us terminate the muxer itself and wait for
// file handles to close before removing an interrupted Windows export.
async function muxFile(exe,args,signal) {
  signal.throwIfAborted();
  await new Promise((resolve,reject)=>{
    const child=spawn(exe,args,{windowsHide:true,shell:false,stdio:['ignore','ignore','pipe']});
    let tail='',error;
    const stop=()=>child.kill('SIGKILL');
    signal.addEventListener('abort',stop,{once:true});
    child.stderr.setEncoding('utf8');
    child.stderr.on('data',chunk=>{tail=(tail+chunk).slice(-400);});
    child.on('error',e=>{error=e;});
    child.on('close',code=>{
      signal.removeEventListener('abort',stop);
      if(signal.aborted)return reject(signal.reason);
      if(error)return reject(error);
      if(code!==0)return reject(Error(tail || 'FFmpeg '+code));
      resolve();
    });
  });
}

function byteView(data) {
  return ArrayBuffer.isView(data)?Buffer.from(data.buffer,data.byteOffset,data.byteLength):Buffer.from(data);
}

// The save dialog, decoder setup, and mux can yield to other applications.
// Match the open handle's identity again before using or removing a path.
function ownsVideoTemp(fs,file,identity,bytes) {
  if(!file || !identity)return false;
  try {
    const stat=fs.lstatSync(file,{throwIfNoEntry:false});
    return !!stat?.isFile() && stat.nlink===1 && stat.dev===identity.dev &&
      stat.ino===identity.ino && (bytes==null || stat.size===bytes);
  } catch {return false;}
}

function createVideoStreams({fs,path,app,taskCenter},mux) {
  const streams=new Map(),canceled=new Set();
  const reserve=mediaSpaceBudget(fs);
  // Electron may hand out different wrappers for the same WebContents.
  // Adapters without a WebContents or event lifetime have one implicit sender.
  const ownerKey=sender=>Number.isSafeInteger(sender?.id) ? sender.id :
    (typeof sender?.once==='function'?sender:null);
  const missing=id=>canceled.has(id)?{ok:false,canceled:true,code:'CANCELLED',error:'已取消'}:
    {ok:false,error:'stream-not-found'};

  function drop(id) {
    const st=streams.get(id);
    if(!st)return;
    st.space.release();
    st.owner?.removeListener?.('destroyed',st.onClose);
    st.owner?.removeListener?.('did-navigate',st.onClose);
    if(st.fd!=null)try {fs.closeSync(st.fd);} catch {}
    if(ownsVideoTemp(fs,st.path,st.identity))try {fs.unlinkSync(st.path);} catch {}
    streams.delete(id);
  }
  function stop(id,fromCenter=false,explicit=false) {
    const st=streams.get(id);
    if(!st || st.committing)return false;
    // An explicit abort has already been acknowledged by the caller. Keep
    // the legacy stream-not-found response for its late callbacks.
    if(!explicit) {
      if(canceled.size>=32)canceled.delete(canceled.values().next().value);
      canceled.add(id);
    }
    if(st.controller)st.controller.abort();
    else {
      drop(id);
      if(!fromCenter)taskCenter?.markCanceled(id);
    }
    return true;
  }
  app?.on?.('before-quit',()=>{for(const id of streams.keys())stop(id);});

  function temp() {
    const dir=path.join(Paths.tempDir(),'fufumidi-video');
    fs.mkdirSync(dir,{recursive:true});
    if(!directMediaPath(dir,fs.realpathSync.native(dir)))throw Error('视频缓存路径无效');
    return dir;
  }
  function sweep(dir) {
    const active=new Set([...streams.values()].flatMap(st=>[st.path,st.wav]));
    const old=Date.now()-6*3600*1000;
    for(const name of fs.readdirSync(dir)) {
      const p=path.join(dir,name);
      if(active.has(p) || !/^(?:v[a-z0-9]{14}\.(?:h264|mjpeg|webm)|[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:webm|wav))$/.test(name))continue;
      try {
        const stat=fs.lstatSync(p);
        if(stat.isFile() && stat.nlink===1 && stat.mtimeMs<old)fs.unlinkSync(p);
      } catch {}
    }
  }

  function begin(evt,opts) {
    // Never recycle a live stream just because the next job is submitted.
    if(streams.size>=4)return {ok:false,error:'视频导出任务繁忙'};
    try {
      const {width,height}=opts||{};
      if(width!==undefined || height!==undefined)assertVideoSize(width,height);
      const dir=temp();
      sweep(dir);
      const id='v'+Date.now().toString(36)+Math.random().toString(36).slice(2,8);
      const container=['webm','mjpeg'].includes(opts?.container)?opts.container:'h264';
      const file=path.join(dir,id+'.'+container);
      const estimate=Number.isSafeInteger(opts?.estimatedBytes) && opts.estimatedBytes>0?opts.estimatedBytes:0;
      const st={path:file,fd:null,bytes:0,container,estimate,width,height,owner:evt.sender,
        onClose:()=>stop(id),nextReport:0};
      st.space=reserve(dir,estimate,()=>st.bytes);
      try {
        st.fd=fs.openSync(file,'wx');
        streams.set(id,st);
        st.identity=fs.fstatSync(st.fd);
        st.owner?.once?.('destroyed',st.onClose);
        st.owner?.once?.('did-navigate',st.onClose);
        st.task=taskCenter?.register({id,kind:'export',title:'MP4',cancelable:true,onCancel:()=>stop(id,true)});
      } catch(e) {
        if(st.fd==null)st.space.release();
        else drop(id);
        throw e;
      }
      return {ok:true,id,container,path:file,frameProgress:true};
    } catch(e) {return videoFailure(e);}
  }

  function append(evt,opts) {
    const st=streams.get(opts?.id);
    if(!st || st.controller || ownerKey(st.owner)!==ownerKey(evt.sender))return missing(opts?.id);
    try {
      // Only the owner of an open stream can report timing. Never count
      // these messages as file writes or allow 100% before a real commit.
      if (opts.data === null) {
        if (!Number.isInteger(opts.percent) || opts.percent < 0 || opts.percent >= 100) {
          return {ok:false, code:'VIDEO_PROGRESS', error:'Invalid video progress'};
        }
        if (st.percent === undefined || opts.percent > st.percent) {
          st.percent = opts.percent;
          st.task?.progress(st.percent / 100);
          // The renderer already rate limits these reports. Publish this tick
          // before replying so the local bar and task center advance together.
          if (st.task) taskCenter?.flush?.();
        }
        return {ok:true,bytes:st.bytes};
      }
      const buf=byteView(opts.data);
      st.space.beforeWrite(buf.length);
      let written=0;
      while(written<buf.length) {
        const count=fs.writeSync(st.fd,buf,written,buf.length-written);
        if(!count)throw Error('视频写入不完整');
        written+=count;
      }
      st.bytes+=buf.length;
      if(st.bytes>=st.nextReport) {
        const progress=st.percent!==undefined?st.percent/100:(st.estimate?Math.min(.9,.9*st.bytes/st.estimate):0);
        st.task?.progress(progress,'MP4 · '+(st.bytes/MiB).toFixed(1)+' MiB');
        st.nextReport=st.bytes+MiB;
      }
      return {ok:true,bytes:st.bytes};
    } catch(e) {
      drop(opts.id);
      const result=videoFailure(e);
      st.task?.fail(result.code || 'VIDEO_WRITE');
      return result;
    }
  }

  function abort(evt,opts) {
    const st=streams.get(opts?.id);
    return {ok:!st || (ownerKey(st.owner)===ownerKey(evt.sender) && stop(opts.id,false,true))};
  }

  async function finish(evt,opts) {
    const st=streams.get(opts?.id);
    if(!st || st.controller || ownerKey(st.owner)!==ownerKey(evt.sender))return missing(opts?.id);
    st.controller=new AbortController();
    let result;
    try {
      fs.closeSync(st.fd);
      st.fd=null;
      // The closed input is fully reflected in statfs. The muxer reserves
      // its own sidecar and target volume only after a location is chosen.
      st.space.release();
      if(!ownsVideoTemp(fs,st.path,st.identity,st.bytes))throw Error('视频缓存已变更');
      result=st.bytes?await mux(evt,opts,st):{ok:false,error:'empty-stream'};
    } catch(e) { result=videoFailure(e); }
    finally {drop(opts.id);}
    if(st.controller.signal.aborted)result={ok:false,canceled:true};
    if(result.canceled)taskCenter?.markCanceled(opts.id);
    else if(result.ok)st.task?.done({bytes:result.bytes});
    else st.task?.fail(result.code || 'VIDEO_EXPORT');
    return result;
  }

  return {begin,append,abort,finish,temp,reserve,busy:()=>streams.size>0};
}

module.exports={createVideoStreams,byteView,muxFile,videoFailure,ownsVideoTemp};
