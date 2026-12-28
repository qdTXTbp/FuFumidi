import { measureMap } from './measure_map.js';

export const DRUM_BARS = 4;
export const isDrumTrack = track => !!track && (track.isDrum || track.ch === 9);

// Drawing and clicking use the same boundaries. Re-anchor subdivisions at each
// bar so a time signature change or a short pickup never shifts the next bar.
export function drumGrid(song, page, division) {
  const meter = measureMap(song);
  const tpb = song?.tpb > 0 ? song.tpb : 480;
  const pages = Math.ceil(meter.count / DRUM_BARS);
  const current = Math.min(Math.max(0, Math.floor(page) || 0), pages - 1);
  const first = current * DRUM_BARS;
  const bars = [], cells = [];
  const step = Math.max(1, tpb * 4 / ([4,8,16,32].includes(division) ? division : 8));
  for (let i = first; i < Math.min(first + DRUM_BARS, meter.count); i++) {
    const bar = meter.at(i);
    const count = Math.min(256, Math.ceil(bar.length / step));
    const size = Math.max(step, bar.length / count);
    const offset = cells.length;
    for (let j = 0; j < count; j++) {
      const start = bar.start + Math.round(j * size);
      const end = Math.min(bar.end, bar.start + Math.round((j + 1) * size));
      if (end > start) cells.push({ start, end, downbeat:j === 0 });
    }
    bars.push({ index:i, offset, columns:cells.length - offset, meter:bar.num + '/' + bar.den });
  }
  return { current, pages, bars, cells };
}

export function firstDrumOnset(notes, tick) {
  let lo = 0, hi = notes.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (notes[mid].start < tick) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// Match by the onset in the clicked cell, including unquantized performances.
// A long event may cross a cell boundary but cannot erase the next onset.
export function drumHit(track, key, cell) {
  if (!isDrumTrack(track) || !cell) return null;
  const notes = track.notes;
  for (let i = firstDrumOnset(notes, cell.start); i < notes.length && notes[i].start < cell.end; i++) {
    if (notes[i].midi === key) return notes[i];
  }
  return null;
}
