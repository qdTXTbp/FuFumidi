import { quantizeGridTicks, quantizeTick } from './recorder.js';

export function midiTakeSize(take) {
  return (take?.notes?.length || 0) + (take?.events?.length || 0) + (take?.ccs?.length || 0);
}
const byTick = (a,b) => a.tick - b.tick;
const byStart = (a,b) => a.start - b.start || a.midi - b.midi;
const keyOf = (n,ch = 0) => (n.ch ?? ch) * 128 + n.midi;
const empty = () => ({notes:[],events:[],ccs:[]});

// Notes are quantized per channel. Channel automation keeps its original
// resolution, otherwise a fast wheel gesture collapses into one grid point.
export function createMidiCapture({song,startTick,loopEnd,offsetMs,mode,quantize,speed}) {
  const grid = quantizeGridTicks(quantize,song.tpb);
  const base = song.baseSec(startTick);
  const span = loopEnd > startTick ? song.baseSec(loopEnd) - base : 0;
  const length = span > 0 ? loopEnd - startTick : 0;
  const held = new Map();
  const passes = [];
  let origin = Infinity, pass = 0, current = empty(), count = 0;
  function finish(key,tick) {
    const n = held.get(key);
    if (!n) return;
    held.delete(key);
    const start = Math.min(quantizeTick(n.start,grid),length ? length-1 : Infinity);
    const end = Math.min(Math.max(start + (grid || 1),quantizeTick(tick,grid)),length || Infinity);
    current.notes.push({...n,start,end});
  }
  function stamp(ms) {
    const elapsed = (ms - origin - offsetMs) * speed / 1000;
    if (elapsed < 0) return -1;
    const lap = length ? Math.floor(elapsed / span) : 0;
    if (lap > pass) {
      for (const key of held.keys()) finish(key,length);
      if (midiTakeSize(current)) passes.push(current);
      current = empty();
      pass = lap;
    }
    const tick = Math.round(song.secToTick(base + elapsed - pass * span)) - startTick;
    return Math.min(length ? length-1 : Infinity,Math.max(0,tick));
  }
  function input(msg,ms) {
    if (++count > 100000) return false;
    const tick = stamp(ms);
    const key = keyOf(msg);
    if (msg.type === 'on') {
      if (tick >= 0) finish(key,tick);
      held.set(key,{start:Math.max(0,tick),ch:msg.ch,midi:msg.midi,vel:msg.vel});
    } else if (msg.type === 'off') {
      if (tick < 0) held.delete(key);
      else finish(key,tick);
    } else if (tick >= 0) {
      if (msg.type === 'cc') {
        const {cc,cv,ch} = msg;
        current.ccs.push({tick,cc,cv,ch});
        if (cc === 120 || cc === 123)
          for (const [id,n] of held) if (n.ch === ch) finish(id,tick);
      } else current.events.push({...msg,tick});
    }
    return true;
  }
  function stop(ms) {
    const tick = stamp(ms);
    if (tick < 0) return null;
    for (const key of held.keys()) finish(key,tick);
    if (midiTakeSize(current)) passes.push(current);
    if (!passes.length) return null;
    const picked = mode === 'replace' ? passes.slice(-1) : passes;
    const take = {
      takeStartTick:startTick, mode, quantize, passes:passes.length,
      notes:picked.flatMap(p=>p.notes).sort(byStart),
      events:picked.flatMap(p=>p.events).sort(byTick),
      ccs:picked.flatMap(p=>p.ccs).sort(byTick),
    };
    const stopTick = length || take.notes.reduce((end,n)=>Math.max(end,n.end),tick+1);
    take.loopEndTick = startTick + stopTick;
    // A disconnected keyboard may never send pedal-up. Do not leave a
    // latched pedal in the exported performance.
    const latches = new Map();
    for (const c of take.ccs) {
      if ([64,66,69].includes(c.cc)) latches.set(c.ch*128+c.cc,c);
    }
    for (const c of latches.values()) if (c.cv >= 64) take.ccs.push({...c,cv:0,tick:stopTick});
    return take;
  }
  return {input,stop,begin:ms=>{origin = ms;}};
}

// Return only the lanes affected by the take. Replace mode must never wipe
// lyrics, tempo events, automation on a different controller, or notes on
// channels that did not send any notes.
export function applyMidiTake(track,take) {
  const patch = {};
  if (!midiTakeSize(take)) return patch;
  const start = take.takeStartTick || 0, end = take.loopEndTick;
  const channel = track.ch ?? 0;
  if (take.notes?.length) {
    const incoming = take.notes.map(n=>({...n,start:n.start+start,end:n.end+start})).sort(byStart);
    const byKey = new Map();
    const channels = new Set();
    for (const n of incoming) {
      channels.add(n.ch ?? channel);
      const key = keyOf(n,channel);
      if (!byKey.has(key)) byKey.set(key,[]);
      const notes = byKey.get(key);
      const last = notes.at(-1);
      if (last?.start === n.start) notes.pop();
      else if (last && last.end > n.start) last.end = n.start;
      notes.push(n);
    }
    const notes = [];
    for (const n of track.notes || []) {
      if (take.mode === 'replace') {
        if (channels.has(n.ch ?? channel) && n.start < end && n.end > start) continue;
      } else {
        const list = byKey.get(keyOf(n,channel));
        if (list) {
          let lo = 0, hi = list.length;
          while (lo < hi) {
            const mid = (lo+hi) >>> 1;
            if (list[mid].end <= n.start) lo = mid+1;
            else hi = mid;
          }
          const hit = list[lo];
          if (hit && hit.start < n.end) {
            if (hit.start > n.start) notes.push({...n,end:hit.start});
            continue;
          }
        }
      }
      notes.push(n);
    }
    patch.notes = notes.concat([...byKey.values()].flat()).sort(byStart);
  }
  for (const lane of ['events','ccs']) {
    if (!take[lane]?.length) continue;
    const key = e => [e.ch ?? channel,e.type,e.cc,e.note].join('/');
    const affected = new Set(take[lane].map(key));
    const prior = (track[lane] || []).filter(e =>
      take.mode !== 'replace' || e.tick < start || e.tick >= end || !affected.has(key(e)));
    // The synthetic pedal-up at the exclusive loop end must not override a
    // physical pedal event that already starts the next section on that tick.
    const boundary = new Set();
    if (lane === 'ccs') {
      for (const c of prior) if (c.tick === end) boundary.add(key(c));
    }
    const recorded = take[lane].filter(e =>
      !(start + e.tick === end && e.cv === 0 && [64,66,69].includes(e.cc) && boundary.has(key(e))));
    patch[lane] = prior.concat(recorded.map(e=>({...e,tick:start+e.tick}))).sort(byTick);
    // An explicit program event later in the song suppresses the MIDI
    // encoder's implicit track preset. Keep the original sound before it.
    if (lane === 'events' && take.events.some(e=>e.type==='program') &&
        !(track.events || []).some(e=>e.type==='program') && !track.implicitProgram &&
        Number.isInteger(track.program) && track.program >= 0 &&
        !patch.events.some(e=>e.type==='program' && e.tick===0 && (e.ch ?? channel)===channel)) {
      patch.events.unshift({tick:0,type:'program',ch:channel,program:track.program});
    }
  }
  return patch;
}
