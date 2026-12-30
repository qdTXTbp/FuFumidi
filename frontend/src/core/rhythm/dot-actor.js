import { DOT_ATLAS, DOT_FRAME, dotFrame } from '../dot-motion.js';
import { RHYTHM_INK } from '../palette.js';
import { barAt, beatNumber, clamp } from './score.js';
import { beatDuration } from './show-clock.js';

// Play the atlas on the same transport as notes. Never start a second RAF or
// await a texture in the audio loop. All sessions share one decoded image.
let atlas;
export function warmDot() {
  if (!atlas && typeof Image==='function') {
    atlas = new Image();
    atlas.decoding='async';
    atlas.src=DOT_ATLAS;
    atlas.decode?.().catch(()=>{});
  }
  return atlas;
}

// Place Dot in the left margin outside even a wide or curved six-key stage.
// In focus mode or with no safe margin, keep all space for gameplay.
export function dotSeat(w,h,fieldWidth) {
  // Reserve the full destination rectangle, including the transparent atlas
  // edges. The two-pixel inset also covers the wider lip of the pedestal.
  const available=Math.floor((w-fieldWidth)/2),pad=2;
  const ratio=DOT_FRAME.width/DOT_FRAME.height;
  const height=Math.floor(Math.min(190,h*.235,(available-2*pad)/ratio));
  if (height<52) return null;
  const width=Math.round(height*ratio);
  const left=clamp(Math.round(Math.min(w*.105,available*.55)-width/2),pad,available-pad-width);
  const x=left+width/2;
  const y=Math.max(h*.20,Math.round(h*.545-height));
  if (y+height>h*.73) return null;
  return {x,y,height};
}

export function createDotClock() {
  return function pose(sim,reduce=false,now=sim.now,show=sim.show) {
    const actor=show.actor;
    if (reduce) return dotFrame('idle',0,{reduce:true});
    if (now<sim.start) return dotFrame('wave',Math.max(0,now-sim.start+1040));
    if (sim.waiting) return dotFrame('waiting',now);
    const elapsed=now-((show===sim.show?sim.actorAt:show.actorAt)??-Infinity);
    if (['jump','wave','bow'].includes(actor) && elapsed>=0 && elapsed<({jump:653,wave:1040,bow:940})[actor]) {
      return dotFrame(actor,elapsed);
    }
    const {miss,jump}=sim.reaction||{
      miss:sim.last&&!sim.last.points?sim.last.at:-Infinity,
      jump:sim.last?.points&&sim.stats?.combo&&sim.stats.combo%12===0?sim.last.at:-Infinity
    };
    const age=sim.now-Math.max(miss,jump);
    if(age>=0&&age<(miss>=jump?780:650))return dotFrame(miss>=jump?'failed':'jump',age);
    if (actor==='idle' && (elapsed<1150 || (!sim.next || sim.next.at-now>1850))) return dotFrame('idle',now);
    const bar=barAt(sim.music,now);
    if (!bar) return dotFrame('idle',now);
    // Follow tempo ramps and avoid flashing through all six poses at high BPM.
    const beat=beatNumber(bar,now);
    const stride=beatDuration(bar,now)<350?2:1;
    const phase=((beat/stride)%1+1)%1;
    return dotFrame('conduct',phase*1000,{cycle:1000});
  };
}

// Elliptical brass rim sits under the non-transparent baseline of the sprite.
function plinth(c,seat,tint,base,hit) {
  const {x,y,height:h}=seat,w=h*.305;
  c.save();c.translate(x,y+h*.964);
  c.fillStyle=base;c.globalAlpha=.9;
  c.beginPath();
  c.ellipse(0,h*.024,w*.945,h*.053,0,0,Math.PI*2);
  c.fill();
  c.strokeStyle=tint;c.lineWidth=.9;
  c.beginPath();c.ellipse(0,h*.027,w*.94,h*.052,0,.03,Math.PI-.03);
  c.stroke();
  c.beginPath();c.ellipse(0,0,w,h*.058,0,0,Math.PI*2);
  c.fill();c.stroke();
  c.scale(1,.2);
  const glow=c.createRadialGradient(0,0,0,0,0,w*1.4);
  glow.addColorStop(0,tint);glow.addColorStop(1,'transparent');
  c.fillStyle=glow;c.globalAlpha=.48+.35*hit;
  c.fillRect(-w*1.4,-w*1.4,w*2.8,w*2.8);
  c.globalAlpha=.52+.45*hit;
  c.beginPath();c.arc(0,0,w*(.74+hit*.24),0,Math.PI*2);c.stroke();
  c.restore();
}

// The concert pedestal is load-bearing: its shaft extends to the floor and
// the light cone ends at the same contact ellipse used for the sprite.
function rostrum(c,seat,h,production){
  const {m,visual:v}=production;
  const {x,height}=seat,top=seat.y+height*.968;
  const r=height*.308,foot=Math.max(top+r*.34,h*.79);
  c.save();
  const shaft=c.createLinearGradient(x-r*.72,0,x+r*.72,0);
  for(const [at,color] of [[0,m.deep],[.19,m.front],[.42,m.rim],[.55,m.front],[1,m.deep]])shaft.addColorStop(at,color);
  const shaftWidth=r*.57;
  const light=c.createLinearGradient(0,seat.y-height*.25,0,top);
  light.addColorStop(0,m.snow+'00');light.addColorStop(.76,m.trim+'37');light.addColorStop(1,m.snow+'65');
  c.globalAlpha=.48+v.beatGlow*.35;
  c.fillStyle=light;c.beginPath();c.moveTo(x-r*.32,seat.y-height*.25);c.lineTo(x+r*.2,seat.y-height*.25);
  c.lineTo(x+r*1.47,top);c.lineTo(x-r*1.46,top);c.closePath();c.fill();
  c.globalAlpha=1;
  const step=(y,width,fill,edge)=>{
    c.beginPath();c.ellipse(x,y,width,r*.16,0,0,Math.PI*2);
    c.fillStyle=fill;c.fill();
    if(edge){c.lineWidth=1;c.strokeStyle=edge;c.stroke();}
  };
  step(foot+r*.15,1.39*r,m.deep+'8a');
  for(let i=2;i>=0;i--)step(foot+i*r*.085,r*(.8+i*.14),shaft,i===1?m.trim:m.deep);
  c.fillStyle=shaft;c.fillRect(x-shaftWidth,top,2*shaftWidth,foot-top);
  for(const side of [-1,1]){
    c.fillStyle=m.trim;
    c.fillRect(x+side*shaftWidth*.78,top,1,foot-top);
  }
  step(foot,.75*r,m.front,m.trim);step(top+r*.15,r*.8,m.base,m.rim);
  step(top+r*.09,r,m.deep,m.trim);
  c.restore();
}

export function makeDotActor() {
  const clock=createDotClock(),image=warmDot();
  return function paintDot(c,sim,w,h,fieldWidth,reduce,theme,production,now=sim.now,show=sim.show) {
    if (!image?.complete || image.naturalWidth!==DOT_FRAME.width*DOT_FRAME.cols ||
        image.naturalHeight!==DOT_FRAME.height*DOT_FRAME.rows) return;
    const seat=dotSeat(w,h,fieldWidth);
    if (!seat) return;
    const stage=production?.id==='theatre'?production:null;
    if(stage){
      seat.y=Math.round(h*.705-seat.height);
      rostrum(c,seat,h,stage);
    }
    const visual=stage?.visual;
    let pose=clock(sim,reduce,now,show);
    if(visual&&!reduce&&now>=sim.start&&!sim.waiting){
      const elapsed=now-((show===sim.show?sim.actorAt:show.actorAt)??-Infinity);
      if(elapsed>=1150){
        if(visual.close>.08)pose=dotFrame('bow',Math.min(885,visual.close*970));
        else if(visual.section==='rest'&&!sim.last?.points)pose=dotFrame('waiting',now);
        else if(pose.row===7&&visual.emphasis>.12)pose=dotFrame('conduct',Math.pow(visual.beat,.74)*1000,{cycle:1000});
      }
    }
    const {row,col}=pose;
    const {width:sw,height:sh}=DOT_FRAME;
    const height=clamp(seat.height,52,sh),width=Math.round(height*sw/sh);
    c.save();
    const hit=!reduce&&sim.last?.points?clamp(1-(sim.now-sim.last.at)/300,0,1):0;
    plinth(c,seat,stage?.m.trim||theme?.keys?.[0]?.color||RHYTHM_INK.gold,stage?.m.base||theme?.base||RHYTHM_INK.coat,
      Math.max(hit,visual?.beatGlow||0));
    c.imageSmoothingEnabled=true;
    c.drawImage(image,col*sw,row*sh,sw,sh,Math.round(seat.x-width/2),seat.y,width,height);
    c.restore();
  };
}
