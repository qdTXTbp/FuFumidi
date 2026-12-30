/** Editing coordinates are beats and parameter values, never canvas pixels. */
export function nearestNode(points,x,y,xOf,yOf,radius=7) {
  let index=-1, limit=radius*radius;
  for(let i=0;i<points.length;i++) {
    const p=points[i],dx=xOf(p.beat)-x;
    if (dx>radius) break;
    if (dx < -radius) continue;
    const distance=dx*dx+(yOf(p.value)-y)**2;
    if(distance<=limit){limit=distance;index=i;}
  }
  return index;
}
export function moveNode(points,index,to) {
  if(!points[index]) return points;
  const left=points[index-1],right=points[index+1];
  const low=left?Math.min(left.beat+.001,points[index].beat):0;
  const high=right?Math.max(right.beat-.001,points[index].beat):Infinity;
  const next=points.slice();
  next[index]={beat:Math.max(low,Math.min(high,to.beat)),value:to.value};
  return next;
}

/** Preserve the precise point under the pointer, including a new point
 * inserted between two old ones or a snap onto an existing beat. */
export function startNode(points, hit, at) {
  if (hit >= 0) return { index:hit, pts:points };
  const index = points.findIndex(p => Math.abs(p.beat - at.beat) < .0005);
  if (index >= 0) {
    const pts = points.slice();
    pts[index] = { ...at, beat:points[index].beat };
    return { index, pts };
  }
  const pts = points.concat(at).sort((a,b) => a.beat-b.beat);
  return { index:pts.indexOf(at), pts };
}

/** Interpolate missed pointer samples; for a straight line pass the immutable
 * before-state every time, so shortening/reversing restores untouched nodes. */
export function brushStroke(points,from,to,{step=.02,radius=.001,erase=false}={}) {
  const [a,b]=from.beat<to.beat?[from,to]:[to,from];
  const before=[],after=[];
  for(const p of points){
    if(p.beat<a.beat-radius)before.push(p);
    else if(p.beat>b.beat+radius)after.push(p);
  }
  if(erase)return before.concat(after);
  if(a.beat===b.beat)return before.concat(to,after);
  const span=b.beat-a.beat;
  const count=Math.min(4096,Math.max(1,Math.round(span/Math.max(.001,step))));
  before.push(a);
  for(let i=1;i<count;i++) {
    const ratio=i/count;
    const beat=Math.round((a.beat+span*ratio)*1000)/1000;
    if(beat<=before.at(-1).beat||beat>=b.beat)continue;
    before.push({beat,value:a.value+(b.value-a.value)*ratio});
  }
  return before.concat(b,after);
}
export const sameNodes=(a,b)=>a.length===b.length && a.every((p,i)=>p.beat===b[i].beat && p.value===b[i].value);

// Work only inside the brush footprint. Sampling the entire curve down when it
// reaches a capacity would silently change pitches in earlier verses.
export function pitchStroke(source, from, to, kind) {
  const span = Math.abs(from.beat-to.beat);
  const radius = 1 / 64;
  const lo = Math.min(from.beat,to.beat), hi = lo + span;
  if (kind === 'smooth') {
    return source.map((p,i) => {
      if (!i || i===source.length-1 || p.beat < lo-.4 || p.beat > hi+.4) return p;
      return { ...p, value:Math.round((source[i-1].value+p.value+source[i+1].value)/3) };
    });
  }
  const out = brushStroke(source, from, to, {step:kind==='draw'?1/32:1/16, radius});
  const waves = Math.max(1,Math.round(span*1.5));
  const amplitude = kind === 'sine' ? (to.value-from.value)*.5 : 0;
  return out.map(p => {
    if (p.beat<=lo || p.beat>=hi) return p;
    const phase = (p.beat-from.beat)/(to.beat-from.beat);
    const v = p.value + amplitude*Math.sin(phase*waves*Math.PI*2);
    return {beat:p.beat,value:Math.round(Math.min(200,Math.max(-200,v)))};
  });
}
