import {clock,contains,ensure,int,measures,lastTick} from './document.js';
import {allowedPart,limitsFor,groupFor} from './instruments.js';
import {instrumentPairs} from './instrument-match.js';
const order=(a,b)=>a.start-b.start||a.midi-b.midi;
export function noteIssues(doc,{threshold=.65,step=4}={}) {
  const result=[], signatures=measures(doc), time=clock(doc);
  const interval=doc.tpb/step;
  for(const tr of doc.tracks){
    const previous=new Map();
    for(const n of tr.notes) {
      const reasons=[];
      const key=[n.ch??tr.ch,n.midi].join(':');
      const earlier=previous.get(key);
      if(earlier && earlier.end>n.start)reasons.push('overlap');
      if(earlier && time.sec(n.start)-time.sec(earlier.start)<.035)reasons.push('repeat');
      if(n.confidence!=null && n.confidence<threshold)reasons.push('low');
      if(!tr.isDrum && time.sec(n.end)-time.sec(n.start)<.035)reasons.push('short');
      const bar=signatures.at(signatures.indexAt(n.start));
      const local=n.start-bar.start;
      const deviation=Math.abs(local-Math.round(local/interval)*interval);
      if(time.sec(n.start)-time.sec(Math.max(0,n.start-deviation))>.045 && deviation>interval*.28)reasons.push('offGrid');
      result.push({id:n.id,track:tr.id,name:tr.name,note:n,bar:bar.index+1,sec:time.sec(n.start),endSec:time.sec(n.end),
        confidence:n.confidence??null,locked:!!(n.locked||tr.locked),reasons});
      previous.set(key,n);
    }
  }
  return result.sort((a,b)=>a.sec-b.sec||a.note.midi-b.note.midi);
}
// Inspector approval locks the note. Direct manipulation stays editable until explicitly locked.
export function editNote(doc,id,patch,{lockAfter=true}={}) {
  const tracks=doc.tracks.map(tr=>{
    const at=tr.notes.findIndex(x=>x.id===id);
    if(at<0)return tr;
    const n=tr.notes[at];
    if(patch.locked!=null)return {...tr,notes:tr.notes.map(x=>x.id===id?{...n,locked:!!patch.locked}:x)};
    ensure(!n.locked&&!tr.locked,'locked');
    const notes=tr.notes.slice();
    if(patch.remove)notes.splice(at,1);
    else {
      const start=int(patch.start??n.start,0,0x7ffffffe);
      const updated={...n,start,end:int(patch.end??n.end,start+1,0x7fffffff),
        midi:int(patch.midi??n.midi,0,127),vel:int(patch.vel??n.vel,1,127),
        ...(patch.staff?{staff:int(patch.staff,1,2)}:{}),manual:true,locked:lockAfter,
        originalMidi:n.originalMidi??n.midi,originalAt:n.originalAt??clock(doc).sec(n.start)};
      notes[at]=updated;
      notes.sort(order);
    }
    return {...tr,notes};
  });
  return {...doc,tracks};
}
export function addNote(doc,trackId,patch) {
  const time=clock(doc);
  const tr=doc.tracks.find(t=>t.id===trackId);
  ensure(tr&&!tr.locked,'locked');
  const start=int(patch.start,0,0x7ffffffe),end=int(patch.end,start+1,0x7fffffff);
  const n={id:'user-'+crypto.randomUUID(),start,end,ch:tr.ch,midi:int(patch.midi,0,127),vel:int(patch.vel,1,127),
    manual:true,locked:true,at:time.sec(start),off:time.sec(end)};
  return {...doc,tracks:doc.tracks.map(t=>t!==tr?t:{...tr,notes:[...tr.notes,n].sort(order)})};
}
function index(doc){
  const map=new Map();
  for(const t of doc.tracks)for(const n of t.notes)map.set(n.id,{n,track:t.id});
  return map;
}
const fields=['midi','start','end','vel','ch','staff','locked'];
function eventDiff(first,second,type,region,track,records) {
  const values=(list)=>list?.filter(e=>!region||e.tick>=region.start&&e.tick<region.end)||[];
  const id=(x,ordinal)=>[type,x.tick,x.ch??0,x.type??x.cc,x.note??'',ordinal].join(':');
  const asMap=list=>{
    const out=new Map(),seen=new Map();
    for(const x of values(list)) {
      const key=id(x,0),i=seen.get(key)||0;
      seen.set(key,i+1);
      out.set(id(x,i),x);
    }
    return out;
  };
  const old=asMap(first), recent=asMap(second);
  for (const key of new Set([...old.keys(),...recent.keys()])) {
    const a=old.get(key),b=recent.get(key);
    if(!a||!b||JSON.stringify(a)!==JSON.stringify(b))
      records.push({type,track,old:a,current:b,tick:(b||a).tick});
  }
}
export function diffDocs(a,b,{region,track}={}) {
  const old=index(a),current=index(b);
  const changes=[];
  for(const id of new Set([...old.keys(),...current.keys()])) {
    const x=old.get(id),y=current.get(id);
    if(track&&x?.track!==track&&y?.track!==track)continue;
    if(region && !(x&&contains(x.n,region)||y&&contains(y.n,region)))continue;
    const type=!x?'add':!y?'delete':'change';
    const delta=type==='change'?fields.filter(k=>x.n[k]!==y.n[k]):[];
    if(type==='change'&&x.track!==y.track)delta.push('track');
    if(type==='change'&&!delta.length)continue;
    changes.push({id,type,track:(y||x).track,tick:(y||x).n.start,old:x?.n,current:y?.n,fields:delta});
  }
  const tracksA=new Map(a.tracks.map(t=>[t.id,t])), tracksB=new Map(b.tracks.map(t=>[t.id,t]));
  for (const key of new Set([...tracksA.keys(),...tracksB.keys()])) {
    if(track&&track!==key)continue;
    const x=tracksA.get(key),y=tracksB.get(key);
    eventDiff(x?.ccs,y?.ccs,'cc',region,key,changes);
    eventDiff(x?.events,y?.events,'event',region,key,changes);
    if(!x || !y || ['program','ch','name','locked'].some(k=>x[k]!==y[k]))
      changes.push({type:'track',track:key,tick:0,old:x?.name,current:y?.name});
  }
  if(!track){
    eventDiff(a.tempos,b.tempos,'tempo',region,null,changes);
    eventDiff(a.meters,b.meters,'meter',region,null,changes);
    eventDiff(a.markers,b.markers,'marker',region,null,changes);
  }
  return changes.sort((x,y)=>x.tick-y.tick);
}
function replaceTimed(current,original,range){
  const inRange=e=>e.tick>=range.start&&e.tick<range.end;
  return current.filter(e=>!inRange(e)).concat(original.filter(inRange)).sort((a,b)=>a.tick-b.tick);
}
export function restorePhrase(doc,snapshot,range,trackId='') {
  ensure(snapshot.tpb===doc.tpb&&range.start<range.end,'incompatible');
  const tracks=new Map(doc.tracks.map(t=>[t.id,t]));
  const current=index(doc);
  for(const entry of snapshot.tracks)if((!trackId||trackId===entry.id)&&!tracks.has(entry.id)&&entry.notes.some(n=>contains(n,range)))
    tracks.set(entry.id,{...entry,notes:[],events:[],ccs:[],locked:false});
  const restored=[];
  for(const track of tracks.values()) {
    if(track.locked||trackId&&trackId!==track.id){restored.push(track);continue;}
    const saved=snapshot.tracks.find(t=>t.id===track.id);
    const notes=track.notes.filter(n=>!contains(n,range)||n.locked);
    for (const n of saved?.notes||[]) {
      if(!contains(n,range))continue;
      const found=current.get(n.id);
      if(found && (found.n.locked || !contains(found.n,range)||found.track!==track.id))continue;
      notes.push(n);
    }
    restored.push({...track,notes:notes.sort(order),
      events:replaceTimed(track.events,saved?.events||[],range),
      ccs:replaceTimed(track.ccs,saved?.ccs||[],range)});
  }
  if(trackId)return {...doc,tracks:restored};
  return {...doc,tracks:restored,tempos:replaceTimed(doc.tempos,snapshot.tempos,range),
    markers:replaceTimed(doc.markers,snapshot.markers,range),meters:replaceTimed(doc.meters,snapshot.meters,range)};
}

// A rerun may have a different PPQ, tempo map or per-track ordering.
// Compare in seconds, constrain deletions to the requested span and retain ties.
export function reconcile(doc,proposal,{region,trackId='',candidateTrack='',offset=0,policy='review',pass='local',instruments=''}={}) {
  ensure(region&&region.end>region.start,'range');
  const a=clock(doc),b=clock(proposal),conflicts=[];
  let added=0,removed=0,updated=0,protectedCount=0;
  const allowed=limitsFor(instruments);
  const candidates=proposal.tracks.filter(t=>allowedPart(t,allowed) && (!candidateTrack||t.id===candidateTrack) &&
    t.notes.some(n=>!n.carried && b.sec(n.start)+offset>=region.from && b.sec(n.start)+offset<region.to));
  const targets=doc.tracks.filter(t=>!t.locked && allowedPart(t,allowed) &&
    (!trackId||trackId===t.id) && (t.notes.length||trackId));
  const pairs=instrumentPairs(targets,candidates,{firstSec:a.sec,secondSec:b.sec,region,offset});
  const chosen=new Map(),claimed=new Set();
  for(const [target,edge] of pairs)chosen.set(target,edge.source);
  // In a silent measure the user can still request a specific source to fill a
  // specific target. Never manufacture a many-track match from program/track IDs.
  if(!chosen.size&&targets.length===1&&candidates.length===1&&
      !!(targets[0].isDrum||targets[0].ch===9)===!!(candidates[0].isDrum||candidates[0].ch===9)){
    chosen.set(targets[0].id,candidates[0]);
  }
  const tracks=doc.tracks.map(tr=>{
    const source=chosen.get(tr.id);
    if(!source||claimed.has(source.id))return tr;
    claimed.add(source.id);
    const waiting=new Set(),groups=new Map(),notes=[],locked=new Map(),ties=new Map();
    const key=(pitch,time)=>pitch+':'+Math.floor(time/.065);
    const put=(map,pitch,time,n)=>{
      const k=key(pitch,time);
      if(!map.has(k))map.set(k,[]);
      map.get(k).push(n);
    };
    const nearby=(map,pitch,time)=>[-.065,0,.065].flatMap(dt=>map.get(key(pitch,time+dt))||[]);
    for(const n of tr.notes) {
      if(contains(n,region))waiting.add(n);
      else notes.push(n);
      if(n.start<region.start&&n.end>region.start)ties.set(n.midi,n);
      put(groups,n.midi,a.sec(n.start),n);
      if(n.locked){
        put(locked,n.midi,a.sec(n.start),n);
        if(n.originalMidi!=null)put(locked,n.originalMidi,n.originalAt,n);
      }
    }
    const used=new Set(),ids=new Set(tr.notes.map(n=>n.id));
    let serial=0;
    for (const n of source.notes) {
      if(n.carried)continue;
      const sec=b.sec(n.start)+offset,endSec=b.sec(n.end)+offset;
      const start=a.tick(sec),end=Math.max(start+1,a.tick(endSec));
      if(start<region.start||start>=region.end||sec<0)continue;
      const matches=nearby(groups,n.midi,sec).filter(o=>!used.has(o)&&Math.abs(a.sec(o.start)-sec)<=.065);
      matches.sort((x,y)=>Math.abs(x.start-start)-Math.abs(y.start-start));
      const tie=ties.get(n.midi);
      const prior=matches[0]||(tie?.end>start?tie:null);
      const collision=nearby(locked,n.midi,sec).some(old=>Math.abs(a.sec(old.start)-sec)<.035||
        old.originalMidi===n.midi&&Math.abs(old.originalAt-sec)<.035);
      if (prior?.locked||collision||prior&&(!waiting.has(prior)||prior.end>region.end)) {
        if(prior?.locked&&waiting.delete(prior))notes.push(prior);
        protectedCount++;
        // A note crossing a range edge belongs to both phrases. Keep it byte-for-byte.
        continue;
      }
      let id=prior?.id;
      if(!prior){
        do{id=String(pass).slice(0,40)+'-'+tr.id.slice(-24)+'-'+(++serial);}while(ids.has(id));
        ids.add(id);
      }
      const mapped={...n,id,
        start,end:Math.max(start+1,prior?.end>region.end?Math.max(prior.end,end):Math.min(end,region.end)),
        ch:prior?.ch??tr.ch,at:sec,off:endSec,model:proposal.source?.model||proposal.source?.engine||'',locked:false};
      if(prior) {
        used.add(prior);waiting.delete(prior);
        const different=Math.abs(a.sec(prior.end)-endSec)>.08||Math.abs(prior.vel-n.vel)>=16||Math.abs(a.sec(prior.start)-sec)>.035;
        if (different)conflicts.push({type:'change',track:tr.id,old:prior,current:mapped});
        const apply=policy==='replace'||policy==='higher'&&mapped.confidence!=null&&prior.confidence!=null&&mapped.confidence>prior.confidence;
        notes.push(apply?mapped:prior);
        if(apply)updated++;
      } else {
        conflicts.push({type:'add',track:tr.id,current:mapped});
        if(policy==='replace'||policy==='add'){notes.push(mapped);added++;}
      }
    }
    for(const note of waiting){
      if(note.locked || note.end>region.end){notes.push(note);protectedCount++;continue;}
      conflicts.push({type:'delete',track:tr.id,old:note});
      if(policy==='replace')removed++;else notes.push(note);
    }
    return {...tr,notes:notes.sort(order)};
  });
  if(candidates.length)ensure(claimed.size,'incompatible');
  return {doc:{...doc,tracks},conflicts,added,removed,updated,protectedCount,candidateId:chosen.get(trackId)?.id||''};
}

// One-to-one onset matching per pitch, with a 50 ms window.
function measureGroups(a,b,kind){
  const groups=new Map(),summary=new Map();
  for(const [i,list] of [a,b].entries())for(const row of list){
    const tag=kind?row[kind]:'all', key=tag+'|'+row.pitch;
    if(!groups.has(key))groups.set(key,[[],[],tag]);
    groups.get(key)[i].push(row);
  }
  let matched=0,release=0;
  for(const [left,right,tag] of groups.values()){
    left.sort((x,y)=>x.at-y.at||x.end-y.end);right.sort((x,y)=>x.at-y.at||x.end-y.end);
    if(!summary.has(tag))summary.set(tag,{expected:0,found:0,matched:0});
    const part=summary.get(tag);
    part.expected+=left.length;part.found+=right.length;
    let i=0,j=0;
    while(i<left.length&&j<right.length){
      const d=right[j].at-left[i].at,off=right[j].end-left[i].end;
      const pedal=kind==='pedal';
      if(d<-.050000001||pedal&&off<-.100000001){j++;continue;}
      if(d>.050000001||pedal&&off>.100000001){i++;continue;}
      release+=Math.abs(off);part.matched++;matched++;i++;j++;
    }
  }
  for(const row of summary.values())row.f1=2*row.matched/(row.expected+row.found);
  return {matched,missed:a.length-matched,extra:b.length-matched,f1:a.length+b.length?2*matched/(a.length+b.length):1,
    releaseMs:matched?release/matched*1000:null,groups:Object.fromEntries(summary)};
}

function observations(doc,region,offset){
  const time=clock(doc),notes=[],pedal=[],events=[],programs=new Map();
  const inside=at=>!region||at>=region.from&&at<region.to;
  for(const tr of doc.tracks){
    for(const ev of tr.events||[])if(ev.type==='program'){
      const ch=ev.ch??tr.ch;
      if(!programs.has(ch))programs.set(ch,[]);
      programs.get(ch).push(ev);
    }
    for(const e of tr.ccs||[])if(e.cc===64)events.push({...e,ch:e.ch??tr.ch});
  }
  for(const list of programs.values())list.sort((a,b)=>a.tick-b.tick);
  for(const tr of doc.tracks)for(const n of tr.notes){
    const at=time.sec(n.start)+offset;
    if(!inside(at)||n.carried)continue;
    const channel=n.ch??tr.ch;
    const list=programs.get(channel)||[];
    let lo=0,hi=list.length;
    while(lo<hi){
      const mid=(lo+hi)>>>1;
      if(list[mid].tick<=n.start)lo=mid+1;else hi=mid;
    }
    const gm=lo?list[lo-1].program:!list.length&&!tr.implicitProgram?tr.program:0;
    notes.push({at,end:time.sec(n.end)+offset,channel,pitch:n.midi,instrument:channel===9||tr.isDrum?'drums':gm??0});
  }
  const held=new Map();
  for(const e of events.sort((a,b)=>a.tick-b.tick)){
    const sec=time.sec(e.tick)+offset;
    if(e.cv>=64){
      if(!held.has(e.ch))held.set(e.ch,sec);
    }else if(held.has(e.ch)){
      const at=held.get(e.ch);held.delete(e.ch);
      if(inside(at))pedal.push({at,end:sec,pedal:e.ch,pitch:64});
    }
  }
  return {notes,pedal};
}

export function metrics(reference,actual,region,offset=0) {
  const a=observations(reference,region,0),b=observations(actual,region,offset);
  const result=measureGroups(a.notes,b.notes);
  const duration=region?region.to-region.from:clock(reference).sec(lastTick(reference));
  return {...result,instrument:measureGroups(a.notes,b.notes,'instrument'),
    channel:measureGroups(a.notes,b.notes,'channel'),pedal:measureGroups(a.pedal,b.pedal,'pedal'),
    editsPerMinute:(result.extra+result.missed)*60/Math.max(.001,duration)};
}

export function reviewScores(doc,proposal,merged,{region,trackId,offset=0},candidateId){
  const scope=(d,id)=>id?{...d,tracks:d.tracks.filter(t=>t.id===id)}:d;
  const original=scope(doc,trackId);
  return {agreement:metrics(original,scope(proposal,candidateId),region,offset),
    mergedAgreement:metrics(original,scope(merged,trackId),region)};
}


// Agreement on the notes is evidence that these parts correspond. It does not
// decide which instrument is right. Never interpret piano-only output or the
// implicit GM default as instrument classification.
function stableProgram(track) {
  if (!track || track.implicitProgram || track.isDrum || track.ch===9 || !groupFor(track)) return false;
  if (track.notes.some(n=>n.ch!=null && n.ch!==track.ch)) return false;
  return !track.events?.some(e=>e.type==='program' && (e.program!==track.program || e.ch!=null && e.ch!==track.ch));
}

export function voiceDifference(doc,proposal,align,candidateId,score) {
  const current=doc.tracks.find(t=>t.id===align.trackId);
  const other=proposal.tracks.find(t=>t.id===candidateId);
  const classifiers=['muscriptor','dettato','yourmt3','miros'];
  if (!classifiers.includes(proposal.source?.model) || limitsFor(align.instruments) ||
      !stableProgram(current) || !stableProgram(other) || groupFor(current)===groupFor(other) ||
      !(score?.matched>=3 && score.f1>=.75)) return null;
  const pairs=instrumentPairs(doc.tracks,proposal.tracks,{
    firstSec:clock(doc).sec,secondSec:clock(proposal).sec,region:align.region,offset:align.offset||0,
  });
  const edge=pairs.get(current.id);
  const bank=t=>!!(t.bank||t.bankMSB||t.bankLSB||t.ccs?.some(e=>[0,32].includes(e.cc)&&e.cv>0));
  const ambiguous=!edge||edge.source.id!==candidateId||edge.ambiguous;
  const partial=!edge?.wholeTrack;
  const specialBank=bank(current)||bank(other);
  return {track:current.id,from:current.program,to:other.program,
    ambiguous,partial,specialBank,overlap:edge?.overlap??0,
    editable:!ambiguous && !partial && !specialBank && !current.locked && !current.notes.some(n=>n.locked) &&
      !doc.tracks.some(t=>t!==current && (t.notes.some(n=>(n.ch??t.ch)===current.ch) ||
        t.ccs?.some(e=>(e.ch??t.ch)===current.ch) ||
        t.events?.some(e=>(e.ch??t.ch)===current.ch && e.type==='program')))};
}

// Apply only after a separate explicit user action. Keep channel, timing,
// controllers and the user's track name untouched.
export function adoptVoice(doc,proposal,align,candidateId) {
  const {agreement}=reviewScores(doc,proposal,doc,align,candidateId);
  const suggestion=voiceDifference(doc,proposal,align,candidateId,agreement);
  ensure(suggestion?.editable,'incompatible');
  return {...doc,tracks:doc.tracks.map(tr=>tr.id!==suggestion.track?tr:{
    ...tr,program:suggestion.to,
    events:tr.events.map(e=>e.type==='program'?{...e,program:suggestion.to}:e),
  })};
}
