// Events are sorted by start, stably. A prefix maximum cannot prune a single
// pedal-held note followed by a million finished notes. Instead store the
// maximum per 16-event leaf and its ancestors. No replicas of the note data.
const LEAF = 16;
export function intervalTree(events,releases=null) {
  let size = 1;
  while (size * LEAF < events.length) size *= 2;
  const end = new Float64Array(size * 2).fill(-Infinity);
  for (let i=0; i<events.length; i++) {
    const node = size + (i>>>4);
    const value=releases?releases[i]:events[i].end;
    if (value > end[node]) end[node] = value;
  }
  for (let node=size-1; node; --node) end[node] = Math.max(end[node*2],end[node*2+1]);
  return end;
}

// First interval with end > time at or after from. Inclusive for visual tails.
export function nextLive(events, tree, time, from=0, inclusive=false, releases=null) {
  if (!tree) {
    while (from<events.length && (inclusive ? (releases?releases[from]:events[from].end)<time : (releases?releases[from]:events[from].end)<=time)) from++;
    return from;
  }
  const size=tree.length/2;
  let node=size+(from>>>4);
  while (from<events.length) {
    if (tree[node]>time || (inclusive && tree[node]===time)) {
      const limit=Math.min(events.length,((from>>>4)+1)*LEAF);
      for (;from<limit;from++) if((releases?releases[from]:events[from].end)>time || (inclusive && (releases?releases[from]:events[from].end)===time))return from;
    }
    // All ancestors reached from a right child end at/before this leaf.
    while (node>1 && node%2) node>>=1;
    if(node===1)break;
    node++;
    while (!(tree[node]>time || (inclusive && tree[node]===time))) {
      while(node>1 && node%2) node>>=1;
      if(node===1)return events.length;
      node++;
    }
    while(node<size) {
      node*=2;
      if (!(tree[node]>time || (inclusive && tree[node]===time)))node++;
    }
    from=(node-size)*LEAF;
  }
  return events.length;
}

export function visitWindow(events,tree,from,to,visit,releases=null) {
  let i=0;
  while(i<events.length) {
    if(events[i].start>to)break;
    if((releases?releases[i]:events[i].end)<from){
      i=nextLive(events,tree,from,i+1,true,releases);
      continue;
    }
    visit(events[i],i++);
  }
}

export function upperTime(list,value,field='tick') {
  let lo=0,hi=list?.length||0;
  while (lo<hi) {
    const mid=(lo+hi)>>>1;
    if (list[mid][field]<=value) lo=mid+1;
    else hi=mid;
  }
  return lo;
}

// Sustain starts at key release, even if the pedal went down after note-on.
// Unclosed pedals are dealt with by the transport guard, never by extending
// every affected note by the rest of the song.
export function pedalSpans(controls,totalTicks) {
  const byChannel=new Map(), active=new Map();
  for (const e of controls) {
    if(e.cc!==64)continue;
    const ch=e.ch&15;
    if(e.val>=64) {
      if(!active.has(ch))active.set(ch,e.start);
    } else if(active.has(ch)) {
      if(!byChannel.has(ch))byChannel.set(ch,[]);
      byChannel.get(ch).push({start:active.get(ch),end:Math.min(e.start,totalTicks||e.start)});
      active.delete(ch);
    }
  }
  return byChannel;
}

export function heldUntil(spans,end) {
  const i=upperTime(spans,end,'start')-1;
  return i<0?end:Math.max(end,spans[i].end);
}
