// Shared drawing primitives. All literal colours are resolved by palette.js.
// The cache accepts static paths from this module and authored symbols only.
import { RHYTHM_INK } from '../palette.js';
const paths=new Map();
export const TAU=Math.PI*2;
export const snow=RHYTHM_INK.snow,ivory=RHYTHM_INK.sailLight,navy=RHYTHM_INK.ink;
export function mix(a,b,t=.5){
  const s=parseInt(a.slice(1,7),16),v=parseInt(b.slice(1,7),16);
  const n=k=>Math.round(((s>>k)&255)*(1-t)+((v>>k)&255)*t);
  return '#'+((1<<24)|(n(16)<<16)|(n(8)<<8)|n(0)).toString(16).slice(1);
}
export function path(value){
  if(!paths.has(value))paths.set(value,new Path2D(value));
  return paths.get(value);
}
export function paint(c,form,fill,edge,lw=1){
  if(typeof form==='string')form=path(form);
  if(fill){c.fillStyle=fill;c.fill(form);}
  if(edge){c.strokeStyle=edge;c.lineWidth=lw;c.stroke(form);}
}
export function oval(c,x,y,rx,ry,fill,edge,lw=1,rotation=0){
  c.beginPath();c.ellipse(x,y,Math.abs(rx),Math.abs(ry),rotation,0,TAU);
  if(fill){c.fillStyle=fill;c.fill();}
  if(edge){c.strokeStyle=edge;c.lineWidth=lw;c.stroke();}
}
export function spark(c,x,y,r,tint,tilt=0){
  c.save();c.translate(x,y);c.rotate(tilt);c.scale(r,r);
  paint(c,'M0 -1Q.13 -.13 .8 0Q.13 .13 0 1Q-.13 .13 -.8 0Q-.13 -.13 0 -1Z',tint);
  c.restore();
}
export function rotate(c,count,draw,angle=0){
  c.save();if(angle)c.rotate(angle);
  for(let i=0;i<count;i++){draw(i);c.rotate(TAU/count);}
  c.restore();
}
export function glow(c,x,y,rx,ry,tint){
  c.save();c.translate(x,y);c.scale(rx,ry);
  const g=c.createRadialGradient(0,0,0,0,0,1);
  g.addColorStop(0,tint);g.addColorStop(1,tint.slice(0,7)+'00');
  c.fillStyle=g;c.fillRect(-1,-1,2,2);c.restore();
}
export function gradient(c,x1,y1,x2,y2,...colors){
  const g=c.createLinearGradient(x1,y1,x2,y2);
  colors.forEach((color,i)=>Array.isArray(color)?g.addColorStop(color[0],color[1]):g.addColorStop(i/(colors.length-1),color));
  return g;
}
export function rng(seed){
  let i=seed|0;
  return ()=>((i=Math.imul(i,1664525)+1013904223|0)>>>0)/4294967296;
}
