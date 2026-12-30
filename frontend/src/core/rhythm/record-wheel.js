import {pointerDrag} from '../direct-manipulation.js';

const tau=2*Math.PI;
const within=(v,min,max)=>Math.max(min,Math.min(max,v));

// Clockwise turns from twelve o'clock. On a relative drag the current angle
// is unwrapped, so a pointer passing 12:00 does not jump to the opposite end.
export function dialAngle(x,y){
  return (Math.atan2(x,-y)/tau+1)%1;
}
export function turnDelta(from,to){
  const d=to-from;
  return d>.5?d-1:d<-.5?d+1:d;
}

export function rotaryGesture({mode,enabled,position,steps=12,preview,commit,cancel}){
  function start(e,s){
    if(!enabled())return false;
    const {left,top,width,height}=s.root.getBoundingClientRect();
    const cx=left+width/2,cy=top+height/2;
    const angle=dialAngle(s.x-cx,s.y-cy);
    return {cx,cy,angle,start:position(),turns:0,minimum:width*.16};
  }
  function value(d){
    return mode==='track'?d.turns*steps:within(d.start+d.turns,0,1);
  }
  return pointerDrag({threshold:3,consumeTap:true,start,
    move(e,{payload:d,x,y}) {
      if(Math.hypot(x-d.cx,y-d.cy)<d.minimum){d.angle=null;return;}
      const angle=dialAngle(x-d.cx,y-d.cy);
      if(d.angle!==null)d.turns+=turnDelta(d.angle,angle);
      // Avoid winding up at either end. Reversal takes effect immediately.
      if(mode==='seek')d.turns=within(d.turns,-d.start,1-d.start);
      d.angle=angle;
      if(!enabled())return;
      preview(value(d));
    },
    commit(e,{payload:d}){if(enabled())commit(value(d));else cancel(d.start);},
    tap(e,{payload:d}){
      if(!enabled()){cancel(d.start);return;}
      if(mode==='seek')commit(d.angle);
      else commit(d.angle<.5?1:-1);
    },
    cancel(_,s){cancel(s.payload.start);}
  });
}

export function wheelStep(enabled,choose){
  let amount=0, at=-Infinity;
  return e=>{
    if(e.defaultPrevented||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey||
        !enabled()||Math.abs(e.deltaX)>Math.abs(e.deltaY)||!e.deltaY)return;
    e.preventDefault();
    const dy=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?96:1);
    if(e.timeStamp-at>160||dy*amount<0)amount=0;
    at=e.timeStamp;
    amount+=dy;
    if(Math.abs(amount)>=36){const step=Math.sign(amount);amount=0;choose(step);}
  };
}

export function recordWheel({count,enabled,spacing,preview,choose}) {
  const rail=target=>target.closest?.('.lv-now,.lv-orbit,.lv-drag-strip');
  const allowed=()=>enabled()&&count()>1;
  const drag=pointerDrag({capture:false,threshold:5,
    start(e){
      if(!allowed()||e.ctrlKey||e.metaKey||!rail(e.target))return false;
      return {space:Math.max(32,spacing()),slots:0};
    },
    move(e,s) {
      if(!allowed()){drag.cancel();return;}
      const d=s.payload,raw=-s.dy/d.space;
      // Hysteresis stabilises the cover highlight around half a slot.
      if(Math.abs(raw-d.slots)>(d.slots ? .64 : .38))d.slots=Math.sign(raw)*Math.max(1,Math.round(Math.abs(raw)));
      if(Math.abs(raw)<.36)d.slots=0;
      preview(d.slots,d.slots-raw);
    },
    commit(e,s) {
      const delta=-s.dy/s.payload.space;
      const slots=Math.sign(delta)*Math.round(Math.abs(delta));
      preview(null,0);
      if(allowed() && slots%count())choose(slots);
    },
    cancel:()=>preview(null,0),
  });
  const step=wheelStep(()=>!drag.active&&allowed(),choose);
  return {get active(){return drag.active;},down:drag.down,cancel:drag.cancel,wheel:e=>{if(rail(e.target))step(e);}};
}
