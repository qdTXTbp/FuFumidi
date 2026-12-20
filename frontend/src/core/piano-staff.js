// A hand assignment is a view of one part, never a MIDI edit. Keep the index
// of each source note so tied fragments and simultaneous unisons stay together.
export function pianoLayout(track, mode = 'auto', splitPitch = null, tpb = 480) {
  const notes = track?.notes || [];
  const single = { mode: 'single', staff: null, left: 0, right: 0 };
  if (track?.isDrum || !notes.length || !['auto', 'both', 'left', 'right'].includes(mode)) return single;
  const manual = Number.isInteger(splitPitch) && splitPitch > 0 && splitPitch <= 127;
  const staff = new Uint8Array(notes.length);
  const indices = Uint32Array.from(notes, (_, i) => i);
  indices.sort((a, b) => notes[a].start - notes[b].start || notes[a].midi - notes[b].midi || a - b);
  let left = 0, right = 0, lowEnd = -1, highEnd = -1, simultaneous = false;
  const annotated = !manual && notes.some(n => n.staff === 1) && notes.some(n => n.staff === 2);
  let bass = 48, lead = 72, previous = -Infinity;
  const tolerance = Math.max(1, Math.round(tpb / 32));

  for (let start = 0; start < indices.length;) {
    const tick = notes[indices[start]].start;
    let end = start + 1;
    while (end < indices.length && notes[indices[end]].start - tick < tolerance) end++;
    if (tick - previous > 2 * tpb) { bass = 48; lead = 72; }
    // Group gently rolled attacks, keeping compact chords together. For a
    // wide chord use a pitch gap near the moving boundary between the hands.
    const group = indices.subarray(start, end);
    if (end - start > 1) group.sort((a, b) => notes[a].midi - notes[b].midi || a - b);
    const first = notes[group[0]].midi, last = notes[group[group.length - 1]].midi;
    const middle = Math.max(55, Math.min(65, (bass + lead) / 2));
    let boundary = middle;
    if (!manual && group.length > 1) {
      const separateRhythms = group.length >= 3 && group.some(i => Math.abs(notes[i].end - notes[group[0]].end) > tolerance);
      if (last - first <= 10 && !separateRhythms) boundary = (first + last) / 2 < middle ? last + 1 : first;
      else {
        let best = -Infinity;
        for (let k = 1; k < group.length; k++) {
          const lo = notes[group[k - 1]].midi, hi = notes[group[k]].midi;
          if (lo === hi || hi < 52 || lo > 67) continue;
          const cost = Math.max(0, lo - first - 12) + Math.max(0, last - hi - 12);
          // A longer bass interval often reaches above C4. Prefer keeping notes
          // released together on one staff when the melody moves independently.
          const sameEnd = Math.abs(notes[group[k - 1]].end - notes[group[k]].end) <= tolerance;
          const score = hi - lo - Math.abs((hi + lo) / 2 - middle) * 0.75 - 2 * cost
            - (separateRhythms && sameEnd ? 9 : 0);
          if (score > best) { boundary = hi; best = score; }
        }
      }
    }
    let lsum = 0, rsum = 0, lc = 0, rc = 0;
    for (const index of group) {
      const n = notes[index];
      const explicit = annotated && (n.staff === 1 || n.staff === 2) ? n.staff : 0;
      const side = manual ? (n.midi < splitPitch ? 2 : 1) : explicit || (n.midi < boundary ? 2 : 1);
      staff[index] = side;
      if (side === 2) {
        lc++; lsum += n.midi;
        if (n.midi <= 55) lowEnd = Math.max(lowEnd, n.end);
      } else {
        rc++; rsum += n.midi;
        if (n.midi >= 60) highEnd = Math.max(highEnd, n.end);
      }
    }
    if ((lowEnd > tick && highEnd > tick) || (lc && rc && last - first >= 14)) simultaneous = true;
    left += lc; right += rc;
    if (lc) bass = 0.6 * (lsum / lc) + 0.4 * 48;
    if (rc) lead = 0.6 * (rsum / rc) + 0.4 * 72;
    previous = tick;
    start = end;
  }
  if (mode === 'auto' && (!left || !right || !(simultaneous || annotated))) return single;
  return { mode: mode === 'auto' ? 'both' : mode, staff, left, right };
}

export function splitPitchLabel(midi) {
  return ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'][midi % 12] + (Math.floor(midi / 12) - 1);
}
