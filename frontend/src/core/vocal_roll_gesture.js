// Beat deltas use the grabbed edge as anchor. Every selected note receives
// the same delta so chords, displacements and note ends stay intact.
const clamp = (v, low, high) => Math.min(high, Math.max(low, v));
const quant = (v, grid) => grid > 0 ? Math.round(v / grid) * grid : v;
const minDuration = grid => Math.max(grid, 1 / 16);
export function drawnLength(delta, grid) {
  return Math.max(minDuration(grid), quant(delta, grid));
}
export function previewNotes(orig, mode, delta, pitchDelta, grid) {
  if (!orig?.length || !Number.isFinite(delta) || !Number.isFinite(pitchDelta)) return [];
  const ref = orig[0];
  const edge = ref.b0 + (mode === 'rresize' ? ref.d0 : 0);
  let shift = delta === 0 ? 0 : quant(edge + delta, grid) - edge;
  let start = Infinity, room = Infinity, lo = 127, hi = 0;
  for (const o of orig) {
    start = Math.min(start, o.b0);
    // Existing notes shorter than the grid must never be lengthened on a tap.
    room = Math.min(room, Math.max(0, o.d0 - minDuration(grid)));
    lo = Math.min(lo, o.p0);
    hi = Math.max(hi, o.p0);
  }
  if (mode === 'move') {
    shift = Math.max(-start, shift);
    pitchDelta = clamp(pitchDelta, -lo, 127 - hi);
  } else if (mode === 'lresize') shift = clamp(shift, -start, room);
  else if (mode === 'rresize') shift = Math.max(-room, shift);
  else return [];
  if (Math.abs(shift) < 1e-8 && (mode !== 'move' || !pitchDelta)) return [];
  return orig.map(o => {
    const id = { trackId:o.trackId, noteId:o.id };
    if (mode === 'lresize') return { ...id, startBeat:o.b0 + shift, durBeat:o.d0 - shift };
    if (mode === 'rresize') return { ...id, durBeat:o.d0 + shift };
    return { ...id, startBeat:o.b0 + shift, pitch:o.p0 + pitchDelta };
  });
}
