// One row retains its original reference and slot. Sorted/filter views must
// never use their displayed index to mutate the raw, possibly unsorted track.
export const MIDI_KINDS = ['cc', 'pedal', 'bend', 'chaintouch', 'polytouch'];
export const MAX_EVENT_TICK = 0x0fffffff;
const byTick = (a, b) => a.tick - b.tick;

function check(value, max) {
  if (!Number.isInteger(value) || value < 0 || value > max) throw new RangeError('invalid-midi-value');
  return value;
}

export function eventRows(track) {
  const rows = [];
  for (const lane of ['ccs', 'events']) {
    for (const [index, original] of (track[lane] || []).entries()) {
      if (!original) continue;
      const cc = lane === 'ccs';
      if (!cc && !['bend','chaintouch','polytouch'].includes(original.type)) continue;
      rows.push({
        lane, index, original, tick:original.tick, ch:original.ch ?? track.ch ?? 0,
        kind:cc ? (original.cc === 64 ? 'pedal' : 'cc') : original.type,
        cc:original.cc, note:original.note, value:cc ? original.cv ?? original.val : original.val,
      });
    }
  }
  return rows.sort(byTick);
}

function asMessage(point) {
  const tick = check(point.tick, MAX_EVENT_TICK);
  const ch = check(point.ch,15);
  if (!MIDI_KINDS.includes(point.kind)) throw new RangeError('invalid-midi-value');
  const val = check(point.value, point.kind === 'bend' ? 16383 : 127);
  if (point.kind === 'cc' || point.kind === 'pedal') {
    const cc = point.kind === 'pedal' ? 64 : check(point.cc,127);
    return { lane:'ccs', data:{ tick, ch, cc, cv:val } };
  }
  const data = { tick, ch, type:point.kind, val };
  if (point.kind === 'polytouch') data.note = check(point.note,127);
  return { lane:'events', data };
}

// Return a patch for a single undoable transaction. Revalidate stale rows before
// changing any array and leave unrelated events (including meta) intact.
export function editMidiPoints(track, points, oldRow = null) {
  const patch = {};
  if (oldRow) {
    const { lane, index, original } = oldRow;
    if (!['ccs','events'].includes(lane) || !original || track[lane]?.[index] !== original)
      throw new Error('stale-midi-row');
    patch[lane] = track[lane].slice();
    patch[lane].splice(index,1);
  }
  for (const point of points) {
    const { lane, data } = asMessage(point);
    const list = patch[lane] ??= (track[lane] || []).slice();
    if (oldRow?.lane === lane && points.length === 1) list.splice(oldRow.index,0,data);
    else list.push(data);
  }
  for (const list of Object.values(patch)) list.sort(byTick);
  return patch;
}

export function eventRamp(point, endTick, endValue, resolution) {
  asMessage(point);
  check(endTick,MAX_EVENT_TICK);
  check(endValue,point.kind === 'bend' ? 16383 : 127);
  check(resolution,128);
  if (endTick <= point.tick || resolution < 2) throw new RangeError('invalid-midi-value');
  const n = point.kind === 'pedal' ? 2 : Math.min(resolution,endTick - point.tick + 1);
  return Array.from({length:n}, (_, i) => ({
    ...point,
    tick:Math.round(point.tick + (endTick - point.tick) * i / (n - 1)),
    value:Math.round(point.value + (endValue - point.value) * i / (n - 1)),
  }));
}

// MIDI poly pressure addresses a channel + key, so notes from other tracks are
// excluded and no CC11 / channel bend is injected into a chord.
export function selectedPressure(track, selection, from, to, resolution) {
  const chosen = new Set(selection);
  const out = [];
  for (const note of track.notes || []) {
    if (!chosen.has(note)) continue;
    const tick = Math.round(note.start);
    const end = Math.round(note.end) - 1;
    const p = { kind:'polytouch', ch:note.ch ?? track.ch ?? 0, tick, note:note.midi, value:from };
    if (end > tick) out.push(...eventRamp(p,end,to,resolution));
    else if (end === tick) { asMessage(p); out.push(p); }
    if (out.length > 32768) throw new RangeError('too-many-midi-points');
  }
  return out;
}
