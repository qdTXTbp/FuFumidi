import { clamp, randomAt } from './timeline.js';
import { tau, fill, linear, halo, oval, polygon, line, shade } from './court-palette.js';

function band(c,x,y,w,h,a,b,d) {
  fill(c,x,y,w,h,a);
  fill(c,x,y,w,.23*h,b);
  fill(c,x,y+h*.8,w,h*.2,d);
}

// The soffit, keystone, pier and springing share the very same ellipse. Scale
// each span in its own local frame, so adjacent sections meet on the deck.
export function arch(c,x,y,width,depth,p,lod,near=false) {
  const span=width*.5, height=depth*.7;
  c.save();c.translate(x,y);
  const side=near?p.night:p.ridge;
  const edge=near?p.gold:p.wall;
  const fall=near?p.ridge:p.air;
  function vault(d,color) {
    c.beginPath();
    c.moveTo(-span,depth);c.lineTo(-span,-.5);c.lineTo(span+.25,-.5);
    c.lineTo(span+.25,depth);c.lineTo(span*.84+d,depth);
    c.ellipse(d,height,span*.84,height*.83,0,0,-Math.PI,true);
    c.lineTo(-span*.84+d,depth);c.closePath();
    c.fillStyle=color;c.fill();
  }
  vault(span*.074,side);
  vault(0,linear(c,0,0,0,depth,side,p.stone,fall));
  c.beginPath();c.ellipse(0,height,span*.86,height*.86,0,Math.PI,2*Math.PI);
  c.strokeStyle=edge;c.lineWidth=.052*span;c.stroke();
  if(lod>1){
    c.beginPath();c.ellipse(0,height,span*.93,height*.96,0,Math.PI,2*Math.PI);
    c.strokeStyle=p.light;c.lineWidth=.013*span;c.stroke();
    if(near) for(let i=1;i<16;i++){
      const a=Math.PI*(1+i/16);
      line(c,p.night+'99',.8,[span*.88*Math.cos(a),height*(1+.9*Math.sin(a))],
        [span*.94*Math.cos(a),height*(1+.97*Math.sin(a))]);
    }
    polygon(c,edge,[-span*.076,0],[span*.076,0],[span*.045,height*.184],[-span*.045,height*.184]);
    polygon(c,p.rim,[-span*.076,0],[-span*.034,0],[0,height*.178],[-span*.045,height*.184]);
  }
  const post=span*.31;
  const leg=near?depth*3.8:depth*7;
  fill(c,-span-post/2,0,post,leg,linear(c,-span-post/2,0,-span+post/2,0,p.wall,p.stone,side));
  fill(c,-span-post*.31,height*.99,post*.1,leg-height,p.light+'99');
  if(lod>1)fill(c,-span-post*.12,height*.99,post*.1,leg-height,side+'77');
  band(c,-span-post*.67,height*.92,post*1.34,depth*.09,edge,p.light,side);
  band(c,-span-post*.64,-depth*.012,post*1.28,depth*.11,p.stone,p.wall,side);
  c.restore();
}

function arcade(c,W,x,y,size,slope,p,lod) {
  c.save();
  c.transform(1,slope,0,1,x,y-slope*W*.5);
  const n=Math.ceil(W/size);
  for(let i=-3;i<n+3;i++)arch(c,(i+.5)*size,0,size,size*.94,p,lod);
  const w=(n+6)*size;
  band(c,-3*size,-size*.08,w,size*.1,p.wall,p.light,p.ridge);
  if(lod>1){
    for(let j=-22;j<(n+3)*7;j++){
      const s=size*.021;
      fill(c,j*size/7,-size*.172,s,size*.1,p.wall);
      fill(c,j*size/7,-size*.172,s*.29,size*.1,p.rim);
    }
    band(c,-3*size,-size*.19,w,size*.024,p.wall,p.rim,p.ridge);
  }
  c.restore();
}

// Lantern towers: attenuated octagonal drums, lancet windows, copper ribs.
function belvedere(c,x,y,s,p,lod,variant=0) {
  c.save();c.translate(x,y);c.scale(s,s);
  const lamp=variant===2?p.rim:p.lamp;
  const pillar=linear(c,-21,0,21,0,p.light,p.wall,p.stone,p.ridge);
  fill(c,-20,-93,40,93,pillar);
  polygon(c,p.stone,[-31,0],[-20,-78],[-14,-80],[-14,0]);
  polygon(c,p.ridge,[28,0],[20,-78],[14,-80],[14,0]);
  for(const x of [-13,0,13]){
    const w=x?5:7;
    polygon(c,p.roof,[x-w*.5,-15],[x-w*.5,-61],[x,-67],[x+w*.5,-61],[x+w*.5,-15]);
    fill(c,x-w*.31,-58,w*.35,41,lamp);
    if(lod>1)for(let i=0;i<3;i++)fill(c,x-w*.5,-48+i*12,w,1.65,p.roof);
  }
  band(c,-27,-91,54,9,p.stone,p.rim,p.ridge);
  band(c,-24,-81,48,3,p.gold,p.light,p.ridge);
  fill(c,-17,-127,34,36,p.roof);
  for(const col of [-19,-9,1,11]){
    fill(c,col,-126,4,35,col<1?p.wall:p.stone);
    fill(c,col,-126,1.2,35,p.light);
    polygon(c,lamp,[col+4.75,-98],[col+4.75,-115],[col+7,-122],[col+9,-115],[col+9,-98]);
  }
  band(c,-24,-131,46,6,p.wall,p.rim,p.gold);
  const peak=variant===1?-197:variant===2?-160:-174;
  const top=linear(c,-23,-130,18,-148,p.teal,p.roof,p.night);
  c.beginPath();c.moveTo(-25,-131);
  c.bezierCurveTo(-20,-148,-6,peak+25,0,peak);
  c.bezierCurveTo(4,peak+25,18,-149,25,-131);
  c.closePath();c.fillStyle=top;c.fill();
  if(lod>1)for(const dx of [-24,-10,4,18]){
    c.beginPath();c.moveTo(dx,-131);c.quadraticCurveTo(dx*.33,-149,0,peak);
    c.lineWidth=1;c.strokeStyle=dx<0?p.light:p.gold;c.stroke();
  }
  line(c,p.light,1.4,[0,peak+6],[0,peak-19]);
  oval(c,0,peak-3,3.5,3.5,p.gold);
  band(c,-25,-134,50,3,p.gold,p.light,p.ridge);
  if(lod===3)halo(c,1,-111,37,lamp+(variant===2?'69':'3f'),lamp+'00');
  c.restore();
}
function rotunda(c,p,lod) {
  fill(c,-61,-85,122,86,p.roof);
  for(let j=-4;j<4;j++){
    const x=j*15;
    polygon(c,p.teal,[x,-13],[x,-64],[x+8,-77],[x+15,-64],[x+15,-13]);
    polygon(c,p.lamp,[x+5,-17],[x+5,-63],[x+9,-69],[x+12,-63],[x+12,-17]);
    fill(c,x,-82,6,84,j<0?p.wall:p.stone);fill(c,x,-82,1.25,83,p.rim);
    if(lod>1)fill(c,x+4,-49,9,3,p.roof);
  }
  for(const [y,w] of [[-89,143],[-95,138],[-98,125],[-105,123]])
    band(c,-w/2,y,w,6,p.wall,p.rim,p.roof);
  const tiles=linear(c,-51,-147,54,-106,p.teal,p.roof,p.night);
  c.beginPath();c.ellipse(0,-105,61,55,0,Math.PI,tau);c.fillStyle=tiles;c.fill();
  const steps=lod===3?6:3;
  for(let j=-steps;j<=steps;j++){
    c.beginPath();c.moveTo(j*61/steps,-105);
    c.bezierCurveTo(j*61/steps,-134,j*35/steps,-159,0,-160);
    c.lineWidth=j===-steps?2:1;c.strokeStyle=j<=0?p.light:p.gold;c.stroke();
  }
  if(lod===3)halo(c,0,-47,70,p.lamp+'6d',p.lamp+'00');
  belvedere(c,0,-149,.24,p,lod,2);
  for(let j=-2;j<=2;j++){
    const w=144+8*(j+2);
    band(c,-w*.5,j*4-8,w,5,p.wall,p.light,p.roof);
  }
}
function cliff(c,x,y,s,p,lod,type) {
  c.save();c.translate(x,y);c.scale(s,s);
  const shade=linear(c,0,0,0,210,p.ridge,p.pine,p.stone+'11');
  polygon(c,shade,[-139,2],[137,2],[111,67],[80,73],[50,129],[20,130],
    [-16,203],[-32,149],[-72,101],[-80,66],[-110,64]);
  for(let i=-6;i<=6;i++){
    const x=i*20, len=(.5+randomAt(i,11)*.56)*(177-Math.abs(x));
    polygon(c,i%2?p.roof:p.ridge,[x-15,1],[x+15,1],[x+9,len*.68],[x*.68,len]);
    if(lod>1)polygon(c,p.wall+'65',[x-12,1],[x-7,0],[x*.68,len*.91]);
  }
  if(type===1){
    belvedere(c,-55,0,.76,p,lod,1);belvedere(c,42,0,1.02,p,lod);
    belvedere(c,0,0,1.48,p,lod,1);
  } else {
    belvedere(c,-71,0,1.32,p,lod,1);belvedere(c,76,0,1.14,p,lod);
    rotunda(c,p,lod);
  }
  for(let i=-6;i<=6;i++) {
    const x=i*19,h=(10+randomAt(i,7)*30)*(Math.abs(i)>.2?1:.4);
    if(Math.abs(i)<3)continue;
    polygon(c,p.pine,[x-7,-6],[x,-h-10],[x+7,-6]);
    polygon(c,p.teal,[x-7,-6],[x,-h-10],[x,-6]);
  }
  band(c,-141,-6,282,10,p.stone,p.rim,p.ridge);
  band(c,-119,4,238,5,p.gold,p.wall,p.ridge);
  // Falls fade into mist before reaching the performers.
  if(lod>1){
    const fall=linear(c,0,-5,0,224,p.rim+'cf',p.air+'7c',p.air+'00');
    for(const x of [-85,-80,-73,62,65])fill(c,x,-5,x===-80?5:2,226,fall);
  }
  c.restore();
}

// Distant hillsides, stone viaducts and floating islands each respond to a
// different fraction of the same camera displacement.
export function arcadeScene(c,W,p,k,t,pan,lod,clouds,background) {
  const f=clamp(W/1200,.59,.99);
  if(!background) {
    c.save();
    c.globalAlpha=.56;
    if(lod>1)cliff(c,.51*W+pan*.27,251,.23*f,p,lod,1);
    cliff(c,.06*W+pan*.33,309,.43*f,p,lod,0);
    arcade(c,W,pan*.41,338,91*f,-.081,p,lod>1?2:1);
    c.restore();
    clouds.paint(c,W,k,364,221,202+t*5.25+pan*.46,.84,.87);
  }
  c.save();
  if(background)c.globalAlpha=.73;
  const side=W*.801+pan*.5;
  cliff(c,side,297,.94*f,p,lod,0);
  cliff(c,W*.115+pan*.55,385,.79*f,p,lod,1);
  if(lod>1)cliff(c,W*.959+pan*.49,281,.43*f,p,lod,1);
  arcade(c,W,pan*.64,427,184*f,-.077,p,lod);
  c.restore();
  const mist=shade(p.air,p.cloud,.35);
  fill(c,0,356,W,544,linear(c,0,356,0,646,mist+'00',mist+(background?'4b':'92'),mist+(background?'6e':'ff')));
  clouds.paint(c,W,k,525,202,406+t*10.1+pan*.69,background?.4:.83);
}
