import {clock,contains,ensure,int,measures,lastTick} from './document.js';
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
export function reconcile(doc,proposal,{region,trackId='',candidateTrack='',offset=0,policy='review',pass='local'}={}) {
  ensure(region&&region.end>region.start,'range');
  const a=clock(doc),b=clock(proposal),conflicts=[];
  let added=0,removed=0,updated=0,protectedCount=0;
  const candidates=proposal.tracks.filter(t=>t.notes.length);
  const claimed=new Set();
  const aligned=doc.tracks.length===proposal.tracks.length &&
    doc.tracks.every((t,i)=>t.id===proposal.tracks[i].id && t.ch===proposal.tracks[i].ch);
  const samePart=new Map(candidates.map(tr=>[tr.id,tr]));
  const tracks=doc.tracks.map(tr=>{
    if(tr.locked||trackId&&trackId!==tr.id||!tr.notes.length&&!trackId)return tr;
    const source=candidateTrack?samePart.get(candidateTrack):aligned?samePart.get(tr.id):
      candidates.find(v=>!claimed.has(v.id)&&v.ch===tr.ch&&v.isDrum===tr.isDrum)||
      candidates.find(v=>!claimed.has(v.id)&&v.isDrum===tr.isDrum);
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
    const positions=new Map();
    for(const n of tr.notes) {
      if(contains(n,region))waiting.add(n);
      else {positions.set(n.id,notes.length);notes.push(n);}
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
      if (prior?.locked||collision||prior&&!waiting.has(prior)) {
        if(prior?.locked&&waiting.delete(prior))notes.push(prior);
        protectedCount++;
        if(prior&&prior.start<region.start&&prior.end>start&&!prior.locked&&end>prior.end&&policy==='replace'){
          const idx=positions.get(prior.id);
          if(idx>=0)notes[idx]={...prior,end};
        }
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
  return {doc:{...doc,tracks},conflicts,added,removed,updated,protectedCount};
}

// One-to-one onset matching per pitch, with a 50 ms window.
export function metrics(reference,actual,region) {
  const groups=new Map();
  const collect=(doc,side)=>{
    const time=clock(doc);
    for (const tr of doc.tracks)for(const note of tr.notes) {
      const at=time.sec(note.start);
      if(region&&(at<region.from||at>=region.to))continue;
      if(!groups.has(note.midi))groups.set(note.midi,[[],[]]);
      groups.get(note.midi)[side].push([at,time.sec(note.end)]);
    }
  };
  collect(reference,0);collect(actual,1);
  let matched=0,expected=0,found=0,release=0;
  for(const [a,b] of groups.values()){
    a.sort((x,y)=>x[0]-y[0]);b.sort((x,y)=>x[0]-y[0]);
    expected+=a.length;found+=b.length;
    let i=0,j=0;
    while(i<a.length&&j<b.length) {
      const d=b[j][0]-a[i][0];
      if(d<-.050000001){j++;continue;}
      if(d>.050000001){i++;continue;}
      release+=Math.abs(b[j][1]-a[i][1]);i++;j++;matched++;
    }
  }
  const duration=region?region.to-region.from:clock(reference).sec(lastTick(reference));
  return {matched,missed:expected-matched,extra:found-matched,f1:expected+found?2*matched/(expected+found):1,
    releaseMs:matched?release/matched*1000:null,editsPerMinute:(expected+found-2*matched)*60/Math.max(.001,duration)};
}
