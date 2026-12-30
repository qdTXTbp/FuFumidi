// Pixel hit tests and projections shared by the note roll and arrangement.
// The caller owns project mutation and undo. A draft never mutates source notes.
import { clamp } from './util.js';

export function clipEdge(x,left,right) {
  const width = right - left;
  if (width < 6) return '';
  const pad = Math.min(7,width/4);
  if (Math.abs(x-left) < pad) return 'start';
  if (Math.abs(x-right) < pad) return 'end';
  return '';
}

// One bounded delta for the entire chord. Individual clamping flattens intervals
// at MIDI 0/127 and shortens notes whose start passes the left edge.
export function groupDelta(notes,tick,pitch) {
  let t = Math.round(tick), p = Math.round(pitch);
  for (const n of notes) {
    t = Math.max(t,-n.start);
    p = clamp(p,-n.midi,127-n.midi);
  }
  return {tick:t,pitch:p};
}

export function projectNotes(notes,type,ticks,pitch,velocity,constrain) {
  const by = groupDelta(notes,ticks,pitch);
  return notes.map(n => {
    if (type === 'vel') return {...n,vel:clamp(Math.round(n.vel+velocity),1,127)};
    if (type === 'resize-left') return {...n,start:clamp(Math.round(n.start+ticks),0,n.end-1)};
    if (type === 'resize') return {...n,end:Math.max(n.start+1,Math.round(n.end+ticks))};
    const start = n.start+by.tick;
    const midi = n.midi+by.pitch;
    return {...n,start,end:n.end+by.tick,midi:constrain ? constrain(midi,start) : midi};
  });
}

export function samePose(a,b) {
  return a.start === b.start && a.end === b.end && a.midi === b.midi && a.vel === b.vel;
}

// Keep unrelated controllers, channel messages and pitch bends intact.
// Repeatedly projecting from the original allows an overwritten node to
// reappear if the pointer moves past it.
export function moveController(source,point,tick,value,matches,bend) {
  const next = source.filter(p=>p!==point && (!matches(p) || p.tick!==tick));
  next.push(bend ? {...point,tick,val:value} : {...point,tick,cv:value});
  return next.sort((a,b)=>a.tick-b.tick);
}

// A velocity mark belongs to its note, never to the independent MIDI CC list.
export const VELOCITY_LANE=129;
export function firstOnset(notes,tick){
  let a=0,b=notes.length;
  while(a<b){const i=Math.floor((a+b)/2);if(notes[i].start<tick)a=i+1;else b=i;}
  return a;
}

// Freehand extends the last segment. Lines and curves reproject the original
// span when the pointer reverses. Sample at real onsets, including whole chords.
export function velocityStroke(notes,draft,point,mode,tolerance,reset){
  const free=mode==='free'||reset!=null;
  const edits=free?draft.edits:new Map();
  const start=(free?draft.last:draft.anchor)||point;
  const delta=point.tick-start.tick;
  const lo=Math.min(start.tick,point.tick)-tolerance,hi=Math.max(start.tick,point.tick)+tolerance;
  for(let i=firstOnset(notes,lo);i<notes.length&&notes[i].start<=hi;i++){
    const n=notes[i];
    let q=delta?clamp((n.start-start.tick)/delta,0,1):1;
    if(mode==='curve')q=q*q*(3-2*q);
    const value=clamp(Math.round(reset??(start.value+(point.value-start.value)*q)),1,127);
    if(n.vel===value)edits.delete(n);else edits.set(n,value);
  }
  draft.anchor??=point;
  draft.last=point;
  draft.edits=edits;
}
