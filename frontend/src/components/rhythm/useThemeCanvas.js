import {ref,computed,onBeforeUnmount,watch} from 'vue';
import {pointerDrag} from '../../core/direct-manipulation.js';
import {RHYTHM_INK as ink} from '../../core/palette.js';
import {clamp} from '../../core/rhythm/score.js';
import {rotatable,movable,degrees,localPoint,selectionHandles,pickMark,mutatePose} from '../../core/rhythm/theme-transform.js';

const radians=(p,b)=>Math.atan2(p.y-b.y,p.x-b.x);
const distance=(p,b)=>Math.max(1,Math.hypot(p.x-b.x,p.y-b.y));
const degreesPerRad=180/Math.PI;

export function useThemeCanvas({display,draft,layer,active,key,playing,editing,comparison,imported,
  snapshot,setKeys,checkpoint,repaint,saveLater,curveLocked}){
  const mode=ref('free'),busy=ref(false);
  const editable=computed(()=>editing.value&&!comparison.value&&!imported.value);
  let regions=[],selected=null,w=0,h=0,wanted=null,lastWheel=null;
  const blocked=()=>!editable.value||layer.value.locked||!layer.value.visible;
  function point(e){
    return localPoint(e.clientX??e.x,e.clientY??e.y,display.value.getBoundingClientRect(),w,h);
  }
  function locate(e){
    const p=point(e);
    return pickMark(regions,p.x,p.y,playing.value?null:selected,w,h,!blocked());
  }
  function focus(keyName,lane,box=null){
    if(!editing.value)return;
    playing.value=false;
    active.value=keyName;
    if(Number.isInteger(lane))key.value=lane;
    wanted=box; lastWheel=null;
    repaint();
  }
  function cursor(e){
    if(!editing.value)return;
    const hit=locate(e);
    const disabled=!editable.value||draft.value.layers.find(v=>v.key===hit?.box.key)?.locked||
      (hit?.operation==='curve'&&curveLocked.value);
    display.value.style.cursor=!hit?'default':disabled?'not-allowed':
      hit.operation==='scale'?'nwse-resize':hit.operation==='curve'?'ew-resize':
      hit.operation==='select'?'pointer':drag.active?'grabbing':'grab';
  }
  function release(s,accept){
    const {before,secondary}=s.payload;
    if(secondary&&s.root.hasPointerCapture?.(secondary.id))s.root.releasePointerCapture(secondary.id);
    const changed=JSON.stringify(snapshot())!==JSON.stringify(before);
    if(changed){
      if(accept)checkpoint(before);
      else draft.value=before;
    }
    busy.value=false;
    s.root.style.removeProperty('cursor');
    repaint();saveLater();
  }
  function change(e,s){
    if (blocked() || active.value!==s.payload.box.key) return drag.cancel('changed');
    const {box,op,initial,first,secondary}=s.payload;
    const fine=e.shiftKey||mode.value==='fine' ? .17 : 1;
    const snap=mode.value==='grid'&&!e.altKey;
    const item=layer.value,origin=initial.layers.find(v=>v.key===item.key);
    const p=point(s);
    const dx=(p.x-first.x)*fine,dy=(p.y-first.y)*fine;
    if(secondary){
      const a=secondary.first,b=secondary.now;
      const ratio=distance(p,b)/distance(first,a);
      mutatePose(item,origin,'scale',ratio,0,snap);
      if(rotatable(item.key))mutatePose(item,origin,'rotate',degrees((radians(p,b)-radians(first,a))*degreesPerRad),0,snap);
      if(movable(item.key))mutatePose(item,origin,'move',(dx+b.x-a.x)/(2*w),(dy+b.y-a.y)/(2*h),snap);
    }else if(op==='curve'&&!curveLocked.value){
      const n=initial.keys[key.value].curve+dx/box.curve;
      const grid=snap?20:1000;
      setKeys('curve',clamp(Math.round(n*grid)/grid,-.32,.32));
    }else if(op==='move')mutatePose(item,origin,op,dx/w,dy/h,snap);
    else if(op==='scale')mutatePose(item,origin,op,1+(distance(p,box)/distance(first,box)-1)*fine,0,snap);
    else if(op==='rotate'){
      const a=radians(p,box);
      // Incremental angle keeps the grab stable when crossing +/-180.
      s.payload.turn+=degrees((a-s.payload.angle)*degreesPerRad)*fine;
      s.payload.angle=a;
      mutatePose(item,origin,op,s.payload.turn,0,snap);
    }
  }
  const drag=pointerDrag({
    start(e){
      if(!editing.value||comparison.value)return false;
      const hit=locate(e);
      if(!hit)return false;
      const {box,operation}=hit;
      focus(box.key,box.lane,box);
      if(blocked()||operation==='curve'&&curveLocked.value)return false;
      display.value.focus({preventScroll:true});
      busy.value=true;
      const before=snapshot(),first=point(e);
      return {before,initial:before,box,op:operation,first,angle:radians(first,box),turn:0};
    },
    move:change,
    tap:(_,s)=>release(s,!!s.payload.secondary),
    commit:(_,s)=>release(s,true),
    cancel:(reason,s)=>release(s,reason==='pinch-complete')
  });
  function down(e){
    if(!drag.active)return drag.down(e);
    const s=drag.state;
    if(e.pointerType!=='touch'||s.kind!=='touch'||s.payload.secondary||s.id===e.pointerId)return;
    const first=point(e);
    s.payload.secondary={id:e.pointerId,first,now:first};
    s.payload.first=point(s);s.payload.initial=snapshot();
    try {s.root.setPointerCapture(e.pointerId);}
    catch {drag.cancel('capture');}
  }
  function move(e){
    const s=drag.state;
    if(!s)return cursor(e);
    if(s.payload.secondary?.id===e.pointerId){
      s.payload.secondary.now=point(e);
      change(e,s);
    }else if(s.id===e.pointerId&&s.moved)cursor(e);
  }
  function endTouch(e){
    const s=drag.state;
    if(s?.payload.secondary?.id!==e.pointerId)return;
    if(e.type==='pointerup'){
      s.payload.secondary.now=point(e);
      change(e,s);
    }
    drag.cancel(e.type==='pointerup'?'pinch-complete':'cancel');
  }
  function reset(){
    if(blocked()||drag.cancel())return;
    const before=snapshot();
    lastWheel=null;
    for(const field of ['angle','dx','dy'])delete layer.value[field];
    layer.value.scale=1;
    for(const f of layer.value.frames)f.scale=1;
    if(!curveLocked.value&&['tracks','tails','heads'].includes(active.value))setKeys('curve',0);
    if(JSON.stringify(snapshot())!==JSON.stringify(before))checkpoint(before);
  }
  function adjust(op,dx,dy=0,mark=true){
    if(blocked()||drag.active||op==='curve'&&curveLocked.value)return false;
    const prior=snapshot();
    if(op==='curve')setKeys('curve',clamp(Math.round((draft.value.keys[key.value].curve+dx)*1000)/1000,-.32,.32));
    else mutatePose(layer.value,prior.layers.find(v=>v.key===active.value),op,dx,dy);
    if(JSON.stringify(snapshot())===JSON.stringify(prior))return false;
    if(mark)checkpoint(prior);
    return true;
  }
  function wheel(e){
    if(blocked()||drag.active||playing.value||!e.deltaY||document.activeElement!==display.value)return;
    if(locate(e)?.box.key!==active.value)return;
    if(e.altKey&&!rotatable(active.value))return;
    e.preventDefault();e.stopPropagation();
    const tick=performance.now();
    const n=-Math.sign(e.deltaY)*(e.shiftKey ? .25 : 1);
    const op=e.altKey?'rotate':'scale';
    const single=!lastWheel||lastWheel.item!==layer.value||lastWheel.op!==op||
      tick-lastWheel.tick>250||lastWheel.after!==JSON.stringify(snapshot());
    if(adjust(op,e.altKey?n*5:1+n*.05,0,single))
      lastWheel={tick,item:layer.value,op,after:JSON.stringify(snapshot())};
  }
  function keyboard(e){
    if(e.ctrlKey||e.metaKey||e.altKey||blocked()||drag.active)return;
    lastWheel=null;
    const k=e.key;
    const dx=Number(k==='ArrowRight')-Number(k==='ArrowLeft');
    const dy=Number(k==='ArrowDown')-Number(k==='ArrowUp');
    const step=e.shiftKey||mode.value==='fine'?1:5;
    if(dx||dy){
      if(movable(active.value))adjust('move',dx*step/w,dy*step/h,!e.repeat);
      else if(dx&&['tracks','heads','tails'].includes(active.value))adjust('curve',dx*step*.005,0,!e.repeat);
      else return;
    }else if(k==='Home')reset();
    else if(['=','+','-'].includes(k))adjust('scale',1+(k==='-'?-1:1)*step*.01,0,!e.repeat);
    else if((k==='['||k===']')&&rotatable(active.value))adjust('rotate',k==='['?-step:step,0,!e.repeat);
    else return;
    e.preventDefault();e.stopPropagation();
  }

  // Re-identify a selected mark after each draw; a moving note cannot have
  // its old hit rectangle reused after scrubbing or a viewport resize.
  function draw(c,marks,width,height){
    w=width;h=height;regions=marks||[];selected=null;
    if(!editing.value||playing.value||comparison.value||!layer.value.visible)return;
    let score=Infinity;
    for(const region of regions){
      if(region.key!==active.value)continue;
      const same=wanted?.key===region.key;
      const delta=(region.lane!=null&&key.value!==region.lane?5:0)+
        (same&&wanted.at!==region.at?2:0)+Math.abs((region.q??.5)-(same?wanted.q??.5:.5));
      if(delta<score){score=delta;selected=region;}
    }
    if(!selected)return;
    const {x,y,radiusX:rx,radiusY:ry,scale,rotate}=selectionHandles(selected,w,h);
    c.save();c.globalAlpha=1;
    c.lineWidth=1.3;c.strokeStyle=blocked()?ink.gold:ink.cyan;c.fillStyle=ink.coat;
    c.shadowColor=ink.ink;c.shadowBlur=3;c.beginPath();
    c.roundRect(x-rx,y-ry,rx*2,ry*2,5);c.setLineDash([4,3]);c.stroke();c.setLineDash([]);
    if(!blocked()){
      if(busy.value&&mode.value==='grid'&&movable(selected.key)){
        c.save();c.globalAlpha=.55;c.beginPath();c.moveTo(x,0);c.lineTo(x,h);c.moveTo(0,y);c.lineTo(w,y);c.stroke();c.restore();
      }
      c.fillRect(scale.x-5,scale.y-5,10,10);c.strokeRect(scale.x-5,scale.y-5,10,10);
      if(rotatable(selected.key)){
        c.beginPath();c.moveTo(x,y+(rotate.y<y?-ry:ry));c.lineTo(rotate.x,rotate.y);c.stroke();
        c.beginPath();c.arc(rotate.x,rotate.y,7,0,2*Math.PI);c.fill();c.stroke();
        const a=(layer.value.angle||0)/degreesPerRad;
        c.beginPath();c.moveTo(rotate.x,rotate.y);c.lineTo(rotate.x+5*Math.sin(a),rotate.y-5*Math.cos(a));c.stroke();
      }
    }
    c.restore();
  }
  const cancel=()=>drag.cancel();
  watch([editing,comparison,imported],()=>{cancel();display.value?.style.removeProperty('cursor');});
  onBeforeUnmount(cancel);
  return {down,move,endTouch,keyboard,wheel,draw,mode,busy,focus,reset,cancel};
}
