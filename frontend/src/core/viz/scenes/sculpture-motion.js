// Stone staircase concept: 音跃Animato. This geometry and choreography are
// independent of the original renderer. The media timeline is always read-only.
import { clamp, lower, mix, smooth } from './timeline.js';

const STRIDE=3.45, SPACING=1.63, QUARTER=Math.PI/2;
const power=e=>e.v+.17*Number(e.accent)+.003*e.pitch+.14*Number(!e.drum);

function seats(events,byVoice) {
  const map=new Map();
  const seatKey=e=>byVoice?e.lane:e.drum?'kit':(e.program>>3)*16+e.ch;
  for(const e of events){
    const voice=seatKey(e);
    if(!map.has(voice))map.set(voice,{events:[],sum:0,drum:e.drum});
    const seat=map.get(voice);
    seat.events.push(e);seat.sum+=e.pitch;
  }
  const order=[...map.values()].sort((a,b)=>Number(a.drum)-Number(b.drum)||b.sum/b.events.length-a.sum/a.events.length);
  if(order.length<=10)return order;
  const result=Array.from({length:10},()=>({events:[],sum:0}));
  const index=new Map(order.map((seat,i)=>[seat,Math.floor(i*10/order.length)]));
  for(const e of events){
    const seat=map.get(seatKey(e));
    const out=result[index.get(seat)];out.events.push(e);out.sum+=e.pitch;
  }
  return result;
}

export function prepareSculpture(timeline,byVoice=true) {
  const ordered=seats(timeline.events,byVoice);
  return ordered.map(({events,sum},index)=>{
    const center=sum/events.length,steps=[];
    const z=(index-(ordered.length-1)*.5)*SPACING;
    const base=.51+(ordered.length-index-1)*.125;
    for(const e of events){
      let s=steps.at(-1);
      if(!s||s.tick!==e.tick){
        s={tick:e.tick,start:e.start,end:e.end,release:e.end,beat:e.beat,edge:e.offBeat,x:e.beat*STRIDE,lead:e,notes:[]};
        steps.push(s);
      }
      s.notes.push(e);
      s.end=Math.max(s.end,e.end);s.edge=Math.max(s.edge,e.offBeat);
      s.release=Math.max(s.release,e.release??e.end);
      if(power(e)>power(s.lead))s.lead=e;
    }
    for(let i=0;i<steps.length;i++){
      const s=steps[i],e=s.lead;
      const prior=i?s.x-steps[i-1].x:Infinity;
      const forward=steps[i+1]?steps[i+1].x-s.x:Infinity;
      const half=Math.min(.57,.46*prior,.46*forward);
      s.left=s.x-half;s.half=half;
      s.side=Math.min(.9,half*1.74)*(.91+.09*e.v);
      s.height=base+.48+clamp((e.pitch-center)*.046,-.4,.65)+.14*e.v+.045*Math.min(s.notes.length-1,3);
      s.finish=Math.min(s.end,steps[i+1]?.start??Infinity);
    }
    for(let i=0;i<steps.length;i++){
      const s=steps[i],next=steps[i+1];
      const gap=next?Math.min(.085,(next.x-s.x)*.088):0;
      s.right=Math.min(next?next.left-gap:Infinity,Math.max(s.x+s.half,s.edge*STRIDE-s.half));
      const dt=next?next.start-s.start:Infinity;
      // Every attack has a finite landing dwell. A rest is a real break in
      // the staircase, not an excuse for a slowly drifting unsupported cube.
      s.travel=next&&next.start-s.finish<.46&&next.beat-s.edge<.94?
        Math.min(.38,dt*.72,.17+.046*(next.x-s.x)):0;
      s.takeoff=s.travel?next.start-s.travel:s.finish;
      s.dwell=Math.min(.138,(s.takeoff-s.start)*.48);
      const r=s.side*.096;
      s.rollDistance=s.side-2*r+r*QUARTER;
      s.turns=Math.max(0,Math.floor((s.right-s.x-s.half)/s.rollDistance));
      s.launch=s.x+s.turns*s.rollDistance;
      if(s.turns) {
        s.rollStart=timeline.beatAt(s.start+s.dwell);
        s.rollEnd=timeline.beatAt(s.takeoff);
      }
      if(!s.travel)s.disappear=Math.min(s.end+.24,timeline.secondsAtBeat(s.edge+.34),next?next.start:Infinity);
    }
    const first=events[0];
    return {steps,z,index,center,name:timeline.lanes[first.lane]?.name||''};
  });
}

// The fillet follows its own circular arc. The bottom point of the rounded
// cube lies on the tread throughout a grounded turn, including at 45 degrees.
function roll(s,f) {
  const turns=f*s.turns,whole=Math.floor(turns),a=(turns-whole)*QUARTER;
  const radius=s.side*.096;
  const offset=(s.side*.5-radius)*(1-Math.cos(a)+Math.sin(a))+radius*a;
  return {x:s.x+whole*s.rollDistance+offset,angle:-a};
}

// Ease the first and last fraction of a turn. Easing an entire held note
// puts a long trill or an organ pedal many screens away from its performer.
function progress(s,time,beat) {
  if(!s.turns)return 0;
  const w=clamp(Number.isFinite(beat)&&s.rollEnd>s.rollStart?
    (beat-s.rollStart)/(s.rollEnd-s.rollStart):
    (time-s.start-s.dwell)/Math.max(.000001,s.takeoff-s.start-s.dwell));
  const edge=Math.min(.48,.62/s.turns),u=Math.min(w,1-w)/edge;
  if(u>=1)return w;
  const d=u*u*(2-u)*edge;
  return w<.5?d:1-d;
}

export function sculpturePose(steps,time,reduced=false,beat) {
  const index=lower(steps,time+1e-9)-1;
  const s=steps[index],next=steps[index+1];
  if(!s||time>=s.disappear)return null;
  const age=Math.max(0,time-s.start),dwell=s.dwell;
  const flight=s.travel&&time>s.takeoff;
  const f=flight?clamp((time-s.takeoff)/s.travel):0;
  const shrink=s.travel?1:1-smooth((time-s.finish)/Math.max(.001,s.disappear-s.finish));
  if(shrink<.003)return null;
  const env=clamp(age/Math.max(.001,dwell));
  const squash=reduced?0:(1-smooth(env*3))*(.08+.10*s.lead.v);
  const bounce=reduced?0:Math.sin(Math.PI*clamp((env-.25)/.75))*(.024+.064*s.lead.v);
  const w=progress(s,time,beat);
  const grounded=roll(s,w);
  let {x,angle}=grounded;
  let y=s.height+bounce,side=s.side;
  let mode=bounce>.001?'rebound':(w>0 && w<1 && s.turns?'rolling':'contact');
  if(reduced){x=mix(s.x,s.launch,w);angle=0;}
  if(flight){
    mode='flight';
    const delta=next.height-s.height;
    const lift=(reduced?.095:.25+.32*next.lead.v+.052*Math.min(next.x-s.launch,4))+.73*Math.abs(delta);
    // On a rising step the arc reaches the higher tread at f = delta/(4*lift).
    // Clear that height before rotating out past the corner. Reverse the
    // construction on a descent so even tightly spaced steps never clip.
    const reserve=Math.abs(delta)/(4*lift);
    const phase=clamp((f-(delta>0?reserve:0))/(1-reserve));
    const t=smooth(phase);
    x=mix(s.launch,next.x,t);
    side=mix(s.side,next.side,t);
    angle=reduced?0:-QUARTER*phase;
    y=mix(s.height,next.height,f)+4*f*(1-f)*lift;
  }
  const hx=side*shrink*(.5+.11*squash),hy=side*shrink*(.5-.5*squash),hz=hx;
  const radius=side*shrink*.096,sin=Math.abs(Math.sin(angle)),cos=Math.abs(Math.cos(angle));
  const dy=(hx-radius)*sin+(hy-radius)*cos+radius;
  const dx=(hx-radius)*cos+(hy-radius)*sin+radius;
  return {index,x,y:y+dy,hx,hy,hz,radius,dx,dy,angle,mode,squash,bottom:y,lead:s.lead};
}

function activity(steps,time) {
  const i=lower(steps,time);
  const next=steps[i],last=steps[i-1];
  const away=Math.min(next?next.start-time:Infinity,last?time-last.finish:Infinity);
  return 1-smooth((away-.42)/2.14);
}

export function sculptureCamera(tl,rows,sec,width,height,opts={}) {
  const focus=!opts.reducedMotion && opts.aFocus!==false;
  const phrase=tl.phraseAt(sec);
  const aspect=width/height, portrait=smooth((1.28-aspect)/.76);
  let occupied=0,moment=0;
  for(const row of rows) {
    const w=focus?activity(row.steps,sec):1;
    occupied+=w;moment+=w*row.z;
  }
  const mid=moment/Math.max(1,occupied);
  let span=0;
  for(const row of rows)span=Math.max(span,Math.abs(row.z-mid)*(focus?activity(row.steps,sec):1));
  const alone=focus?1-smooth((occupied-1)/3):0;
  const azimuth=.602-.21*portrait+(focus?.065*phrase.x+.048*alone:0);
  const elevation=.624+.138*portrait+(focus?.084*phrase.power-.05*alone:0);
  const a=Math.cos(azimuth),b=Math.sin(azimuth),c=Math.cos(elevation),d=Math.sin(elevation);
  const beat=tl.beatAt(sec);
  const breath=opts.aPulse && focus?.009*phrase.power*(1-Math.cos(beat*Math.PI*2)):0;
  const scale=Math.min(height/(5.31+span*1.20+Math.max(0,1-alone)*.25),
    width/(6.45+span*.96))*(1+breath);
  const x=.438+.096*portrait,y=.525+.032*alone;
  const target=1.09+.125*Math.max(0,(rows.length-1)/2-mid/SPACING);
  const camera={a,b,c,d,mid,target,scale,x,y,width,height,beat,offset:beat*STRIDE};
  camera.project=(worldX,h,z)=>{
    const dz=z-mid,dh=h-target,depth=dz*a-worldX*b;
    const px=scale/(1-(c*depth+d*dh)*.0075);
    return [x*width+px*(a*worldX+b*dz),y*height+px*(d*depth-c*dh)];
  };
  return camera;
}

// Return a bounded window into arbitrarily long scores. At subpixel density
// aggregate distant treads only; keep the live contact and both neighbours.
export function visibleSteps(row,cam,pose,lod) {
  const steps=row.steps, dx=(row.z-cam.mid)*cam.b;
  const left=cam.offset-(cam.x*cam.width/cam.scale*1.18+dx+2.6)/cam.a;
  const right=cam.offset+((1-cam.x)*cam.width/cam.scale*1.18-dx+2.6)/cam.a;
  const i0=Math.max(0,lower(steps,left,'x')-1),i1=lower(steps,right,'x');
  if(i1<=i0)return [];
  const limit=[0,42,68,98][lod];
  if(i1-i0<=limit)return steps.slice(i0,i1);
  const result=[],cell=(right-left)/(limit-5);
  let previous=-Infinity,pinned=false;
  for(let i=i0;i<i1;i++){
    const step=steps[i],key=Math.floor(step.x/cell);
    const preserve=step.lead.accent||!!pose&&Math.abs(i-pose.index)<=1;
    if(preserve||key!==previous){result.push(step);pinned=preserve;}
    else if(!pinned&&power(result.at(-1).lead)<power(step.lead))result[result.length-1]=step;
    previous=key;
  }
  return result;
}
