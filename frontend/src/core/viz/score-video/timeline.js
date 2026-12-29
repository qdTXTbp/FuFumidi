import { measureAxis } from '../../score-viewport.js';
import { noteWindow } from '../../note_window.js';

function midiVisits(bars, { meter, noteMap }, song) {
  let mapped = 0;
  const visits = bars.map((bar, i) => {
    const m = meter.at(i);
    const notes = [];
    let start = song.baseSec(m.start);
    for (const head of bar.heads) {
      const meta = noteMap.get(head.id);
      if (!meta || head.rest) continue;
      // Written durations are quantized; sounding durations must not be.
      const onset = song.baseSec(meta.sourceTick ?? meta.tick);
      const end = song.baseSec(meta.sourceEnd ?? (meta.tick + meta.dur));
      if (meta.tick === m.start) start = Math.min(start, onset);
      if (end > onset) notes.push({ ...head, start:onset, end, track:meta.track, midi:meta.midi });
      ++mapped;
    }
    return { bar, start, end:song.baseSec(m.end), notes };
  });
  if (!mapped) throw new Error('SCORE_TIMING');
  for (let i = 1; i < visits.length; ++i) visits[i-1].end = visits[i].start;
  return visits;
}

// Expanded occurrences have independent times, but reference the same engraved
// geometry. Never infer a repeat by sorting printed measure numbers or pitches.
function xmlVisits(bars, time) {
  const measures = new Map(bars.map(bar => [bar.id, bar]));
  const heads = new Map();
  for (const bar of bars) for (const h of bar.heads) heads.set(h.id, h);
  const written = (map, id) => map.get(id) || map.get(id.replace(/(?:-rend\d+)+$/, ''));
  const visits = [], open = new Map();
  let current, last = 0;
  for (const event of time) {
    const sec = event.seconds ?? event.tstamp / 1000;
    if (!(sec >= last)) throw new Error('SCORE_TIMING');
    last = sec;
    for (const id of [...(event.off || []), ...(event.restsOff || [])]) {
      const n = open.get(id);
      if (n) { n.end = sec; open.delete(id); }
    }
    if (event.measureOn) {
      const bar = written(measures, event.measureOn);
      if (!bar) throw new Error('SCORE_TIMING');
      if (current) current.end = sec;
      current = { bar, start:sec, notes:[] };
      visits.push(current);
    }
    if (!current) continue;
    for (const id of [...(event.on || []), ...(event.restsOn || [])]) {
      const head = written(heads, id);
      if (!head) continue;
      const n = { ...head, start:sec };
      current.notes.push(n);
      open.set(id, n);
    }
  }
  if (!current || !(last > 0)) throw new Error('SCORE_TIMING');
  current.end = last;
  return visits.filter(v => v.end > v.start);
}

export function scoreTimeline(pages, source, song, time) {
  const bars = pages.flatMap(p => p.bars);
  bars.forEach((b,i) => { b.number = i + 1; });
  const visits = source.noteMap ? midiVisits(bars, source, song) : xmlVisits(bars, time);
  // Keep selection and note lifetimes in media seconds. Only the horizontal
  // cursor interpolates in musical time: a tempo change may occur in the
  // middle of a held note, with no printed head to anchor the change.
  const musicalTime = typeof song?.secToTick === 'function' ? t => song.secToTick(t) : t => t;
  if (!visits.length) throw new Error('SCORE_TIMING');
  // Quantization can place an attack just before its printed barline, or
  // leave a release sounding beyond it. A different voice can also advance
  // the displayed bar. Index only these overhangs in source time. Retain the
  // original head and attack time so this is not a second note-on.
  const overhangs = [];
  for (let i = visits.length - 1; i >= 0; --i) {
    const visit = visits[i], next = visits[i + 1];
    const { bar, notes } = visit;
    const span = { start:musicalTime(visit.start), end:musicalTime(visit.end) };
    if (!Number.isFinite(span.start) || !Number.isFinite(span.end) || span.start >= span.end) {
      throw new Error('SCORE_TIMING');
    }
    const positions = new Map();
    for (const n of notes) {
      n.end ??= visit.end;
      if (source.noteMap && (n.start < visit.start || n.end > visit.end)) {
        const note = { ...n, page:bar.page };
        if (i > 0 && n.start < visit.start) overhangs.push({ start:n.start, end:Math.min(n.end,visit.start), note });
        if (next && n.end > visit.end) overhangs.push({ start:Math.max(n.start,visit.end), end:n.end, note });
      }
      const tick = musicalTime(n.start);
      if (!n.rest || !positions.has(tick)) positions.set(tick, n.x);
    }
    visit.xAt = measureAxis(span, bar.left, bar.right, positions);
    if (next && next.bar.number === bar.number + 1 &&
        (next.bar.page === bar.page + 1 || (next.bar.page === bar.page && next.bar.row === bar.row))) {
      const shift = next.bar.page === bar.page ? 0 : pages[bar.page - 1].width;
      visit.panX = measureAxis(span, bar.left, shift + next.xAt(span.end), positions);
    }
    visit.active = noteWindow(notes.filter(n => !n.rest));
    delete visit.notes;
    delete bar.heads;
  }
  // Smooth passes over system seams. Repeats and jumps remain hard cuts.
  for (let i = 0; i < visits.length;) {
    const first = visits[i], row = first.bar.row, page = first.bar.page;
    let j = i + 1;
    while (j < visits.length && visits[j].bar.row === row && visits[j].bar.page === page &&
        visits[j].bar.number === visits[j - 1].bar.number + 1) ++j;
    const end = visits[j - 1].end;
    const next = visits[j]?.bar;
    const adjacent = next && next.number === visits[j - 1].bar.number + 1;
    const center = (first.bar.top + first.bar.bottom) / 2;
    const target = adjacent ? (next.top + next.bottom) / 2 +
      (next.page !== page ? pages[page - 1].height : 0) : center;
    const ease = Math.min(0.7, (end - first.start) * 0.38);
    for (; i < j; ++i) visits[i].pan = { center, target, end, ease };
  }
  const carry = noteWindow(overhangs);
  const duration = source.noteMap && song.totalSec > 0 ? song.totalSec : visits[visits.length - 1].end;
  function at(seconds) {
    if (!Number.isFinite(seconds)) throw new Error('SCORE_TIMING');
    let lo = 0, hi = visits.length;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1;
      if (visits[mid].start <= seconds) lo = mid; else hi = mid;
    }
    const cursor = visits[lo], { bar, pan } = cursor;
    const u = Math.max(0, Math.min(1, (seconds - pan.end + pan.ease) / pan.ease));
    const y = pan.center + (pan.target - pan.center) * u * u * (3 - 2 * u);
    const active = [];
    cursor.active(seconds, seconds, n => active.push(n));
    carry(seconds, seconds, item => active.push(item.note));
    const tick = musicalTime(seconds);
    return {
      page:bar.page, measure:bar.number, visit:lo + 1, start:cursor.start, end:cursor.end,
      x:cursor.xAt(tick), panX:(cursor.panX || cursor.xAt)(tick), y, bar, active,
    };
  }
  return { at, duration, count:visits.length, measures:bars.length };
}
