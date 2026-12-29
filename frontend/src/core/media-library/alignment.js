// Media positions are original seconds. The media element (or PCM frame index)
// already accounts for playback rate; transports must never scale these again.
import { normalizeTimeline, secOfTick } from '../timeline.js';

function duration(value) {
  if (value === undefined) return Infinity;
  if (!Number.isFinite(value) || value <= 0) throw new RangeError('invalid-duration');
  return value;
}

function locate(points, field, value) {
  let lo = 0, hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (points[mid][field] <= value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// Outside the first/last measured pair retain its offset, never extrapolate
// a local tempo change over the rest of a recording. Empty ranges stay blank.
function project(points, from, to, x) {
  if (!points.length) return x;
  const i = locate(points, from, x);
  const a = points[Math.max(0, i - 1)], b = points[i];
  if (!i || !b || x === a[from]) return a[to] + (x - a[from]);
  return a[to] + (x - a[from]) / (b[from] - a[from]) * (b[to] - a[to]);
}

function inRange(value, end) {
  if (!Number.isFinite(value)) return null;
  // Tolerate round-off of a calculation ending exactly on a boundary,
  // without rounding a nearby genuine event to a video frame or MIDI tick.
  if (value < 0) return value >= -1e-10 ? 0 : null;
  if (value > end) return value - end <= 1e-10 ? end : null;
  return value;
}

/**
 * An anchor pairs two ABSOLUTE, unshifted source positions. offsetSec is the
 * extra global nudge applied to all of them. +0.2 delays MIDI by 200 ms.
 * Missing durations are unbounded; explicit durations must be positive.
 */
export function createTimeMap({ offsetSec = 0, anchors = [], audioDuration, midiDuration } = {}) {
  const aMax = duration(audioDuration), mMax = duration(midiDuration);
  if (!Number.isFinite(offsetSec)) throw new RangeError('invalid-offset');
  if (!Array.isArray(anchors)) throw new RangeError('invalid-anchors');
  const points = [];
  for (const item of anchors) {
    const { audioSec, midiSec } = item || {};
    if (!Number.isFinite(audioSec) || !Number.isFinite(midiSec) ||
        audioSec < 0 || audioSec > aMax || midiSec < 0 || midiSec > mMax) {
      throw new RangeError('invalid-anchor');
    }
    const prev = points.at(-1);
    if (prev) {
      const da = audioSec - prev.audioSec, dm = midiSec - prev.midiSec;
      if (da <= 0 || dm <= 0 || !Number.isFinite(da / dm) || !Number.isFinite(dm / da)) {
        throw new RangeError('invalid-anchor-order');
      }
    }
    points.push(Object.freeze({audioSec, midiSec}));
  }
  const forward = a => project(points, 'audioSec', 'midiSec', a - offsetSec);
  const inverse = m => project(points, 'midiSec', 'audioSec', m) + offsetSec;
  const audioStart = Math.max(0, inverse(0)), audioEnd = Math.min(aMax, inverse(mMax));
  if (audioStart >= audioEnd) throw new RangeError('no-overlap');
  return Object.freeze({
    offsetSec, anchors: Object.freeze(points), audioDuration, midiDuration, audioStart, audioEnd,
    midiStart: Math.max(0,forward(0)), midiEnd: Math.min(mMax,forward(aMax)),
    audioToMidi(sec) {
      return Number.isFinite(sec) && sec >= 0 && sec <= aMax ? inRange(forward(sec), mMax) : null;
    },
    // Keep signed bar positions when a recording starts mid-measure.
    // Playback cursors must use the bounded methods above and below.
    midiTimeUnbounded(sec) { return Number.isFinite(sec) ? inverse(sec) : null; },
    midiToAudio(sec) {
      return Number.isFinite(sec) && sec >= 0 && sec <= mMax ? inRange(inverse(sec), aMax) : null;
    },
  });
}

// Never regenerate tempo from a single BPM. Serialized song snapshots lack
// baseSec(), so use FuFumidi's timeline implementation for the same conversion.
export function midiOnsets(song, {tracks} = {}) {
  const selected = tracks == null ? null : new Set(tracks);
  const ticks = new Set();
  for (const [index, track] of (song?.tracks || []).entries()) {
    if (selected && !selected.has(track.index ?? index)) continue;
    for (const note of track.notes || []) {
      if (Number.isFinite(note.start) && note.start >= 0 && (note.vel ?? note.velocity ?? 1) > 0) {
        ticks.add(note.start);
      }
    }
  }
  if (!ticks.size) return [];
  const tl = typeof song.baseSec === 'function' ? null : normalizeTimeline(song);
  return Array.from(ticks, tick => tl ? secOfTick(tl,tick) : song.baseSec(tick))
    .filter(sec => Number.isFinite(sec) && sec >= 0).sort((a,b) => a - b);
}

function siblingStem(row, midi) {
  const p = row?.path || row?.meta?.path;
  if (!row?.id || typeof p !== 'string' || !p || /[\0\r\n]/.test(p)) return null;
  const file = p.replaceAll('\\', '/').normalize('NFC');
  const windows = /^[a-z]:\//i.test(file);
  if (!(windows || file.startsWith('/')) || file.startsWith('//') || /\/\.\.?(?:\/|$)/.test(file)) return null;
  const stem = file.replace(midi ? /\.(?:mid|midi|kar|rmi|smf)$/i : /\.[^./]+$/, '');
  if (stem === file || stem.endsWith('/')) return null;
  return windows ? stem.toLowerCase() : stem;
}

/** Proposals only. Never join by a display title, album or a pathless id. */
export function matchCandidates(audioRows, midiRows) {
  const groups = new Map();
  for (const [midi, rows] of [[false,audioRows],[true,midiRows]]) {
    for (const row of rows || []) {
      if (row?.kind && row.kind !== (midi ? 'midi' : 'audio')) continue;
      const key = siblingStem(row,midi);
      if (!key) continue;
      if (!groups.has(key)) groups.set(key,{audio:new Set(),midi:new Set()});
      groups.get(key)[midi ? 'midi' : 'audio'].add(row.id);
    }
  }
  const out = [];
  for (const {audio,midi} of groups.values()) {
    const ambiguous = audio.size > 1 || midi.size > 1;
    for (const audioId of audio) for (const midiId of midi) {
      if (audioId !== midiId) out.push({audioId, midiId, status:'candidate', ambiguous});
    }
  }
  return out;
}

/** Do not silently substitute another revision or infer a different purpose. */
export function selectAssociation(links, audioId, purpose, options = {}) {
  if (!audioId || !purpose) return null;
  let result = null;
  for (const link of links || []) {
    if (link?.audioId !== audioId || !link.midiId || link.status !== 'confirmed' ||
        !Array.isArray(link.purposes) || !link.purposes.includes(purpose)) continue;
    if (['midiId','version','audioVersion','midiVersion'].some(k => options[k] !== undefined && options[k] !== link[k])) continue;
    if (!result || (Number(link.version) || 0) >= (Number(result.version) || 0)) result = link;
  }
  return result;
}

function lowerBound(times, target, lo = 0, hi = times.length) {
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (times[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function merged(times, spacing) {
  const values = Array.from(times || []).filter(n => Number.isFinite(n) && n >= 0).sort((a,b) => a - b);
  let last = -Infinity;
  return values.filter(t => {
    if (t-last < spacing) return false;
    last=t; return true;
  });
}

function median(values) {
  values.sort((a,b) => a-b);
  const mid = values.length >>> 1;
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
}

// Vote for offsets rather than assuming the first downbeat occurs in both
// sources. Sample across the whole piece, keeping work and histogram bounded.
function seeds(audio,midi,limit,tolerance) {
  const step = Math.max(tolerance / 3, limit / 32768);
  const center = Math.ceil(limit / step), votes = new Uint32Array(2 * center + 1);
  const count = Math.min(midi.length,768);
  for (let i = 0; i < count; i++) {
    const m = midi[Math.floor(i * midi.length / count)];
    const first = lowerBound(audio,m-limit), end = lowerBound(audio,m+limit+1e-10,first);
    const stride = Math.max(1,Math.ceil((end-first)/1024));
    for (let k = first; k < end; k += stride) votes[center+Math.round((audio[k]-m)/step)]++;
  }
  const peaks = [];
  for (let i = 0; i < votes.length; i++) {
    const hits = votes[i], left = votes[i-1] || 0, right = votes[i+1] || 0;
    if (!hits || hits < left || hits < right) continue;
    peaks.push({offset:(i-center)*step, weight:left + hits*2 + right});
  }
  peaks.sort((a,b) => b.weight-a.weight || Math.abs(a.offset)-Math.abs(b.offset));
  const result = [];
  for (const {offset} of peaks) {
    if (result.every(x => Math.abs(x-offset)>tolerance*2)) result.push(offset);
    if (result.length === 12) break;
  }
  return result;
}

// One-to-one monotone matches. An onset cannot account for an entire chord
// or a rapid roll. The score accounts for unmatched notes in both sources.
function measure(audio,midi,map,tolerance,offsets) {
  // A dense arrangement can have hundreds of thousands of attacks. Retain
  // only the statistics and one central seed per hypothesis, not N pairs.
  let k = 0, weight = 0, matched = 0;
  let first = 0, last = 0, seed = null;
  const center = midi.length >>> 1;
  for (let j = 0; j < midi.length && k < audio.length; j++) {
    const target = map.midiToAudio(midi[j]);
    if (target == null) continue;
    while (k < audio.length && audio[k] < target - tolerance) k++;
    if (k === audio.length || audio[k] > target + tolerance) continue;
    while (k+1 < audio.length && Math.abs(audio[k+1]-target) < Math.abs(audio[k]-target)) k++;
    const delta = audio[k]-target;
    weight += 1 - 0.75 * Math.abs(delta) / tolerance;
    if (!matched) first = audio[k];
    last = audio[k];
    if (offsets) offsets.push(audio[k] - midi[j]);
    else if (!seed) seed = {a:k,m:j};
    else if (Math.abs(j-center) < Math.abs(seed.m-center)) {
      seed.a=k;
      seed.m=j;
    }
    k++;
    matched++;
  }
  return {map,seed,matched,overlapSec:last-first,score:2*weight/(audio.length+midi.length)};
}

// Follow a locally plausible tempo from one measured pair in both directions.
// This is only a proposal. No note times, media positions or links are changed.
function follow(audio,midi,seed,dir,tolerance) {
  let {a,m} = seed;
  let rate = 1;
  const path = [];
  for (let j = m+dir; j >= 0 && j < midi.length; j += dir) {
    const gap = midi[j]-midi[m];
    const target = audio[a] + gap*rate;
    const start = dir>0 ? a+1 : 0, end = dir>0 ? audio.length : a;
    if (start>=end) break;
    let k=lowerBound(audio,target,start,end);
    if (k===end || (k>start && Math.abs(audio[k-1]-target)<Math.abs(audio[k]-target))) k--;
    const error = audio[k]-target;
    if (Math.abs(error) > tolerance+Math.min(0.2,Math.abs(gap)*0.12)) continue;
    if (Math.abs(gap) > 0.2) rate = Math.min(1.15,Math.max(0.85,rate+0.5*error/gap));
    a=k; m=j;
    path.push({audioSec:audio[k],midiSec:midi[j]});
  }
  return path;
}

// Simplify measured points only when the error stays small. A large number of
// arbitrary bends usually means noise or another performance; abstain instead.
function simplify(points, tolerance) {
  const maxAnchors = Math.min(64,Math.floor(points.length/3));
  if (maxAnchors < 2) return [];
  const stack = [[0,points.length-1]], kept = [0,points.length-1];
  while (stack.length) {
    const [l,r] = stack.pop(), left=points[l], right=points[r];
    const slope = (right.audioSec-left.audioSec)/(right.midiSec-left.midiSec);
    if (slope<0.8 || slope>1.25) return [];
    let worst=tolerance, next=-1;
    for (let i=l+1; i<r; i++) {
      const p=points[i], error=Math.abs(p.audioSec-left.audioSec-(p.midiSec-left.midiSec)*slope);
      if (error>worst) { worst=error; next=i; }
    }
    if (next>=0) {
      if (kept.length>=maxAnchors) return [];
      kept.push(next);
      stack.push([l,next],[next,r]);
    }
  }
  return kept.sort((a,b)=>a-b).map(i=>points[i]);
}

function periodic(times,tolerance) {
  for (let period=1; period<=Math.min(4,times.length/3); period++) {
    const intervals = times.slice(period).map((t,i)=>t-times[i]);
    const typical = median(intervals);
    const regular = intervals.filter(x=>Math.abs(x-typical)<tolerance*0.45).length;
    if (regular>=intervals.length*0.9) return true;
  }
  return false;
}

/**
 * Estimate a candidate from *measured* onsets in original seconds. Confidence
 * is a ranking heuristic, not a calibrated probability. The UI must always ask
 * for confirmation, including reliable candidates. A variable fit uses source
 * positions directly and sets the extra nudge to zero to avoid double shifting.
 */
export function suggestAlignment(audioOnsetsSec,midiOnsetsSec,{maxOffsetSec=30,toleranceSec=0.045}={}) {
  if (!Number.isFinite(maxOffsetSec) || maxOffsetSec<0 ||
      !Number.isFinite(toleranceSec) || toleranceSec<=0) throw new RangeError('invalid-search-window');
  const spacing=Math.min(0.012,toleranceSec/3);
  const audio=merged(audioOnsetsSec,spacing), midi=merged(midiOnsetsSec,spacing);
  const empty={offsetSec:0,anchors:[],confidence:0,matched:0,overlapSec:0,ambiguous:false,reliable:false};
  if (Math.min(audio.length,midi.length)<3) return {...empty,reason:'insufficient'};
  const fixed=[];
  for (const shift of seeds(audio,midi,maxOffsetSec,toleranceSec)) {
    const offsets=[];
    measure(audio,midi,createTimeMap({offsetSec:shift}),toleranceSec,offsets);
    if (offsets.length<3) continue;
    const offsetSec=median(offsets);
    if (Math.abs(offsetSec)>maxOffsetSec+1e-10) continue;
    fixed.push(measure(audio,midi,createTimeMap({offsetSec}),toleranceSec));
  }
  fixed.sort((a,b)=>b.score-a.score || Math.abs(a.map.offsetSec)-Math.abs(b.map.offsetSec));
  let best=fixed[0];
  const consider = anchors => {
    if (!anchors.length || Math.abs(anchors[0].audioSec-anchors[0].midiSec)>maxOffsetSec+1e-10) return;
    const ratio=(anchors.at(-1).audioSec-anchors[0].audioSec)/(anchors.at(-1).midiSec-anchors[0].midiSec);
    if (ratio<0.8 || ratio>1.25) return;
    const flex=measure(audio,midi,createTimeMap({anchors}),toleranceSec);
    if (flex.score>(best?.score||0) && flex.score>(fixed[0]?.score||0)+0.08) best=flex;
  };
  if (!best || best.score<0.94) {
    // A tiny clock-rate difference accumulates over a long recording. Try an
    // affine fit through the outer attacks but verify against all other notes.
    consider([{audioSec:audio[0],midiSec:midi[0]},{audioSec:audio.at(-1),midiSec:midi.at(-1)}]);
  }
  if (!best || best.score<0.94) {
    for (const {seed} of fixed.slice(0,3)) {
      if (!seed) continue;
      const path=[
        ...follow(audio,midi,seed,-1,toleranceSec).reverse(),
        {audioSec:audio[seed.a],midiSec:midi[seed.m]},
        ...follow(audio,midi,seed,1,toleranceSec),
      ];
      consider(simplify(path,toleranceSec*0.33));
    }
  }
  if (!best?.matched) return {...empty,reason:'no-match'};
  const {map,matched,overlapSec,score}=best;
  const ambiguous=(periodic(audio,toleranceSec) && periodic(midi,toleranceSec)) ||
    fixed.slice(1).some(candidate=>candidate.score>=score*0.85);
  // A few dense attacks can line up by chance even in unrelated recordings.
  // Require more support on short clips before presenting a confident match.
  const threshold = 0.58 + 0.22 * Math.min(1,14/matched);
  const reason = matched<6 || overlapSec<1 ? 'insufficient' : ambiguous ? 'ambiguous' : score<threshold ? 'unstable' : null;
  const confidence=Math.min(score,reason==='insufficient'?0.3:reason?0.45:1);
  return {offsetSec:map.offsetSec,anchors:map.anchors,matched,overlapSec,
    confidence,ambiguous,reliable:reason===null,reason};
}
