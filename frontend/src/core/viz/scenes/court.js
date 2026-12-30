// Enhanced Cloud Arcade. Coordinates are evaluated at the caller's media time,
// with no animation loop, transport, audio synthesis or advancing simulation.
import { clamp, mix, lower } from './timeline.js';
import { daylight, palette, shade, linear, fill, line, polygon } from './court-palette.js';
import { sky, createClouds } from './court-atmosphere.js';
import { arcadeScene, arch } from './court-arcade.js';
import { performers, visibility, placement, pose, actor } from './court-gems.js';

function camera(cx,cy,width) {
  const f=Math.max(1740,width*.62), a=Math.cos(.39), b=Math.sin(.39), d=Math.cos(.454), e=Math.sin(.454);
  // y is up, +z faces the audience. All faces, actors and inlays share the
  // same projection (the deck is never transformed independently of a gem).
  const project=(x,y,z)=>{
    const depth=a*z-b*x;
    const s=f/Math.max(1,f-d*depth-e*y);
    return [cx+(a*x+b*z)*s,cy+(e*depth-d*y)*s];
  };
  project.eye=[-d*b*f,e*f,d*a*f];
  project.intersect=(sx,z)=>((sx-cx)*(f-d*a*z)-f*b*z)/(f*a-(sx-cx)*d*b);
  return project;
}

function bridge(c,proj,width,depth,p,lod,scroll) {
  const z=depth, x0=proj.intersect(-24,-z)-120, x1=proj.intersect(width+24,z)+160;
  const start=Math.min(x0,proj.intersect(-24,z)-120),end=Math.max(x1,proj.intersect(width+24,-z)+160);
  const face=(y0,y1,paint)=>polygon(c,paint,proj(start,y0,z),proj(end,y0,z),proj(end,y1,z),proj(start,y1,z));
  const span=245, first=Math.floor((start+scroll)/span), last=Math.ceil((end+scroll)/span);
  for(let i=last;i>=first;i--){
    const x=i*span-scroll;
    const [l,ly]=proj(x,-38,z), [r,ry]=proj(x+span,-38,z);
    if(l>width+60||r< -48)continue;
    const [u,v]=proj(x+span*.5,-38-span,z);
    c.save();
    const ox=(l+r)*.5,oy=(ly+ry)*.5;
    c.transform((r-l)/span,(ry-ly)/span,(u-ox)/span,(v-oy)/span,ox,oy);
    arch(c,0,0,span+1,span*.92,p,lod,true);
    c.restore();
  }
  face(0,-45,linear(c,0,582,0,772,p.stone,p.night));
  face(-2,-8,p.rim);face(-10,-16,p.gold);face(-34,-38,p.wall);
  const surface=linear(c,0,399,0,840,p.stone,p.floor,shade(p.floor,p.light,.5),p.wall);
  polygon(c,surface,proj(start,0,-z),proj(end,0,-z),proj(end,0,z),proj(start,0,z));
  // The balustrade sits beyond the playable deck. Only low-profile inlay is
  // used on the camera side, so passing notes cannot disappear behind posts.
  const run=(d,dy,color,w)=>line(c,color,w,proj(start,dy,d),proj(end,dy,d));
  for(let i=first;i<=last;i++){
    const x=i*span-scroll;
    if(lod>1)for(let j=0;j<4;j++){
      const a=x+span*j/4;
      const [px]=proj(a,0,-z);
      if(px< -24||px>width+26)continue;
      polygon(c,p.stone,proj(a-5,0,-z),proj(a-5,25,-z),proj(a+5,25,-z),proj(a+5,0,-z));
      line(c,p.rim,2,proj(a-5,0,-z),proj(a-5,25,-z));
    }
    if(lod>1){
      line(c,p.ridge+'40',1.4,proj(x,0,-z),proj(x,0,z));
      line(c,p.light+'d9',1,proj(x+2,0,-z),proj(x+2,0,z));
      const col=x+span*.5;
      polygon(c,p.gold,proj(col-14,-26,z),proj(col,-18,z),proj(col+14,-26,z),proj(col,-34,z));
    }
  }
  if(lod>1){run(-z,25,p.stone,5.6);run(-z,28,p.rim,1.75);}
  for(const sign of [-1,1]){
    run((z-8)*sign,0,p.gold,5);run((z-11)*sign,0,p.rim,2);
    run((z-16)*sign,0,p.ridge+'89',1.5);
  }
}

function key(c,proj,step,b,sec,unit,px,z,p,lod,x0,x1,shift) {
  const {left,right,top:h}=placement(step,b,px,unit);
  // Clip before the near plane; a long-held note may begin hours offscreen.
  const l=Math.max(left+shift,x0),r=Math.min(right+shift,x1);
  if(r<=l)return;
  const back=z-unit*.93, front=z+unit*.93;
  const color=step.color;
  const active=sec>=step.start&&sec<step.release;
  const a=proj(l,h,back), d=proj(r,h,back), e=proj(r,h,front), f=proj(l,h,front);
  const aw=proj(l,0,back), ew=proj(r,0,front), fw=proj(l,0,front);
  const width=e[0]-f[0];
  const down=p=>[p[0]+unit*.48,p[1]+unit*.067];
  polygon(c,p.night+'39',fw,ew,down(ew),down(fw));
  polygon(c,p.ridge,a,f,fw,aw);
  const stone=lod===3&&width>14?linear(c,f[0],f[1],fw[0],fw[1],p.wall,p.stone,p.ridge):p.stone;
  polygon(c,stone,f,e,ew,fw);
  if(width>6){
    line(c,p.gold,1.9,a,f,e);
    line(c,p.night+'89',1.5,fw,ew);
    polygon(c,active?color:shade(color,p.ridge,.26),proj(l,h*.72,front),proj(r,h*.72,front),
      proj(r,h*.49,front),proj(l,h*.49,front));
  }
  const top=active?shade(p.rim,color,.3):shade(p.floor,p.rim,.32);
  const paint=lod===1?top:linear(c,a[0],a[1],f[0],f[1],p.stone,top,active?shade(color,p.rim,.54):p.floor);
  polygon(c,paint,a,d,e,f);
  if(width>4)line(c,p.rim,1.25,a,f,e);
  if(width>13&&lod>1){
    const border=unit*.08;
    const t=back+border;
    line(c,active?p.rim:color,Math.max(1.6,unit*.059),proj(l+border,h,t),proj(r-border,h,t));
    const count=Math.min(step.count,5);
    const radius=Math.min((r-l)*.32/count,unit*.125);
    for(let j=0;j<count;j++){
      const x=mix(l,r,(j+1)/(count+1)),zz=front-unit*.3;
      const ink=step.colors[j%step.colors.length];
      polygon(c,ink,proj(x-radius,h,zz),proj(x,h,zz-radius),proj(x+radius,h,zz),proj(x,h,zz+radius));
    }
  }
}

function lane(c,proj,width,{row,amp,z,gem,shift},b,sec,unit,p,fx) {
  const px=unit*2.82;
  const {steps}=row;
  const x0=proj.intersect(-unit*2,z), x1=proj.intersect(width+unit*2,z);
  const index=Math.max(0,lower(steps,b+(x0-shift)/px,'beat')-1);
  const last=lower(steps,b+(x1-shift)/px,'beat');
  const a=gem;
  c.save();c.globalAlpha*=amp;
  const xA=proj(x0,0,z), xB=proj(x1,0,z);
  line(c,p.ridge+'68',unit*.117,xA,xB);
  line(c,p.rim+'af',unit*.044,xA,xB);
  // Cull subpixel runs only on the distant deck. The exact pose and its
  // landing tread are evaluated independently, including when seeking.
  const budget=fx.lod===1?64:fx.lod===2?96:148;
  const stride=Math.max(fx.lod===1?5:2,(x1-x0)/budget)/px;
  let landed=false;
  for(let i=last-1;i>=index;){
    const step=steps[i];
    if(step===a?.s)landed=true;
    key(c,proj,step,b,sec,unit,px,z,p,fx.lod,x0,x1,shift);
    if(i>index&&steps[i-1].beat>step.beat-stride)i=lower(steps,step.beat-stride,'beat')-1;
    else i--;
  }
  if(a&&!landed)key(c,proj,a.s,b,sec,unit,px,z,p,fx.lod,x0,x1,shift);
  actor(c,proj,a,z,unit,p,sec,fx);
  c.restore();
}

// Shared snapshot for drawing and offline point-of-contact checks. All
// coordinates are in scene units (900 high) until the final canvas transform.
export function courtLayout(tl,rows,sec,W,reduced=false,fixed=false,pulse=false) {
  const beat=tl.beatAt(sec), phrase=tl.phraseAt(reduced||fixed?0:sec);
  const weights=rows.map(row=>reduced||fixed?1:visibility(row.steps,sec));
  const count=Math.max(1,weights.reduce((a,b)=>a+b,0));
  const emphasis=!reduced&&!fixed&&pulse?.012*phrase.power*Math.cos(beat*Math.PI*2):0;
  const unit=Math.min(76,215/count,W*.37/count,W*.097)*(1+.06*phrase.solo+emphasis);
  const separation=unit*3.07;
  const depth=Math.max(119,count*separation*.5+unit*.25);
  const project=camera(W*(.477-phrase.x*.065),535+phrase.solo*31-phrase.power*6,W);
  let z0=-count*separation*.5;
  const lanes=[];
  for(let i=0;i<rows.length;i++){
    const amp=weights[i],row=rows[i];
    if(amp<=0)continue;
    const dz=separation*amp;
    const z=z0+dz*.5;
    // A staggered proscenium leaves room for the neighbouring gem's full
    // arc, including at a portrait crop. A row and its own treads move
    // together, retaining the exact audio onset along each landing line.
    const shift=z*clamp(.54*(W/depth-1.13),.415,.52);
    const gem=pose(row.steps,sec,beat,unit*2.82,unit,reduced);
    if(gem)gem.x+=shift;
    lanes.push({row,amp,z,gem,shift});
    z0+=dz;
  }
  return {unit,depth,project,lanes,beat,phrase};
}

export function createCourt() {
  const clouds=createClouds();
  let source=null, rows=[];
  return {
    draw(c,tl,sec,width,height,opts={}){
      if(!tl||!Number.isFinite(sec)||!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<=0)return;
      if(tl!==source){rows=performers(tl);source=tl;}
      const fx={lod:opts.quality==='low'?1:opts.quality==='medium'?2:3,
        glow:clamp(opts.glow??1,0,2),particles:clamp(opts.particles??1,0,2),reduced:!!opts.reducedMotion};
      const k=daylight(tl,sec,opts.timeOfDay,fx.reduced), p=palette(k);
      const W=900*width/height;
      if(!Number.isFinite(W)||W>900*64)return;
      const {unit,depth,project,lanes,beat,phrase}=courtLayout(tl,rows,sec,W,fx.reduced,opts.aFocus===false,opts.aPulse);
      const t=fx.reduced?0:sec;
      const pan=fx.reduced||opts.aFocus===false?0:Math.sin(t*.17)*27+phrase.x*74;
      c.save();
      try{
        c.scale(height/900,height/900);
        c.lineJoin='round';
        if(!opts.background)sky(c,W,p,k,t,pan,fx.lod,clouds);
        arcadeScene(c,W,p,k,t,pan,fx.lod,clouds,opts.background);
        if(rows.length){
          bridge(c,project,W,depth,p,fx.lod,fx.reduced?0:(beat*52)%245);
          for(const row of lanes)lane(c,project,W,row,beat,sec,unit,p,fx);
        }
        clouds.paint(c,W,k,856,274,171+t*12.4+pan*.88,.85,.95);
        fill(c,0,745,W,155,linear(c,0,745,0,900,p.night+'00',p.night+'5f'));
        if(!opts.background&&fx.lod>1){
          // Gently subdue the outer architecture without veiling the soloist.
          const edge=c.createRadialGradient(W*.49,478,W*.17,W*.49,478,Math.hypot(W*.52,478));
          edge.addColorStop(0,p.night+'00');edge.addColorStop(.58,p.night+'03');edge.addColorStop(1,p.night+'55');
          fill(c,0,0,W,900,edge);
        }
      } finally{c.restore();}
    },
    dispose(){clouds.dispose();source=null;rows=[];},
  };
}
