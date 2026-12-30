// One bit per lane. Drive replay, chords and live impulses from accepted
// events, independently of visual lead, monitor refresh rate and frame skips.
// Never latch a key or feed these samples back into input or judgement.
export function keyLights(sim) {
  const elapsed = sim.now;
  const window = 96 * sim.options.speed;
  let mask = 0;
  for (let i = sim.hits.length - 1; i >= 0; i--) {
    const h = sim.hits[i];
    const age = elapsed - h.at;
    if (age >= 0 && age < window && h.points > 0 && h.lane >= 0 && h.lane < sim.lanes)
      mask |= 1 << h.lane;
  }
  for (const hold of sim.holds.values()) {
    const target = sim.chart.targets[hold.i];
    if (target && target.lane >= 0 && target.lane < sim.lanes) mask |= 1 << target.lane;
  }
  // Auto resolves at the head, so it has no physical key in sim.holds.
  if(sim.options.auto)for(const [lane,hit] of sim.sustainHits||[]){
    if(hit.points&&hit.at<=elapsed&&sim.chart.targets[hit.index].end>elapsed)mask|=1<<lane;
  }
  return mask;
}

// Short attack, settle, then fade. Compact, reduced-motion, and very busy
// boards keep the full-size grade, with no vertical or horizontal movement.
export function responseScale(t, quiet) {
  if (quiet || t >= .35) return 1;
  const x = 1 - t / .35;
  return 1 - .12 * x * x;
}
