// Match actual note evidence, not track order, names, channel number or a
// program that is itself under review. Times are in source seconds.
const ONSET_WINDOW = .065;
const MAX_EXACT_PARTS = 96;

function signature(track, sec, offset, from, to) {
  const byKey = new Map();
  let size = 0, whole = true, earliest = Infinity, latest = -Infinity;
  for (const n of track.notes || []) {
    const start = sec(n.start) + offset, end = sec(n.end) + offset;
    if (n.carried || !Number.isFinite(start) || !Number.isFinite(end) ||
        !Number.isInteger(n.midi) || end <= start || start < from || start >= to) {
      whole = false;
      continue;
    }
    if (end > to + 1e-7) whole = false;
    earliest = Math.min(earliest, start);
    latest = Math.max(latest, start);
    if (!byKey.has(n.midi)) byKey.set(n.midi, []);
    byKey.get(n.midi).push([start, Math.min(to, end)]);
    size++;
  }
  for (const notes of byKey.values()) notes.sort((a,b) => a[0]-b[0] || a[1]-b[1]);
  return {track, byKey, size, whole, earliest, latest, drum:!!track.isDrum || track.ch === 9};
}

function evidence(a,b) {
  let matched = 0, overlap = 0, near = 0;
  for (const [pitch, notes] of a.byKey) {
    const other = b.byKey.get(pitch);
    if (!other) continue;
    let i = 0, j = 0;
    // A repeated key is counted once per real attack, never collapsed into
    // rounded time bins. Earliest feasible interval matching is monotone.
    while (i < notes.length && j < other.length) {
      const [x,xEnd] = notes[i], [y,yEnd] = other[j];
      const d = Math.abs(x-y);
      if (d <= ONSET_WINDOW+1e-9) {
        const common = Math.max(0, Math.min(xEnd,yEnd)-Math.max(x,y));
        overlap += common / (Math.max(xEnd,yEnd)-Math.min(x,y));
        near += Math.max(0,1-d/ONSET_WINDOW);
        matched++;
        i++; j++;
      } else if (x < y) i++;
      else j++;
    }
  }
  if (!matched) return null;
  overlap /= matched;
  const f1 = 2*matched/(a.size+b.size);
  const score = f1*(.65+.25*overlap+.10*near/matched);
  return {source:b.track, matched, f1, overlap, score, wholeTrack:a.whole,
    expected:a.size, found:b.size};
}

// Maximum-weight one-to-one assignment. Empty cells are free unmatched
// slots. Local greedy selection can strand an independently supported part.
function assign(costs,n) {
  const row = new Float64Array(n+1), col = new Float64Array(n+1);
  const owner = new Uint32Array(n+1), prev = new Uint32Array(n+1);
  const min = new Float64Array(n+1), used = new Uint8Array(n+1);
  for (let i=1;i<=n;i++){
    owner[0] = i;
    let current = 0;
    min.fill(Infinity);
    used.fill(0);
    do {
      used[current] = 1;
      const src = owner[current];
      let delta = Infinity, best = 0;
      for (let j=1;j<=n;j++) if (!used[j]) {
        const cost = -(costs[src-1]?.get(j-1)?.score || 0)-row[src]-col[j];
        if (cost < min[j]) { min[j]=cost; prev[j]=current; }
        if (min[j] < delta) { delta=min[j]; best=j; }
      }
      for (let j=0;j<=n;j++) {
        if (used[j]) { row[owner[j]]+=delta; col[j]-=delta; }
        else min[j]-=delta;
      }
      current=best;
    } while (owner[current]);
    do {
      const next=prev[current];
      owner[current]=owner[next];
      current=next;
    } while (current);
  }
  return owner;
}

function stronger(first,current) {
  if (!first || current.score > first.score) return current;
  return first;
}

export function instrumentPairs(targets,candidates,{firstSec,secondSec,region,offset=0}={}) {
  const from = region?.from ?? -Infinity, to = region?.to ?? Infinity;
  const selected = new Map();
  if (!(to>from) || !Number.isFinite(offset)) return selected;
  const prepare = (tracks,sec,shift) => tracks
    .map(tr=>signature(tr,sec,shift,from,to))
    .filter(s=>s.size>0)
    .sort((a,b)=>String(a.track.id).localeCompare(String(b.track.id)));
  const left=prepare(targets,firstSec,0), right=prepare(candidates,secondSec,offset);
  if (!left.length || !right.length) return selected;
  const n=Math.max(left.length,right.length), exact=n<=MAX_EXACT_PARTS;
  const rows=[], bestLeft=[], bestRight=[], nextLeft=[], nextRight=[];
  // In large imports, only visit tracks that share a key. This index is
  // proportional to the number of distinct (track, pitch) pairs.
  const keyed = new Map();
  const columns = right.map((_,j)=>j);
  if (!exact) for (let j=0;j<right.length;j++) {
    for (const pitch of right[j].byKey.keys()) {
      if (!keyed.has(pitch)) keyed.set(pitch,[]);
      keyed.get(pitch).push(j);
    }
  }
  function candidatesFor(part) {
    if (exact) return columns;
    const selected = new Set();
    for (const pitch of part.byKey.keys()) for (const j of keyed.get(pitch)||[]) selected.add(j);
    return selected;
  }
  function rank(index,value,best,next) {
    if (!best[index] || best[index].score<value.score) {
      next[index]=best[index];
      best[index]=value;
    } else next[index]=stronger(next[index],value);
  }
  for (let i=0;i<left.length;i++) {
    const row=new Map();
    for (const j of candidatesFor(left[i])) {
      const a=left[i], b=right[j];
      if (a.drum!==b.drum || a.latest+ONSET_WINDOW+1e-9 < b.earliest ||
          b.latest+ONSET_WINDOW+1e-9 < a.earliest) continue;
      const edge=evidence(left[i],right[j]);
      if (!edge) continue;
      rank(i,edge,bestLeft,nextLeft);
      rank(j,edge,bestRight,nextRight);
      if (exact) row.set(j,edge);
    }
    rows.push(row);
  }
  function publish(i,j,edge) {
    if (!edge) return;
    const competitor=Math.max((edge===bestLeft[i]?nextLeft[i]:bestLeft[i])?.score||0,
      (edge===bestRight[j]?nextRight[j]:bestRight[j])?.score||0);
    const margin=edge.score-competitor;
    const ambiguous=margin<.08 || edge.matched<3 || edge.f1<.75 || edge.overlap<.4;
    selected.set(left[i].track.id,{...edge,margin,ambiguous});
  }
  if (exact) {
    const owner=assign(rows,n);
    for (let j=0;j<right.length;j++){
      const i=owner[j+1]-1;
      publish(i,j,rows[i]?.get(j));
    }
  } else {
    // Bound matrix storage and avoid cubic work on pathological imports.
    // Omit uncertain pairs rather than silently swapping voices.
    const index=new Map(right.map((x,j)=>[x.track,j]));
    for (let i=0;i<left.length;i++) {
      const edge=bestLeft[i];
      if (!edge) continue;
      const j=index.get(edge.source);
      if (edge===bestRight[j]) publish(i,j,edge);
    }
  }
  return selected;
}
