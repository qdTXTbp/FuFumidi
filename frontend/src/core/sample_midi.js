// A MIDI clip drives the sampler non-destructively. Store only a track reference
// and knob values, not a snapshot of notes, paths or a stale tempo map.
const clamp = (v,min,max,d) => Number.isFinite(v) ? Math.max(min,Math.min(max,v)) : d;
const int = (v,min,max,d) => Math.round(clamp(v,min,max,d));

export function sampleMidiOptions(input, pads) {
  const m = input || {};
  return {
    enabled:m.enabled === true,
    uid:typeof m.uid === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(m.uid) ? m.uid : '',
    index:int(m.index,-1,65535,-1),
    trigger:['pitch','keys','cycle'].includes(m.trigger) ? m.trigger : 'pitch',
    root:int(m.root,0,127,60), pad:int(m.pad,0,pads-1,0),
    sensitivity:int(m.sensitivity,0,100,90), threshold:int(m.threshold,1,127,1),
    gate:int(m.gate,1,200,100), glide:int(m.glide,0,2000,0),
    attack:int(m.attack,0,3000,3), decay:int(m.decay,0,3000,80),
    sustain:int(m.sustain,0,100,85), release:int(m.release,0,5000,40),
    loop:m.loop === true, granular:m.granular === true,
  };
}

export function midiVoiceRate(e,elapsed) {
  if (!e.glide || elapsed >= e.glide) return e.speed;
  return e.initial * (e.speed / e.initial) ** (elapsed / e.glide);
}

// Frame timestamps are rational values. Rounding in a frame minus its onset
// can put an exact boundary a few picoseconds before the next iteration.
export function loopPosition(time,period) {
  const phase = time % period;
  return phase < 1e-9 || period - phase < 1e-9 ? 0 : phase;
}

// Integrate the same pitch ramp scheduled on AudioBufferSource.playbackRate.
export function midiSourceTime(e,elapsed) {
  if (e.granular) return e.loop ? loopPosition(elapsed,e.source) : e.source * elapsed / e.length;
  let value = elapsed * e.speed;
  if (e.glide && e.initial !== e.speed) {
    const k = Math.log(e.speed / e.initial) / e.glide;
    value = e.initial * Math.expm1(k * Math.min(elapsed,e.glide)) / k + Math.max(0,elapsed-e.glide) * e.speed;
  }
  return e.loop ? loopPosition(value,e.source) : value;
}

function naturalLength(e) {
  if (e.loop || e.granular || midiSourceTime(e,e.length) <= e.source) return e.length;
  if (!e.glide || e.initial === e.speed) return e.source / e.speed;
  let lo = 0, hi = e.length;
  for (let i = 0; i < 30; i++) {
    const mid = (lo+hi)/2;
    if (midiSourceTime(e,mid) < e.source) lo = mid;
    else hi = mid;
  }
  return lo;
}

export function midiSamplePlan(p,song) {
  const m = p.midi;
  const track = m.uid ? song?.tracks?.find(t => t.uid === m.uid) : song?.tracks?.[m.index];
  const empty = reason => ({pattern:p,midi:true,ticks:[],events:[],start:0,end:0,reason});
  if (!track || typeof song?.baseSec !== 'function') return empty('missing');
  const notes = [];
  for (const n of track.notes || []) {
    if (!n || n.muted || (n.vel ?? 100) < m.threshold || !(n.end > n.start) || !Number.isFinite(n.midi)) continue;
    notes.push(n);
    if (notes.length > 12000) return empty('size');
  }
  notes.sort((a,b) => a.start-b.start || a.midi-b.midi);
  const edges = [p.fromMs,...p.cuts,p.toMs], pads = edges.length-1;
  const events = [], ticks = [], last = new Map();
  let end = 0;
  for (const note of notes) {
    const start = song.baseSec(note.start), off = song.baseSec(note.end);
    if (!Number.isFinite(start) || !Number.isFinite(off) || off <= start || start < 0) continue;
    const key = Math.round(note.midi) - m.root;
    const pad = m.trigger === 'keys' ? key : m.trigger === 'cycle' ? events.length % pads : m.pad;
    if (pad < 0 || pad >= pads || !(edges[pad+1] > edges[pad])) continue;
    const pitch = p.pitch + (m.trigger === 'keys' ? 0 : key) + clamp(note.bend,-12,12,0);
    const speed = 2 ** (clamp(pitch,-48,48,0) / 12);
    const hold = (off-start) * m.gate / 100, length = hold + m.release / 1000;
    const ch = note.ch ?? track.ch ?? 0;
    const prev = last.get(ch);
    const glide = prev && prev.start < start && prev.end + .04 >= start ? Math.min(m.glide/1000,hold) : 0;
    const e = {
      start,length,hold,pad,index:events.length,speed,glide,initial:glide ? prev.speed : speed,
      level:1 - m.sensitivity/100 * (1 - clamp(note.vel,1,127,100)/127),
      loop:m.loop,granular:m.granular,offset:edges[pad]/1000,source:(edges[pad+1]-edges[pad])/1000,
    };
    e.length = naturalLength(e);
    if (!e.length) continue;
    events.push(e);
    last.set(ch,{start,end:off,speed});
    if (ticks.at(-1) !== start) ticks.push(start);
    end = Math.max(end,start+e.length);
  }
  if (!events.length) return empty('silent');
  return { pattern:p,midi:true,events,ticks,start:ticks[0],end };
}
