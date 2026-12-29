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
  const total=(a.fadeIn || 0)+(a.fadeOut || 0);
  const k=total>audioLength(a)?audioLength(a)/total:1;
  return {fadeIn:(a.fadeIn || 0)*k, fadeOut:(a.fadeOut || 0)*k};
}

export function audioHandles(a,clock) {
  const [start,end]=audioBounds(a,clock), {fadeIn,fadeOut}=audioFades(a);
  const sec=clock.seconds(start);
  return {start,end,fadeIn:clock.atBeat(sec+fadeIn/1000),
    fadeOut:clock.atBeat(sec+(audioLength(a)-fadeOut)/1000)};
}

/** Values returned here are patches; never mutate the source or copy PCM. */
export function audioEdge(a,edge,beat,clock) {
  if (!Number.isFinite(beat) || audioLength(a)<=0) return null;
  const pos=clock.seconds(a.startBeat || 0);
  const offset=(clock.seconds(Math.max(0,beat))-pos)*1000;
  if (!Number.isFinite(offset)) return null;
  const length=audioLength(a), min=Math.min(1,length);
  if (edge==='fadeIn') return {fadeIn:clamp(offset,0,Math.max(0,length-(a.fadeOut || 0)))};
  if (edge==='fadeOut') return {fadeOut:clamp(length-offset,0,Math.max(0,length-(a.fadeIn || 0)))};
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
