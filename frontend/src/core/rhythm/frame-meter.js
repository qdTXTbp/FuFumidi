// Observe presentation frames only. Never use this clock for music or judgment.
// A throttled renderer can deliver fewer than one frame per second. Keep those
// intervals, even when one frame spans the entire reporting window.
export function createFrameMeter() {
  let start = null, previous = null, sequence = 0;
  const intervals = [];
  function reset() {
    start = previous = null;
    intervals.length = 0;
  }
  function sample(now) {
    if (!Number.isFinite(now)) return null;
    if (previous == null || now < previous) {
      reset();
      start = previous = now;
      return null;
    }
    if (now === previous) return null;
    intervals.push(now - previous);
    previous = now;
    const elapsed = now - start;
    if (elapsed < 1000) return null;
    const count = intervals.length;
    intervals.sort((a, b) => a - b);
    const stats = {
      sequence: ++sequence, count, elapsed,
      fps: 1000 * count / elapsed,
      p95: intervals[Math.ceil(count * .95) - 1],
      worst: intervals[count - 1]
    };
    start = now;
    intervals.length = 0;
    return stats;
  }
  return { reset, sample };
}

export function frameReading(stats) {
  const fps = stats.fps < .1 ? '<0.1' : stats.fps.toFixed(stats.fps < 10 ? 1 : 0);
  return fps + ' FPS · P95 ' + stats.p95.toFixed(1) + ' ms';
}
