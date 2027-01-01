import { toRaw } from 'vue';
import { intervalTree } from './event-window.js';
import { sourceIndex, registerTrack } from './midi-index.js';
import { observeDocumentRevision } from './mcp-revision.js';
import { pedalRelease, visualSong } from './viz.js';

// The editor detaches worker-owned indexes to allow reactive edits. Do not
// subscribe the renderer and the kept-alive export page to a million reactive
// note fields when the user returns. Index a separate, shallow read-only list
// per revision. Never register mutable arrays or change playback/undo data.
const views = new WeakMap();

function displayTrack(track, release) {
  const original = toRaw(track.notes);
  if (!original?.length || sourceIndex(original)) return track;
  const notes = [];
  const pitches = new Uint8Array(128);
  const parts = new Map();
  let sorted = true;
  for (const n of original) {
    if (n.muted) continue;
    if (notes.length && n.start < notes[notes.length - 1].start) sorted = false;
    notes.push(n);
    pitches[n.midi] = 1;
    if (!n.vel || n.end <= n.start) continue;
    const ch = n.ch ?? track.ch ?? 0;
    let part = parts.get(ch);
    if (!part) {
      part = { ch, pitch: 0, count: 0, lo: 128, hi: -1 };
      parts.set(ch, part);
    }
    part.pitch += n.midi;
    part.count++;
    part.lo = Math.min(part.lo, n.midi);
    part.hi = Math.max(part.hi, n.midi);
  }
  if (!sorted) notes.sort((a,b) => a.start - b.start);
  const index = { tree:intervalTree(notes), pitches, voices:[...parts.values()] };
  if (release) {
    const held = new Float64Array(notes.length);
    let extended = false;
    for (let i = 0; i < notes.length; i++) {
      held[i] = release(notes[i], track);
      if (held[i] > notes[i].end) extended = true;
    }
    if (extended) {
      index.sustained = held;
      index.pedalTree = intervalTree(notes, held);
    }
  }
  registerTrack(notes, index);
  return { ...track, notes };
}

export function indexedVisualSong(song, mixer) {
  if (!(song?.tracks?.reduce((sum, tr) => sum + (tr.notes?.length || 0), 0) >= 16000)) {
    return visualSong(song, mixer);
  }
  const raw = toRaw(song);
  const stamp = [observeDocumentRevision(song), song.totalTicks, song.totalSec, song.baseSec,
    song.tempoMap, song.sigMap, song.studioRev, song.checkpointRevision];
  for (const tr of song.tracks) {
    stamp.push(tr, tr.notes, tr.notes?.length, tr.muted, tr.color, tr.program, tr.name, tr.ch, tr.isDrum, tr.ccs, tr.ccs?.length);
  }
  let view = views.get(raw);
  if (!view || view.stamp.length !== stamp.length || stamp.some((v,i) => view.stamp[i] !== v)) {
    const hasPedal = raw.tracks.some(tr => tr.ccs?.some(cc => cc.cc === 64));
    const release = hasPedal ? pedalRelease(raw) : null;
    const tracks = raw.tracks.map(tr => displayTrack(tr, release));
    view = { stamp, song: { ...raw, tracks } };
    views.set(raw, view);
  }
  return visualSong(view.song, mixer);
}
