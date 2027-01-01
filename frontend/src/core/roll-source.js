import { toRaw } from 'vue';
import { noteContentKey } from './midi-index.js';
import { analyzeForView } from './song-analysis-view.js';
import { readChords, scoreHarmony } from './chord_track.js';
import { rollIndex } from './roll_preview.js';
import { observeDocumentRevision } from './mcp-revision.js';

// The dashboard and full roll show the same MIDI. Keep one derived index per
// large document, never a second reactive proxy graph for every note property.
const shared = new WeakMap();

export function rollSource(song) {
  const tracks = song?.tracks || [];
  const count = tracks.reduce((n, tr) => n + (tr?.notes?.length || 0), 0);
  if (count < 16000) {
    // Small hand-edited scores keep Vue's normal fine-grained tracking.
    return { get roll() { return rollIndex(song); }, get chords() { return scoreHarmony(song); } };
  }
  const raw = toRaw(song);
  const revision = observeDocumentRevision(song);
  const stamp = [revision, count, song.totalTicks, song.totalSec, song.tpb,
    song.baseSec, song.tempoMap, song.sigMap, song.studioRev, song.checkpointRevision, song.playbackTailStart, song.fileEndTick, song.bars];
  for (const tr of tracks) stamp.push(noteContentKey(toRaw(tr.notes)), tr.notes?.length, tr.events, tr.events?.length, tr.isDrum);
  const previous = shared.get(raw);
  if (previous && previous.stamp.length === stamp.length &&
      stamp.every((v, i) => previous.stamp[i] === v)) return previous.source;
  const source = lazySource(raw);
  shared.set(raw, { stamp, source });
  return source;
}

function lazySource(song) {
  let roll, chords;
  return {
    get roll() { return roll ??= rollIndex(song); },
    get chords() { return chords ??= scoreHarmony(song); },
    async loadChords(signal, makeWorker) {
      if (signal.aborted) return null;
      if (chords) return chords;
      const saved = readChords(song.tracks);
      if (saved.length) return chords = saved;
      try {
        const result = await analyzeForView(song,signal,makeWorker,true);
        if (signal.aborted || !result) return null;
        return chords ??= result;
      } catch (err) {
        if (signal.aborted) return null;
        return chords ??= scoreHarmony(song);
      }
    },
  };
}
