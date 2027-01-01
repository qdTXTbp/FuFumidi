import {chordText,markerChord,readChords} from '../chord_track.js';
// Performance time, score ticks and model evidence have different semantics.
// A snapshot has no functions or playback state. Clocks are rebuilt on demand.
import {buildSong,encodeMidi,parseMidi} from '../midi.js';
import {measureMap} from '../measure_map.js';

export const clamp=(value,low,high)=>Math.min(high,Math.max(low,Number(value)||0));
export const int=(v,a,b)=>Math.round(clamp(v,a,b));
const sorted=(a,b)=>a.tick-b.tick;
const notesByTime=(a,b)=>a.start-b.start||a.midi-b.midi||a.end-b.end;
export const copyDoc=doc=>JSON.parse(JSON.stringify(doc));
export const eventTime=(p,key='tick')=>p[key]||0;
export function ensure(condition,message='invalidProject'){
  if(!condition)throw new Error(message);
}
export function keyId() {
  return globalThis.crypto.randomUUID();
}
function uniqueAt(list) {
  return Array.from(new Map(list.map(x=>[x.tick,x])).values()).sort(sorted);
}
export function tempoMap(items) {
  return uniqueAt([{tick:0,us:500000},...items.map(p=>({tick:int(p.tick,0,0x7fffffff),us:int(p.us,1,0xffffff)}))]);
}
export function clock(doc) {
  const map=tempoMap(doc.tempos);
  map[0].sec=0;
  const tpb=doc.tpb;
  for(let i=1;i<map.length;i++) {
    const point=map[i],last=map[i-1];
    point.sec=last.sec+(point.tick-last.tick)*last.us/(1e6*tpb);
  }
  const segment=(value,key)=>{
    let lo=0,hi=map.length;
    while(lo+1<hi) {const m=(lo+hi)>>1;if(map[m][key]<=value)lo=m;else hi=m;}
    return map[lo];
  };
  const smpte=doc.smpte?.fps*doc.smpte?.ticksPerFrame;
  const sec=tick=>{
    if(smpte)return tick/smpte;
    const node=segment(tick,'tick');
    return node.sec+(tick-node.tick)*node.us/(tpb*1e6);
  };
  const tick=sec=>{
    if(smpte)return Math.max(0,Math.round(sec*smpte));
    const node=segment(sec,'sec');
    return Math.max(0,Math.round(node.tick+(sec-node.sec)*tpb*1e6/node.us));
  };
  return {sec,tick,map,bpm:t=>60e6/segment(t,'tick').us};
}
export function lastTick(doc) {
  let end=1;
  for (const track of doc.tracks) {
    end=Math.max(end,track.endTick||0);
    for (const note of track.notes)end=Math.max(end,note.end);
    for (const event of track.ccs)end=Math.max(end,event.tick);
    for (const event of track.events)end=Math.max(end,event.tick);
  }
  return Math.max(end,doc.length||0);
}
// Extend the editable viewport only. A longer source never adds a fabricated MIDI event.
export function reviewTimeline(doc,duration) {
  if(!doc||!Number.isFinite(duration)||duration<=0)return doc;
  const end=clock(doc).tick(duration);
  return end>lastTick(doc)?{...doc,length:end}:doc;
}
export function measures(doc) {
  const total=lastTick(doc), pickup=int(doc.pickup,0,total);
  if(!pickup)return measureMap({tpb:doc.tpb,sigMap:doc.meters,totalTicks:total});
  const initial=doc.meters.filter(m=>m.tick<=pickup).at(-1)||{num:4,den:4};
  const sigMap=[{...initial,tick:0},...doc.meters.filter(m=>m.tick>pickup).map(m=>({...m,tick:m.tick-pickup}))];
  const rest=measureMap({tpb:doc.tpb,sigMap,totalTicks:Math.max(0,total-pickup)});
  return {count:1+(total>pickup?rest.count:0),indexAt(t){return t<pickup?0:1+rest.indexAt(t-pickup);},
    at(i){
      if(i<=0)return {...initial,index:0,start:0,end:pickup,length:pickup,partial:true,change:true};
      const v=rest.at(i-1);return {...v,index:i,start:pickup+v.start,end:pickup+v.end};
    }};
}
export function rangeOf(doc,first=1,last=0) {
  const bars=measures(doc),time=clock(doc);
  first=int(first,1,bars.count);last=int(last||bars.count,first,bars.count);
  const start=bars.at(first-1).start, end=Math.min(lastTick(doc),bars.at(last-1).end);
  return {first,last,start,end,from:time.sec(start),to:time.sec(end)};
}
export function contains(note,range) {
  return !range || note.start>=range.start&&note.start<range.end;
}
export function checkDoc(doc) {
  ensure(doc?.schema===1 && Number.isInteger(doc.tpb)&&doc.tpb>0&&doc.tpb<=32767);
  ensure(Array.isArray(doc.tracks)&&doc.tracks.length>0&&doc.tracks.length<=1024);
  const ids=new Set();
  const stamp=x=>Number.isInteger(x)&&x>=0&&x<=0x7fffffff;
  const unique=id=>{
    ensure(typeof id==='string'&&id.length>0&&id.length<=100&&!ids.has(id));
    ids.add(id);
  };
  const list=(arr,max)=>ensure(Array.isArray(arr)&&arr.length<=max);
  let total=0;
  for(const listName of ['tempos','meters','markers'])list(doc[listName],150000);
  ensure(doc.tempos[0]?.tick===0 && doc.meters[0]?.tick===0);
  for(const k of doc.tempos)ensure(stamp(k.tick)&&Number.isInteger(k.us)&&k.us>0&&k.us<=0xffffff);
  for(const m of doc.meters)ensure(stamp(m.tick)&&m.num>=1&&m.num<=255&&m.den>0&&m.den<=128);
  for(const tr of doc.tracks) {
    unique(tr.id);
    for(const name of ['notes','events','ccs']){list(tr[name],800000);total+=tr[name].length;}
    ensure(total<=1200000,'tooLarge');
    if(tr.endTick!=null)ensure(stamp(tr.endTick));
    for(const e of [...tr.events,...tr.ccs])ensure(stamp(e.tick));
    for(const n of tr.notes) {
      unique(n.id);
      ensure(stamp(n.start)&&stamp(n.end)&&n.end>n.start&&Number.isInteger(n.midi)&&n.midi>=0&&n.midi<=127);
      ensure(n.vel>=1&&n.vel<=127 && Number.isInteger(n.vel));
      if(n.confidence!=null)ensure(Number.isFinite(n.confidence)&&n.confidence>=0&&n.confidence<=1&&!!n.evidence);
    }
  }
  return doc;
}
export function fromMidi(input,{name='',engine='',model='',region=null,observations=[],evidence='',evidenceData=null,sourceId=''}={}) {
  const bytes=input instanceof Uint8Array?input:new Uint8Array(input);
  ensure(bytes.length<=64*1024**2,'tooLarge');
  const parsed=parseMidi(bytes);
  const song=buildSong(parsed);
  const scores=new Map();
  const activations=new Map();
  if(evidenceData?.source==='basic-frame-mean'&&Array.isArray(evidenceData.values)){
    for(const row of evidenceData.values.slice(0,20000)){
      if(!Array.isArray(row))continue;
      const [ms,midi,score]=row;
      if(!Number.isInteger(ms)||ms<0||!Number.isInteger(midi)||!Number.isFinite(score)||score<0||score>1)continue;
      activations.set([midi,ms].join(':'),score);
    }
  }
  const activation=n=>{
    if(!activations.size)return;
    const ms=Math.round(song.baseSec(n.start)*1000);
    for(const delta of [0,-1,1,-2,2,-3,3]){
      const k=[n.midi,ms+delta].join(':');
      if(activations.has(k)){
        const value=activations.get(k);activations.delete(k);
        return value;
      }
    }
  };
  if(evidence&&Array.isArray(observations)) {
    for (const x of observations) {
      if (!Number.isFinite(x.score)||x.score<0||x.score>1)continue;
      const k=[x.track,x.tick,x.midi,x.ch??0].join(':');
      if(!scores.has(k))scores.set(k,[]);
      scores.get(k).push(x.score);
    }
  }
  const doc={schema:1,name:String(name).slice(0,180),tpb:song.tpb,smpte:song.smpte||null,
    source:{engine,model,region,sourceId},markers:readChords(song.tracks),pickup:0,copyright:song.copyright||'',
    tempos:tempoMap(song.tempoMap),meters:song.sigMap.map(({tick,num,den})=>({tick,num,den})),
    tracks:song.tracks.map((tr,i)=>({
      id:'t'+i,ch:tr.ch,endTick:tr.endTick||0,program:tr.program,implicitProgram:tr.implicitProgram,name:tr.name,nameEnc:tr.nameEnc,
      isDrum:tr.isDrum,locked:false,events:tr.events.filter(e=>e.type!=='tempo'&&e.type!=='sig'&&!markerChord(e)).map(e=>({...e})),
      ccs:tr.ccs.map(e=>({...e})),notes:tr.notes.map((n,j)=>{
        const end=Math.max(n.start+1,n.end);
        const observed=scores.get([i,n.start,n.midi,n.ch??tr.ch].join(':'))?.shift();
        const score=observed??activation(n);
        return {...n,id:'n'+i+'-'+j,end,at:song.baseSec(n.start),off:song.baseSec(end),
          ...(score==null?{}:{confidence:score,evidence:observed!=null?evidence:evidenceData.source})};
      })
    }))};
  for(const tr of doc.tracks)if(!tr.notes.length&&tr.events.length===0&&!tr.ccs.length)tr.implicitProgram=true;
  return checkDoc(doc);
}

function markerEvents(doc){
  return doc.markers.filter(m=>m.name).map(m=>({type:'marker',tick:m.tick,text:m.kind==='chord'?chordText(m):m.kind+' · '+m.name}));
}
export function asSong(doc) {
  const tracks=doc.tracks.map((track,i)=>({...track,
    program:track.implicitProgram?-1:track.program,
    events:i?track.events:[...track.events,...markerEvents(doc),...doc.tempos.map(e=>({...e,type:'tempo'})),...doc.meters.map(e=>({...e,type:'sig'}))]}));
  const song=buildSong({ticksPerBeat:doc.tpb,format:tracks.length===1?0:1,smpte:doc.smpte,tracks},{name:doc.name});
  if(doc.length>song.playbackTailStart){
    song.playbackTailStart=doc.length;
    song.totalTicks=doc.length+doc.tpb;
    song.totalSec=song.baseSec(song.totalTicks);
    song.bars=measureMap({...song,bars:0}).count;
  }
  return song;
}
export function toMidi(doc,{format,markers=true}={}) {
  let tracks=markers&&doc.markers.length?doc.tracks.map((tr,i)=>i?tr:{...tr,events:[...tr.events,...markerEvents(doc)]}):doc.tracks;
  if(format===0) {
    const events=[],ccs=[],notes=[];
    for (const tr of tracks) {
      const ch=tr.ch||0;
      if(!tr.implicitProgram && !tr.events.some(e=>e.type==='program'&&e.tick===0&&(e.ch??ch)===ch))
        events.push({tick:0,type:'program',ch,program:tr.program});
      for(const e of tr.events)events.push({ch,...e});
      for(const c of tr.ccs)ccs.push({ch,...c});
      for(const n of tr.notes)notes.push({ch,...n});
    }
    tracks=[{name:doc.name,ch:0,implicitProgram:true,program:-1,events:events.sort(sorted),ccs:ccs.sort(sorted),notes:notes.sort(notesByTime)}];
  }
  return encodeMidi(tracks,{division:doc.tpb,smpte:doc.smpte,tempoMap:doc.tempos,sigMap:doc.meters,
    copyright:doc.copyright,format,endTick:format===0?lastTick(doc):doc.length,preserveScoreStaff:true});
}

export function retime(doc,points,preserveTime=true) {
  ensure(!doc.smpte,'smpte');
  const before=clock(doc),tempos=tempoMap(points);
  const target={...doc,tempos};
  if(!preserveTime)return target;
  const after=clock(target);
  const remap=tick=>after.tick(before.sec(tick));
  const move=e=>({...e,tick:remap(e.tick)});
  const tracks=doc.tracks.map(tr=>({...tr,
    notes:tr.notes.map(n=>{
      const start=remap(n.start);
      return {...n,start,end:Math.max(start+1,remap(n.end))};
    }),
    events:tr.events.map(move),ccs:tr.ccs.map(move),...(tr.endTick?{endTick:remap(tr.endTick)}:{})}));
  return {...target,tracks,meters:uniqueAt(doc.meters.map(move)),pickup:remap(doc.pickup||0),
    markers:doc.markers.map(m=>({...move(m),end:Math.max(remap(m.tick)+1,remap(m.end))})),
    ...(doc.length?{length:remap(doc.length)}:{})};
}
export function setTempo(doc,tick,bpm,preserve=true) {
  ensure(Number.isFinite(bpm)&&bpm>=10&&bpm<=480,'range');
  return retime(doc,[...doc.tempos,{tick:int(tick,0,lastTick(doc)),us:Math.round(6e7/bpm)}],preserve);
}
// A dragged beat fixes a score tick to a real time. Refit its two neighbouring
// intervals, leaving the next tempo anchor and all performance times in place.
export function moveBeat(doc,tick,seconds) {
  const old=clock(doc);
  ensure(tick>0&&Number.isFinite(seconds)&&seconds>0,'range');
  const left=old.map.filter(p=>p.tick<tick).at(-1),right=old.map.find(p=>p.tick>tick);
  const span=(dt,ds)=>{
    const us=Math.round(ds*1e6*doc.tpb/dt);
    ensure(us>=125000&&us<=6000000,'tempoRange');
    return us;
  };
  const next=right?span(right.tick-tick,right.sec-seconds):Math.round(6e7/old.bpm(tick));
  return retime(doc,[...doc.tempos,{tick:left.tick,us:span(tick-left.tick,seconds-left.sec)},{tick,us:next}]);
}
export function automaticBeats(doc,range) {
  const time=clock(doc);
  const onsets=[];
  for(const tr of doc.tracks)for(const n of tr.notes)if(contains(n,range))onsets.push(time.sec(n.start));
  const attacks=onsets.sort((a,b)=>a-b).filter((s,i,a)=>!i||s-a[i-1]>.045);
  ensure(attacks.length>=4,'fewNotes');
  const histogram=new Map();
  for(let i=1;i<attacks.length;i++) {
    const delta=attacks[i]-attacks[i-1];
    if(delta<.085 || delta>2)continue;
    let bpm=60/delta;
    while(bpm<72)bpm*=2;
    while(bpm>168)bpm/=2;
    const bin=Math.round(bpm);
    histogram.set(bin,(histogram.get(bin)||0)+1);
  }
  ensure(histogram.size,'fewNotes');
  const tempo=[...histogram].sort(([a,x],[b,y])=>y-x||Math.abs(a-time.bpm(range?.start||0))-Math.abs(b-time.bpm(range?.start||0)))[0][0];
  return {bpm:tempo,onsets:attacks.length};
}
export function quantize(doc,{step=4,strength=1,region=null,trackId=''}={}) {
  const grid=doc.tpb/int(step,1,32),amount=clamp(strength,0,1);
  const anchor=doc.pickup||0;
  const move=t=>Math.round(t+(anchor+Math.round((t-anchor)/grid)*grid-t)*amount);
  const tracks=doc.tracks.map(tr=>{
    if(tr.locked||trackId&&tr.id!==trackId)return tr;
    return {...tr,notes:tr.notes.map(n=>{
      if(n.locked||!contains(n,region))return n;
      const start=int(move(n.start),region?.start||0,(region?.end??0x7fffffff)-1);
      return {...n,start,end:Math.max(start+1,move(n.end))};
    }).sort(notesByTime)};
  });
  return {...doc,tracks};
}
