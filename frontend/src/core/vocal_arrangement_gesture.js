import {trimClip} from './automation_clip.js';

export function clipEdge(x,left,right) {
  const edge=Math.min(6,Math.max(0,right-left)*.24);
  if(x<left || x>right)return null;
  return x-left<=edge?'start':right-x<=edge?'end':'';
}
export function previewAutomation(clip,edge,delta,fine=false) {
  if(!clip || !Number.isFinite(delta)) return null;
  const step=fine ? delta : Math.round(delta*4)/4;
  const {startBeat,endBeat}=clip;
  if(edge) return trimClip(clip,edge,Math.max(0,(edge==='start'?startBeat:endBeat)+step));
  const start=Math.max(0,startBeat+step);
  return {...clip,startBeat:start,endBeat:start+(endBeat-startBeat)};
}

/** Use actual lane indices, never the count of voice tracks. Empty and audio
 * lanes may sit between two voices. A vertical-only transfer is a valid edit. */
export function previewVocal(tracks,drag,row,delta,fine=false) {
  const src=tracks[drag.trackIdx],dst=tracks[row];
  if(!src || !dst || src.id!==drag.trackId || !Number.isFinite(delta) ||
      src.locked || dst.locked || src.kind==='audio' || dst.kind==='audio')return null;
  const dBeat=Math.max(-drag.from,fine ? delta : Math.round(delta));
  return {...drag,dBeat,dTrack:row-drag.trackIdx,toTrackId:dst.id,
    moved:row!==drag.trackIdx || dBeat!==0};
}
