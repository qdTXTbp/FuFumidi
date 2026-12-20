// Keep file references only. An A/B pair must share both source and time origin.
export function updateTakes(takes, next) {
  const start = next.info?.preview_start;
  const key = start == null ? 'full' : 'preview';
  // Keep at most twelve file references per mode. A reused output path can
  // never be an independent comparison, even if the take is older than A.
  const old = takes[key]?.history || [takes[key]?.current];
  const history = [next, ...old.filter(item => item && item.out !== next.out)].slice(0, 12);
  return { ...takes, [key]: { current: next, previous: comparableTake(history, next), history }, selected: key };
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

export function previewWindow(start, duration) {
  if (!Number.isFinite(start) || start < 0 || start > 86400) return null;
  const known = Number.isFinite(duration) && duration > 0;
  const seconds = known ? Math.min(15, duration - start) : 15;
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
