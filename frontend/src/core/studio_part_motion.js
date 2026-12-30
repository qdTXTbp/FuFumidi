import { PART_GAP_BEATS } from './arrange.js';
import { audioBounds, audioEdge, audioMoves, audioPlan, movableAudio } from './studio_clip_gesture.js';

const LIMIT=1e6, EPS=1e-7;
const clamp=(n,lo,hi)=>Math.max(lo,Math.min(hi,n));
const voiceKey=(track,note)=>JSON.stringify([track.id,note.id]);
const vocal=track=>track?.kind==='voice'&&!track.locked&&!track.freezeOf;

// Keep audio tracks as single source windows. A voice track, in contrast, can
// contain several independent phrases. Use the same boundaries as the tuner
// but draw through the last sounding note, never into the next silent gap.
function voiceParts(track,row) {
  const notes=(track.notes||[]).filter(n=>n&&Number.isFinite(n.startBeat)&&n.durBeat>0)
    .sort((a,b)=>a.startBeat-b.startBeat);
  const starts=(track.partStarts||[]).filter(Number.isFinite).sort((a,b)=>a-b);
  const parts=[];
  let i=0,last;
  for(const note of notes){
    // song_project rounds boundaries to 0.001 beat but stores exact note
    // onsets. A triplet at 2/3 still belongs to its saved 0.667 boundary.
    const rounded=Math.round(note.startBeat*1000)/1000;
    while(i<starts.length&&(starts[i]<=note.startBeat||starts[i]===rounded))i++;
    const boundary=starts[i-1], end=note.startBeat+note.durBeat;
    if(!last || (starts.length?boundary!==last.boundary:note.startBeat-last.to>PART_GAP_BEATS)){
      last={key:voiceKey(track,note),track,row,boundary,notes:[],from:Math.min(boundary??Infinity,note.startBeat),to:end};
      parts.push(last);
    }
    last.notes.push(note);
    last.to=Math.max(last.to,end);
  }
  // A sustained final note can overlap the next part. Assign automation by
  // start, just as notes are assigned, so a point is never moved twice.
  parts.forEach((part,index)=>{
    part.until=Math.min(part.to,parts[index+1]?.from??Infinity);
    // The project writer floors each vocal note to 1/8 beat. Bound the
    // common scale once so reopening a stretch cannot lengthen short notes.
    const shortest=part.notes.reduce((n,note)=>Math.min(n,note.durBeat),Infinity);
    part.minLength=(part.to-part.from)*Math.min(1,.125/shortest);
  });
  return parts;
}

export function studioParts(lanes,clock) {
  const frozen=new Set(lanes.map(t=>t.freezeOf).filter(Boolean));
  const emptyStarts=new Map();
  const byKey=new Map(),rows=lanes.map((track,row)=>{
    const parts=track.kind==='voice'?voiceParts(track,row):[];
    if(track.kind==='voice'&&track.partStarts?.length){
      const occupied=new Set(parts.map(p=>p.boundary));
      emptyStarts.set(track,track.partStarts.filter(start=>!occupied.has(start)));
    }
    if(track.audio&&!track.emptyAudio){
      const [from,to]=audioBounds(track.audio,clock);
      parts.push({key:track.id,track,row,from,to,audio:track.audio});
    }
    for(const p of parts){
      p.movable=p.audio?!!movableAudio(track):vocal(track)&&!frozen.has(track.id)&&
        p.notes.every(n=>!!n.id&&!n.locked);
      byKey.set(p.key,p);
    }
    return parts;
  });
  return {lanes,clock,frozen,byKey,rows,emptyStarts};
}

/** Project the whole selection before a write. No note copies, PCM edits or
 * snapshots are made while previewing. All members use one bounded delta. */
export function partPlan(model,keys,delta,rows=0,copy=false,edge='') {
  const {lanes,clock,frozen,byKey}=model;
  if(!keys.length || new Set(keys).size!==keys.length || !Number.isFinite(delta) ||
     !Number.isInteger(rows) || (edge&&(keys.length!==1||rows||copy)))return null;
  const parts=keys.map(k=>byKey.get(k));
  if(parts.some(p=>!p?.movable||!lanes[p.row+rows]))return null;
  let lo=-LIMIT,hi=LIMIT;
  for(const p of parts){
    lo=Math.max(lo,-p.from);
    hi=Math.min(hi,LIMIT-(p.audio?p.from:p.to));
  }
  if(hi<lo)return null;
  const amount=clamp(delta,lo,hi);
  const audio=parts.filter(p=>p.audio),voices=[],items=new Map();
  let moves=[],audioChanged=false;
  if(audio.length){
    const p=audio[0];
    moves=edge?[{id:p.key,to:p.key,patch:audioEdge(p.audio,edge,delta,clock)}]:
      audioMoves(lanes,audio.map(item=>item.key),amount,rows);
    const plan=audioPlan(lanes,moves,copy);
    if(!plan)return null;
    for(const move of plan){
      const source=byKey.get(move.source.id),[from,to]=audioBounds(move.audio,clock);
      items.set(source.key,{source,target:move.target||move.source,audio:move.audio,from,to});
      audioChanged ||= move.changed;
    }
  }
  const moving=new Set(copy?[]:keys);
  for(const p of parts){
    if(p.audio)continue;
    const row=p.row+rows,target=lanes[row];
    if(!vocal(target)||frozen.has(target.id)||target.engine!==p.track.engine)return null;
    let from=p.from+amount,to=p.to+amount;
    if(edge){
      const min=p.minLength;
      if(edge==='from'){from=clamp(delta,0,p.to-min);to=p.to;}
      else if(edge==='to'){from=p.from;to=clamp(delta,p.from+min,LIMIT);}
      else return null;
    }
    if(!(to>from)||model.rows[row].some(other=>!moving.has(other.key)&&
        other.from<to-EPS&&other.to>from+EPS))return null;
    // Crossing an unused explicit boundary would split this one previewed
    // phrase into two at commit. Leave the marker and the source intact.
    if(model.emptyStarts.get(target)?.some(t=>t>from+EPS&&t<to-EPS))return null;
    const item={source:p,target,from,to,ratio:edge?(to-from)/(p.to-p.from):1};
    items.set(p.key,item);voices.push(item);
  }
  const changed=audioChanged||voices.some(v=>copy||v.target!==v.source.track||
    Math.abs(v.from-v.source.from)>EPS||Math.abs(v.to-v.source.to)>EPS);
  return {keys,moves,items,voices,changed,audioChanged,copy};
}

// Stage the result separately: a source track may itself be another member's
// destination. Preserve unrelated notes, empty part markers and automation.
// New ids and deep copies are required only for independent duplication.
function voicePatches(model,plan,newId,output) {
  const patches=new Map(),leaving=new Set(plan.copy?[]:plan.keys);
  function prepare(track){
    if(patches.has(track))return patches.get(track);
    const parts=model.rows[model.lanes.indexOf(track)];
    const removed=parts.filter(p=>leaving.has(p.key));
    const notes=new Set(removed.flatMap(p=>p.notes));
    const keep=p=>!removed.some(part=>p.beat>=part.from&&p.beat<part.until);
    const partStarts=new Set(track.partStarts||[]);
    for(const p of removed)if(p.boundary!==undefined)partStarts.delete(p.boundary);
    for(const p of parts)if(!leaving.has(p.key)&&p.boundary===undefined)partStarts.add(p.from);
    const patch={
      notes:track.notes.filter(n=>!notes.has(n)),
      partStarts,
      pitchCurve:(track.pitchCurve||[]).filter(keep),
      curves:(track.curves||[]).map(c=>({...c,points:c.points.filter(keep)})),
    };
    patches.set(track,patch);
    return patch;
  }
  for(const {source:p,target,from,ratio} of plan.voices){
    if(!plan.copy)prepare(p.track);
    const dest=prepare(target);
    const at=beat=>from+(beat-p.from)*ratio;
    const notes=plan.copy?JSON.parse(JSON.stringify(p.notes)):p.notes;
    for(const note of notes){
      const next={...note,startBeat:at(note.startBeat),durBeat:note.durBeat*ratio};
      if(plan.copy)next.id=newId();
      if(note===notes[0])output.set(p.key,voiceKey(target,next));
      dest.notes.push(next);
    }
    dest.partStarts.add(from);
    const shifted=points=>points.filter(q=>q.beat>=p.from&&q.beat<p.until)
      .map(q=>({...q,beat:at(q.beat)}));
    for(const point of shifted(p.track.pitchCurve||[]))dest.pitchCurve.push(point);
    for(const curve of p.track.curves||[]){
      const points=shifted(curve.points);
      if(!points.length)continue;
      let lane=dest.curves.find(c=>c.abbr===curve.abbr);
      if(!lane){lane={...curve,points:[]};dest.curves.push(lane);}
      for(const point of points)lane.points.push(point);
    }
  }
  for(const patch of patches.values()){
    patch.notes.sort((a,b)=>a.startBeat-b.startBeat);
    patch.pitchCurve.sort((a,b)=>a.beat-b.beat);
    patch.partStarts=[...patch.partStarts].sort((a,b)=>a-b);
    for(const c of patch.curves)c.points.sort((a,b)=>a.beat-b.beat);
  }
  return patches;
}

/** Singer undo is a whole-project snapshot. editAudioParts saves one itself,
 * so only push explicitly when this gesture changes voice data alone. */
export function commitParts(singer,model,plan,newId) {
  if(!plan?.changed||singer.busy)return [];
  const output=new Map();
  const patches=voicePatches(model,plan,newId,output);
  if(plan.audioChanged){
    const ids=singer.editAudioParts(plan.moves,plan.copy);
    if(!ids.length)return [];
    plan.moves.forEach((m,i)=>output.set(m.id,ids[i]));
  }else singer.pushUndo();
  for(const [track,patch] of patches)singer.patchTrack(track.id,patch);
  return plan.keys.map(k=>output.get(k)||k);
}
