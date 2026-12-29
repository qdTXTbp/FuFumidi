import { showLayout, enhanced } from './show-clock.js';
import { concert } from './concert.js';
import { veilPaint, visibility } from './note-assists.js';
import { recital } from './recitals.js';
import { arcAt } from './theme.js';
import { clamp } from './score.js';
import { RHYTHM_INK as ink } from '../palette.js';

const TAU=2*Math.PI;
const paths=new Map(),tiles=new Map();
const lerp=(x,y,t)=>x+(y-x)*t;
const color=(s,k)=>s.keys[k].color;
const radial=(c,x,y,r,tint,alpha)=>{
  const g=c.createRadialGradient(x,y,0,x,y,r);
  g.addColorStop(0,tint+alpha);g.addColorStop(1,tint+'00');
  c.fillStyle=g;c.fillRect(x-r,y-r,2*r,2*r);
};
function shape(c,type,r) {
  c.beginPath();
  if(type==='disk')c.arc(0,0,r,0,TAU);
  else if(type==='pearl')c.ellipse(0,0,.87*r,1.08*r,0,0,TAU);
  else if(type==='pulse'){
    for(const [x,y] of [[-1.17,-.41],[-.79,-.85],[.79,-.85],[1.17,-.41],[1.17,.41],[.79,.85],[-.79,.85],[-1.17,.41]])c.lineTo(x*r,y*r);
  }else if(type==='hex'){
    for(let i=0;i<6;i++)c.lineTo(Math.cos(i*TAU/6)*r*1.04,Math.sin(i*TAU/6)*r);
  }else if(type==='diamond'){
    c.rotate(Math.PI/4);c.roundRect(-r*.8,-r*.8,r*1.6,r*1.6,r*.19);c.rotate(-Math.PI/4);
  }else if(type==='bud'){
    c.moveTo(0,-r*1.12);c.bezierCurveTo(-r*1.37,-r*.07,-r*1.1,r*.78,0,r);
    c.bezierCurveTo(r*1.1,r*.78,r*1.37,-r*.07,0,-r*1.12);
  }else if(type==='capsule')c.roundRect(-r*1.25,-r*.78,2.5*r,1.56*r,r*.77);
  else {
    const count=type==='star'?4:5;
    for(let i=0;i<=64;i++){
      const a=i*TAU/64-Math.PI/2;
      const f=type==='star'?.91+.18*Math.cos(count*(a+Math.PI/2)):.94+.1*Math.cos(count*(a+Math.PI/2));
      c.lineTo(Math.cos(a)*r*f,Math.sin(a)*r*f);
    }
  }
  c.closePath();
}
export function crest(c,index,x,y,size,tint){
  const spec=recital(index);
  if(!paths.has(index))paths.set(index,new Path2D(spec.path));
  c.save();c.translate(x-size/2,y-size/2);c.scale(size/24,size/24);
  c.strokeStyle=tint;c.lineWidth=1.85;c.lineCap='round';c.lineJoin='round';
  c.stroke(paths.get(index));c.restore();
}
// Cache only a small number of high-DPI stamps. Frame-by-frame hue tweens
// should never accumulate unbounded canvases when editing a custom palette.

const motifs=new Map();
function etching(index){
  if(motifs.has(index))return motifs.get(index);
  const spec=recital(index);
  const {face,thread,bezel}=spec.motif;
  const item={...spec.motif,face:new Path2D(face),thread:new Path2D(thread),bezel:new Path2D(bezel)};
  motifs.set(index,item);
  return item;
}
// Presets supply an original cut and bezel per instrument. Per-key changes
// keep the bezel, but use the chosen geometric cut in place of the default.
function cut(c,m,kind,r,method) {
  if(kind==='signature'){
    c.save();c.scale(r/50,r/50);c.lineWidth*=50/r;c[method](m.face);c.restore();
  }else{
    shape(c,kind,r);c[method]();
  }
}
function filigree(c,m,r,tint,weight){
  c.save();c.scale(r/50,r/50);
  c.strokeStyle=tint;c.lineWidth=weight*50/r;c.lineCap='round';c.lineJoin='round';
  for(let i=0;i<m.repeat;i++){c.stroke(m.bezel);c.rotate(TAU/m.repeat);}
  c.restore();
}
function facets(c,m,tint,base,white){
  c.save();c.lineWidth=1;
  if(m.material==='crystal'){
    for(let i=0;i<12;i++){
      c.rotate(TAU/12);c.beginPath();c.moveTo(0,-21);c.lineTo(0,-75);c.lineTo(39,-64);c.closePath();
      c.fillStyle=(i%3?white:base)+(i%2?'36':'16');c.fill();
    }
  }else if(m.material==='neon'){
    c.fillStyle=base+'2c';
    for(let i=-50;i<50;i+=7)c.fillRect(-67,i,134,2);
    c.transform(1,0,-.36,1,0,0);c.fillStyle=white+'40';c.fillRect(-41,-58,10,116);
  }else if(m.material==='silk'){
    for(let i=0;i<m.repeat*2;i++){
      c.rotate(TAU/(m.repeat*2));c.beginPath();c.ellipse(0,-42,7,26,.1,0,TAU);
      c.fillStyle=i%2?white+'56':base+'15';c.fill();
    }
  }else if(m.material==='ink'){
    c.rotate(-.42);c.fillStyle=base+'14';
    for(let i=-64;i<65;i+=6)c.fillRect(-74,i,148,1);
  }else{
    radial(c,-14,-30,46,white,'bd');radial(c,16,29,29,tint,'ab');
  }
  c.restore();
}
function stamp(theme,kind,tint,plain,high){
  const id=[theme.source,kind,tint,theme.base,plain,high].join('-');
  if(tiles.has(id))return tiles.get(id);
  const m=etching(theme.source),cv=document.createElement('canvas');
  cv.width=cv.height=160;
  const c=cv.getContext('2d');c.translate(80,80);c.lineJoin='round';
  const dark=theme.base,white=ink.ice;
  const draw=(size,action)=>cut(c,m,kind,size,action);
  const jewel=(r,weight,color)=>{c.strokeStyle=color;c.lineWidth=weight;draw(r,'stroke');};
  jewel(53,10,dark+'ce');
  const g=c.createLinearGradient(-9,-51,10,51);
  g.addColorStop(0,white);g.addColorStop(.32,tint);g.addColorStop(.78,tint);g.addColorStop(1,white);
  c.fillStyle=high?tint:g;draw(53,'fill');
  if(!high){
    c.save();
    if(kind==='signature'){c.scale(53/50,53/50);c.clip(m.face);c.scale(50/53,50/53);}
    else {shape(c,kind,53);c.clip();}
    facets(c,m,tint,dark,white);
    const top=c.createLinearGradient(0,8,0,58);
    top.addColorStop(0,dark+'00');top.addColorStop(1,dark+'5e');
    c.fillStyle=top;c.fillRect(-80,-80,160,160);
    c.beginPath();c.ellipse(-12,-47,64,32,-.19,0,TAU);c.fillStyle=white+'54';c.fill();
    c.restore();
    jewel(44,2.6,dark+'76');jewel(42,1.8,white+'be');
  }
  jewel(53,3.7,white);
  if(!plain)crest(c,theme.source,0,0,kind==='bud'||kind==='pulse'?58:63,dark);
  if(tiles.size>=64)tiles.delete(tiles.keys().next().value);
  tiles.set(id,cv);
  return cv;
}
export function seal(c,s,kind,x,y,r,tint,caption,glow,high){
  const d=r*160/53;
  if(glow>.1)radial(c,x,y,r*1.84,tint,glow>.65?'99':'58');
  const tile=stamp(s,kind,tint,!!caption,high);
  c.drawImage(tile,x-d/2,y-d/2,d,d);
  if(caption){
    c.save();c.font='750 '+clamp(Math.round(r*.88),9,23)+'px system-ui';
    c.fillStyle=s.base;c.textAlign='center';c.textBaseline='middle';
    c.fillText(caption,x,y,r*1.65);c.restore();
  }
}
export function star(c,x,y,r,tint,angle=0){
  c.save();c.translate(x,y);c.rotate(angle);c.beginPath();
  c.moveTo(0,-r);c.quadraticCurveTo(r*.1,-r*.15,r*.77,0);
  c.quadraticCurveTo(r*.1,r*.13,0,r);c.quadraticCurveTo(-r*.1,r*.13,-r*.77,0);
  c.quadraticCurveTo(-r*.1,-r*.15,0,-r);c.fillStyle=tint;c.fill();c.restore();
}
// Shared geometry. Key hitboxes are sized by the playfield, independent of
// visual scale, effect size, long-note width and the decoration on each theme.
export function layout(w,h,s,feel={},preview=false,compact=false){
  if(!preview&&enhanced(feel))return showLayout(w,h,feel);
  // Only the appearance preview supplies an intermediate spread. The live hit test always
  // uses the exact layout, independently of any in-progress menu animation.
  const amount=preview&&Number.isFinite(s.previewSpread)?clamp(s.previewSpread,0,1):Number(s.layout==='fan');
  if(concert(s.source)){
    // Equal pitch for all six columns, 13.16% of the viewport per key.
    // Fan and arc paths share the same final hit centre and finger target.
    const width=(compact?w*.741:Math.min(w*.7896,h*2.16))*(feel.width||1);
    const slot=width/6,mid=w/2,top=h*(compact?.165:.091);
    const floor=compact?h*.815:Math.max(h*.68,h*.857-(feel.line||0));
    const fanAmount=compact?1:amount,fan=fanAmount>0;
    const radius=compact?Math.min(slot*.235,h*.053):Math.min(slot*.207,h*.0417);
    const x=(i,q=1)=>mid+slot*((i-2.5)*(1-(1-q)*.876*fanAmount)+Math.sin(q*Math.PI)*(s.keys[i]?.curve||0));
    const y=(i,q=1)=>{
      const arc=compact?-.031*h*((i-2.5)**2-.25):arcAt(s,i,h);
      return lerp(top,floor+arc,q+.34*q*(q-1)*fanAmount);
    };
    return {width,slot,mid,top,floor,radius,x,y,compact,fan,fanAmount,h,veil:false,straight:k=>!fan&&!s.keys[k]?.curve};
  }
  const width=compact?w*.94:Math.min(w*(preview?.91:.7),h*1.46,1520)*(feel.width||1);
  const slot=width/6,mid=w/2,top=compact?h*.035:Math.min(h*.16,preview?48:138);
  const floor=compact?h*.81:h-Math.min(h*.29,Math.max(preview?54:76,h*.155)+(feel.line||0));
  const radius=compact?Math.min(slot*.292,h*.093):clamp(Math.min(slot*.25,h*.043),preview?8:11,54);
  const fanAmount=amount,fan=amount>0;
  const x=(i,q=1)=>mid+slot*((i-2.5)*(1-(1-q)*.27*fanAmount)+Math.sin(q*Math.PI)*(s.keys[i]?.curve||0));
  const y=(i,q=1)=>lerp(top,floor+arcAt(s,i)*(compact?Math.min(1,h/358):1),q+.24*q*(q-1)*fanAmount);
  return {width,slot,mid,top,floor,radius,x,y,compact,fan,fanAmount,h,veil:false,straight:k=>!fan&&!s.keys[k]?.curve};
}
export function atmosphere(c,w,h,s,now,geo,reduce,brightness,override){
  const tint=override||color(s,0),tint2=override||color(s,5),t=now*.00033;
  const band=c.createLinearGradient(0,h*.46,0,h);
  band.addColorStop(0,s.base+'00');band.addColorStop(.64,s.fade+'52');band.addColorStop(1,s.fade+'c9');
  c.fillStyle=band;c.fillRect(0,0,w,h);
  const pool=c.createLinearGradient(0,0,w,0);
  pool.addColorStop(0,tint+'dd');pool.addColorStop(.5,ink.ice+'55');pool.addColorStop(1,tint2+'cd');
  c.save();c.globalCompositeOperation='screen';
  const alpha=c.globalAlpha;
  for(let j=0;j<4;j++){
    c.globalAlpha=alpha*(.11+.02*j);
    c.beginPath();c.moveTo(0,h);
    for(let k=0;k<=80;k++){
      const u=k/80,a=(u-.5)*2;
      const ripple=.022*Math.sin(u*(10+j)+j+(reduce?0:t*1.5))+.01*Math.cos(u*23+j);
      const drop=(.19+j*.034)*Math.pow(Math.abs(a),3);
      const v=h*(.975+j*.025+ripple-drop);
      c.lineTo(w*u,v);
    }
    c.lineTo(w,h);c.fillStyle=pool;c.fill();
    c.globalAlpha=alpha*.33;c.lineWidth=j===0?1.5:.65;c.strokeStyle=pool;c.stroke();
  }
  for(const side of [1,-1]){
    c.save();c.globalAlpha=alpha;c.translate(side===1?0:w,h);c.scale(side,1);
    const accent=side===1?tint:tint2;
    const radius=Math.min(h*.23,w*.18);
    radial(c,0,0,radius*1.75,accent,brightness?'be':'80');
    for(let k=1;k<=4;k++){
      c.beginPath();c.moveTo(0,-radius*(.6+k*.13));
      c.bezierCurveTo(radius*.41,-radius*.5,radius*.3,-radius*.05,radius*(1.24+.24*k),0);
      c.strokeStyle=accent+'8f';c.lineWidth=k===4?1.65:.8;c.stroke();
    }
    if(!reduce){
      for(let j=0;j<14;j++){
        const v=(j*.621+t*.39)%1;
        const xx=(j*321%187)/438*w+Math.cos(t+j)*7;
        const yy=-Math.abs(v)*h*.36;
        c.globalAlpha=alpha*(1-Math.abs(v))*.82;
        star(c,xx,yy,j%3===1?5:2.8,accent,t+j);
      }
    }
    c.restore();
  }
  c.restore();
}

function thread(c,m,cx,cy,unit,color,weight,angle=0){
  c.save();c.translate(cx,cy);if(angle)c.rotate(angle);c.scale(unit,unit);c.strokeStyle=color;
  c.lineWidth=weight/unit;c.stroke(m.thread);c.restore();
}
export function lane(c,geo,k,s,tint,lit,style,reduce){
  const {x,y,top,radius,slot,compact}=geo,m=etching(s.source);
  const g=c.createLinearGradient(0,top,0,y(k));
  g.addColorStop(0,tint+'00');g.addColorStop(.32,tint+'87');g.addColorStop(1,tint+(lit?'ff':'ba'));
  c.save();c.beginPath();c.moveTo(x(k,0),top);
  for(let j=1;j<=14;j++)c.lineTo(x(k,j/14),y(k,j/14));
  const a=c.globalAlpha;
  if(!compact&&(!reduce||lit)){
    c.lineWidth=lit?slot*.43:radius*.42;c.strokeStyle=g;c.globalAlpha=a*(lit?.34:.058);c.stroke();
    c.globalAlpha=a;
  }
  if(m.material==='neon')c.setLineDash([12,5,3,5]);
  c.lineWidth=(lit?2.8:compact?.8:1.36)*style.scale;c.strokeStyle=g;c.stroke();c.setLineDash([]);
  if(!compact){
    const unit=radius*(reduce?.012:.017)*style.scale;
    const n=reduce?1:3;
    for(let i=0;i<n;i++){
      const p=.9-i*.245;
      c.globalAlpha=a*(lit?1:.72-i*.12);
      thread(c,m,x(k,p),y(k,p),unit,tint,1,Math.atan2(x(k,p-.01)-x(k,p),y(k,p)-y(k,p-.01)));
    }
  }
  c.restore();
}
export function holdTrail(c,geo,k,a,b,s,tint,held,scale,reduced) {
  const {x,y,radius,slot,compact}=geo,m=etching(s.source);
  const d=Math.min(slot*.57,radius*1.45*(.4+s.hold*1.2)*scale);
  const span=y(k,b)-y(k,a);
  if(span<1)return;
  const track=(offset,weight,stroke)=>{
    c.beginPath();
    for(let j=0;j<=12;j++){
      const q=lerp(a,b,j/12);c.lineTo(x(k,q)+offset,y(k,q));
    }
    c.lineWidth=weight;c.strokeStyle=geo.veil?veilPaint(c,geo.h,typeof stroke==='string'?stroke:tint,geo.veil):stroke;c.stroke();
  };
  const bar=c.createLinearGradient(0,y(k,a),0,y(k,b)+.01);
  bar.addColorStop(0,tint+'78');bar.addColorStop(.72,tint+(held?'d2':'91'));bar.addColorStop(1,tint+'ee');
  c.save();c.lineCap='butt';
  track(0,d+2,s.base+'70');
  track(0,d,bar);
  for(const sign of [-1,1]){
    track(sign*d/2,compact?.85:1.54,s.ink+'ef');
    if(s.tail==='twin')track(sign*d*.3,d*.13,ink.ice+'cc');
    if(s.tail==='lace'&&!compact){
      c.setLineDash([1.8,5]);track(sign*d*.38,2,s.ink);c.setLineDash([]);
    }
  }
  if(s.tail==='thread')track(0,Math.max(1,d*.065),ink.ice+'db');
  const pitch=Math.max(11,d*.95);
  if(!reduced||compact){
    const n=Math.min(30,Math.floor(span/pitch));
    c.lineCap='round';c.lineJoin='round';
    for(let i=0;i<n;i++){
      const q=lerp(a,b,(i+.46)/Math.max(n,1));
      if(geo.veil&&visibility(y(k,q),geo.h,true)<.5)continue;
      const angle=Math.atan2(x(k,q-.01)-x(k,q),y(k,q)-y(k,q-.01));
      thread(c,m,x(k,q),y(k,q),pitch/34,held?s.base+'af':s.ink+'ea',compact?.9:Math.max(1.4,d*.045),angle);
    }
  }
  if(a>0){
    c.globalAlpha*=visibility(y(k,a),geo.h,geo.veil);
    c.translate(x(k,a),y(k,a));
    const r=Math.min(radius*.45,d*.55);
    c.fillStyle=tint;c.strokeStyle=s.ink;c.lineWidth=compact?1:1.7;
    cut(c,m,s.keys[k].shape,r,'fill');cut(c,m,s.keys[k].shape,r,'stroke');
  }
  c.restore();
}
export function target(c,cx,cy,r,s,k,tint,lit,reduce,compact){
  const m=etching(s.source),kind=s.keys[k].shape;
  c.save();c.translate(cx,cy);c.lineJoin='round';
  if(lit)radial(c,0,0,r*2.35,tint,reduce?'76':'ed');
  else if(!reduce)radial(c,0,0,r*1.68,tint,'43');
  c.fillStyle=lit?tint+'ad':ink.ink+'af';
  const size=r*(lit&&!reduce?.88:.94);
  cut(c,m,kind,size,'fill');
  c.lineWidth=compact?.8:lit?2.6:1.45;c.strokeStyle=lit?ink.ice:tint;
  cut(c,m,kind,size,'stroke');
  if(!compact){
    c.lineWidth=1;c.strokeStyle=tint+'7d';cut(c,m,kind,size*.81,'stroke');
  }
  filigree(c,m,r*1.04,lit?ink.ice:tint,compact?.92:Math.max(1.2,r*.044));
  if(!compact){
    c.beginPath();c.arc(0,0,r*.26,0,TAU);
    c.fillStyle=tint+'4f';c.fill();c.strokeStyle=tint+'b8';c.lineWidth=1;c.stroke();
  }
  star(c,0,0,r*(lit?.6:.32),ink.ice);c.restore();
}
export function burst(c,x,y,rad,s,p,tint,quiet){
  const m=etching(s.source);
  c.save();c.translate(x,y);c.globalCompositeOperation='screen';
  const q=1-(1-p)**3;
  if(quiet){
    c.beginPath();c.arc(0,0,rad*(1+q*.2),0,TAU);c.strokeStyle=tint;c.lineWidth=2;c.stroke();c.restore();return;
  }
  radial(c,0,0,rad*(1.4+q*.78),tint,'d9');
  // Short strokes shoot outwards in the lower half of the hit area.
  // Keep approaching notes clear even when a chord is struck.
  if(rad>16){
    const span=rad*(.72+q*1.27);
    c.save();c.globalAlpha*=.68*(1-p);
    for(const side of [-1,1]){
      const ribbon=c.createLinearGradient(0,0,side*span,0);
      ribbon.addColorStop(0,ink.ice);ribbon.addColorStop(.38,tint);ribbon.addColorStop(1,tint+'00');
      c.beginPath();c.moveTo(0,0);c.quadraticCurveTo(side*span*.65,rad*.29,side*span,rad*.6);
      c.quadraticCurveTo(side*span*.43,rad*.11,0,rad*.26);
      c.fillStyle=ribbon;c.fill();
    }
    c.restore();
  }
  c.save();c.rotate(q*m.spin);
  filigree(c,m,rad*(.86+.81*q),tint,2.5*(1-p)+.4);
  c.lineWidth=2.5*(1-p)+.5;c.strokeStyle=ink.ice;
  if(s.burst==='prism'){
    cut(c,m,'signature',rad*(1+q*.89),'stroke');
  }else if(s.burst==='bloom'){
    shape(c,'petal',rad*(1+q*.92));c.stroke();
  }else if(s.burst==='streak'){
    c.beginPath();c.ellipse(0,0,rad*(1+q*1.55),rad*.25,-.08,0,TAU);c.stroke();
  }else{
    c.beginPath();c.arc(0,0,rad*(1+q),0,TAU);c.stroke();
  }
  c.restore();
  const reach=rad*(1+q*1.17);
  for(let i=0;i<Math.min(6,m.repeat+1);i++){
    const angle=i*TAU/Math.min(6,m.repeat+1)+m.spin*q;
    star(c,Math.cos(angle)*reach,Math.sin(angle)*reach,rad*.2,ink.ice,angle);
  }
  for(let j=0;j<s.particles;j++){
    const a=j*2.4+m.spin*(2+q);
    const cx=Math.cos(a)*q*rad*1.65,cy=(-1.45+Math.sin(a)*1.22)*q*rad;
    if(j===0||j===2)thread(c,m,cx,cy,rad*.017,ink.ice,1.3,a);
    else star(c,cx,cy,rad*.17,ink.ice,a);
  }
  c.restore();
}
