import {STAGE_MATERIALS} from '../palette.js';
import {clamp} from './score.js';
import {oval,glow,mix,gradient as ramp,spark} from './concert-ink.js';
function stroke(c,xy,tint,weight=1,fill=null){
  c.beginPath();
  for(let i=0;i<xy.length;i+=2)c.lineTo(xy[i],xy[i+1]);
  if(fill){c.closePath();c.fillStyle=fill;c.fill();}
  if(tint){c.strokeStyle=tint;c.lineWidth=weight;c.stroke();}
}
function pill(c,x,y,w,h,r,fill,tint,lw=1){
  c.beginPath();c.roundRect(x,y,w,h,Math.max(0,r));c.fillStyle=fill;c.fill();
  if(tint){c.lineWidth=lw;c.strokeStyle=tint;c.stroke();}
}
function ribbon(c,g,k,a,b,scale,shade,line,lw=1){
  const l=g.breadth(a)*.5*scale,r=g.breadth(b)*.5*scale;
  const x=g.x(k,a),y=g.y(k,a),u=g.x(k,b),v=g.y(k,b);
  stroke(c,[x-l,y,x+l,y,u+r,v,u-r,v,x-l,y],line,lw,shade);
}
export function showInk(theme,feel){
  const id=feel.production,m=STAGE_MATERIALS[id];
  const lanes=theme.keys.map(({color},i)=>{
    if(feel.contrast)return i<3?m.snow:m.trim;
    const accent=i<3?m.left:m.right;
    // Keep the selected skin's hue in the alloy, with a consistent hand cue.
    return mix(accent,color,id==='classic'?.07:.22);
  });
  return {m,id,lanes};
}
export function showRoad(c,g,p,opts,lit){
  const {m,lanes,id,visual}=p,{top,floor,slot}=g;
  const field=id!=='classic',rail=id==='prism';
  c.save();
  const baseAlpha=c.globalAlpha;
  for(let k=0;k<6;k++){
    const color=lanes[k],y=g.y(k),x=g.x(k),highlight=lit(k);
    const fill=ramp(c,0,top,0,floor,m.deep+(field?'77':'d7'),m.deep+(field?'b0':'f2'),m.deep+'f9');
    ribbon(c,g,k,0,1,1.04/(1-(opts.feel.gap??.1)),fill);
    ribbon(c,g,k,0,1,1,ramp(c,0,top,0,floor,
      color+'04',color+(k%3===1?'16':'0a'),color+(highlight?'5d':'1c')));
    if(opts.theme.guides!==false){
      for(const hand of [-1,1]){
        const xs=g.x(k,0)+hand*g.breadth(0)*.5,xf=x+hand*g.breadth()*.5;
        const outer=hand<0?k===0||k===3:k===2||k===5;
        stroke(c,[xs,top,xf,y],ramp(c,0,top,0,floor,color+'11',color+(outer?'7b':'30')),outer?1.45:.8);
        if(outer)stroke(c,[xf+(xs-xf)*.085,y-(y-top)*.085,xf,y],color+'b0',2);
      }
      for(let n=1;n<8;n++){
        const q=n/8,mid=g.x(k,q),dx=g.breadth(q)*.5,yy=g.y(k,q);
        stroke(c,[mid-dx,yy,mid-dx*.85,yy,mid+dx*.86,yy,mid+dx,yy],m.snow+(n===4?'14':'09'),1);
      }
    }
    if(highlight)ribbon(c,g,k,.73,1,1,ramp(c,x,y-slot*1.2,x,y,color+'00',color+'70'));
    // The strike faces meet the physical keycaps below the line.
    const d=g.breadth()/2;
    const bottom=Math.min(g.h-5,y+Math.max(40,g.radius*1.8+23));
    const bevel=Math.min(10,d*.28);
    stroke(c,[x-d,y,x+d,y,x+d,bottom-bevel,x+d-bevel,bottom,x-d+bevel,bottom,x-d,bottom-bevel,x-d,y],
      color+'48',1,ramp(c,0,y,0,bottom,highlight?color+'84':m.front+'c0',m.deep+'cf'));
    stroke(c,[x-d,y,x+d,y],color,rail?3:2);
    if(rail||highlight)stroke(c,[x-d*.78,y+4,x+d*.78,y+4],color+'71');
    if(!visual.quiet&&visual.beatGlow>.07) {
      c.globalAlpha=baseAlpha*visual.beatGlow*.43;
      glow(c,x,y,d*1.3,slot*.13,color);
      c.globalAlpha=baseAlpha;
    }
  }
  // Twin bar down the middle separates the hands even in monochrome.
  if(opts.theme.centerGuide!==false){
    stroke(c,[g.mid-1,top,g.mid-1,floor],m.left+'78',1);
    stroke(c,[g.mid+1,top,g.mid+1,floor],m.right+'78',1);
  }
  c.restore();
}

export function showKey(c,g,k,p,lit,tint,strike=0){
  const {m,id}=p,x=g.x(k),y=g.y(k);
  const r=Math.min(g.breadth()*.41,g.h*.061),h=Math.max(6,r*.25);
  c.save();c.translate(x,y);c.scale(1+.04*strike,1-.21*strike);
  if(id==='theatre'){
    oval(c,0,0,r,h*1.22,lit?tint:m.deep,m.trim,1.6);
    oval(c,0,0,r*.83,h*.83,lit?m.snow:m.base,tint,1.3);
    spark(c,0,0,h*.72,m.snow,0);
  }else{
    pill(c,-r,-h*.68,r*2,h*1.36,id==='prism'?0:4,lit?tint:m.deep,tint,1.5);
    if(id==='prism')for(const sign of [-1,1]){
      stroke(c,[sign*r,-h,sign*r*1.06,0,sign*r,h],m.snow,1.5);
    }
    stroke(c,[-r*.55,0,r*.55,0],lit?m.deep:m.snow+'bc',2);
  }
  c.restore();
}

export function showSustain(c,g,t,k,tail,head,p,tint,held,muted){
  const {m,id,visual}=p;
  const y=g.y(k,tail),bottom=g.y(k,head),width=id==='classic'?.64:id==='theatre'?.46:.58;
  if(bottom-y<.5)return;
  const shine=ramp(c,0,y,0,bottom,tint+'57',tint+(held?'a7':'90'),tint+(held?'fa':'9e'));
  ribbon(c,g,k,tail,head,width,shine,muted?m.miss:tint,held?2:1.6);
  ribbon(c,g,k,tail,head,width*.68,muted?m.deep+'77':m.deep+'53');
  if(muted||!held||bottom-y<16)return;
  // A caught sustain keeps a fixed bright spine even when moving chevrons
  // are disabled by a low rendering budget or a motion preference.
  if(visual.quiet||p.budget?.tier===0){
    stroke(c,[g.x(k,tail),y,g.x(k,head),bottom],m.snow,2.1);
    return;
  }
  const interval=Math.max(26,g.h*.068);
  // Flow on the held portion comes from song time, including after a seek.
  const distance=Math.max(1,bottom-y);
  for(let dy=(visual.time*155%interval+interval)%interval;dy<distance;dy+=interval){
    const ratio=dy/distance,q=tail+(head-tail)*ratio,x=g.x(k,q),yy=g.y(k,q),r=g.breadth(q)*width*.28;
    stroke(c,[x-r,yy-3,x,yy+3,x+r,yy-3],m.snow+'a1',1.6);
  }
}
export function showConnector(c,g,p,lo,hi,q,tint){
  c.save();
  c.lineCap='round';
  // Short dashes in the gutters leave all intermediate lanes readable.
  const pad=.43;
  for(let k=lo;k<hi;k++){
    const x=g.x(k,q),nx=g.x(k+1,q),y=g.y(k,q),ny=g.y(k+1,q);
    const start=k===lo?pad:.35,end=k+1===hi?pad:.35;
    stroke(c,[x+(nx-x)*start,y+(ny-y)*start,nx-(nx-x)*end,ny-(ny-y)*end],tint+'b0',1.9);
  }
  c.restore();
}

// Use the centre of the mesh for the time coordinate in all three views.
// Density can trim a head's height but cannot change its strike position.
export function showNote(c,g,k,q,p,t,tint,fit,held,tail,chord,caption,contrast,maxHeight=Infinity){
  const {id,m,visual}=p;
  const long=t.kind==='hold',accent=t.kind==='accent'||t.lock;
  const special=t.kind==='cue'||t.kind==='cut'||t.kind==='pedal'||t.kind==='echo'||t.kind==='step';
  const luminous=id!=='classic',crystal=id==='prism',theatre=id==='theatre';
  const width=g.breadth(q);
  const x=g.x(k,q),y=g.y(k,q);
  const breadth=Math.min(width*.46,Math.max(width*.36,g.h*.071));
  const w=breadth*(tail?.79:1),h=Math.min(maxHeight,w*.5,Math.max(4,Math.min(g.h*.015,17)*(.59+.41*clamp(fit,.48,1.13))))*(tail?.67:1);
  const metal=long?mix(tint,m.hold,.45):tint;
  const color=accent?mix(metal,m.trim,.53):metal;
  const border=held?m.hold:m.snow;
  const sigma=held&&!visual.quiet?visual.pulse:0;
  c.save();c.translate(x,y);
  c.lineJoin='round';c.lineCap='round';
  if(luminous&&held&&sigma>.01)glow(c,0,0,w*1.23,h*2.6,color+'aa');
  // A dark gasket separates repeated notes even at low contrast, without
  // suppressing the lighter section of a translucent sustain between them.
  const outline=contrast?2.4:1.25;
  if(tail){
    pill(c,-w,-h,w*2,h*2,h*.66,m.deep,color,1.8);
    for(const direction of [-1,1]){
      stroke(c,[direction*w*.83,-.25*h,direction*w*.27,-.25*h],border,2);
    }
    stroke(c,[-h,-h*.32,0,h*.45,h,-h*.32],color,1.8);
    c.restore();return;
  }
  const grad=ramp(c,0,-h,0,h,mix(color,m.snow,.82),[.24,mix(color,m.snow,.31)],[.68,color],mix(color,m.front,.44));
  if(crystal||accent||special){
    const d=Math.min(w*.27,h*1.04),right=k>=3?1:-1;
    const face=[-w+d,-h,w-d,-h,w,0,w-d,h,-w+d,h,-w,0,-w+d,-h];
    stroke(c,face,m.deep,outline+3);
    stroke(c,face,border,outline,grad);
    if(crystal){
      for(const dir of [-1,1]){
        const end=dir*(w-d);
        stroke(c,[end,-h,dir*(w*.61),h,end,h],null,0,dir===right?m.snow+'a0':m.base+'33');
        stroke(c,[dir*w*.47,-h*.94,dir*(w*.47-h*.9),h*.9],m.snow+'9a',1.2);
      }
    }
  }else if(theatre){
    c.beginPath();
    c.moveTo(-w,0);c.quadraticCurveTo(-w*.92,-h,w*-.61,-h);
    c.lineTo(.61*w,-h);c.quadraticCurveTo(w*.92,-h,w,0);
    c.quadraticCurveTo(w*.95,h,w*.63,h);c.lineTo(-.63*w,h);c.quadraticCurveTo(-.95*w,h,-w,0);
    c.closePath();c.strokeStyle=m.deep;c.lineWidth=outline+3;c.stroke();
    c.fillStyle=grad;c.fill();c.strokeStyle=border;c.lineWidth=outline;c.stroke();
    stroke(c,[-w*.78,h*.5,w*.78,h*.5],m.deep+'42',1.5);
    for(const dir of [-1,1]){
      const start=w*.69*dir;
      stroke(c,[start-3*dir,-h*.7,start+3*dir,0,start-3*dir,h*.7],m.front+'95',1.6);
      oval(c,start,0,1.2,1.2,m.snow);
    }
  }else{
    pill(c,-w,-h,2*w,2*h,4,grad,m.deep,outline+3);
    pill(c,-w,-h,2*w,2*h,4,grad,border,outline);
    stroke(c,[-w+3,-h*.59,w-3,-h*.59],m.snow+'ab',1.3);
  }
  const dir=k<3?-1:1;
  // One or two grooves make the hand division legible without hue.
  const mark=chord?.45:.585;
  for(let j=0;j<(chord?2:1);j++){
    const lead=w*(mark-j*.137)*dir;
    stroke(c,[lead-2*dir,-h*.6,lead+2*dir,h*.6],m.deep+'a5',chord?2:1.7);
  }
  if(accent){
    for(const sign of [-1,1]){
      const start=sign*w*.79;
      stroke(c,[start+sign*h*.1,h*.52,start-sign*h*.44,0,start+sign*h*.1,-h*.52],m.deep,2);
    }
  }
  // A key hint may cover the centre of the face. Keep the hold and special
  // marks on the shoulder opposite the hand grooves, including in monochrome.
  if(special||caption&&long){
    const x=-dir*w*.61,d=Math.min(w*.12,h*.5);
    if(long){
      for(const dy of [-d*.48,d*.48])stroke(c,[x-d,dy+d*.36,x,dy-d*.48,x+d,dy+d*.36],m.deep,1.6);
    }else if(t.kind==='cut'){
      stroke(c,[x-d,-d,x+d,d],m.deep,1.8);
      stroke(c,[x-d,d,x+d,-d],m.deep,1.8);
    }else if(t.kind==='cue'){
      stroke(c,[x-d,d,x+d,-d,x-d,-d],m.deep,1.7);
      stroke(c,[x+d,-d,x+d,d],m.deep,1.7);
    }else if(t.kind==='echo'){
      for(const dx of [-d*.52,d*.52])stroke(c,[x+dx-d*.43,-d,x+dx+d*.43,0,x+dx-d*.43,d],m.deep,1.5);
    }else if(t.kind==='step'){
      stroke(c,[x-d,d,x,d,x,-d,x+d,-d],m.deep,1.7);
    }else stroke(c,[x-d,-d,x-d,d,x+d,d,x+d,-d],m.deep,1.8);
  }
  if(caption){
    c.font='800 '+Math.round(Math.max(7,Math.min(16,h*1.48)))+'px system-ui';
    c.textBaseline='middle';c.textAlign='center';c.fillStyle=m.deep;
    c.fillText(caption,0,.3,Math.max(10,w*.73));
  }else if(long){
    stroke(c,[-h*.7,h*.37,0,-h*.38,h*.7,h*.37],m.deep,2);
    stroke(c,[-h*.7,-h*.1,0,-h*.85,h*.7,-h*.1],m.snow,1.5);
  }else if(accent||special||theatre){
    const r=h*(accent?.92:.7);
    stroke(c,[0,-r,r*.78,0,0,r,-r*.78,0,0,-r],m.snow,1.3,m.deep);
    if(accent||special)spark(c,0,0,r*.74,m.trim);
  }else if(contrast||chord){
    stroke(c,[-h*.56,0,h*.56,0],m.base,2);
  }
  c.restore();
}

export function showImpact(c,g,k,p,hit,age,tint,particles){
  const {id,budget,m,visual}=p;
  const x=g.x(k),y=g.y(k),width=g.breadth(),r=Math.min(width*.48,g.h*.065);
  const perfect=hit.points===1,release=Number.isFinite(hit.release);
  const fail=hit.points===0;
  const hue=fail?m.miss:release?m.hold:tint;
  const q=1-(1-age)*(1-age);
  c.save();c.translate(x,y);
  c.lineCap='round';
  if(fail){
    // Show the broken ends of a dropped sustain. Reserve the next note's
    // centreline and keep all failure marks inside the key that missed.
    c.globalAlpha*=Math.max(0,1-age*1.45);
    for(const s of [-1,1]){
      const centre=s*r*(visual.quiet?.36:.22+.25*q);
      const drop=release?5+(visual.quiet?0:q*r*.21):4;
      stroke(c,[s*r*.86,drop,centre,drop,centre-s*6,drop-5],hue,2.7);
      if(release)stroke(c,[centre+s*4,drop+4,s*r*.72,drop+4],m.snow,1.7);
    }
    c.restore();return;
  }
  if(visual.quiet){
    stroke(c,[-r*.8,-2,r*.8,-2],hue,4);
    if(perfect)stroke(c,[-r*.57,3,r*.57,3],m.snow,2);
    c.restore();return;
  }
  const extent=release?1-q*.8:.29+q*.63,halo=r*extent;
  const a=c.globalAlpha;
  c.globalAlpha=a*(1-age);
  if(id!=='classic'&&budget.tier>0)glow(c,0,0,r*1.55,r*.95,hue+'b5');
  if(id==='prism'){
    stroke(c,[-halo,0,0,-halo*.53,halo,0,0,halo*.53,-halo,0],hue,2.5);
    stroke(c,[-halo*.83,0,0,-halo*.44,halo*.83,0],m.snow,1);
  }else{
    oval(c,0,0,halo,halo*(perfect?.55:.29),null,hue,perfect?2.2:1.8);
    if(perfect)oval(c,0,0,halo*.78,halo*.34,null,m.snow,1.3);
  }
  if(age<.48){
    const d=1-age/.48;
    oval(c,0,0,r*.58*d,r*(perfect?.235:.12)*d,m.snow);
    if(perfect)spark(c,0,-r*.07,r*.68*d,m.snow);
  }
  const n=Math.min(budget.fragments,Math.round(particles*(perfect?1:.43)));
  for(let i=0;i<n;i++){
    const angle=((i+.5)/n-.5)*2.18;
    const dist=r*(.45+.85*q)*(.86+.13*Math.sin(k*2+i*17));
    const dx=Math.sin(angle)*dist*.69,dy=-Math.cos(angle)*dist*(release?.57:1);
    if(id==='theatre')spark(c,dx,dy,(1-age)*3.8,(i%2)?m.trim:m.snow,angle);
    else stroke(c,[dx*.8,dy*.8,dx,dy],i%2?tint:m.snow,perfect?2.1:1.5);
  }
  c.restore();
}
