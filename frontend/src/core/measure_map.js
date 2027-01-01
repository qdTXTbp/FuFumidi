// A signature change starts a measure, even if it cuts a previous one short.
// Store runs, not one object per bar. A long silent tail costs no extra space.
export function measureMap(song, through = 0) {
  const tpb = Number.isFinite(song?.tpb) && song.tpb > 0 ? song.tpb : 480;
  const meters = new Map([[0, {tick:0, num:4, den:4}]]);
  for (const entry of song?.sigMap || []) {
    const tick = Math.round(entry?.tick ?? 0);
    const num = entry?.num, den = entry?.den ?? entry?.beatType;
    if (Number.isSafeInteger(tick) && tick >= 0 && Number.isInteger(num) && num > 0 &&
        Number.isInteger(den) && den > 0) meters.set(tick, {tick,num,den});
  }
  const runs = [];
  for (const meter of [...meters.values()].sort((a,b) => a.tick - b.tick)) {
    const prev = runs[runs.length - 1];
    if (prev && prev.num === meter.num && prev.den === meter.den) continue;
    const index = prev ? prev.index + Math.ceil((meter.tick - prev.tick) / prev.length) : 0;
    runs.push({ ...meter, index, length: Math.max(1, Math.round(meter.num * tpb * 4 / meter.den)) });
  }
  function runAt(value, field) {
    let lo = 0, hi = runs.length;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1;
      if (runs[mid][field] <= value) lo = mid;
      else hi = mid;
    }
    return lo;
  }
  function indexAt(tick) {
    const at = Math.max(0, Number(tick) || 0);
    const run = runs[runAt(at, 'tick')];
    return run.index + Math.floor((at - run.tick) / run.length);
  }
  function at(index) {
    index = Math.max(0, Math.trunc(index) || 0);
    const i = runAt(index, 'index'), run = runs[i];
    const start = run.tick + (index - run.index) * run.length;
    const end = Math.min(start + run.length, runs[i+1]?.tick ?? Infinity);
    return { index, start, end, length: end - start, num: run.num, den: run.den,
      change: run.index === index, partial: end - start < run.length };
  }
  const last = Math.max(1, Math.ceil(song?.totalTicks || 0), Math.ceil(through || 0));
  const count = Math.max(indexAt(last - 1) + 1, runs.length === 1 && Number.isSafeInteger(song?.bars) ? song.bars : 1);
  return { at, indexAt, count };
}

// buildSong appends one beat for playback release. Do not engrave it as an empty bar.
// Preserve explicit lengths in scores without this marker or with an edited timeline.
export function scoreMeasureMap(song, through = 0) {
  const end = song?.playbackTailStart;
  if (!Number.isFinite(end) || end + song.tpb !== song.totalTicks) return measureMap(song, through);
  return measureMap({ ...song, totalTicks: Math.max(end,song.fileEndTick||0), bars: undefined }, through);
}

// Keep the same relative position within the destination measure. Do the
// arithmetic in ticks so tempo changes inside a bar cannot change its length.
export function shiftMeasures(song, sec, delta, map = scoreMeasureMap(song)) {
  if (!Number.isFinite(delta) || !Number.isFinite(sec)) return 0;
  const tick = Math.max(0, song.secToTick(sec));
  const bar = map.at(map.indexAt(tick + 1e-7));
  const position = bar.index + Math.max(0,tick - bar.start) / bar.length + delta;
  if (position <= 0) return 0;
  if (position >= map.count) return song.totalSec;
  const target = map.at(Math.floor(position));
  return Math.min(song.totalSec, song.baseSec(target.start + (position-target.index)*target.length));
}

// Beat grid for playback and the roll. Signature changes may end a partial
// measure. Round the absolute beat offset, never a running sum of durations.
export function meterPulse(map, tpb, from) {
  const tick = Math.max(0, Math.ceil(from - 1e-7));
  const bar = map.at(map.indexAt(tick));
  const interval = Math.max(1, (tpb || 480) * 4 / bar.den);
  const k = Math.max(0,Math.ceil((tick - bar.start - .5) / interval));
  const next = bar.start + Math.round(k * interval);
  if (k >= bar.num || next >= bar.end) return {tick:bar.end,accent:true};
  return {tick:next,accent:k === 0};
}

// A practice range always lives on the original tick axis, never in wall time.
export function practiceRange(song, a, b) {
  if (!Number.isFinite(a) || !Number.isFinite(b) || !(song?.totalTicks > 0)) return null;
  const clamp = x => Math.min(song.totalTicks, Math.max(0, Math.round(x)));
  const start = clamp(Math.min(a,b)), end = clamp(Math.max(a,b));
  if (end <= start || song.baseSec(end) - song.baseSec(start) < .1 - 1e-8) return null;
  return { start, end };
}
