import {barChordScan,detectKeySpec,detectSegments,chordPcsByName,parseChordName} from '../analysis.js';
import {KEY_NAME} from '../util.js';
import {clock,ensure,int,lastTick,measures} from './document.js';

const byTick=(a,b)=>a.tick-b.tick||a.kind.localeCompare(b.kind);
const byOnset=(a,b)=>a.start-b.start||a.midi-b.midi;
const CHORD=/^[A-Ga-g][#b]?(?:m|maj7|7|m7|m7b5|dim|dim7|aug|sus4|sus2)?(?:\/[A-Ga-g][#b]?)?$/;
const toneName=k=>KEY_NAME[k.root]+(k.mode==='minor'?'m':'');
const touches=(a,b)=>a.tick<b.end&&a.end>b.tick;
const code=i=>String.fromCharCode(65+i%26)+(i>=26?Math.floor(i/26)+1:'');
export function proposeForm(doc,{trackId='',phraseLength=4}={}){
  const input=doc.tracks.filter(t=>!t.isDrum&&!t.role&&(!trackId||trackId===t.id));
  const notes=input.flatMap(t=>t.notes).sort(byOnset);
  ensure(notes.length,'fewNotes');
  const end=lastTick(doc),map=measures(doc);
  ensure(map.count<=8192,'tooManyBars');
  const song={tracks:input,tpb:doc.tpb,sigMap:doc.meters,totalTicks:end};
  const scan=barChordScan(song,map);
  const marked=doc.markers.filter(m=>m.locked);
  const result=[];
  const add=(kind,tick,boundary,name,extra={})=>{
    const marker={kind,id:kind+'-'+tick,tick,end:Math.min(end,boundary),name,source:'analysis',locked:false,...extra};
    if(marker.end>tick&&!marked.some(m=>m.kind===kind&&touches(m,marker)))result.push(marker);
  };
  const key=detectKeySpec(notes);
  if(key)add('key',0,end,toneName(key));
  for(const chord of scan.perBar){
    if(!chord)continue;
    const bar=map.at(chord.bar-1);
    add('chord',bar.start,bar.end,KEY_NAME[chord.r]+chord.suffix);
  }
  const segments=detectSegments(song,{scan,minBars:Math.max(4,phraseLength*2)});
  segments.forEach((s,i)=>add('section',s.startTick,s.endTick,code(i),{energy:s.energy}));
  // Quantized attack positions and relative pitch make an exact repeated
  // phrase recognizable even if the copy is transposed or played more softly.
  const seen=new Map(),size=int(phraseLength,1,16);
  let pos=0,count=0;
  for(let i=0;i<map.count;){
    const n=i===0&&doc.pickup?1:size;
    const tick=map.at(i).start,stop=Math.min(end,map.at(Math.min(map.count-1,i+n-1)).end);
    const first=pos;
    while(pos<notes.length&&notes[pos].start<stop)pos++;
    if(pos>first){
      const shape=notes.slice(first,pos).map(p=>[Math.round((p.start-tick)*12/doc.tpb),p.midi-notes[first].midi,
        Math.round((p.end-p.start)*12/doc.tpb)].join('.')).join('|');
      const previous=pos-first>1?seen.get(shape):null;
      const name=previous?.name||'P'+(++count);
      add('phrase',tick,stop,name,previous?{repeatOf:previous.tick}:{});
      if(!previous)seen.set(shape,{tick,name});
    }
    i+=n;
  }
  return {...doc,markers:[...result,...marked].sort(byTick)};
}
export function editMarker(doc,id,patch){
  const old=doc.markers.find(m=>m.id===id);
  ensure(old,'missing');
  if(patch.locked!=null)return {...doc,markers:doc.markers.map(m=>m===old?{...m,locked:!!patch.locked}:m)};
  ensure(!old.locked,'locked');
  if(patch.remove)return {...doc,markers:doc.markers.filter(m=>m!==old)};
  const name=String(patch.name??old.name).trim().slice(0,80);
  ensure(name,'range');
  if(old.kind==='chord')ensure(CHORD.test(name)&&chordPcsByName(name),'chord');
  if(old.kind==='key')ensure(/^[A-Ga-g][#b]?m?$/.test(name)&&parseChordName(name),'chord');
  const tick=int(patch.tick??old.tick,0,lastTick(doc)-1),end=int(patch.end??old.end,tick+1,lastTick(doc));
  const changed={...old,tick,end,name,source:'user',locked:true};
  ensure(!doc.markers.some(m=>m!==old&&m.kind===old.kind&&m.locked&&touches(m,changed)),'locked');
  return {...doc,markers:doc.markers.filter(m=>m.kind!==old.kind||!touches(m,changed)).filter(m=>m!==old)
    .concat(changed).sort(byTick)};
}
export function lockTrack(doc,id,locked){
  return {...doc,tracks:doc.tracks.map(t=>t.id===id?{...t,locked}:t)};
}
const VOICES={
  chamber:{bass:42,arp:46,chords:48,drums:0},
  acoustic:{bass:32,arp:24,chords:0,drums:0},
  electric:{bass:38,arp:81,chords:89,drums:0}
};
export const PARTS=Object.keys(VOICES.chamber);
export function arrange(doc,{region,trackId='',roles=PARTS,style='chamber',difficulty=2,variant=0,programs={}}={}){
  ensure(Array.isArray(roles)&&roles.length&&roles.every(r=>PARTS.includes(r)),'range');
  const source=doc.markers.some(m=>m.kind==='chord')?doc:proposeForm(doc,{trackId});
  const chords=source.markers.filter(m=>m.kind==='chord'&&(!region||m.tick<region.end&&m.end>region.start));
  ensure(chords.length,'fewNotes');
  const occupied=new Set([9]);
  const voices=VOICES[style]||VOICES.chamber;
  for(const tr of source.tracks){
    if(tr.notes.length||tr.ccs.length||tr.events.some(e=>e.type==='program'||e.type==='bend'))occupied.add(tr.ch);
    for(const n of tr.notes)occupied.add(n.ch??tr.ch);
    for(const e of [...tr.ccs,...tr.events])if(e.ch!=null)occupied.add(e.ch);
  }
  const channels=Array.from({length:16},(_,i)=>i).filter(ch=>!occupied.has(ch));
  const tracks=source.tracks.slice(),time=clock(source),level=int(difficulty,1,3);
  const take=int(variant,0,2);
  let changed=0,total=0;
  for(const role of new Set(roles)){
    const prev=tracks.find(t=>t.role===role);
    if(prev?.locked)continue;
    const drum=role==='drums',ch=prev?.ch??(drum?9:channels.shift());
    ensure(ch!=null,'channels');
    const program=int(programs[role]??voices[role],0,127);
    const start=region?.start??0,end=region?.end??lastTick(source);
    const partial=!!prev&&(start>0||end<lastTick(source));
    const id=prev?.id||'arr-'+role;
    const notes=prev?.notes.filter(n=>n.locked||n.start<start||n.start>=end)||[];
    const protect=new Map();
    for(const n of notes)if(n.end>start&&n.start<end){
      if(!protect.has(n.midi))protect.set(n.midi,[]);
      protect.get(n.midi).push(n);
    }
    const insert=(tick,dur,midi,vel)=>{
      const on=Math.round(tick),off=Math.min(end,Math.round(tick+dur));
      if(on<start||on>=end||on>=off)return;
      if(protect.get(midi)?.some(n=>n.start<off&&n.end>on))return;
      ensure(++total<=250000,'tooLarge');
      notes.push({id:id+'-'+on+'-'+midi,start:on,end:off,midi,ch,vel:int(vel,1,127),at:time.sec(on),off:time.sec(off)});
    };
    for(const chord of chords){
      const pcs=chordPcsByName(chord.name),symbol=parseChordName(chord.name);
      if(!pcs||!symbol)continue;
      const root=symbol.root,bass=symbol.bass>=0?symbol.bass:root;
      const tones=pcs.slice(0,level===1?3:4).map(p=>48+root+(p-root+12)%12);
      const boundary=Math.min(chord.end,end);
      const step=doc.tpb*(role==='chords'?(level===3?2:4):role==='bass'?(level===1?4:level===2?2:1):
        level===1?1:level===2?.5:.25);
      const first=Math.max(0,Math.ceil((start-chord.tick)/step));
      for(let i=first;chord.tick+i*step<boundary;i++){
        const at=chord.tick+i*step,beat=i*step/doc.tpb;
        const dur=Math.min(boundary-at,step*(style==='electric'?.56:style==='acoustic'?.81:.96));
        const accent=i===0?9:beat%1===0?2:-6;
        if(role==='bass')insert(at,dur,36+bass+(i%2&&take===2?7:0),69+accent+take*3);
        if(role==='arp'){
          const ix=take===1?tones.length-1-i%tones.length:take===2?Math.abs(i%(2*tones.length-2)-tones.length+1):i%tones.length;
          insert(at,dur,tones[ix]+12,56+accent);
        }
        if(role==='chords')tones.forEach((pitch,j)=>insert(at,dur,pitch+(j<take?12:0),50+accent-2*j));
        if(drum){
          if(beat%2===0)insert(at,Math.min(dur,doc.tpb*.22),36,84+accent);
          else if(beat%2===1)insert(at,Math.min(dur,doc.tpb*.22),style==='chamber'?37:38,72+accent);
          if(level>1&&beat%(level===3?.25:.5)===0)insert(at,Math.min(dur,doc.tpb*.12),take===1?44:42,43+accent);
        }
      }
    }
    const tr={id,role,ch,program:partial?prev.program:program,implicitProgram:drum,isDrum:drum,
      name:prev?.name||role,locked:false,notes:notes.sort(byOnset),events:prev?.events||[],ccs:prev?.ccs||[]};
    if(prev)tracks[tracks.indexOf(prev)]=tr;else if(tr.notes.length)tracks.push(tr);
    changed++;
  }
  ensure(changed,'locked');
  return {...source,tracks};
}
