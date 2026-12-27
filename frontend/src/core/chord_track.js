// Chord intervals are half open, in the MIDI timebase. Use standard marker
// events to keep a split, its exact length and lock state across MIDI exports.
import { barChordScan } from './analysis.js';
import { scoreMeasureMap } from './measure_map.js';
import { KEY_NAME } from './util.js';

export const NO_CHORD='N.C.';
const NAME=/^[A-Ga-g][#b]?(?:m|maj7|7|m7|m7b5|dim|dim7|aug|sus4|sus2)?(?:\/[A-Ga-g][#b]?)?$/;
export const validChord=name=>name===NO_CHORD||NAME.test(name);
export const chordText=m=>'FuFuChord['+(m.end-m.tick)+','+(m.locked?'L':m.source==='user'?'M':'A')+'] '+m.name;
const make=(tick,end,name,source='analysis',locked=false)=>({kind:'chord',id:'chord-'+tick,tick,end,name,source,locked});
export function markerChord(event){
  if(event?.type!=='marker'||!Number.isSafeInteger(event.tick)||event.tick<0)return null;
  const match=/^FuFuChord\[([1-9]\d{0,9}),([LMA])\] (.{1,20})$/.exec(event.text);
  if(!match||!validChord(match[3])||event.tick+Number(match[1])>0x7fffffff)return null;
  return make(event.tick,event.tick+Number(match[1]),match[3],match[2]==='A'?'analysis':'user',match[2]==='L');
}
export function readChords(tracks){
  const all=[];
  for(const tr of tracks||[])for(const e of tr.events||[]){
    const m=markerChord(e);
    if(m)all.push(m);
  }
  all.sort((a,b)=>a.tick-b.tick);
  const result=[];
  for(const m of all)if(!result.length||m.tick>=result.at(-1).end)result.push(m);
  return result;
}
export function writeChords(events,markers){
  const rest=(events||[]).filter(e=>!markerChord(e));
  for(const m of markers)rest.push({type:'marker',tick:m.tick,text:chordText(m)});
  return rest.sort((a,b)=>a.tick-b.tick);
}

// Binary search, also used inside the animation loop on long works.
export function chordIndex(track,tick){
  let low=0,high=track.length;
  while(low<high){
    const k=(low+high)>>>1;
    if(track[k].tick<=tick)low=k+1;
    else high=k;
  }
  return low-1;
}
export function chordPair(track,tick){
  const i=chordIndex(track,tick);
  return {now:i>=0&&tick<track[i].end?track[i]:null,next:track[i+1]||null};
}

function beatMap(bars,tpb){
  const beats=[];
  for(let i=0;i<bars.count;i++){
    const bar=bars.at(i);
    const span=Math.max(1,tpb*4/bar.den);
    for(let n=0;n<bar.num;n++){
      const start=bar.start+Math.round(n*span);
      if(start>=bar.end)break;
      const end=Math.min(bar.end,bar.start+Math.round((n+1)*span));
      beats.push({start,end,length:end-start,bar:i});
      // Extremely long material still has the bar pass. Never allocate
      // a dense grid proportional to an untrusted end-of-track delta.
      if(beats.length>32768)return null;
    }
  }
  return {count:beats.length,at:i=>beats[i],indexAt:tick=>{
    let lo=0,hi=beats.length;
    while(lo<hi){
      const mid=(lo+hi)>>>1;
      if(beats[mid].end<=tick)lo=mid+1;
      else hi=mid;
    }
    return lo;
  }};
}

function symbol(item){
  if(!item)return NO_CHORD;
  const {r,bass,set,suffix}=item;
  const inversion=bass>=0&&bass!==r&&set.includes((bass-r+12)%12);
  return KEY_NAME[r]+suffix+(inversion?'/'+KEY_NAME[bass]:'');
}

export function detectHarmony(song,{bars=scoreMeasureMap(song),scan,implied=false,end=song?.totalTicks}={}){
  if(!song?.tracks?.length||!song.tpb)return [];
  const coarse=scan||barChordScan(song,bars);
  const beats=beatMap(coarse.bars===bars.count?bars:{...bars,count:coarse.bars},song.tpb);
  const fine=beats&&barChordScan(song,beats,32768);
  const track=[];
  for(let i=0;i<(fine||coarse).bars;i++){
    const span=(beats||bars).at(i),bar=span.bar??i;
    const boundary=Math.min(end??Infinity,span.end);
    if(boundary<=span.start)break;
    // For broken chords collect evidence across the bar. Do not infer
    // chord symbols for an isolated melody, a rest or percussion alone.
    const local=fine?.tones[i]>=3?fine.perBar[i]:null;
    const broad=coarse.tones[bar]>=3||implied?coarse.perBar[bar]:null;
    const name=symbol(local||((!fine||fine.tones[i]||implied)?broad:null));
    const previous=track.at(-1);
    if(previous?.name===name&&previous.end===span.start&&span.start!==bars.at(bar).start)previous.end=boundary;
    else track.push(make(span.start,boundary,name));
  }
  return track;
}

// Recompute only uncovered time. Splitting an automatic segment on either
// side of a manual edit preserves neighbouring evidence and its boundaries.
export function protectChords(analysis,existing){
  const kept=existing.filter(m=>m.kind==='chord'&&(m.locked||m.source==='user')).sort((a,b)=>a.tick-b.tick);
  if(!kept.length)return analysis;
  const result=kept.slice();
  let index=0;
  for(const m of analysis){
    let tick=m.tick;
    while(kept[index]?.end<=tick)index++;
    for(let j=index;j<kept.length&&kept[j].tick<m.end;j++){
      const p=kept[j];
      if(p.tick>tick)result.push(make(tick,p.tick,m.name));
      tick=Math.max(tick,p.end);
    }
    if(tick<m.end)result.push(make(tick,m.end,m.name));
  }
  return result.sort((a,b)=>a.tick-b.tick);
}

export function changeChord(track,target,action,value){
  const i=track.findIndex(m=>m.tick===target);
  const m=track[i],next=track[i+1];
  if(!m)return track;
  const replace=(count,...rows)=>[...track.slice(0,i),...rows,...track.slice(i+count)];
  if(action==='lock')return replace(1,{...m,locked:!m.locked});
  if(m.locked)return track;
  if(action==='rename'){
    const name=String(value).trim();
    return validChord(name)&&name!==m.name?replace(1,make(m.tick,m.end,name,'user')):track;
  }
  if(action==='split'&&Number.isInteger(value)&&value>m.tick&&value<m.end)
    return replace(1,make(m.tick,value,m.name,'user'),make(value,m.end,m.name,'user'));
  if(action==='join'&&next&&!next.locked&&next.tick===m.end)
    return replace(2,make(m.tick,next.end,m.name,'user'));
  if(action==='auto')return replace(1,{...m,source:'analysis'});
  return track;
}
export function scoreHarmony(song){
  if(!song?.tracks?.length)return [];
  const saved=readChords(song.tracks);
  return saved.length?saved:detectHarmony(song);
}
