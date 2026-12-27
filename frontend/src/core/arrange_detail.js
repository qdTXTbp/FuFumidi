// Detail view edits MIDI source ticks. The clip's screen position never
// changes the source window, even when a clip was trimmed, moved or copied.
import { clipLocked, clipSelection } from './arrange.js';
export { clipLocked };

const clamp=(v,a,b)=>Math.max(a,Math.min(b,Math.round(Number(v)||0)));
const byTick=(a,b)=>a.tick-b.tick;
const byStart=(a,b)=>a.start-b.start||a.midi-b.midi;
const source=c=>c.sourceTrackId||c.trackId;
export const clipShift=clip=>clip.startTick-clip.offsetTick;
export const inClip=(clip,n)=>n.start>=clip.offsetTick&&n.start<clip.endTick-clipShift(clip);

// Do not merge unrelated MIDI sources by expanding the first source window.
// Only contiguous slices sharing the very same projection can be rejoined.
export function joinClips(state,ids){
  const list=clipSelection(state,ids).sort((a,b)=>a.startTick-b.startTick);
  const first=list[0];
  if(list.length<2||list.some((c,i)=>clipLocked(state,c)||c.trackId!==first.trackId||
    source(c)!==source(first)||clipShift(c)!==clipShift(first)||c.muted!==first.muted||
    i>0&&list[i-1].endTick!==c.startTick))return null;
  const remove=new Set(list.slice(1).map(c=>c.id));
  const clips=state.clips.filter(c=>!remove.has(c.id)).map(c=>c===first?{...c,endTick:list.at(-1).endTick}:c);
  return {...state,clips};
}

// Indices are local to this immutable source array, and remapped after sort.
export function editClipNotes(track,clip,indices,edit){
  const original=track.notes;
  const selected=new Set(indices.filter(i=>original[i]&&inClip(clip,original[i])&&!original[i].locked));
  if(!selected.size&&!edit.insert||edit.insert&&selected.size)return null;
  const added=[],from=clip.offsetTick,to=clip.endTick-clipShift(clip);
  const notes=[];
  let minStart=Infinity,maxStart=0,minPitch=127,maxPitch=0;
  for(const i of selected){
    const n=original[i];
    minStart=Math.min(minStart,n.start);maxStart=Math.max(maxStart,n.start);
    minPitch=Math.min(minPitch,n.midi);maxPitch=Math.max(maxPitch,n.midi);
  }
  const dt=clamp(edit.move,from-minStart,to-1-maxStart),dp=clamp(edit.shift,-minPitch,127-maxPitch);
  const out=new Set();
  const key=n=>n.start+':'+n.midi+':'+(n.ch??track.ch);
  const attacks=(edit.copy||dt||dp)?new Set(original.filter((_,i)=>edit.copy||!selected.has(i)).map(key)):null;
  for(let i=0;i<original.length;i++){
    const note=original[i];
    if(!selected.has(i)||edit.copy)notes.push(note);
    if(!selected.has(i)||edit.remove)continue;
    const start=note.start+dt,end=note.end+dt;
    const n={...note,start,midi:note.midi+dp,end:Math.max(start+1,end+Math.round(edit.extend||0))};
    if(edit.velocity!=null)n.vel=clamp(edit.velocity,1,127);
    if(edit.length!=null)n.end=start+clamp(edit.length,1,0xfffffff);
    if(edit.string!=null){
      if(edit.string>0)n.guitarString=clamp(edit.string,1,6);else delete n.guitarString;
    }
    if(edit.articulation==='reset') {
      if (n.artLength) n.end = start + n.artLength;
      if (n.artVelocity) n.vel = n.artVelocity;
      delete n.artLength;delete n.artVelocity;delete n.articulation;
    }else if(edit.articulation){
      // A portable playback approximation, no private keyswitch is assumed.
      const ratio={staccato:.38,tenuto:.96,legato:1.04,accent:1,pizzicato:.22,marcato:.68}[edit.articulation];
      if(!ratio)return null;
      const base=note.artLength||n.end-n.start,velocity=note.artVelocity||n.vel||80;
      n.articulation=edit.articulation;n.artLength=base;n.artVelocity=velocity;
      n.end=start+Math.max(1,Math.round(base*ratio));
      n.vel=clamp(velocity+(edit.articulation==='accent'?18:edit.articulation==='marcato'?24:0),1,127);
    }else if(edit.extend||edit.length!=null||edit.velocity!=null){
      delete n.artLength;delete n.artVelocity;delete n.articulation;
    }
    if(edit.copy&&dt===0&&dp===0)return null;
    // Copying onto an unrelated same-channel attack would lose a note
    // when flattening to MIDI. Do not create that ambiguity.
    if(attacks?.has(key(n)))return null;
    added.push(n);out.add(n);
  }
  if(edit.insert){
    const {start,midi,length,vel}=edit.insert;
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(midi)||midi<0||midi>127||start<from||start>=to||original.some(n=>n.start===start&&n.midi===midi))return null;
    const n={start,end:start+clamp(length,1,0xfffffff),midi:clamp(midi,0,127),ch:track.ch,vel:clamp(vel??88,1,127)};
    added.push(n);out.add(n);
  }
  for(const n of added)notes.push(n);
  notes.sort(byStart);
  const picked=[];
  for(let i=0;i<notes.length;i++)if(out.has(notes[i]))picked.push(i);
  return {notes,picked};
}

export const GUITAR_TUNINGS={standard:[64,59,55,50,45,40],dropD:[64,59,55,50,45,38],dropC:[62,57,53,48,43,36]};
export function fingering(note,tuning,occupied=new Set()){
  if(!note)return null;
  const options=[];
  for(let i=0;i<tuning.length;i++){
    const fret=note.midi-tuning[i];
    if(fret<0||fret>24||occupied.has(i+1))continue;
    options.push({string:i+1,fret});
  }
  return options.find(x=>x.string===note.guitarString)||options[0]||null;
}
export function guitarTab(notes,tuning){
  const rows=[];
  let onset=-1;
  const used=new Set();
  const sorted=notes.slice().sort((a,b)=>a.start-b.start||Number(!!b.guitarString)-Number(!!a.guitarString)||b.midi-a.midi);
  for(const note of sorted){
    if(note.start!==onset){used.clear();onset=note.start;}
    const pos=fingering(note,tuning,used);
    if(pos){rows.push({...pos,note});used.add(pos.string);}
  }
  return rows;
}

export function shapeBend(track,note,kind,depth=1,cycles=3){
  const ch=note.ch??track.ch;
  if(!['bend','vibrato','slideUp','slideDown','reset'].includes(kind)||track.isDrum||ch===9||note.locked)return null;
  const from=note.start,to=note.end;
  if (!(to>from)) return null;
  // MIDI pitch bend affects the entire channel. A selected note overlapping
  // another note on the same channel is not safe to treat as an isolated solo.
  if(track.notes.some(n=>n!==note&&(n.ch??track.ch)===ch&&n.start<to&&n.end>from))return null;
  const events=(track.events||[]).filter(e=>e.type!=='bend'||(e.ch??track.ch)!==ch||e.tick<from||e.tick>to);
  if(kind!=='reset'){
    const steps=Math.min(to-from,Math.max(16,Math.min(128,Math.round(cycles*12))));
    for(let i=0;i<=steps;i++){
      const u=i/steps;
      const shape=kind==='vibrato'?Math.sin(2*Math.PI*cycles*u)*Math.sin(Math.PI*u):
        kind==='slideUp'?-((1-u)**2):kind==='slideDown'?(1-u)**2:Math.sin(Math.PI*u)**2;
      const val=clamp(8192+4096*depth*shape,0,16383);
      events.push({type:'bend',tick:from+Math.round((to-from)*u),ch,val});
    }
  }
  return events.sort(byTick);
}

export function drawController(track,cc,points){
  if(!points.length||![1,7,10,11,64,74].includes(cc))return null;
  const writes=new Map();
  let start=Infinity,end=0;
  for(const p of points){
    const at=clamp(p.tick,0,0xfffffff);
    writes.set(at,{tick:at,ch:track.ch,cc,cv:clamp(p.cv,0,127)});
    start=Math.min(start,at);end=Math.max(end,at);
  }
  return (track.ccs||[]).filter(e=>e.tick<start||e.tick>end||e.cc!==cc||(e.ch??track.ch)!==track.ch)
    .concat([...writes.values()]).sort(byTick);
}
