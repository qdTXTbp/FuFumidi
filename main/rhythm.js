'use strict';

// Community music is data. No archives are extracted, and neither a renderer
// nor a catalogue can supply a filesystem path, protocol, or remote origin.
const {createHash}=require('node:crypto');
const fs=require('node:fs');
const {readDirectory}=require('./rhythm-directory');
const path=require('node:path');
const sources=require('./download-source');
const {pinnedPlan}=require('./fast-download').pure;
const HASH=/^[0-9a-f]{64}$/;
const hashId=value=>typeof value==='string'&&HASH.test(value);
const limits={index:2*1024*1024,level:64*1024*1024,part:8*1024*1024};
const sha=buf=>createHash('sha256').update(buf).digest('hex');

function urlsFor(file,source) {
  if(file!=='index.json'&&!hashId(file))throw Error('badCatalog');
  const branch='master';
  const part='community/rhythm/'+(file==='index.json'?file:'objects/'+file);
  return sources.orderUrls(sources.cnbRepoRawUrl(sources.CNB_REPO_PATH,branch,part),
    'https://raw.githubusercontent.com/'+sources.GH_REPO+'/'+branch+'/'+part,source);
}

function validateIndex(index,{omitLegacy=false}={}){
  if(index?.schema!==1||!Array.isArray(index.levels)||index.levels.length>2048)throw Error('badCatalog');
  const files=new Map();
  const identities=new Set();
  function allow(file,max) {
    if(!file||!hashId(file.hash)||!Number.isSafeInteger(file.size)||file.size<1||file.size>max||
        (files.has(file.hash)&&files.get(file.hash)!==file.size))throw Error('badCatalog');
    files.set(file.hash,file.size);
    return {hash:file.hash,size:file.size};
  }
  // Filter before registering any hashes. A legacy row in a public directory
  // must not disable adjacent six-key entries or authorize its old objects.
  const rows=omitLegacy?index.levels.filter(r=>!r||r.lanes!=null&&r.lanes!==4):index.levels;
  const levels=rows.map(r=>{
    if(!r||r.lanes!==6||typeof r.id!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(r.id)||!Number.isSafeInteger(r.version)||r.version<1||
       typeof r.title!=='string'||!r.title||r.title.length>120||!['light','standard','deluxe'].includes(r.kind)||
       !['fall','perform','conduct','story'].includes(r.mode)||!Array.isArray(r.parts)||r.parts.length>256)
      throw Error('badCatalog');
    const key=r.id+'@'+r.version;
    if(identities.has(key))throw Error('badCatalog');
    identities.add(key);
    const devices=r.devices||[],media=r.media||[];
    if(!Array.isArray(devices)||devices.length>5||
      devices.some(d=>!['keyboard','midi','pad','touch','pointer'].includes(d))||
      !Array.isArray(media)||media.length>16||r.kind!=='deluxe'&&(r.parts.length||media.length))throw Error('badCatalog');
    const parts=r.parts.map(p=>allow(p,limits.part));
    let j=0;
    const refs=media.map(m=>{
      if(!m||!hashId(m.hash)||!Array.isArray(m.parts)||!m.parts.length||m.parts.length>32)throw Error('badCatalog');
      let size=0;
      for(const hash of m.parts){
        const next=parts[j++];
        if(!next||next.hash!==hash)throw Error('badCatalog');
        size+=next.size;
      }
      if(size!==m.size)throw Error('badCatalog');
      return {hash:m.hash,size,parts:m.parts.slice()};
    });
    if(j!==parts.length||refs.reduce((sum,m)=>sum+m.size,0)>512*1024*1024)throw Error('badCatalog');
    return {id:r.id,version:r.version,title:r.title,mode:r.mode,kind:r.kind,lanes:r.lanes,...allow(r,limits.level),
      author:String(r.author||'').slice(0,96),description:String(r.description||'').slice(0,240),
      parts,media:refs,devices:[...new Set(devices)]};
  });
  return {files,levels};
}

function createCommunity({fast,getCache,source,task,startUrls=urlsFor}){
  const running=new Map();
  let known=new Map(),origins=new Map();
  async function run(id,fn){
    if(running.has(id))return {ok:false,error:'busy'};
    const ticket=task(id);
    running.set(id,ticket);
    try {
      const data=await fn(ticket);
      if(ticket.ctrl.signal.aborted)throw Error('canceled');
      ticket.done();
      return {ok:true,...data};
    }catch(err){
      if(ticket.ctrl.signal.aborted||err?.cancelled||err?.message==='canceled'){
        ticket.canceled();return {ok:false,canceled:true,error:'canceled'};
      }
      ticket.fail(String(err?.message||'downloadError'));
      if(err?.code==='DIGEST_MISMATCH')return {ok:false,error:'badHash'};
      return {ok:false,error:['badCatalog','badHash','unknownObject'].includes(err?.message)?err.message:'downloadError'};
    }finally{running.delete(id);}
  }
  const catalog=directory=>run('index',async ticket=>{
    const fetchJSON=async(url,shard)=>{
      if(ticket.ctrl.signal.aborted)throw Error('canceled');
      const res=await fast.downloadBuffer({url,ctrl:ticket.ctrl,maxBytes:shard?.size||limits.index,
        headers:{Accept:'application/json','User-Agent':'FuFumidi'},connectMs:7000,stallMs:8000});
      if(!res?.ok)throw Error('downloadError');
      if(shard&&(res.bytes.length!==shard.size||sha(res.bytes)!==shard.hash))throw Error('badHash');
      try{return JSON.parse(res.bytes.toString('utf8'));}catch{throw Error('badCatalog');}
    };
    if(directory){
      const files=new Map(),paths=new Map();
      const items=await readDirectory(directory,fetchJSON,validateIndex,source(),files,paths);
      known=files;origins=paths;
      return {levels:[],items,host:directory.repo};
    }
    let error;
    for(const url of startUrls('index.json',source())){
      if(ticket.ctrl.signal.aborted)break;
      try{
        const index=await fetchJSON(url);
        const {files,levels}=validateIndex(index,{omitLegacy:true});
        let items=[],paths=new Map(),notice='';
        if(index.directory){
          // A failed newer shard must not poison the existing v1 catalogue.
          try{
            const joined=new Map(files);
            items=await readDirectory(index.directory,fetchJSON,validateIndex,source(),joined,paths);
            for(const [hash,size] of joined)files.set(hash,size);
          }catch(e){paths=new Map();notice=e?.message==='badHash'?'badHash':'badCatalog';}
        }
        known=files;origins=paths;
        return {levels,items,notice,host:new URL(url).hostname};
      }catch(e){error=e;}
    }
    throw error||Error('downloadError');
  });
  const read=async(hash,progress)=>{
    if(typeof hash!=='string'||!HASH.test(hash)||!known.has(hash))return {ok:false,error:'unknownObject'};
    const size=known.get(hash);
    return run(hash,async ticket=>{
      const dest=path.join(getCache(),hash);
      let error;
      for(const url of origins.get(hash)||startUrls(hash,source())){
        if(ticket.ctrl.signal.aborted)break;
        try{
          await fast.downloadFast({urls:[url],dest,minSize:size,expectSize:size,maxSize:size,
            ...pinnedPlan(size,url,hash),resumeKey:hash,
            ctrl:ticket.ctrl,isUserAbort:ticket.isUserAbort,label:'Rhythm',
            onProgress:p=>{ticket.progress(p);progress?.({hash,received:p.received||0,total:size,host:new URL(url).hostname});}});
          const st=await fs.promises.lstat(dest);
          if(!st.isFile()||st.size!==size)throw Error('badHash');
          const bytes=await fs.promises.readFile(dest);
          if(sha(bytes)!==hash)throw Error('badHash');
          await fs.promises.unlink(dest).catch(()=>undefined);
          return {data:Uint8Array.from(bytes),host:new URL(url).hostname};
        }catch(e){
          error=e;
          if(e?.message==='badHash')await fs.promises.unlink(dest).catch(()=>undefined);
        }
      }
      throw error||Error('downloadError');
    });
  };
  function cancel(id){
    const ticket=running.get(id);
    if(!ticket)return false;
    ticket.isUserAbort.aborted=true;ticket.ctrl.abort();return true;
  }
  return {catalog,read,cancel};
}

function registerRhythmIpc({ipcMain,net}){
  const registry=require('./download-registry');
  const paths=require('./paths');
  const api=createCommunity({
    fast:require('./fast-download')({net,fs,path}),
    getCache:()=>paths.cacheDir('rhythm'),
    source:sources.currentSource,
    task:key=>registry.start({domain:'rhythm',key,title:key==='index'?'Rhythm · Index':'Rhythm · '+key.slice(0,8)})
  });
  ipcMain.handle('rhythm:catalog',(_,directory)=>api.catalog(directory));
  ipcMain.handle('rhythm:object',(event,hash)=>api.read(hash,p=>{
    if(!event.sender.isDestroyed())event.sender.send('rhythm:progress',p);
  }));
  const {dialog,BrowserWindow,shell}=require('electron');
  require('./rhythm-scenery').register({ipcMain,net,paths,registry,shell});
  const stopPublishing=require('./rhythm-publish').register({ipcMain,dialog,BrowserWindow,cache:()=>paths.cacheDir('rhythm')});
  ipcMain.handle('rhythm:cancel',(ev,hash)=>hash==='publish'?stopPublishing(ev.sender):api.cancel(hash));
}
module.exports={createCommunity,registerRhythmIpc,validateIndex,urlsFor};
