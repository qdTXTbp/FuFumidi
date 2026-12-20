// The dialog is read-only until the same diff is committed against the same notes.
const integer = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(v)));

function grooveOffset(step, style, pattern) {
  if (style === 'custom') {
    const value = pattern?.[step % pattern.length];
    return Number.isFinite(value) ? Math.min(.5, Math.max(-.5, value)) : 0;
  }
  if (style === 'latin') return step % 2 ? -.12 : .06;
  return step % 2 ? ({funk:.18, jazz:.24, rock:.12}[style] || 0) : 0;
}

export function previewNoteBatch(notes, rule) {
  const changes = [];
  const {action, condition, threshold, amount, grid, groove, pattern, strength=1} = rule;
  const usesAmount = action !== 'delete' && action !== 'quantize';
  if ((condition && !Number.isFinite(threshold)) || (usesAmount && !Number.isFinite(amount)) ||
      (action === 'quantize' && (!(grid > 0) || !Number.isFinite(grid) || !Number.isFinite(strength)))) return changes;
  for (const note of notes) {
    const {start, end, midi, vel} = note;
    if (![start,end,midi,vel].every(Number.isFinite)) continue;
    if (condition === 'vel_lt' && vel >= threshold || condition === 'vel_gt' && vel <= threshold ||
        condition === 'pitch_eq' && midi !== threshold || condition === 'dur_lt' && end-start >= threshold) continue;
    const before = {start,end,midi,vel};
    let after = {...before};
    switch (action) {
      case 'quantize': {
        const step = Math.round(start/grid);
        const target = (step + grooveOffset(step,groove,pattern)) * grid;
        after.start = Math.max(0, Math.round(start + (target-start)*Math.min(1, Math.max(0,strength))));
        after.end = end + after.start-start;
        break;
      }
      case 'vel_inc': after.vel = integer(vel+amount,1,127); break;
      case 'vel_dec': after.vel = integer(vel-amount,1,127); break;
      case 'vel_fix': after.vel = integer(amount,1,127); break;
      case 'transpose': after.midi = integer(midi+amount,0,127); break;
      case 'delete': after = null; break;
      default: continue;
    }
    if (!after || after.start !== start || after.midi !== midi || after.vel !== vel) changes.push({note,before,after});
  }
  return changes;
}

function sameNote(a,b) {
  return a === b || !!a && !!b && a.start === b.start && a.end === b.end && a.midi === b.midi && a.vel === b.vel;
}
export function sameBatch(before, current) {
  return before.length === current.length && before.every((item,i) => {
    const now = current[i];
    return now.note === item.note && sameNote(now.before,item.before) && sameNote(now.after,item.after);
  });
}
