import { RHYTHM_INK as ink } from '../palette.js';
import { TAU, snow, navy, ivory, mix, gradient, glow, paint, oval, rotate, spark } from './concert-ink.js';
import { visibility, veilPaint } from './note-assists.js';

function guide(c,geo,k,a,b,weight,tint,offset=0,taper=false){
  const {x,y,fan}=geo;
  const xp=q=>x(k,q)+offset*(taper&&fan?.38+.62*q:1);
  c.beginPath();c.moveTo(xp(a),y(k,a));
  if(geo.straight(k))c.lineTo(xp(b),y(k,b));
  else for(let j=1;j<=16;j++){
    const q=a+(b-a)*j/16;c.lineTo(xp(q),y(k,q));
  }
  c.lineWidth=weight;c.strokeStyle=tint;c.stroke();
}
export function concertLane(c,geo,k,tint,lit,scale,simple){
  const {top,h,y,radius:r,compact}=geo,base=y(k);
  const size=Math.max(compact?.46:.94,h*.00185)*scale;
  const line=gradient(c,0,top,0,base,snow+'00',[.27,snow+(lit?'a6':'32')],ink.noteWhite+(lit?'ed':'79'));
  c.save();c.lineCap='butt';
  if(lit&&!simple){
    guide(c,geo,k,0,1,r*1.59,gradient(c,0,top,0,base,tint+'00',tint+'34',tint+'a2'));
    guide(c,geo,k,0,1,r*.66,gradient(c,0,top,0,base,tint+'00',tint+'4a',tint+'ce'));
  }
  c.globalAlpha*=simple?.12:.26;
  guide(c,geo,k,0,1,size*2.7,line);
  c.restore();guide(c,geo,k,0,1,size,line);
}
export function chord(c,xa,ya,xb,yb,r,compact,tint=ivory,arc=0){
  // A gently pinched gold strip links targets with the same onset. For a
  // fan the control points follow the judgement arc, including long spans.
  if(xb<xa){[xa,xb]=[xb,xa];[ya,yb]=[yb,ya];}
  const dx=xb-xa,dy=yb-ya;
  if(dx<r*.34)return;
  const lean=dx*.195,w=Math.max(compact?.68:1.35,r*.226),wa=w*.29;
  c.save();c.translate(xa,ya);
  const upper=dy*.16+arc;
  c.beginPath();c.moveTo(0,-w);
  c.bezierCurveTo(lean,upper-wa,dx-lean,dy-upper+arc*2-wa,dx,dy-w);
  c.lineTo(dx,dy+w);
  c.bezierCurveTo(dx-lean,dy-upper+arc*2+wa,lean,upper+wa,0,w);c.closePath();
  c.fillStyle=gradient(c,0,0,dx,dy,tint+'94',tint+'fe',tint+'94');
  c.fill();c.restore();
}
export function concertLine(c,geo,s,tint,scale){
  const {x,y,h,compact}=geo;
  c.save();c.lineCap='round';
  const width=Math.max(compact?.95:1.6,h*.00425)*scale;
  // Highlight the horizontal centre without turning the two outer lanes
  // into thick columns on bright videos and photographs.
  const white=tint===ivory?ink.noteWhite:tint;
  const wire=gradient(c,x(0),0,x(5),0,white+'48',[.18,white+'ac'],[.39,white+'fc'],[.61,white+'fc'],[.82,white+'ac'],white+'48');
  for(let i=0;i<5;i++){
    c.beginPath();c.moveTo(x(i),y(i));
    const arch=(y(3)-y(5))/12;
    c.quadraticCurveTo((x(i)+x(i+1))*.5,(y(i)+y(i+1))*.5+arch,x(i+1),y(i+1));
    c.strokeStyle=navy+'38';c.lineWidth=width+1.6;c.stroke();
    c.strokeStyle=white+'29';c.lineWidth=width*2.72;c.stroke();
    c.strokeStyle=wire;c.lineWidth=width;c.stroke();
  }
  c.restore();
}
export function pearl(c,x,y,r,tint,on,compact){
  // Preserve the full-size hitbox while only showing a white pearl at rest.
  const rr=Math.max(compact?1.08:3.3,r*.322);
  const white=ink.noteWhite;
  c.save();glow(c,x,y,on?r*2.5:rr*2.05,on?r*2.5:rr*2.05,on?tint+'d6':ivory+'97');
  if(!compact)oval(c,x,y,rr*1.45,rr*1.45,white+'0d',white+'35',Math.max(.75,rr*.076));
  oval(c,x,y,rr*1.09,rr*1.09,navy+'53',ink.gold+'92',Math.max(.7,rr*.085));
  const shine=compact?white:gradient(c,x,y-rr,x,y+rr,white,ink.stone,white);
  oval(c,x,y,rr*.93,rr*.93,shine,white,Math.max(.7,rr*.136));
  if(on){oval(c,x,y,rr*1.83,rr*1.83,null,ivory,1.7);spark(c,x,y,r*.73,snow);}
  c.restore();
}
export function concertHold(c,geo,k,a,b,s,tint,lit,scale,simple){
  const {y,x,fan,compact,h,radius,veil}=geo;
  if(b<=a)return;
  const r=radius*scale,span=Math.min(geo.slot*.32,r*(s.hold*.88+.24)),tight=fan?.38:1;
  const length=Math.abs(y(k,b)-y(k,a));
  if(length<.5)return;
  const w=q=>span*(tight+(1-tight)*q);
  const entry=geo.entry&&y(k,a)<h*(geo.entry+.071)?geo.entry:0;
  const masked=color=>veilPaint(c,h,color,veil,entry);
  c.save();c.lineCap='butt';
  if(geo.entry||veil)c.fillStyle=masked(tint+(lit?'be':geo.media?'79':'9e'));
  else c.fillStyle=gradient(c,0,y(k,a),0,y(k,b),tint+'41',tint+(lit?'ef':'c5'),tint+'98');
  if(geo.straight(k)){
    c.fillRect(x(k)-span,y(k,a),2*span,length);
  }else{
    c.beginPath();
    for(let i=0;i<=18;i++){
      const q=a+(b-a)*i/18;c.lineTo(x(k,q)-w(q),y(k,q));
    }
    for(let i=18;i>=0;i--){
      const q=a+(b-a)*i/18;c.lineTo(x(k,q)+w(q),y(k,q));
    }
    c.closePath();c.fill();
  }
  if(!compact){
    const pale=mix(tint,ivory,geo.media?.79:.43);
    const span=w((a+b)/2);
    if(!simple)guide(c,geo,k,a,b,span*1.42,masked(pale+'1c'));
    guide(c,geo,k,a,b,span*.91,masked(pale+'3d'));
    if(!simple)guide(c,geo,k,a,b,span*.47,masked(pale+'5f'));
  }
  for(const i of [-1,1]){
    if(s.tail==='lace')c.setLineDash([1.7,4.1]);
    guide(c,geo,k,a,b,Math.max(compact?.5:1.1,r*.048),masked(snow+'92'),i*span,true);
    if(s.tail==='twin')guide(c,geo,k,a,b,Math.max(1,r*.072),masked(ivory+'c7'),i*span*.59,true);
  }
  c.setLineDash([]);
  guide(c,geo,k,a,b,Math.max(compact?.75:1,r*(s.tail==='thread'?.089:.16)),masked(snow+'57'));
  guide(c,geo,k,a,b,Math.max(compact?.5:1,r*.071),masked(ivory+'fd'));
  if(!compact){
    // Movement belongs to the sustain, not to the surrounding stage.
    // It follows the song clock, including pause, seek and practice speed.
    const tick=simple?0:geo.seconds;
    const count=Math.min(simple?8:24,length/(simple?26:14));
    for(let j=1;j<count;j++){
      const t=((j*.618034+tick*(.23+(j%4)*.066)+k*.29)%1+1)%1;
      const q=a+(b-a)*t,yy=y(k,q);
      if((veil&&visibility(yy,h,true)<.65)||(entry&&yy<h*(entry+.071)))continue;
      const xx=x(k,q)+Math.sin(j*2.4+tick*1.85)*w(q)*.8;
      const r=(j%4===0?.105:.051)*radius*(.3+.7*Math.sin(t*Math.PI));
      if(j%4===0&&!simple)glow(c,xx,yy,r*3.1,r*3.1,ivory+'b5');
      spark(c,xx,yy,Math.max(.75,r),j%3===0?ink.noteWhite:ivory+'ce',tick);
    }
  }
  c.restore();
}
// One pulse per judged lane. Keeping this shape independent of the note
// design makes misses clear on both pale backgrounds and busy chords.
export function missedPulse(c,x,y,r,p,quiet){
  const core=ink.missCore,rim=ink.missRing;
  const rr=quiet?r:r*(1-.13*Math.pow(1-Math.min(1,p*5.5),2));
  c.save();
  if(!quiet)glow(c,x,y,rr*1.58,rr*1.58,core+'c3');
  const glass=c.createRadialGradient(x,y,rr*.65,x,y,rr);
  glass.addColorStop(0,core+'48');glass.addColorStop(.85,rim+'65');glass.addColorStop(1,rim+'b8');
  oval(c,x,y,rr,rr,glass,rim,Math.max(1.35,rr*.038));
  const fill=c.createRadialGradient(x,y,0,x,y,rr*.65);
  fill.addColorStop(0,core+'fc');fill.addColorStop(.85,core+'e1');fill.addColorStop(1,rim+'e4');
  oval(c,x,y,rr*.643,rr*.643,fill,core,Math.max(1.2,rr*.043));
  c.restore();
}
export function concertFlash(c,skin,x,y,r,s,p,tint,quiet,released=false){
  const u=1-(1-p)**3;
  const hot=mix(tint,skin.spark,.68);
  const size=r*(1.1+u*.87);
  c.save();c.translate(x,y);c.globalCompositeOperation='screen';
  if(quiet){
    oval(c,0,0,r*(1+u*.18),r*(1+u*.18),null,hot,1.5);c.restore();return;
  }
  glow(c,0,0,size*1.32,size*1.32,hot+'c1');glow(c,0,0,size*2.45,size*.34,snow+'8b');
  c.lineJoin='round';c.lineCap='round';
  c.rotate(u*(skin.index%2?.42:-.42));
  const spokes=skin.index%3+4;
  if(s.burst==='prism'){
    const n=skin.id==='contract'||skin.id==='jade'?4:8;
    c.save();c.scale(size,size);
    rotate(c,n,()=>paint(c,'M0 -1.14L.16 -.92L0 -.75L-.16 -.92Z',hot+'bb',snow,.02),TAU/(n*2));
    c.restore();
  }else if(s.burst==='bloom'){
    c.save();c.scale(size,size);
    rotate(c,spokes,()=>paint(c,'M0 0Q-.78 -.85 0 -1.05Q.78 -.85 0 0Z',tint+'58',hot,.025));c.restore();
  }else if(s.burst==='streak'){
    c.save();c.scale(size,size);
    rotate(c,spokes,()=>paint(c,'M0 -.8Q.3 -.93 .4 -1.2Q.36 -.87 0 -.57Z',hot+'d4'));c.restore();
  }
  if(released){
    const rr=r*(.39+u*.88);
    oval(c,0,0,rr,rr,null,ink.noteWhite+'cd',Math.max(1,r*.061));
    rotate(c,4,()=>spark(c,0,-rr,r*.23,ink.noteWhite),TAU/8);
  }
  oval(c,0,0,size,size,null,hot,Math.max(1,r*.052));
  oval(c,0,0,size*.88,size*.88,null,ivory+'86',.94);
  rotate(c,spokes,()=>spark(c,0,-size,r*.22,ivory));
  for(let j=0;j<s.particles;j++){
    const rot=j*2.27+p*(j%2?-1:1);
    const rr=(.72+1.5*u)*r;
    spark(c,Math.cos(rot)*rr,Math.sin(rot)*rr-r*.94*u,r*.17,hot,p);
  }
  spark(c,0,0,r*.96,ivory);c.restore();
}
