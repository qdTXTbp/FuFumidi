import {pointerDrag} from './direct-manipulation.js';

const clamp=(v,min,max)=>Math.max(min,Math.min(max,v));
export const clampZoom=value=>clamp(Math.round(value*100)/100,.3,1.8);

export function edgeIndex(map,tick,edge){
  // The end of a selection belongs to the previous bar, including at page breaks.
  return clamp(map.indexAt(Math.max(0,tick-(edge==='to'?1:0))),0,map.count-1);
}

export function edgePosition({geom,rect},tick){
  const pos=(geom.xAt(tick)-geom.left)/(geom.right-geom.left);
  return rect.left+clamp(pos,0,1)*rect.width;
}

// The inverse of the engraved, piecewise axis. Linear interpolation over the
// bar width would miss notes beside a clef or a signature change.
export function scoreTickAt(box,bar,pointerX){
  let lo=bar.start,hi=bar.end;
  if(pointerX<=edgePosition(box,lo))return lo;
  if(pointerX>=edgePosition(box,hi))return hi;
  while(lo+1<hi){
    const mid=lo+Math.floor((hi-lo)/2);
    if(edgePosition(box,mid)<=pointerX)lo=mid;
    else hi=mid;
  }
  return pointerX-edgePosition(box,lo)<edgePosition(box,hi)-pointerX?lo:hi;
}

export function constrainRange(range,edge,tick,total) {
  if(!range||!['from','to'].includes(edge)||!Number.isFinite(tick)||!(range.to>range.from)||!(total>0))return null;
  const from=clamp(Math.round(range.from),0,total-1),to=clamp(Math.round(range.to),from+1,total);
  return edge==='from'?{from:clamp(Math.round(tick),0,to-1),to}:{from,to:clamp(Math.round(tick),from+1,total)};
}

export function pointerRange(range,edge,box,x,map,song,mods={}) {
  const bar=map.at(box.index);
  let tick=scoreTickAt(box,bar,x);
  if(!mods.altKey){
    const unit=mods.shiftKey?Math.max(1,song.tpb*4/bar.den):bar.length;
    tick=clamp(bar.start+Math.round((tick-bar.start)/unit)*unit,bar.start,bar.end);
  }
  // Crossing the other grip must not reverse a loop or collapse it into
  // a one-tick sliver. Retain one full local unit where the score allows it.
  if(!mods.altKey){
    if(edge==='from'&&tick>=range.to){
      const b=map.at(edgeIndex(map,range.to,'to'));
      tick=mods.shiftKey?Math.max(b.start,range.to-song.tpb*4/b.den):b.start;
    }
    if(edge==='to'&&tick<=range.from){
      const b=map.at(edgeIndex(map,range.from,'from'));
      tick=mods.shiftKey?Math.min(b.end,range.from+song.tpb*4/b.den):b.end;
    }
  }
  return constrainRange(range,edge,tick,song.totalTicks);
}

export function keyboardRange(range,edge,map,song,key,mods={}){
  if(!range||!['from','to'].includes(edge))return null;
  const dir=['ArrowLeft','ArrowDown'].includes(key)?-1:['ArrowRight','ArrowUp'].includes(key)?1:0;
  const tick=range[edge];
  let target;
  if(dir){
    const bar=map.at(edgeIndex(map,tick,dir>0?'from':'to'));
    target=mods.altKey?tick+dir:mods.shiftKey?tick+dir*song.tpb*4/bar.den:dir>0?bar.end:bar.start;
  }else if(key==='Home')target=edge==='from'?0:map.at(edgeIndex(map,range.from,'from')).end;
  else if(key==='End')target=edge==='to'?song.totalTicks:map.at(edgeIndex(map,range.to,'to')).start;
  else return null;
  if(edge==='from'?target>=range.to:target<=range.from)return range;
  return constrainRange(range,edge,target,song.totalTicks);
}

export function linkedLoop(song,map,start,end){
  const from=clamp(Math.round(start),0,song.totalTicks),to=clamp(Math.round(end),0,song.totalTicks);
  if(!(to>from))return null;
  const a=map.midiToAudio(song.baseSec(from)),b=map.midiToAudio(song.baseSec(to));
  if(!Number.isFinite(a)||!Number.isFinite(b)||b-a<.1-1e-8)return null;
  return {from,to,a,b};
}

const dist=(a,b)=>Math.max(1,Math.hypot(a.x-b.x,a.y-b.y));
const mid=(a,b)=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2});

// A single gesture owns preview state. Panning, boundary drags and pinch
// preview are mutually exclusive. Runtime changes happen once at release.
export function scoreGestures(api){
  let auto=0;
  function moveEdge(s){
    const p=s.payload,r=s.root.getBoundingClientRect();
    const pos=api.viewport()?.barAt(clamp(s.x,r.left+12,r.right-17),clamp(s.y,r.top+8,r.bottom-8));
    if(pos&&p.song===api.song()){
      const range=pointerRange(p.range,p.edge,pos,s.x,api.map(),p.song,p);
      if(range)api.preview(range);
    }
    if(!auto){
      const border=clamp(r.height*.1,18,42);
      const amount=Math.max(0,s.y-r.bottom+border)-Math.max(0,r.top+border-s.y);
      if(amount)auto=requestAnimationFrame(()=>{
        auto=0;
        if(drag.state!==s)return;
        const top=s.root.scrollTop;
        s.root.scrollTop+=clamp(Math.round(amount*.62),-28,28);
        if(top!==s.root.scrollTop)moveEdge(s);
      });
    }
  }
  function zoomPreview(s){
    const a=s.payload.pinch,b=a.other;
    const transform=api.score()?.style;
    if(!transform)return;
    a.value=clampZoom(a.start*dist(s,b)/a.span);
    const next=mid(s,b);
    a.dx=next.x-a.center.x;
    a.dy=next.y-a.center.y;
    transform.transformOrigin=a.origin;
    transform.transform='translate('+a.dx+'px,'+a.dy+'px) scale('+(a.value/a.start)+')';
    api.moving(true);
  }
  function release(s,accept){
    cancelAnimationFrame(auto);auto=0;
    const p=s.payload;
    if(p.pinch){
      const a=p.pinch;
      if(s.root.hasPointerCapture?.(a.id))s.root.releasePointerCapture(a.id);
      const style=api.score()?.style;
      if(style){style.removeProperty('transform');style.removeProperty('transform-origin');}
      if(accept&&a.value!==a.start)api.zoom(a.value,a.anchor,a.dx,a.dy);
      else if(accept){
        s.root.scrollLeft=p.left-a.dx;
        s.root.scrollTop=p.top-a.dy;
      }
    }else if(p.edge){
      api.finish(accept&&s.moved&&p.song===api.song(),p.active);
    }
    if(!accept){
      s.root.scrollTop=p.top;
      s.root.scrollLeft=p.left;
      api.setFollow(p.follow);
    }
    api.moving(false);
  }
  function start(e){
    const edge=e.target.closest?.('[data-score-edge]')?.dataset.scoreEdge;
    if(!edge&&(!api.reading()||e.shiftKey||e.target.closest?.('a,button,input,select')))return false;
    const root=e.currentTarget,rect=root.getBoundingClientRect();
    if(e.clientX>=rect.left+root.clientLeft+root.clientWidth||e.clientY>=rect.top+root.clientTop+root.clientHeight)return false;
    const range=api.range();
    if(edge&&(!range||!api.viewport()))return false;
    return {edge,range,active:api.looping(),song:api.song(),follow:api.follow(),top:root.scrollTop,left:root.scrollLeft};
  }
  const drag=pointerDrag({
    capture:false,start,
    move(e,s){
      api.setFollow(false);
      const p=s.payload;
      if(p.pinch)return zoomPreview(s);
      if(p.edge){
        p.shiftKey=e.shiftKey;p.altKey=e.altKey;moveEdge(s);return;
      }
      api.moving(true);
      s.root.scrollTop=p.top-s.dy;
      s.root.scrollLeft=p.left-s.dx;
    },
    tap:(_,s)=>release(s,!!s.payload.pinch),
    commit:(_,s)=>release(s,true),
    cancel:(reason,s)=>release(s,reason==='pinch')
  });
  function down(e){
    const s=drag.state;
    if(!s)return drag.down(e);
    if(s.kind!=='touch'||e.pointerType!=='touch'||s.id===e.pointerId||
      s.payload.pinch||s.payload.edge||!api.viewport()||!api.reading())return;
    const other={x:e.clientX,y:e.clientY},center=mid(s,other);
    const rect=api.score().getBoundingClientRect();
    const origin=(center.x-rect.left)+'px '+(center.y-rect.top)+'px';
    const anchor=api.anchor(center.x,center.y);
    s.payload.pinch={id:e.pointerId,other,center,origin,anchor,span:Math.max(12,dist(s,other)),
      start:api.level(),value:api.level(),dx:0,dy:0};
    try{s.root.setPointerCapture(e.pointerId);}catch{drag.cancel();return;}
    api.setFollow(false);
  }
  function move(e){
    const s=drag.state;
    if(s?.payload.pinch?.id!==e.pointerId)return;
    s.payload.pinch.other={x:e.clientX,y:e.clientY};
    zoomPreview(s);
  }
  function end(e){
    if(drag.state?.payload.pinch?.id===e.pointerId)drag.cancel(e.type==='pointerup'?'pinch':'cancel');
  }
  return {down,move,end,cancel:()=>drag.cancel(),get active(){return drag.active;}};
}
