import { analyzeSong, barChordScan, detectModulations, detectSegments } from './analysis.js';
import { noteName } from './util.js';

// Send values, never reactive tracks, transport closures, audio or SysEx.
// Ticks stay double precision even on recordings that exceed 32 bits.
const STRIDE = 5;
export async function packAnalysis(song, signal) {
  const {tpb, totalTicks, totalSec} = song;
  const sigMap = (song.sigMap || []).map(m => ({tick:m.tick, num:m.num, den:m.den ?? m.beatType}));
  const tracks = [];
  let next = performance.now() + 5;
  for (const track of song.tracks) {
    const values = new Float64Array(track.notes.length * STRIDE);
    for (let i = 0; i < track.notes.length; ++i) {
      if ((i & 4095) === 0) {
        if (performance.now() >= next) {
          await new Promise(resolve => setTimeout(resolve, 0));
          next = performance.now() + 5;
        }
        if (signal?.aborted) return null;
      }
      const n = track.notes[i], j = i * STRIDE;
      values[j] = n.start;
      values[j+1] = n.end;
      values[j+2] = n.midi;
      values[j+3] = n.vel ?? NaN;
      values[j+4] = n.ch ?? NaN;
    }
    tracks.push({isDrum: !!track.isDrum, ch: track.ch, values});
  }
  return {tpb, totalTicks, totalSec, sigMap, tracks};
}

export function unpackAnalysis(song) {
  return {...song, tracks: song.tracks.map(({isDrum,ch,values:v}) => {
    const notes = new Array(v.length / STRIDE);
    for (let i=0,j=0; i<notes.length; ++i,j+=STRIDE) {
      notes[i] = {start:v[j], end:v[j+1], midi:v[j+2],
        vel:Number.isNaN(v[j+3]) ? undefined : v[j+3],
        ch:Number.isNaN(v[j+4]) ? undefined : v[j+4]};
    }
    return {isDrum,ch,notes};
  })};
}

export function summarizeSong(song) {
  const scan = barChordScan(song);
  const {off, ...stats} = analyzeSong(song, scan);
  // Off-key note objects can vastly outnumber the visible names and bar links.
  stats.offCount = off.length;
  stats.offPitches = [...new Set(off.map(n => noteName(n.midi)))].slice(0,8);
  const ticks = new Float64Array(stats.all);
  let k = 0;
  for (const tr of song.tracks) for (const n of tr.notes) ticks[k++] = n.start;
  stats.onsets = ticks.sort();
  let extra;
  try {
    const skipped = song.totalTicks > 20000 * 16 * (song.tpb || 480);
    const mods = skipped ? [] : detectModulations(
      song.tracks.filter(tr => !tr.isDrum).flatMap(tr => tr.notes),
      {tpb:song.tpb, windowBeats:32, hopBeats:16, minNotes:8, threshold:0.03});
    extra = {mods, segs:detectSegments(song, {minBars:2,scan}), skipped};
  } catch { extra = {mods:[],segs:[],skipped:true}; }
  return {stats, extra};
}

// Locate the next occupied column in sorted tick order. Retain exact tempo
// and SMPTE mapping from the current transport instead of binning by tick.
export function drawOnsets(ticks, baseSec, total, width, paint) {
  const column = i => Math.round(baseSec(ticks[i]) / total * width);
  for (let i=0; i<ticks.length;) {
    const x = column(i);
    if (x >= width) break;
    let lo=i+1, hi=ticks.length;
    if (lo < hi && column(lo) === x) {
      while (lo < hi) {
        const mid = lo + Math.floor((hi-lo)/2);
        if (column(mid) <= x) lo = mid+1;
        else hi = mid;
      }
    }
    paint(x,lo-i);
    i=lo;
  }
}
