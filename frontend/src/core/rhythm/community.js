import { digest, decodeScore } from './score.js';
import { get, save, remove, installPack, supportedEntry } from './archive.js';
import { joinAsset, openPack, makePack } from './package.js';
import { findLocalMidi } from './match.js';
import { readSelection, LIBRARY } from './repertoire.js';
import { autoChart } from './chart.js';
import { inspect } from './submission.js';

// A light chart contains actions and a MIDI fingerprint only. It never embeds
// the source, and it is built locally instead of fetched from a directory.
export async function introduction(){
  const first=LIBRARY[0];
  if(!first)return null;
  const bytes=await readSelection(first.id);
  const music=await decodeScore(bytes,{title:first.title});
  const src=await autoChart(music,{mode:'story',lanes:6,level:'6'});
  const chart={...src,title:music.title,author:'FuFumidi',source:'custom',scene:first.scene,goal:72};
  const value=await makePack({chart,bytes,music,id:'local-selection',kind:'light'});
  Object.assign(value.row,{musicKey:music.key,level:'6',duration:music.length,targets:chart.targets.length});
  return value;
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
  if(media)for(const part of row.parts||[])sizes.set(part.hash,part.size);
  let required=installed?0:row.size,reused=0;
  for(const [hash,n] of sizes){
    if(full.has(hash)||index?.has(hash)||keys.has(hash)||keys.has('part:'+hash))reused+=n;
    else required+=n;
  }
  return {required,reused};
}
export async function installLevel(bytes,expected) {
  if(expected&&!supportedEntry(expected))throw Error('invalidChart');
  const {record,missing,bytes:midi}=expected?.schema===2?await inspect(expected,bytes,findLocalMidi):await openPack(bytes,findLocalMidi,expected);
  if(expected?.schema===2)Object.assign(record,{level:expected.level,license:expected.license,minimum:expected.minimum,credit:expected.credit});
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
  if(record.chart&&record.chart.lanes!==6)throw Error('invalidChart');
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
  if(record.chart&&record.chart.lanes!==6)throw Error('invalidChart');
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
