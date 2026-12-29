// JMBox Neo Trail enhancement. Original engine © 2024 haveyouwantto, MIT.
// Visual concept: Maple-Kaede. See ../replica/B/vendor/LICENSE-JMBox-WebUI.txt.
// This renderer consumes a read-only stageTimeline, never the playback clock.
import {clamp,mix,smooth,randomAt} from './timeline.js';
import {trailGraph,trailCamera,visible,linkX} from './trail-geometry.js';
import {TAU,tint,color,glint,glow,createSky} from './trail-light.js';

const limits={
  high:{blocks:680,links:320,holds:180,sparks:1400,steps:64},
  medium:{blocks:400,links:180,holds:96,sparks:630,steps:40},
  low:{blocks:180,links:100,holds:54,sparks:180,steps:20},
};
const value=(n,fallback=1)=>Number.isFinite(n)?clamp(n,0,2):fallback;
const exposure=e=>1/Math.sqrt(1+Math.max(0,e.density-4)*0.075);

function guide(ctx,cam,timeline) {
  const {w,h,sec,look,back,size,project}=cam;
  const rail=ctx.createLinearGradient(0,0,w,0);
  rail.addColorStop(0,'rgba(124,194,245,0)');
  rail.addColorStop(0.5,'rgba(171,219,248,0.16)');
  rail.addColorStop(1,'rgba(124,194,245,0)');
  ctx.fillStyle=rail;ctx.fillRect(0,h*0.59,w,Math.max(0.6,size));
  if(!timeline.meter)return;
  const meter=timeline.meter,first=meter.indexAt(timeline.beatAt(Math.max(0,sec-back))*timeline.tpb);
  for(let i=first;i<Math.min(first+24,meter.count);i++){
    const time=timeline.secondsAtBeat(meter.at(i).start/timeline.tpb);
    if(time>=sec+look)break;
    const a=project(-0.974,time),b=project(0.974,time);
    const alpha=0.42*smooth(1-(time-sec)/look);
    ctx.fillStyle=color('148,189,232',alpha*0.135);
    ctx.fillRect(a.x,a.y,b.x-a.x,Math.max(0.6,size));
    const s=1.8*size*a.scale;
    for(const p of [a,b])glint(ctx,p.x,p.y,2.2*s,'194,225,252',alpha);
  }
}

function hold(ctx,cam,n,fx){
  const e=n.e,pedal=cam.sec>e.end && e.release>e.end;
  const fade=1-smooth((cam.sec-e.release)/0.36);
  const life=smooth((cam.sec-n.start)/0.12);
  const bright=fade*life*exposure(e)*(pedal?0.46:1);
  if(bright<0.002)return;
  const a=cam.project(n.x,Math.max(n.start,cam.sec-cam.back)),b=cam.project(n.x,Math.min(cam.sec,e.release));
  const light=tint(e.rgb,0.22);
  const band=ctx.createLinearGradient(a.x,a.y,b.x,b.y);
  band.addColorStop(0,color(light,0.015*bright));
  band.addColorStop(1,color(light,0.26*bright));
  ctx.strokeStyle=band;ctx.lineWidth=cam.size*(0.8+e.v*1.45);
  ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.stroke();
  glow(ctx,b.x,b.y,cam.size*(13+19*e.v),light,bright*0.27*fx.glow,0.52);
}

function path(ctx,pts,offset=0,finish=false) {
  if(!finish)ctx.beginPath();
  for(let k=0;k<pts.length;k++){
    const p=pts[finish?pts.length-1-k:k];
    const x=p.x+p.nx*offset,y=p.y+p.ny*offset;
    if(!k && !finish)ctx.moveTo(x,y);
    else ctx.lineTo(x,y);
  }
  if(finish)ctx.closePath();
}

function paintLink(ctx,cam,l,fx) {
  const a=l.a.e,b=l.b.e,t=cam.sec;
  const hold=clamp((a.release-a.start)/1.5);
  const lifetime=(fx.galaxy?1.12:0.98)+0.32*hold+0.17*b.v;
  if(l.start>t || l.end<t-Math.min(cam.back,lifetime))return;
  const begin=Math.max(l.start,t-lifetime,t-cam.back),end=Math.min(l.end,t);
  if(end-begin<1e-7)return;
  const u0=(begin-l.start)/l.dt,u1=(end-l.start)/l.dt;
  const s=cam.size,density=Math.min(exposure(a),exposure(b)),energy=0.4+0.6*Math.max(a.v,b.v);
  const span=cam.w*Math.abs(l.dx)*0.4/s;
  const steps=Math.ceil(clamp((u1-u0)*(10+Math.sqrt(span)*2.3),3,fx.limit.steps));
  const pts=[];
  for(let j=0;j<=steps;j++){
    const u=mix(u0,u1,j/steps),at=mix(begin,end,j/steps);
    const p=cam.project(linkX(l,u),at),age=t-at;
    const width=0.7+mix(a.v,b.v,u)*0.62;
    const taper=Math.sqrt(clamp(1-age/lifetime));
    const twist=fx.aurora?0.82+0.18*Math.sin(at*7+a.part):1;
    p.r=s*width*twist*taper*(0.6+0.4*density)*Math.min(1.35,p.scale);
    pts.push(p);
  }
  for(let i=0;i<pts.length;i++){
    const p=pts[i],left=pts[Math.max(0,i-1)],right=pts[Math.min(i+1,steps)];
    const dx=right.x-left.x,dy=right.y-left.y,norm=p.r/Math.max(0.0001,Math.hypot(dx,dy));
    p.nx=-dy*norm;p.ny=dx*norm;
  }
  const from=pts[0],head=pts.at(-1);
  const opacity=Math.sqrt(density)*(0.78+0.22*energy)*smooth(1-(t-end)/lifetime);
  const startRGB=a.rgb.map((c,k)=>mix(c,b.rgb[k],u0));
  const endRGB=a.rgb.map((c,k)=>mix(c,b.rgb[k],u1));
  const c0=tint(startRGB,0.05),c1=tint(endRGB,0.1);
  const fade=ctx.createLinearGradient(from.x,from.y,head.x,head.y);
  fade.addColorStop(0,color(c0,opacity*(0.03+0.85*smooth(1-(t-begin)/lifetime))));
  fade.addColorStop(1,color(c1,opacity));
  const base=ctx.globalAlpha;
  const radius=0.55*head.r+0.45*from.r;
  if(fx.glow>0 && radius>0){
    path(ctx,pts);
    ctx.strokeStyle=fade;
    if(!fx.low){
      ctx.globalAlpha=base*0.046*fx.glow;ctx.lineWidth=radius*35;ctx.stroke();
      ctx.globalAlpha=base*0.082*fx.glow;ctx.lineWidth=radius*17;ctx.stroke();
    }
    ctx.globalAlpha=base*0.16*fx.glow;ctx.lineWidth=radius*7;ctx.stroke();
  }
  if(fx.aurora){
    ctx.fillStyle=fade;
    ctx.globalAlpha=0.19*base;path(ctx,pts,8);path(ctx,pts,-5.7,true);ctx.fill();
    ctx.globalAlpha=0.61*base;path(ctx,pts,4.6);path(ctx,pts,-2.6,true);ctx.fill();
    ctx.strokeStyle=fade;ctx.globalAlpha=0.9*base;
    ctx.lineWidth=Math.max(s*0.5,radius*0.96);path(ctx,pts,6.6);ctx.stroke();
    ctx.globalAlpha=0.4*base;path(ctx,pts,-4.6);ctx.stroke();
  }else if(fx.crystal){
    ctx.fillStyle=fade;ctx.globalAlpha=0.42*base;
    path(ctx,pts,3.1);path(ctx,pts,-3.1,true);ctx.fill();
    ctx.globalAlpha=base;ctx.strokeStyle=fade;ctx.lineWidth=s*0.88;ctx.stroke();
    if(!fx.low){
      for(let i=0;i<steps;i+=4){
        const p=pts[i],q=pts[Math.min(i+4,steps)];
        ctx.fillStyle=color('218,246,255',opacity*(0.04+0.16*randomAt(b.seed,i)));
        ctx.beginPath();ctx.moveTo(p.x+3*p.nx,p.y+3*p.ny);
        ctx.lineTo(p.x-3*p.nx,p.y-3*p.ny);ctx.lineTo(q.x-3*q.nx,q.y-3*q.ny);ctx.fill();
      }
    }
  }
  ctx.globalAlpha=base;
  ctx.fillStyle=fade;path(ctx,pts,1.45);path(ctx,pts,-1.45,true);ctx.fill();
  const core=ctx.createLinearGradient(from.x,from.y,head.x,head.y);
  core.addColorStop(0,color(tint(startRGB,0.63),opacity*smooth(1-(t-begin)/lifetime)*0.7));
  core.addColorStop(1,color(tint(endRGB,0.85),opacity));
  ctx.fillStyle=core;path(ctx,pts,0.84);path(ctx,pts,-0.84,true);ctx.fill();

  if(fx.galaxy && fx.budget>0){
    const count=Math.min(fx.budget,Math.ceil(fx.particles*density*(12+Math.sqrt(span)*1.3)));
    for(let i=0;i<count;i++){
      const u=randomAt(b.seed,90+i);
      if(u<u0 || u>u1)continue;
      const q=cam.project(linkX(l,u),l.start+l.dt*u);
      const age=clamp((t-l.start-l.dt*u)/lifetime);
      const drift=s*(2+age*30);
      const x=q.x+drift*(randomAt(a.seed,80+i)-0.5),y=q.y+drift*(randomAt(b.seed,120+i)-0.5);
      const alpha=(1-age)*opacity*(0.22+randomAt(b.seed,150+i)*0.78);
      if(i%10===0)glint(ctx,x,y,3.7*s,'236,247,255',alpha);
      else{ctx.fillStyle=color(c1,alpha);ctx.fillRect(x,y,s*1.5,s*1.5);}
      fx.budget--;
    }
  }
  if(t<l.end){
    const light=tint(endRGB,0.13);
    glow(ctx,head.x,head.y,(24+23*energy)*s,light,0.68*opacity*fx.glow);
    glow(ctx,head.x,head.y,13*s,'255,251,248',0.86*opacity*fx.glow);
    glow(ctx,head.x,head.y,49*s,light,0.37*opacity*fx.glow,0.068);
    ctx.fillStyle=color('255,254,251',opacity);
    ctx.beginPath();ctx.arc(head.x,head.y,(1.6+energy*1.3)*s,0,TAU);ctx.fill();
    if(fx.galaxy)glint(ctx,head.x,head.y,11*s,'255,254,251',opacity,0.66);
  }
}

function jewel(ctx,p,r,e,alpha,fx,armed){
  const x=p.x,y=p.y,facet=tint(e.rgb,0.48),bright=tint(e.rgb,0.88),body=tint(e.rgb,0.1);
  const shade=tint(e.rgb.map(c=>c*0.4));
  if(armed>0.01 || !fx.low){
    glow(ctx,x,y,r*(3.8+armed*2.6),body,alpha*(0.27+armed*0.4)*fx.glow);
  }
  if(fx.crystal){
    ctx.beginPath();ctx.moveTo(x,y-r*1.34);ctx.lineTo(x+r,y);
    ctx.lineTo(x,y+r*1.34);ctx.lineTo(x-r,y);ctx.closePath();
    ctx.fillStyle=color(body,alpha);ctx.fill();
    ctx.strokeStyle=color(bright,alpha*0.87);ctx.lineWidth=r*0.11;ctx.stroke();
    ctx.beginPath();ctx.moveTo(x-r,y);ctx.lineTo(x,y-r*1.34);ctx.lineTo(x+r*0.3,y+r*0.1);ctx.closePath();
    ctx.fillStyle=color(bright,alpha*0.76);ctx.fill();
    ctx.beginPath();ctx.moveTo(x-r,y);ctx.lineTo(x,y+r*1.34);ctx.lineTo(x+r*0.3,y+r*0.1);ctx.closePath();
    ctx.fillStyle=color(shade,alpha*0.67);ctx.fill();
  }else{
    const cut=r*0.2,top=y-r,front=y+r*0.52;
    const glass=ctx.createLinearGradient(x-r,top,x+r,front);
    glass.addColorStop(0,color(bright,alpha));
    glass.addColorStop(0.22,color(facet,alpha));
    glass.addColorStop(0.62,color(body,alpha));
    glass.addColorStop(1,color(facet,alpha));
    ctx.beginPath();ctx.moveTo(x-r+cut,top);ctx.lineTo(x+r-cut,top);
    ctx.lineTo(x+r,top+cut);ctx.lineTo(x+r,front);ctx.lineTo(x-r,front);
    ctx.lineTo(x-r,top+cut);ctx.closePath();ctx.fillStyle=glass;ctx.fill();
    ctx.fillStyle=color(shade,alpha);ctx.fillRect(x-r,front,r*2,r*0.51);
    ctx.fillStyle=color(facet,alpha*0.52);ctx.fillRect(x-r,y+r*0.94,r*2,r*0.08);
    ctx.fillStyle=color('245,250,255',0.58*alpha);ctx.fillRect(x-r,front-r*0.15,2*r,r*0.15);
    ctx.fillStyle=color(bright,alpha*0.75);ctx.fillRect(x-r,top+cut,r*0.105,front-top-cut);
  }
  if(armed>0){
    glow(ctx,x,y,r*2.3,bright,alpha*armed*fx.glow);
    if(fx.galaxy || e.accent)glint(ctx,x,y,r*(0.7+armed*1.08),bright,alpha*armed*0.77,0.73);
  }
}

function attack(ctx,cam,n,p,age,fx){
  const e=n.e,energy=0.32+0.68*e.v,alive=1-smooth(age/0.52);
  const density=exposure(e),fade=alive*density;
  const size=cam.size*Math.min(1.3,p.scale);
  const light=tint(e.rgb,0.18);
  if(age<0.22){
    glow(ctx,p.x,p.y,size*(18+42*energy),light,(1-age/0.22)*fade*fx.glow*0.92);
    glow(ctx,p.x,p.y,size*(4+18*energy),'250,250,255',(1-age/0.22)*fade*fx.glow*0.86);
  }
  if(fx.reduced || fade<=0.002)return;
  const strong=e.accent || e.drum || e.v>0.78;
  if(strong && age<0.37){
    const radius=(5+(1-(1-age/0.37)**2)*energy*(e.drum?44:28))*size;
    ctx.strokeStyle=color(light,fade*(1-age/0.37)*0.79);
    ctx.lineWidth=size*(e.drum?1.36:0.95);
    ctx.beginPath();
    if(fx.crystal){
      ctx.moveTo(p.x-radius,p.y);ctx.lineTo(p.x,p.y-0.6*radius);ctx.lineTo(p.x+radius,p.y);
      ctx.lineTo(p.x,p.y+radius*0.6);ctx.closePath();
    }else ctx.ellipse(p.x,p.y,radius,radius*(e.drum?0.78:0.48),0,0,TAU);
    ctx.stroke();
  }
  const count=Math.min(fx.budget,Math.round(fx.particles*density*energy*(strong?26:14)));
  for(let i=0;i<count;i++){
    const th=randomAt(e.seed,i*5)*TAU,v=randomAt(e.seed,i*5+1);
    const speed=(45+180*v)*size*energy;
    const x=p.x+Math.cos(th)*speed*age;
    const y=p.y+(Math.sin(th)*0.65-0.64)*speed*age+age*age*size*120;
    const r=size*(0.48+1.12*randomAt(e.seed,i*5+2));
    const alpha=Math.sqrt(fade)*(0.39+v*0.61);
    if(i%9===0 && !fx.low)glint(ctx,x,y,r*2.6,'233,251,255',alpha);
    else{
      ctx.fillStyle=color(i%6===0?'235,252,255':light,alpha);
      if(fx.crystal)ctx.fillRect(x,y,r*0.9,r*2.6);
      else{ctx.beginPath();ctx.arc(x,y,r,0,TAU);ctx.fill();}
    }
  }
  fx.budget-=count;
}

function drawNotes(ctx,cam,graph,fx){
  const {sec,project,size,look,w,h}=cam;
  const list=visible(graph.nodes,sec-0.53,sec+look,fx.limit.blocks);
  for(let i=list.length-1;i>=0;i--){
    const n=list[i],e=n.e,age=sec-n.start,p=project(n.x,n.start);
    if(p.x<-80*size || p.x>w+80*size || p.y<-25*size || p.y>h+80*size)continue;
    const density=exposure(e);
    if(age<=0.105){
      const armed=smooth(1+age/0.32);
      const fog=clamp(1+age/look);
      const alpha=(0.48+0.52*fog)*Math.sqrt(density)*(1-smooth(age/0.105))*smooth(fog*3.2);
      const r=size*p.scale*(e.drum?10:6.4+e.v*3.2)*(0.65+0.35*density)*(1+0.14*armed);
      jewel(ctx,p,r,e,alpha,fx,armed);
    }
    if(age>=0)attack(ctx,cam,n,p,age,fx);
  }
}

export function createTrail(){
  const sky=createSky();
  let source=null,graph=null,mode='',disposed=false;
  function dispose(){disposed=true;source=null;graph=null;sky.dispose();}
  function draw(ctx,timeline,sec,width,height,opts={}){
    if(disposed || !ctx || !timeline?.events || ![sec,width,height].every(Number.isFinite) || width<1 || height<1)return;
    const link=['single','double','forward'].includes(opts.link)?opts.link:'double';
    const key=link+'/'+(opts.byVoice!==false);
    if(source!==timeline || !graph || key!==mode){
      graph=trailGraph(timeline,{link,byVoice:opts.byVoice!==false});source=timeline;mode=key;
    }
    const quality=['high','medium','low'].includes(opts.quality)?opts.quality:'high';
    const style=['aurora','galaxy','crystal'].includes(opts.style)?opts.style:'aurora';
    const reduced=!!opts.reducedMotion,limit=limits[quality];
    const fx={aurora:style==='aurora',galaxy:style==='galaxy',crystal:style==='crystal',
      low:quality==='low',reduced,limit,glow:value(opts.glow)*(reduced?0.58:1),
      particles:reduced?0:value(opts.particles),budget:limit.sparks};
    const cam=trailCamera(timeline,sec,width,height,opts);
    ctx.save();
    try{
      ctx.globalAlpha=1;ctx.globalCompositeOperation='source-over';
      ctx.lineCap='round';ctx.lineJoin='round';ctx.setLineDash?.([]);
      if(!opts.background)sky.draw(ctx,width,height,style,quality,fx.particles>0);
      if(opts.showBarLines!==false)guide(ctx,cam,timeline);
      for(const n of graph.sustained(sec,limit.holds))hold(ctx,cam,n,fx);
      for(const l of visible(graph.links,sec-cam.back-2.35,sec,limit.links))paintLink(ctx,cam,l,fx);
      drawNotes(ctx,cam,graph,fx);
    }finally{ctx.restore();}
  }
  return Object.freeze({draw,dispose});
}
