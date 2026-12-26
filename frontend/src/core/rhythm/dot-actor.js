import { DOT_ATLAS, DOT_FRAME, dotFrame } from '../dot-motion.js';
import { RHYTHM_INK } from '../palette.js';
import { barAt, beatNumber, clamp } from './score.js';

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
  const available=Math.max(0,(w-fieldWidth)/2);
  const height=Math.floor(Math.min(190,h*.235,available*1.13));
  if (height<52) return null;
  const x=Math.max(height*.46,Math.min(w*.105,available*.55));
  const y=Math.max(h*.20,Math.round(h*.545-height));
  if (x+height*.39>available || y+height>h*.73) return null;
  return {x,y,height};
}

export function createDotClock() {
  let previous,prevAt=-Infinity,prevCombo=0,prevMiss=-Infinity;
  let reaction='',started=0,duration=0;
  function cue(action,ms,at) {reaction=action;duration=ms;started=at;}
  return function pose(sim, reduce=false) {
    const now=sim.now;
    if (previous!==sim || now<prevAt) {
      previous=sim;prevAt=-Infinity;prevCombo=0;prevMiss=-Infinity;reaction='';
    }
    const actor=sim.show.actor;
    const combo=sim.stats?.combo||0;
    const tm=sim.last?.at??-Infinity;
    if (tm>prevAt && tm<=now && !sim.last?.points && tm-prevMiss>1450) {
      cue('failed',780,tm);prevMiss=tm;
    } else if (combo>0 && Math.floor(combo/12)>Math.floor(prevCombo/12) && tm>=prevAt) {
      cue('jump',650,tm);
    }
    prevAt=now;prevCombo=combo;
    if (reduce) return dotFrame('idle',0,{reduce:true});
    if (now<sim.start) return dotFrame('wave',Math.max(0,now-sim.start+1040));
    if (sim.waiting) return dotFrame('waiting',now);
    const elapsed=now-(sim.actorAt??-Infinity);
    if (['jump','wave','bow'].includes(actor) && elapsed>=0 && elapsed<({jump:653,wave:1040,bow:940})[actor]) {
      return dotFrame(actor,elapsed);
    }
    if (reaction && now>=started && now<started+duration) return dotFrame(reaction,now-started);
    if (actor==='idle' && (elapsed<1150 || (!sim.next || sim.next.at-now>1850))) return dotFrame('idle',now);
    const bar=barAt(sim.music,now);
    if (!bar) return dotFrame('idle',now);
    // Follow tempo ramps and avoid flashing through all six poses at high BPM.
    const beat=beatNumber(bar,now);
    const stride=bar.beat<350?2:1;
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

export function makeDotActor() {
  const clock=createDotClock(),image=warmDot();
  return function paintDot(c,sim,w,h,fieldWidth,reduce,theme) {
    if (!image?.complete || image.naturalWidth!==DOT_FRAME.width*DOT_FRAME.cols ||
        image.naturalHeight!==DOT_FRAME.height*DOT_FRAME.rows) return;
    const seat=dotSeat(w,h,fieldWidth);
    if (!seat) return;
    const {row,col}=clock(sim,reduce);
    const {width:sw,height:sh}=DOT_FRAME;
    const height=clamp(seat.height,52,sh),width=Math.round(height*sw/sh);
    c.save();
    const hit=!reduce&&sim.last?.points?clamp(1-(sim.now-sim.last.at)/300,0,1):0;
    plinth(c,seat,theme?.keys?.[0]?.color||RHYTHM_INK.gold,theme?.base||RHYTHM_INK.coat,hit);
    c.imageSmoothingEnabled=true;
    c.drawImage(image,col*sw,row*sh,sw,sh,Math.round(seat.x-width/2),seat.y,width,height);
    c.restore();
  };
}
