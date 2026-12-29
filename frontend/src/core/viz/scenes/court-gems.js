import { clamp, randomAt, smooth, mix, lower } from './timeline.js';
import { tau, shade, linear, halo, oval, polygon, line } from './court-palette.js';

export function performers(tl){
  // Merge only genuine chord attacks. Close but distinct onsets still have
  // their own landing and release, independently of the display's detail level.
  return tl.lanes.map(lane=>{
    const steps=[];
    for(const e of lane.events){
      const s=steps.at(-1);
      if(s&&s.beat===e.beat){
        s.pitch+=e.pitch;s.count++;
        s.stop=Math.max(s.stop,e.offBeat);s.release=Math.max(s.release,e.release);
        if(e.v>s.v){s.v=e.v;s.color=e.color;}
        if(s.colors.length<5&&!s.colors.includes(e.color))s.colors.push(e.color);
      } else {
        steps.push({beat:e.beat,start:e.start,stop:e.offBeat,release:e.release,seed:e.seed,
          pitch:e.pitch,v:e.v,color:e.color,colors:[e.color],count:1,accent:e.accent});
      }
    }
    let last=0;
    for(let i=0;i<steps.length;i++){
      const s=steps[i];
      s.alt=clamp((s.pitch/s.count-lane.center)/16,-1,1);
      s.duration=Math.min((steps[i+1]?.beat??Infinity)-s.beat,Math.max(.325,s.stop-s.beat+.16));
      last=Math.max(last,s.release);
      s.busyUntil=last;
    }
    return {steps,index:lane.index,name:lane.name};
  });
}
export function visibility(steps,t){
  const i=lower(steps,t);
  const last=steps[i-1]?.busyUntil??-Infinity, next=steps[i]?.start??Infinity;
  return 1-smooth((Math.min(t-last,next-t)-.43)/1.45);
}
export function placement(s,b,px,unit) {
  const width=s.duration*px;
  const gap=Math.min(width*.13,unit*.083), pad=Math.min((width-gap)*.5,unit*.55);
  const left=(s.beat-b)*px-pad, right=left+width-gap;
  return {left,right,x:clamp(0,left+pad,right-pad),top:unit*(.44+s.alt*.31)};
}

export function pose(steps,sec,b,px,unit,reduced) {
  const i=lower(steps,sec+1e-9)-1;
  const prev=steps[i], next=steps[i+1];
  if(!prev&&!next)return null;
  const gap=next&&prev?next.beat-prev.beat:Infinity;
  const jump=Math.min(.54,gap*.79), remaining=(next?.beat??Infinity)-b;
  const along=prev?Math.max(0,b-prev.stop):Infinity;
  const connected=prev&&next&&next.beat-prev.stop<jump+.28;
  const fly=!reduced&&next&&remaining<jump&&(connected||along>.28);
  if(!fly&&along>.28)return null;
  const u=fly?clamp(1-remaining/jump):0;
  const s=fly&&!connected?next:prev;
  const pos=placement(s,b,px,unit);
  const e=fly?placement(next,b,px,unit):pos;
  const power=fly?mix(s.v,next.v,u):s.v;
  const arc=fly?(connected?4*u*(1-u):1-u*u):0;
  const lift=unit*arc*(.66+.54*power)*clamp(jump/.46);
  const contact=prev?clamp(1-(sec-prev.start)/.24)*prev.v:0;
  // Once airborne, interpolate from the take-off position to the landing
  // axis. Following the moving tread here would pull the front voice across
  // the next musician and hide a simultaneous attack in a denser section.
  const takeoff=fly&&connected?placement(s,next.beat-jump,px,unit).x:.34*unit;
  const x=fly?mix(takeoff,0,smooth(u)):pos.x;
  return {s,next,x,y:mix(pos.top,e.top,smooth(u)),lift,
    angle:u*Math.PI*.5,power,contact,
    color:fly?shade(s.color,next.color,smooth(u)):s.color,
    alpha:fly?(connected?1:smooth(3*u)):1-smooth(along/.28)};
}

// Faceted crystal faces are drawn separately in camera space. The central
// facets reflect the sky, the lower cut reflects the warm deck in reverse.
function facet(c,quad,col,p,tone,lod){
  const [a,b,d,e]=quad;
  const pt=(s,t)=>[mix(mix(a[0],b[0],s),mix(e[0],d[0],s),t),mix(mix(a[1],b[1],s),mix(e[1],d[1],s),t)];
  const edge=.088;
  const shell=[pt(edge,0),pt(1-edge,0),pt(1,edge),pt(1,1-edge),pt(1-edge,1),pt(edge,1),pt(0,1-edge),pt(0,edge)];
  const dark=shade(col,p.night,tone===0?.61:.48), bright=shade(col,p.rim,tone===2?.79:.52);
  const g=linear(c,a[0],a[1],d[0],d[1],p.rim,bright,dark,col,p.rim);
  polygon(c,g,...shell);
  const glass=linear(c,a[0],a[1],e[0],e[1],tone===2?bright:col,dark,shade(col,p.air,.23),col);
  const i=pt(.115,.115), j=pt(.885,.115), k=pt(.885,.885), l=pt(.115,.885);
  polygon(c,glass,i,j,k,l);
  if(lod>1){
    const f=pt(.59,.47);
    polygon(c,bright+'83',i,j,f);
    polygon(c,dark+'7e',i,f,l);
    polygon(c,col+'ba',j,k,f);
    polygon(c,p.rim+'88',l,pt(.45,.61),k,pt(.48,.78));
    polygon(c,p.rim+'60',pt(.12,.2),pt(.48,.12),pt(.14,.83));
    line(c,p.rim+'a4',.8,i,j,k);
  }
  line(c,p.rim,.95,shell[7],shell[0],shell[1]);
}

function crystal(c,proj,x,y,z,size,angle,compress,col,p,lod) {
  const cs=Math.cos(angle), sn=Math.sin(angle);
  const r=size*.5;
  // Compute the actual support vertex of the rotated box. Compression is
  // relative to that vertex, so the gem cannot tunnel through a stair.
  const base=r*(Math.abs(cs)+Math.abs(sn));
  const pt=(a,b,d)=>proj(x+r*(a*cs+b*sn),y+(base+r*(b*cs-a*sn))*compress,z+r*d);
  const ax=(proj.eye[0]-x)*cs-(proj.eye[1]-y)*sn;
  const ay=(proj.eye[0]-x)*sn+(proj.eye[1]-y)*cs;
  const sx=ax>0?1:-1, sy=ay>0?1:-1;
  facet(c,[pt(sx,1,-1),pt(sx,1,1),pt(sx,-1,1),pt(sx,-1,-1)],col,p,0,lod);
  facet(c,[pt(-1,sy,-1),pt(1,sy,-1),pt(1,sy,1),pt(-1,sy,1)],col,p,2,lod);
  facet(c,[pt(-1,1,1),pt(1,1,1),pt(1,-1,1),pt(-1,-1,1)],col,p,1,lod);
  const glint=pt(-1,sy,1);
  if(lod>1){
    const w=size*.18;
    const [u,v]=glint;
    polygon(c,'#fffdf2',[u-w,v],[u-.85,v-1],[u,v-w*1.33],[u+.85,v-1],[u+w,v],[u+1,v+1],[u,v+w],[u-.8,v+1]);
  }
}
export function actor(c,proj,a,z,unit,p,sec,fx) {
  if(!a||a.alpha<=0)return;
  const {lod,glow,particles,reduced}=fx;
  const size=unit*(.87+.24*a.power);
  const [x,y]=proj(a.x,a.y,z), [u,v]=proj(a.x,a.y+a.lift+size*.5,z);
  const width=Math.abs(proj(a.x+size,a.y,z)[0]-x);
  const rising=clamp(a.lift/unit);
  c.save();c.globalAlpha*=a.alpha;
  // Directional cast shadow is distinct from the short-range contact shadow.
  oval(c,x+width*(.39+rising*.35),y+width*.086,width*.7,width*.18,p.night+'52');
  if(rising<.48)oval(c,x,y,width*.64,width*.24,p.night+'80');
  if(glow>0){
    c.save();c.globalAlpha*=Math.min(1,glow*.66);
    halo(c,u,v,width*(1.22+.31*glow),a.color+'bc',a.color+'00');
    if(!reduced&&a.contact>0){
      const r=width*(.83+.52*(1-a.contact));
      c.beginPath();c.ellipse(x,y,r,r*.35,-.12,0,tau);
      c.lineWidth=width*.047*a.contact;c.strokeStyle=p.rim;c.stroke();
    }
    c.restore();
  }
  const compress=reduced?1:1-a.contact*.18;
  crystal(c,proj,a.x,a.y+a.lift,z,size,a.angle,compress,a.color,p,lod);
  if(!reduced&&particles>0&&a.contact>0&&lod>1){
    c.save();
    const dt=clamp((sec-a.s.start)/.24);
    c.globalAlpha*=1-dt;
    for(let i=0;i<Math.round(particles*a.s.v*lod*5);i++){
      const r=randomAt(a.s.seed,i);
      const xx=x+(r-.5)*3.2*width*Math.sqrt(dt);
      const yy=y-.22*width-width*dt*(1.7+randomAt(a.s.seed,i+41)*1.6-dt*.98);
      oval(c,xx,yy,width*.022,width*.041,i%3?a.color:p.rim);
    }
    c.restore();
  }
  c.restore();
}
