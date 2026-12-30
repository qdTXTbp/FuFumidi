// Independent enhanced connection model for JMBox Neo Trail.
// Original engine © 2024 haveyouwantto (MIT, ../replica/B/vendor/LICENSE-JMBox-WebUI.txt).
// Visual concept credit: Maple-Kaede. The bundled original is left intact.
import { clamp, lower } from './timeline.js';

const rank=(i,n)=>n===1?0.5:i/(n-1);
const order=(a,b)=>a.e.pitch-b.e.pitch || a.e.track-b.e.track || a.e.index-b.e.index;

function price(a,b,future) {
  const gap=b.start-a.start, leap=Math.abs(b.e.pitch-a.e.pitch);
  if(gap<=0 || gap>2.35 || b.start-a.e.release>1.05 || leap>19)return Infinity;
  const chord=a.chord && b.chord ? 9*Math.abs(a.rank-b.rank) : 0;
  let bend=0;
  if(future?.length && future[0].start-b.start<1.1){
    // Reward a plausible continuation through the next chord. Do not link
    // every score event to every other event in a several-second window.
    const target=future[Math.round(b.rank*(future.length-1))];
    const incoming=b.e.pitch-a.e.pitch, outgoing=target.e.pitch-b.e.pitch;
    bend=Math.min(4,Math.abs(outgoing-incoming)*0.26);
  }
  return leap+0.44*Math.max(0,leap-6)+2.4*gap+chord+bend;
}

// Ordered edit alignment keeps voices from crossing, even when a chord grows
// or sheds notes. An unmatched onset remains a real, independently lit note.
function connect(prev,next,future) {
  const n=prev.length,m=next.length;
  if(!n || !m)return;
  function join(i,j){prev[i].next=next[j];next[j].prev=prev[i];}
  if(n===1 && m===1){
    // A leap in a solo line has no competing voice. Do not penalize its
    // change of direction as if it were an ambiguous chord assignment.
    const a=prev[0],b=next[0],gap=b.start-a.start;
    if(price(a,b,null)<24 || (gap>0 && gap<=0.75 && b.start-a.e.release<0.24 &&
        Math.abs(b.e.pitch-a.e.pitch)<=21))join(0,0);
    return;
  }
  if(n*m>16384){
    const count=Math.min(n,m);
    for(let k=0;k<count;k++){
      const i=Math.round(rank(k,count)*(n-1)),j=Math.round(rank(k,count)*(m-1));
      if(price(prev[i],next[j],future)<24)join(i,j);
    }
    return;
  }
  const cost=new Float32Array(m+1),choice=new Uint8Array((n+1)*(m+1));
  for(let j=0;j<=m;j++)cost[j]=12*j;
  for(let i=1;i<=n;i++){
    let diagonal=cost[0];cost[0]=12*i;
    for(let j=1;j<=m;j++){
      const pair=diagonal+price(prev[i-1],next[j-1],future);
      const skip=cost[j]+12,enter=cost[j-1]+12;
      diagonal=cost[j];
      const value=cost[j]=Math.min(pair,skip,enter);
      choice[i*(m+1)+j]=value===pair?1:value===skip?2:3;
    }
  }
  for(let i=n,j=m;i>0 && j>0;){
    const pick=choice[i*(m+1)+j];
    if(pick===1)join(--i,--j);
    else if(pick===2)i--;
    else j--;
  }
}

function thread(nodes,forward){
  const chords=[];
  for(let i=0;i<nodes.length;){
    const start=nodes[i].start,seen=new Set(),group=[];
    // Tolerate a slightly rolled chord, never absorb a same-key reattack.
    do {
      const n=nodes[i];
      if(n.start>start && seen.has(n.e.pitch))break;
      group.push(n);seen.add(n.e.pitch);i++;
    }while(i<nodes.length && nodes[i].start-start<=0.012);
    group.sort(order);
    group.forEach((n,j)=>{n.chord=group.length>1;n.rank=rank(j,group.length);});
    chords.push(group);
  }
  let prev=[];
  for(let i=0;i<chords.length;i++){
    const next=chords[i];
    connect(prev,next,forward?chords[i+1]:null);
    if(!forward){prev=next;continue;}
    // Carry the sustained outer voice through an intervening solo attack.
    // Interior unmatched notes are retired to avoid threading a chord twice.
    const first=next[0],last=next.at(-1);
    const carry=prev.filter(n=>!n.next && n.e.release>=first.start && first.start-n.start<2.35 &&
      (n.e.pitch<first.e.pitch || n.e.pitch>last.e.pitch));
    prev=carry.length?[...carry.slice(0,128),...next].sort(order):next;
  }
}

function tangent(n){
  if(!n.prev || !n.next || n.chord)return 0;
  const left=(n.x-n.prev.x)/(n.start-n.prev.start);
  const right=(n.next.x-n.x)/(n.next.start-n.start);
  return left*right>0?2*left*right/(left+right):0;
}

// Circular arcs with time as the independent ordinate. The horizontal scale is
// compressed for large leaps so the curve never loops back in score time.
// sin(tangent angle) varies linearly with y; the half-angle expression below
// avoids subtracting almost equal numbers on a near-straight segment.
function arc(dx,dy,angle) {
  const sin=Math.sin(angle),cos=Math.cos(angle);
  const k=2*(dx*cos-dy*sin)/(dx*dx+dy*dy);
  return {sin,cos,k};
}
function arcAt(a,y){
  const s=clamp(a.sin+a.k*y,-1,1);
  return y*(a.sin+s)/(a.cos+Math.sqrt(1-s*s));
}
function link(a,b,single) {
  const dt=b.start-a.start,dx=b.x-a.x;
  const l={a,b,start:a.start,end:b.start,dt,dx};
  if(Math.abs(dx)<1e-9)return l;
  // Synchronous voice pairs use a common normalized curve. Linear ordering of
  // the chord's two endpoint sets is therefore preserved everywhere in between.
  const chord=a.chord && b.chord;
  const span=chord?0.59*Math.sign(dx):clamp(dx/(dt*0.54),-0.65,0.65);
  const slope=n=>chord?0:clamp(tangent(n)*dt/dx,0,1.75)*span;
  const t0=Math.atan(slope(a)), t1=Math.atan(slope(b));
  l.span=span;
  if(single){
    l.first=arc(span,1,t0);l.split=1;
    return l;
  }
  const sx=Math.sin(t0),sy=Math.cos(t0),ex=Math.sin(t1),ey=Math.cos(t1);
  const c=1+span*span,dot=span*(sx+ex)+sy+ey;
  const d=c/(dot+Math.sqrt(dot*dot+2*(1-sx*ex-sy*ey)*c));
  const x=(span+d*(sx-ex))/2,y=(1+d*(sy-ey))/2;
  l.first=arc(x,y,t0);l.split=y;l.join=x;
  l.second=arc(span-x,1-y,2*Math.atan2(x,y)-t0);
  return l;
}

export function linkX(l,u){
  if(u<=0)return l.a.x;
  if(u>=1)return l.b.x;
  if(!l.first)return l.a.x+l.dx*u;
  const x=u<=l.split?arcAt(l.first,u):l.join+arcAt(l.second,u-l.split);
  return l.a.x+l.dx*clamp(x/l.span);
}

function position(e,timeline){
  if(e.drum){
    const side=(e.pitch===35 || e.pitch===36 || e.pitch===42 || e.pitch===46)?-1:1;
    return side*(1.025+0.034*(e.pitch%3));
  }
  return 1.78*(e.pitch-timeline.mid)/timeline.spread;
}

export function trailGraph(timeline,{link:mode='double',byVoice=true}={}){
  const nodes=[],parts=new Map(),links=[],holds=[];
  for(const e of timeline.events){
    const n={e,x:position(e,timeline),start:e.start,prev:null,next:null};
    nodes.push(n);
    if(e.drum)continue;
    const key=byVoice?e.part:e.ch;
    if(!parts.has(key))parts.set(key,[]);
    parts.get(key).push(n);
    if(e.release-e.start>0.06)holds.push(n);
  }
  // Several tracks can strike the same pitch on the same channel. Split
  // only exact unisons and move the complete node, never its marker alone.
  const unisons=new Map();
  for(let i=0;i<nodes.length;){
    const first=nodes[i].start;
    unisons.clear();
    do{
      const n=nodes[i++];
      if(!unisons.has(n.x))unisons.set(n.x,[]);
      unisons.get(n.x).push(n);
    }while(i<nodes.length && nodes[i].start===first);
    for(const group of unisons.values()){
      if(group.length<2)continue;
      const spread=Math.min(0.037,1.46/timeline.spread);
      group.forEach((n,j)=>{n.x+=spread*(rank(j,group.length)-0.5);});
    }
  }
  for(const notes of parts.values())thread(notes,mode==='forward');
  for(const n of nodes)if(n.next)links.push(link(n,n.next,mode==='single'));
  // An interval index keeps long pedal holds visible after the original key
  // leaves the frustum, without scanning the entire piece on each frame.
  const tree=new Float64Array(holds.length*4);
  function index(l,r,p){
    if(l+1===r)return tree[p]=holds[l].e.release;
    const mid=(l+r)>>>1;
    return tree[p]=Math.max(index(l,mid,p*2+1),index(mid,r,p*2+2));
  }
  if(holds.length)index(0,holds.length,0);
  function sustained(time,limit){
    const list=[];
    function visit(l,r,p){
      if(list.length>=limit || tree[p]<time-0.36 || holds[l].start>time)return;
      if(l+1===r){list.push(holds[l]);return;}
      const mid=(l+r)>>>1;
      visit(mid,r,p*2+2);visit(l,mid,p*2+1);
    }
    if(holds.length)visit(0,holds.length,0);
    return list;
  }
  return {nodes,links,sustained};
}

// Notes, hold strips, moving heads and connection samples all use this one
// perspective map. Width/height are target pixels, including portrait.
export function trailCamera(timeline,sec,w,h,opts={}){
  const focus=opts.reducedMotion?0:timeline.phraseAt(sec).x*0.17;
  const tilt=clamp((opts.tilt || opts.bTilt || 60)/60,0.75,1.25);
  const convergence=0.18/tilt, speed=0.27+(tilt-1)*0.028;
  const size=Math.min(w,h)/720;
  function project(x,t){
    const dt=t-sec,scale=1/Math.max(0.25,1+dt*convergence);
    return {x:w*(0.5+(x-focus)*0.39*scale),y:h*(0.59-speed*dt*scale),scale};
  }
  return {project,size,w,h,sec,look:0.59/(speed-0.59*convergence),back:0.455/(speed+0.455*convergence)};
}

// Keep nearby attacks first. Farther blocks and faint old traces absorb LOD.
export function visible(list,from,to,limit,field='start'){
  const a=lower(list,from,field), b=lower(list,to,field);
  if(b-a<=limit)return list.slice(a,b);
  const keep=[];
  for(let i=0;i<limit;i++){
    const begin=a+Math.floor(i*(b-a)/limit),end=a+Math.floor((i+1)*(b-a)/limit);
    let n=list[begin],v=n.e||n.b.e;
    const step=Math.max(1,Math.floor((end-begin)/8));
    for(let j=begin+1;j<end;j+=step){
      const note=list[j].e||list[j].b.e;
      if(note.v+0.25*note.accent>v.v+0.25*v.accent){n=list[j];v=note;}
    }
    keep.push(n);
  }
  return keep;
}
