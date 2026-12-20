// Project tracks live independently of clips. MIDI export remains an interchange format.
import { buildSong, buildChannelState } from './midi.js';
import { createArrangeState, validateArrangeState, writeArrangeToSong } from './arrange.js';

const id = () => globalThis.crypto.randomUUID();
const melodic = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15];
const int = (n, lo, hi) => Number.isSafeInteger(n) && n >= lo && n <= hi;
const tick = n => Number.isFinite(n) && n >= 0 && n <= 0x0fffffff;

export function makeMidiTrack(tracks, name, drum = false) {
  if (tracks.length >= 256) throw new RangeError('MIDI_TRACK_LIMIT');
  const counts = Array(16).fill(0);
  for (const tr of tracks) {
    const channels = new Set([tr.ch ?? 0]);
    for (const n of tr.notes || []) if (n.ch != null) channels.add(n.ch);
    for (const channel of channels) counts[channel]++;
  }
  const ch = drum ? 9 : melodic.reduce((best, c) => counts[c] < counts[best] ? c : best);
  return { uid: id(), index: tracks.length, name, nameEnc: 'utf8', ch, program: 0,
    isDrum: drum, waitingForNotes:true, implicitProgram: counts[ch] > 0, notes: [], events: [], ccs: [] };
}

export function createStudio(name, trackName, drum = false) {
  const tr = makeMidiTrack([], trackName, drum);
  const song = buildSong({ format: 1, ticksPerBeat: 480, tracks: [tr] }, { name });
  song.tracks[0].uid = tr.uid;
  return studioSession(song, false);
}

export function studioSession(song, saved) {
  for (const tr of song.tracks) {
    tr.uid ||= id();
    if (!tr.notes.length) tr.waitingForNotes = true;
  }
  if (song.totalTicks < song.tpb * 32) {
    song.totalTicks = Math.max(song.totalTicks, song.tpb * 32);
    song.totalSec = song.baseSec(song.totalTicks);
    song.bars = Math.ceil(song.totalTicks / (song.tpb * 4));
  }
  song.studioRev = 0;
  song.studioId = id();
  return { song, savedRev: saved ? 0 : -1 };
}

// Preserve overlapping notes, muted events and track colours that a .mid cannot carry.
export function studioDocument(song) {
  const doc = {
    version: 1, name: song.name, tpb: song.tpb, smpte: song.smpte || null,
    tempoMap: song.tempoMap.map(({ tick, us }) => ({ tick, us })),
    sigMap: song.sigMap, keySig: song.keySig, copyright: song.copyright || '',
    includeMidi: song.includeMidi !== false,
    tracks: song.tracks.map(tr => ({
      uid: tr.uid || id(), name: tr.name, nameEnc: tr.nameEnc, ch: tr.ch, program: tr.program,
      implicitProgram: !!tr.implicitProgram, color: tr.color, notes: tr.notes, ccs: tr.ccs || [],
      events: (tr.events || []).filter(e => !['tempo','sig','key','copyright'].includes(e.type)),
    })),
  };
  // Do not include absolute paths to transient reference audio in a portable package.
  if (song.arrange) writeArrangeToSong(doc, song.arrange);
  return doc;
}

export function readStudio(doc) {
  const requireValid = condition => { if (!condition) throw Error('INVALID_STUDIO'); };
  requireValid(doc?.version === 1 && int(doc.tpb, 1, 32767) && typeof doc.name === 'string');
  requireValid(Array.isArray(doc.tracks) && int(doc.tracks.length, 1, 256));
  requireValid(!doc.smpte || ([24,25,29,30].includes(doc.smpte.fps) && int(doc.smpte.ticksPerFrame,1,255)));
  const seen = new Set();
  const tracks = doc.tracks.map(tr => {
    requireValid(typeof tr?.uid === 'string' && tr.uid.length > 0 && tr.uid.length <= 80 && !seen.has(tr.uid));
    seen.add(tr.uid);
    requireValid(typeof tr.name === 'string' && int(tr.ch,0,15) && int(tr.program,0,127));
    requireValid(Array.isArray(tr.notes) && Array.isArray(tr.ccs) && Array.isArray(tr.events));
    for (const n of tr.notes) requireValid(tick(n?.start) && tick(n.end) && n.end >= n.start &&
      int(n.midi,0,127) && (n.ch == null || int(n.ch,0,15)) && (n.vel == null || int(n.vel,0,127)));
    for (const e of tr.events) requireValid(tick(e?.tick) && typeof e.type === 'string' &&
      !['tempo','sig','key','copyright'].includes(e.type));
    for (const c of tr.ccs) requireValid(tick(c?.tick));
    return { name: tr.name, nameEnc: tr.nameEnc, ch: tr.ch, program: tr.program,
      notes: tr.notes, ccs: tr.ccs, events: tr.events.slice() };
  });
  const events = tracks[0].events;
  requireValid(Array.isArray(doc.tempoMap) && doc.tempoMap[0]?.tick === 0);
  for (const p of doc.tempoMap) {
    requireValid(tick(p?.tick) && Number.isFinite(p.us) && p.us > 0 && p.us <= 0xffffff);
    events.push({ type: 'tempo', tick: p.tick, us: p.us });
  }
  requireValid(Array.isArray(doc.sigMap) && doc.sigMap[0]?.tick === 0);
  for (const p of doc.sigMap) {
    requireValid(tick(p?.tick) && int(p.num,1,255) && int(p.den,1,32768));
    events.push({ type: 'sig', tick: p.tick, num: p.num, den: p.den });
  }
  if (doc.keySig) events.push({ type:'key', tick:0, sf:doc.keySig.sf, mi:doc.keySig.mi });
  if (doc.copyright) events.push({ type:'copyright', tick:0, text:String(doc.copyright) });
  const song = buildSong({ format: 1, ticksPerBeat: doc.tpb, smpte: doc.smpte, tracks }, { name:doc.name });
  song.tracks.forEach((tr, i) => {
    const src = doc.tracks[i];
    tr.uid = src.uid;
    tr.name = src.name;
    tr.program = src.program;
    tr.implicitProgram = !!src.implicitProgram;
    if (typeof src.color === 'string' && /^#[0-9a-f]{6}$/i.test(src.color)) tr.color = src.color;
  });
  song.includeMidi = doc.includeMidi !== false;
  song.chanStateAt = buildChannelState(song.tracks);
  const session = studioSession(song, true);
  if (doc.arrange) {
    requireValid(Array.isArray(doc.arrange.tracks) && Array.isArray(doc.arrange.clips));
    const state = createArrangeState(doc.arrange);
    const lanes = new Set(state.tracks.map(t => t.id));
    requireValid(lanes.size === state.tracks.length && state.clips.every(c => lanes.has(c.sourceTrackId)));
    requireValid(validateArrangeState(state).ok);
    writeArrangeToSong(song, state);
  }
  return session;
}
