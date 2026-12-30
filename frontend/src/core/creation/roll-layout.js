// All lanes use the same seconds-based axis, including tempo changes and pickups.
export const clamp=(x,lo,hi)=>Math.max(lo,Math.min(hi,x));

export function rollLayout(width,height,tracks,{wave=false,overview=true,velocity=true}={}){
  const gutter=clamp(Math.round(width*.146),66,124);
  const small=height<360,top=small?25:32,chord=small?20:24;
  const waveHeight=wave?(height<222?16:clamp(Math.floor(height*.11),23,68)):0;
  const velocityHeight=velocity?clamp(Math.floor(height*.155),30,96):0;
  const strip=small?20:25;
  const lanes=top+chord+waveHeight,end=height-velocityHeight;
  const count=overview?Math.min(tracks,Math.max(1,Math.min(4,Math.floor((end-lanes-122)/strip)))):0;
  const body=lanes+count*strip;
  return {width,height,gutter,top,chord,waveHeight,lanes,strip,count,body,end,velocityHeight};
}
export function axisFor(layout,left,span){
  const scale=Math.max(1,layout.width-layout.gutter)/span;
  return {
    x:sec=>layout.gutter+(sec-left)*scale,
    sec:x=>left+(x-layout.gutter)/scale,
    zoomLeft:(x,newSpan,duration)=>clamp(left+(x-layout.gutter)/scale*(1-newSpan/span),0,duration-newSpan),
  };
}
// Index only on a document change. Prefix ends retain notes which started off screen.
export function indexParts(tracks,time){
  const parts=[];
  for(const [index,tr] of tracks.entries()){
    if(!tr.notes.length)continue;
    const pitches=new Set();
    const events=tr.notes.map(n=>{
      pitches.add(n.midi);
      return {n,start:time.sec(n.start),end:time.sec(n.end)};
    }).sort((a,b)=>a.start-b.start);
    let last=0;
    for(const event of events)event.until=last=Math.max(last,event.end);
    const keys=[...pitches].sort((a,b)=>b-a);
    parts.push({tr,index,keys,events,lo:keys.at(-1),hi:keys[0]});
  }
  return parts;
}
export function* inRange(events,left,right){
  let lo=0,hi=events.length;
  while(lo<hi){
    const mid=(lo+hi)>>>1;
    if(events[mid].until<left)lo=mid+1;else hi=mid;
  }
  for(let i=lo;i<events.length&&events[i].start<=right;i++){
    if(events[i].end>=left)yield events[i];
  }
}
export function pitchRows(parts,track){
  const active=track&&parts.find(p=>p.tr.id===track);
  if(active&&(active.tr.isDrum||active.tr.ch===9||active.tr.role==='drums')){
    return {drums:true,keys:active.keys};
  }
  const sources=active?[active]:parts;
  const bottom=sources.length?Math.min(...sources.map(p=>p.lo)):48;
  const top=sources.length?Math.max(...sources.map(p=>p.hi)):72;
  const pad=Math.max(2,Math.ceil((21-top+bottom)/2));
  const hi=Math.min(127,top+pad),lo=Math.max(0,bottom-pad);
  return {drums:false,keys:Array.from({length:hi-lo+1},(_,i)=>hi-i)};
}
export function velocityY(value,layout){
  return layout.height-5-value/127*(layout.velocityHeight-11);
}
export function nearestStem(stems,x,y,focus){
  let best,dist=Infinity;
  for(const stem of stems){
    const dx=Math.abs(stem.x-x);
    if(dx>7)continue;
    // At a chord, prefer the closest handle. A selected note wins an exact tie.
    const d=dx*2+Math.abs(stem.y-y);
    if(d<dist||d===dist&&stem.id===focus){dist=d;best=stem;}
  }
  return best;
}
export function noteDrag(data,dx,dy){
  const {n,mode,axis,time,keys,row}=data;
  const at=tick=>time.tick(axis.sec(axis.x(time.sec(tick))+dx));
  if(mode==='end')return {end:clamp(at(n.end),n.start+1,0x7fffffff)};
  if(mode==='start')return {start:clamp(at(n.start),0,n.end-1)};
  const start=clamp(at(n.start),0,0x7fffffff-n.end+n.start);
  const midi=keys[clamp(keys.indexOf(n.midi)+Math.round(dy/row),0,keys.length-1)];
  return {start,end:start+n.end-n.start,midi};
}
