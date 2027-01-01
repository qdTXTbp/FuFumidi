import {records, settingsForRecipe, workbenchSettings} from './recipe-settings.js';
import {checkDoc,ensure,keyId} from './document.js';
import {readTrackAudio} from '../sing_transport.js';

// Versions refer to immutable, content-addressed blocks. Move the history cursor
// and publish new blocks in one IDB transaction, or leave the previous head intact.
const MB=1024**2,MAX_FILE=256*MB,MAX_PACK=480*MB,MAX_DOC=96*MB,MAX_INDEX=8*MB;
const bytesOf=data=>data instanceof Uint8Array?data:new Uint8Array(data);
const encoder=new TextEncoder();
const magic=encoder.encode('FUFLOW01');
const encode=x=>encoder.encode(JSON.stringify(x));
const decode=bytes=>JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes),(k,v)=>{
  ensure(!['__proto__','constructor','prototype'].includes(k));
  return v;
});
const label=x=>String(x||'').trim().slice(0,180);
export const fileName=p=>label(String(p||'').split(/[\\/]/).pop());
const hashKey=k=>typeof k==='string'&&/^[0-9a-f]{64}$/.test(k);
export async function sha256(data){
  const bytes=new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256',bytesOf(data)));
  return Array.from(bytes,v=>v.toString(16).padStart(2,'0')).join('');
}
let opening;
function database(){
  if(!opening)opening=new Promise((resolve,reject)=>{
    const req=indexedDB.open('FuFumidi-Creation',2);
    req.onupgradeneeded=()=>{
      const db=req.result;
      for(const key of ['projects','blocks','feedback'])if(!db.objectStoreNames.contains(key)){
        const store=db.createObjectStore(key);
        if(key==='feedback')store.createIndex('at','at');
      }
    };
    req.onsuccess=()=>{
      req.result.onversionchange=()=>{req.result.close();opening=null;};
      resolve(req.result);
    };
    req.onerror=req.onblocked=()=>reject(Error('projectStorage'));
  }).catch(err=>{opening=null;throw err;});
  return opening;
}
// Analysis cache is bounded and independent of project history. Every saved
// project contains its own evidence, even after the queue has been cleared.
export async function cacheFeedback(bytes,data=null){
  const hash=await sha256(bytes);
  const db=await database();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(['feedback'],data?'readwrite':'readonly');
    const items=tx.objectStore('feedback');
    let result;
    if(data){
      items.put({at:Date.now(),data:decode(encode(data))},hash);
      items.count().onsuccess=e=>{
        let remove=e.target.result-500;
        if(remove>0)items.index('at').openKeyCursor().onsuccess=event=>{
          const cursor=event.target.result;
          if(cursor&&remove-->0){items.delete(cursor.primaryKey);cursor.continue();}
        };
      };
    }else items.get(hash).onsuccess=e=>{result=e.target.result?.data;};
    tx.oncomplete=()=>resolve(result);
    tx.onabort=()=>reject(Error('projectStorage'));
  });
}
// Local review candidates share the evictable evidence store. Never put source audio here.
export async function cacheInspection(key,results=null){
  ensure(/^review-[a-zA-Z0-9_-]{1,64}$/.test(key),'invalidClip');
  const db=await database();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(['feedback'],results?'readwrite':'readonly');
    const store=tx.objectStore('feedback');
    let value;
    if(results){
      const at=Date.now();
      store.put({at,results},key);
      let count=0;
      store.index('at').openKeyCursor(null,'prev').onsuccess=e=>{
        const cursor=e.target.result;
        if(!cursor)return;
        if(String(cursor.primaryKey).startsWith('review-')&&(++count>24||cursor.key<at-7*86400000))store.delete(cursor.primaryKey);
        cursor.continue();
      };
    }else store.get(key).onsuccess=e=>{value=e.target.result?.results;};
    tx.oncomplete=()=>resolve(value);
    tx.onabort=()=>reject(Error('projectStorage'));
  });
}

async function transact(mode,body) {
  const db=await database();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(['projects','blocks'],mode);
    let value,problem;
    const abort=err=>{problem=err;tx.abort();};
    tx.oncomplete=()=>resolve(value);
    tx.onabort=()=>reject(problem||new Error('projectStorage'));
    try {body(tx.objectStore('projects'),tx.objectStore('blocks'),result=>{value=result;},abort);}
    catch(err){abort(err);}
  });
}
const getBlock=key=>transact('readonly',(_,b,done)=>{b.get(key).onsuccess=e=>done(e.target.result);});
export const getProject=id=>transact('readonly',(p,_,done)=>{p.get(id).onsuccess=e=>done(e.target.result);});
export const listProjects=()=>transact('readonly',(p,_,done)=>{
  p.getAll().onsuccess=e=>done(e.target.result.sort((a,b)=>b.updated-a.updated).map(({id,name,head,updated,versions})=>
    ({id,name,head,updated,count:versions.length})));
});
const getVersion=(project,id=project.head)=>project.versions.find(v=>v.id===id);
export function validateProject(p) {
  ensure(p?.schema===1&&typeof p.name==='string'&&p.name.length<=180&&typeof p.id==='string');
  ensure(Array.isArray(p.versions)&&p.versions.length>0&&p.versions.length<=2048);
  ensure(Array.isArray(p.assets)&&p.assets.length<=8192&&Array.isArray(p.redo)&&p.redo.length<=p.versions.length);
  const versions=new Set(),assets=new Set();
  const validId=v=>typeof v==='string'&&/^[\w-]{1,100}$/.test(v);
  for(const v of p.versions){
    ensure(validId(v.id)&&!versions.has(v.id)&&hashKey(v.sha256)&&typeof v.name==='string'&&v.name.length<=180);
    ensure(!v.parent?versions.size===0:versions.has(v.parent));
    versions.add(v.id);
  }
  ensure(versions.has(p.head)&&p.redo.every(id=>versions.has(id)));
  for(const a of p.assets) {
    ensure(validId(a.id)&&!assets.has(a.id)&&typeof a.name==='string'&&typeof a.kind==='string');
    ensure(!a.version||versions.has(a.version));
    ensure(Array.isArray(a.parents)&&a.parents.every(id=>assets.has(id)));
    ensure(a.sha256?hashKey(a.sha256):!a.embedded);
    ensure(Number.isSafeInteger(a.size)&&a.size>=0);
    assets.add(a.id);
  }
  ensure(encode(p).length<MAX_INDEX,'tooLarge');
  return p;
}
export async function persist(p,blocks=new Map()) {
  const next=validateProject({...p,updated:Date.now(),revision:p.revision+1});
  return transact('readwrite',(projects,store,done,abort)=>{
    projects.get(p.id).onsuccess=e=>{
      try{
        const old=e.target.result;
        ensure((old?.revision||0)===p.revision,'projectChanged');
        for(const [id,data] of blocks)store.put(data,id);
        projects.put(next,p.id);
        done(next);
      }catch(error){abort(error);}
    };
  });
}
export async function removeProject(p) {
  return transact('readwrite',(projects,store,done,abort)=>{
    projects.getAll().onsuccess=e=>{
      try{
        const all=e.target.result;
        ensure(all.find(other=>other.id===p.id)?.revision===p.revision,'projectChanged');
        const live=new Set(all.filter(other=>other.id!==p.id).flatMap(other=>Array.from(references(other))));
        for(const hash of references(p))if(!live.has(hash))store.delete(hash);
        projects.delete(p.id);
        done(true);
      }catch(err){abort(err);}
    };
  });
}
async function compress(raw){
  const stream=new Blob([raw]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
async function unpack(raw,max=MAX_DOC){
  const reader=new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const list=[];
  let size=0;
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      ensure(size<=max,'tooLarge');
      list.push(value);
    }
  }finally{await reader.cancel().catch(()=>{});}
  const out=new Uint8Array(size);
  let pos=0;
  for(const v of list){out.set(v,pos);pos+=v.byteLength;}
  return out;
}
async function decodeVersion(data,limit=MAX_DOC){
  const raw=await unpack(data,Math.min(MAX_DOC,limit));
  return {doc:checkDoc(decode(raw)),size:raw.length};
}
export async function readVersion(p,id=p.head,read=getBlock){
  const version=getVersion(p,id);
  ensure(version,'missing');
  const data=await read(version.sha256);
  ensure(data&&await sha256(data)===version.sha256,'checksum');
  return (await decodeVersion(data)).doc;
}
export const emptyProject=name=>({schema:1,id:keyId(),name:label(name)||'MIDI',created:Date.now(),revision:0,assets:[],
  versions:[],head:'',redo:[],layout:{},recipes:[]});
export async function makeAsset({name,kind='midi',path='',bytes=null,size=0,parents=[],version='',embedded=true,sha256:knownHash=''}){
  const data=bytes?bytesOf(bytes):null;
  if(data)ensure(data.byteLength>0&&data.byteLength<=MAX_FILE,'tooLarge');
  const hash=data?await sha256(data):knownHash;
  const asset={id:keyId(),kind,name:fileName(name||path),path:String(path),size:data?.byteLength||size,
    sha256:hash,embedded:!!data&&embedded,parents:[...parents],version,at:Date.now()};
  return {asset,data:asset.embedded?data:null};
}
export async function readSource(path,kind,bridge=globalThis.window?.fuBridge){
  if(!path)return null;
  if(['audio','video'].includes(kind))return readTrackAudio(bridge,path);
  if(kind==='score'&&/\.(musicxml|mxl|xml)$/i.test(path)&&bridge?.readScoreFile)
    return (await bridge.readScoreFile(path))?.bytes||null;
  const bytes=await bridge?.readBinary?.(path);
  return bytes?bytesOf(bytes):null;
}
export async function readAsset(a,read=getBlock,external=readSource) {
  const data=a.embedded?await read(a.sha256):await external(a.path,a.kind);
  ensure(data,'missing');
  if(a.sha256)ensure(await sha256(data)===a.sha256,'checksum');
  return bytesOf(data);
}
export async function relinkAsset(p,id,bytes,path=''){
  const a=p.assets.find(item=>item.id===id);
  ensure(a,'missing');
  const data=bytesOf(bytes);
  ensure(data.byteLength>0&&data.byteLength<=MAX_FILE,'tooLarge');
  const hash=await sha256(data);
  ensure(!a.sha256||a.sha256===hash,'checksum');
  ensure(!a.size||a.size===data.byteLength,'checksum');
  const replacement={...a,path,embedded:true,sha256:hash,size:data.byteLength};
  return persist({...p,assets:p.assets.map(item=>item.id===id?replacement:item)},new Map([[hash,data]]));
}
export function withAssets(p,entries,blocks=new Map()){
  const assets=p.assets.slice();
  for(const {asset,data} of entries){
    assets.push(asset);
    if(asset.embedded)blocks.set(asset.sha256,data);
  }
  return {project:{...p,assets},blocks};
}
export async function freeze(p,doc,name,{entries=[],report=null,operation='snapshot'}={}){
  const raw=encode(checkDoc(doc));
  ensure(raw.byteLength<=MAX_DOC,'tooLarge');
  const bytes=await compress(raw),hash=await sha256(bytes);
  const version={id:keyId(),name:label(name)||'v'+(p.versions.length+1),parent:p.head||'',at:Date.now(),
    sha256:hash,size:raw.byteLength,operation,report};
  const {project,blocks}=withAssets(p,entries,new Map([[hash,bytes]]));
  const next={...project,versions:[...p.versions,version],head:version.id,redo:[]};
  return {project:validateProject(next),blocks};
}
export function moveHistory(p,direction){
  const undo=direction==='undo',current=getVersion(p),next=undo?current.parent:p.redo.at(-1);
  ensure(next&&(undo||getVersion(p,next)?.parent===p.head),'noHistory');
  return {...p,head:next,redo:undo?[...p.redo,p.head]:p.redo.slice(0,-1)};
}
function references(p){
  const refs=new Set(p.versions.map(v=>v.sha256));
  for(const a of p.assets)if(a.embedded)refs.add(a.sha256);
  return refs;
}

// Pack uses a fixed-size header, a checked index and a series of binary blocks.
// Never deserialize a backup as an instruction to read from the local machine.
function transferable(p){
  const media=new Set(p.assets.filter(a=>a.kind==='audio'||a.kind==='video').map(a=>a.id));
  const recipes=records(p.recipes).slice(0,128).map(r=>{
    if(r.name==='workbench'){
      const config=settingsForRecipe(r);
      if(!media.has(config.asset))config.asset='';
      return workbenchSettings(config);
    }
    return {name:label(r.name),steps:records(r.steps).slice(0,24).map(step=>({
      type:label(step.type),preset:label(step.preset)
    }))};
  });
  return {...p,assets:p.assets.map(a=>({...a,name:fileName(a.name),path:''})),recipes,jobs:[]};
}
export async function backup(p,read=getBlock){
  validateProject(p);
  const entries=[],blocks=[];
  let size=0;
  for(const hash of references(p)){
    const data=await read(hash);
    ensure(data&&await sha256(data)===hash,'checksum');
    size+=data.byteLength;
    ensure(size<=MAX_PACK,'tooLarge');
    entries.push({hash,size:data.byteLength});
    blocks.push(data);
  }
  const index=encode({version:1,project:transferable(p),entries});
  ensure(index.length<=MAX_INDEX,'tooLarge');
  const head=new Uint8Array(44);
  head.set(magic);
  new DataView(head.buffer).setUint32(8,index.length,true);
  head.set(Uint8Array.from((await sha256(index)).match(/../g),h=>parseInt(h,16)),12);
  return new Blob([head,index,...blocks],{type:'application/octet-stream'});
}
export async function restorePack(input){
  const file=input instanceof Blob?input:new Blob([input]);
  ensure(file.size>=44&&file.size<=MAX_PACK+MAX_INDEX+44,'tooLarge');
  const head=new Uint8Array(await file.slice(0,44).arrayBuffer());
  ensure(magic.every((v,i)=>head[i]===v),'incompatible');
  const len=new DataView(head.buffer).getUint32(8,true);
  ensure(len>0&&len<=MAX_INDEX&&file.size>44+len,'invalidProject');
  const index=new Uint8Array(await file.slice(44,44+len).arrayBuffer());
  ensure(await sha256(index)===Array.from(head.subarray(12),v=>v.toString(16).padStart(2,'0')).join(''),'checksum');
  const {version,project:p,entries}=decode(index);
  ensure(version===1&&Array.isArray(entries),'incompatible');
  const project=transferable(validateProject(p));
  project.id=keyId();project.revision=0;
  const blocks=new Map(),needed=references(project);
  const docs=new Set(project.versions.map(v=>v.sha256));
  let pos=len+44,remaining=1024*MB;
  ensure(entries.length===needed.size);
  for(const item of entries){
    ensure(needed.delete(item.hash)&&Number.isSafeInteger(item.size)&&item.size>0&&item.size<=MAX_FILE&&pos+item.size<=file.size);
    const data=new Uint8Array(await file.slice(pos,pos+item.size).arrayBuffer());
    ensure(await sha256(data)===item.hash,'checksum');
    if(docs.has(item.hash))remaining-=(await decodeVersion(data,remaining)).size;
    blocks.set(item.hash,data);
    pos+=item.size;
  }
  ensure(!needed.size&&pos===file.size);
  for(const a of project.assets)if(a.embedded)ensure(a.size===blocks.get(a.sha256).byteLength,'checksum');
  return {project,blocks};
}
