// Local review tool. Does not contact a repository or publish files.
// node scripts/stage-rhythm-level.mjs --out review --example
// node scripts/stage-rhythm-level.mjs --out review chart.fulevel [--midi song.mid] [--parts folder]
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { autoChart } from '../frontend/src/core/rhythm/chart.js';
import { openPack, makePack, joinAsset, LIMIT, PART } from '../frontend/src/core/rhythm/package.js';
import { MAX_BYTES, digest, decodeScore } from '../frontend/src/core/rhythm/score.js';
import community from '../main/rhythm.js';

async function read(file, max) {
  const st=await fs.lstat(file);
  if(!st.isFile() || st.size<1 || st.size>max)throw Error('Invalid file size or type: '+path.basename(file));
  return new Uint8Array(await fs.readFile(file));
}

// A fresh six-key score made from the project's original 16-second study.
// Include its MIDI so the example works without an installed song library.
export async function exampleLevel(){
  const {stageMusic,title}=await import('./qa783/stage-music.mjs');
  const bytes=stageMusic();
  const music=await decodeScore(bytes,{title});
  const score=await autoChart(music,{mode:'fall',lanes:6,level:'6'});
  const chart={...score,title,source:'custom',version:1,author:'FuFumidi',scene:'sky',
    description:'六键练习 · 从钢琴独奏到合奏，留意中段的变拍。'};
  return makePack({chart,bytes,music,id:'arcade-study',kind:'standard',rights:true,credit:'FuFumidi'});
}

// Re-encode only recognized, reviewed fields. Local source paths and unknown
// metadata are not included. A private reference MIDI is never put in a light pack.
export async function stageLevel({out,example,input,midi,parts,index}) {
  if(!out || !!input===!!example)throw Error('Specify --out plus exactly one .fulevel file or --example');
  const destination=path.resolve(out);
  if(await fs.lstat(destination).catch(e=>e.code==='ENOENT'?null:Promise.reject(e)))
    throw Error('Use a new, empty staging directory');
  const body=example?(await exampleLevel()).body:await read(input,LIMIT);
  const {record,music,bytes}=await openPack(body,midi?()=>read(midi,MAX_BYTES):undefined);
  if(!music)throw Error('Supply the matching reference MIDI with --midi for review');
  const packaged=await makePack({...record,music,bytes,rights:true,credit:record.credit});
  const original=index?JSON.parse(await fs.readFile(index,'utf8')):{schema:1,levels:[]};
  const {levels}=community.validateIndex(original);
  const existing=levels.find(r=>r.id===record.id&&r.version===record.version);
  if(existing&&existing.hash!==packaged.row.hash)throw Error('Published version differs. Increment the chart version.');
  if(!existing)levels.push(packaged.row);
  community.validateIndex({schema:1,levels});
  const json=JSON.stringify({schema:1,levels},null,2)+'\n';
  if(Buffer.byteLength(json)>2*1024*1024)throw Error('Catalog too large');
  const src=parts||path.dirname(input||'.');
  const pieces=new Map();
  for(const asset of record.assets) {
    await joinAsset(asset,async p=>{
      if(!pieces.has(p.hash)){
        const file=path.join(src,p.hash+'.fupart');
        const data=await read(file,PART);
        if(data.length!==p.size||await digest(data)!==p.hash)throw Error('Damaged part '+p.hash);
        pieces.set(p.hash,file);
        return data;
      }
      return read(pieces.get(p.hash),PART);
    });
  }
  await fs.mkdir(destination);
  const objects=path.join(destination,'objects');
  await fs.mkdir(objects);
  // Write the catalog last. Retain prior objects in the distribution repository.
  for(const [hash,file]of pieces) {
    const data=await read(file,PART);
    if(await digest(data)!==hash)throw Error('Part changed during review');
    await fs.writeFile(path.join(objects,hash),data,{flag:'wx'});
  }
  await fs.writeFile(path.join(objects,packaged.row.hash),packaged.body,{flag:'wx'});
  await fs.writeFile(path.join(destination,'index.json'),json,{flag:'wx'});
  return {id:record.id,version:record.version,hash:packaged.row.hash,parts:pieces.size};
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const {values,positionals}=parseArgs({allowPositionals:true,options:{
    out:{type:'string'},index:{type:'string'},example:{type:'boolean'},midi:{type:'string'},parts:{type:'string'}
  }});
  if(positionals.length>1)throw Error('Review one level at a time');
  console.log(await stageLevel({...values,input:positionals[0]}));
}
