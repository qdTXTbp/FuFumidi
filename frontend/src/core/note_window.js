// Sorted by onset. Prefix maxima keep sustained notes visible after a seek.
// Use separate indices per pitch so offscreen rows never need to be scanned.
export function noteWindow(notes) {
  const sorted = notes.slice().sort((a, b) => a.start - b.start);
  const ends = new Float64Array(sorted.length);
  let latest = -Infinity;
  for (let i = 0; i < sorted.length; ++i) ends[i] = latest = Math.max(latest, sorted[i].end);
  return function visit(left, right, emit) {
    let lo = 0, hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (ends[mid] <= left) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < sorted.length && sorted[i].start <= right; ++i) {
      if (sorted[i].end > left) emit(sorted[i]);
    }
  };
}

export function pitchWindows(notes) {
  const rows = Array.from({length: 128}, () => []);
  for (const n of notes) rows[n.midi].push(n);
  return rows.map(row => row.length ? noteWindow(row) : null);
}
