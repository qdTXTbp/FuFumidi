// Only these fields can leave the device. Never serialize a song entry,
// replay, library, file handle or appearance profile.
import { digest, decodeScore } from './score.js';
import { makePack, readJSON, openPack } from './package.js';
import { get, save, editProfile } from './archive.js';
import { analyzeChart } from './six.js';
import { themePackage, importTheme } from './theme.js';

export const KINDS=['midi','light','standard','deluxe','background','sfx','theme'];
export const isLevel=k=>['light','standard','deluxe'].includes(k);
export const validHost=x=>/^[\w][\w-]{0,63}\/[\w][\w.-]{0,95}$/.test(x)&&!x.includes('..')&&!x.endsWith('.')&&
  !/^(qdTXTbp\/FuFumidi|FuFuCloud-mirror\/FuFuMIDI)(-Community)?$/i.test(x);
export const licenses=['CC0','CC BY 4.0','CC BY-ND 4.0','CC BY-SA 4.0','permission'];
const encoder=new TextEncoder();
const json=v=>encoder.encode(JSON.stringify(v));
const check=(ok,error='invalid')=>{if(!ok)throw Error(error);};
export const sizes={midi:128*1024**2,background:256*1024**2,sfx:32*1024**2,theme:128*1024};
export const signature=row=>[row.id,row.version,row.hash].join(':');
const privateText=/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]|(?:\b[a-z]:[\\/]|file:|\/Users\/|\/home\/|\\\\)/i;
function line(x,n,required=true){
  check(typeof x==='string'&&x.length<=n&&!privateText.test(x)&&(!required||x.trim()));
  return x.trim();
}
function mediaType(bytes,kind,mime){
  const h=String.fromCharCode(...bytes.subarray(0,20));
  const checks={
    'image/jpeg':/^\xff\xd8\xff/,'image/png':/^\x89PNG\r\n\x1a\n/,'image/webp':/^RIFF....WEBP/s,
    'video/mp4':/^....ftyp/s,'video/webm':/^\x1aE\xdf\xa3/,
    'audio/wav':/^RIFF....WAVE/s,'audio/x-wav':/^RIFF....WAVE/s,'audio/mpeg':/^(ID3|\xff[\xe0-\xff])/,
  };
  check(Object.hasOwn(checks,mime)&&checks[mime].test(h)&&(kind==='sfx')===mime.startsWith('audio/'),'badMedia');
}
export async function submission(input,{bytes,music,chart,assets=[],theme,media,read=h=>get('assets',h)}={}){
  const {kind,version,author,title,license,credit,repo,platform,id}=input;
  check(input.rights===true&&licenses.includes(license),'rights');
  check(KINDS.includes(kind)&&Number.isInteger(version)&&version>=1&&version<=1e6&&/^[\w-]{1,64}$/.test(id));
  check(validHost(repo)&&['github','cnb'].includes(platform),'invalidHost');
  const entry={schema:2,id,version,kind,minimum:'7.7.2',title:line(title,120),author:line(author,64),credit:line(credit,200),
    description:line(input.description||'',240,false),license,hosts:[{platform,repo}],allowMirror:input.allowMirror===true};
  let body,details={};
  const extra=new Map();
  if(isLevel(kind)||kind==='midi'){
    check(!!music?.key,'needMidi');
    check(!music.recording,'localRecording');
    Object.assign(entry,{musicKey:music.key,duration:Math.ceil(music.length),sequence:music.sequence});
    if(kind==='midi'){
      check(bytes?.length<=sizes.midi&&await digest(bytes)===music.fingerprint,'mismatch');
      body=bytes;entry.mime='audio/midi';
    }else{
      check(chart?.lanes===6,'invalidChart');
      check(chart.musicKey===music.key,'mismatch');
      const data={...chart,version,title:entry.title,author:entry.author,description:entry.description};
      const safeAssets=kind==='deluxe'?assets.map((item,i)=>({...item,name:'asset-'+(i+1)})):[];
      if(kind==='deluxe')check(safeAssets.length,'missingPart');
      const pack=await makePack({chart:data,bytes,music,id,kind,assets:safeAssets,rights:true,credit:entry.credit});
      const parsed=readJSON(pack.body);
      for(const variant of [parsed.chart,...parsed.chart.variants])for(const event of variant.events)
        check(!privateText.test(event.value),'invalidEvent');
      body=pack.body;
      const stats=analyzeChart(data,music);
      details={...pack.row,level:input.level||'custom',peak:Math.max(1,stats.chord),targets:data.targets.length};
      for(const asset of safeAssets){
        const data=await read(asset.hash);
        check(data?.length===asset.size&&await digest(data)===asset.hash,'missingPart');
        mediaType(data,asset.role==='sample'?'sfx':'background',asset.mime);
        let offset=0;
        for(const p of asset.parts){
          const slice=data.subarray(offset,offset+p.size);
          check(await digest(slice)===p.hash,'badHash');
          extra.set(p.hash,slice);offset+=p.size;
        }
      }
    }
  }else if(kind==='theme'){
    check(theme&&!theme.id.startsWith('preset-')&&theme.author===entry.author&&theme.license===entry.license&&
      theme.name===entry.title&&theme.version===version&&theme.id===entry.id,'rights');
    const value=await themePackage(theme);
    entry.mime='application/json';entry.parent=line(value.theme.parent||'',192,false);
    entry.colors=[value.theme.base,value.theme.fade,value.theme.keys[0].color,value.theme.keys[3].color];
    body=json(value);
  }else{
    check(media?.size>0&&media.size<=sizes[kind],'badMedia');
    entry.mime=media.type;
    body=new Uint8Array(await media.arrayBuffer());
    mediaType(body,kind,media.type);
  }
  Object.assign(entry,details,{size:body.length,hash:await digest(body)});
  const metadata=json(entry);
  check(metadata.length<=10240,'manifestBig');
  const objects=new Map([[entry.hash,body],...extra]);
  return {entry,metadata,files:[...objects].map(([name,data])=>({name,data})),total:[...objects.values()].reduce((s,b)=>s+b.length,0)};
}

export async function inspect(row,data,readLocal=async()=>null){
  if(isLevel(row.kind))check(row.lanes===6,'invalidChart');
  check(data?.length===row.size&&await digest(data)===row.hash,'badHash');
  if(isLevel(row.kind)){
    const pack=await openPack(data,readLocal,row);
    const c=pack.record.chart;
    check(c.musicKey===row.musicKey&&c.lanes===row.lanes&&c.targets.length===row.targets&&
      Math.ceil(pack.record.duration)===row.duration,'mismatch');
    return pack;
  }
  check(data.length<=sizes[row.kind],'tooBig');
  if(row.kind==='theme'){
    const theme=await importTheme(readJSON(data,sizes.theme));
    check(!theme.id.startsWith('preset-')&&theme.id===row.id&&theme.name===row.title&&theme.author===row.author&&
      theme.license===row.license&&theme.version===row.version,'invalid');
    return theme;
  }
  if(row.kind==='midi'){
    const parsed=await decodeScore(data,{sequence:row.sequence,title:row.title});
    check(parsed.key===row.musicKey,'mismatch');
    return parsed;
  }
  mediaType(data,row.kind,row.mime);
  return new Blob([data],{type:row.mime});
}
export function reserve(shelf,row,limit,pinned,needed=0){
  const byHash=new Map();
  const wanted=new Set(pinned||[]);
  for(const item of shelf)if(!isLevel(item.kind)&&item.kind!=='midi'){
    const list=byHash.get(item.hash)||[];
    list.push(item);byHash.set(item.hash,list);
  }
  let size=[...byHash.values()].reduce((sum,items)=>sum+items[0].size,0);
  if(row&&!isLevel(row.kind)&&row.kind!=='midi'&&!byHash.has(row.hash))size+=row.size;
  const drop=[];
  const sorted=[...byHash.values()].sort((a,b)=>Math.max(...a.map(r=>r.at))-Math.max(...b.map(r=>r.at)));
  for(const items of sorted){
    if(size+needed<=limit)break;
    if(row?.hash===items[0].hash||items.some(r=>wanted.has(signature(r))))continue;
    drop.push(items[0].hash);size-=items[0].size;
  }
  return {drop,allowed:size+needed<=limit,size};
}
export const saveStatus=(form,value)=>editProfile('submissions',all=>{
  const prior=Array.isArray(all)?all:[];
  const key=form.id+'@'+form.version;
  const item={key,at:Date.now(),id:form.id,title:form.title,version:form.version,kind:form.kind,...value};
  if(value.state==='draft'&&prior.some(x=>x.key===key&&['review','listed','manual','changes'].includes(x.state)))return prior;
  return [item,...prior.filter(v=>v.key!==key)];
});
export function draftForm(v){
  const {id,kind,title,credit,description,repo,platform,version,author,license,allowMirror,level}=v;
  return {id,kind,title,credit,description,repo,platform,version,author,license,allowMirror,level};
}
export const saveDraft=(v,key)=>save('profile','submissionDraft:'+key,draftForm(v));
