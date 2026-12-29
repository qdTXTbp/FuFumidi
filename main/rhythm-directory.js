'use strict';

// Community v2. A submission is public metadata only. Authors never supply a
// URL, local path, request headers, command, repository ref or redirect target.
const {createHash}=require('node:crypto');
const {cnbRepoRawUrl,cnbRepoReleaseUrl,orderUrls}=require('./download-source');
const MiB=1024**2;
const types=['light','standard','deluxe','midi','theme','background','sfx'];
const isChart=k=>types.slice(0,3).includes(k);
const isHash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const hash=b=>createHash('sha256').update(b).digest('hex');
const budget=10*1024**3;
const max=Object.freeze({theme:128*1024,light:64*MiB,standard:64*MiB,deluxe:64*MiB,midi:128*MiB,background:256*MiB,sfx:32*MiB});
const mimeTypes={midi:['audio/midi'],theme:['application/json'],sfx:['audio/wav','audio/x-wav','audio/mpeg'],
  background:['image/jpeg','image/png','image/webp','video/mp4','video/webm']};
const rights=['CC0','CC BY 4.0','CC BY-ND 4.0','CC BY-SA 4.0','permission'];
const safeRepo=v=>typeof v==='string'&&/^[\w][\w-]{0,63}\/[\w][\w.-]{0,95}$/.test(v)&&!v.includes('..')&&!v.endsWith('.');
const ensure=value=>{if(!value)throw Error('badCatalog');};
const str=(v,n,empty=false)=>typeof v==='string'&&v.length<=n&&(empty||!!v.trim())&&
  !/[\x00-\x1f\u007f\u202a-\u202e\u2066-\u2069]|(?:\b[a-z]:[\\/]|file:|\/Users\/|\/home\/|\\\\)/i.test(v);
const integer=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
const only=(obj,keys)=>obj&&Object.getPrototypeOf(obj)===Object.prototype&&Object.keys(obj).every(key=>keys.includes(key));
const hosts=['github','cnb'];
function host(value) {
  ensure(only(value,['repo','platform'])&&hosts.includes(value.platform)&&safeRepo(value.repo));
  return {repo:value.repo,platform:value.platform};
}
const releaseTag=r=>'fu-'+r.id+'-v'+r.version;
const assetUrl=(ref,tag,file)=>ref.platform==='cnb'?cnbRepoReleaseUrl(ref.repo,tag,file):
  'https://github.com/'+ref.repo+'/releases/download/'+tag+'/'+file;
function sourceList(row,file,mode) {
  const refs=row.hosts.map(host);
  const authors=refs.map(ref=>assetUrl(ref,releaseTag(row),file));
  if(mode==='cnb'||mode==='github')authors.sort((x,y)=>Number(y.startsWith('https://'+mode+'.'))-Number(x.startsWith('https://'+mode+'.')));
  if(row.allowMirror&&row.mirror?.state==='active'){
    const gh=assetUrl({platform:'github',repo:'qdTXTbp/FuFumidi-Community'},'approved',file);
    const cnb=assetUrl({platform:'cnb',repo:'FuFuCloud-mirror/FuFumidi-Community'},'approved',file);
    authors.push(...orderUrls(cnb,gh,mode));
  }
  return [...new Set(authors)];
}
function checkEntry(raw,validateIndex,{submission=false}={}){
  ensure(only(raw,['schema','id','version','author','title','kind','license','credit','allowMirror','minimum','hash','size','hosts',
    'description','mode','parts','devices','media','musicKey','duration','level','lanes','peak','targets','mime','parent','mirror','colors','sequence']));
  ensure(raw.schema===2&&types.includes(raw.kind)&&raw.minimum==='7.7.2'&&typeof raw.id==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(raw.id));
  ensure(integer(raw.version,1,1e6)&&str(raw.author,64)&&str(raw.title,120)&&rights.includes(raw.license)&&str(raw.credit,200));
  ensure(isHash(raw.hash)&&integer(raw.size,1,max[raw.kind])&&typeof raw.allowMirror==='boolean'&&
    Array.isArray(raw.hosts)&&raw.hosts.length>=1&&raw.hosts.length<=2);
  ensure(raw.mirror===undefined||!submission&&only(raw.mirror,['state'])&&['active','paused','withdrawn'].includes(raw.mirror.state));
  ensure(!raw.mirror||raw.allowMirror||raw.mirror.state!=='active');
  ensure(!submission||!Object.hasOwn(raw,'mirror'));
  ensure(!raw.hosts.map(host).some(p=>/^(qdTXTbp\/FuFumidi|FuFuCloud-mirror\/FuFuMIDI)(-Community)?$/i.test(p.repo)));
  ensure((raw.parent===undefined||str(raw.parent,192,true))&&(raw.description===undefined||str(raw.description,240,true)));
  ensure(new Set(raw.hosts.map(h=>h.platform+':'+h.repo.toLowerCase())).size===raw.hosts.length);
  if(!isChart(raw.kind))ensure(['devices','mode','parts','media','level','peak','targets','lanes'].every(k=>!(k in raw)));
  if(!isChart(raw.kind)&&raw.kind!=='midi')ensure(['musicKey','sequence','duration'].every(k=>!(k in raw)));
  if(raw.kind!=='theme')ensure(raw.parent===undefined&&raw.colors===undefined);
  if(isChart(raw.kind))ensure(raw.mime===undefined);
  ensure(Buffer.byteLength(JSON.stringify(raw))<=10240);
  if(isChart(raw.kind)||raw.kind==='midi'){
    ensure(typeof raw.musicKey==='string'&&/^[a-f0-9]{64}\.\d{1,5}$/.test(raw.musicKey)&&integer(raw.sequence,0,65535)&&
      raw.musicKey.endsWith('.'+raw.sequence)&&integer(raw.duration,1,86400000));
  }
  if(isChart(raw.kind)){
    ensure(raw.lanes===6&&integer(raw.targets,1,1200000)&&integer(raw.peak,1,7));
    ensure(typeof raw.level==='string'&&(/^(?:[1-9]|1[0-5])$/.test(raw.level)||
      ['easy','normal','hard','adaptive','expert','original','master','custom'].includes(raw.level)));
    ensure(Array.isArray(raw.media)&&raw.media.every(x=>only(x,['hash','size','parts']))&&
      Array.isArray(raw.parts)&&raw.parts.every(x=>only(x,['hash','size'])));
    validateIndex({schema:1,levels:[raw]});
  }else{
    ensure(mimeTypes[raw.kind].includes(raw.mime)&&raw.mode===undefined&&raw.parts===undefined&&raw.media===undefined&&raw.devices===undefined);
    if(raw.kind==='midi')ensure(raw.musicKey.startsWith(raw.hash+'.'));
  }
  if(raw.colors!==undefined)ensure(raw.kind==='theme'&&Array.isArray(raw.colors)&&raw.colors.length===4&&
    raw.colors.every(c=>typeof c==='string'&&/^#[\da-f]{6}$/i.test(c)));
  return raw;
}
// Budget is a snapshot under the maintainer's exclusive lock. Unknown capacity
// always fails closed. MiB already reserved for updates/GPU is never consumed.
function mirrorBudget(input,objects){
  const values=['available','reserve','used','history','pending'];
  if(!input||values.some(k=>!integer(input[k],0,Number.MAX_SAFE_INTEGER)))
    return {state:'metadata-only',allowed:false,cap:0};
  ensure(input.hashes===undefined||Array.isArray(input.hashes)&&input.hashes.every(isHash));
  const known=new Set(input.hashes||[]);
  const capacity=Math.min(budget,Math.max(0,input.available-input.reserve+input.used+input.history));
  let added=0;
  for(const p of objects){
    ensure(isHash(p.hash)&&integer(p.size,1,256*MiB));
    if(!known.has(p.hash)){added+=p.size;known.add(p.hash);}
  }
  const total=input.used+input.history+input.pending+added;
  const ratio=capacity?total/capacity:Infinity;
  const state=ratio>=.9?'paused':ratio>=.7?'warning':'ok';
  return {allowed:state!=='paused',state,cap:capacity,added,total};
}
function catalogSource(r,relative='index.json'){
  const ref=host(r);
  return ref.platform==='cnb'?cnbRepoRawUrl(ref.repo,'master',relative):'https://raw.githubusercontent.com/'+ref.repo+'/master/'+relative;
}
async function readDirectory(ref,fetchJSON,validateIndex,mode,files,paths){
  const index=await fetchJSON(catalogSource(ref));
  ensure(index?.schema===2&&Array.isArray(index.shards)&&index.shards.length<=256);
  let bytes=0;
  const seen=new Set(),shards=new Set(),items=[];
  for(const shard of index.shards){
    ensure(types.includes(shard?.kind)&&isHash(shard.hash)&&!shards.has(shard.hash)&&
      integer(shard.size,1,1024*1024)&&(bytes+=shard.size)<=48*MiB);
    shards.add(shard.hash);
    const list=await fetchJSON(catalogSource(ref,shard.kind+'/'+shard.hash+'.json'),shard);
    ensure(Array.isArray(list)&&list.length<=1000);
    for(const entry of list){
      if(isChart(shard.kind)&&entry?.kind===shard.kind&&(entry.lanes===4||entry.lanes==null))continue;
      checkEntry(entry,validateIndex);
      ensure(entry.kind===shard.kind);
      const key=entry.id.toLowerCase()+'@'+entry.version;
      ensure(items.length<30000&&!seen.has(key));
      seen.add(key);items.push(entry);
      for(const file of [entry,...entry.parts||[]]){
        ensure(!files.has(file.hash)||files.get(file.hash)===file.size);
        files.set(file.hash,file.size);
        const urls=[...new Set([...(paths.get(file.hash)||[]),...sourceList(entry,file.hash,mode)])];
        paths.set(file.hash,urls.slice(0,6));
      }
    }
  }
  return items;
}
module.exports={checkEntry,hash,sourceList,releaseTag,readDirectory,mirrorBudget,safeRepo,isChart,types,catalogSource};
