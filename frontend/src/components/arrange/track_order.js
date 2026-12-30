import {nextTick,shallowRef} from 'vue';
import {pointerDrag} from '../../core/direct-manipulation.js';

// MIDI layout rows and singer tracks have different owners and undo stacks.
// Only the input gesture and boundary checks are shared.
export function canMoveTrack(tracks,from,to) {
  if (!Number.isInteger(from) || !Number.isInteger(to) || !tracks[from] || !tracks[to]) return false;
  for (let i=Math.min(from,to);i<=Math.max(from,to);i++) if (tracks[i].locked) return false;
  return true;
}

export function trackOrder({viewport,tracks,height,ruler=0,canMove,commit:place,invalid,scroll,interacting}) {
  const order=shallowRef(null);
  let frame=0,previous=0;
  const allowed=(a,b)=>canMoveTrack(tracks(),a,b)&&(!canMove||canMove(a,b));
  function focus(to) {
    const el=viewport.value,h=height();
    if(!el)return;
    if(to*h<el.scrollTop)el.scrollTop=to*h;
    else if((to+1)*h>el.scrollTop+el.clientHeight-ruler)el.scrollTop=(to+1)*h-el.clientHeight+ruler;
    scroll?.();
    nextTick(()=>el.querySelector('[data-track-order][data-index="'+to+'"]')?.focus({preventScroll:true}));
  }
  function key(e) {
    if(!e.altKey||e.ctrlKey||e.metaKey||!['ArrowUp','ArrowDown'].includes(e.key))return;
    e.preventDefault();e.stopPropagation();
    if(gesture.active)return;
    const from=Number(e.currentTarget.dataset.index),to=from+(e.key==='ArrowUp'?-1:1);
    if(!allowed(from,to))return invalid();
    place(from,to);focus(to);
  }
  function update(s) {
    const el=viewport.value;
    if(!el)return;
    const b=el.getBoundingClientRect(), y=s.y-b.top-ruler;
    const from=s.payload.from;
    const inside=s.x>=b.left&&s.x<b.left+el.clientWidth&&y>=0&&y<el.clientHeight-ruler;
    const to=inside?Math.floor((y+el.scrollTop)/height()):-1;
    const valid=tracks()[from]===s.payload.source&&allowed(from,to);
    order.value={from,to:valid?to:-1};
    s.root.style.cursor=valid?'grabbing':'not-allowed';
    if(!inside)return 0;
    const edge=Math.min(28,(el.clientHeight-ruler)/3);
    return Math.max(0,y-(el.clientHeight-ruler-edge))-Math.max(0,edge-y);
  }
  function autoScroll(now) {
    frame=0;
    const s=gesture.state,el=viewport.value;
    if(!s?.moved||!el)return;
    const speed=update(s);
    if(!speed)return;
    const before=el.scrollTop;
    el.scrollTop+=speed*Math.min(32,previous?now-previous:16)/48;
    previous=now;
    if(before===el.scrollTop)return;
    scroll?.();update(s);
    frame=requestAnimationFrame(autoScroll);
  }
  function finish(s,rollback) {
    cancelAnimationFrame(frame);frame=previous=0;
    order.value=null;s.root.style.cursor='';
    if(rollback&&s.moved&&viewport.value&&tracks()[s.payload.from]===s.payload.source){
      viewport.value.scrollTop=s.payload.top;scroll?.();
    }
    interacting?.(false);
  }
  const gesture=pointerDrag({
    start(e,s){
      const from=Number(s.root.dataset.index);
      if(!viewport.value||!allowed(from,from))return false;
      interacting?.(true);
      return {from,source:tracks()[from],top:viewport.value.scrollTop};
    },
    move(e,s){
      if(update(s)&&!frame)frame=requestAnimationFrame(autoScroll);
    },
    tap(e,s){finish(s,false);},
    cancel(reason,s){finish(s,true);},
    commit(e,s){
      update(s);
      const from=s.payload.from,to=order.value?.to;
      finish(s,!(to>=0));
      if(!(to>=0)||from===to)return;
      place(from,to);focus(to);
    },
  });
  return {order,gesture,key};
}
