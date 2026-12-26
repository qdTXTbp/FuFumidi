import { barAt, clamp } from './score.js';

// Sample a real phrase beginning at a note attack, not an assumed constant BPM.
export function exerciseFrom(music,mode,index=0,advanced=false){
  const list=music.notes,limit=advanced?6:4;
  const start=Math.abs(index*17)%list.length,seq=[];
  const simultaneous=new Map();
  for(let n=0;n<Math.min(list.length,1024);n++){
    const note=list[(start+n)%list.length];
    if(mode!=='rhythm'&&note.drum)continue;
    if(mode==='chord'){
      const group=simultaneous.get(note.at)||[];
      if(!group.includes(note.pitch))group.push(note.pitch);
      simultaneous.set(note.at,group);
      if(group.length>=3){
        for(const root of group){
          const offsets=group.map(p=>(p-root+120)%12);
          const third=offsets.includes(3)?3:offsets.includes(4)?4:null;
          if(third&&offsets.includes(7)){
            const key=clamp(root,36,79);
            return {mode,tones:[key,key+third,key+7],at:[0,0,0],answer:third,choices:[3,4]};
          }
        }
      }
      continue;
    }
    const prev=seq.at(-1);
    if(prev&&(note.at-prev.at<95||mode==='interval'&&prev.pitch===note.pitch))continue;
    if(prev&&note.at-prev.at>1800){if(seq.length>=2)break;seq.length=0;}
    seq.push(note);
    if(seq.length===(mode==='interval'?2:limit))break;
  }
  if(mode==='chord'){
    // Clearly labelled basic exercise when the source contains no triads.
    const third=index%2?3:4;
    const key=clamp(list[start].pitch,42,75);
    return {mode,tones:[key,key+third,key+7],at:[0,0,0],answer:third,choices:[3,4],example:true};
  }
  if(seq.length<2)return null;
  const tones=seq.map(n=>n.pitch),at=seq.map(n=>n.at-seq[0].at);
  if(mode==='rhythm')return {mode,tones:tones.map(()=>60),at,tolerance:advanced?65:120,bar:barAt(music,seq[0].at).i};
  if(mode==='interval'){
    const answer=tones[1]-tones[0];
    const choices=[answer,-answer,answer+(answer>0?2:-2)].sort((a,b)=>a-b);
    return {mode,tones,at:[0,560],answer,choices};
  }
  const choices=Array.from(new Set([...tones,clamp(tones[0]+2,0,127),clamp(tones[0]-1,0,127)])).sort((a,b)=>a-b);
  return {mode,tones,at,choices};
}
export function rhythmError(expected,taps){
  if(taps.length!==expected.length)return Infinity;
  return Math.round(taps.reduce((n,t,i)=>n+Math.abs((t-taps[0])-expected[i]),0)/Math.max(1,taps.length-1));
}
