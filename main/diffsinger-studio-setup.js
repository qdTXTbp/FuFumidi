'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {spawn}=require('node:child_process');
const {check,inside,localPath,entry}=require('./diffsinger-studio-paths');
const {runStudio,killTree}=require('./diffsinger-studio-run');
const {wheelName,sourceMatches,downloadEnvironment}=require('./diffsinger-studio-download');

const MiB=1024**2;
const lock=require('./diffsinger-studio-cpu.json');
const fingerprint=createHash('sha256').update(JSON.stringify(lock)).digest('hex');
const installName='ds-cpu-'+fingerprint.slice(0,12);
const readyFile='.fufumidi-ds-ready';
const normalize=s=>s.toLowerCase().replace(/[-_.]+/g,'-');
const stat=file=>fs.lstat(file).catch(e=>{if(e.code!=='ENOENT')throw e;});
const same=(a,b)=>a && b && a.dev===b.dev && a.ino===b.ino;

// Planning reads only metadata. Never run an arbitrary interpreter to discover
// its version. The actual probe follows explicit confirmation in execute().
async function matches(python,repo,signal) {
  try {
    const root=path.dirname(path.dirname(python));
    const cfg=path.join(root,'pyvenv.cfg');
    const st=await stat(cfg);
    if(!st?.isFile() || st.size>16384)return false;
    const data=await fs.readFile(cfg,'utf8');
    if(!/^version(?:_info)?\s*=\s*3\.12\./im.test(data) ||
        !/^include-system-site-packages\s*=\s*false\s*$/im.test(data))return false;
    const location=path.join(root,'Lib','site-packages');
    if(path.relative(location,await fs.realpath(location))!=='')return false;
    const names=new Set((await fs.readdir(location,{withFileTypes:true})).filter(d=>d.isDirectory() &&
      d.name.endsWith('.dist-info')).map(d=>normalize(d.name.slice(0,-10))));
    if(!lock.wheels.every(w=>names.has(normalize(w.name+'-'+w.version))))return false;
    return await sourceMatches(repo,lock,signal);
  } catch(e) {signal?.throwIfAborted();return false;}
}

function installedPaths(environment) {
  const root=path.join(environment,installName);
  return {root,python:path.join(root,'venv','Scripts','python.exe'),repo:path.join(root,'DiffSinger')};
}
async function managed(environment,signal) {
  const {root,python,repo}=installedPaths(environment);
  const st=await stat(root);
  if(!st)return null;
  const marker=path.join(root,readyFile);
  check(st.isDirectory() && path.relative(root,await fs.realpath(root))==='','UNSAFE_PATH');
  const info=await stat(marker);
  check(info?.isFile() && info.size===64 && (await fs.readFile(marker,'utf8'))===fingerprint,'SETUP_OCCUPIED');
  check((await entry('python',python)).real===python && await matches(python,repo,signal),'SETUP_CHANGED');
  return {python,repo};
}

function metadata() {
  check(lock.schema===1 && lock.python==='cp312-win_amd64' && lock.wheels.length===83 &&
    Object.keys(lock.files).length===120,'INVALID_SETUP_LOCK');
  const packages=lock.wheels.map(w=>{
    wheelName(w);
    return {name:w.name,version:w.version,bytes:w.bytes,source:new URL(w.url).hostname};
  });
  packages.push({name:lock.repo,version:lock.revision,
    bytes:Object.values(lock.files).reduce((n,[size])=>n+size,0),source:'github.com'});
  return packages;
}

// No shell, renderer arguments, external index configuration or pip caches.
function invoke(base,args,cwd,signal) {
  signal.throwIfAborted();
  const env={...process.env,TEMP:cwd,TMP:cwd,TMPDIR:cwd,MPLCONFIGDIR:cwd,NUMBA_CACHE_DIR:cwd};
  for(const key of Object.keys(env)) {
    if(/^(?:PYTHON.*|PIP_.*|VIRTUAL_ENV|.*_(?:TOKEN|API_KEY|SECRET|PASSWORD))$/i.test(key))delete env[key];
  }
  env.PIP_CONFIG_FILE=process.platform==='win32'?'nul':'/dev/null';
  env.PYTHONNOUSERSITE='1';
  env.PYTHONDONTWRITEBYTECODE='1';
  return new Promise((resolve,reject)=>{
    const child=spawn(base,['-I','-B',...args],{cwd,env,stdio:['ignore','ignore','pipe'],shell:false,windowsHide:true});
    let error,tail='';
    const stop=()=>killTree(child);
    signal.addEventListener('abort',stop,{once:true});
    child.stderr.setEncoding('utf8');
    child.stderr.on('data',line=>{tail=(tail+line).slice(-700);});
    child.on('error',e=>{error=e;});
    child.on('close',code=>{
      signal.removeEventListener('abort',stop);
      if(signal.aborted)return reject(signal.reason);
      if(error)return reject(error);
      if(code!==0)return reject(Object.assign(new Error(tail || 'CPU setup failed '+code),{code:'SETUP_INSTALL_FAILED'}));
      resolve();
    });
  });
}

async function probe(services,python,repo,signal,notify) {
  notify({stage:'setup-verify',done:0,total:1});
  const result=await runStudio(services,{python,request:{action:'probe',device:'cpu',repo}},signal,
    status=>notify({...status,stage:'setup-verify'}));
  check(result.ok && result.summary?.ready,'SETUP_PROBE_FAILED',result.error || result.summary?.missing?.join(', '));
  return result.summary;
}

async function removeCreated(root,dir,expected) {
  if(path.dirname(dir)!==root || !expected)return;
  const current=await stat(dir);
  if(same(expected,current) && current.isDirectory() && path.relative(dir,await fs.realpath(dir))==='') {
    await fs.rm(dir,{recursive:true,force:true,maxRetries:3,retryDelay:200});
  }
}

async function createVenv(base,root,scratch,signal) {
  const venv=path.join(root,'venv');
  await invoke(base,['-m','venv','--without-pip','--copies',venv],scratch,signal);
  const python=path.join(venv,'Scripts','python.exe');
  check((await entry('python',python)).real===python,'BAD_PYTHON');
  return python;
}

async function installLocal(base,python,scratch,{dir,requirements},signal,notify) {
  const pip=['-m','pip','--isolated','--python',python,'--disable-pip-version-check','--no-cache-dir','--no-input'];
  notify({stage:'setup-install',done:0,total:2});
  await invoke(base,[...pip,'install','--no-index','--no-deps','--only-binary=:all:','--no-compile',
    '--require-hashes','--find-links',dir,'--requirement',requirements],scratch,signal);
  notify({stage:'setup-install',done:1,total:2});
  await invoke(base,[...pip,'check'],scratch,signal);
  notify({stage:'setup-install',done:2,total:2});
}

async function install(services,plan,signal,notify) {
  const {environment,base}=plan;
  const {root,python,repo}=installedPaths(environment);
  const scratch=await fs.mkdtemp(path.join(environment,'.ds-setup-'));
  const scratchId=await fs.lstat(scratch);
  let rootId,committed=false;
  try {
    // Venv launchers store absolute paths. Build at the final name exclusively,
    // and expose it only after the ready marker has been written atomically.
    await fs.mkdir(root);
    rootId=await fs.lstat(root);
    await createVenv(base,root,scratch,signal);
    notify({stage:'setup-check',done:1,total:1});
    const fetcher=services.net?.fetch?.bind(services.net) || fetch;
    const wheels=await downloadEnvironment(lock,repo,scratch,signal,fetcher,notify);
    // A long download can outlive the original free-space observation.
    signal.throwIfAborted();
    const space=await fs.statfs(root);
    check(space.bavail*space.bsize>=plan.peakBytes-plan.downloadBytes,'NO_SPACE');
    await installLocal(base,python,scratch,wheels,signal,notify);
    check(await matches(python,repo,signal),'SETUP_CHANGED');
    const summary=await probe(services,python,repo,signal,notify);
    check(same(rootId,await stat(root)),'SETUP_CHANGED');
    const receipt=path.join(scratch,'ready');
    await fs.writeFile(receipt,fingerprint,{flag:'wx'});
    signal.throwIfAborted();
    await fs.rename(receipt,path.join(root,readyFile));
    signal.throwIfAborted();
    committed=true;
    return {python,repo,summary};
  } finally {
    try {if(!committed)await removeCreated(environment,root,rootId);}
    finally {await removeCreated(environment,scratch,scratchId);}
  }
}

function createSetup(services,paths) {
  const normal=()=>path.join(services.Paths.diffsingerRoot(),'studio');
  async function grant(session,python,repo) {
    return {python:await paths.grant(session,'python',python),repo:await paths.grant(session,'repo',repo),device:'cpu'};
  }
  async function defaults(session) {
    const env=normal();
    const result={...await paths.defaults(session),environment:env};
    try {
      if(await stat(env)) {
        await paths.grant(session,'environment',env);
        const reusable=await managed(env);
        if(reusable)Object.assign(result,await grant(session,reusable.python,reusable.repo));
      }
    } catch(e) {result.setupIssue=e.code || 'SETUP_CHANGED';}
    return result;
  }
  async function inspect(session,options) {
    check(process.platform==='win32' && process.arch==='x64','SETUP_PLATFORM');
    check(options && typeof options==='object' && !Array.isArray(options) &&
      Object.keys(options).every(k=>['environment','python','repo'].includes(k)),'BAD_REQUEST');
    const packages=metadata();
    const environment=localPath(options.environment || normal());
    const useDefault=environment===normal();
    if(!useDefault)await paths.authorize(session,'environment',environment);
    const parent=useDefault?path.dirname(environment):environment;
    const anchor=await fs.lstat(parent);
    check(anchor.isDirectory() && path.relative(parent,await fs.realpath(parent))==='','UNSAFE_PATH');
    const existing=await stat(environment);
    if(existing)check(existing.isDirectory() && !existing.isSymbolicLink(),'UNSAFE_PATH');
    const target=installedPaths(environment);
    for(const root of [services.Paths.tempDir(),services.Paths.diffsingerVoicebanksDir(),services.engineDir()]) {
      check(!inside(root,target.root) && !inside(target.root,root),'OVERLAP');
    }
    let prior;
    if(options.python && options.repo) {
      const python=await paths.authorize(session,'python',options.python);
      const repo=await paths.authorize(session,'repo',options.repo);
      if(await matches(python,repo))prior={python,repo};
    }
    if(!prior && existing)prior=await managed(environment);
    const reusable=Boolean(prior);
    const {python,repo}=prior || target;
    let base='';
    if(!reusable) {
      const candidate=services.setupPython?.();
      check(candidate,'SETUP_BASE_MISSING');
      base=(await entry('python',candidate)).path;
      const home=path.dirname(base);
      check((await stat(path.join(home,'python312.dll')))?.isFile() &&
        (await stat(path.join(home,'Lib','pip')) || await stat(path.join(home,'Lib','site-packages','pip')))?.isDirectory() &&
        (await stat(path.join(home,'Lib','venv')))?.isDirectory(),'SETUP_BASE_MISSING');
    }
    const space=await fs.statfs(parent);
    const freeBytes=space.bavail*space.bsize;
    const downloadBytes=reusable?0:packages.reduce((n,w)=>n+w.bytes,0);
    // Observed installed footprint was ~1.65 GiB. Reserve additional room
    // for wheel extraction and the temporary interpreter, without a pip cache.
    const peakBytes=reusable?32*MiB:downloadBytes+2432*MiB;
    return {environment,reusable,python,repo,base,parent,anchor,existing,freeBytes,downloadBytes,peakBytes,packages};
  }
  async function plan(session,options={}) {
    const detail=await inspect(session,options);
    const id=randomUUID();
    session.setupPlan={id,options,detail};
    const {environment,reusable,python,repo,downloadBytes,peakBytes,freeBytes,packages}=detail;
    return {ok:true,id,environment,reusable,python,repo,downloadBytes,peakBytes,freeBytes,packages,
      estimated:true,revision:lock.revision};
  }
  function execute(session,options) {
    check(options?.confirmed===true && Object.keys(options).every(k=>k==='id'||k==='confirmed'),'SETUP_CONFIRM');
    const expected=session.setupPlan;
    check(expected && expected.id===options.id,'SETUP_PLAN_REQUIRED');
    session.setupPlan=null;
    const work=async(task,notify)=>{
      const signal=task.control.signal;
      notify({stage:'setup-check',done:0,total:1});
      const detail=await inspect(session,expected.options);
      const previous=expected.detail;
      check(same(detail.anchor,previous.anchor) &&
        (detail.existing||previous.existing?same(detail.existing,previous.existing):true) &&
        ['environment','python','repo','base','reusable'].every(key=>previous[key]===detail[key]),'SETUP_CHANGED');
      check(detail.freeBytes>=detail.peakBytes,'NO_SPACE');
      signal.throwIfAborted();
      let found;
      if(detail.reusable) {
        const summary=await probe(services,detail.python,detail.repo,signal,notify);
        found={python:detail.python,repo:detail.repo,summary};
      } else {
        if(!detail.existing)await fs.mkdir(detail.environment);
        found=await install(services,detail,signal,notify);
      }
      const {python,repo}=await grant(session,found.python,found.repo);
      return {ok:true,stage:'setup-verify',output:repo,summary:{...found.summary,
        pythonPath:python,repo,device:'cpu',reused:detail.reusable}};
    };
    return {work,request:{action:'setup',reusable:expected.detail.reusable}};
  }
  return {defaults,plan,execute};
}

module.exports={createSetup,matches,installedPaths,metadata,createVenv,installLocal};
