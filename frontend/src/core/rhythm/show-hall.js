import {colors} from './art.js';
import {STAGE_MATERIALS} from '../palette.js';
import {gradient as ramp,mix,glow,oval,rng} from './concert-ink.js';

// Stage rigging and building details are independent of note geometry.
// All fills below are authored paths; no bitmaps or third-party artwork.
const TAU=2*Math.PI;
function polygon(c,points,fill,stroke,weight=1){
  c.beginPath();
  for(let i=0;i<points.length;i+=2)c.lineTo(points[i],points[i+1]);
  if(fill){c.closePath();c.fillStyle=fill;c.fill();}
  if(stroke){c.lineWidth=weight;c.strokeStyle=stroke;c.stroke();}
}
function edge(c,path,color,weight=1){polygon(c,path,null,color,weight);}
function slab(c,x,y,w,h,fill){c.fillStyle=fill;c.fillRect(x,y,w,h);}
function columns(c,m,x,y,height,width){
  const gold=m.trim,steel=m.rim;
  const surface=ramp(c,x-width,y,x+width,y,m.deep,m.front,steel,m.base,m.deep);
  slab(c,x-width,y,width*2,height,surface);
  for(let i=-2;i<=2;i++)slab(c,x+width*i*.325,y,1,height,m.deep+'8f');
  for(const sign of [0,1]){
    const y0=y+sign*height;
    for(let i=0;i<4;i++){
      const size=width*(1.02+i*.16);
      const top=y0+(sign?1:-1)*i*width*.38;
      slab(c,x-size,top,2*size,width*.43,m.deep);
      slab(c,x-size,top,2*size,Math.max(1,width*.15),i===1?gold:steel);
    }
    for(const k of [-1,1])polygon(c,[x,y0,x+k*width*.8,y0,x,y0+(sign?-1:1)*width*3],
      k>0?steel:gold);
  }
}
function hall(c,w,h,m){
  const base=m.base,gold=m.trim,blue=m.rim;
  slab(c,0,0,w,h,ramp(c,0,0,0,h,m.deep,[.5,base],[.7,m.front],m.deep));
  glow(c,w*.5,h*.32,w*.65,h*.8,blue+'9f');
  // Nested vaulted ribs, a suspended radial canopy and a distant colonnade.
  c.save();c.translate(w*.5,h*.29);
  for(let a=-11;a<=11;a++){
    const s=a*Math.PI/23;
    c.rotate(s);
    polygon(c,[-2,-h*.075,-h*.044,-h*.68,h*.044,-h*.68,h*.005,-h*.075],
      a%2===0?m.deep+'34':m.snow+'10');
    edge(c,[0,-h*.075,0,-h*.73],blue+'aa',1.3);
    c.rotate(-s);
  }
  for(let i=1;i<=6;i++){
    const r=h*(.048+i*.055);
    c.beginPath();c.arc(0,0,r,Math.PI*.96,Math.PI*2.04);
    c.strokeStyle=i===4?gold+'95':m.deep+'94';c.lineWidth=i===5?9:2;c.stroke();
  }
  for(let n=0;n<24;n++){
    const a=TAU*n/24,r=.117*h;
    c.rotate(a);
    polygon(c,[0,-.025*h,4,-.08*h,0,-r,-4,-.08*h],n%3?blue:gold);
    c.rotate(-a);
  }
  glow(c,0,0,h*.13,h*.13,m.snow+'d8');
  c.restore();
  for(let side=0;side<2;side++){
    c.save();if(side){c.translate(w,0);c.scale(-1,1);}
    for(let i=11;i>=0;i--){
      const d=Math.pow(.82,i),x=w*(.46-.485*d),width=w*.087*d;
      const lip=h*(.522+.218*d),arch=h*(.417-.22*d);
      const col=width*.087;
      c.beginPath();c.moveTo(x,lip);c.lineTo(x,arch);
      c.bezierCurveTo(x,arch-.07*d*h,x+width*.14,arch-.143*d*h,x+width*.52,arch-.19*d*h);
      c.bezierCurveTo(x+width*.92,arch-.14*d*h,x+width,arch-.08*d*h,x+width,arch);
      c.lineTo(x+width,lip);c.closePath();
      c.fillStyle=ramp(c,x,arch-.14*d*h,x,lip,base,m.front,blue+'80',base);c.fill();
      c.strokeStyle=blue;c.lineWidth=2+d*8;c.stroke();
      c.strokeStyle=gold;c.lineWidth=1+d;c.stroke();
      for(let j=1;j<5;j++){
        const at=x+width*j/5;
        slab(c,at,arch,Math.max(1,d*2),lip-arch,base+'8e');
        oval(c,at,lip-.017*h*d,1.2*d+1,3*d+1,m.snow);
      }
      columns(c,m,x+width,arch,lip-arch,col);
      // Concert balconies converge toward the same vanishing point.
      for(const level of [0,.18]){
        const baseY=lip-level*h*d,top=baseY-.056*h*d,up=.036*h*d;
        polygon(c,[x,top,x+width,top-up,x+width,baseY-up,x,baseY],
          ramp(c,x,top,x,baseY,base,m.deep),m.front);
        for(let n=0;n<8;n++){
          const p=(n+.5)/8;
          const px=x+p*width,py=top-p*up;
          edge(c,[px,py-up*.55,px,py],blue,1);
          if(n%2===0)oval(c,px,py-up*.56,1+d,1+d,gold);
        }
        for(const y of [top-up*.6,top,top+up*.22])edge(c,[x,y,x+width,y-up],gold+'ab',.75+d);
      }
    }
    // Front proscenium, copper capitals and layered blue theatre drapes.
    const edgeX=w*.076;
    columns(c,m,edgeX,h*.122,h*.637,h*.016);
    for(let i=0;i<9;i++){
      const x=w*(.026+i*.021),y=h*(.26-i*.027);
      c.beginPath();c.moveTo(-5,-5);c.lineTo(x,-5);
      c.quadraticCurveTo(x*.84,y*.83,-5,y+h*.07);c.closePath();
      c.fillStyle=ramp(c,0,0,x*.43,y,m.deep,m.front,base,m.deep);c.fill();
      c.strokeStyle=i===0||i===8?gold:blue+'5e';c.lineWidth=2;c.stroke();
    }
    const x=w*.042,y=h*.325;
    edge(c,[x,0,x,y],gold,1);
    for(let i=-2;i<=2;i++){
      const xx=x+i*w*.012,yy=y+Math.abs(i)*h*.023;
      edge(c,[x,y-h*.05,xx,yy],gold+'a3');
      polygon(c,[xx,yy,xx+4,yy+7,xx,yy+24,xx-4,yy+7],m.snow,gold);
      glow(c,xx,yy+6,14,28,gold+'64');
    }
    c.restore();
  }
  const horizon=h*.74;
  slab(c,0,horizon,w,h-horizon,ramp(c,0,horizon,0,h,m.rim,m.base,m.deep));
  const random=rng(217);
  for(let i=0;i<1360;i++){
    const d=random(),len=1+d*random()*h*.076;
    const x=random()*w;
    slab(c,x,horizon+d*d*h*.26,len,.5+2*d*d,
      random()<.68?m.deep+'4b':(Math.abs(x/w-.08)<.02||Math.abs(x/w-.92)<.02?gold+'6b':blue+'59'));
  }
  oval(c,w*.5,h*.97,w*.36,h*.15,m.deep,m.trim+'7a',2);
}
function prism(c,w,h,m){
  slab(c,0,0,w,h,ramp(c,0,0,w,h,m.deep,m.base,m.front,m.deep));
  const random=rng(3109);
  for(const side of [0,1]){
    c.save();if(side){c.translate(w,0);c.scale(-1,1);}
    const tint=side?m.right:m.left;
    for(let j=0;j<18;j++){
      const x=random()*w*.44,y=h*(random()-.23),b=(.02+.078*random())*w,s=1.2+random()*2;
      const r=y+b*s;
      polygon(c,[x,y,x+b,r,x-b*.8,r+b*.82],ramp(c,x,y,x+b,r,m.base+'05',tint+'44'),tint+'5c');
      polygon(c,[x,y,x+b,r,x+b*1.42,r-b*.6],ramp(c,x,y,x+b,r,m.snow+'5a',m.rim+'0a'));
      edge(c,[x,y,x+b,r],tint+'82',1.8);
    }
    for(let i=0;i<6;i++){
      const off=.027*i;
      edge(c,[w*(.32-off),0,w*(.47-off),h*.35,w*(.25-off),h],tint+(i===2?'66':'31'),i===2?3:1);
    }
    c.restore();
  }
  glow(c,w*.5,h*.21,w*.66,h*.42,m.left+'65');
  slab(c,0,h*.68,w,h*.32,ramp(c,0,h*.68,0,h,m.deep+'00',m.deep+'e6'));
}
function competition(c,w,h,m){
  slab(c,0,0,w,h,ramp(c,0,0,0,h,m.deep,m.base,m.deep));
  for(const side of [0,1]){
    c.save();if(side){c.translate(w,0);c.scale(-1,1);}
    const accent=side?m.right:m.left,x=w*.04;
    glow(c,0,h*.87,w*.33,h*.45,accent+'1d');
    for(let i=0;i<40;i++)edge(c,[0,h*(.17+.024*i),w*.17,h*(.17+.024*i)-w*.13],m.rim+'18');
    for(let i=0;i<11;i++){
      const y=h*.38+i*.025*h;
      slab(c,x,y,i%5===0?w*.02:w*.008,1,accent+'71');
    }
    slab(c,x-3,h*.38,1,h*.25,accent+'68');
    c.restore();
  }
}

// At most one cached scenery surface per stage. No frame history is retained.
export function createScenery(){
  let canvas,previous='';
  return function scenery(c,w,h,show,visual,budget,media,focus){
    const m=STAGE_MATERIALS[show];
    if(focus){slab(c,0,0,w,h,m.deep);return;}
    const {activity,pulse,pan,voice=0,opening,close,time}=visual;
    if(!media){
      const width=Math.min(c.canvas.width,Math.ceil(w*1.2)),height=Math.min(c.canvas.height,Math.ceil(h*1.2));
      const id=[show,width,height].join('/');
      if(id!==previous){
        canvas=canvas||document.createElement('canvas');
        canvas.width=width;canvas.height=height;
        const context=canvas.getContext('2d');
        if(!context){slab(c,0,0,w,h,m.deep);return;}
        ({classic:competition,prism,theatre:hall})[show](context,width,height,m);
        previous=id;
      }
      const zoom=show==='classic'||visual.quiet||!budget.sky?1:1.02+.03*activity+(visual.camera==='close'?.042:0);
      c.drawImage(canvas,-w*(zoom-1)*(.5+pan*.38),-h*(zoom-1)*.5,w*zoom,h*zoom);
    }else slab(c,0,0,w,h,m.deep+'82');
    if(show==='classic'||visual.quiet)return;
    // Retain author cues, all restricted to the rear wall and its lighting.
    const hue=visual.scene?colors(visual.scene)[2]:m.trim;
    if(visual.scene)slab(c,0,0,w,h*.76,ramp(c,0,0,0,h*.76,hue+'20',hue+'00'));
    if(!visual.empty&&budget.sky&&visual.fx&&visual.fx!=='none'){
      c.save();
      c.globalAlpha=Math.min(.54,activity*.27+pulse*.23);
      if(visual.fx==='pulse')glow(c,w*.5,h*.22,w*.7,h*.52,hue);
      else if(visual.fx==='ripple'){
        const t=visual.beat;
        c.globalAlpha*=1-t;
        oval(c,w*.5,h*.18,w*(.14+t*.35),h*(.04+t*.18),null,hue,2.2);
      }else for(let j=0;j<7*budget.sky;j++){
        const a=(j*.618+time*.099+100)%1,x=a*w,y=h*(.11+.43*(.5+.5*Math.sin(j*13.93+time*.62)));
        if(visual.fx==='wind')edge(c,[x,y,x+.048*w,y-h*.02],hue,1.4);
        if(visual.fx==='stars')oval(c,x,y,1+(j%3),1+(j%3),hue);
      }
      c.restore();
    }
    c.save();
    // Only the back wall and floor follow the featured part. The lane
    // geometry, note clock and input regions never receive this offset.
    if(budget.sky&&!visual.empty){
      const x=w*(.5+voice*.35),tint=voice<0?m.left:m.right;
      c.globalAlpha=.12+.18*activity+.1*pulse;
      glow(c,x,h*.36,w*.22,h*.29,tint);
      oval(c,x,h*.785,w*.135,h*.017,tint);
    }
    if(show==='prism'){
      c.globalAlpha=.17+.25*activity;
      for(let j=0;j<budget.beams;j++){
        const d=(j/11+time*.123+1)%1;
        const x=d*d*w*.74;
        c.globalAlpha=(.17+.32*activity)*Math.sin(d*Math.PI);
        edge(c,[w*.5-x,h*.05,w*.5-x*.875,h*.41,w*.5-x*1.49,h],m.left,1+d*5);
        edge(c,[w*.5+x,h*.05,w*.5+x*.875,h*.41,w*.5+x*1.49,h],m.right,1+d*5);
      }
    }else{
      // Project moving shafts behind the note field. Camera affects the
      // scenery only; neither the lane transform nor the target clock move.
      for(let i=0;i<budget.beams;i++){
        const side=i%2?1:-1;
        const x=w*(.5+side*(.12+.049*i));
        const xx=x+w*(Math.sin(time*.37+i*1.16)*.104+pan*.075+side*.082+voice*.06),y=h*.805;
        c.globalAlpha=.08+.07*activity+.065*pulse;
        const color=i%3?m.left:m.trim;
        polygon(c,[x-2,0,x+2,0,xx+w*.088,y,xx-w*.088,y],ramp(c,x,0,xx,y,m.snow,color,color+'06'));
        oval(c,xx,y,w*.09,h*.013,color);
      }
      if(budget.sky){
        c.globalAlpha=.21+.15*activity+.09*pulse;
        glow(c,w*(.5+pan*.12),h*.65,w*.72,h*.28,m.left+'5d');
      }
      for(let i=0;i<budget.ripples;i++){
        const d=(time*.2+i/budget.ripples+1)%1;
        const x=w*(i%2?.055:.943)+Math.sin(time+i)*w*.029,y=h*(.756+d*d*.24);
        c.globalAlpha=.32*Math.sin(d*Math.PI)*(.6+activity);
        oval(c,x,y,w*(.003+.051*d),h*.002,m.trim);
      }
      // The rise and curtain call stay outside the note highway.
      const amount=Math.max(opening,close);
      if(amount>.01)for(let i=0;i<2;i++){
        c.save();if(i){c.translate(w,0);c.scale(-1,1);}
        c.globalAlpha=Math.sqrt(amount);
        for(let k=5;k>0;k--){
          const x=w*.021*amount*k;
          c.beginPath();c.moveTo(0,0);c.lineTo(x,0);c.quadraticCurveTo(0,h*.61,x*.56,h);c.lineTo(0,h);
          c.fillStyle=ramp(c,0,0,x,0,m.deep,m.base,m.front,m.deep);c.fill();
          c.strokeStyle=m.trim+'80';c.stroke();
        }
        c.restore();
      }
    }
    c.restore();
  };
}
