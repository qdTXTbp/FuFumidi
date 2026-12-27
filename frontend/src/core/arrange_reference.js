// Positive offset delays the reference. The MIDI timeline, loop bounds and
// user edits all stay in unscaled song seconds when playback speed changes.
export function referenceTime(position,offsetMs,duration) {
  const seconds = position - (Number(offsetMs)||0)/1000;
  return seconds>=0 && (!Number.isFinite(duration) || seconds<duration) ? seconds : null;
}

export function referenceLoop(song,practice,loop) {
  const start=practice ? song.baseSec(practice.start) : 0;
  const end=practice ? song.baseSec(practice.end) : song.totalSec;
  return { start,end,repeat:!!(practice||loop) && end>start };
}

export function positionInLoop(position,{start,end,repeat}) {
  if (position<end) return position;
  return repeat ? start+(position-start)%(end-start) : null;
}
