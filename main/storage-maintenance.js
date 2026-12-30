'use strict';

// Only app-owned, reproducible files belong here. Do not use runCleanup
// or the manual per-category trash operation for unattended maintenance.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { removeObsoleteUpdates } = require('./update-cache-cleanup');
const { diskFree } = require('./runtime-budget');
const fsp = fs.promises;
const DAY = 86400000;
const CADENCE = [0, 1, 3, 7];
const RETAIN = [3, 7, 14, 30];
const defaults = { intervalDays: 1, keepDays: 7 };
const plain = st => st?.isFile() && !st.isSymbolicLink() && st.nlink === 1;
const same = (a,b) => !path.relative(a,b);
const stamp = st => [st.dev,st.ino,st.size,st.mtimeMs,st.ctimeMs].join('/');
const uuid = '[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}';
const scratch = '(?:\\.part|\\.fs\\d+(?:\\.[a-z0-9]{6,14}\\.tmp|\\.[a-f0-9]{16}\\.\\d+\\.part)?)?';
const paths = {
  // Never walk autosave, library, saved takes, project-cache, personal
  // exports, installed banks, engines or model directories by extension.
  temp: [
    /^fufumidi-score-(?:png\/score|pdf\/page)-\d+\.png$/,
    new RegExp('^fufumidi-score-pdf/' + uuid + '\\.html$', 'i'),
    /^fufumidi\/ustx_(?:import|export)_\d+_\d+\.json$/,
    new RegExp('^fufumidi/(?:(?:diffsinger_render|ou/[a-f0-9]{16}/render)_' + uuid +
      '\\.wav|(?:(?:diffsinger|utau)_(?:notes|tempo)|vbcheck)_' + uuid + '\\.json)$','i'),
    /^fufumidi-audio-encode\/\d{13}-\d+-[a-z0-9]{8}\.(?:wav|mp3|flac|ogg|opus)$/i,
    /^fufumidi-video\/(?:v[a-z0-9]{14}\.(?:h264|mjpeg|webm)|[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:webm|wav))$/,
    /^review-[a-z0-9]{6}\/(?:clip\.wav|take(?:_\d+)?\.mid)$/i,
    /^audition-[a-z0-9]{6}\/sample\.wav$/i,
    /^dialogue-[a-z0-9]{6}\/[a-f0-9]{32}\.wav$/i,
    /^(?:midi_tool_(?:chain_)?|fufumidi-seg-)[a-z0-9_]{8}\.wav$/,
    /^fufumidi-timbre-(?:out-)?[a-z0-9_]{8}\.mid$/,
    /^fufumidi-auto-[a-z0-9_]{8}\.yaml$/,
    /^fufumidi-chain-[a-z0-9_]{8}\/input\.wav$/,
    /^fufumidi-basic-[a-z0-9_]{8}\/window\.wav$/,
    /^fu-outro-[a-z0-9_]{8}\/outro\.wav$/,
    /^fu-percussion-[a-z0-9_]{8}\/excerpt\.wav$/,
    /^fuprobe_[a-z0-9_]{8}\/probe\d{2}\.wav$/,
    /^fufumidi-denoise-[a-z0-9_]{8}\/[^/]+\.wav$/i,
    /^audiveris-(?:\d{13}|[a-f0-9]{16})\.msi$/,
    /^plugin-install\/[a-f0-9]{32}\.zip$/,
  ],
  resumable: [
    new RegExp('^audiveris-[a-f0-9]{16}\\.msi' + scratch + '$','i'),
    new RegExp('^diffsinger-dl/[a-z0-9_.-]+-(?:bank|vocoder)\\.zip' + scratch + '$','i'),
    new RegExp('^fufumidi-gpu-dl\\.zip' + scratch + '$','i'),
    /^fufumidi\/ou\/[a-f0-9]{16}\/_ou_cache\/pcm-v2\/(?:res-[a-f0-9]{8}-[a-f0-9]{16}|wdl-v\d+-[a-f0-9]{16}|src-[a-f0-9]{8}-[a-f0-9]{8}-[a-f0-9]{8})\.wav$/i,
  ],
  cache: [
    /^matplotlib\/fontlist-v\d+\.json$/,
    /^numba\/(?:[\w.-]+\/)*[\w.-]+\.nb[ic]$/,
    /^pip\/(?:http|http-v2)\/(?:[a-f0-9]\/){5}[a-f0-9]{56}(?:\.body)?$/,
    /^pip\/(?:selfcheck\/[a-f0-9]{56}|wheels\/(?:[a-f0-9]{2}\/){3}[a-f0-9]{50}\/(?:[\w.-]+\.whl|origin\.json))$/i,
    new RegExp('^rhythm/[a-f0-9]{64}' + scratch + '$'),
    /^wallpaper-thumbs\/[a-f0-9]{20}\.jpg$/,
    /^(?:torch_extensions|torchinductor|triton)\/(?:[\w.-]+\/)*[\w.-]+\.(?:cubin|ptx|ttir|ttgir|llir|hsaco|o|obj|so|pyd|cpp|cu|pyc)$/,
  ],
  osTemp: [
    /^fufumidi-feedback-diag-\d{13}\.zip$/,
    /^fufumidi-feedback-[a-z0-9]{6}\/(?:bundle\.zip|diagnostic\.zip|issue\.md|health-report\.md)$/i,
    /^fufumidi-vst3-[a-z0-9]{6}\/(?:in|out)\.f32$/i,
  ],
};
const cacheDirs = new Set(['matplotlib','numba','pip','rhythm','wallpaper-thumbs','torch_extensions','torchinductor','triton']);
const tempDirs = /^(?:fufumidi(?:-score-png|-score-pdf|-audio-encode|-video)?|plugin-install|diffsinger-dl|(?:review|audition|dialogue)-[a-z0-9]{6}|(?:fufumidi-(?:chain|basic|denoise)-|fu-(?:outro|percussion)-|fuprobe_)[a-z0-9_]{8})$/i;
const studioDir = /^ds-studio-[\w-]{6}$/;
const systemDirs = /^fufumidi-(?:feedback|vst3)-[a-z0-9]{6}$/i;
function visitFolder(area, rel) {
  if (area === 'temp') {
    if (!rel.includes('/')) return tempDirs.test(rel) || systemDirs.test(rel);
    return /^fufumidi\/ou(?:\/[a-f0-9]{16}(?:\/_ou_cache(?:\/pcm-v2)?)?)?$/i.test(rel);
  }
  if (area === 'osTemp') return systemDirs.test(rel);
  if (area !== 'cache') return false;
  const [first, second] = rel.split('/');
  if(first==='audio-decode-v1')return !second;
  if (!cacheDirs.has(first)) return false;
  if (first === 'pip' && second && !['http','http-v2','wheels','selfcheck'].includes(second)) return false;
  return true;
}
function expiry(area, relative, keepDays) {
  // Only our versioned decoder namespace and a named v4 UUID scratch file.
  // Do not touch published FLACs, previous namings or nested folders.
  if(area==='cache' && /^audio-decode-v1\/fufu-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.work$/.test(relative))return 1;
  if (area === 'temp' && paths.resumable.some(re => re.test(relative))) return keepDays;
  if ((area === 'temp' || area === 'osTemp') && paths.osTemp.some(re => re.test(relative))) return 1;
  if (area === 'temp' && paths.temp.some(re => re.test(relative))) return 1;
  if (area === 'cache' && paths.cache.some(re => re.test(relative))) return keepDays;
  if (area === 'logs' && /^main\.log\.(?:[2-9]|\d{2,})$/.test(relative)) return keepDays;
  return null;
}

function plainDir(dir) {
  try {
    const st = fs.lstatSync(dir);
    return st.isDirectory() && !st.isSymbolicLink() && same(dir, fs.realpathSync.native(dir));
  } catch { return false; }
}
function validRoot(root) {
  return typeof root === 'string' && path.isAbsolute(root) && !same(root,path.parse(root).root) && plainDir(root);
}
function stillInside(root, dir) {
  const rel = path.relative(root,dir);
  if (path.isAbsolute(rel) || rel.split(path.sep).includes('..') || !plainDir(root)) return false;
  if (!rel) return true;
  for (const name of rel.split(path.sep)) {
    root = path.join(root, name);
    if (!plainDir(root)) return false;
  }
  return true;
}

// Recheck links and file identity immediately before unlinking, without an
// await in between. Use only unlink/rmdir. Never recursively delete a tree.
async function sweep({root, systemTemp, keepDays=7, started, now=Date.now(), busy=()=>false,
  version, clearWeb, cleanUpdates=removeObsoleteUpdates, beforeRemove}) {
  const result = { files:0, bytes:0, skipped:0, interrupted:false };
  if (!validRoot(root) || !RETAIN.includes(keepDays) || !Number.isFinite(started)) {
    return { ...result, code:'LOCATION' };
  }
  const stopped = () => {
    if (result.interrupted || busy()) result.interrupted = true;
    return result.interrupted;
  };
  const old = (st,days) => st.mtimeMs < now-days*DAY && st.mtimeMs < started &&
    (!st.birthtimeMs || st.birthtimeMs < started);
  async function walk(area,base,dir,relative='',depth=0) {
    if (stopped() || depth>12) return;
    let entries;
    try {
      if (!stillInside(base,dir)) return;
      entries = await fsp.opendir(dir);
    } catch { result.skipped++; return; }
    let index = 0;
    for await (const entry of entries) {
      if (!(++index % 64)) await new Promise(resolve=>setImmediate(resolve));
      if (stopped()) return;
      const name = entry.name;
      if (name.includes('/') || name.includes('\\')) continue;
      const rel = relative ? relative + '/' + name : name;
      const file = path.join(dir,name);
      if (area==='temp' && !relative && entry.isDirectory() && studioDir.test(name)) {
        // This is the private IPC envelope, never the user's training project.
        // A matching directory name alone is not proof of ownership.
        if(!stillInside(base,file))continue;
        try {
          const request=path.join(file,'request.json'), cancel=path.join(file,'cancel');
          const st=await fsp.lstat(request);
          if(!plain(st) || st.size>4*1024**2 || !old(st,1))continue;
          const data=JSON.parse(await fsp.readFile(request,'utf8'));
          if(data.cancelFile!==cancel || !['probe','inspect','estimate','prepare','train','export','validate'].includes(data.action))continue;
          if(beforeRemove)await beforeRemove(request);
          if(stopped())return;
          if(!stillInside(base,file))continue;
          const current=fs.lstatSync(request);
          if(!plain(current) || stamp(current)!==stamp(st))continue;
          const marker=fs.lstatSync(cancel,{throwIfNoEntry:false});
          if(marker) {
            if(!plain(marker)||marker.size!==0||!old(marker,1))continue;
            fs.unlinkSync(cancel);
            result.files++;
          }
          fs.unlinkSync(request);
          result.files++;
          result.bytes+=st.size;
          try {fs.rmdirSync(file);} catch {} // Any unknown files are retained.
        } catch {result.skipped++;}
        continue;
      }
      if (entry.isDirectory() && visitFolder(area,rel)) {
        await walk(area,base,file,rel,depth+1);
        continue;
      }
      if (!entry.isFile()) continue;
      const age = expiry(area,rel,keepDays);
      if (age == null) continue;
      try {
        const previous = await fsp.lstat(file);
        if (!plain(previous) || !old(previous,age)) continue;
        if (beforeRemove) await beforeRemove(file);
        if (stopped()) return;
        if (!stillInside(base,dir)) { result.skipped++; return; }
        const current = fs.lstatSync(file);
        if (!plain(current) || stamp(current)!==stamp(previous)) { result.skipped++; continue; }
        fs.unlinkSync(file);
        result.files++;
        result.bytes+=current.size;
      } catch { result.skipped++; }
    }
    // Top-level folders are application landmarks. Only prune empty
    // auto-generated children, never the user's Temp or cache root.
    if (!relative || stopped()) return;
    if (!(area==='cache' && depth>1) && !/^(?:(?:audition|review|dialogue|fufumidi-feedback|fufumidi-vst3)-[a-z0-9]{6}|(?:fufumidi-(?:chain|basic|denoise)-|fu-(?:outro|percussion)-|fuprobe_)[a-z0-9_]{8})$/i.test(relative)) return;
    try {
      if (stillInside(base,dir) && fs.statSync(dir).birthtimeMs < started) fs.rmdirSync(dir);
    } catch { /* Non-empty or in-use directories stay in place. */ }
  }

  for (const area of ['temp','cache','logs']) {
    if (stopped()) break;
    const dir = path.join(root,area);
    if (fs.existsSync(dir)) await walk(area,root,dir);
  }
  if (!stopped() && validRoot(systemTemp) && !same(systemTemp,path.join(root,'temp'))) {
    await walk('osTemp',systemTemp,systemTemp);
  }
  if (!stopped() && version && stillInside(root,path.join(root,'temp'))) {
    const expired = await cleanUpdates({tempDir:path.join(root,'temp'),version,busy:stopped});
    for (const k of ['bytes','files','skipped']) result[k] += expired[k] || 0;
  }
  if (clearWeb && !stopped()) {
    try { result.bytes+=await clearWeb(stopped) || 0; } catch { result.skipped++; }
  }
  stopped();
  return result;
}

function validPolicy(input) {
  return input && Object.keys(input).length===2 && CADENCE.includes(input.intervalDays) &&
    RETAIN.includes(input.keepDays);
}
function createMaintenance({root, stateDir, systemTemp, version, busy, clearWeb, now=Date.now,
  started=now(), perform=sweep, idle=()=>true, schedule=setTimeout, cancel=clearTimeout}) {
  const stateFile=path.join(stateDir,'storage-maintenance.json');
  let policy = {...defaults}, last = null, active = false, closed = false, timer;
  try {
    const stat=fs.lstatSync(stateFile);
    if (plain(stat) && stat.size<=2048 && validRoot(stateDir)) {
      const raw=JSON.parse(fs.readFileSync(stateFile,'utf8'));
      if (validPolicy(raw.policy)) policy=raw.policy;
      if (raw.last && ['at','files','bytes','skipped'].every(key=>
        Number.isSafeInteger(raw.last[key]) && raw.last[key]>=0)) {
        const {at,files,bytes,skipped}=raw.last;
        last={at,files,bytes,skipped};
        for(const key of ['freeBeforeBytes','freeAfterBytes']) {
          if(Number.isSafeInteger(raw.last[key]) && raw.last[key]>=0)last[key]=raw.last[key];
        }
      }
    }
  } catch { /* A clean profile has no previous maintenance record. */ }
  function persist() {
    fs.mkdirSync(stateDir,{recursive:true});
    if (!validRoot(stateDir)) throw Error('LOCATION');
    const previous=fs.lstatSync(stateFile,{throwIfNoEntry:false});
    if (previous && !plain(previous)) throw Error('LOCATION');
    const tmp = stateFile + '.' + randomUUID() + '.tmp';
    fs.writeFileSync(tmp,JSON.stringify({policy,last}),{flag:'wx',mode:0o600});
    try { fs.renameSync(tmp,stateFile); }
    finally { try { fs.unlinkSync(tmp); } catch {} }
  }
  const status = (code) => ({ok:!code,code,...policy,last:last && {...last},running:active});
  function configure(value) {
    if (active || closed) return status('BUSY');
    if (!validPolicy(value)) return status('INVALID');
    const old=policy;
    policy={intervalDays:value.intervalDays,keepDays:value.keepDays};
    try { persist(); }
    catch { policy=old; return status('IO'); }
    return status();
  }
  async function run(force=false) {
    if (closed || active) return status('BUSY');
    if (!force && (!policy.intervalDays || (last && last.at<=now() &&
        now()-last.at<policy.intervalDays*DAY))) return status();
    if (busy() || (!force && !idle())) return status('BUSY');
    const base=root();
    const stop=()=>closed || busy() || base!==root();
    active=true;
    let code;
    try {
      const before=diskFree(base);
      const result=await perform({root:base,systemTemp,version,clearWeb,started,now:now(),
        keepDays:policy.keepDays,busy:stop});
      if (result.code || result.interrupted) code=result.code || 'BUSY';
      else {
        last={at:now(),files:result.files,bytes:result.bytes,skipped:result.skipped};
        // Physical availability is a separate measurement. Compression,
        // other writers and the system temp volume can change it independently.
        const after=diskFree(base);
        if(before!=null && after!=null)Object.assign(last,{freeBeforeBytes:before,freeAfterBytes:after});
        persist();
      }
    } catch { code='IO'; }
    finally { active=false; }
    return status(code);
  }
  function start() {
    if (closed || timer) return;
    const tick=async()=>{
      try { await run(); }
      catch { /* Maintenance must never interrupt startup or a pending job. */ }
      if (!closed) {
        timer=schedule(tick,15*60000);
        timer?.unref?.();
      }
    };
    timer=schedule(tick,60000);
    timer?.unref?.();
  }
  function stop() { closed=true; if (timer) cancel(timer); }
  return { status, configure, run, start, stop, running:()=>active };
}

function registerMaintenance({ipcMain,app,...options}) {
  const job = createMaintenance(options);
  const onlyMainFrame = fn => (event,request) => {
    if (!event.sender || event.sender.isDestroyed() || event.sender.mainFrame!==event.senderFrame) {
      return {ok:false,code:'INVALID'};
    }
    return fn(request);
  };
  ipcMain.handle('storage:maintenance',onlyMainFrame(()=>job.status()));
  ipcMain.handle('storage:maintenanceOptions',onlyMainFrame(request=>job.configure(request)));
  ipcMain.handle('storage:cleanExpired',onlyMainFrame(()=>job.run(true)));
  app.once('before-quit',job.stop);
  job.start();
  return job;
}
module.exports = { registerMaintenance, createMaintenance, sweep, expiry };
