// Convert beat positions using the whole tempo map, including changes inside a note.
export function phraseClock(bpm, tempoMap = []) {
  const tempos = new Map([[0, Number.isFinite(bpm) && bpm > 0 ? bpm : 120]]);
  for (const event of tempoMap || []) {
    if (event && Number.isFinite(event.beat) && event.beat > 0 && Number.isFinite(event.bpm) && event.bpm > 0)
      tempos.set(event.beat, event.bpm);
  }
  const spans = [...tempos].sort(([a], [b]) => a - b);
  let elapsed = 0;
  const points = spans.map(([beat, rate], i) => {
    if (i) elapsed += (beat - spans[i - 1][0]) * 60 / spans[i - 1][1];
    return { beat, elapsed, rate };
  });
  function locate(value, key) {
    let low = 0, high = points.length;
    while (high - low > 1) {
      const mid = (low + high) >> 1;
      if (points[mid][key] <= value) low = mid;
      else high = mid;
    }
    return points[low];
  }
  const clock = beat => {
    const p = locate(beat,'beat');
    return p.elapsed + (beat - p.beat) * 60 / p.rate;
  };
  clock.beatAt = seconds => {
    const p = locate(seconds,'elapsed');
    return p.beat + (seconds-p.elapsed)*p.rate/60;
  };
  return clock;
}
