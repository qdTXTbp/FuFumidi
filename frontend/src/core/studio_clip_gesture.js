/** Display positions are beats, source windows/envelopes are always milliseconds. */
const clamp=(value,lo,hi)=>Math.max(lo,Math.min(hi,value));
const LIMIT=1e6; // song_project.serializeAudio
const trimKeys=['startBeat','skip','trim','fadeIn','fadeOut'];
export const audioLength=a=>Math.max(0,a.durationMs-a.skip-a.trim);
export const movableAudio=track=>track?.kind==='audio' && !track.emptyAudio && !track.locked &&
  !track.freezeOf && track.audio && audioLength(track.audio)>0;

export function audioBounds(a,clock) {
  const start=a.startBeat || 0, startSec=clock.seconds(start);
  return [start,clock.atBeat(startSec+audioLength(a)/1000)];
}

// Match SingTransport.applyFades even for a legacy clip whose two fades overlap.
export function audioFades(a) {
  const length=audioLength(a);
  const fadeIn=clamp(a.fadeIn || 0,0,length), fadeOut=clamp(a.fadeOut || 0,0,length);
  const total=fadeIn+fadeOut, k=total>length?length/total:1;
  return {fadeIn:fadeIn*k,fadeOut:fadeOut*k};
}

// The opposite handle is fixed at its audible position, including for old
// projects with overlapping fades. Commit both corrections as a single edit.
export function audioFadePatch(a,edge,ms) {
  const opposite=edge==='fadeIn'?'fadeOut':'fadeIn';
  const fixed=audioFades(a)[opposite];
  const patch={[edge]:clamp(ms,0,audioLength(a)-fixed)};
  if (fixed!==(a[opposite] || 0)) patch[opposite]=fixed;
  return patch;
}

export function audioHandles(a,clock) {
  const [start,end]=audioBounds(a,clock), {fadeIn,fadeOut}=audioFades(a);
  const sec=clock.seconds(start);
  return {start,end,fadeIn:clock.atBeat(sec+fadeIn/1000),
    fadeOut:clock.atBeat(sec+(audioLength(a)-fadeOut)/1000)};
}

// The two source windows stay where they are. Only their overlapping section
// is faded, in engine milliseconds even when the tempo changes inside it.
export function crossfadeParts(selected,clock){
  if(selected.length!==2||selected[0]===selected[1]||!selected.every(movableAudio))return null;
  const [a,b]=[...selected].sort((x,y)=>(x.audio.startBeat||0)-(y.audio.startBeat||0));
  const startA=clock.seconds(a.audio.startBeat||0)*1000,startB=clock.seconds(b.audio.startBeat||0)*1000;
  const endA=startA+audioLength(a.audio),endB=startB+audioLength(b.audio);
  if(!(startA<startB&&startB<endA&&endA<endB))return null;
  const ms=endA-startB;
  // Retain the two outside fades. Refuse an overlap that would shorten either.
  if(ms>audioLength(a.audio)-audioFades(a.audio).fadeIn+1e-6||
     ms>audioLength(b.audio)-audioFades(b.audio).fadeOut+1e-6)return null;
  const moves=[
    {id:a.id,to:a.id,patch:audioFadePatch(a.audio,'fadeOut',ms)},
    {id:b.id,to:b.id,patch:audioFadePatch(b.audio,'fadeIn',ms)},
  ];
  const plan=audioPlan(selected,moves);
  return plan&&{moves,ms,changed:plan.some(item=>item.changed)};
}

/** Values returned here are patches; never mutate the source or copy PCM. */
export function audioEdge(a,edge,beat,clock) {
  if (!Number.isFinite(beat) || audioLength(a)<=0) return null;
  const pos=clock.seconds(a.startBeat || 0);
  const offset=(clock.seconds(Math.max(0,beat))-pos)*1000;
  if (!Number.isFinite(offset)) return null;
  const length=audioLength(a), min=Math.min(1,length);
  if (edge==='fadeIn' || edge==='fadeOut') return audioFadePatch(a,edge,edge==='fadeIn'?offset:length-offset);
  if (edge==='skip') {
    // Both ends are hard bounds. Restoring a left trim cannot reveal pre-zero audio.
    const delta=clamp(offset,Math.max(-pos*1000,-a.skip),Math.min(length-min,(clock.seconds(LIMIT)-pos)*1000));
    const patch={startBeat:clock.atBeat(Math.max(0,pos+delta/1000)), skip:Math.max(0,a.skip+delta)};
    return {...patch,...audioFades({...a,...patch})};
  }
  if (edge==='trim') {
    const patch={trim:Math.max(0,a.durationMs-a.skip-clamp(offset,min,a.durationMs-a.skip))};
    return {...patch,...audioFades({...a,...patch})};
  }
  return null;
}

export function audioMoves(lanes,ids,delta,rows=0) {
  if (!Number.isFinite(delta) || !Number.isInteger(rows) || !ids.length) return null;
  const index=new Map(lanes.map((tr,row)=>[tr.id,row]));
  let lo=-LIMIT, hi=LIMIT;
  for (const id of ids) {
    const row=index.get(id), tr=lanes[row];
    if (!movableAudio(tr) || !lanes[row+rows]) return null;
    const start=tr.audio.startBeat || 0;
    lo=Math.max(lo,-start);
    hi=Math.min(hi,LIMIT-start);
  }
  const amount=clamp(delta,lo,hi);
  return ids.map(id=>{
    const row=index.get(id);
    return {id,to:lanes[row+rows].id,patch:{startBeat:(lanes[row].audio.startBeat || 0)+amount}};
  });
}

/** Validate every destination before one undo entry. A move may use a lane vacated
 * by another member of the same group. A copy on its own lane needs a new track. */
export function audioPlan(tracks,moves,copy=false) {
  if (!Array.isArray(moves) || !moves.length) return null;
  const byId=new Map(tracks.map(t=>[t.id,t]));
  const ids=new Set(moves.map(m=>m.id)), targets=new Set();
  if (ids.size!==moves.length) return null;
  const plan=[];
  for (const {id,to,patch} of moves) {
    const source=byId.get(id), target=byId.get(to);
    if (!movableAudio(source) || !target || target.kind!=='audio' || target.locked || target.freezeOf ||
        targets.has(to) || !patch || !Object.keys(patch).every(key=>trimKeys.includes(key) &&
          Number.isFinite(patch[key]) && patch[key]>=0)) return null;
    if (to!==id && !(!copy && ids.has(to)) && (!target.emptyAudio || target.audio)) return null;
    const audio={...source.audio,...patch};
    if ((audio.startBeat || 0)>LIMIT || !(audioLength(audio)>0)) return null;
    if (Object.keys(patch).some(key=>key==='fadeIn' || key==='fadeOut') &&
        audio.fadeIn+audio.fadeOut>audioLength(audio)+1e-6) return null;
    targets.add(to);
    const changed=copy || source!==target || Object.keys(patch).some(k=>Math.abs(patch[k]-(source.audio[k]||0))>1e-7);
    plan.push({source,target:copy && to===id?null:target,audio,changed});
  }
  return plan;
}
