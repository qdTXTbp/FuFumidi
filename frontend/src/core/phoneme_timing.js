// Keep the alignment attached to the WAV, never to a mutable track or saved project.
const timingByAudio = new WeakMap();
const timelineByAudio = new WeakMap();

// A and B can have different tempo maps, note boundaries and syllables.
// Keep only the fields required for audition, keyed to the lifetime of the WAV.
export function renderedTimeline(bytes) {
  return timelineByAudio.get(bytes);
}

function checkedRows(rows, count) {
  if (!Array.isArray(rows) || rows.length > 20000) return [];
  return rows.filter(row => {
    if (!Array.isArray(row) || row.length !== 5) return false;
    const [note, index, text, start, end] = row;
    return Number.isInteger(note) && note >= 0 && note < count &&
      Number.isInteger(index) && index >= 0 &&
      typeof text === 'string' && text.trim() && text.length <= 96 &&
      Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start;
  });
}

// Misses are submitted as a single ordered request. Cache only phrase-local
// indexes so earlier insertions cannot reassign a reused phone to another note.
export function splitTiming(rows, groups) {
  const parts = groups.map(() => []);
  const positions = groups.flatMap((group, i) => group.map((_, local) => [i, local]));
  for (const [k, ...rest] of checkedRows(rows, positions.length)) {
    const [i, local] = positions[k];
    parts[i].push([local, ...rest]);
  }
  return parts;
}

export function joinTiming(segments, phrases) {
  return segments.flatMap((seg, i) =>
    (seg.timing || []).map(([local, ...rest]) => [phrases[i].idx[local], ...rest]));
}

export function rememberTiming(bytes, notes, rows, clock) {
  const byNote = new Map();
  for (const [k, index, text, start, end] of checkedRows(rows, notes.length)) {
    const { id, startBeat } = notes[k];
    const from = start / 1000, to = end / 1000;
    if (!byNote.has(id)) byNote.set(id, []);
    byNote.get(id).push({
      text, engineIndex: index, from, to,
      t0: clock.beatAt(from) - startBeat,
      t1: clock.beatAt(to) - startBeat,
    });
  }
  for (const items of byNote.values()) items.sort((a, b) => a.from - b.from);
  timingByAudio.set(bytes, byNote);
  timelineByAudio.set(bytes, {
    clock, notes: new Map(notes.map(({ id, startBeat, durBeat, lyric }) => [id, { id, startBeat, durBeat, lyric }])),
  });
}

export function renderedTiming(bytes) {
  return timingByAudio.get(bytes);
}

export function phoneRange(note, item, clock, duration = Infinity) {
  const beat = Number(note.startBeat);
  const from = item?.from ?? clock(beat + (item?.t0 ?? 0));
  const to = item?.to ?? clock(beat + (item?.t1 ?? Number(note.durBeat)));
  const at = Math.max(0, from);
  const len = Math.max(0, Math.min(to, duration) - at);
  return { at, len };
}
