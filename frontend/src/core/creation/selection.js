// Crop a performance in tick space. Keep active notes and the controller state
// that a player would have observed by the selected downbeat.
import {clock,ensure,int,lastTick} from './document.js';

function span(list,start,end) {
  const active=list.filter(e=>e.tick<=start).at(-1);
  return [...(active?[{...active,tick:0}]:[]),
    ...list.filter(e=>e.tick>start&&e.tick<end).map(e=>({...e,tick:e.tick-start}))];
}
function pedalState(tracks, start) {
  const pedals=[];
  for(const tr of tracks)for(const e of tr.ccs)if(e.tick<=start&&[64,121].includes(e.cc))
    pedals.push({...e,ch:e.ch??tr.ch});
  const down=new Map();
  for(const e of pedals.sort((a,b)=>a.tick-b.tick)){
    if(e.cc===121||e.cv<64)down.delete(e.ch);
    else if(!down.has(e.ch))down.set(e.ch,e.tick);
  }
  return down;
}
function stateAt(tracks,start) {
  const values=new Map(),changes=[];
  for (const tr of tracks) {
    for (const event of tr.events)if(event.tick<=start&&['key','program','bend','chaintouch','polytouch'].includes(event.type)) {
      const key=event.type==='key'?'key':[event.ch??tr.ch,event.type,event.note??''].join('.');
      changes.push({tr:tr.id,key,event});
    }
    for (const event of tr.ccs)if(event.tick<=start)changes.push({
      tr:tr.id,key:[event.ch??tr.ch,'cc',event.cc].join('.'),event,cc:true,
    });
  }
  for (const point of changes.sort((a,b)=>a.event.tick-b.event.tick)) {
    if(point.cc&&point.event.cc===121){
      const ch=point.key.split('.')[0]+'.';
      for(const key of values.keys())if(key.startsWith(ch)&&!key.endsWith('.program'))values.delete(key);
    }
    if(!point.cc||point.event.cc<120)values.set(point.key,point);
  }
  return values;
}
export function selectRegion(doc,selection={},opts={}) {
  const start=Math.max(0,Math.round(selection.start||0));
  const end=Math.round(selection.end||lastTick(doc));
  ensure(start<end&&start<lastTick(doc),'range');
  const length=end-start,sourceTime=clock(doc),from=sourceTime.sec(start);
  const muted=new Set(opts.muted||[]),solo=opts.solo?new Set(opts.solo):null;
  const chosen=id=>!muted.has(id)&&(!solo||solo.has(id));
  const atTail=end>=lastTick(doc);
  const inRange=t=>t>=start&&(t<end||atTail&&t===end);
  const shift=e=>({...e,tick:e.tick-start});
  const carry=stateAt(doc.tracks,start),pedal=pedalState(doc.tracks,start);
  const stateful=new Set(['key','program','bend','chaintouch','polytouch']);
  // Retain silent conductor / setup tracks for shared MIDI channels. Route only
  // the requested instruments' note data to the stem.
  const tracks=doc.tracks.map(tr=>{
    const out={...tr,endTick:Math.max(0,Math.min(length,(tr.endTick||0)-start)),notes:[],events:[],ccs:[]};
    for(const p of carry.values())if(p.tr===tr.id)(p.cc?out.ccs:out.events).push({...p.event,tick:0});
    const setup=out.events.find(e=>e.type==='program'&&(e.ch??tr.ch)===tr.ch);
    if(setup){out.program=setup.program;out.implicitProgram=false;}
    else if(tr.events.some(e=>e.type==='program')){out.implicitProgram=true;out.program=0;}
    for(const e of tr.events)if(inRange(e.tick)&&(e.tick>start||!stateful.has(e.type)))out.events.push(shift(e));
    for(const e of tr.ccs)if(e.tick>start&&inRange(e.tick)||e.tick===start&&e.cc>=120)out.ccs.push(shift(e));
    if(chosen(tr.id)){
      const activeNotes=new Map();
      for(const note of tr.notes){
        if(note.start>=end)continue;
        const ch=note.ch??tr.ch;
        const latched=note.end<=start && pedal.has(ch) && note.end>=pedal.get(ch);
        if(note.end<=start&&!latched)continue;
        const begin=Math.max(0,note.start-start);
        const off=latched?1:Math.min(length,note.end-start);
        const entry={...note,carried:note.start<start,start:begin,end:Math.max(begin+1,off),at:Math.max(0,(note.at??sourceTime.sec(note.start))-from),
          off:Math.max(0,(note.off??sourceTime.sec(note.end))-from)};
        if(begin===0) {
          // MIDI 1.0 can't independently release two voices of the same key
          // on the same channel. Keep the more recent boundary attack.
          const key=[ch,note.midi].join('.');
          const other=activeNotes.get(key);
          if(!other||note.start>=other.tick)activeNotes.set(key,{tick:note.start,entry});
        } else out.notes.push(entry);
      }
      out.notes.push(...[...activeNotes.values()].map(v=>v.entry));
      out.notes.sort((a,b)=>a.start-b.start||a.midi-b.midi);
    }
    const held=new Map();
    for(const cc of out.ccs) if(cc.cc===64)held.set(cc.ch??tr.ch,cc.cv>=64);
    for(const [ch,down] of held)if(down)out.ccs.push({tick:length,ch,cc:64,cv:0});
    return out;
  });
  const shifted={...doc,tracks,tempos:span(doc.tempos,start,end),meters:span(doc.meters,start,end),
    markers:doc.markers.filter(m=>m.tick<end&&m.end>start).map(m=>({...m,tick:Math.max(0,m.tick-start),end:Math.min(length,m.end-start)})),
    pickup:start?0:doc.pickup||0,length,originTick:start,originSeconds:from};
  if(opts.keepLength && !tracks.some(tr=>tr.notes.some(n=>n.end===length)||tr.ccs.some(c=>c.tick===length)))
    tracks[0].events.push({tick:length,type:'text',text:''});
  return shifted;
}
export function groupStems(doc) {
  return doc.tracks.filter(t=>t.notes.length).map((tr,index)=>({
    track:tr.id,name:String(index+1).padStart(2,'0')+'-'+String(tr.name||'Track')
      .replace(/[\\/<>:"|*?\x00-\x1f]/g,'_').slice(0,65).replace(/[ .]+$/,''),
    ch:int(tr.ch,0,15),drum:!!tr.isDrum,
  }));
}
