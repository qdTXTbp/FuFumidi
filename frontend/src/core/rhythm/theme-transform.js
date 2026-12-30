// Presentation-only transforms. Live timing, the judgement rail and input
// geometry never depend on them. Offsets are fractions, angles are degrees.
import {reorderVisible} from '../list-reorder.js';

const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const round=(v,precision)=>Math.round(v*precision)/precision;
export const movable=key=>key==='back'||key==='grade';
export const rotatable=key=>movable(key)||key==='heads'||key==='caps'||key==='ring';
export function degrees(a){
  const bounded=Number.isFinite(a)?round(((a%360+540)%360)-180,10):0;
  return bounded===180?-180:bounded;
}
export function poseFields(layer){
  const pose={};
  if(movable(layer.key)){
    const back=layer.key==='back';
    const dx=Number.isFinite(layer.dx)?round(clamp(layer.dx,back?-.3:-.4,back ? .3 : .4),10000):0;
    const dy=Number.isFinite(layer.dy)?round(clamp(layer.dy,back?-.3:-.45,back ? .3 : .16),10000):0;
    if(dx)pose.dx=dx;
    if(dy)pose.dy=dy;
  }
  const angle=degrees(layer.angle);
  if(angle&&rotatable(layer.key))pose.angle=angle;
  return pose;
}
// Caller owns the enclosing save/restore. An unedited layer doesn't issue
// any canvas operations or change matrix precision.
export function applyLayerPose(c,layer,cx,cy,w,h){
  if(!layer.angle&&!layer.dx&&!layer.dy)return;
  c.translate(cx+(layer.dx||0)*w,cy+(layer.dy||0)*h);
  if(layer.angle)c.rotate(layer.angle*Math.PI/180);
  c.translate(-cx,-cy);
}

export function moveLayer(rows,source,target){
  const a=rows.findIndex(r=>r.key===source),b=rows.findIndex(r=>r.key===target);
  // The stage atmosphere is always rendered beneath the playfield. Neither
  // it nor a locked item may be displaced by dragging through a row.
  if(a===b||a<0||b<0||rows.slice(Math.min(a,b),Math.max(a,b)+1).some(v=>v.locked||v.key==='back'))return rows;
  const next=rows.slice();
  next.splice(b,0,...next.splice(a,1));
  return next;
}

export function galleryOrder(ids,stored){
  const known=new Set(ids),result=[];
  for(const id of stored||[])if(known.delete(id))result.push(id);
  return result.concat([...known]);
}
export function moveCover(ids,visible,from,to){
  return reorderVisible(ids,visible,[from],to,visible.indexOf(from)>visible.indexOf(to));
}

export function applyScale(layer,original,ratio){
  // A keyframed layer uses frame.scale in place of its base scale. Preserve
  // the envelope by applying the gesture once relative to each starting value.
  const size=n=>round(clamp(n*ratio,.55,1.45),100);
  layer.scale=size(original.scale);
  layer.frames.forEach((v,i)=>{v.scale=size(original.frames[i].scale);});
}
export function mutatePose(layer,source,op,dx,dy,snap=false){
  if(op==='move'){
    const d=n=>snap?Math.round(n*40)/40:n;
    layer.dx=d((source.dx||0)+dx);
    layer.dy=d((source.dy||0)+dy);
  }else if(op==='rotate'){
    const angle=(source.angle||0)+dx;
    layer.angle=snap?Math.round(angle/15)*15:angle;
  }else if(op==='scale'){
    const ratio=snap?Math.round(source.scale*dx*20)/20/source.scale:dx;
    applyScale(layer,source,ratio);
    return;
  }
  const values=poseFields(layer);
  for(const k of ['angle','dx','dy']){
    if(values[k])layer[k]=values[k];
    else if(Object.hasOwn(layer,k))delete layer[k];
  }
}

export function localPoint(clientX,clientY,rect,w,h){
  return {x:(clientX-rect.left)*w/Math.max(1,rect.width),y:(clientY-rect.top)*h/Math.max(1,rect.height)};
}

export function selectionHandles(box,w,h){
  const radiusX=Math.max(14,box.rx+4),radiusY=Math.max(14,box.ry+4);
  const x=box.x,y=box.y;
  // Keep handles in the viewport even on an edge note or in a small split.
  const scale={x:clamp(x+radiusX,12,w-12),y:clamp(y+radiusY,12,h-12)};
  const rotate={x:clamp(x,12,w-12),y:y-radiusY<34?Math.min(h-12,y+radiusY+22):y-radiusY-22};
  return {x,y,radiusX,radiusY,scale,rotate};
}
export function pickMark(regions,x,y,selected,w,h,allowTransform=true){
  if(selected&&allowTransform){
    const {scale,rotate}=selectionHandles(selected,w,h);
    const near=p=>Math.hypot(p.x-x,p.y-y)<=12;
    if(near(scale))return {box:selected,operation:'scale'};
    if(rotatable(selected.key)&&near(rotate))return {box:selected,operation:'rotate'};
    if(movable(selected.key)&&Math.hypot(selected.x-x,selected.y-y)<16)return {box:selected,operation:'move'};
  }
  let best=null,score=Infinity;
  for(let i=regions.length-1;i>=0;i--){
    const r=regions[i];
    const distance=Math.max(Math.abs(r.x-x)/Math.max(11,r.rx),Math.abs(r.y-y)/Math.max(11,r.ry));
    if(distance>1)continue;
    const priority=r.key==='back'?20:r.key==='tracks'?6:r.key==='tails'?4:r.key==='ring'?2:0;
    const rank=priority+distance-(selected===r&&r.key!=='back'?3:0);
    if(rank<score){score=rank;best=r;}
  }
  return best?{box:best,operation:movable(best.key)?'move':best.curve?'curve':'select'}:null;
}
