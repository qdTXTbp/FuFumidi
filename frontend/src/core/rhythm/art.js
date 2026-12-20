// Original vector scenery shared between the score covers, map and stage.
// Backgrounds are rendered on resize or cue changes, never rebuilt per frame.
import { RHYTHM_SCENES as palettes, RHYTHM_INK as paint } from '../palette.js';
export const colors=key=>palettes[key]||palettes.sky;
function poly(c,points,color) {
  c.beginPath();for(const [i,[x,y]] of points.entries()) i?c.lineTo(x,y):c.moveTo(x,y);
  c.closePath();c.fillStyle=color;c.fill();
}
function line(c,color,w,...values) {
  c.strokeStyle=color;c.lineWidth=w;c.beginPath();c.moveTo(values[0],values[1]);
  for(let i=2;i<values.length;i+=2)c.lineTo(values[i],values[i+1]);
  c.stroke();
}
function dot(c,x,y,r,color){
  c.fillStyle=color;c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.fill();
}
function rect(c,x,y,w,h,color){c.fillStyle=color;c.fillRect(x,y,w,h);}
function sail(c,x,y,s,ink,lit){
  c.save();c.translate(x,y);c.scale(s,s);
  poly(c,[[-48,0],[52,0],[34,13],[-32,13]],ink);
  line(c,ink,2,1,-101,1,0);
  poly(c,[[-3,-91],[-44,-9],[-3,-7]],paint.sailLight);
  poly(c,[[5,-80],[10,-9],[49,-3]],paint.sailShade);
  poly(c,[[5,-99],[32,-92],[5,-86]],lit);
  line(c,lit,2,-34,4,39,4);
  c.restore();
}
function tower(c,x,y,s,ink,lit){
  c.save();c.translate(x,y);c.scale(s,s);
  poly(c,[[-25,0],[-11,-104],[11,-104],[24,0]],paint.stone);
  for(const [i,w] of [14,18,22].entries()){
    const q=-86+i*32;
    poly(c,[[-w,q],[w,q-9],[w+2,q+4],[-w-2,q+14]],ink);
  }
  rect(c,-21,-108,42,5,ink);rect(c,-12,-128,24,19,lit);
  for(const dx of [-13,0,13])line(c,ink,2,dx,-128,dx,-108);
  poly(c,[[-18,-127],[0,-146],[18,-127]],ink);
  line(c,ink,2,0,-142,0,-158);dot(c,0,-157,3,lit);
  poly(c,[[-8,-117],[-276,-151],[-276,-80]],lit+'48');
  poly(c,[[8,-117],[178,-94],[178,-142]],lit+'40');
  rect(c,-6,-16,12,16,ink);c.restore();
}
function hall(c,x,y,s,ink,light){
  c.save();c.translate(x,y);c.scale(s,s);
  for(let i=-2;i<=2;i++){
    const a=i*31, top=-94+Math.abs(i)*16;
    rect(c,a-15,top,30,-top,paint.tower);dot(c,a,top,15,ink);
    rect(c,a-9,top+22,18,-top-23,ink);dot(c,a,top+22,9,ink);
    rect(c,a-5,top+23,10,-top-25,light);dot(c,a,top+23,5,light);
    line(c,light,1.3,a,top-15,a,top-26);dot(c,a,top-26,2.5,light);
  }
  rect(c,-86,-3,172,6,ink);c.restore();
}
function mountains(c,x,y,s,ink,light){
  c.save();c.translate(x,y);c.scale(s,s);
  for(const [dx,h] of [[52,81],[-44,100],[0,148]]){
    poly(c,[[dx-70,0],[dx,-h],[dx+81,0]],ink);
    poly(c,[[dx,-h],[dx+81,0],[dx+15,0]],paint.frost);
    poly(c,[[dx-19,-h*.73],[dx,-h],[dx+22,-h*.73],[dx+3,-h*.82],[dx-4,-h*.78]],paint.snow);
  }
  rect(c,-16,-26,32,26,light);poly(c,[[-35,-25],[0,-48],[36,-25]],ink);
  c.restore();
}
export function vista(c,w,h,scene='sky',map=false) {
  const [night,blue,light,sea,ink]=colors(scene);
  const horizon=h*.68,scale=Math.min(w/360,h/260);
  c.save();
  let grad=c.createLinearGradient(0,0,0,horizon);
  grad.addColorStop(0,night);grad.addColorStop(.65,blue);grad.addColorStop(1,light);
  rect(c,0,0,w,horizon+1,grad);
  let state=3313;
  const random=()=>((state=state*48271%2147483647)/2147483647);
  for(let i=0;i<82;i++)dot(c,w*random(),h*.55*random(),(random()*1.35+.2)*scale,paint.star);
  const sx=w*(map?.48:.68),sy=h*.4;
  const disc=scale*(map?36:54);
  const glow=c.createRadialGradient(sx,sy,disc*.5,sx,sy,disc*2.4);
  glow.addColorStop(0,light+'b0');glow.addColorStop(1,light+'00');
  dot(c,sx,sy,disc*2.4,glow);dot(c,sx,sy,disc,light);
  for(let i=0;i<18;i++){
    const x=random()*w,y=h*(.26+random()*.35);
    c.fillStyle=paint.cloud;c.beginPath();c.ellipse(x,y,w*(.06+random()*.11),h*.009,0,0,2*Math.PI);c.fill();
  }
  for(let row=0;row<3;row++){
    const path=[[0,horizon]];
    for(let j=0;j<=24;j++)path.push([w*j/24,horizon-h*(.03+random()*.18)*(1-row*.24)]);
    path.push([w,horizon]);
    poly(c,path,ink+['34','52','76'][row]);
  }
  grad=c.createLinearGradient(0,horizon,0,h);
  grad.addColorStop(0,blue);grad.addColorStop(1,ink);rect(c,0,horizon,w,h-horizon,grad);
  for(let i=0;i<126;i++){
    const x=random()*w, y=horizon+random()*(h-horizon);
    rect(c,x,y,(.006+random()*.08)*w,random()*1.7+.5,Math.abs(x-sx)<disc*.72?light+'af':paint.reflection);
  }
  if(map){
    const a=Math.min(w/800,h/325);
    for(const [i,k] of [sail,hall,mountains,tower].entries()){
      const x=w*(.135+i*.244),y=h*(i%2?.59:.71);
      poly(c,[[x-80*a,y+4*a],[x-15*a,y-12*a],[x+87*a,y+3*a],[x+32*a,y+14*a],[x-44*a,y+13*a]],ink);
      k(c,x,y,a*(i===0?1.16:.88),ink,light);
    }
  }else{
    const x=w*.72;
    if(['night','radio','rain','pixel'].includes(scene)){
      for(let i=0;i<26;i++){
        const buildingX=w*i/25;
        const bh=(36+random()*68)*scale;
        rect(c,buildingX,horizon-bh,w/25+1,bh,ink);
        for(let j=4;j<bh-2;j+=7*scale)if(random()>.42)
          rect(c,buildingX+4*scale,horizon-bh+j,w/58,2*scale,light);
      }
      if(scene==='night'){
        rect(c,0,h*.72,w,8*scale,ink);
        for(let i=0;i<4;i++){rect(c,x+(i-2)*46*scale,h*.72-20*scale,45*scale,20*scale,paint.shell);
          rect(c,x+(i-2)*46*scale+4*scale,h*.72-16*scale,37*scale,7*scale,ink);}
      }
      if(scene==='radio'){
        const y=horizon-122*scale;
        line(c,ink,4*scale,x-29*scale,horizon,x,y,x+29*scale,horizon);
        for(let r=1;r<4;r++){
          c.strokeStyle=light;c.lineWidth=2*scale;c.beginPath();c.arc(x,y,14*r*scale,-2.7,-.44);c.stroke();
        }dot(c,x,y,4*scale,light);
      }
    }else {
      if(['reed','storm'].includes(scene))mountains(c,x,horizon,scale,ink,light);
      else if(scene==='glass')hall(c,x,horizon,scale,ink,light);
      else if(['beam','tide'].includes(scene))tower(c,x,horizon,scale,ink,light);
      else sail(c,x,horizon,scale,ink,light);
      const sx2=w*(scene==='tide'?.52:.25);
      sail(c,sx2,h*.81,scale*.49,ink,light);
    }
    if(scene==='rain'||scene==='storm')for(let i=0;i<74;i++){
      const x=random()*w,y=random()*h;
      line(c,paint.rain,1,x,y,x-6*scale,y+15*scale);
    }
    if(scene==='reed')for(let j=0;j<6;j++){
      const x=w*(.92+.06*random());
      line(c,ink,2*scale,x,h,x-12*scale,j*19*scale);
      for(let k=0;k<4;k++){const y=h*(.2+.7*random());poly(c,[[x,y],[x-23*scale,y-27*scale],[x-5*scale,y-22*scale]],ink);}
    }
  }
  c.restore();
}
