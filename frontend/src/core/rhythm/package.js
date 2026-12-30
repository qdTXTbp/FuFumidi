import { matchesLaneSpec, sixOptions } from './six.js';
import { MODES, DEVICES, LEVELS, digest, decodeScore, MAX_NOTES } from './score.js';
import { SCENES, chartIssues, sortEvents } from './chart.js';
import { readSelection, builtInByKey } from './repertoire.js';

export const LIMIT=64*1024*1024;
export const PART=8*1024*1024;
const ASSET_MAX=256*1024*1024;
const validHash=h=>typeof h==='string'&&/^[a-f0-9]{64}$/.test(h);
const kinds=['light','standard','deluxe'];
const mediaTypes={'image/png':'backdrop','image/jpeg':'backdrop','image/webp':'backdrop',
  'video/mp4':'video','video/webm':'video','audio/wav':'sample','audio/x-wav':'sample','audio/mpeg':'sample'};
const utf8=value=>new TextEncoder().encode(JSON.stringify(value));
export function readJSON(bytes,max=LIMIT) {
  if(!bytes?.byteLength||bytes.byteLength>max)throw Error('tooBig');
  try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{throw Error('invalid');}
}
function b64(bytes) {
  let text='';
  for(let i=0;i<bytes.length;i+=24576)text+=btoa(String.fromCharCode(...bytes.subarray(i,i+24576)));
  return text;
}
function bytes64(raw) {
  try {return Uint8Array.from(atob(raw),c=>c.charCodeAt(0));}catch{throw Error('invalid');}
}
function label(v,length=120) {
  return typeof v==='string'?v.slice(0,length).replace(/[\x00-\x1f]/g,' ').trim():'';
}
export function plain(value) {return JSON.parse(JSON.stringify(value));}
export async function saveFile(name,bytes) {
  const clean=name.replace(/[\\/:*?"<>|\x00-\x1f]/g,'-').slice(0,180);
  const data=bytes instanceof Uint8Array?bytes:utf8(bytes);
  if(window.fuBridge?.saveBinary){
    const result=await window.fuBridge.saveBinary({name:clean,data,saveCopy:true});
    if(!result?.ok)throw Error(result?.canceled?'canceled':'saveFailed');
    return;
  }
  const a=document.createElement('a'),url=URL.createObjectURL(new Blob([data]));
  a.href=url;a.download=clean;a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
}
export async function describeMedia(file){
  const role=mediaTypes[file.type];
  if(!role||file.size<1||file.size>ASSET_MAX)throw Error('badMedia');
  const data=new Uint8Array(await file.arrayBuffer());
  const hash=await digest(data),parts=[];
  for(let offset=0;offset<data.length;offset+=PART){
    const block=data.subarray(offset,offset+PART);
    parts.push({hash:await digest(block),size:block.length});
  }
  return {info:{role,hash,size:data.length,mime:file.type,name:label(file.name),parts},data};
}
function validateAsset(asset){
  if(!Array.isArray(asset?.parts)||!asset.parts.length||asset.parts.length>32||
    !validHash(asset.hash)||typeof asset.mime!=='string'||asset.role!==mediaTypes[asset.mime]||!Object.hasOwn(mediaTypes,asset.mime)||
    !Number.isSafeInteger(asset.size)||asset.size<1||asset.size>ASSET_MAX||
    !asset.parts.every(p=>p&&validHash(p.hash)&&Number.isSafeInteger(p.size)&&p.size>0&&p.size<=PART)||
    asset.size!==asset.parts.reduce((n,p)=>n+p.size,0))throw Error('badMedia');
  return {hash:asset.hash,size:asset.size,role:asset.role,name:label(asset.name),mime:asset.mime,
    parts:asset.parts.map(p=>({hash:p.hash,size:p.size}))};
}
export function checkParts(assets){
  if(!Array.isArray(assets)||assets.length>16)throw Error('badMedia');
  const checked=assets.map(validateAsset);
  if(new Set(checked.map(a=>a.hash)).size!==checked.length||checked.filter(a=>a.role==='sample').length>1)
    throw Error('badMedia');
  if(checked.reduce((s,item)=>s+item.size,0)>512*1024*1024)throw Error('tooBig');
  return checked;
}
export async function joinAsset(asset,read){
  const item=validateAsset(asset);
  const data=new Uint8Array(item.size);
  let i=0;
  for(const part of item.parts){
    const one=await read(part);
    if(!one || one.length!==part.size || await digest(one)!==part.hash)throw Error('badHash');
    data.set(one,i);i+=part.size;
  }
  if(await digest(data)!==item.hash)throw Error('badHash');
  return data;
}
function cleanPart(raw) {
  if(!Array.isArray(raw?.targets)||raw.targets.length>MAX_NOTES||!Array.isArray(raw.events)||raw.events.length>12000)
    throw Error('invalidChart');
  const targets=raw.targets.map(t=>{
    if(!t||!Array.isArray(t.refs)||t.refs.length>2048)throw Error('invalidTarget');
    return {at:t.at,end:t.end,pitch:t.pitch,kind:t.kind,lane:t.lane,lock:!!t.lock,extra:!!t.extra,
      optional:!!t.optional,route:label(t.route,48),refs:t.refs.slice()};
  }).sort((a,b)=>a.at-b.at||a.lane-b.lane);
  const events=sortEvents(raw.events.map(e=>{
    if(!e||typeof e.value!=='undefined'&&typeof e.value!=='string')throw Error('invalidEvent');
    if(e.type==='branch'&&(typeof e.condition!=='string'||!Number.isFinite(e.threshold)))throw Error('badFork');
    return {at:e.at,type:e.type,value:label(e.value,240),route:label(e.route,48),
      condition:e.type==='branch'?e.condition:undefined,threshold:e.type==='branch'?e.threshold:undefined,
      yes:e.type==='branch'?label(e.yes,48):'',no:e.type==='branch'?label(e.no,48):''};
  }));
  return {targets,events};
}
// Whitelist fields, drop any privileged identifiers or injected metadata.
export function cleanChart(c){
  if(c?.schema!==1||c.lanes!==6||!matchesLaneSpec(c)||!MODES.includes(c.mode)||typeof c.musicKey!=='string'||!/^[a-f0-9]{64}\.\d{1,5}$/.test(c.musicKey)||
      !Array.isArray(c.variants)||c.variants.length>32||!Array.isArray(c.extras)||c.extras.length>MAX_NOTES||
      !Number.isInteger(c.version)||c.version<1||!Number.isInteger(c.goal)||c.goal<1||c.goal>100||
      (c.manualBpm!=null&&c.manualBpm!==0&&(!Number.isFinite(c.manualBpm)||c.manualBpm<20||c.manualBpm>400))||
      !label(c.title)||!SCENES.includes(c.scene))throw Error('invalidChart');
  const variants=c.variants.map(v=>{
    if(!v||Object.hasOwn(v,'lanes')&&v.lanes!==6||!label(v.id,64)||v.device!=null&&v.device!==''&&!DEVICES.includes(v.device)||
      v.level!=null&&v.level!==''&&(!LEVELS.includes(v.level)&&!['easy','hard','adaptive'].includes(v.level))||(!v.device&&!v.level))
      throw Error('invalidChart');
    return {device:v.device||'',level:v.level||'',id:label(v.id,64),...cleanPart(v)};
  });
  if(new Set(variants.map(v=>v.id)).size!==variants.length||new Set(variants.map(v=>v.device+':'+v.level)).size!==variants.length)throw Error('invalidChart');
  return {schema:1,...sixOptions(c),...(LEVELS.includes(c.level)?{level:c.level}:{}),mode:c.mode,source:'custom',title:label(c.title),author:label(c.author,96),
    description:label(c.description,240),scene:c.scene,version:c.version,musicKey:c.musicKey,
    manualBpm:Number(c.manualBpm)||0,sequence:Number(c.musicKey.split('.')[1]),goal:c.goal,
    variants,...cleanPart(c),
    extras:c.extras.map(n=>{
      if(!n||typeof n!=='object')throw Error('invalidTarget');
      return {at:n.at,end:n.end,pitch:n.pitch,vel:n.vel,program:n.program??0,drum:!!n.drum,track:-2};
    })};
}
export function checkChart(chart,music) {
  if(chart?.lanes!==6)throw Error('invalidChart');
  const errors=[...chartIssues(chart,music)];
  for(const part of chart.variants||[])errors.push(...chartIssues({...chart,...part},music));
  if(errors.length)throw Error(errors[0]);
}
export async function makePack({chart,bytes,music,id,kind,assets=[],rights,credit}){
  if(!kinds.includes(kind)||typeof id!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(id))throw Error('invalid');
  if(kind!=='light'&&(!rights||!label(credit,200)))throw Error('rights');
  const clean=cleanChart(chart);
  checkChart(clean,music);
  const pack={format:'fu-level',schema:1,id,version:clean.version,kind,chart:clean,
    duration:music.length,assets:kind==='deluxe'?checkParts(assets):[],credit:label(credit,200)};
  if(kind!=='light'){
    if(!bytes?.length||bytes.length>LIMIT*.72)throw Error('tooBig');
    const input=await decodeScore(bytes,{sequence:clean.sequence,manualBpm:clean.manualBpm});
    if(input.key!==music.key)throw Error('mismatch');
    pack.midi=b64(bytes);
  }
  const body=utf8(pack);
  if(body.length>LIMIT)throw Error('tooBig');
  const row={id,title:clean.title,version:clean.version,kind,mode:clean.mode,author:clean.author,lanes:clean.lanes,
    description:clean.description,hash:await digest(body),size:body.length,parts:pack.assets.flatMap(a=>a.parts),
    devices:[...new Set(clean.variants.map(e=>e.device).filter(Boolean))],
    media:pack.assets.map(a=>({hash:a.hash,size:a.size,parts:a.parts.map(p=>p.hash)}))};
  return {body,row};
}
export async function openPack(data,readLocal,expected){
  if(!(data instanceof Uint8Array))data=new Uint8Array(data);
  if(data.length>LIMIT)throw Error('tooBig');
  const hash=await digest(data);
  const raw=readJSON(data);
  if(raw?.format!=='fu-level'||raw.schema!==1||!kinds.includes(raw.kind)||typeof raw.id!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(raw.id)||
    raw.version!==raw.chart?.version||raw.kind==='light'&&raw.midi!=null||
    raw.kind!=='light'&&(typeof raw.midi!=='string'||!label(raw.credit))||
    raw.kind!=='deluxe'&&raw.assets?.length)throw Error('invalid');
  const chart=cleanChart(raw.chart);
  const assets=checkParts(raw.assets||[]);
  if(expected && (expected.lanes!==chart.lanes || expected.size!==data.length || expected.hash!==hash || expected.id!==raw.id ||
      expected.version!==raw.version || expected.kind!==raw.kind||expected.mode!==chart.mode||
      expected.title!==chart.title || expected.author!==chart.author || expected.description!==chart.description ||
      JSON.stringify(expected.devices)!==JSON.stringify([...new Set(chart.variants.map(v=>v.device).filter(Boolean))]) ||
      JSON.stringify(expected.media)!==JSON.stringify(assets.map(a=>({hash:a.hash,size:a.size,parts:a.parts.map(p=>p.hash)}))) ||
      JSON.stringify(expected.parts)!==JSON.stringify(assets.flatMap(a=>a.parts))))throw Error('badHash');
  let bytes=raw.midi?bytes64(raw.midi):await readLocal?.(chart.musicKey);
  if(!bytes && !raw.midi){
    const entry=builtInByKey(chart.musicKey);
    if(entry)bytes=await readSelection(entry.id);
  }
  const record={id:raw.id,kind:raw.kind,version:raw.version,hash,chart,credit:label(raw.credit,200),assets,midiHash:'',
    duration:Number.isSafeInteger(raw.duration)&&raw.duration>0&&raw.duration<=86400000?raw.duration:0};
  if(!bytes){
    // A lightweight chart can be installed before its MIDI. Validate all
    // stage data immediately and check the real note references on matching.
    if(!record.duration)throw Error('invalidChart');
    checkChart(chart,{key:chart.musicKey,length:record.duration,noteCount:MAX_NOTES});
    return {record,missing:true};
  }
  const music=await decodeScore(bytes,{sequence:chart.sequence,manualBpm:chart.manualBpm,title:chart.title});
  if(record.duration!==music.length)throw Error('mismatch');
  checkChart(chart,music);
  if(raw.midi)record.midiHash=music.fingerprint;
  return {record,bytes,music};
}
export async function localMidiFor(record,readLocal){
  if(record?.chart?.lanes!==6)throw Error('invalidChart');
  let bytes=await readLocal(record);
  if(!bytes && record.kind==='light'){
    const entry=builtInByKey(record.chart.musicKey);
    if(entry)return readSelection(entry.id);
  }
  if(!bytes)throw Error('needMidi');
  return bytes;
}
