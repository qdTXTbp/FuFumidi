import { showRoad, showKey, showSustain, showConnector, showNote, showImpact } from './show-field.js';
import { responseScale } from './key-feedback.js';
import { concert, scoreSkin } from './concert.js';
import { keyName, SIX_KEYS } from './input.js';
import { concertNote } from './concert-notes.js';
import { concertLine, centerGuide, pearl, concertLane, concertHold, chord, concertFlash, missedPulse } from './concert-field.js';
import { edgeLight, holdBloom, impactCore } from './stage-light.js';
import { scoreSky, scoreGround } from './concert-ground.js';
import { callout, hitOffset, offsetText, noteScale, visibility } from './note-assists.js';
import { clamp, lowerBound } from './score.js';
import { styleAt } from './theme.js';
import { applyLayerPose } from './theme-transform.js';
import { layout, atmosphere, seal, lane, holdTrail, star, target, burst } from './recital-paint.js';
import { RHYTHM_INK as ink, RECITAL_HALL as hall } from '../palette.js';

function stroke(ctx,x1,y1,x2,y2,width,color){
  ctx.beginPath();ctx.moveTo(x1,y1);ctx.lineTo(x2,y2);ctx.strokeStyle=color;ctx.lineWidth=width;ctx.stroke();
}
function caption(ctx,value,x,y,size,color,maxWidth=4096){
  ctx.font='650 '+Math.round(size)+'px "Microsoft YaHei UI",sans-serif';
  ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillStyle=color;ctx.fillText(value,x,y,maxWidth);
}

// A locally drawn observatory with a moonlit lake. The room never changes
// when the score changes. Re-render it only on resize, independently of
// per-frame motion and timing. Limit the combined offscreen canvas cost.
let room;
function concertHall(width,height){
  const ratio=Math.min(1.25,1920/Math.max(width,height),1080/Math.min(width,height));
  const w=Math.max(1,Math.round(width*ratio)),h=Math.max(1,Math.round(height*ratio));
  if(room?.width===w&&room.height===h)return room;
  const cv=document.createElement('canvas');cv.width=w;cv.height=h;
  const c=cv.getContext('2d'),u=Math.min(w/1.55,h),water=h*.638;
  let n=76421;
  const random=()=>((n=Math.imul(n,1664525)+1013904223|0)>>>0)/4294967296;
  const gradient=(x1,y1,x2,y2,...colors)=>{
    const g=c.createLinearGradient(x1,y1,x2,y2);
    colors.forEach((v,i)=>g.addColorStop(i/(colors.length-1),v));return g;
  };
  const halo=(x,y,rx,ry,color)=>{
    c.save();c.translate(x,y);c.scale(rx,ry);
    const g=c.createRadialGradient(0,0,0,0,0,1);
    g.addColorStop(0,color);g.addColorStop(1,color.slice(0,7)+'00');
    c.fillStyle=g;c.fillRect(-1,-1,2,2);c.restore();
  };
  const dot=(x,y,r,color)=>{
    c.fillStyle=color;c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.fill();
  };
  const line=(color,weight=1)=>{c.lineWidth=weight;c.strokeStyle=color;c.stroke();};
  const fill=color=>{c.fillStyle=color;c.fill();};
  const {vault,sky,air,haze,rose,azure,gold,dark,metal,stone,drape,pearl}=hall;
  c.fillStyle=gradient(0,0,0,water,vault,sky,air,haze,rose);
  c.fillRect(0,0,w,h);
  halo(w*.55,h*.135,w*.42,h*.42,vault+'dc');
  halo(w*.28,h*.43,w*.29,h*.24,azure+'60');
  // A drifting band of small stars, with elongated glints at intervals.
  for(let i=0;i<1050;i++){
    const x=random()*w,y=i<440?random()*h*.55:
      h*(.56-.517*x/w+.08*Math.sin(8*x/w)+random()*.15-.075);
    const radius=random()**4*u*.0017+.18;
    dot(x,y,radius,random()>.52?pearl+'ad':ink.snow+'6d');
    if(i%67===3){
      halo(x,y,13,13,pearl+'55');
      star(c,x,y,u*(.0025+random()*.003),pearl+'e0');
    }
  }
  // Opposed astrolabe arches, etched brass ticks and pierced ornaments.
  c.save();c.translate(w*.5,h*.735);
  const radius=Math.hypot(w*.34,h*.54);
  for(const d of [1,.978,.954,.82]){
    c.beginPath();c.arc(0,0,radius*d,-Math.PI,0);line(pearl+(d===1?'6c':'32'),u*.001);
  }
  for(let i=0;i<=116;i++){
    const a=i*Math.PI/116-Math.PI;
    const x=Math.cos(a)*radius,y=Math.sin(a)*radius;
    stroke(c,x,y,x*(i%4?.985:.969),y*(i%4?.985:.969),u*.0011,pearl+'52');
    if(i%8===2){
      star(c,x*.954,y*.954,u*.005,pearl+'ae',a);
      dot(x*.82,y*.82,u*.002,pearl+'9a');
    }
  }
  c.restore();
  // A crescent reflected on an open lake.
  const mx=w*.795,my=h*.284,mr=u*.061;
  halo(mx,my,mr*4.8,mr*4.8,pearl+'46');
  halo(mx,my,mr*2.1,mr*2.1,pearl+'3e');
  c.save();c.translate(mx,my);c.rotate(-.54);
  c.beginPath();c.arc(0,0,mr,-Math.PI*.44,Math.PI*1.44);
  line(pearl+'7e',u*.0012);
  c.beginPath();c.arc(0,0,mr*.78,Math.PI*.18,Math.PI*1.39);
  c.bezierCurveTo(-mr*.6,-mr*.04,-mr*.17,mr*.48,mr*.67,mr*.42);
  fill(gradient(0,-mr,0,mr,pearl,gold));
  star(c,mr*.36,-mr*.26,mr*.22,pearl,-.18);
  c.restore();
  for(let j=0;j<26;j++){
    const x=random()*w,y=h*(.38+random()*.23),span=random()*w*.13;
    halo(x,y,span,u*(.003+random()*.008),j%2===0?pearl+'25':rose+'28');
  }
  // Receding silhouettes keep the centre of the playfield quiet.
  for(let j=0;j<4;j++){
    const detail=7+j*4;
    c.beginPath();c.moveTo(0,water);
    for(let i=0;i<=175;i++){
      const x=i/175;
      const lift=(.052+Math.abs(x-.5)**2)*(.54-j*.104);
      const peak=.65+.19*Math.sin(x*detail+j)+.13*Math.cos(x*(25-j*3)-j*4)+.11*Math.sin(x*54+j*5)+random()*.075;
      c.lineTo(w*x,water-(lift*peak+.043-j*.014)*h);
    }
    c.lineTo(w,water);
    fill([air+'80',air+'b4',sky+'bf',sky][j]);
  }
  // Bell towers and tiny lights along the two shores.
  for(const side of [1,-1]){
    c.save();if(side===-1){c.translate(w,0);c.scale(-1,1);}
    for(let j=0;j<110;j++){
      const x=w*(.024+random()*.394),v=u*(.006+random()*.014);
      const height=(.1+Math.abs(x/w-.5))**2*u*(.08+random()*.23);
      const top=water-height;
      c.fillStyle=sky;c.fillRect(x,top,v,height);
      c.beginPath();c.moveTo(x-v*.2,top);c.lineTo(x+v*.5,top-v*.7);c.lineTo(x+v*1.2,top);fill(sky);
      if(j%3===0)dot(x+v*.4,top+v*.54,u*.0014,pearl+'b1');
    }
    for(let j=0;j<8;j++){
      const shift=side===1?.21:.16;
      const x=w*(shift+(j-3.5)*.017),tw=u*(.008+random()*.008);
      const y=water-u*(.04+(1-Math.abs(j-3)/6)**2*(side===1?.135:.08)*(.48+.52*random()));
      c.fillStyle=stone;c.fillRect(x-tw/2,y,tw,water-y);
      c.beginPath();c.moveTo(x-tw*.77,y);c.lineTo(x,y-tw*2);c.lineTo(x+tw*.77,y);fill(sky);
      stroke(c,x,y-tw*1.9,x,y-tw*2.6,1,gold);
      for(let k=0;k<3;k++)stroke(c,x-tw*.3+k*tw*.3,y+tw*.23,x-tw*.3+k*tw*.3,y+tw*.63,tw*.086,pearl+'a2');
    }
    c.restore();
  }
  c.fillStyle=gradient(0,water,0,h,air,sky,vault);
  c.fillRect(0,water,w,h-water);
  halo(mx,water,mr*1.6,h*.24,rose+'85');
  for(let i=0;i<380;i++){
    const p=random(),distance=(random()-.5)*(1+p*1.65);
    const x=i%2?mx+distance*mr*1.13:random()*w,y=water+h*p*.16;
    stroke(c,x,y,x+u*(.003+random()*.031),y,(.35+p)*u*.001,i%2?pearl+'41':azure+'36');
  }
  // Marble orchestra pit and inlaid rings.
  c.fillStyle=gradient(0,h*.74,0,h,stone,sky,dark);
  c.beginPath();c.ellipse(w*.5,h*.927,w*.53,h*.193,0,0,Math.PI*2);c.fill();
  for(const k of [1,.979,.9,.746,.72,.27]){
    c.beginPath();c.ellipse(w*.5,h*.927,w*.53*k,h*.193*k,0,0,Math.PI*2);
    line(k===1?gold+'98':azure+'61',k===1?2:1);
  }
  // Copper pendants and pleated theatre wings anchor the two margins.
  for(const side of [1,-1]){
    c.save();if(side===-1){c.translate(w,0);c.scale(-1,1);}
    const b=Math.min(u,w*.7);
    c.scale(b/1000,b/1000);
    const arch=(dx,dz,color,weight)=>{
      c.beginPath();c.moveTo(dx,680);c.bezierCurveTo(dx-9,248,dx+61,75,dx+416,dz);line(color,weight);
    };
    arch(37,-13,dark,101);arch(44,0,stone,25);
    for(const dx of [67,73,88,101])arch(dx,-28,dx===88?metal:gold+'b4',dx===88?9:1.8);
    for(let i=0;i<11;i++){
      c.beginPath();c.moveTo(450-i*31,-10);c.quadraticCurveTo(161-i*11,55,62-i*6,535);c.lineTo(-12,699);c.lineTo(-12,-10);
      fill(gradient(0,0,346,144,i%2?dark:drape,drape,i%2?stone:air));line(i%3===0?gold+'73':azure+'50',1);
    }
    // The left alcove is also the conductor's seat. Keep the lowest
    // pendant above that area even on a short stage.
    for(let i=0;i<3;i++){
      const x=[121,188,246][i],y=(side===1?[229,182,132]:[389,282,183])[i];
      const scale=(side===1?[.76,.53,.37]:[1,.66,.42])[i];
      stroke(c,x,0,x,y,1.4,gold+'9f');
      for(let j=0;j<6;j++)dot(x,y-j*16*scale,1.7*scale,gold);
      c.save();c.translate(x,y);c.scale(scale,scale);
      halo(0,0,112,133,gold+'5f');
      c.beginPath();c.moveTo(0,-62);c.bezierCurveTo(6,-32,64,-8,0,59);c.bezierCurveTo(-64,-8,-6,-32,0,-62);
      fill(gradient(-28,-24,20,44,metal,gold,pearl,metal));line(gold,1.8);
      for(const sig of [-1,1]){
        c.beginPath();c.moveTo(0,-61);c.quadraticCurveTo(sig*28,0,0,58);line(metal,2.8);
        c.beginPath();c.moveTo(0,-56);c.bezierCurveTo(sig*28,-21,sig*32,11,0,48);line(gold,1.75);
      }
      star(c,0,0,24,pearl);
      stroke(c,0,55,0,75,1.2,gold);star(c,0,80,6,gold);
      c.restore();
    }
    // Raised side balustrades on the orchestra terrace.
    for(let k=0;k<10;k++){
      const x=k*32,y=635+k*9;
      stroke(c,x,y,x,828,19,stone);stroke(c,x-6,y,x-6,828,2,metal);
      dot(x,y-15,3,gold);
    }
    stroke(c,0,632,314,720,17,dark);stroke(c,0,626,314,714,2,gold);
    c.restore();
  }
  // Luminance guard beneath the actual lanes, independent of theme tint.
  c.fillStyle=gradient(0,0,w,0,dark+'1a',vault+'52',vault+'9b',vault+'52',dark+'1a');
  c.fillRect(0,0,w,h);
  c.fillStyle=gradient(0,0,0,h,vault+'97',sky+'12',vault+'28',vault+'69');
  c.fillRect(0,0,w,h);
  room=cv;return room;
}
export function stageBackdrop(c,w,h,s,ms,motion=1,tick=0){
  const skin=scoreSkin(s);
  if(skin){scoreSky(c,w,h,skin);return;}
  // The room is independent of the score, including animated theme layers.
  c.save();c.drawImage(concertHall(w,h),0,0,w,h);
  if(motion>0){
    for(let i=0;i<14;i++){
      const p=(ms*.000078*motion+i*.618)%1;
      const side=i%2?.106:.894,x=w*(side+.075*Math.sin(i*88+p)),y=h*(.77-.5*p);
      c.globalAlpha=Math.max(0,Math.sin(Math.PI*p))*.85;
      star(c,x,y,2.2+(i%3)*1.2,hall.gold,p*.64);
    }
  }
  c.restore();
}

// A personal background already carries the user's own brightness and
// mask. Protect the HUD edges only; keep the playing field transparent.
export function shadeMedia(c,w,h){
  const veil=c.createLinearGradient(0,0,0,h);
  veil.addColorStop(0,ink.ink+'4c');veil.addColorStop(.165,ink.ink+'00');
  veil.addColorStop(.74,ink.ink+'00');veil.addColorStop(1,ink.ink+'25');
  c.fillStyle=veil;c.fillRect(0,0,w,h);
}
function grade(c,w,h,geo,s,hit,p,tint,style,opts,quiet){
  const delta=hitOffset(hit,opts.noteMode);
  const text=callout(hit,opts.grades);
  const size=clamp(h*(opts.production ? .023 : .041),13,39)*style.scale;
  // The wider notes leave no centre gap. Reserve a readout under the
  // keyboard, clear of every attack, instead of hiding the next centre hit.
  const cx=w/2,cy=opts.production?Math.min(h-size*1.56,geo.floor+size*3.54):Math.min(h*.63,geo.floor-h*.12)-(quiet?0:size*.22*p);
  c.save();
  applyLayerPose(c,style,cx,cy,w,h);
  c.translate(cx,cy);
  const scale=responseScale(p,quiet);
  if(scale!==1)c.scale(scale,scale);
  c.font='bold '+Math.round(size)+'px "Microsoft YaHei UI",system-ui';
  c.textAlign='center';c.textBaseline='middle';
  // Keep the judgement in the gap between the two centre lanes. Long
  // translated grades must not cover the next note or its release target.
  const fan=geo.fanAmount??Number(geo.fan);
  const safe=opts.production?Math.min(119,w*.14):Math.max(24,geo.slot*(.496-.104*fan)-geo.radius*s.size*noteScale(opts.noteMode));
  const tx=Math.min(safe,c.measureText(text).width*.5);
  if(opts.regions)opts.regions.push({key:'grade',x:cx+(style.dx||0)*w,y:cy+(style.dy||0)*h,
    rx:Math.max(14,tx*scale+4),ry:size*.64*scale});
  c.shadowColor=ink.ink;c.shadowBlur=size*.18;
  if(!quiet){
    const g=c.createRadialGradient(0,0,0,0,0,tx+size*1.85);
    g.addColorStop(0,tint+'a0');g.addColorStop(1,tint+'00');
    c.save();c.scale(1,.34);c.fillStyle=g;c.fillRect(-tx-size*2,-size*3,tx*2+size*4,size*6);c.restore();
  }
  c.strokeStyle=ink.ink+'9e';c.lineWidth=Math.max(1.45,size*.075);c.strokeText(text,0,0,safe*2);
  c.fillStyle=tint;c.fillText(text,0,0,safe*2);c.shadowBlur=0;
  if(safe-tx>size*.41)for(const side of [1,-1]){
    star(c,side*(tx+size*.29),0,size*.12,tint);
    if(safe-tx>size*.7)stroke(c,side*(tx+size*.52),0,side*Math.min(safe,tx+size*1.68),0,1.3,tint);
  }
  if(opts.feel?.delta&&Number.isFinite(delta)&&(delta||Number.isFinite(hit.release))){
    const message=offsetText(hit,opts.noteMode,opts.grades);
    caption(c,message,0,size*.93,Math.max(10,size*.57),ink.ice,2*safe);
  }
  c.restore();
}

// Derive each frame from the session. A late frame or a change of theme
// must see the same unfinished releases as a continuously painted stage.
export function stageTargets(sim,first,end,now){
  const list=sim.chart.targets;
  const shown=[],active=new Map(),faded=new Set();
  for(let i=end-1;i>=first;i--)if(sim.status[i]===0&&sim.visualAt(i))shown.push(list[i]);
  for(const hold of sim.holds.values()){const t=list[hold.i];shown.push(t);active.set(t.lane,t);}
  for(const [lane,hit] of sim.sustainHits||[]){
    const target=list[hit.index];
    if(hit.at>now||target.end<=now||active.has(lane))continue;
    if(hit.points)active.set(lane,target);
    else faded.add(target);
    shown.push(target);
  }
  return {shown,active,faded};
}
// sim.now is judgement time. Undo input compensation exactly once for both boards.
export function visualTime(sim, opts) {
  const audible=opts.songTime??(sim.now+(opts.inputOffset||0)*sim.options.speed);
  return audible+(opts.feel?.visual||0)*sim.options.speed;
}
export function drawSix(c,w,h,sim,opts,label) {
  const show=opts.production;
  const s=opts.theme,feel=opts.feel||{},rate=sim.options.speed;
  const now=visualTime(sim,opts),approach=1780*rate/(feel.speed||1);
  const field=opts.fieldWidth||w;
  // Leave space for the appearance dock without moving real game targets.
  const stageHeight=opts.preview&&opts.fieldHeight?opts.fieldHeight:h;
  const geo=layout(field,stageHeight,s,feel,opts.preview,opts.compact);
  const skin=scoreSkin(s),symbolScale=noteScale(sim.options.noteMode);
  geo.veil=!!sim.options.veil;
  const {x,y,top,floor,radius,slot}=geo;
  // Only the authoring canvas requests hit regions. These are in CSS pixels
  // from the actual preview, including speed, spread and current note sizes.
  const regions=opts.preview&&opts.regions;
  const pathMarks=regions?(key,k,from,to,rx)=>{
    const steps=Math.max(1,Math.ceil(Math.abs(y(k,to)-y(k,from))/13));
    for(let i=0;i<=steps;i++){
      const q=from+(to-from)*i/steps;
      if(q<.045||q>.95||!alphaAt(y(k,q)))continue;
      regions.push({key,lane:k,x:x(k,q),y:y(k,q),rx,ry:10,q,curve:slot*Math.sin(Math.PI*q)});
    }
  }:null;
  const fan=geo.fanAmount??Number(geo.fan);
  if(floor-top<24)return;
  // Notes emerge below the HUD. Keep the static comparison still fully lit.
  geo.entry=(skin||show)&&!opts.preview?top/h:0;
  const alphaAt=yy=>visibility(yy,h,geo.veil)*(geo.entry?clamp((yy/h-geo.entry)/.071,0,1):1);
  const list=sim.chart.targets;
  const first=Math.max(sim.begin,lowerBound(list,now-350*rate));
  const end=Math.min(sim.limit,lowerBound(list,now+approach),show?sim.limit:first+360);
  const dense=end-first>24||opts.slow;
  const reduce=(opts.quiet??sim.options.reduceMotion)||feel.flash===false||(!show&&dense)||opts.focus;
  const songTime=opts.songTime??(sim.now+(opts.inputOffset||0)*rate);
  geo.seconds=reduce?0:songTime/1000;
  geo.media=!!opts.media;
  const pct=at=>clamp(1-(at-now)/approach,0,1);
  const color=(k,hold=false)=>show?show.lanes[k]:feel.contrast?(skin?(hold?ink.gold:ink.ice):k<3?ink.ice:ink.gold)
    :skin&&hold?s.holdColor||skin.hold:s.keys[k].color;
  // A later hold on the same lane is not active until the player catches it.
  const {shown,active,faded}=stageTargets(sim,first,end,now);
  // Reserve room for rapid repeats and unusually short holds. Use the
  // authored time next to each event, rather than the number of visible
  // notes, so a new chord never makes the rest of the field change size.
  const spacing=new Map();
  const fitFor=t=>clamp((spacing.get(t)??Infinity)/(radius*2.13),.52,1);
  const inkFor=(frame,tint)=>show&&feel.contrast?tint:frame.color||tint;
  const simultaneous=show?new Map():null;
  if(show)for(const t of shown)simultaneous.set(t.at,(simultaneous.get(t.at)||0)+1);
  if((skin||show)&&shown.length){
    const previous=[];
    const reserve=(t,gap)=>{
      if(!(gap>0))return;
      const space=gap*(y(t.lane)-top)/approach;
      if(space<radius*2.13)spacing.set(t,Math.min(spacing.get(t)??Infinity,space));
    };
    // A short lookahead accounts for the neighbour just outside the frame.
    // Only the current window is visited even on multi-hour charts.
    for(let j=Math.max(sim.begin,first-12);j<Math.min(sim.limit,end+12);j++){
      const t=list[j],prev=previous[t.lane];
      if(prev){
        const gap=t.at-(prev.kind==='hold'?prev.end:prev.at);
        reserve(prev,gap);reserve(t,gap);
      }
      if(t.kind==='hold')reserve(t,t.end-t.at);
      previous[t.lane]=t;
    }
  }
  const lit=k=>active.has(k)||opts.pressed?.has(k);
  const beat=Math.max(80,opts.beat||500);
  const phase=reduce&&!opts.preview?0:opts.phase??((songTime%beat+beat)%beat)/beat*1000;
  const layerTime=(layer,ms)=>layer.frames.length?styleAt(layer,ms):layer;
  const hand=sim.mode==='conduct';
  const latest=sim.hits[sim.hits.length-1];
  const back=s.layers.find(l=>l.key==='back');
  const sizeAt=(p,scale)=>Math.min(slot*.395,radius*(skin?1-.56*fan*(1-p):.76+.1*p)*s.size*scale*symbolScale);
  if(!show&&(skin||!opts.compact)&&!opts.focus&&back?.visible){
    const style=layerTime(back,phase);
    c.save();c.globalAlpha=((reduce&&!skin)?.64:1)*style.opacity;
    const by=h*(1-style.scale*.5);
    applyLayerPose(c,style,w*.5,by,w,h);
    c.translate(0,h*(1-style.scale));c.scale(1,style.scale);
    const still=reduce||opts.compact||opts.motion===0;
    // Keep note feedback and combos on flat backgrounds, without the
    // illustrated foreground that normally accompanies a concert theme.
    if (!opts.flat) {
      if(regions)regions.push({key:'back',x:w*(.5+(style.dx||0)),y:by+(style.dy||0)*h,
        rx:w*.18,ry:h*.14*style.scale});
      if(skin)scoreGround(c,w,h,skin,songTime,still,opts.media,style.color,false);
      else atmosphere(c,w,h,s,songTime,geo,still,false,style.color);
    }
    if(!still&&s.comboFx!==false&&latest&&(sim.stats?.combo>=2||opts.preview&&sim.hits.length>1)){
      const strength=Math.min(1,.5+(sim.stats?.combo||0)/48);
      edgeLight(c,w,h,latest,(sim.now-latest.at)/rate,style.color||color(0),style.color||color(5),strength*s.glow);
    }
    c.restore();
  }
  for(const layer of s.layers){
    if(!layer.visible||layer.key==='back')continue;
    c.save();
    const style=layerTime(layer,phase);
    c.globalAlpha=style.opacity;
    if(layer.key==='tracks'){
      c.globalAlpha*=feel.opacity??1;
      if(show){showRoad(c,geo,show,opts,lit);c.restore();continue;}
      if(skin)concertLine(c,geo,s,style.color||s.ink,style.scale);
      if(s.guides!==false&&s.centerGuide===true)centerGuide(c,geo,style.color||s.ink,style.scale);
      for(let k=0;k<6;k++){
        const tint=style.color||color(k);
        if(regions&&s.guides!==false)pathMarks('tracks',k,.05,.95,10);
        if(skin){
          if(s.guides!==false)concertLane(c,geo,k,tint,lit(k),style.scale,reduce);
          continue;
        }
        if(s.guides!==false)lane(c,geo,k,s,tint,lit(k),style,reduce);
        if(k<5)stroke(c,x(k),y(k),x(k+1),y(k+1),1.4,s.ink+'c0');
        if(k===0||k===5){
          const edge=x(k)+(k?1:-1)*slot*.58;
          stroke(c,edge,y(k),x(k),y(k),1.2,tint+'c8');star(c,edge,y(k),5,tint);
        }
      }
    }else if(layer.key==='tails'||layer.key==='heads'){
      if(s.chordLinks!==false&&layer.key==='tails'&&shown.length>1){
        const groups=new Map();
        for(const t of shown){
          if(t.at<now-12*rate||faded.has(t))continue;
          const pair=groups.get(t.at);
          if(!pair)groups.set(t.at,[t.lane,t.lane]);
          else {pair[0]=Math.min(pair[0],t.lane);pair[1]=Math.max(pair[1],t.lane);}
        }
        for(const [at,[lo,hi]] of groups){
          if(lo===hi)continue;
          const p=pct(at),a=y(lo,p),b=y(hi,p);
          const frame=layerTime(layer,p*1000);
          const arc=(y(3,p)-y(5,p))*(hi-lo)**2/12;
          c.globalAlpha=frame.opacity*Math.min(alphaAt(a),alphaAt(b),alphaAt((a+b+arc)/2));
          if(!c.globalAlpha)continue;
          if(show){showConnector(c,geo,show,lo,hi,p,inkFor(frame,show.m.trim));continue;}
          chord(c,x(lo,p),a,x(hi,p),b,radius*frame.scale*(1-.52*fan*(1-p)),opts.compact,
            frame.color||s.ink,arc,frame.color||color(lo),frame.color||color(hi));
        }
      }
      for(const t of shown){
        const k=t.lane,held=active.get(k)===t;
        const p=held?1:pct(t.at),xx=x(k,p),yy=y(k,p),long=t.kind==='hold';
        const frame=layerTime(layer,p*1000),tint=inkFor(frame,color(k,long));
        const fit=frame.scale*fitFor(t),d=sizeAt(p,fit);
        // In depth/arc views the approach is most compressed at the top.
        // Bound the face by the tightest spacing, including its dark edge.
        const maxHeight=show?Math.max(3,(spacing.get(t)??Infinity)*(1-.46*fan)*.5-2):Infinity;
        const muted=faded.has(t);
        const opacity=muted?frame.opacity*.37*clamp((t.end-now)/(100*rate),0,1):frame.opacity;
        c.globalAlpha=opacity;
        if(layer.key==='tails'){
          if(long&&t.end>now){
            const tail=pct(t.end);
            if(regions)pathMarks('tails',k,tail,p,d*.8);
            if(show)showSustain(c,geo,t,k,tail,p,show,tint,held,muted);
            else if(skin){
              const beam=frame.color||feel.contrast&&tint||(tint===skin.hold?skin.beam:tint);
              concertHold(c,geo,k,tail,p,s,beam,held,fit*s.size*symbolScale,reduce);
            }else holdTrail(c,geo,k,tail,p,s,tint,held,frame.scale*symbolScale,reduce);
          }
          continue;
        }
        const key=s.hints||hand||sim.options.duet||(sim.mode==='perform'&&sim.rule!=='rhythm')?label(t):'';
        const full=skin&&s.keys[k].shape==='signature';
        const head=(q,caption,tail=false)=>{
          const xe=x(k,q),ye=y(k,q),rr=sizeAt(q,fit);
          c.globalAlpha=opacity*alphaAt(ye);
          if(!c.globalAlpha)return;
          if(regions)regions.push({key:'heads',lane:k,x:xe,y:ye,rx:rr,ry:rr,q,at:t.at,
            curve:q>.05&&q<.95?slot*Math.sin(Math.PI*q):0});
          if(frame.angle){c.save();applyLayerPose(c,frame,xe,ye,w,h);}
          if(show)showNote(c,geo,k,q,show,t,tint,fit*s.size*symbolScale,held,tail,simultaneous.get(t.at)>1,caption,feel.contrast,maxHeight);
          else if(full)concertNote(c,skin,xe,ye,rr,tint,long,caption,reduce?0:s.glow,!!feel.contrast);
          else seal(c,s,s.keys[k].shape,xe,ye,rr,tint,caption,reduce?0:s.glow,!!feel.contrast);
          if(frame.angle)c.restore();
        };
        const release=long&&(show||skin||sim.options.noteMode==='hard')&&t.end<=now+approach;
        // On the enhanced boards the smaller release chevron must stay
        // above the held face as both centres meet on the judgement line.
        const front=show&&held;
        if(release&&!front)head(pct(t.end),'',true);
        if(muted)continue;
        head(p,key);
        if(release&&front)head(pct(t.end),'',true);
        if(!show&&(t.kind==='accent'||t.lock))star(c,xx,yy-d*1.3,d*.24,ink.gold);
        if(hand||t.kind==='cut'||t.kind==='pedal'){
          caption(c,t.kind==='cut'?'×':t.kind==='pedal'?'♩':t.kind==='cue'?'↗':'•',xx,yy-d*1.55,Math.max(9,d*.58),s.ink);
        }
      }
    }else if(layer.key==='caps'){
      for(let k=0;k<6;k++){
        const xx=x(k),yy=y(k),tint=inkFor(style,color(k));
        if(regions)regions.push({key:'caps',lane:k,x:xx,y:yy,rx:Math.min(radius*style.scale,slot*.313),ry:Math.min(radius*style.scale,slot*.313)});
        if(style.angle){c.save();applyLayerPose(c,style,xx,yy,w,h);}
        if(show){
          const hit=sim.hits.findLast(v=>v.lane===k&&v.points);
          const age=hit?(sim.now-hit.at)/(130*rate):1;
          showKey(c,geo,k,show,lit(k),tint,!reduce&&age>=0&&age<1?Math.sin(age*Math.PI*1.25)*(1-age):0);
        }else if(skin)pearl(c,xx,yy,Math.min(radius*style.scale,slot*.313),tint,lit(k),opts.compact);
        else target(c,xx,yy,Math.min(radius*style.scale,slot*.313),s,k,tint,lit(k),reduce,opts.compact);
        if(style.angle)c.restore();
        if(opts.preview&&!opts.compact&&!opts.clean){
          const name=keyName((opts.keys||SIX_KEYS)[k]);
          const yKey=Math.min(stageHeight-12,yy+radius*1.58+10);
          const span=Math.min(slot*.83,Math.max(20,name.length*7+8));
          c.beginPath();c.roundRect(xx-span/2,yKey-9,span,18,4);
          c.fillStyle=ink.snow+'eb';c.fill();c.strokeStyle=ink.ink+'79';c.lineWidth=1;c.stroke();
          c.font='650 11px system-ui';c.textAlign='center';c.textBaseline='middle';c.fillStyle=ink.ink;
          c.fillText(name,xx,yKey,Math.max(4,span-5));
        }
      }
    }else{
      if(layer.key==='ring')for(const [k,t] of active){
        const remaining=clamp((t.end-now)/Math.max(1,t.end-t.at),0,1);
        const frame=layerTime(layer,(1-remaining)*1000);
        const r=Math.min(slot*.266,sizeAt(1,frame.scale*fitFor(t)));
        c.globalAlpha=frame.opacity*alphaAt(y(k));
        if(regions)regions.push({key:'ring',lane:k,x:x(k),y:y(k),rx:r*1.45,ry:r*1.45});
        if(frame.angle){c.save();applyLayerPose(c,frame,x(k),y(k),w,h);}
        if(show){
          const age=(sim.now-t.at)/(200*rate);
          if(age>=0&&age<1&&!reduce){
            c.globalAlpha*=1-age;
            showImpact(c,geo,k,show,{points:.78,kind:'hold'},age,inkFor(frame,color(k,true)),s.particles);
          }
        }else holdBloom(c,x(k),y(k),r,frame.color||color(k,true),remaining,reduce||opts.compact,s.glow,s.particles);
        if(frame.angle)c.restore();
      }
      let used=0;
      for(let j=sim.hits.length-1;j>=0;j--){
        const hit=sim.hits[j];
        const p=(sim.now-hit.at)/rate/(layer.key==='grade'?Math.max(365,s.decay):dense?Math.min(s.decay,210):s.decay);
        if(p<0||p>1)continue;
        const frame=layerTime(layer,p*1000);
        const k=hit.lane,hx=x(k),hy=y(k);
        if(used&(1<<k))continue;
        used|=1<<k;
        const isHold=hit.kind==='hold'||Number.isFinite(hit.release);
        const tint=inkFor(frame,!hit.points?ink.missText:color(k,isHold));
        c.globalAlpha=(1-p*p)*frame.opacity;
        if(layer.key==='ring'){
          if(regions)regions.push({key:'ring',lane:k,x:hx,y:hy,rx:radius*1.7,ry:radius*1.7});
          if(frame.angle){c.save();applyLayerPose(c,frame,hx,hy,w,h);}
          if(show)showImpact(c,geo,k,show,hit,p,tint,s.particles);
          else if(!hit.points)missedPulse(c,hx,hy,Math.min(slot*.43,h*.054*frame.scale),p,reduce);
          else {
            if(opts.compact)c.globalAlpha*=.48;
            const r=Math.min(slot*.225,radius*frame.scale);
            if(skin)concertFlash(c,skin,hx,hy,r,s,p,tint,reduce,Number.isFinite(hit.release));
            else {
              if(!reduce)impactCore(c,hx,hy,r,tint,p,s.glow,s.particles);
              burst(c,hx,hy,r,s,p,tint,reduce);
            }
          }
          if(frame.angle)c.restore();
        }else if(layer.key==='grade'&&!opts.compact){
          // One centre callout per chord. A simultaneous error must not be
          // hidden by a later successful note in the same update.
          let event=hit;
          for(let n=j-1;n>=0&&hit.at-sim.hits[n].at<=12*rate;n--)if(sim.hits[n].points<event.points)event=sim.hits[n];
          const tint=inkFor(frame,!event.points?ink.missText:event.points===1?ink.gold:ink.ice);
          grade(c,field,h,geo,s,event,p,tint,frame,{...opts,noteMode:sim.options.noteMode},reduce);
          break;
        }
      }
    }
    c.restore();
  }
  if(opts.ghost)for(const hit of opts.ghost.hits){
    if(now-hit.at>400||now<hit.at)continue;
    const xx=x(hit.lane),yy=y(hit.lane);
    stroke(c,xx-17,yy+8,xx+17,yy+8,3,ink.ghost);
  }
}

// Miniatures use the same note, track, sustain,
// judgement and effect renderer as a running session. No song is loaded.
const study=[
  [2,429],[4,543,1350],[0,604],[1,936,1610],[5,1163],[3,1420]
].map(([lane,at,end])=>({lane,at,end:end||at,kind:end?'hold':'tap'}));
const sample={
  mode:'fall',options:{speed:1},begin:0,limit:study.length,chart:{targets:study},now:0,
  status:new Uint8Array(study.length),holds:new Map(),visualAt:()=>true,
  hits:[{at:-47,points:2,lane:3,grade:'perfect',delta:0}]
};
const example=[
  [1,0,1297],[4,0],[3,405],[2,665],[5,665],[0,863],[4,914,1772]
].map(([lane,at,end])=>({lane,at,end:end||at,kind:end?'hold':'tap'}));
const design={...sample,chart:{targets:example},limit:example.length,options:{speed:1,reduceMotion:true},
  status:new Uint8Array(example.length),hits:[]};
export function drawDesign(c,w,h,theme,{compact=false,media=false,flat=false,feel={},noteMode,veil,keys=SIX_KEYS,fieldWidth,fieldHeight}={}){
  const skin=concert(theme.source);
  if(!media)stageBackdrop(c,w,h,theme,0,0);
  const stage={...design,options:{...design.options,noteMode,veil}};
  // A still compares the same symbols across every skin. A user's fast
  // mobile scroll or latency calibration must not push the release offscreen.
  drawSix(c,w,h,stage,{theme,media,flat,feel:{...feel,speed:1,visual:0},preview:true,compact,motion:0,clean:!!skin,keys,fieldWidth,fieldHeight},v=>keyName(keys[v.lane]));
}
export function drawSwatch(c,w,h,theme){
  if(concert(theme.source))return drawDesign(c,w,h,theme,{compact:true});
  const grad=c.createLinearGradient(0,0,0,h);
  grad.addColorStop(0,ink.ink);grad.addColorStop(1,ink.coat);
  c.fillStyle=grad;c.fillRect(0,0,w,h);
  drawSix(c,w,h,sample,{theme,preview:true,compact:true,pressed:new Set([3])},v=>keyName(SIX_KEYS[v.lane]));
}
