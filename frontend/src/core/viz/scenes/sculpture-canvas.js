// Same projection and motion for a low-power device or a lost WebGL context.
import {clamp} from './timeline.js';

const tint=(c,k)=>'rgb('+c.map(v=>Math.round(clamp(v*k)*255)).join(',')+')';
function shape(c,ps,fill){
  c.beginPath();
  for(const [x,y] of ps)c.lineTo(x,y);
  c.closePath();c.fillStyle=fill;c.fill();
}
const vertices=[[-1,-1,-1],[1,-1,-1],[1,1,-1],[-1,1,-1],[-1,-1,1],[1,-1,1],[1,1,1],[-1,1,1]];
const surfaces=[[0,4,7,3],[1,2,6,5],[0,1,5,4],[2,3,7,6],[0,3,2,1],[4,5,6,7]];
function box(c,b,cam,stone,trim){
  const {x,y,z,hx,hy,hz}=b,co=Math.cos(b.angle||0),si=Math.sin(b.angle||0);
  const lift=(b.radius||0)*(Math.abs(si)+Math.abs(co)-1);
  const p=(u,v,w)=>cam.project(x+u*co-v*si,y+lift+u*si+v*co,z+w);
  const points=vertices.map(([u,v,w])=>p(u*hx,v*hy,w*hz));
  const color=b.kind===2?b.rgb:stone.map((v,i)=>v+(b.rgb[i]-v)*b.energy*.48);
  const view=[-cam.b*cam.c*co+cam.d*si,cam.b*cam.c*si+cam.d*co,cam.a*cam.c];
  const light=[-.46*co+.83*si,.46*si+.83*co,-.52];
  surfaces.forEach((face,i)=>{
    const dir=i%2===1?1:-1;
    if(view[i>>1]*dir<=0)return;
    const ps=face.map(j=>points[j]);
    const k=.68+.53*Math.max(0,light[i>>1]*dir);
    const g=c.createLinearGradient(...ps[0],...ps[2]);
    g.addColorStop(0,tint(color,k*.94));g.addColorStop(1,tint(color,k*1.07));
    shape(c,ps,g);
    c.strokeStyle='rgba(255,246,216,.35)';c.lineWidth=Math.max(.5,cam.scale*.01);c.stroke();
  });
  if(b.kind!==1)return;
  const lip=(u,v)=>[p(-hx,u,-hz),p(-hx,u,hz),p(hx,u,hz),p(hx,v,hz),p(-hx,v,hz),p(-hx,v,-hz)];
  shape(c,lip(hy-.10,hy-.13),trim);
  shape(c,lip(hy-.132,hy-.174),'rgba(36,19,12,.15)');
  shape(c,lip(.084-hy,-hy),'rgba(19,16,15,.22)');
  if(b.contactDepth && Math.abs(b.contactX)<b.hx){
    const [cx,cy]=p(b.contactX,b.hy,0);
    c.save();shape(c,[points[2],points[3],points[7],points[6]],'transparent');c.clip();
    c.translate(cx,cy);c.rotate(-.27);
    c.scale(b.contactWidth*cam.scale*1.48,b.contactDepth*cam.scale*1.11);
    const shade=c.createRadialGradient(0,0,0,0,0,1);
    shade.addColorStop(.32,'rgba(20,10,10,'+(.4*Math.exp(-3*Math.abs(b.lift)))+')');
    shade.addColorStop(1,'rgba(20,10,10,0)');c.fillStyle=shade;
    c.fillRect(-1,-1,2,2);c.restore();
  }
}
export function renderFallback(c,{cam,style,blocks,plinths,background}){
  const stone=[[.96,.9,.81],[.66,.4,.26],[.33,.39,.46]][style];
  if(!background){
    const g=c.createLinearGradient(0,0,cam.width,cam.height);
    g.addColorStop(0,tint(stone,.76));g.addColorStop(.53,tint(stone,.98));g.addColorStop(1,tint(stone,.69));
    c.fillStyle=g;c.fillRect(0,0,cam.width,cam.height);
  }
  const trim=style===2?'#a8b2b4':'#c4a074';
  function shadow(b,dist,alpha) {
    const {x,z,hx,hz}=b;
    const px=cam.project;
    shape(c,[px(x-hx,0,z-hz),px(x+hx,0,z-hz),px(x+hx+dist,0,z-hz+dist),
      px(x+hx+dist,0,z+hz+dist),px(x-hx+dist,0,z+hz+dist),px(x-hx,0,z+hz)],'rgba(41,25,19,'+alpha+')');
  }
  for(let i=0;i<plinths;i++){
    shadow(blocks[i],blocks[i].hy*.88,.15);shadow(blocks[i],.14,.18);
  }
  const order=blocks.slice(0,-1).sort((a,b)=>a.z-b.z||a.kind-b.kind||b.x-a.x);
  for(const b of order)box(c,b,cam,stone,trim);
}
