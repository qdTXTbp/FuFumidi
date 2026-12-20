import { digest, decodeScore } from './score.js';
import { get, save, remove, installPack } from './archive.js';
import { joinAsset, openPack, makePack } from './package.js';
import { findLocalMidi } from './match.js';
import { officialMidi } from './repertoire.js';
import { officialChart } from './official.js';

// This offline example uses the same export/installation path as repository levels.
export async function introduction(){
  const bytes=officialMidi('post');
  const music=await decodeScore(bytes,{title:'邮船夜航'});
  const src=officialChart(music,'post','story');
  const chart={...src,title:music.title,author:'FuFumidi',source:'custom',scene:'night',
    description:'跟随三连拍划桨，在码头回应船笛。',goal:72,
    targets:src.targets.map(t=>({...t,lane:3-t.lane})),events:src.events.map(e=>e.type==='scene'?{...e,value:'night'}:e)};
  return makePack({chart,bytes,music,id:'night-packet',kind:'light',rights:true,credit:'FuFumidi'});
}
// Keep offsets instead of retaining video and audio buffers in the catalogue.
// A completed asset may contain blocks shared with another level or version.
function indexAsset(index,asset){
  let offset=0;
  for(const part of asset.parts){
    if(!index.has(part.hash))index.set(part.hash,{hash:asset.hash,offset});
    offset+=part.size;
  }
}
export function partIndex(records,keys){
  const index=new Map();
  for(const row of records)for(const a of row.assets||[])if(keys.has(a.hash))indexAsset(index,a);
  return index;
}
export function estimateTransfer(row,keys,installed=false,media=true,index=null){
  const sizes=new Map();
  const full=new Set();
  for(const a of row.media||[])if(keys.has(a.hash))for(const piece of a.parts)full.add(piece);
  if(media)for(const part of row.parts)sizes.set(part.hash,part.size);
  let required=installed?0:row.size,reused=0;
  for(const [hash,n] of sizes){
    if(full.has(hash)||index?.has(hash)||keys.has(hash)||keys.has('part:'+hash))reused+=n;
    else required+=n;
  }
  return {required,reused};
}
export async function installLevel(bytes,expected) {
  const {record,missing,bytes:midi}=await openPack(bytes,findLocalMidi,expected);
  const saved=await installPack(record,new Map(record.midiHash?[[record.midiHash,midi]]:[]));
  return {saved,missing};
}
const vault={
  read:key=>get('assets',key),
  write:(key,bytes)=>save('assets',key,bytes),
  drop:key=>remove('assets',key),
};
// Local volumes can arrive in any order. Keep verified parts even when an
// earlier volume is missing, and make complete assets available immediately.
export async function importParts(record,chunks,{canceled=()=>false,index,storage=vault}={}){
  const expected=new Map(record.assets.flatMap(a=>a.parts.map(p=>[p.hash,p.size])));
  for(const [hash,read] of chunks){
    if(!expected.has(hash))continue;
    if(canceled())throw Error('canceled');
    const bytes=await read();
    if(bytes?.length!==expected.get(hash)||await digest(bytes)!==hash)throw Error('badHash');
    if(canceled())throw Error('canceled');
    await storage.write('part:'+hash,bytes);
  }
  return attachParts(record,()=>null,{index,storage,canceled,partial:true});
}
export async function attachParts(record,fetchPart,{
  canceled=()=>false,progress=()=>{},index,storage=vault,partial=false,
}={}){
  const fresh=()=>{if(canceled())throw Error('canceled');};
  const locations=new Map(index);
  const pending=[];
  let previous,buffer;
  const matches=async(data,p)=>data?.length===p.size&&await digest(data)===p.hash;
  const discard=async item=>{
    for(const part of item.parts)await storage.drop('part:'+part.hash);
  };
  for(const item of record.assets){
    fresh();
    if(await matches(await storage.read(item.hash),item)){
      indexAsset(locations,item);
      await discard(item);
    }else pending.push(item);
  }
  let missing=0;
  for(const item of pending){
    fresh();
    try{
      const data=await joinAsset(item,async part=>{
        fresh();
        const key='part:'+part.hash;
        const saved=await storage.read(key);
        if(await matches(saved,part))return saved;
        const source=locations.get(part.hash);
        if(source){
          if(previous!==source.hash){
            buffer=await storage.read(source.hash);
            previous=source.hash;
          }
          const slice=buffer?.subarray(source.offset,source.offset+part.size);
          if(await matches(slice,part))return slice;
        }
        const whole=await storage.read(part.hash);
        if(await matches(whole,part))return whole;
        fresh();
        const raw=await fetchPart(part);
        fresh();
        if(!raw)throw Error('missingPart');
        if(!await matches(raw,part))throw Error('badHash');
        if(part.hash!==item.hash)await storage.write(key,raw);
        progress(part);
        return raw;
      });
      fresh();
      await storage.write(item.hash,data);
      indexAsset(locations,item);
      await discard(item);
    }catch(e){
      if(!partial||e.message!=='missingPart')throw e;
      missing++;
    }
  }
  return missing;
}
