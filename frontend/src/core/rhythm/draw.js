import { callout, noteScale, visibility, veilPaint, hitOffset } from './note-assists.js';
import { missedPulse } from './concert-field.js';
import { drawSix, stageBackdrop, shadeMedia, visualTime } from './stage-art.js';
import { layout as recitalLayout } from './recital-paint.js';
import { makeDotActor } from './dot-actor.js';
import { roleOf } from './ensemble.js';
import { RHYTHM_INK as paint } from '../palette.js';
import { noteName, clamp, lowerBound, beatTime } from './score.js';
import { keyForTarget, SIX_PAD_TEXT, PAD_TEXT, padHint, pianoKeys } from './input.js';
import { vista, colors } from './art.js';

export const laneWidth=w=>Math.min(w*.88,760);
const CYAN=paint.cyan,GOLD=paint.gold,ICE=paint.ice;
const classic=[paint.laneA,paint.laneB,paint.laneC,paint.laneD];
function round(c,x,y,w,h,r,color){
  c.beginPath();c.roundRect(x,y,w,h,r);c.fillStyle=color;c.fill();
}
function dot(c,x,y,r,col) {
  c.fillStyle=col;c.beginPath();c.arc(x,y,r,0,2*Math.PI);c.fill();
}
function text(c,x,y,value,size,col=ICE,maxWidth=4096){
  c.fillStyle=col;c.font='600 '+size+'px "Microsoft YaHei UI",system-ui,sans-serif';c.textAlign='center';c.textBaseline='middle';c.fillText(value,x,y,maxWidth);
}
function line(c,xa,ya,xb,yb,w,color) {
  c.strokeStyle=color;c.lineWidth=w;c.beginPath();c.moveTo(xa,ya);c.lineTo(xb,yb);c.stroke();
}
function point(c,x,y,r,fill) {
  c.save();c.translate(x,y);c.rotate(Math.PI/4);round(c,-r,-r,2*r,2*r,2,fill);c.restore();
}
function targetLabel(t,sim,keys,octave){
  const pitched=sim.mode==='perform'&&sim.rule!=='rhythm';
  if(t.kind==='pedal')return sim.options.device==='keyboard'?'⇧':sim.options.device==='pad'?'RB':'♩';
  if(sim.options.device==='keyboard')return keyForTarget(t,pitched,octave,keys);
  if(sim.options.device==='pad')return pitched&&!t.extra?padHint(t.pitch,octave,sim.lanes):(sim.lanes===6?SIX_PAD_TEXT:PAD_TEXT)[t.lane];
  if(sim.options.device==='midi')return pitched&&!t.extra?noteName(t.pitch):(sim.lanes===6?['C','D','E','F♯','G♯','A♯']:['C','D','E','F'])[t.lane];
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
  const dotActor=makeDotActor();
  return function draw(sim,opts={}){
    const w=canvas.clientWidth,h=canvas.clientHeight;
    if(w<4||h<4)return;
    const scale=Math.min(devicePixelRatio||1,1.65);
    if(canvas.width!==Math.floor(w*scale)||canvas.height!==Math.floor(h*scale)){
      canvas.width=w*scale;canvas.height=h*scale;
    }
    const c=canvas.getContext('2d');
    c.setTransform(scale,0,0,scale,0,0);
    const feel=opts.feel||{};
    const show=sim.show,now=visualTime(sim,opts),reduce=sim.options.reduceMotion||feel.flash===false;
    const custom=opts.theme&&sim.lanes===6&&!opts.piano;
    const key=[show.scene,canvas.width,canvas.height].join('/');
    if(!custom&&!opts.media&&cache!==key){
      sky=document.createElement('canvas');sky.width=canvas.width;sky.height=canvas.height;
      const k=sky.getContext('2d');k.scale(scale,scale);vista(k,w,h,show.scene);cache=key;
    }
    const next=sim.next;
    const view=reduce?'wide':show.camera;
    const zoom=view==='close'?1.23:view==='wide'?1:1.12;
    c.clearRect(0,0,w,h);
    if(custom&&!opts.media){
      if(opts.focus){c.fillStyle=opts.theme.base;c.fillRect(0,0,w,h);}
      else stageBackdrop(c,w,h,opts.theme,now,reduce?0:opts.motion,((now%opts.beat+opts.beat)%opts.beat)/opts.beat*1000);
    }else if(!opts.media)c.drawImage(sky,(view==='right'?1:view==='left'?0:.5)*w*(1-zoom),h*(1-zoom)/2,w*zoom,h*zoom);
    if(opts.media)shadeMedia(c,w,h);
    else if(!custom){
      const shade=c.createLinearGradient(0,0,0,h);
      shade.addColorStop(0,paint.shadeTop);shade.addColorStop(.36,paint.shadeMid);shade.addColorStop(1,paint.shadeBottom);
      c.fillStyle=shade;c.fillRect(0,0,w,h);
    }
    if(!custom&&!reduce&&!opts.focus)impulses(c,w,h,show,sim,next);
    const approach=1780*sim.options.speed/(feel.speed||1);
    const lanes=sim.lanes||4,mid=(lanes-1)*.5;
    const hues=lanes===6?[classic[0],classic[1],classic[2],classic[3],classic[1],classic[0]]:classic;
    const center=w*.5, size=laneWidth(w)*(opts.piano?1:feel.width||1),slot=size/lanes;
    const floor=h-(opts.piano?120:92+(feel.line||0)),top=Math.min(h*.3,148),run=floor-top;
    if(run<20)return;
    const style=sim.mode;
    const conduct=style==='conduct', story=style==='story', play=style==='perform';
    const spread=p=>1-(1-p)*(conduct?.55:story?.68:play?.05:.41);
    const keyboard=opts.piano?pianoKeys(opts.octave):null;
    const x=(lane,f)=>center+slot*(lane-mid)*spread(f);
    const fraction=at=>1-(at-now)/approach;
    const arc=k=>lanes===6&&!keyboard?-2.75*((k-mid)**2-.25):0;
    const y=(f,k=mid)=>top+(run+arc(k))*(play?f:.34*f+.66*f*f);
    c.lineCap='round';
    if(!opts.focus){
      const field=custom?recitalLayout(w,h,opts.theme,feel).width:size;
      dotActor(c,sim,w,h,field,reduce,opts.theme);
    }
    if(conduct){
      const s=Math.min(w/8,70), cy=custom?Math.max(h*.21,125):top-10;
      const points=lanes===6?[[-1,0],[-.65,-.32],[-.2,-.5],[.2,-.5],[.65,-.32],[1,0]]:[[-1,0],[-.38,-.4],[.38,-.4],[1,0]];
      for(let i=0;i<lanes;i++){
        const [tx,ty]=points[i];
        dot(c,center+tx*s,cy+s*ty,i===next?.lane?6:3,i===next?.lane?GOLD:ICE);
      }
      const lean=points[next?.lane??0],a=clamp((next?.at-now)/600,0,1);
      const dx=center+lean[0]*s,dy=cy+lean[1]*s-Math.sin(a*Math.PI)*20;
      line(c,center,cy+29,dx,dy,3,GOLD);point(c,dx,dy,4,ICE);
    }
    if(custom){
      drawSix(c,w,h,sim,opts,t=>{
        const second=sim.options.duet&&roleOf(t,sim.music,sim.options.duet)===2;
        return (second?'② ':'')+targetLabel(t,sim,second&&opts.partnerKeys?opts.partnerKeys:opts.keys,opts.octave);
      });
      return;
    }
    if(keyboard){
      for(const key of keyboard){
        if(key.black)continue;
        const xx=center+(key.left/100-.5)*(size-104);
        line(c,xx,top,xx,floor,1,paint.edge);
      }
    }
    c.save();c.globalAlpha=feel.opacity??1;
    for(let lane=0;!keyboard&&lane<lanes;lane++){
      const left=lane-.5,right=lane+.5;
      c.beginPath();c.moveTo(x(left,0),top);c.lineTo(x(right,0),top);
      c.lineTo(x(right,1),y(1,right));c.lineTo(x(left,1),y(1,left));c.closePath();
      c.fillStyle=opts.pressed?.has(lane)?hues[lane]+'46':lane%2?paint.laneShade:paint.laneTint;c.fill();
      line(c,x(left,0),top,x(left,1),y(1,left),1,paint.edge);
    }
    line(c,x(lanes-.5,0),top,x(lanes-.5,1),y(1,lanes-.5),1,paint.edge);
    c.restore();
    const bar=sim.music.bars;
    for(let k=Math.max(0,lowerBound(bar,now)-1);k<bar.length&&bar[k].at<=now+approach;k++){
      const b=bar[k];
      for(let j=0;j<b.num;j++){
        const t=beatTime(b,j);if(t<now||t>=b.end||t>now+approach)continue;
        const f=fraction(t);
        line(c,x(-.5,f),y(f),x(lanes-.5,f),y(f),j?1:1.6,j?paint.bar:paint.minorBar);
      }
    }
    for(let lane=0;lane<lanes;lane++){
      const x1=x(lane-.5,1),x2=x(lane+.5,1);
      const y1=y(1,lane-.5),y2=y(1,lane+.5);
      const hue=feel.contrast?ICE:hues[lane];
      // Contact glow stays below the descending label. A strong centre
      // pixel remains visible even when all animated feedback is disabled.
      if(!keyboard&&lanes===4){
        const down=opts.pressed?.has(lane);
        const contact=c.createLinearGradient(0,floor-34,0,floor+6);
        contact.addColorStop(0,hue+'00');
        contact.addColorStop(.85,hue+(down?'85':'28'));
        contact.addColorStop(1,hue+'00');
        c.fillStyle=contact;c.fillRect(x1,floor-34,x2-x1,40);
        line(c,x1,y1,x2,y2,2,hue);
        line(c,x1+slot*.35,y1,x2-slot*.35,y2,down?5:3,ICE);
      }else line(c,x1,y1,x2,y2,3,CYAN);
    }
    const list=sim.chart.targets;
    const start=Math.max(sim.begin,lowerBound(list,now-sim.window));
    const stop=Math.min(lowerBound(list,now+approach),sim.limit,start+360);
    const factor=noteScale(sim.options.noteMode),veil=sim.options.veil;
    function note(t,i,held=false){
      const k=t.lane, f=clamp(fraction(t.at),0,1.04),u=held?1:f;
      const cap=keyboard&&!t.extra&&t.kind!=='pedal'&&keyboard.find(c=>c.pitch===t.pitch);
      const xx=cap?center+((cap.left+cap.width*.5)/100-.5)*(size-104):x(k,u),yy=y(u,k);
      const color=t.kind==='accent'||t.lock?GOLD:feel.contrast?ICE:hues[k];
      const d=factor*(cap?clamp((size-104)/16,24,60):clamp(slot*spread(u)*.7,25,109)),tall=factor*Math.min(34,15+u*16);
      if(t.kind==='hold'){
        const tail=clamp(fraction(t.end),0,1);
        const xe=cap?xx:x(k,tail),ye=y(tail,k);
        line(c,xe,ye,xx,yy,Math.min(23*factor,d*.39),veilPaint(c,h,color+'a9',veil));
        if(t.end<=now+approach){
          c.save();c.globalAlpha=visibility(ye,h,veil);
          if(sim.options.noteMode==='hard'){
            round(c,xe-d*.42,ye-tall*.4,d*.84,tall*.8,6,color);
            round(c,xe-d*.32,ye-tall*.2,d*.64,tall*.4,4,paint.ink);
            line(c,xe-6,ye,xe+6,ye,2,color);
          }else dot(c,xe,ye,6*factor,color);
          c.restore();
        }
      }
      c.save();c.globalAlpha=visibility(yy,h,veil);
      if(!reduce&&u>.7){c.shadowColor=color;c.shadowBlur=8;}
      if(story){point(c,xx,yy,tall*.68,color);}
      else if(conduct){dot(c,xx,yy,tall*.66,color);}
      else{
        const r=play?5:tall*.5;
        round(c,xx-d/2,yy-tall/2,d,tall,r,color);
        if(!reduce&&tall>=12){
          c.shadowBlur=0;
          const edge=Math.max(5,d*.33);
          line(c,xx-edge,yy-tall*.35,xx+edge,yy-tall*.35,1.25,ICE+'9a');
          line(c,xx-edge,yy+tall*.37,xx+edge,yy+tall*.37,1.5,paint.ink+'46');
        }
      }
      c.shadowBlur=0;
      const partner=sim.options.duet&&roleOf(t,sim.music,sim.options.duet)===2;
      const mapped=partner&&opts.partnerKeys?opts.partnerKeys:opts.keys;
      const key=(partner?'② ':'')+(t.kind==='cut'?'× ':'')+targetLabel(t,sim,mapped,opts.octave);
      // A hit label and hand assignment are distinct from the authored note.
      text(c,xx,yy,key+(lanes===6&&t.refs?.length>1?' ×'+t.refs.length:''),Math.max(9,Math.min(16,10+6*u)*factor),paint.ink);
      if(play&&!t.extra&&t.kind!=='pedal'&&key!==noteName(t.pitch)&&u>.16)text(c,xx,yy-tall*.5-10,noteName(t.pitch),12);
      if(t.extra&&!conduct)dot(c,xx,yy+tall*.5+5,2.8,ICE);
      c.restore();
    }
    for(let i=stop-1;i>=start;i--)if(sim.status[i]===0&&sim.visualAt(i))note(list[i],i);
    for(const hold of sim.holds.values())note(list[hold.i],hold.i,true);
    for(const hit of sim.hits){
      const f=(sim.now-hit.at)/(sim.options.speed*385);
      if(f<0||f>1)continue;
      const hx=x(hit.lane,1),hy=y(1,hit.lane),col=hit.points===0?paint.missText:hit.points===1?GOLD:CYAN;
      c.save();c.globalAlpha=1-f;
      if(!hit.points)missedPulse(c,hx,hy,Math.min(slot*.425,h*.054),f,reduce);
      else if(!reduce){
        c.strokeStyle=col;c.lineWidth=2;c.beginPath();c.arc(hx,hy,12+35*(1-(1-f)**3),0,2*Math.PI);c.stroke();
        for(let j=0;j<5;j++)point(c,hx+Math.sin(j*2.3)*44*f,hy-55*f+Math.cos(j*3)*25*f,2.5,col);
      }
      const offset=hitOffset(hit,sim.options.noteMode);
      const showOffset=feel.delta&&Number.isFinite(offset)&&(hit.points!==0||Number.isFinite(hit.release));
      const yy=hy-38-(reduce?0:18*f), limit=Math.max(24,slot*.88);
      text(c,hx,yy,callout(hit,opts.grades),clamp(slot/7.8,11,17),col,limit);
      if(showOffset)text(c,hx,yy+16,(offset>0?'+':'')+offset+' ms',clamp(slot/10,10,13),ICE,limit);
      c.restore();
    }
    if(opts.ghost){
      for(const hit of opts.ghost.hits){
        if(now-hit.at>400||now<hit.at)continue;
        line(c,x(hit.lane,1)-17,floor+9,x(hit.lane,1)+17,floor+9,3,paint.ghost);
      }
    }
    if(!opts.domCaption&&sim.stats.combo>=3) {
      const left=w>820&&center-size/2>96?center+size/2+56:center;
      const yy=left===center?Math.max(90,top-32):h*.52;
      if(left!==center||(!conduct&&!story)){
        text(c,left,yy,sim.stats.combo,28,ICE);text(c,left,yy+22,'COMBO',11,CYAN);
      }
    }
    if(show.caption&&!opts.domCaption)text(c,center,h-19,opts.caption||show.caption,14);
  };
}
