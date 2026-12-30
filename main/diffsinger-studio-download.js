'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {check,inside}=require('./diffsinger-studio-paths');
const {safeExtractFile}=require('./zip-safe');

const hosts=new Set(['files.pythonhosted.org','download-r2.pytorch.org','download.pytorch.org',
  'codeload.github.com','raw.githubusercontent.com']);
const sha256=data=>createHash('sha256').update(data).digest('hex');
const repoBound=8*1024**2;
function wheelName(item) {
  const url=new URL(item.url);
  const name=decodeURIComponent(path.posix.basename(url.pathname));
  const filename=/^[a-z0-9_.+-]+-(?:cp3[0-9]+|py[23](?:\.py3)?)-(?:cp312|none|abi3)-(?:win_amd64|any)\.whl$/i;
  check(filename.test(name) && Number.isSafeInteger(item.bytes) && item.bytes>0 &&
    /^[a-f0-9]{64}$/.test(item.sha256) && /^[a-z0-9.-]+$/.test(item.name) &&
    /^[a-z0-9.+_-]+$/i.test(item.version),'INVALID_SETUP_LOCK');
  return name;
}

// No mirrors, remote configuration, renderer URLs or redirections. TLS and
// SHA-256 are both required. Never trust a size from the response alone.
async function receive({url,dest,limit,hash},signal,fetcher,advance) {
  const endpoint=new URL(url);
  check(endpoint.protocol==='https:' && hosts.has(endpoint.hostname) &&
    !endpoint.port && !endpoint.username && !endpoint.password,'UNSAFE_DOWNLOAD');
  for(let retry=0;retry<2;retry++) {
    signal.throwIfAborted();
    const file=await fs.open(dest,'wx',0o600);
    // A single stalled wheel must not block an otherwise complete installation
    // for ten minutes. Keep the overall limit for slow, progressing downloads.
    const idle=new AbortController();
    const request=AbortSignal.any([signal,idle.signal,AbortSignal.timeout(600000)]);
    const timer=setTimeout(()=>idle.abort(),45000);
    timer.unref?.();
    let failure;
    try {
      const response=await fetcher(url,{signal:request,
        credentials:'omit',redirect:'error',cache:'no-store'});
      if(response.status!==200 || !response.body || response.redirected ||
          Number(response.headers.get('content-length'))>limit) {
        await response.body?.cancel?.();
        check(false,'SETUP_DOWNLOAD_FAILED',endpoint.hostname+' '+response.status);
      }
      const sum=createHash('sha256');
      let size=0;
      for await(const chunk of response.body) {
        request.throwIfAborted();
        if (chunk.length)timer.refresh();
        size+=chunk.length;
        check(size<=limit,'SETUP_OVERSIZE');
        sum.update(chunk);
        await file.writeFile(chunk);
        advance?.(size);
      }
      request.throwIfAborted();
      check(size>0 && (!hash || size===limit),'SETUP_SIZE_MISMATCH');
      if(hash)check(sum.digest('hex')===hash,'SETUP_HASH_MISMATCH',path.basename(dest));
      return size;
    } catch(e) {
      if(request.aborted || e.name==='TimeoutError')failure=Object.assign(Error(endpoint.hostname),{code:'SETUP_TIMEOUT'});
      else if(e.name==='TypeError' || !e.code)failure=Object.assign(Error(endpoint.hostname),{code:'SETUP_DOWNLOAD_FAILED'});
      else failure=e;
    }
    finally {clearTimeout(timer);await file.close();}
    await fs.unlink(dest);
    signal.throwIfAborted();
    if(retry || ['ENOSPC','SETUP_OVERSIZE','SETUP_HASH_MISMATCH'].includes(failure.code))throw failure;
  }
}

async function pool(items,signal,work) {
  let index=0,stop=new AbortController(),failure;
  const shared=AbortSignal.any([signal,stop.signal]);
  async function consume() {
    while(!shared.aborted && index<items.length) {
      try {await work(items[index++],shared);}
      catch(e){if(!failure)failure=e;stop.abort();}
    }
  }
  await Promise.all(Array.from({length:Math.min(items.length,4)},consume));
  signal.throwIfAborted();
  if(failure)throw failure;
}

async function sourceMatches(root,lock,signal) {
  // Only the locked source files are copied, even if the archive contains
  // examples or a training directory. Reject links and unreviewed payloads.
  for(const [part,[size,hash]] of Object.entries(lock.files)) {
    signal?.throwIfAborted();
    const file=path.resolve(root,part);
    if(!inside(root,file) || !/^[a-z0-9_/.-]+$/i.test(part))return false;
    const st=await fs.lstat(file).catch(()=>null);
    if(!st?.isFile() || st.size!==size || path.relative(file,await fs.realpath(file))!=='' ||
        sha256(await fs.readFile(file))!==hash)return false;
  }
  return true;
}

async function getSource(lock,repo,tmp,signal,fetcher) {
  check(lock.repo==='openvpi/DiffSinger' && /^[0-9a-f]{40}$/.test(lock.revision),'INVALID_SETUP_LOCK');
  const file=path.join(tmp,'openvpi.zip');
  const extracted=path.join(tmp,'snapshot');
  try {
    await receive({url:'https://codeload.github.com/'+lock.repo+'/zip/'+lock.revision,dest:file,
      limit:repoBound},signal,fetcher);
  } catch(e) {
    signal.throwIfAborted();
    if(e.code==='ENOSPC'||e.code==='SETUP_OVERSIZE')throw e;
    // Some networks block codeload. Fetch only exact files from the same
    // immutable OpenVPI commit, applying the same per-file digests.
    await pool(Object.entries(lock.files),signal,async([part,[limit,hash]],current)=>{
      const dest=path.join(repo,part);
      check(inside(repo,dest),'INVALID_SETUP_LOCK');
      await fs.mkdir(path.dirname(dest),{recursive:true});
      if(!limit)await fs.writeFile(dest,'',{flag:'wx'});
      else await receive({url:'https://raw.githubusercontent.com/'+lock.repo+'/'+lock.revision+'/'+part,
        dest,limit,hash},current,fetcher);
    });
    check(await sourceMatches(repo,lock,signal),'SETUP_SOURCE_MISMATCH');
    return;
  }
  signal.throwIfAborted();
  const report=await safeExtractFile(file,extracted,{maxEntries:1024,maxTotalBytes:repoBound,overwrite:false});
  check(report.ok,'SETUP_SOURCE_MISMATCH');
  const source=path.join(extracted,'DiffSinger-'+lock.revision);
  check(await sourceMatches(source,lock,signal),'SETUP_SOURCE_MISMATCH');
  for(const part of Object.keys(lock.files)) {
    signal.throwIfAborted();
    const dest=path.join(repo,part);
    await fs.mkdir(path.dirname(dest),{recursive:true});
    await fs.copyFile(path.join(source,part),dest,fs.constants.COPYFILE_EXCL);
  }
}

async function downloadEnvironment(lock,repo,tmp,signal,fetcher,notify) {
  const total=lock.wheels.reduce((n,w)=>n+w.bytes,0);
  let done=0,last=0;
  notify({stage:'setup-download',done,total,message:lock.repo});
  await fs.mkdir(repo);
  await getSource(lock,repo,tmp,signal,fetcher);
  await fs.writeFile(path.join(repo,'.revision'),lock.revision+'\n',{flag:'wx'});
  const dir=path.join(tmp,'wheels');
  await fs.mkdir(dir);
  await pool(lock.wheels,signal,async(item,current)=>{
    const dest=path.join(dir,wheelName(item));
    let max=0;
    await receive({url:item.url,dest,limit:item.bytes,hash:item.sha256},current,fetcher,size=>{
      if(size>max){done+=size-max;max=size;}
      const now=Date.now();
      if(now-last>120 || done===total) {
        notify({stage:'setup-download',done,total,message:item.name});
        last=now;
      }
    });
  });
  const requirements=path.join(tmp,'wheels.lock');
  await fs.writeFile(requirements,lock.wheels.map(w=>w.name+'=='+w.version+' --hash=sha256:'+w.sha256).join('\n')+'\n',{flag:'wx'});
  return {dir,requirements};
}

module.exports={wheelName,sourceMatches,downloadEnvironment,receive};
