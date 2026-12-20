import { RHYTHM_INK as paint } from '../palette.js';
import { noteName, clamp, lowerBound, beatTime } from './score.js';
import { keyForTarget, PAD_TEXT, padHint, pianoKeys } from './input.js';
import { vista, colors } from './art.js';

export const laneWidth=w=>Math.min(w*.88,760);
const CYAN=paint.cyan,GOLD=paint.gold,ICE=paint.ice;
const hues=[paint.laneA,paint.laneB,paint.laneC,paint.laneD];
function round(c,x,y,w,h,r,color){
  c.beginPath();c.roundRect(x,y,w,h,r);c.fillStyle=color;c.fill();
}
function dot(c,x,y,r,col) {
  c.fillStyle=col;c.beginPath();c.arc(x,y,r,0,2*Math.PI);c.fill();
}
function text(c,x,y,value,size,col=ICE){
  c.fillStyle=col;c.font='600 '+size+'px "Microsoft YaHei UI",system-ui,sans-serif';c.textAlign='center';c.textBaseline='middle';c.fillText(value,x,y);
}
function line(c,xa,ya,xb,yb,w,color) {
  c.strokeStyle=color;c.lineWidth=w;c.beginPath();c.moveTo(xa,ya);c.lineTo(xb,yb);c.stroke();
}
function point(c,x,y,r,fill) {
  c.save();c.translate(x,y);c.rotate(Math.PI/4);round(c,-r,-r,2*r,2*r,2,fill);c.restore();
}
// A small original tern conducts the next attack. The wing turns at the shoulder
// and the end of the baton follows the beat instead of a fixed loop.
function tern(c,x,y,s,beat,action,hit,lean){
  c.save();c.translate(x,y-(action==='jump'?Math.abs(Math.sin(beat))*12+hit*10:0)*s);c.scale(s,s);
  c.rotate(action==='bow'?.24:lean*.07);
  c.fillStyle=paint.coat;c.beginPath();c.ellipse(0,5,21,26,0,0,Math.PI*2);c.fill();
  c.fillStyle=ICE;c.beginPath();c.ellipse(1,4,15,22,0,0,Math.PI*2);c.fill();
  dot(c,0,-18,20,ICE);dot(c,6,-20,3,paint.coat);
  line(c,18,-17,27,-15,5,GOLD);
  for(const side of [-1,1]){
    c.save();c.translate(side*15,1);c.rotate(side*(.38+Math.sin(beat)*(action==='idle'?.13:.55)+hit*.65));
    c.fillStyle=paint.coatLight;c.beginPath();c.ellipse(side*12,0,16,7,0,0,Math.PI*2);c.fill();
    if(side>0){line(c,18,1,41,-28,2.4,GOLD);dot(c,41,-28,2.6,ICE);}
    c.restore();
  }
  point(c,0,-2,5,GOLD);line(c,-20,-34,12,-40,4,paint.body);point(c,-9,-43,8,paint.fold);c.restore();
}

function targetLabel(t,sim,keys,octave){
  const pitched=sim.mode==='perform'&&sim.rule!=='rhythm';
  if(t.kind==='pedal')return sim.options.device==='keyboard'?'⇧':sim.options.device==='pad'?'RB':'♩';
  if(sim.options.device==='keyboard')return keyForTarget(t,pitched,octave,keys);
  if(sim.options.device==='pad')return pitched&&!t.extra?padHint(t.pitch,octave):PAD_TEXT[t.lane];
  if(sim.options.device==='midi')return pitched&&!t.extra?noteName(t.pitch):['C','D','E','F'][t.lane];
  return pitched&&!t.extra?noteName(t.pitch):String(t.lane+1);
}
function impulses(c,w,h,show,sim,near){
  const intensity=sim.last?clamp(1-(sim.now-sim.last.at)/420,0,1):0;
  if(show.effect==='none'||sim.options.reduceMotion)return;
  const age=Math.max(0,sim.now)/1000;
  const hue=colors(show.scene)[2];
  if(show.effect==='pulse'){
    c.fillStyle='rgba(112,205,255,'+(.1*intensity)+')';c.fillRect(0,0,w,h);
  }
  if(show.effect==='stars'||show.effect==='wind'){
    for(let i=0;i<29;i++){
      const x=(i*141+age*(show.effect==='wind'?55:3))%(w+50)-25;
      const y=h*.24+Math.sin(i*13+age*.6)*h*.23;
      if(show.effect==='stars')point(c,x,y,(.8+intensity)*((i%3)*.38+.45),hue);
      else line(c,x,y,x+18,y-5,1,hue+'74');
    }
  }
  if(near && show.effect==='ripple'){
    const d=clamp((near.at-sim.now)/1100,0,1);
    c.strokeStyle=hue+'92';c.lineWidth=2;c.beginPath();c.arc(w*.5,h*.27,22+48*d,0,Math.PI*2);c.stroke();
  }
}

export function renderer(canvas){
  let sky=null,cache='';
  return function draw(sim,opts={}){
    const w=canvas.clientWidth,h=canvas.clientHeight;
    if(w<4||h<4)return;
    const scale=Math.min(devicePixelRatio||1,1.65);
    if(canvas.width!==Math.floor(w*scale)||canvas.height!==Math.floor(h*scale)){
      canvas.width=w*scale;canvas.height=h*scale;
    }
    const c=canvas.getContext('2d');
    c.setTransform(scale,0,0,scale,0,0);
    const {show,now}=sim,reduce=sim.options.reduceMotion;
    const key=[show.scene,canvas.width,canvas.height].join('/');
    if(cache!==key){
      sky=document.createElement('canvas');sky.width=canvas.width;sky.height=canvas.height;
      const k=sky.getContext('2d');k.scale(scale,scale);vista(k,w,h,show.scene);cache=key;
    }
    const next=sim.next;
    const view=reduce?'wide':show.camera;
    const zoom=view==='close'?1.23:view==='wide'?1:1.12;
    c.clearRect(0,0,w,h);
    if(!opts.media)c.drawImage(sky,(view==='right'?1:view==='left'?0:.5)*w*(1-zoom),h*(1-zoom)/2,w*zoom,h*zoom);
    const shade=c.createLinearGradient(0,0,0,h);
    shade.addColorStop(0,paint.shadeTop);shade.addColorStop(.36,paint.shadeMid);shade.addColorStop(1,paint.shadeBottom);
    c.fillStyle=shade;c.fillRect(0,0,w,h);
    impulses(c,w,h,show,sim,next);
    const approach=1780*sim.options.speed;
    const center=w*.5, size=laneWidth(w),slot=size/4;
    const floor=h-(opts.piano?120:92),top=Math.min(h*.3,148),run=floor-top;
    if(run<20)return;
    const style=sim.mode;
    const conduct=style==='conduct', story=style==='story', play=style==='perform';
    const spread=p=>1-(1-p)*(conduct?.55:story?.68:play?.05:.41);
    const keyboard=opts.piano?pianoKeys(opts.octave):null;
    const x=(lane,f)=>center+slot*(lane-1.5)*spread(f);
    const fraction=at=>1-(at-now)/approach;
    const y=f=>top+run*(play?f:.34*f+.66*f*f);
    c.lineCap='round';
    if(!opts.media||style==='story'||conduct){
      const hit=sim.last?.points?clamp(1-(now-sim.last.at)/320,0,1):0;
      const beat=reduce?0:Math.PI*2*(now-(next?.at||0))/Math.max(250,opts.beat||500);
      tern(c,story?center:clamp(center-size*.56,42,center-80),story?top-7:Math.max(85,top+10),
        Math.min(h/550,1.05),beat,show.actor,reduce?0:hit,(next?.lane??1)-1.5);
    }
    if(conduct){
      const s=Math.min(w/8,70), cy=top-10;
      const points=[[-1,0],[-.38,-.4],[.38,-.4],[1,0]];
      for(let i=0;i<4;i++){
        const [tx,ty]=points[i];
        dot(c,center+tx*s,cy+s*ty,i===next?.lane?6:3,i===next?.lane?GOLD:ICE);
      }
      const lean=points[next?.lane??0],a=clamp((next?.at-now)/600,0,1);
      const dx=center+lean[0]*s,dy=cy+lean[1]*s-Math.sin(a*Math.PI)*20;
      line(c,center,cy+29,dx,dy,3,GOLD);point(c,dx,dy,4,ICE);
    }
    if(keyboard){
      for(const key of keyboard){
        if(key.black)continue;
        const xx=center+(key.left/100-.5)*(size-104);
        line(c,xx,top,xx,floor,1,paint.edge);
      }
    }
    for(let lane=0;!keyboard&&lane<4;lane++){
      const left=lane-.5,right=lane+.5;
      c.beginPath();c.moveTo(x(left,0),top);c.lineTo(x(right,0),top);
      c.lineTo(x(right,1),floor);c.lineTo(x(left,1),floor);c.closePath();
      c.fillStyle=opts.pressed?.has(lane)?hues[lane]+'46':lane%2?paint.laneShade:paint.laneTint;c.fill();
      line(c,x(left,0),top,x(left,1),floor,1,paint.edge);
    }
    line(c,x(3.5,0),top,x(3.5,1),floor,1,paint.edge);
    const bar=sim.music.bars;
    for(let k=Math.max(0,lowerBound(bar,now)-1);k<bar.length&&bar[k].at<=now+approach;k++){
      const b=bar[k];
      for(let j=0;j<b.num;j++){
        const t=beatTime(b,j);if(t<now||t>=b.end||t>now+approach)continue;
        const f=fraction(t);
        line(c,x(-.5,f),y(f),x(3.5,f),y(f),j?1:1.6,j?paint.bar:paint.minorBar);
      }
    }
    line(c,x(-.5,1),floor,x(3.5,1),floor,3,CYAN);
    const list=sim.chart.targets;
    const start=Math.max(sim.begin,lowerBound(list,now-sim.window));
    const stop=Math.min(lowerBound(list,now+approach),sim.limit,start+360);
    function note(t,i,held=false){
      const k=t.lane, f=clamp(fraction(t.at),0,1.04),u=held?1:f;
      const cap=keyboard&&!t.extra&&t.kind!=='pedal'&&keyboard.find(c=>c.pitch===t.pitch);
      const xx=cap?center+((cap.left+cap.width*.5)/100-.5)*(size-104):x(k,u),yy=y(u);
      const color=t.kind==='accent'||t.lock?GOLD:hues[k];
      const d=cap?clamp((size-104)/16,24,60):clamp(slot*spread(u)*.7,25,109),tall=Math.min(34,15+u*16);
      if(t.kind==='hold'){
        const tail=clamp(fraction(t.end),0,1);
        line(c,cap?xx:x(k,tail),y(tail),xx,yy,Math.min(23,d*.39),color+'a9');
        dot(c,cap?xx:x(k,tail),y(tail),6,color);
      }
      c.save();
      if(!reduce&&u>.7){c.shadowColor=color;c.shadowBlur=8;}
      if(story){point(c,xx,yy,tall*.68,color);}
      else if(conduct){dot(c,xx,yy,tall*.66,color);}
      else{round(c,xx-d/2,yy-tall/2,d,tall,play?5:10,color);}
      c.shadowBlur=0;
      const key=t.kind==='cut'?'× '+targetLabel(t,sim,opts.keys,opts.octave):targetLabel(t,sim,opts.keys,opts.octave);
      text(c,xx,yy,key,Math.min(16,10+6*u),paint.ink);
      if(play&&!t.extra&&t.kind!=='pedal'&&key!==noteName(t.pitch)&&u>.16)text(c,xx,yy-tall*.5-10,noteName(t.pitch),12);
      if(t.extra&&!conduct)dot(c,xx,yy+tall*.5+5,2.8,ICE);
      c.restore();
    }
    for(let i=stop-1;i>=start;i--)if(sim.status[i]===0&&sim.visualAt(i))note(list[i],i);
    for(const hold of sim.holds.values())note(list[hold.i],hold.i,true);
    for(const hit of sim.hits){
      const f=(now-hit.at)/(sim.options.speed*385);
      if(f<0||f>1)continue;
      const hx=x(hit.lane,1),col=hit.points===0?paint.miss:hit.points===1?GOLD:CYAN;
      c.save();c.globalAlpha=1-f;
      if(!reduce){
        c.strokeStyle=col;c.lineWidth=2;c.beginPath();c.arc(hx,floor,12+35*f,0,2*Math.PI);c.stroke();
        for(let j=0;j<5;j++)point(c,hx+Math.sin(j*2.3)*44*f,floor-55*f+Math.cos(j*3)*25*f,2.5,col);
      }
      text(c,hx,floor-38-25*f,hit.grade.toUpperCase(),clamp(slot/8,10,15),col);c.restore();
    }
    if(opts.ghost){
      for(const hit of opts.ghost.hits){
        if(now-hit.at>400||now<hit.at)continue;
        line(c,x(hit.lane,1)-17,floor+9,x(hit.lane,1)+17,floor+9,3,paint.ghost);
      }
    }
    if(sim.stats.combo>=3) {
      const left=w>820&&center-size/2>96?center+size/2+56:center;
      const yy=left===center?Math.max(90,top-32):h*.52;
      if(left!==center||(!conduct&&!story)){
        text(c,left,yy,sim.stats.combo,28,ICE);text(c,left,yy+22,'COMBO',11,CYAN);
      }
    }
    if(show.caption&&!opts.domCaption)text(c,center,h-19,opts.caption||show.caption,14);
  };
}
