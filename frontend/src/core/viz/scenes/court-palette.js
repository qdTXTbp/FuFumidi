// Atmospheric colours are sRGB swatches. All foreground lighting, stone and
// clouds derive from the same palette as the sky, including between day phases.
import { clamp, smooth, mix, lower } from './timeline.js';

const phases = ['dawn', 'day', 'sunset', 'night'];
const colors = {
  blue:  ['#38447f','#155a9e','#403875','#070d28'],
  mid:   ['#df8e97','#68b6df','#df656a','#244276'],
  haze:  ['#ffebbb','#fffbda','#ffcf85','#a5bbed'],
  air:   ['#9d90bf','#76bbd9','#c0879f','#344a77'],
  cloud: ['#fce1bf','#fff8e8','#ffa272','#6c81b1'],
  rain:  ['#736c9d','#4584ac','#804873','#172645'],
  far:   ['#ae779b','#6da1c7','#b76979','#324376'],
  ridge: ['#534b7d','#366689','#64385b','#172348'],
  pine:  ['#34355d','#163e58','#472640','#0d1736'],
  night: ['#382e50','#223851','#3c2841','#07122a'],
  roof:  ['#403859','#245777','#53304b','#111938'],
  teal:  ['#7e89a1','#64b9bc','#985173','#295083'],
  stone: ['#a07889','#7698a5','#966275','#354669'],
  light: ['#ffd99e','#ffeac2','#ffa35a','#8eb5e5'],
  wall:  ['#e6ab93','#dfceba','#df8460','#4b698f'],
  floor: ['#ecbcc0','#c3d9e2','#da8e7f','#415f8c'],
  rim:   ['#fff2c8','#ffffe8','#ffdd95','#cceaff'],
  gold:  ['#c7874e','#cc9857','#df752b','#887044'],
  lamp:  ['#ffc870','#ffe0ad','#ffaf44','#ffd78d'],
};
const palettes=phases.map((_,i)=>Object.fromEntries(Object.entries(colors).map(([k,cs])=>[k,cs[i]])));

export function shade(from,to,t) {
  const a=parseInt(from.slice(1),16), b=parseInt(to.slice(1),16);
  const channel=s=>Math.round(mix((a>>>s)&255,(b>>>s)&255,t));
  return '#'+((1<<24)|(channel(16)<<16)|(channel(8)<<8)|channel(0)).toString(16).slice(1);
}

export function daylight(tl,sec,timeOfDay,reducedMotion) {
  const fixed=phases.indexOf(timeOfDay);
  if(fixed>=0) return fixed;
  if(reducedMotion) return 1;
  // Adjacent phrases share the same light at their boundary. The clock still
  // advances through holds and rests even when there are no new onsets.
  const duration=Math.max(1,tl.duration);
  const p=tl.phrases, j=lower(p,sec);
  const t=j&&j<p.length?mix(p[j-1].start,p[j].start,
    smooth((sec-p[j-1].start)/Math.max(1e-8,p[j].start-p[j-1].start))):sec;
  const u=clamp(mix(sec,t,.28)/duration);
  return smooth((u-.07)/.23)+smooth((u-.34)/.22)+smooth((u-.6)/.22);
}
export function palette(k) {
  const i=Math.floor(k), a=palettes[i], b=palettes[i+1];
  if(!b||k===i) return a;
  const out={};
  for(const key in a) out[key]=shade(a[key],b[key],k-i);
  return out;
}

export const tau=2*Math.PI;
export function fill(c,x,y,w,h,col) { c.fillStyle=col;c.fillRect(x,y,w,h); }
export function linear(c,x0,y0,x1,y1,...cols) {
  const g=c.createLinearGradient(x0,y0,x1,y1);
  for(let i=0;i<cols.length;i++)g.addColorStop(i/(cols.length-1),cols[i]);
  return g;
}
export function halo(c,x,y,r,color,fade=color+'00') {
  const g=c.createRadialGradient(x,y,0,x,y,r);
  g.addColorStop(0,color);g.addColorStop(1,fade);
  fill(c,x-r,y-r,2*r,2*r,g);
}
export function oval(c,x,y,rx,ry,col) {
  c.beginPath();c.ellipse(x,y,rx,ry,0,0,tau);
  c.fillStyle=col;c.fill();
}
export function polygon(c,color,...points) {
  c.beginPath();c.moveTo(...points[0]);
  for(let i=1;i<points.length;i++)c.lineTo(...points[i]);
  c.closePath();c.fillStyle=color;c.fill();
}
export function line(c,color,width,...points) {
  c.beginPath();c.moveTo(...points[0]);
  for(let i=1;i<points.length;i++)c.lineTo(...points[i]);
  c.strokeStyle=color;c.lineWidth=width;c.stroke();
}
