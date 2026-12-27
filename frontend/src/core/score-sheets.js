import {encodeMidi} from './midi.js';
import {measures,lastTick,fromMidi,ensure} from './creation/document.js';
import {sha256} from './creation/repository.js';

// Logical page numbers stay one-based. Never interpret a typo as “process all”.
export function pageRange(input,total){
  const s=String(input||'').trim().replace(/[，、]/g,',').replace(/[–—~至]/g,'-');
  ensure(Number.isSafeInteger(total)&&total>0&&total<=100000,'range');
  if(!s)return Array.from({length:total},(_,i)=>i+1);
  const list=new Set();
  for(const part of s.split(',')){
    const m=/^\s*(\d+)(?:\s*-\s*(\d+))?\s*$/.exec(part);
    ensure(m,'range');
    const lo=Number(m[1]),hi=Number(m[2]||m[1]);
    ensure(lo>0&&lo<=hi&&hi<=total,'range');
    for(let i=lo;i<=hi;i++){
      ensure(!list.has(i),'duplicatePage');
      list.add(i);
    }
  }
  return [...list].sort((a,b)=>a-b);
}

// Merge in musical time, not seconds. Keep silence at bar ends and offer
// explicit ties only across physically adjacent pages of the same document.
export function assembleSheets(rows,selected,name){
  const parts=new Map(),tempos=[],meters=[],checks=[],counts=[],seen=new Set(),dupes=[];
  let cursor=0,previous,joined=0,noteCount=0;
  for(const number of selected){
    const row=rows.get(number);
    if(!row?.bytes)continue;
    const doc=fromMidi(row.bytes),bars=measures(doc);
    const consecutive=previous&&row.file===previous.file&&row.page===previous.page+1;
    if(seen.has(row.image))dupes.push(number);
    if(row.image)seen.add(row.image);
    const scale=480/doc.tpb,at=tick=>cursor+Math.round(tick*scale);
    const edge=lastTick(doc),barEnd=bars.at(bars.count-1).end;
    const tail=Number(row.info?.lines?.at(-1)?.end)||0;
    const expected=Math.max(0,...(row.info?.pageChecks||[]).map(c=>Number(c.bars)||0));
    const issues=[];
    if(expected&&expected!==bars.count)issues.push('bars');
    let count=0;
    const positions=new Map();
    for(const tr of doc.tracks){
      const base=[tr.name,tr.ch,tr.program].join('|');
      const index=positions.get(base)||0;
      positions.set(base,index+1);
      const id=base+'|'+index;
      if(!parts.has(id))parts.set(id,{name:tr.name,ch:tr.ch,program:tr.program,implicitProgram:tr.implicitProgram,
        notes:[],ccs:[],events:[]});
      const part=parts.get(id);
      for(const e of tr.events)if(!['tempo','sig','end'].includes(e.type))part.events.push({...e,tick:at(e.tick)});
      for(const cc of tr.ccs)part.ccs.push({...cc,tick:at(cc.tick)});
      const candidates=new Map();
      if(row.tie&&consecutive)for(const n of part.notes)if(n.end===cursor)candidates.set([n.ch,n.midi].join(),n);
      for(const n of tr.notes){
        const start=at(n.start),end=Math.max(start+1,at(n.end)),key=[n.ch,n.midi].join();
        if(start===cursor&&candidates.has(key)){
          candidates.get(key).end=end;joined++;candidates.delete(key);
        }else{part.notes.push({...n,start,end});noteCount++;}
        count++;
      }
    }
    for(const e of doc.tempos)tempos.push({...e,tick:at(e.tick)});
    for(const e of doc.meters)meters.push({...e,tick:at(e.tick)});
    checks.push({page:number,bars:bars.count,issues:row.info?.pageChecks?.flatMap(c=>c.issues||[])||[],
      start:cursor,review:issues});
    counts.push(count);
    cursor=at(row.exact?edge:Math.max(edge,barEnd,tail));
    ensure(cursor<0x7fffffff&&noteCount<=1000000,'tooLarge');
    previous=row;
  }
  ensure(noteCount,'fewNotes');
  const tracks=[...parts.values()];
  const bytes=encodeMidi(tracks,{format:1,division:480,tempoMap:tempos,sigMap:meters,preserveScoreStaff:true});
  return {kind:'raster',fileName:name,bytes,pages:checks.map(c=>rows.get(c.page).path||''),
    info:{...rows.get(checks[0].page).info,pages:counts.length,pageTotal:selected.length,notes:noteCount,noteCount,
      notesPerPage:counts,pageChecks:checks,joined,dupes,durationMs:Math.round(fromMidi(bytes).tracks
        .reduce((v,tr)=>tr.notes.reduce((t,n)=>Math.max(t,n.off||0),v),0)*1000)}};
}

export async function sheetKey(image,opts){
  return sha256(new TextEncoder().encode(JSON.stringify(['omr-772',image,opts])));
}
let store;
async function records(){
  return store??=new Promise((resolve,reject)=>{
    const r=indexedDB.open('FuFumidi-ScoreSheets',1);
    r.onupgradeneeded=()=>r.result.createObjectStore('pages').createIndex('at','at');
    r.onsuccess=()=>{r.result.onversionchange=()=>{r.result.close();store=null;};resolve(r.result);};
    r.onerror=r.onblocked=()=>reject(Error('projectStorage'));
  }).catch(e=>{store=null;throw e;});
}
// Only compact MIDI data and timing metadata are cached. No paths or images.
export async function checkpoint(key,row){
  const db=await records();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('pages',row?'readwrite':'readonly'),pages=tx.objectStore('pages');
    let value;
    if(row){
      const {bytes,original,info}=row;
      if(bytes.length<=1024*1024&&original.length<=1024*1024){
        pages.put({at:Date.now(),bytes,original,info:{backend:info.backend,pageChecks:info.pageChecks,scales:info.scales,
          lines:info.lines,irregularBars:info.irregularBars,lineCount:info.lineCount,timeSig:info.timeSig,bpm:info.bpm,
          bpmSource:info.bpmSource,postprocess:info.postprocess}},key);
        pages.count().onsuccess=e=>{
          let excess=e.target.result-1024;
          if(excess>0)pages.index('at').openKeyCursor().onsuccess=ev=>{
            const item=ev.target.result;
            if(item&&excess-->0){pages.delete(item.primaryKey);item.continue();}
          };
        };
      }
    }else pages.get(key).onsuccess=e=>{value=e.target.result;};
    tx.oncomplete=()=>resolve(value);
    tx.onabort=()=>reject(Error('projectStorage'));
  });
}
