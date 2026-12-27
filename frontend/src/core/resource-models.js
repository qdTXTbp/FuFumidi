// Display local footprint only when installed. A partial download is not its size.
export function modelBytes(m) {
  return Number(m.exists ? m.size : m.downloadBytes || m.size) || 0;
}
export function modelStatus(m, progress) {
  if (progress?.active) return 'active';
  if (progress?.error || m.needsRepair) return 'repair';
  if (m.external) return 'external';
  if (m.exists) return 'installed';
  return m.downloadable === false ? 'missing' : 'available';
}
export function progressAfter(previous = {}, update) {
  const finished = update.done || update.error || update.canceled || update.active === false;
  const next = { ...previous, ...update, active: !finished };
  if (!finished) {
    next.done = false;
    next.canceled = false;
    next.error = '';
  } else {
    next.speed = 0;
    if (update.canceled || update.done && !update.error) next.error = '';
    if (update.done && !update.error && !update.canceled) next.percent = 100;
  }
  next.percent = Math.round(Math.max(0, Math.min(100, Number(next.percent) || 0)));
  return next;
}
export function visibleModels(source, progress, filters) {
  const terms = filters.query.trim().toLowerCase().split(/\s+/);
  const filtered = source.filter(m => {
    if (filters.arch && filters.arch !== m.arch) return false;
    if (filters.state !== 'all' && filters.state !== modelStatus(m, progress[m.id])) return false;
    const text = [m.name, m.id, m.arch, m.use, m.note, m.repo, m.runtime].join(' ').toLowerCase();
    return terms.every(word => text.includes(word));
  });
  if (filters.sort === 'name') filtered.sort((a,b) => a.name.localeCompare(b.name,undefined,{numeric:true}));
  if (filters.sort === 'size') filtered.sort((a,b) => modelBytes(b) - modelBytes(a));
  return filtered;
}
