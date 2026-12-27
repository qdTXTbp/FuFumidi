// Keep file references only. An A/B pair must share both source and time origin.
export function updateTakes(takes, next) {
  const start = next.info?.preview_start;
  const key = start == null ? 'full' : 'preview';
  // Keep at most twelve file references per mode. A reused output path can
  // never be an independent comparison, even if the take is older than A.
  // Draft v2 requires unique file references across both modes. If the
  // output was overwritten, its former take no longer exists in either one.
  const outputKey = file => /^[a-z]:[\\/]/i.test(file)
    ? file.replaceAll('/', '\\').toLowerCase() : file;
  const target = outputKey(next.out);
  const result = { ...takes, selected: key };
  for (const mode of ['full', 'preview']) {
    const old = takes[mode]?.history || [takes[mode]?.current];
    const history = old.filter(item => item && outputKey(item.out) !== target);
    if (mode === key) history.unshift(next);
    else if (history.length === old.length) continue;
    if (!history.length) {
      delete result[mode];
      continue;
    }
    history.length = Math.min(12, history.length);
    const current = history[0];
    result[mode] = { current, previous: comparableTake(history, current), history };
  }
  return result;
}

export function comparableTake(history, selected) {
  if (!selected?.source) return null;
  return history.find(item => !item.missing?.includes('out') &&
    item.out !== selected.out && item.source === selected.source &&
    item.sourceStamp === selected.sourceStamp &&
    (item.info?.preview_start ?? null) === (selected.info?.preview_start ?? null)) || null;
}

export function takeClock(seconds) {
  const ticks = Math.max(0, Math.round(seconds * 100));
  const part = n => String(n).padStart(2, '0');
  return Math.floor(ticks / 6000) + ':' + part(Math.floor(ticks / 100) % 60) + '.' + part(ticks % 100);
}

export function previewWindow(start, duration, requested = 15) {
  if (!Number.isFinite(requested) || requested < .1 || requested > 15) return null;
  if (!Number.isFinite(start) || start < 0 || start > 86400) return null;
  const known = Number.isFinite(duration) && duration > 0;
  const seconds = known ? Math.min(requested, duration - start) : requested;
  if (seconds < .1 - 1e-8) return null;
  return { seconds, end: start + seconds, known };
}

// A queued start may precede the IPC reply. A previous attempt's delayed
// start must never claim the next request or make its Cancel target the wrong job.
export function acceptsCoverProgress(event, requestId, jobId) {
  if (!event?.id || !requestId) return false;
  if (event.requestId && event.requestId !== requestId) return false;
  if (jobId) return event.id === jobId;
  return event.requestId === requestId && event.phase === 'start';
}

// Positions are measured relative to the rendered take, never the full source.
export function compareRegion(duration, a, b) {
  const limit = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const start = Number.isFinite(a) && a > 0 && a <= limit - .1 + 1e-8 ? a : 0;
  const end = Number.isFinite(b) && b >= start + .1 - 1e-8 && b <= limit ? b : limit;
  return { start, end };
}
