// FuFumidi song → JMBox Neo Trail (B) inputs.
//
// Verified FuFumidi song fields (frontend/src/core/midi.js · parseMidi / buildSong):
//   song.tracks[].notes[] = { start, end, midi, vel, ch? }
//     start/end : ticks             midi : 0..127 integer
//     vel       : MIDI 1..127       ch   : 0..15 per-note MIDI channel (optional after edits)
//   song.tracks[] = { index, name, ch, program, isDrum, notes, events, ccs }
//   song.tpb, song.tempoMap[{ tick, us, sec }], song.sigMap[{ tick, num, den }],
//   song.smpte?, song.totalSec, song.baseSec(tick) → seconds.
//
// B consumes seconds and 0..1 velocities (vendor buildScore does vel / 127).
// We convert once here so neither vendor file needs to be changed.

export const DEFAULT_NOTE_VELOCITY = 100; // same fallback as core/midi.js encodeMidi
export const DEFAULT_TAIL_SEC = 0.65;     // same tail as createBRenderer when no duration is given

const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
/** Accept a plain FuFumidi song document or a player entry wrapper `{ name, song }`. */
export function unwrapSong(source) {
  return source && typeof source === 'object' && !Array.isArray(source.tracks) && source.song && typeof source.song === 'object'
    ? source.song
    : source;
}
const tpbOf = (song) => {
  const tpb = Number(song?.tpb);
  return Number.isFinite(tpb) && tpb > 0 ? tpb : 480;
};
const smpteOf = (song) => {
  const s = song?.smpte;
  const fps = Number(s?.fps), tpf = Number(s?.ticksPerFrame);
  return Number.isFinite(fps) && fps > 0 && Number.isFinite(tpf) && tpf > 0
    ? { fps, ticksPerFrame: tpf, ticksPerSecond: fps * tpf }
    : null;
};

/**
 * FuFumidi tempoMap ({ tick, us, sec }) → B tempoTrack ({ tick, time, bpm }).
 * Also accepts already-converted { tick, time, bpm } entries. Missing `time` is
 * integrated from the previous tempo with the same formula as buildSong.
 */
export function songTempoTrack(source) {
  const song = unwrapSong(source);
  const raw = Array.isArray(song?.tempoMap) ? song.tempoMap
    : Array.isArray(song?.tempos) ? song.tempos : [];
  if (!raw.length) return [];
  const tpb = tpbOf(song);
  const byTick = new Map();
  for (const e of raw) {
    if (!e) continue;
    const tick = Number(e.tick);
    if (!Number.isFinite(tick) || tick < 0) continue;
    let us = Number(e.us);
    if (!Number.isFinite(us) || us <= 0) {
      const bpm = Number(e.bpm ?? e.value);
      us = Number.isFinite(bpm) && bpm > 0 ? 60000000 / bpm : NaN;
    }
    if (!Number.isFinite(us) || us <= 0) continue;
    const rawTime = e.time != null ? Number(e.time) : e.sec != null ? Number(e.sec) : NaN;
    byTick.set(tick, { tick, us, time: Number.isFinite(rawTime) ? rawTime : undefined });
  }
  if (!byTick.size) return [];
  const events = [...byTick.values()].sort((a, b) => a.tick - b.tick);
  const out = [];
  let prevTick = 0, prevUs = 500000, prevTime = 0; // default 120 BPM before the first tempo
  for (const ev of events) {
    const time = ev.time !== undefined ? ev.time : prevTime + (ev.tick - prevTick) * prevUs / 1e6 / tpb;
    out.push({ tick: ev.tick, time, bpm: 60000000 / ev.us });
    prevTick = ev.tick; prevUs = ev.us; prevTime = time;
  }
  return out;
}

/** FuFumidi sigMap ({ tick, num, den }) → B meter ({ tick, numerator, denominator }). */
export function songMeterTrack(source) {
  const song = unwrapSong(source);
  const raw = Array.isArray(song?.sigMap) ? song.sigMap
    : Array.isArray(song?.meter) ? song.meter : [];
  const byTick = new Map();
  for (const e of raw) {
    if (!e) continue;
    const tick = Number(e.tick);
    const numerator = Number(e.numerator ?? e.num);
    const denominator = Number(e.denominator ?? e.den);
    if (!Number.isFinite(tick) || tick < 0) continue;
    if (!Number.isFinite(numerator) || numerator <= 0 || !Number.isFinite(denominator) || denominator <= 0) continue;
    byTick.set(tick, { tick, numerator, denominator });
  }
  return [...byTick.values()].sort((a, b) => a.tick - b.tick);
}

/**
 * Tick → seconds. Uses song.baseSec when present (real FuFumidi songs; honours
 * tempo changes and SMPTE), otherwise mirrors buildSong's tempo-map integration.
 */
export function tickToSeconds(source, tick) {
  const song = unwrapSong(source);
  const t = Number(tick);
  if (!Number.isFinite(t)) return NaN;
  if (song && typeof song.baseSec === 'function') return Number(song.baseSec(t));
  const smpte = smpteOf(song);
  if (smpte) return t / smpte.ticksPerSecond;
  const tpb = tpbOf(song);
  const track = songTempoTrack(song);
  if (!track.length) return t * 60 / (120 * tpb);
  let lo = 0, hi = track.length - 1, idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (track[mid].tick <= t) { idx = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (idx < 0) return t * 60 / (120 * tpb);
  const ref = track[idx];
  return ref.time + (t - ref.tick) * 60 / (ref.bpm * tpb);
}

/**
 * Map every note of a FuFumidi song to a B event (seconds + 0..1 velocity).
 * Result is sorted chronologically; `track` is the original MIDI track index
 * (tr.index, falling back to the array position), `trackIndex` the array position.
 */
export function songToBEvents(source) {
  const song = unwrapSong(source);
  const tracks = Array.isArray(song?.tracks) ? song.tracks : [];
  const events = [];
  for (let ti = 0; ti < tracks.length; ti++) {
    const tr = tracks[ti];
    if (!tr) continue;
    const rawIndex = tr.index != null ? Number(tr.index) : NaN;
    const track = Number.isInteger(rawIndex) ? rawIndex : ti;
    const trackName = typeof tr.name === 'string' ? tr.name : '';
    const notes = Array.isArray(tr.notes) ? tr.notes : [];
    for (const n of notes) {
      if (!n) continue;
      const pitch = Number(n.midi);
      if (!Number.isInteger(pitch) || pitch < 0 || pitch > 127) continue;
      const startTick = Number(n.start), endTick = Number(n.end);
      if (!Number.isFinite(startTick) || !Number.isFinite(endTick)) continue;
      let start = tickToSeconds(song, startTick);
      let end = tickToSeconds(song, endTick);
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0) continue;
      if (end < start) end = start;
      const rawCh = n.ch != null ? Number(n.ch) : tr.ch != null ? Number(tr.ch) : 0;
      const channel = Number.isInteger(rawCh) ? clamp(rawCh, 0, 15) : 0;
      const rawVel = n.vel == null ? DEFAULT_NOTE_VELOCITY : Number(n.vel);
      const midiVelocity = Number.isFinite(rawVel) ? clamp(Math.round(rawVel), 1, 127) : DEFAULT_NOTE_VELOCITY;
      events.push({
        start,
        end,
        duration: end - start,
        pitch,
        velocity: midiVelocity / 127,
        midiVelocity,
        channel,
        track,
        trackIndex: ti,
        trackName,
        isDrum: channel === 9,
      });
    }
  }
  events.sort((a, b) =>
    a.start - b.start || a.trackIndex - b.trackIndex || a.pitch - b.pitch ||
    a.end - b.end || a.channel - b.channel);
  return events;
}

/**
 * Build B renderer options from the song plus caller renderer settings.
 * Caller settings (neoTrailTilt, neoTrailLinkMode, neoTrailSingleArc,
 * neoLegacyPalette, showBarLines, maxNoteDuration, fixedDeltaTime, duration…)
 * are passed through; timing fields are taken from the song.
 */
export function songToBRenderOptions(source, options = {}, lastEventTime = 0) {
  const song = unwrapSong(source);
  const smpte = smpteOf(song);
  const tpb = tpbOf(song);
  const totalSec = Number(song?.totalSec);
  const fallbackDuration = Number.isFinite(totalSec) && totalSec >= 0
    ? Math.max(totalSec, lastEventTime)
    : lastEventTime + DEFAULT_TAIL_SEC;
  const explicit = options.duration == null ? NaN : Number(options.duration);
  const duration = Number.isFinite(explicit) ? Math.max(0, explicit) : fallbackDuration;
  const out = {
    ...options,
    duration,
    tempos: songTempoTrack(song),
    meter: songMeterTrack(song),
    ticksPerQuarter: tpb,
  };
  if (smpte) out.ticksPerSecond = smpte.ticksPerSecond;
  else delete out.ticksPerSecond;
  return out;
}

/** Convenience: { events, options } ready for createBRenderer(events, options). */
export function mapSongToB(song, options = {}) {
  const events = songToBEvents(song);
  let lastEnd = 0;
  for (const e of events) if (e.end > lastEnd) lastEnd = e.end;
  return { events, options: songToBRenderOptions(song, options, lastEnd) };
}
