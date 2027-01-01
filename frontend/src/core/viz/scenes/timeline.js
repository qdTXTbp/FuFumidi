// The stage owns its event records. No normalization, exposure, pedal or voice
// assignment below may mutate the song that the synthesizer is playing.
import { measureMap } from '../../measure_map.js';
import { pedalRelease, vizTrackColor } from '../../viz.js';
import { noteColorOf } from '../state/colors.js';

export const clamp=(n,a=0,b=1)=>Math.max(a,Math.min(b,n));
export const mix=(a,b,u)=>a+(b-a)*u;
export const smooth=u=>(u=clamp(u),u*u*(3-2*u));
export function randomAt(id, salt=0) {
  let n=Math.imul(id|0,0x45d9f3b)^Math.imul(salt+1,0x27d4eb2d);
  n=Math.imul(n^(n>>>16),0x7feb352d);
  n=Math.imul(n^(n>>>15),0x846ca68b);
  return ((n^(n>>>16))>>>0)/4294967296;
}
export function lower(list,t,field='start') {
  let a=0,b=list.length;
  while(a<b){const m=(a+b)>>>1;if(list[m][field]<t)a=m+1;else b=m;}
  return a;
}
export function rgb(hex){
  const n=parseInt(hex.slice(1),16);
  return [(n>>>16)/255, ((n>>>8)&255)/255, (n&255)/255];
}
// Native colours of A / Neo Trail. Neo Trail © 2024 haveyouwantto (MIT).
// See ../replica/B/vendor/LICENSE-JMBox-WebUI.txt. Never patch the upstream files.
const classic=['#c67d64','#ba6194','#bc946f','#d2af66','#bc6e9e','#75a286','#78a5aa','#a282aa','#93a27d','#dfb561'];
const trail=['#ff4d6d','#ffb703','#3ddc97','#4cc9f0','#b388ff','#ff7b00','#00f5d4','#f72585',
  '#a3e635','#f1f5ff','#60a5fa','#fb7185','#facc15','#34d399','#c084fc','#f97316'];
const court=['#41d6ef','#ed9999','#937ef1','#ffb84e','#55d9a3','#6799ea'];
export function stageColors(song, fx={}, palette='follow', scene='classic'){
  const tracks=song.tracks.map((_,i)=>vizTrackColor(song,i));
  const mode=palette==='follow'?(fx?.colorMode||fx?.colorBy||'track'):palette;
  const cache=new Map();
  const cfg={...fx,colorMode:mode};
  return (index,pitch,vel,channel=0,lane=0)=>{
    if(mode==='original') return scene==='trail'?trail[channel&15]:scene==='court'?court[lane%court.length]:classic[lane%classic.length];
    const k=mode==='vel'?vel:['hand','handPitch','pitch'].includes(mode)?pitch:index;
    if(!cache.has(k)) cache.set(k,noteColorOf(cfg,{color:tracks[index],pitch,vel,trackIndex:index}));
    return cache.get(k);
  };
}

function lanesFor(parts, byTrack, max){
  const groups=new Map();
  for(const p of parts.values()){
    // Preserve the source identity for pairing even when two players share a desk.
    const key=p.drum?'kit':byTrack?p.key:'gm'+(p.program>>3)+':'+p.ch;
    if(!groups.has(key))groups.set(key,{parts:[],pitch:0,count:0,drum:p.drum});
    const g=groups.get(key);
    g.parts.push(p);g.pitch+=p.pitch;g.count+=p.count;
  }
  const groupsByHeight=[...groups.values()].sort((a,b)=>
    Number(a.drum)-Number(b.drum)||b.pitch/b.count-a.pitch/a.count);
  const lanes=Array.from({length:Math.min(max,groups.size)},(_,i)=>({index:i,events:[],name:'',sum:0}));
  groupsByHeight.forEach((g,i)=>{
    const slot=lanes[Math.floor(i*lanes.length/groups.size)];
    for(const p of g.parts){p.lane=slot.index;slot.name ||= p.name;}
  });
  return lanes;
}

export function stageTimeline(song, scene, opts={}){
  const tpb=Math.max(1,song.tpb||480);
  const seconds=typeof song.baseSec==='function'?t=>song.baseSec(t):t=>t/(2*tpb);
  const tick=typeof song.secToTick==='function'?s=>song.secToTick(s):s=>2*tpb*s;
  const meter=measureMap(song), colors=stageColors(song,opts.fx,opts.stageColor||'track',scene);
  // Light-trail controls must not alter a stone scene when it is rebuilt
  // on resize, after a tab change, or by the video exporter.
  const release=scene==='trail' && opts.bSustain===false?null:pedalRelease(song);
  const events=[], parts=new Map((song.profiles||[]).map(p=>[p.key,{...p}]));
  let lo=128,hi=-1,duration=Number(song.totalSec)||0;
  for(let i=0;i<song.tracks.length;i++){
    const tr=song.tracks[i];
    if(!tr)continue;
    for(let j=0;j<(tr.notes?.length||0);j++){
      const n=tr.notes[j]; if(!n)continue;
      const from=Number(n.start),to=Number(n.end),pitch=Number(n.midi);
      if(!(from>=0&&to>from&&Number.isFinite(to)&&Number.isInteger(pitch)&&pitch>=0&&pitch<128))continue;
      const ch=(n.ch??tr.ch??0)&15, vel=Math.round(clamp(Number(n.vel??100),0,127));
      if(!vel)continue;
      const drum=ch===9||n.isDrum===true||(tr.isDrum&&n.ch==null);
      const key=i*16+ch;
      let p=parts.get(key);
      if(!p){
        p={key,ch,drum:!!drum,program:tr.program||0,name:tr.name||'',pitch:0,count:0};
        parts.set(key,p);
      }
      const start=seconds(from), end=seconds(to);
      if(!(Number.isFinite(start)&&Number.isFinite(end)&&end>start))continue;
      const lift=release&&!drum?seconds(release(n,tr)):end;
      const bar=meter.at(meter.indexAt(from));
      const accent=Math.abs(from-bar.start)<1e-5;
      const original=n.sourceIndex??j;
      const event={id:i+':'+ch+':'+original,seed:Math.imul(i+1,65537)^Math.imul(ch+1,257)^original,
        track:i,index:original,ch,part:key,pitch,vel,v:vel/127,drum:!!drum,start,end,release:lift,
        tick:from,beat:from/tpb,offBeat:to/tpb,bar:bar.index,accent,
        denominator:bar.den,program:p.program,carried:!!n.carried};
      events.push(event);if(!song.profiles){p.count++;p.pitch+=pitch;}
      duration=Math.max(duration,end);
      if(!drum){lo=Math.min(pitch,lo);hi=Math.max(pitch,hi);}
    }
  }
  events.sort((a,b)=>a.start-b.start||a.track-b.track||a.pitch-b.pitch||a.index-b.index);
  const lanes=lanesFor(parts,scene==='trail'||opts.aVoices!==false,scene==='court'?6:10);
  const nextOnset=new Map();
  const cache=new Map();
  for(let i=events.length-1;i>=0;i--){
    const e=events[i], k=e.part*128+e.pitch;
    // An independent voice on a second track is not a retrigger, even on one channel.
    const next=nextOnset.get(k);
    if(next!=null&&next>e.start)e.release=Math.max(e.end,Math.min(next,e.release));
    nextOnset.set(k,e.start);
    const lane=parts.get(e.part).lane;
    e.lane=lane;
    e.color=colors(e.track,e.pitch,e.vel,e.ch,lane);
    if(!cache.has(e.color))cache.set(e.color,rgb(e.color));
    e.rgb=cache.get(e.color);
  }
  let left=0,right=0;
  for(const e of events){
    const lane=lanes[e.lane];lane.events.push(e);lane.sum+=e.pitch;
    while(left<events.length&&events[left].start<e.start-.1)left++;
    while(right<events.length&&events[right].start<=e.start+.1)right++;
    e.density=scene==='trail' && opts.bBalance===false?1:right-left;
  }
  for(const lane of lanes)lane.center=lane.sum/Math.max(1,lane.events.length);
  if(song.profiles) {
    for(const p of parts.values())if(!p.drum){lo=Math.min(lo,p.lo);hi=Math.max(hi,p.hi);}
    const counts=lanes.map(()=>0);
    for(const lane of lanes)lane.sum=0;
    for(const p of parts.values()){lanes[p.lane].sum+=p.pitch;counts[p.lane]+=p.count;}
    for(const lane of lanes)lane.center=lane.sum/Math.max(1,counts[lane.index]);
  }
  if(hi<lo){lo=36;hi=84;}
  // Pad a narrow register without trapping a single pitch at the left edge.
  const mid=(lo+hi)*.5, spread=Math.max(22,hi-lo);
  const phrases=phraseIndex(events,lanes.length,mid,spread);
  return {events,lanes,duration,tpb,mid,spread,meter,
    secondsAtBeat:b=>seconds(b*tpb),beatAt:s=>tick(s)/tpb,
    phraseAt:(t)=>phraseAt(phrases,t),phrases};
}

// One target per bar with a neighbour-weighted centre. Evaluation has no frame
// history, so offline random access and a running camera have identical poses.
function phraseIndex(events,count,mid,spread){
  const list=[];
  for(const e of events){
    let a=list[list.length-1];
    if(!a||a.bar!==e.bar){
      a={start:e.start,bar:e.bar,weight:0,lanes:new Set(),x:0,y:0,power:0};
      list.push(a);
    }
    const weight=(e.drum?.18:1)*(.35+e.v*e.v);
    a.x+=weight*(e.pitch-mid)/spread;
    a.y+=weight*(e.lane-(count-1)*.5);
    a.weight+=weight;
    a.lanes.add(e.lane);
    a.power=Math.max(a.power,e.v);
  }
  const bounded=list.map(a=>({start:a.start,x:clamp(a.x/a.weight,-.5,.5),
    y:a.y/a.weight,solo:1-clamp((a.lanes.size-1)*.52),power:a.power}));
  return bounded.map((a,i)=>{
    const p=bounded[i-1]||a,n=bounded[i+1]||a;
    const avg=k=>a[k]*.6+.2*(p[k]+n[k]);
    return {start:a.start,x:avg('x'),y:avg('y'),solo:avg('solo'),power:avg('power')};
  });
}
function phraseAt(list,time){
  const i=lower(list,time);
  if(!list.length)return {x:0,y:0,solo:0,power:0};
  if(!i||i===list.length)return list[i?i-1:0];
  const a=list[i-1], b=list[i];
  const f=smooth((time-a.start)/(b.start-a.start));
  return {x:mix(a.x,b.x,f),y:mix(a.y,b.y,f),solo:mix(a.solo,b.solo,f),power:mix(a.power,b.power,f)};
}
