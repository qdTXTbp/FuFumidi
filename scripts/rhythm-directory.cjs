'use strict';
// Maintainer-only tool. Input is a reviewed, private JSON list. Output contains
// only public metadata. This script does not upload, mirror, or contact anyone.
const fs=require('node:fs');
const path=require('node:path');
const {hash,types,checkEntry,mirrorBudget}=require('../main/rhythm-directory');
const {validateIndex}=require('../main/rhythm');
const compare=(a,b)=>a.id<b.id?-1:a.id>b.id?1:a.version-b.version;
const objects=row=>[row,...(row.parts||[])].map(({hash,size})=>({hash,size}));
function compile(records,quota){
  if(!Array.isArray(records)||records.length>60000)throw Error('badCatalog');
  const unique=new Set(),sizes=new Map(),files=new Map(),batches=new Map(types.map(k=>[k,[]]));
  const mirrors=[];
  for(const record of records){
    const {entry,status,mirror,previous}=record;
    const row=checkEntry(entry,validateIndex,{submission:true});
    if(!['review','changes','withdrawn','listed'].includes(status))throw Error('badStatus');
    if(status!=='listed')continue;
    if(previous){
      checkEntry(previous,validateIndex);
      if(previous.id!==row.id||previous.version>row.version||
         (previous.version===row.version&&(previous.hash!==row.hash||previous.kind!==row.kind||
          JSON.stringify(objects(row))!==JSON.stringify(objects(previous)))))throw Error('versionConflict');
    }
    const key=row.id+'@'+row.version;
    if(unique.has(key.toLowerCase()))throw Error('duplicate');
    unique.add(key.toLowerCase());
    const visible={...row};
    if(mirror!==undefined){
      visible.mirror={state:mirror};
      checkEntry(visible,validateIndex);
      if(mirror==='active'){
        if(record.verified!==true)throw Error('unverifiedMirror');
        if(previous?.mirror?.state!=='active'||previous.hash!==row.hash)mirrors.push(...objects(row));
      }
    }
    for(const f of objects(row)){
      if(sizes.has(f.hash)&&sizes.get(f.hash)!==f.size)throw Error('badCatalog');
      sizes.set(f.hash,f.size);
    }
    batches.get(row.kind).push(visible);
  }
  const cost=mirrorBudget(quota,mirrors);
  if(mirrors.length&&!cost.allowed)throw Error('mirrorPaused');
  const shards=[];
  let total=0;
  for(const [kind,rows] of batches){
    let chunk=[],size=2;
    function flush(){
      if(!chunk.length)return;
      const data=Buffer.from('['+chunk.join(',')+']');
      const key=hash(data);
      shards.push({kind,hash:key,size:data.length});
      files.set(kind+'/'+key+'.json',data);
      total+=data.length;
      chunk=[];size=2;
    }
    for(const row of rows.sort(compare)){
      const json=JSON.stringify(row),bytes=Buffer.byteLength(json);
      if(chunk.length>=1000||size+bytes+1>1024**2)flush();
      size+=bytes+(chunk.length?1:0);
      chunk.push(json);
    }
    flush();
  }
  if(unique.size>30000||total>48*1024**2||shards.length>256)throw Error('catalogLimit');
  files.set('index.json',Buffer.from(JSON.stringify({schema:2,shards})));
  return {files,cost,works:unique.size,objects:sizes.size};
}
function build(input,destination){
  const f=fs.lstatSync(input);
  if(!f.isFile()||f.size>128*1024**2)throw Error('badCatalog');
  const {records,quota}=JSON.parse(fs.readFileSync(input,'utf8').replace(/^\ufeff/,''));
  const {files,cost,works,objects}=compile(records,quota);
  // Always require a new directory. Never edit the live index or an older
  // validated snapshot. The root is written only after all shards succeed.
  fs.mkdirSync(destination,{mode:0o700});
  for(const [relative,data] of files){
    const file=path.join(destination,relative);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,data,{flag:'wx'});
  }
  return {works,objects,shards:files.size-1,cost};
}
if(require.main===module){
  const [input,destination]=process.argv.slice(2);
  if(!input||!destination)throw Error('node scripts/rhythm-directory.cjs reviews.json new-directory');
  console.log(JSON.stringify(build(input,destination)));
}
module.exports={compile,build};
