import { hasClipFor } from './automation_clip.js';
import { valueAt } from './curve_engine.js';

import { phraseClock } from './tempo_clock.js';
export { phraseClock };

function beatInWindow(clock, from, to, at) {
  if (clock.beatAt) return Math.max(from,Math.min(to,clock.beatAt(at)));
  for (let i = 0; i < 36; i++) {
    const mid = (from + to) / 2;
    if (clock(mid) < at) from = mid;
    else to = mid;
  }
  return (from + to) / 2;
}

// Pitch slides are additive only on a flat, untouched region. The surrounding
// zeroes keep linear interpolation outside the selected note unchanged.
function slidePoints(clock, start, end, interval, ms, points) {
  const until = clock(end);
  const duration = Math.min(ms / 1000, (until - clock(start)) * .4);
  if (duration < .045 || !Number.isFinite(interval) || Math.abs(interval) > 7 || !interval) return [];
  const begin = beatInWindow(clock, start, end, until - duration);
  if (points.some(p => p.beat >= begin - 1e-6 && p.beat <= end + 1e-6)
      || valueAt(points, begin) !== 0 || valueAt(points, end) !== 0) return [];
  const peak = Math.max(-150, Math.min(150, interval * 42));
  return [[0,0], [.35,.18], [.72,.76], [.9,1], [1,0]].map(([time, gain]) => ({
    beat: time === 1 ? end : beatInWindow(clock, begin, end, until - duration * (1-time)),
    cents: Math.round(peak * gain),
  }));
}

const phraseRest = .35;

// Determine membership before editing so both A/B requests have the same context.
export function previewNotes(notes, origin, clock) {
  const sorted = notes.filter(n => n.startBeat >= origin && n.durBeat > 0 &&
    clock(n.startBeat) - clock(origin) < 8).sort((a,b) => a.startBeat - b.startBeat);
  let latest = origin;
  for (let i = 0; i < sorted.length; i++) {
    const n = sorted[i];
    if (clock(n.startBeat) - clock(latest) >= phraseRest) return sorted.slice(0, i);
    latest = Math.max(latest, n.startBeat + n.durBeat);
  }
  return sorted;
}

export function patchedTrack(track, changes, notes = track.notes) {
  const local = changes.filter(c => c.track === track);
  const patches = new Map(local.map(c => [c.note, c.patch]));
  const additions = local.flatMap(c => c.slide || []);
  const pitchCurve = [...(track.pitchCurve || []), ...additions].sort((a,b) => a.beat - b.beat);
  const curves = additions.length ? [
    ...(track.curves || []).filter(c => c.abbr !== 'PIT'),
    {abbr: 'PIT', points: pitchCurve.map(p => ({beat: p.beat, value: p.cents}))},
  ] : track.curves;
  return { ...track, pitchCurve, curves, notes: notes.map(n => ({...n, ...patches.get(n)})) };
}

// A change references the actual track and note, never just a possibly reused note id.
// Only consider immediate neighbours in the full track, not neighbours after filtering.
export function proposePhrases(tracks, include, clock, options) {
  const changes = [];
  for (const track of tracks) {
    if (track.kind !== 'voice') continue;
    const notes = [...track.notes].sort((a, b) => a.startBeat - b.startBeat);
    let latestEnd = -Infinity;
    let phrase = 0;
    const pit = (track.pitchCurve || []).map(p => ({ beat: p.beat, value: p.cents }));
    const lane = track.curves?.find(c => c.abbr === 'PIT');
    const allowSlide = options.slide && !hasClipFor(options.clips || [], track.id, 'PIT')
      && (!lane || (lane.points.length === pit.length && lane.points.every((p,i) =>
        p.beat === pit[i].beat && p.value === pit[i].value)));
    for (let i = 0; i < notes.length; i++) {
      const note = notes[i], next = notes[i + 1];
      const start = note.startBeat, end = start + note.durBeat;
      if (!i || clock(start) - clock(latestEnd) >= phraseRest) phrase++;
      const overlapsPrior = latestEnd > start + 1e-7;
      latestEnd = Math.max(latestEnd, end);
      if (!include(note, track) || !Number.isFinite(end) || note.durBeat <= 0 || start < 0) continue;
      const patch = {};
      let slide = [];
      if (next && include(next, track) && !overlapsPrior && next.startBeat > start &&
          notes[i + 2]?.startBeat !== next.startBeat && next.durBeat > 0) {
        const gap = (clock(next.startBeat) - clock(end)) * 1000;
        // Preserve rests, sustained polyphony and intentional chord overlaps.
        const join = options.join && gap > 0.01 && gap <= options.gapMs + 1e-6;
        const trim = options.trim && gap < -0.01 && -gap <= options.overlapMs + 1e-6 &&
          next.startBeat + next.durBeat > end && next.startBeat - start >= note.durBeat * 0.8;
        const silent = [note, next].some(n => ['R','SP','AP'].includes(n.lyric));
        if (!silent && (join || trim)) patch.durBeat = next.startBeat - start;
        if (allowSlide && !silent && (join || trim || Math.abs(gap) <= .01)
            && (!notes[i+2] || notes[i+2].startBeat >= next.startBeat + next.durBeat - 1e-7)) {
          slide = slidePoints(clock, start, next.startBeat, next.pitch - note.pitch, options.slideMs || 100, pit);
        }
      }
      const fromSec = clock(start);
      const originalMs = 1000 * (clock(end) - fromSec);
      const finalMs = 1000 * (clock(start + (patch.durBeat ?? note.durBeat)) - fromSec);
      if (options.vibrato && !note.vibrato && finalMs >= options.minMs &&
          !['-', '+', 'R', 'SP', 'AP'].includes(note.lyric)) {
        Object.assign(patch, { vibrato: true, vibDepth: options.depth, vibFreq: options.hz });
      }
      if (Object.keys(patch).length || slide.length) changes.push({
        track, note, patch, fromSec, originalMs, finalMs, slide, phrase,
      });
    }
  }
  return changes.sort((a, b) => a.fromSec - b.fromSec);
}

export function applyPhrases(store, changes) {
  if (!changes.length) return 0;
  const members = new Map(store.tracks.map(track => [track, new Set(track.notes)]));
  if (changes.some(({ track, note }) => !members.get(track)?.has(note))) return 0;
  const pitches = new Map();
  for (const { track, slide } of changes) {
    if (slide?.length && !pitches.has(track)) pitches.set(track, patchedTrack(track, changes));
  }
  store.pushUndo();
  for (const [track, updated] of pitches) {
    track.pitchCurve = updated.pitchCurve;
    track.curves = updated.curves;
  }
  for (const { note, patch } of changes) Object.assign(note, patch);
  return changes.length;
}

// Rebase after baking automation in project time. A late passage must not
// render minutes of leading silence or lose a tempo change inside the window.
export function phraseWindow(request, origin, seconds = 8) {
  const clock = phraseClock(request.bpm, request.tempoMap);
  const start = clock(origin);
  const end = request.notes.reduce((last,n) => Math.max(last, n.startBeat + n.durBeat), origin);
  const until = clock(end) <= start + seconds ? end : beatInWindow(clock, origin, end, start + seconds);
  const notes = request.notes.filter(n => n.startBeat >= origin && n.startBeat < until - 1e-6)
    .map(n => ({...n, startBeat: n.startBeat - origin, durBeat: Math.min(n.durBeat, until - n.startBeat)}));
  const tempos = [...(request.tempoMap || [])].sort((a,b) => a.beat - b.beat);
  const bpm = tempos.filter(p => p.beat > 0 && p.beat <= origin).at(-1)?.bpm || request.bpm;
  const tempoMap = tempos.filter(p => p.beat > origin && p.beat < until)
    .map(p => ({ beat: p.beat - origin, bpm: p.bpm }));
  function crop(points) {
    if (!points?.length) return [];
    return [{ beat: 0, value: valueAt(points, origin) },
      ...points.filter(p => p.beat > origin && p.beat < until)
        .map(p => ({ beat: p.beat - origin, value: p.value })),
      { beat: until - origin, value: valueAt(points, until) }];
  }
  const result = { ...request, bpm, tempoMap, notes };
  delete result.outPath;
  if (request.curves) result.curves = request.curves.map(c => ({ ...c, points: crop(c.points) }));
  if (request.pitchCurve) result.pitchCurve = crop(request.pitchCurve.map(p => ({beat:p.beat, value:p.cents})))
    .map(p => ({ beat:p.beat, cents:p.value }));
  return result;
}
