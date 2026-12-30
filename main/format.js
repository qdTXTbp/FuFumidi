'use strict';

// The renderer submits opaque grants. Input sources come from an OS picker,
// a drop, or a verified local audio index entry. Destination stays picker-only.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { createInterface } = require('node:readline');
const { pathToFileURL } = require('node:url');
const MAX_ITEMS = 4096;
const TTL = 12 * 3600 * 1000;
const LAUNCH = "import sys,os,runpy;sys.path[:0]=[sys.argv[1],os.path.join(sys.argv[1],'vendor_format')];runpy.run_module('format_convert',run_name='__main__')";
const EXTENSIONS = new Set(('wav flac mp3 aac m4a ogg opus mp4 mkv mov webm avi gif jpg webp png bmp pdf txt zip 7z images unpack test').split(' '));

function guard(value, code='invalid') {
  if (!value) throw Object.assign(new Error(code), {formatError:code});
  return value;
}
function brief(e) {
  return {ok:false, error:e.formatError || ({ENOSPC:'space',ENOENT:'missing',EACCES:'permission',EPERM:'permission',EEXIST:'exists'})[e.code] || 'failed',
    detail:String(e.detail || (e.formatError ? '' : e.message || '')).slice(0,400)};
}

async function identify(file, directory=false) {
  guard(typeof file === 'string' && path.isAbsolute(file) && !file.includes('\0') && file.length < 2048, 'missing');
  const stat = await fs.lstat(file);
  guard(!stat.isSymbolicLink() && (directory ? stat.isDirectory() : stat.isFile()), 'missing');
  const real = await fs.realpath(file);
  return {path:real, name:path.basename(real), size:stat.size, directory, inode:stat.ino, dev:stat.dev, modified:stat.mtimeMs};
}
function grants() {
  const all = new Map();
  function add(item) {
    const now = Date.now();
    if (all.size >= 12288) for (const [key, value] of all) if (value.until < now || all.size >= 12288) all.delete(key);
    const id = randomUUID();
    all.set(id, {...item,until:now+TTL});
    return {id,name:item.name,path:item.path,size:item.size};
  }
  async function use(id, directory=false) {
    const item = all.get(id);
    guard(item && item.until >= Date.now() && item.directory === directory,'expired');
    const now = await identify(item.path,directory);
    guard(now.path === item.path && now.inode === item.inode && now.dev === item.dev &&
      (directory || (now.size === item.size && now.modified === item.modified)), 'changed');
    item.until = Date.now()+TTL;
    return item;
  }
  return {add, use, remove:id=>all.delete(id), clear:()=>all.clear()};
}

function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode || !child.pid) return;
  if (process.platform === 'win32') {
    const system = process.env.SystemRoot || 'C:\\Windows';
    const killer = spawn(path.join(system,'System32','taskkill.exe'), ['/PID',String(child.pid),'/T','/F'],
      {windowsHide:true,stdio:'ignore'});
    killer.once('error',()=>child.kill());
    killer.once('exit',code=>{if(code && child.exitCode===null) child.kill();});
  } else {
    try { process.kill(-child.pid,'SIGKILL'); } catch { child.kill(); }
  }
}
function controller() {
  return {canceled:false, committing:false,
    check() {guard(!this.canceled,'canceled');},
    stop() {
      if (this.canceled || this.committing) return false;
      this.canceled = true;
      if (this.window && !this.window.isDestroyed()) this.window.destroy();
      stopChild(this.child);
      return true;
    }};
}
function worker(deps, control, request, report=()=>{}) {
  control.check();
  const body = Buffer.from(JSON.stringify(request));
  guard(body.length <= 1024**2,'tooLarge');
  const engine = deps.engineDir();
  const executable = deps.resolvePython();
  const env = {...process.env, OMP_NUM_THREADS:'2', OPENBLAS_NUM_THREADS:'1', MKL_NUM_THREADS:'1'};
  delete env.IMAGEIO_FFMPEG_EXE;
  const child = spawn(executable, ['-I','-B','-X','utf8','-c',LAUNCH,engine], {
    cwd:engine, env, windowsHide:true, detached:process.platform!=='win32', stdio:['pipe','pipe','pipe']
  });
  control.child = child;
  if (child.pid) {
    try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* Advisory on Windows. */ }
  }
  return new Promise((resolve,reject)=>{
    let result, diagnostic='', timedOut=false;
    const timeout = setTimeout(()=>{ timedOut=true;stopChild(child); }, request.op==='inspect' ? 75000 : 6*3600000);
    timeout.unref();
    child.stderr.on('data',data=>{diagnostic=(diagnostic+data).slice(-480);});
    child.stdin.on('error',()=>{ /* close carries spawn/exit errors */ });
    child.once('error',err=>{diagnostic=String(err.message);});
    const output = createInterface({input:child.stdout,crlfDelay:Infinity});
    output.on('line',line=>{
      if (!line.startsWith('###FORMAT ') || line.length>2200000) return;
      try {
        const message=JSON.parse(line.slice(10));
        if (Number.isFinite(message.progress)) report(Math.max(0,Math.min(1,message.progress)));
        else if (typeof message.ok==='boolean') result=message;
      } catch { /* fail closed without a valid result */ }
    });
    child.once('close',code=>{
      clearTimeout(timeout);
      control.child=null;
      const error=control.canceled ? 'canceled' : timedOut ? 'timeout' : code===0 && result ? result.error : 'worker';
      if (!error && result?.ok) resolve(result);
      else reject(Object.assign(new Error(error),{formatError:error,detail:result?.detail || diagnostic}));
    });
    child.stdin.end(body);
  });
}

async function printOffice(deps, control, dest) {
  control.check();
  const win = new deps.BrowserWindow({show:false, width:1024, height:768, skipTaskbar:true,
    webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,javascript:false,webSecurity:true,
      backgroundThrottling:false, devTools:false, partition:'format-print-'+randomUUID()}});
  control.window = win;
  const url = pathToFileURL(path.join(dest,'print.html')).href;
  const wc=win.webContents;
  wc.setWindowOpenHandler(()=>({action:'deny'}));
  wc.on('will-navigate',event=>event.preventDefault());
  wc.session.setPermissionRequestHandler((_wc,_permission,callback)=>callback(false));
  wc.session.webRequest.onBeforeRequest((details,callback)=>{
    callback({cancel:details.url!==url && !details.url.startsWith('data:image/png;base64,')});
  });
  let timer;
  try {
    const printing=(async()=>{
      await win.loadURL(url);
      control.check();
      const data = await wc.printToPDF({printBackground:true,preferCSSPageSize:true,pageSize:'A4'});
      control.check();
      guard(data.byteLength > 100 && data.byteLength <= 256*1024*1024,'tooLarge');
      await fs.writeFile(path.join(dest,'result.pdf'),data,{flag:'wx'});
    })();
    await Promise.race([printing, new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Object.assign(new Error('timeout'),{formatError:'timeout'})),120000);
    })]);
  } finally {
    clearTimeout(timer);
    if (!win.isDestroyed()) win.destroy();
    control.window = null;
  }
}

function cleanStem(name) {
  const raw=name.replace(/\.(?:zip|7z)\.\d{3}$/i,'').replace(/\.[^.]+$/,'');
  const stem = Array.from(raw.replace(/[\x00-\x1f<>:"|?*\\/]/g,'_')).slice(0,110).join('').replace(/[. ]+$/,'');
  return !stem || /^(?:nul|con|prn|aux|com\d|lpt\d)(\.|$)/i.test(stem) ? 'output' : stem;
}
async function exists(file) {
  try { await fs.lstat(file); return true; } catch(e) {if(e.code==='ENOENT') return false;throw e;}
}
async function preparedFiles(stage, files, format) {
  guard(Array.isArray(files) && files.length <= MAX_ITEMS && (format==='test'||files.length),'verify');
  const result = [];
  const used = new Set();
  for (const item of files) {
    guard(typeof item.name==='string' && /^[a-z0-9][a-z0-9._-]{0,80}$/i.test(item.name) &&
      !item.name.includes('..') && /^[-p0-9]{0,24}$/.test(item.suffix),'verify');
    const source=path.join(stage,item.name);
    const stat=await fs.lstat(source);
    guard(!stat.isSymbolicLink() && (item.folder ? stat.isDirectory() && format==='unpack' && item.name==='files' :
      stat.isFile() && stat.size===item.size && stat.size>0 && /^[0-9a-f]{64}$/.test(item.sha256)), 'verify');
    const ext = item.folder ? '' : item.name.match(/\.[a-z0-9]+(?:\.\d{3})?$/i)?.[0];
    guard(item.folder || (ext && ext.split('.')[1]===(format==='images'?'png':format)), 'verify');
    const tail=item.suffix+ext;
    guard(!used.has(tail),'verify');
    used.add(tail);
    result.push({source,tail,folder:!!item.folder,size:item.size,files:item.files,sha256:item.sha256});
  }
  return result;
}

async function publish(stage, parent, base, raw, format, policy) {
  const files=await preparedFiles(stage,raw,format);
  let candidate, name;
  // Pick one free number for the entire job, including pages and split volumes.
  for (let index=1; index<=10000; index++) {
    name = base+(index===1 ? '' : ' ('+index+')');
    candidate = files.map(f=>({...f,path:path.join(parent,name+f.tail)}));
    let conflict=false;
    for (const item of candidate) if (await exists(item.path)) {conflict=true;break;}
    if (!conflict) break;
    if (policy==='skip') return {files:[],skipped:true};
    guard(index<10000,'exists');
  }
  const committed=[];
  try {
    for (const f of candidate) {
      if (f.folder) {
        // The destination must be a new directory. Never merge into an existing tree.
        guard(!await exists(f.path),'exists');
        await fs.rename(f.source,f.path);
      } else {
        try { await fs.link(f.source,f.path); }
        catch(e) {
          if (!['EPERM','ENOTSUP','ENOSYS','EXDEV','EINVAL','EACCES'].includes(e.code)) throw e;
          await fs.copyFile(f.source,f.path,fs.constants.COPYFILE_EXCL);
        }
      }
      committed.push(f);
    }
  } catch(e) {
    // Only links we made in this call can be rolled back. Never delete a pre-existing path.
    for (const f of committed) {
      if (f.folder) continue;
      try {
        const orig=await fs.stat(f.source), placed=await fs.lstat(f.path);
        if (orig.dev===placed.dev && orig.ino===placed.ino) await fs.unlink(f.path);
      } catch { /* The user may already have moved this output. */ }
    }
    throw e;
  }
  return {files:committed.map(({source,tail,...file})=>({...file,name:path.basename(file.path)}))};
}

function registerFormatIpc(deps) {
  const {ipcMain,win,shell,taskCenter,dialog}=deps;
  const source=grants(), destinations=grants(), known=new Map(), active=new Map(), pending=new Set();
  let converting=false, quitting=false;
  const wc=win.webContents;
  function cancelAll() {
    for (const ctrl of active.values()) ctrl.stop();
    source.clear();destinations.clear();known.clear();
  }
  wc.once('destroyed',cancelAll);
  wc.on('did-start-navigation',(_event,_url,inPlace,mainFrame)=>{
    if (mainFrame&&!inPlace) cancelAll();
  });
  const on = (channel,fn) => ipcMain.handle('format:'+channel, async (event, request={})=>{
    try {
      guard(!quitting && event.sender===wc && event.senderFrame===wc.mainFrame,'forbidden');
      const work=Promise.resolve().then(()=>fn(request));
      pending.add(work);
      try { return {ok:true,...await work}; } finally { pending.delete(work); }
    } catch(e) { return brief(e); }
  });
  async function inputs(paths) {
    guard(Array.isArray(paths) && paths.length <= MAX_ITEMS,'tooMany');
    const files=[], ignored=[];
    for (const path of paths) {
      try { files.push(source.add(await identify(path))); }
      catch(e) { ignored.push({name:String(path).split(/[\\/]/).pop().slice(0,240),error:brief(e).error}); }
    }
    return {files,ignored};
  }
  on('choose',async()=>{
    const result=await dialog.showOpenDialog(win,{properties:['openFile','multiSelections','dontAddToRecent']});
    return result.canceled ? {canceled:true} : inputs(result.filePaths);
  });
  on('drop',inputs);
  on('library',async id=>{
    // Never accept a renderer-supplied path. Recheck disk identity, including
    // the case where the original was replaced or the drive went offline.
    guard(typeof id==='string' && /^audio:[0-9a-f-]{36}$/i.test(id));
    const library=deps.getAudioLibrary?.();
    guard(library,'missing');
    const row=await library.source(id).catch(()=>null);
    guard(row && row.id===id,'missing');
    guard(row.startSec==null && row.endSec==null,'invalid');
    const file=await identify(row.path);
    guard(file.size===row.size && file.modified===row.mtimeMs &&
      file.inode===row.ino && file.dev===row.dev,'changed');
    return {files:[source.add(file)],ignored:[],sourceVersion:row.fp};
  });
  on('release',ids=>{
    guard(Array.isArray(ids) && ids.length<=MAX_ITEMS,'invalid');
    for (const id of ids) source.remove(id);
    return {};
  });
  on('folder',async()=>{
    const result=await dialog.showOpenDialog(win,{properties:['openDirectory','createDirectory','dontAddToRecent']});
    if(result.canceled) return {canceled:true};
    return {folder:destinations.add(await identify(result.filePaths[0],true))};
  });
  on('inspect',async({id,page=1})=>{
    guard(active.size<3 && !active.has(id),'busy');
    const control=controller();
    active.set(id,control);
    try {
      const file=await source.use(id);
      return await worker(deps,control,{op:'inspect',paths:[file.path],page});
    } finally { active.delete(id); }
  });
  on('cancel',id=>{
    const control=active.get(id);
    return {canceled:!!control && control.stop()};
  });
  on('media',async({id,offset})=>{
    const location=known.get(id);
    guard(location && /\.(?:png|jpg|webp|mp4|webm)$/i.test(location),'expired');
    const info=await identify(location);
    guard(info.size<=256*1024*1024 && Number.isSafeInteger(offset) && offset>=0 && offset<info.size,'tooLarge');
    const fd=await fs.open(info.path,'r');
    try {
      const bytes=Buffer.alloc(Math.min(4*1024*1024,info.size-offset));
      const result=await fd.read(bytes,0,bytes.length,offset);
      guard(result.bytesRead===bytes.length,'changed');
      return {bytes,size:info.size};
    } finally { await fd.close(); }
  });
  on('show',async id=>{
    guard(known.has(id),'expired');
    const location=known.get(id);
    guard(await exists(location),'missing');
    shell.showItemInFolder(location);
    return {};
  });
  on('run',async({id,ids,format,folder,params={},policy='number'})=>{
    guard(!converting && !active.has(id),'busy');
    guard(Array.isArray(ids) && ids.length && ids.length<=MAX_ITEMS && typeof id==='string' && /^[a-zA-Z0-9-]{1,80}$/.test(id),'invalid');
    guard(EXTENSIONS.has(format) && ['skip','number'].includes(policy) && params && typeof params==='object' &&
      !Array.isArray(params) && JSON.stringify(params).length<=20000,'invalid');
    const control=controller();
    converting=true;
    active.set(id,control);
    let stage,task,root;
    try {
      const paths=[];
      for (const key of ids) paths.push((await source.use(key)).path);
      const dest=await destinations.use(folder,true);
      root=dest.path;
      control.check();
      task=taskCenter.register({id:'format-'+randomUUID(),kind:'format',title:path.basename(paths[0])+' → '+format.toUpperCase(),
        cancelable:true,onCancel:()=>control.stop()});
      stage=await fs.mkdtemp(path.join(root,'.fufumidi-format-'));
      let last=-1;
      const report=progress=>{
        if (progress < last+.002) return;
        last=progress;
        task.progress(progress);
        if (!wc.isDestroyed()) wc.send('format:progress',{id,progress});
      };
      let result=await worker(deps,control,{op:'run',paths,format,dest:stage,params},value=>report(value*.93));
      if (result.print) {
        guard(format==='pdf','invalid');
        await printOffice(deps,control,stage);
        report(.78);
        const checked=await worker(deps,control,{op:'verifyOffice',dest:stage});
        result={...checked,warnings:result.warnings};
      }
      report(.96);
      await destinations.use(folder,true);
      control.check();
      control.committing=true;
      const published=await publish(stage,root,cleanStem(path.basename(paths[0])),result.files,format,policy);
      for (const f of published.files) {
        f.id=randomUUID();
        if(known.size>=12288)known.delete(known.keys().next().value);
        known.set(f.id,f.path);
      }
      task.done({count:published.files.length,skipped:!!published.skipped});
      return {...published,warnings:result.warnings || [],pages:result.pages};
    } catch(e) {
      if(control.canceled) { task?.cancel(); return {ok:false,error:'canceled',canceled:true}; }
      task?.fail(brief(e).error);
      throw e;
    } finally {
      if(stage && path.dirname(stage)===root && /^\.fufumidi-format-[\w-]+$/.test(path.basename(stage))) {
        try { await fs.rm(stage,{recursive:true,force:true,maxRetries:4,retryDelay:150}); }
        catch (err) { console.warn('[format] temporary folder busy:',err.code); }
      }
      active.delete(id);converting=false;
    }
  });
  return {async close() {
    quitting=true;cancelAll();
    await Promise.allSettled([...pending]);
  }};
}

module.exports={registerFormatIpc,worker,grants,identify,controller,printOffice,publish,cleanStem};
