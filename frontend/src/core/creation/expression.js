import {clock,contains,ensure,int,clamp,lastTick} from './document.js';
const controls={modulation:1,expression:11,pedal:64,volume:7,pan:10};
export const CURVES=['velocity','humanize','bend','vibrato','slide','pressure',...Object.keys(controls)];
const byTick=(a,b)=>a.tick-b.tick;
const byStart=(a,b)=>a.start-b.start||a.midi-b.midi;
function random(seed){
  let s=seed>>>0;
  return ()=>{s=(Math.imul(s,1664525)+1013904223)>>>0;return s/0x80000000-1;};
}
function ramp(points){
  const list=points.map(p=>({x:clamp(p.x,0,1),y:clamp(p.y,0,1)})).sort((a,b)=>a.x-b.x);
  ensure(list.length>0&&list.length<=1024,'range');
  return x=>{
    let lo=0,hi=list.length;
    while(lo<hi){const i=(lo+hi)>>1;if(list[i].x<x)lo=i+1;else hi=i;}
    if(!lo)return list[0].y;
    if(lo>=list.length)return list.at(-1).y;
    const a=list[lo-1],b=list[lo];
    return a.y+(b.y-a.y)*(x-a.x)/Math.max(1e-8,b.x-a.x);
  };
}
export function expressive(doc,{trackId,region,kind='velocity',points=[{x:0,y:.4},{x:1,y:.8}],amount=1,
  seed=772,swing=0,frequency=5.5,channel}={}){
  const track=doc.tracks.find(t=>t.id===trackId);
  ensure(track&&!track.locked,'locked');
  const start=region?.start??0,end=region?.end??lastTick(doc);
  ensure(CURVES.includes(kind)&&end>start,'range');
  const time=clock(doc),at=ramp(points),scale=clamp(amount,0,1),wave=tick=>at((tick-start)/(end-start));
  const copy={...track},rnd=random(seed),ch=int(channel??track.ch,0,15);
  const active=n=>(n.ch??track.ch)===ch;
  if(kind==='velocity'||kind==='humanize'){
    // Limit jitter to the neighbouring same-key releases. A repeated key must
    // stay in order, even for dense ornaments or a locked note at either end.
    const next=new Map(),before=new Map(),following=new Map();
    for(let i=track.notes.length-1;i>=0;i--){
      const n=track.notes[i];
      if(!active(n))continue;
      following.set(n.id,next.get(n.midi));
      next.set(n.midi,n);
    }
    copy.notes=track.notes.map(n=>{
      if(!active(n))return n;
      let revised=n;
      if(!n.locked&&contains(n,region)){
        const intensity=wave(n.start);
        if(kind==='velocity')revised={...n,vel:int(n.vel+(intensity*127-n.vel)*scale,1,127)};
        else {
          const shift=(rnd()*.035*intensity+clamp(swing,0,.1)*(Math.round(n.start/doc.tpb*2)%2))*scale;
          const requested=time.tick(time.sec(n.start)+shift)-n.start;
          const low=Math.min(0,Math.max(start,before.get(n.midi)??0)-n.start);
          const high=Math.max(0,Math.min(end,following.get(n.id)?.start??end)-n.end);
          const delta=n.end>end?0:int(requested,low,high);
          revised={...n,start:n.start+delta,end:n.end+delta,vel:int(n.vel+rnd()*18*intensity*scale,1,127)};
        }
      }
      before.set(n.midi,revised.end);
      return revised;
    }).sort(byStart);
  }else{
    const cc=controls[kind],type=cc!=null?'ccs':'events',ev=kind==='pressure'?'chaintouch':'bend';
    const matches=e=>active(e)&&(cc!=null?e.cc===cc:e.type===ev);
    const relevant=track[type].filter(matches);
    const initial=cc===11||cc===7?127:cc===10?64:cc!=null||ev==='chaintouch'?0:8192;
    let fallback=initial,restore=initial;
    for(const p of relevant){
      if(p.tick<=start)fallback=p.cv??p.val;
      if(p.tick<end)restore=p.cv??p.val;
    }
    const events=track[type].filter(e=>e.tick<start||e.tick>=end||!matches(e));
    const entry=(tick,v)=>cc!=null?{tick,ch,cc,cv:int(v,0,127)}:{tick,ch,type:ev,val:int(v,0,ev==='bend'?16383:127)};
    const pointsPerBeat=kind==='vibrato'?48:kind==='slide'?24:12;
    const spacing=Math.max(1,Math.floor(doc.tpb/pointsPerBeat));
    ensure((end-start)/spacing<=150000,'tooLarge');
    let last=null;
    const add=tick=>{
      const y=wave(tick);
      const target=kind==='pedal'?(y>=.5?127:0):kind==='vibrato'?
        8192+Math.sin((time.sec(tick)-time.sec(start))*Math.PI*2*clamp(frequency,1,14))*y*1800:
        cc!=null||kind==='pressure'?127*y:kind==='slide'?8192+(y-.5)*8192:16383*y;
      const value=Math.round(fallback+(target-fallback)*scale);
      if(value!==last)events.push(entry(tick,value));
      last=value;
    };
    for(let tick=start;tick<end;tick+=spacing)add(tick);
    if((end-start-1)%spacing)add(end-1);
    if(!relevant.some(e=>e.tick===end)&&last!==restore)events.push(entry(end,restore));
    copy[type]=events.sort(byTick);
    if(cc===7)copy.events=[...copy.events.filter(e=>e.type!=='cc7'),
      ...copy.ccs.filter(e=>e.cc===7).map(e=>({tick:e.tick,val:e.cv,type:'cc7'}))].sort(byTick);
  }
  return {...doc,tracks:doc.tracks.map(t=>t===track?copy:t)};
}
